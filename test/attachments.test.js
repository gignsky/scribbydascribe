import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RESUME_FILE, RecordingSession } from '../src/session.js';
import { LIVE_FILE } from '../src/livenotes.js';
import {
  ATTACHMENTS_DIR,
  attachmentPath,
  isTextAttachment,
  renderAttachment,
  safeAttachmentName,
  shouldSave,
} from '../src/attachments.js';

test('text attachments are told apart by content type or by name', () => {
  assert.ok(isTextAttachment({ name: 'notes.md', contentType: 'text/markdown; charset=utf-8' }));
  assert.ok(isTextAttachment({ name: 'notes', contentType: 'text/plain' }));
  assert.ok(isTextAttachment({ name: 'data.json', contentType: 'application/json' }));
  assert.ok(isTextAttachment({ name: 'handout.MD', contentType: null }), 'by extension when Discord gives no type');
  assert.ok(isTextAttachment({ name: 'table.csv', contentType: 'application/octet-stream' }));
  assert.equal(isTextAttachment({ name: 'map.png', contentType: 'image/png' }), false);
  assert.equal(isTextAttachment({ name: 'call.ogg', contentType: 'audio/ogg' }), false);
  assert.equal(isTextAttachment({ name: 'notes.pdf', contentType: 'application/pdf' }), false);

  const cap = 256 * 1024;
  assert.ok(shouldSave({ name: 'notes.md', contentType: 'text/markdown', size: 1000 }, cap));
  assert.equal(shouldSave({ name: 'notes.md', contentType: 'text/markdown', size: cap + 1 }, cap), false, 'over the cap');
  assert.equal(shouldSave({ name: 'map.png', contentType: 'image/png', size: 10 }, cap), false);
  assert.equal(shouldSave({ name: 'notes.md', contentType: 'text/markdown', size: 10 }, 0), false, 'cap 0 turns saving off');
  assert.ok(shouldSave({ name: 'notes.md', url: 'https://cdn/notes.md' }, cap), 'a chat.jsonl entry, by name');
});

test('a hostile attachment name cannot leave the attachments folder', () => {
  assert.equal(safeAttachmentName('../x'), 'x');
  assert.equal(safeAttachmentName('../../etc/passwd'), 'etc_passwd');
  assert.equal(safeAttachmentName('..\\..\\x.md'), 'x.md');
  assert.equal(safeAttachmentName('.hidden'), 'hidden');
  assert.equal(safeAttachmentName('Session notes (final).md'), 'Session_notes_final_.md');
  assert.equal(safeAttachmentName(''), 'attachment');
  assert.equal(safeAttachmentName('..'), 'attachment');
  assert.ok(safeAttachmentName('a'.repeat(200) + '.md').endsWith('.md'));
  assert.ok(safeAttachmentName('a'.repeat(200) + '.md').length <= 100);
  assert.equal(attachmentPath('123', '../x'), join(ATTACHMENTS_DIR, '123-x'));
});

test('a saved attachment renders quoted when Markdown, fenced otherwise, capped for live.md', () => {
  const md = { name: 'notes.md', path: 'attachments/1-notes.md' };
  assert.equal(
    renderAttachment(md, '# Plan\n\nFirst.\nSecond.\n'),
    '📎 **notes.md**\n>\n> # Plan\n>\n> First.\n> Second.\n',
  );
  assert.equal(
    renderAttachment(md, 'one\ntwo\nthree\nfour', { maxLines: 2 }),
    '📎 **notes.md**\n>\n> one\n> two\n>\n> _… 2 more line(s) in attachments/1-notes.md._\n',
  );
  const csv = { name: 'table.csv', path: 'attachments/1-table.csv' };
  assert.equal(renderAttachment(csv, 'a,b\r\n1,2\r\n'), '📎 **table.csv**\n```csv\na,b\n1,2\n```\n');
  assert.equal(
    renderAttachment(csv, 'a\nb\nc', { maxLines: 1 }),
    '📎 **table.csv**\n```csv\na\n```\n_… 2 more line(s) in attachments/1-table.csv._\n',
  );
  const txt = { name: 'raw.txt', path: 'attachments/1-raw.txt' };
  assert.equal(renderAttachment(txt, 'has a ``` fence'), '📎 **raw.txt**\n````text\nhas a ``` fence\n````\n', 'a longer fence than any inside');
  assert.equal(renderAttachment(txt, ''), '📎 **raw.txt**\n```text\n```\n');
});

