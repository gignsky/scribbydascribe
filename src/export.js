// /scribe export: combine the transcripts of chosen sessions into one file,
// one row per spoken line or chat message, for loading into another dataset;
// or one readable Markdown transcript of them all; or their call audio.

import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { toMarkdown } from './output.js';

export const FORMATS = ['jsonl', 'csv', 'md', 'audio'];
/** Discord allows at most 25 options in one select menu. */
export const MAX_CHOICES = 25;

/**
 * Finished sessions of one server, newest first. Each is the session's
 * transcript.json (meta + lines) plus its folder name and a stable `key`
 * short enough for a select-menu value.
 */
export async function listSessions(sessionsDir, guildId) {
  let names;
  try {
    names = await readdir(sessionsDir);
  } catch {
    return [];
  }
  const out = [];
  for (const folder of names) {
    let t;
    try {
      t = JSON.parse(await readFile(join(sessionsDir, folder, 'transcript.json'), 'utf8'));
    } catch {
      continue; // still recording, or not a session folder
    }
    if (t.guildId !== guildId) continue;
    out.push({ ...t, folder, key: `${t.startedAtMs}-${t.channelId}` });
  }
  return out.sort((a, b) => b.startedAtMs - a.startedAtMs);
}

/** Every spoken line and chat message of the chosen sessions as flat rows, in time order. */
export function exportRows(sessions) {
  const rows = [];
  for (const s of sessions) {
    const common = {
      session: s.folder,
      guild: s.guildName,
      channel: s.channelName,
      session_started_at: s.startedAt,
    };
    for (const l of s.lines ?? []) {
      rows.push({
        ...common,
        kind: 'speech',
        text_channel: '',
        speaker: l.speaker,
        speaker_id: l.speakerId,
        start_ms: l.startMs,
        end_ms: l.endMs,
        start_at: new Date(s.startedAtMs + l.startMs).toISOString(),
        text: l.text,
        attachments: '',
      });
    }
    for (const m of s.chat ?? []) {
      rows.push({
        ...common,
        kind: 'chat',
        text_channel: m.channel,
        speaker: m.author,
        speaker_id: m.authorId,
        start_ms: m.atMs,
        end_ms: m.atMs,
        start_at: new Date(s.startedAtMs + m.atMs).toISOString(),
        text: [m.text, ...(m.attachments ?? []).map((a) => a.url)].filter(Boolean).join(' '),
        attachments: (m.attachments ?? []).filter((a) => a.path).map((a) => `${s.folder}/${a.path}`).join(' '),
      });
    }
  }
  return rows.sort((a, b) => a.start_at.localeCompare(b.start_at) || a.session.localeCompare(b.session));
}

export const COLUMNS = ['session', 'guild', 'channel', 'session_started_at', 'kind', 'text_channel', 'speaker', 'speaker_id', 'start_ms', 'end_ms', 'start_at', 'text', 'attachments'];

function csvField(v) {
  const s = v == null ? '' : String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** @param {'jsonl'|'csv'} format */
export function renderExport(rows, format) {
  if (format === 'csv') {
    return [COLUMNS.join(','), ...rows.map((r) => COLUMNS.map((c) => csvField(r[c])).join(','))].join('\r\n') + '\r\n';
  }
  return rows.map((r) => JSON.stringify(r)).join('\n') + (rows.length ? '\n' : '');
}

/**
 * The chosen sessions as one markdown document, each laid out like its own
 * transcript.md, oldest first, separated by a rule. Unlike jsonl/csv this
 * keeps each session's own speaker labels and timestamps, since sessions
 * rarely share a timeline worth merging into.
 * @param {Map<string, string>} [attachments] saved chat attachments' content
 * by path, from {@link attachmentContents}, to inline as transcript.md does
 */
export function renderMarkdown(sessions, attachments = undefined) {
  const ordered = [...sessions].sort((a, b) => a.startedAtMs - b.startedAtMs);
  if (!ordered.length) return '_No sessions chosen._\n';
  const index = ordered.map((s) => `- ${s.channelName} — ${utc(s.startedAtMs)} UTC`).join('\n');
  const header = `# Combined transcript — ${ordered.length} session(s)\n\n${index}\n\n---\n\n`;
  return header + ordered.map((s) => toMarkdown(s, s.lines ?? [], s.chat ?? [], attachments)).join('\n---\n\n');
}

/**
 * The content of the chosen sessions' saved chat attachments, by the path
 * recorded on each (unique across sessions, since it starts with the
 * message id). One that cannot be read is left out, so it stays a link.
 * @returns {Promise<Map<string, string>>}
 */
export async function attachmentContents(sessionsDir, sessions) {
  const out = new Map();
  for (const s of sessions) {
    for (const m of s.chat ?? []) {
      for (const a of m.attachments ?? []) {
        if (!a.path) continue;
        try {
          out.set(a.path, await readFile(join(sessionsDir, s.folder, a.path), 'utf8'));
        } catch {
          // left as a link
        }
      }
    }
  }
  return out;
}

/**
 * The audio of each chosen session: tracks/mix.ogg, or the one speaker's track
 * when only one person spoke (no mix is made then). Sessions without audio,
 * say because the tracks could not be built, come back with `path: null`.
 * @returns {Promise<Array<{session:object, path:string|null, name:string, size:number}>>}
 */
export async function audioFiles(sessionsDir, sessions) {
  const out = [];
  for (const s of [...sessions].sort((a, b) => a.startedAtMs - b.startedAtMs)) {
    const dir = join(sessionsDir, s.folder, 'tracks');
    let names = [];
    try {
      names = (await readdir(dir)).filter((n) => n.endsWith('.ogg'));
    } catch {
      // no tracks folder
    }
    const pick = names.includes('mix.ogg') ? 'mix.ogg' : names.length === 1 ? names[0] : null;
    const path = pick && join(dir, pick);
    out.push({ session: s, path, name: `${s.folder}.ogg`, size: path ? (await stat(path)).size : 0 });
  }
  return out;
}

/**
 * Splits files into those that fit in one Discord reply (at most `maxFiles`,
 * `maxBytes` in all, in order) and the rest, to be saved on the host.
 */
export function planUpload(files, maxBytes, maxFiles = 10) {
  const upload = [];
  const save = [];
  let used = 0;
  for (const f of files) {
    if (upload.length < maxFiles && used + f.size <= maxBytes) {
      upload.push(f);
      used += f.size;
    } else {
      save.push(f);
    }
  }
  return { upload, save };
}

function utc(ms) {
  return new Date(ms).toISOString().slice(0, 16).replace('T', ' ');
}

function hms(ms) {
  const t = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(t / 3600)}h${String(Math.floor((t % 3600) / 60)).padStart(2, '0')}m`;
}

/** Label and description for a session's select-menu option (each ≤ 100 chars). */
export function choiceFor(s) {
  const speakers = new Set((s.lines ?? []).map((l) => l.speaker)).size;
  return {
    label: `${s.channelName} · ${utc(s.startedAtMs)} UTC`.slice(0, 100),
    description: (
      `${hms(s.durationMs)}, ${speakers} speaker(s), ${(s.lines ?? []).length} line(s)` +
      (s.chat?.length ? `, ${s.chat.length} chat message(s)` : '')
    ).slice(0, 100),
    value: s.key,
  };
}
