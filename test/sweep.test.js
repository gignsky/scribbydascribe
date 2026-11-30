import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CLOSED_BY, CLOSING_NOTE, POST_ABANDONED, isOpen, lastStampMs, sweepStale } from '../src/sweep.js';
import { toWav } from '../src/audio.js';
import { RESUME_FILE } from '../src/session.js';

const STARTED = Date.parse('2026-11-21T22:51:42Z');

function meta(name, extra = {}) {
  return {
    guildId: 'g',
    guildName: 'Realm',
    channelId: 'v',
    channelName: name,
    startedBy: 'gig',
    startedAt: new Date(STARTED).toISOString(),
    startedAtMs: STARTED,
    durationMs: 0,
    pausedMs: 0,
    pauses: [],
    speakers: { a: 'Gig' },
    live: true,
    liveNotes: 'live.md',
    inbox: 'inbox',
    ...extra,
  };
}

const entry = (offsetMs, text, file) => JSON.stringify({ offsetMs, speakerId: 'a', speaker: 'Gig', segments: [{ start: 0, end: 1, text }], file }) + '\n';

/** A data dir with one folder of each kind; returns its path and each folder's. */
function dataDir() {
  const dir = mkdtempSync(join(tmpdir(), 'scribbydascribe-sweep-'));
  const folder = (name, m, files = {}) => {
    const d = join(dir, name);
    mkdirSync(join(d, 'clips'), { recursive: true });
    writeFileSync(join(d, 'session.json'), JSON.stringify(m, null, 2) + '\n');
    for (const [f, text] of Object.entries(files)) writeFileSync(join(d, f), text);
    return d;
  };
  const stale = folder('2026-11-21T22-51-42_General', meta('General'), {
    'live.md': '# Live notes: General (Realm)\n\n_Recording started by gig._\n\n**[00:01:12] Gig:** hello\n\n**[00:05:30] Gig:** and later\n\n',
    'events.jsonl': entry(72_000, 'hello', 'clips/000072000_a.wav') + entry(330_000, 'and later', 'clips/000330000_a.wav') + '{"cut short',
    'chat.jsonl': JSON.stringify({ atMs: 100_000, messageId: '1', channelId: 'c', channel: 'general', authorId: 'b', author: 'Ferren', bot: false, text: 'hi', attachments: [] }) + '\n',
    'clips/000072000_a.wav': toWav(Buffer.alloc(48 * 2 * 2000)), // 2 s of mono s16le at 48 kHz
  });
  // Posts the crash left in the inbox: one waiting, one half sent.
  mkdirSync(join(stale, 'inbox', 'posted'), { recursive: true });
  writeFileSync(join(stale, 'inbox', '20261121T2300_note.md'), 'never went out\n');
  writeFileSync(join(stale, 'inbox', '20261121T2250_half.md.sending'), 'maybe went out\n');
  writeFileSync(join(stale, 'inbox', 'posted', '20261121T2240_done.md'), 'went out\n');
  const suspended = folder('2026-11-22T10-00-00_Suspended', meta('Suspended'), { [RESUME_FILE]: '{}\n', 'live.md': '**[00:00:10] Gig:** x\n\n' });
  const ended = folder('2026-11-23T10-00-00_Ended', meta('Ended', { live: false, stoppedAt: '2026-11-23T11:00:00.000Z', reason: 'stopped' }), {
    'transcript.md': '# done\n',
    'live.md': '**[00:00:10] Gig:** x\n\n_Live notes end here._\n',
  });
  const current = folder('2026-11-30T10-00-00_Current', meta('Current'), { 'live.md': '**[00:00:10] Gig:** x\n\n' });
  mkdirSync(join(dir, 'stray'));
  writeFileSync(join(dir, 'notes.txt'), 'not a session\n');
  return { dir, stale, suspended, ended, current };
}

const read = (f) => readFileSync(f, 'utf8');