// A session with no voice, like the chat test in status.test.js, plus a
// fetch that serves what the test says, so no network is touched.
function fetchServing(files) {
  const calls = [];
  const fetch = async (url) => {
    calls.push(url);
    const f = files[url];
    if (!f) return { ok: false, status: 404, headers: new Headers(), arrayBuffer: async () => new ArrayBuffer(0) };
    if (f instanceof Error) throw f;
    const body = Buffer.from(f.body);
    const headers = new Headers(f.declare === false ? {} : { 'content-length': String(body.length) });
    return { ok: true, status: 200, headers, arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.length) };
  };
  fetch.calls = calls;
  return fetch;
}

function cfgIn(extra = {}) {
  return {
    ffmpeg: 'ffmpeg', minClipMs: 400, silenceMs: 800, maxClipMs: 30_000,
    attachmentMaxBytes: 256 * 1024, attachmentLiveLines: 40, dataDir: mkdtempSync(join(tmpdir(), 'scribbydascribe-attach-')),
    ...extra,
  };
}

const guild = { id: 'g', name: 'Column & Coin', members: { cache: new Map(), fetch: async () => ({ displayName: 'Gig' }) } };
const base = {
  transcriber: { ready: true, rate: null, async transcribe() { return { segments: [] }; } },
  voiceChannel: { id: 'v', name: 'Office', guild },
  textChannel: { id: 't' },
  startedBy: { id: 'u', tag: 'gig' },
  connect: async () => ({ on() {}, destroy() {}, receiver: { speaking: { users: new Map(), on() {} } } }),
};

function message({ id, at, text = '', files = [], author = 'Gig' }) {
  return {
    id,
    createdTimestamp: at,
    channelId: 't1',
    channel: { name: 'general' },
    author: { id: 'u', bot: false, displayName: author, username: author.toLowerCase() },
    member: { displayName: author },
    cleanContent: text,
    attachments: new Map(files.map((f, n) => [String(n), f])),
  };
}

const NOTES = '# Session 12\n\n- The party reached Harrowgate.\n- Ferren owes the guild 40 gp.\n';

