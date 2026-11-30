// Closing the recordings a crash left open.
//
// A container stop suspends recordings (resume.json) and the next start
// picks them up. A process that died without the chance -- out of memory,
// a kernel panic, a pulled plug -- leaves session.json saying `live: true`
// for ever, and anything that lists live recordings from it (the Ready
// Room) shows a call that ended days ago. So on startup, once the suspended
// recordings are back, every session folder still open is closed: marked
// ended in session.json, a last note in live.md, and a transcript built
// from what is on disk where there is enough for one. Nothing is deleted,
// nothing is transcribed (the clips the worker never reached stay clips),
// and nothing is posted to Discord.

import { appendFile, mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { SAMPLES_PER_MS } from './audio.js';
import { FAILED_DIR, INBOX_DIR, Inbox } from './inbox.js';
import { LIVE_FILE, liveMark } from './livenotes.js';
import { buildLines, clock, toJson, toMarkdown, toSrt } from './output.js';
import { RESUME_FILE, readJsonl } from './session.js';

export const CLOSED_BY = 'startup sweep';
export const CLOSING_NOTE = 'Recording ended: the bot was restarted without a chance to finish.';
/** The `.error` beside a post still waiting in a crashed session's inbox. */
export const POST_ABANDONED = 'the bot was restarted without a chance to finish the recording, so this was never posted';

/**
 * A crashed session's inbox: nothing will read it again, so whatever is
 * still waiting goes under failed/ the way a stop files it, and a
 * `.sending` leftover likewise (it may already be in Discord). Nothing is
 * posted. Returns how many were filed, or null when there is no inbox.
 */
async function abandonInbox(dir, log) {
  const inboxDir = join(dir, INBOX_DIR);
  if (!(await stat(inboxDir).catch(() => null))?.isDirectory()) return null;
  await mkdir(join(inboxDir, FAILED_DIR), { recursive: true });
  const inbox = new Inbox({
    dir: inboxDir,
    pollMs: 0,
    post: async () => {
      throw new Error('a closed session posts nothing');
    },
    log: (m) => log(`[sweep] inbox: ${m}`),
  });
  const before = (await readdir(inboxDir)).filter((n) => n.endsWith('.md') || n.endsWith('.md.sending')).length;
  await inbox.abandon(POST_ABANDONED);
  return before;
}

/**
 * Whether session.json describes a recording still open: `live` while the
 * live notes are kept, else no `stoppedAt`, which the finish writes last.
 */
export function isOpen(meta) {
  if (typeof meta.live === 'boolean') return meta.live;
  return !meta.stoppedAt;
}

/** Every `[HH:MM:SS]` stamp in live notes, as ms on the session timeline. */
export function lastStampMs(liveText) {
  let last = -1;
  for (const [, h, m, s] of liveText.matchAll(/\[(\d{2,}):(\d\d):(\d\d)\]/g)) {
    last = Math.max(last, (Number(h) * 3600 + Number(m) * 60 + Number(s)) * 1000);
  }
  return last;
}

/**
 * When the recording last showed signs of life: the latest stamp in
 * live.md, else the newest of the files it writes as it goes, else the
 * folder itself.
 * @returns {Promise<{ endMs: number, from: 'live.md' | 'mtime' }>} wall-clock ms
 */
async function endedAt(dir, meta) {
  const live = await readFile(join(dir, LIVE_FILE), 'utf8').catch(() => null);
  if (live != null) {
    const at = lastStampMs(live);
    if (at >= 0) return { endMs: meta.startedAtMs + at, from: 'live.md' };
  }
  let endMs = 0;
  for (const name of ['', LIVE_FILE, 'events.jsonl', 'chat.jsonl', 'session.json', 'clips']) {
    const st = await stat(join(dir, name)).catch(() => null);
    if (st) endMs = Math.max(endMs, st.mtimeMs);
  }
  return { endMs: Math.max(endMs, meta.startedAtMs), from: 'mtime' };
}

/** The clips on disk, as the session would have listed them (s16le mono WAV from toWav). */
async function listClips(dir) {
  const names = await readdir(join(dir, 'clips')).catch(() => []);
  const clips = [];
  for (const name of names.sort()) {
    const m = /^(\d+)_(.+)\.wav$/.exec(name);
    if (!m) continue;
    const st = await stat(join(dir, 'clips', name)).catch(() => null);
    if (!st) continue;
    clips.push({
      speakerId: m[2],
      offsetMs: Number(m[1]),
      durationMs: Math.max(0, Math.round((st.size - 44) / 2 / SAMPLES_PER_MS)),
      file: join('clips', name),
    });
  }
  return clips;
}

/**
 * transcript.md/.srt/.json from events.jsonl and chat.jsonl, the way the
 * finish writes them, when either has anything. No speaker tracks: those
 * need ffmpeg and the whole clip set, and are not worth the startup time.
 * @returns {Promise<string>} what was done, for session.json
 */
async function buildTranscript(dir, meta) {
  const byFile = new Map((await readJsonl(join(dir, 'events.jsonl'))).map((e) => [e.file, e]));
  const chat = (await readJsonl(join(dir, 'chat.jsonl'))).sort((a, b) => a.atMs - b.atMs);
  if (!byFile.size && !chat.length) return 'not built: nothing was transcribed before the bot died';
  const lines = buildLines([...byFile.values()]);
  await writeFile(join(dir, 'transcript.md'), toMarkdown(meta, lines, chat));
  await writeFile(join(dir, 'transcript.srt'), toSrt(lines));
  await writeFile(join(dir, 'transcript.json'), toJson(meta, lines, await listClips(dir), chat));
  return `built by the ${CLOSED_BY} from events.jsonl and chat.jsonl: ${lines.length} line(s), ${chat.length} chat message(s); no speaker tracks`;
}

/**
 * Close one open session folder. Exported for tests; {@link sweepStale} is
 * the caller.
 * @returns {Promise<{ dir, guildId, channelName, endMs, from, transcript }>}
 */
export async function closeStale(dir, meta, { now = Date.now(), log = console.log } = {}) {
  const { endMs, from } = await endedAt(dir, meta);
  const durationMs = endMs - meta.startedAtMs;
  const pauses = (meta.pauses ?? []).map((p) => ({ ...p }));
  const pausedMs = pauses.reduce((n, p) => n + ((p.endMs ?? durationMs) - p.startMs), 0);
  const closed = {
    ...meta,
    durationMs,
    pausedMs,
    pauses,
    live: false,
    stoppedAt: new Date(endMs).toISOString(),
    reason: 'the bot was restarted without a chance to finish',
    closedBy: CLOSED_BY,
    closedAt: new Date(now).toISOString(),
    endedFrom: from,
  };
  // `inbox` means posts are taken (README, "Posting into a call"); they are not.
  delete closed.inbox;
  const abandoned = await abandonInbox(dir, log);
  if (abandoned != null) closed.abandonedPosts = abandoned;

  // The last note in live.md, where a reader following along would look.
  const live = join(dir, LIVE_FILE);
  if (await stat(live).catch(() => null)) await appendFile(live, liveMark(durationMs, CLOSING_NOTE));

  const hasTranscript = await stat(join(dir, 'transcript.md')).catch(() => null);
  closed.transcript = hasTranscript ? 'already on disk' : await buildTranscript(dir, closed);

  await writeFile(join(dir, 'session.json'), JSON.stringify(closed, null, 2) + '\n');
  return { dir, guildId: meta.guildId, channelName: meta.channelName, endMs, from, transcript: closed.transcript, abandonedPosts: abandoned };
}

/**
 * Close every session folder under dataDir that is still open, has no
 * resume.json (a suspended recording is the restart path's to pick up) and
 * is not one of `active` (the folders the bot is recording or finishing
 * now). One log line per folder closed; a folder that cannot be closed is
 * logged and skipped.
 * @param {string} dataDir
 * @param {{ active?: Iterable<string>, now?: number, log?: (line: string) => void }} [o]
 * @returns {Promise<Array<{ dir, guildId, channelName, endMs, from, transcript }>>}
 */
export async function sweepStale(dataDir, { active = [], now = Date.now(), log = console.log } = {}) {
  let names;
  try {
    names = await readdir(dataDir);
  } catch {
    return [];
  }
  const mine = new Set([...active].filter(Boolean).map((d) => resolve(d)));
  const closed = [];
  for (const name of names.sort()) {
    const dir = join(dataDir, name);
    if (mine.has(resolve(dir))) continue;
    if (await stat(join(dir, RESUME_FILE)).catch(() => null)) continue;
    let meta;
    try {
      meta = JSON.parse(await readFile(join(dir, 'session.json'), 'utf8'));
    } catch {
      continue; // not a session folder, or not ours to touch
    }
    if (!meta || typeof meta.startedAtMs !== 'number' || !isOpen(meta)) continue;
    try {
      const r = await closeStale(dir, meta, { now, log });
      closed.push(r);
      const posts = r.abandonedPosts ? `; ${r.abandonedPosts} waiting post(s) filed under inbox/failed/` : '';
      log(`[sweep] closed ${name}: live until ${clock(r.endMs - meta.startedAtMs)} in (from ${r.from}); transcript ${r.transcript}${posts}`);
    } catch (err) {
      log(`[sweep] could not close ${name}: ${err.message}`);
    }
  }
  return closed;
}
