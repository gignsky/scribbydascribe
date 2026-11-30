// Drives the long-lived Python faster-whisper worker. The model loads once;
// clips are then fed to it one JSON line at a time over stdin.

import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { EventEmitter } from 'node:events';

/**
 * How fast the worker gets through audio, as audio ms per wall ms of work,
 * weighted towards recent clips. Idle time is not counted, so it stays true
 * whether the queue has been empty or full.
 */
export class Throughput {
  #audioMs = 0;
  #busyMs = 0;

  constructor(decay = 0.8) {
    this.decay = decay;
  }

  record(audioMs, busyMs) {
    if (!(audioMs > 0) || !(busyMs > 0)) return;
    this.#audioMs = this.#audioMs * this.decay + audioMs;
    this.#busyMs = this.#busyMs * this.decay + busyMs;
  }

  /** @returns {number | null} null until a clip has been timed */
  get rate() {
    return this.#busyMs > 0 ? this.#audioMs / this.#busyMs : null;
  }
}

export class Transcriber extends EventEmitter {
  #cfg;
  #proc = null;
  #pending = new Map();
  #nextId = 1;
  #closing = false;
  #lastDoneAt = 0; // when the worker last finished a clip (or became ready)
  throughput = new Throughput();
  ready = false;

  constructor(cfg) {
    super();
    this.#cfg = cfg;
  }

  start() {
    const c = this.#cfg;
    this.#proc = spawn(c.python, [c.workerScript], {
      stdio: ['pipe', 'pipe', 'inherit'],
      env: {
        ...process.env,
        WHISPER_MODEL: c.whisperModel,
        WHISPER_DEVICE: c.whisperDevice,
        WHISPER_COMPUTE_TYPE: c.whisperCompute,
        WHISPER_LANGUAGE: c.whisperLanguage,
        WHISPER_TASK: c.whisperTask ?? 'transcribe',
        WHISPER_THREADS: String(c.whisperThreads),
        // The hallucination sieve's thresholds (see worker/segment_filter.py);
        // empty means the worker's own default.
        WHISPER_MAX_NO_SPEECH: c.whisperMaxNoSpeech == null ? '' : String(c.whisperMaxNoSpeech),
        WHISPER_MIN_LOGPROB: c.whisperMinLogprob == null ? '' : String(c.whisperMinLogprob),
        WHISPER_MIN_PHRASE_MS: c.whisperMinPhraseMs == null ? '' : String(c.whisperMinPhraseMs),
        WHISPER_LOG_LEVEL: c.whisperLogLevel ?? '',
      },
    });

    createInterface({ input: this.#proc.stdout }).on('line', (line) => this.#onLine(line));

    this.#proc.on('exit', (code, signal) => {
      const wasReady = this.ready;
      this.ready = false;
      if (!this.#closing) this.emit('died', { code, signal, wasReady });
      for (const { reject } of this.#pending.values()) {
        reject(new Error(`transcription worker exited (${code ?? signal})`));
      }
      this.#pending.clear();
      if (!this.#closing) {
        console.error(`[transcriber] worker died (${code ?? signal}); restarting in 5 s`);
        setTimeout(() => this.start(), 5000);
      }
    });
  }

  #onLine(line) {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      console.error('[transcriber] unparseable line from worker:', line);
      return;
    }
    if (msg.ready) {
      this.ready = true;
      this.#lastDoneAt = Date.now();
      console.log(`[transcriber] model ready (${msg.model} on ${msg.device})`);
      this.emit('ready');
      return;
    }
    const job = this.#pending.get(msg.id);
    if (!job) return;
    this.#pending.delete(msg.id);
    // The worker takes one clip at a time, so this one started when it was
    // sent or when the one before it finished, whichever was later.
    const now = Date.now();
    if (!msg.error) this.throughput.record(job.audioMs, now - Math.max(job.sentAt, this.#lastDoneAt));
    this.#lastDoneAt = now;
    if (msg.error) job.reject(new Error(msg.error));
    else job.resolve(msg);
  }

  /**
   * @param {string} wavPath
   * @param {number} [audioMs] the clip's length, to measure throughput
   * @param {{embed?: boolean, vocabulary?: {prompt: string, hotwords: string} | null}} [opts]
   *   embed: true also asks for a voice embedding, for /scribe transpose to
   *   tell apart a shared mic's speakers. vocabulary: the house vocabulary
   *   (src/vocabulary.js) Whisper is primed with for this clip.
   * @returns {Promise<{segments: {start:number,end:number,text:string}[], language?: string, embedding?: number[]}>}
   */
  transcribe(wavPath, audioMs = 0, { embed = false, vocabulary = null } = {}) {
    if (!this.#proc || this.#proc.exitCode !== null) {
      return Promise.reject(new Error('transcription worker is not running'));
    }
    const id = this.#nextId++;
    const job = { id, path: wavPath, embed };
    if (audioMs > 0) job.durationMs = audioMs;
    if (vocabulary) job.vocabulary = vocabulary;
    return new Promise((resolve, reject) => {
      this.#pending.set(id, { resolve, reject, audioMs, sentAt: Date.now() });
      this.#proc.stdin.write(JSON.stringify(job) + '\n');
    });
  }

  /**
   * A voice embedding for a clip already transcribed, without asking Whisper
   * to do its work again. For retroactively splitting a past recording with
   * /scribe transpose.
   * @returns {Promise<{embedding?: number[]}>}
   */
  embedOnly(wavPath) {
    if (!this.#proc || this.#proc.exitCode !== null) {
      return Promise.reject(new Error('transcription worker is not running'));
    }
    const id = this.#nextId++;
    return new Promise((resolve, reject) => {
      this.#pending.set(id, { resolve, reject, audioMs: 0, sentAt: Date.now() });
      this.#proc.stdin.write(JSON.stringify({ id, path: wavPath, embedOnly: true }) + '\n');
    });
  }

  get queued() {
    return this.#pending.size;
  }

  /** Audio ms per wall ms, or null before the first clip is timed. */
  get rate() {
    return this.throughput.rate;
  }

  /** Let the worker finish what it has been sent, then exit. */
  stop() {
    this.#closing = true;
    this.#proc?.stdin.end();
  }

  /**
   * Stop the worker now, abandoning its queue: every pending clip is
   * rejected. For a restart, where the queue is picked up again afterwards.
   * @returns {Promise<void>} once the worker has exited
   */
  kill() {
    this.#closing = true;
    const proc = this.#proc;
    if (!proc || proc.exitCode !== null || proc.signalCode !== null) return Promise.resolve();
    const exited = new Promise((resolve) => proc.once('exit', resolve));
    proc.kill('SIGTERM');
    return exited;
  }
}