test('only the folder a crash left open is closed; suspended, ended and current ones are left alone', async () => {
  const { dir, stale, suspended, ended, current } = dataDir();
  const before = Object.fromEntries([suspended, ended, current].map((d) => [d, read(join(d, 'session.json'))]));
  const lines = [];
  const now = Date.parse('2026-11-30T20:00:00Z');

  const closed = await sweepStale(dir, { active: [current], now, log: (l) => lines.push(l) });

  assert.deepEqual(
    closed.map((c) => c.dir),
    [stale],
  );
  assert.equal(lines.length, 1, 'one log line per closed session');
  assert.match(lines[0], /closed 2026-11-21T22-51-42_General: live until 00:05:30/);

  const m = JSON.parse(read(join(stale, 'session.json')));
  assert.equal(m.live, false);
  assert.equal(m.closedBy, CLOSED_BY);
  assert.equal(m.closedAt, new Date(now).toISOString());
  assert.equal(m.stoppedAt, new Date(STARTED + 330_000).toISOString(), 'ended at the last line of live.md');
  assert.equal(m.durationMs, 330_000);
  assert.equal(m.endedFrom, 'live.md');
  assert.equal(m.channelName, 'General', 'the rest of the meta is kept');
  assert.match(m.transcript, /^built by the startup sweep/);
  assert.equal('inbox' in m, false, 'posts are not taken any more');
  assert.equal(m.abandonedPosts, 2);
  assert.match(lines[0], /2 waiting post\(s\) filed under inbox\/failed\//);
  const failed = join(stale, 'inbox', 'failed');
  assert.equal(read(join(failed, '20261121T2300_note.md')), 'never went out\n');
  assert.equal(read(join(failed, '20261121T2300_note.md.error')), `${POST_ABANDONED}\n`);
  assert.equal(read(join(failed, '20261121T2250_half.md')), 'maybe went out\n');
  assert.match(read(join(failed, '20261121T2250_half.md.error')), /may already be in Discord/);
  assert.equal(existsSync(join(stale, 'inbox', '20261121T2300_note.md')), false);
  assert.equal(read(join(stale, 'inbox', 'posted', '20261121T2240_done.md')), 'went out\n', 'posted ones are not looked at');

  const live = read(join(stale, 'live.md'));
  assert.ok(live.endsWith(`_[00:05:30] ${CLOSING_NOTE}_\n\n`), live);
  assert.match(live, /^# Live notes/, 'appended, not rewritten');

  const md = read(join(stale, 'transcript.md'));
  assert.match(md, /\*\*\[00:01:12\] Gig:\*\* hello/);
  assert.match(md, /\*\*\[00:05:30\] Gig:\*\* and later/);
  assert.match(md, /💬 \*\*\[00:01:40\] Ferren in #general:\*\* hi/);
  assert.match(md, /Duration: 00:05:30/);
  const json = JSON.parse(read(join(stale, 'transcript.json')));
  assert.equal(json.lines.length, 2);
  assert.deepEqual(json.clips, [{ speakerId: 'a', offsetMs: 72_000, durationMs: 2000, file: 'clips/000072000_a.wav' }]);
  assert.ok(existsSync(join(stale, 'transcript.srt')));

  for (const [d, text] of Object.entries(before)) assert.equal(read(join(d, 'session.json')), text, `${d} untouched`);
  assert.ok(existsSync(join(suspended, RESUME_FILE)), 'the restart path owns a suspended session');
  assert.equal(existsSync(join(suspended, 'transcript.md')), false);
  assert.equal(existsSync(join(current, 'transcript.md')), false);
  assert.equal(read(join(ended, 'transcript.md')), '# done\n');
  assert.doesNotMatch(read(join(current, 'live.md')), /Recording ended/);
  assert.doesNotMatch(read(join(suspended, 'live.md')), /Recording ended/);

  assert.deepEqual(await sweepStale(dir, { active: [current], log() {} }), [], 'closed once, not on every start');
});

test('a folder with nothing transcribed is closed by its files\' age, and says the transcript is not built', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'scribbydascribe-sweep-'));
  const d = join(dir, '2026-11-21T22-51-42_Quiet');
  mkdirSync(d);
  // Live notes off: no `live` field, and no stoppedAt means it never finished.
  const m = meta('Quiet');
  delete m.live;
  delete m.liveNotes;
  writeFileSync(join(d, 'session.json'), JSON.stringify(m));

  const [closed] = await sweepStale(dir, { log() {} });
  assert.equal(closed.dir, d);
  assert.equal(closed.from, 'mtime');
  const after = JSON.parse(read(join(d, 'session.json')));
  assert.equal(after.live, false);
  assert.equal(after.closedBy, CLOSED_BY);
  assert.ok(Date.parse(after.stoppedAt) >= STARTED);
  assert.match(after.transcript, /^not built/);
  assert.equal('abandonedPosts' in after, false, 'no inbox, nothing to say about one');
  assert.equal(existsSync(join(d, 'inbox')), false, 'no inbox is started now');
  assert.equal(existsSync(join(d, 'transcript.md')), false);
  assert.equal(existsSync(join(d, 'live.md')), false, 'no live notes were kept, none are started now');
});

test('a transcript already on disk is kept, and nothing is deleted', async () => {
  const { dir, stale } = dataDir();
  writeFileSync(join(stale, 'transcript.md'), '# written just before the crash\n');
  await sweepStale(dir, { log() {} });
  assert.equal(read(join(stale, 'transcript.md')), '# written just before the crash\n');
  assert.equal(JSON.parse(read(join(stale, 'session.json'))).transcript, 'already on disk');
  assert.ok(existsSync(join(stale, 'clips', '000072000_a.wav')));
  assert.ok(existsSync(join(stale, 'events.jsonl')));
});

test('an unreadable or missing data dir closes nothing', async () => {
  assert.deepEqual(await sweepStale(join(tmpdir(), 'scribbydascribe-no-such-dir'), { log() {} }), []);
});

test('open means live, or never stopped when live notes are off', () => {
  assert.equal(isOpen({ live: true }), true);
  assert.equal(isOpen({ live: false }), false);
  assert.equal(isOpen({ live: true, stoppedAt: 'x' }), true, 'live has the last word while notes are kept');
  assert.equal(isOpen({}), true);
  assert.equal(isOpen({ stoppedAt: '2026-11-23T11:00:00.000Z' }), false);
  assert.equal(lastStampMs('**[00:01:12] Gig:** a\n\n💬 **[00:01:40] F in #g:** b\n\n_[00:00:05] Scribby greeted Gig._\n'), 100_000);
  assert.equal(lastStampMs('# header only\n'), -1);
});
