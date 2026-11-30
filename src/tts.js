// Scribby's voice: a phrase synthesised with espeak-ng, converted by ffmpeg to
// the 48 kHz stereo PCM a voice connection sends, and played through an
// AudioPlayer on the session's connection. Greetings are played one after
// another, never over each other, and nothing here throws: a missing binary
// or a playback error is logged and reported as "not said", so the caller
// can fall back to text and the recording carries on regardless.

import { spawn } from 'node:child_process';
import { Readable } from 'node:stream';
import {
  AudioPlayerStatus,
  NoSubscriberBehavior,
  StreamType,
  createAudioPlayer,
  createAudioResource,
  entersState,
} from '@discordjs/voice';

/** Bytes per millisecond of 48 kHz stereo s16le. */
const BYTES_PER_MS = (48_000 * 2 * 2) / 1000;

/** Run a command, feeding it `input`, and collect its stdout as a Buffer. */
function run(cmd, args, input) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ['pipe', 'pipe', 'pipe'] });
    const out = [];
    const err = [];
    child.stdout.on('data', (d) => out.push(d));
    child.stderr.on('data', (d) => err.push(d));
    child.on('error', (e) => reject(new Error(`${cmd}: ${e.message}`)));
    child.on('close', (code) => {
      if (code === 0) return resolve(Buffer.concat(out));
      const why = Buffer.concat(err).toString().trim().split('\n').at(-1) || `exit ${code}`;
      reject(new Error(`${cmd} failed: ${why}`));
    });
    child.stdin.on('error', () => {}); // a child that exits early closes it first
    child.stdin.end(input);
  });
}

/**
 * Text to 48 kHz stereo s16le PCM, via espeak-ng (WAV on stdout) and ffmpeg.
 * @param {string} text
 * @param {{ voice?: string, speed?: number, espeak?: string, ffmpeg?: string }} [o]
 * @returns {Promise<Buffer>}
 */
export async function synthesize(text, { voice = 'en', speed = 150, espeak = 'espeak-ng', ffmpeg = 'ffmpeg' } = {}) {
  const wav = await run(espeak, ['-v', voice, '-s', String(speed), '--stdin', '--stdout'], text);
  if (!wav.length) throw new Error(`${espeak} produced no audio`);
  const pcm = await run(ffmpeg, ['-v', 'error', '-i', '-', '-f', 's16le', '-ar', '48000', '-ac', '2', '-'], wav);
  if (!pcm.length) throw new Error(`${ffmpeg} produced no audio`);
  return pcm;
}

/** How long a PCM buffer plays for, in ms. */
export function durationMs(pcm) {
  return Math.round(pcm.length / BYTES_PER_MS);
}

/**
 * Says phrases over a voice connection, one at a time.
 *
 * One AudioPlayer per announcer; it is subscribed to whichever connection
 * the last phrase was said on, so a session that rejoins after a restart
 * can keep the same announcer.
 */
export class Announcer {
  #cfg;
  #log;
  #player = null;
  #subscribed = null;
  #queue = Promise.resolve();
  #failed = null; // the error of the phrase now playing, if it failed

  /**
   * @param {{ ttsVoice?: string, ttsSpeed?: number, espeak?: string, ffmpeg?: string }} cfg
   * @param {{ log?: { error: (...a: unknown[]) => void } }} [o]
   */
  constructor(cfg = {}, { log = console } = {}) {
    this.#cfg = cfg;
    this.#log = log;
  }

  /**
   * Say `text` on `connection` after anything already queued. Resolves true
   * once it has been played to the end, false if it could not be (logged).
   * Never rejects.
   * @param {import('@discordjs/voice').VoiceConnection} connection
   * @param {string} text
   * @returns {Promise<boolean>}
   */
  say(connection, text) {
    const turn = this.#queue.then(() => this.#say(connection, text));
    this.#queue = turn.catch(() => {});
    return turn;
  }

  async #say(connection, text) {
    try {
      if (!connection) throw new Error('no voice connection');
      const pcm = await synthesize(text, {
        voice: this.#cfg.ttsVoice,
        speed: this.#cfg.ttsSpeed,
        espeak: this.#cfg.espeak,
        ffmpeg: this.#cfg.ffmpeg,
      });
      const player = this.#playerFor(connection);
      this.#failed = null;
      player.play(createAudioResource(Readable.from([pcm]), { inputType: StreamType.Raw }));
      // play() leaves the player buffering or playing; it is idle again when
      // the phrase is over, or when playing it failed.
      await entersState(player, AudioPlayerStatus.Idle, durationMs(pcm) + 10_000);
      if (this.#failed) throw this.#failed;
      return true;
    } catch (err) {
      this.#log.error(`[tts] could not say "${text}": ${err.message}`);
      this.#player?.stop(true);
      return false;
    }
  }

  #playerFor(connection) {
    if (!this.#player) {
      // Keep playing with no subscriber rather than pausing for one, so a
      // phrase always ends (and the wait above with it).
      this.#player = createAudioPlayer({ behaviors: { noSubscriber: NoSubscriberBehavior.Play } });
      this.#player.on('error', (err) => {
        this.#failed = err;
      });
    }
    if (connection !== this.#subscribed) {
      if (!connection.subscribe(this.#player)) throw new Error('the voice connection would not take an audio player');
      this.#subscribed = connection;
    }
    return this.#player;
  }

  /** Cut off whatever is playing (the call is ending); it counts as not said. */
  stop() {
    if (!this.#player) return;
    this.#failed = new Error('cut off, the call is ending');
    this.#player.stop(true);
  }
}