test('a Markdown attachment is saved, inlined in full in the transcript, and follows its line in live.md', async () => {
  const fetch = fetchServing({ 'https://cdn/notes.md?ex=1': { body: NOTES } });
  const s = new RecordingSession({ cfg: cfgIn(), ...base, fetch });
  await s.start();
  const t = Date.now();
  assert.ok(s.recordMessage(message({ id: '100', at: t, text: 'Notes from last time:', files: [
    { name: 'notes.md', url: 'https://cdn/notes.md?ex=1', contentType: 'text/markdown; charset=utf-8', size: NOTES.length },
  ] })));
  // The chat line is written at once, as a link, before the download is done.
  await s.saveState();
  const early = readFileSync(join(s.dir, LIVE_FILE), 'utf8');
  assert.match(early, /💬 \*\*\[00:00:00\] Gig in #general:\*\* Notes from last time: \[notes\.md\]\(https:\/\/cdn\/notes\.md\?ex=1\)\n/);

  const res = await s.stop('stopped');
  assert.deepEqual(fetch.calls, ['https://cdn/notes.md?ex=1']);
  const [a] = res.chat[0].attachments;
  assert.deepEqual(a, { name: 'notes.md', url: 'https://cdn/notes.md?ex=1', path: join('attachments', '100-notes.md'), bytes: NOTES.length });
  assert.equal(readFileSync(join(s.dir, a.path), 'utf8'), NOTES, 'saved verbatim');

  const md = readFileSync(join(s.dir, 'transcript.md'), 'utf8');
  assert.match(md, /\[notes\.md\]\(https:\/\/cdn\/notes\.md\?ex=1\) \(saved as attachments\/100-notes\.md\)\n\n📎 \*\*notes\.md\*\*\n>\n> # Session 12\n>\n> - The party reached Harrowgate\.\n> - Ferren owes the guild 40 gp\.\n/);
  const json = JSON.parse(readFileSync(join(s.dir, 'transcript.json'), 'utf8'));
  assert.equal(json.chat[0].attachments[0].path, 'attachments/100-notes.md');

  // chat.jsonl is the record as the message arrived: the link, no path yet.
  const logged = JSON.parse(readFileSync(join(s.dir, 'chat.jsonl'), 'utf8').trim());
  assert.deepEqual(logged.attachments, [{ name: 'notes.md', url: 'https://cdn/notes.md?ex=1' }]);

  // live.md: the line as it arrived, then the content as its own paragraph
  // that points back at the message, after the line (never rewritten).
  const live = readFileSync(join(s.dir, LIVE_FILE), 'utf8');
  assert.ok(live.startsWith(early), 'only appended to');
  const block = '📎 **[00:00:00] notes.md** (posted by Gig in #general, saved as attachments/100-notes.md)\n>\n> # Session 12\n>\n> - The party reached Harrowgate.\n> - Ferren owes the guild 40 gp.\n\n';
  assert.ok(live.includes(block), `live.md has the content block:\n${live}`);
  assert.ok(live.indexOf(block) > live.indexOf('Notes from last time:'), 'after its chat line');
});

test('live.md shows a capped number of lines and points at the file for the rest', async () => {
  const long = Array.from({ length: 10 }, (_, i) => `line ${i + 1}`).join('\n');
  const fetch = fetchServing({ 'https://cdn/long.txt': { body: long } });
  const s = new RecordingSession({ cfg: cfgIn({ attachmentLiveLines: 3 }), ...base, fetch });
  await s.start();
  s.recordMessage(message({ id: '7', at: Date.now(), files: [{ name: 'long.txt', url: 'https://cdn/long.txt', contentType: 'text/plain', size: long.length }] }));
  await s.stop('stopped');
  const live = readFileSync(join(s.dir, LIVE_FILE), 'utf8');
  assert.ok(live.includes('```text\nline 1\nline 2\nline 3\n```\n_… 7 more line(s) in attachments/7-long.txt._\n\n'), live);
  const md = readFileSync(join(s.dir, 'transcript.md'), 'utf8');
  assert.ok(md.includes('```text\n' + long + '\n```\n'), 'the transcript has all of it');
});

test('an oversized or non-text attachment stays a link and is never fetched', async () => {
  const fetch = fetchServing({});
  const s = new RecordingSession({ cfg: cfgIn({ attachmentMaxBytes: 100 }), ...base, fetch });
  await s.start();
  const t = Date.now();
  s.recordMessage(message({ id: '1', at: t, files: [{ name: 'map.png', url: 'https://cdn/map.png', contentType: 'image/png', size: 50 }] }));
  s.recordMessage(message({ id: '2', at: t, files: [{ name: 'big.md', url: 'https://cdn/big.md', contentType: 'text/markdown', size: 101 }] }));
  const res = await s.stop('stopped');
  assert.deepEqual(fetch.calls, []);
  assert.deepEqual(res.chat.map((m) => m.attachments[0]), [
    { name: 'map.png', url: 'https://cdn/map.png' },
    { name: 'big.md', url: 'https://cdn/big.md' },
  ]);
  assert.equal(existsSync(join(s.dir, ATTACHMENTS_DIR)), false);
  const md = readFileSync(join(s.dir, 'transcript.md'), 'utf8');
  assert.match(md, /\[map\.png\]\(https:\/\/cdn\/map\.png\)\n/);
  assert.doesNotMatch(md, /📎/);
});

test('a failed download keeps the link, logs why, and does not touch the recording', async () => {
  const fetch = fetchServing({
    'https://cdn/gone.md': undefined, // 404
    'https://cdn/net.md': new Error('ECONNRESET'),
    'https://cdn/lied.md': { body: 'x'.repeat(200), declare: false }, // says nothing, is over the cap
  });
  const errors = [];
  const original = console.error;
  console.error = (...a) => errors.push(a.join(' '));
  try {
    const s = new RecordingSession({ cfg: cfgIn({ attachmentMaxBytes: 100 }), ...base, fetch });
    await s.start();
    const t = Date.now();
    for (const [id, name] of [['1', 'gone.md'], ['2', 'net.md'], ['3', 'lied.md']]) {
      s.recordMessage(message({ id, at: t, text: name, files: [{ name, url: `https://cdn/${name}`, contentType: 'text/markdown', size: 10 }] }));
    }
    const res = await s.stop('stopped');
    assert.equal(res.chat.length, 3);
    for (const m of res.chat) assert.deepEqual(Object.keys(m.attachments[0]), ['name', 'url']);
    assert.equal(existsSync(join(s.dir, ATTACHMENTS_DIR)), false, 'nothing half-written');
    assert.doesNotMatch(readFileSync(join(s.dir, LIVE_FILE), 'utf8'), /📎/);
  } finally {
    console.error = original;
  }
  assert.equal(errors.filter((e) => e.includes('keeping the link')).length, 3, errors.join('\n'));
  assert.ok(errors.some((e) => e.includes('HTTP 404')));
  assert.ok(errors.some((e) => e.includes('ECONNRESET')));
  assert.ok(errors.some((e) => e.includes('over the 100 byte cap')));
});

test('a hostile name is saved under a safe one, inside the attachments folder', async () => {
  const fetch = fetchServing({ 'https://cdn/evil': { body: 'boo' } });
  const s = new RecordingSession({ cfg: cfgIn(), ...base, fetch });
  await s.start();
  s.recordMessage(message({ id: '9', at: Date.now(), files: [{ name: '../x', url: 'https://cdn/evil', contentType: 'text/plain', size: 3 }] }));
  const res = await s.stop('stopped');
  assert.equal(res.chat[0].attachments[0].path, join('attachments', '9-x'));
  assert.deepEqual(readdirSync(join(s.dir, ATTACHMENTS_DIR)), ['9-x']);
  assert.equal(existsSync(join(s.dir, 'x')), false);
  assert.equal(existsSync(join(s.dir, '..', 'x')), false);
});

test('after a restart a saved file is adopted from the folder and a missing one is fetched once more', async () => {
  const cfg = cfgIn();
  const fetch = fetchServing({ 'https://cdn/kept.md': { body: 'kept' }, 'https://cdn/lost.md': { body: 'found again' } });
  const before = new RecordingSession({ cfg, ...base, fetch });
  await before.start();
  const t = Date.now();
  before.recordMessage(message({ id: '1', at: t, files: [{ name: 'kept.md', url: 'https://cdn/kept.md', contentType: 'text/markdown', size: 4 }] }));
  await before.suspend();
  await before.settled();
  await before.saveState();
  // Two messages whose downloads never happened: the bot went down first.
  writeFileSync(join(before.dir, 'chat.jsonl'), [
    JSON.stringify({ atMs: 10, messageId: '2', channelId: 't1', channel: 'general', authorId: 'u', author: 'Gig', bot: false, text: '', attachments: [{ name: 'lost.md', url: 'https://cdn/lost.md' }] }),
    JSON.stringify({ atMs: 20, messageId: '3', channelId: 't1', channel: 'general', authorId: 'u', author: 'Gig', bot: false, text: '', attachments: [{ name: 'map.png', url: 'https://cdn/map.png' }] }),
  ].join('\n') + '\n', { flag: 'a' });
  assert.deepEqual(fetch.calls, ['https://cdn/kept.md']);

  const state = JSON.parse(readFileSync(join(before.dir, RESUME_FILE), 'utf8'));
  const s = await RecordingSession.restore({ state, cfg, ...base, fetch });
  await s.rejoin();
  const res = await s.stop('stopped');
  assert.deepEqual(fetch.calls, ['https://cdn/kept.md', 'https://cdn/lost.md'], 'only the missing text file is fetched again');
  assert.deepEqual(res.chat.map((m) => m.attachments[0]), [
    { name: 'kept.md', url: 'https://cdn/kept.md', path: join('attachments', '1-kept.md'), bytes: 4 },
    { name: 'lost.md', url: 'https://cdn/lost.md', path: join('attachments', '2-lost.md'), bytes: 11 },
    { name: 'map.png', url: 'https://cdn/map.png' },
  ]);
  const md = readFileSync(join(s.dir, 'transcript.md'), 'utf8');
  assert.match(md, /📎 \*\*kept\.md\*\*\n>\n> kept\n/);
  assert.match(md, /📎 \*\*lost\.md\*\*\n>\n> found again\n/);
});
