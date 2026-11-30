import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { RESUME_FILE, RecordingSession, readJsonl } from '../src/session.js';
import { LIVE_FILE } from '../src/livenotes.js';
import { INBOX_DIR, MESSAGE_LIMIT, PostError, SENDING, messageFor, parsePost } from '../src/inbox.js';

test('parsePost reads the front matter it knows and leaves the body as Markdown', () => {
  const post = parsePost('---\nauthor: "The Computer"\nchannel: 123456789\ntitle: Minutes\nmood: ignored\n---\n\n# Minutes\n\n- one\n');
  assert.deepEqual(post, { author: 'The Computer', channel: '123456789', title: 'Minutes', body: '# Minutes\n\n- one\n' });
  assert.deepEqual(parsePost('just a line'), { author: 'Computer', channel: null, title: null, body: 'just a line\n' });
  assert.equal(parsePost('---\n---\nno keys at all').author, 'Computer');
  assert.equal(parsePost('﻿---\r\nauthor: Bob\r\n---\r\nwindows\r\n').author, 'Bob');
});

test('parsePost refuses what it cannot post', () => {
  assert.throws(() => parsePost('---\nauthor: x\nnever closed'), PostError);
  assert.throws(() => parsePost('---\nthis is not a key\n---\nbody'), /line 2 is not "key: value"/);
  assert.throws(() => parsePost('---\nchannel: general\n---\nbody'), /channel must be a Discord channel id/);
  assert.throws(() => parsePost('---\nauthor: x\n---\n\n   \n'), /no body/);
  assert.throws(() => parsePost(''), PostError);
});

test('a post fits in a message when it can, and goes as a file introduced by its title when not', () => {
  assert.deepEqual(messageFor({ title: 'T', body: 'short\n' }, 'a.md'), { content: 'short' });
  const long = { title: null, body: '# Heading\n\nfirst paragraph\n\n' + 'x'.repeat(MESSAGE_LIMIT) + '\n' };
  const m = messageFor(long, 'notes.md');
  assert.equal(m.content, 'Heading');
  assert.equal(m.files[0].name, 'notes.md');
  assert.equal(m.files[0].attachment.toString(), long.body);
  const titled = messageFor({ ...long, title: 'Session minutes' }, 'notes');
  assert.equal(titled.content, 'Session minutes');
  assert.equal(titled.files[0].name, 'notes.md');
  const huge = messageFor({ title: 'y'.repeat(5000), body: 'x'.repeat(5000) }, 'a.md');
  assert.ok(huge.content.length <= MESSAGE_LIMIT);
});

function fakeConnection() {
  return { on() {}, destroy() {}, receiver: { speaking: { users: new Map(), on() {} } } };
}

const transcriber = { ready: true, rate: null, async transcribe() { return { segments: [] }; } };

/** A text channel that remembers what was sent, and answers like discord.js does. */
function fakeChannel(id, name, { fail = null } = {}) {
  const sent = [];
  return {
    id,
    name,
    sent,
    isTextBased: () => true,
    async send(payload) {
      if (fail) throw new Error(fail);
      sent.push(payload);
      const attachments = new Map((payload.files ?? []).map((f, i) => [`att${i}`, { name: f.name, url: `https://cdn.example/${f.name}` }]));
      return { id: `m${sent.length}`, attachments };
    },
  };
}

function fixture(cfgExtra = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), 'scribbydascribe-inbox-'));
  const textChannel = fakeChannel('t', 'table-talk');
  const dice = fakeChannel('123456789012', 'dice');
  const voiceOnly = { id: '222222222222', name: 'Stage', isTextBased: () => false };
  const guild = {
    id: 'g',
    name: 'Column & Coin',
    members: { cache: new Map(), fetch: async () => ({ displayName: 'Gig' }) },
    channels: { fetch: async (id) => ({ [dice.id]: dice, [voiceOnly.id]: voiceOnly })[id] ?? Promise.reject(new Error('Unknown Channel')) },
    client: { user: { id: 'bot' } },
  };
  const cfg = { ffmpeg: 'ffmpeg', minClipMs: 400, silenceMs: 800, maxClipMs: 10_000, dataDir, inboxPollMs: 25, ...cfgExtra };
  const base = {
    cfg,
    transcriber,
    voiceChannel: { id: 'v', name: 'Office', guild },
    textChannel,
    startedBy: { id: 'u', tag: 'gig' },
    connect: async () => fakeConnection(),
  };
  return { cfg, base, textChannel, dice, guild };
}

/** Drop a post the documented way: write under another name, then rename to .md. */
function drop(dir, name, text) {
  const tmp = join(dir, INBOX_DIR, `${name}.part`);
  writeFileSync(tmp, text);
  renameSync(tmp, join(dir, INBOX_DIR, name));
}

const inbox = (dir, sub = '') => join(dir, INBOX_DIR, sub);
const listing = (dir, sub) => readdirSync(inbox(dir, sub)).filter((n) => !n.endsWith('.error')).sort();

async function until(what, cond, ms = 3_000) {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((ok) => setTimeout(ok, 10));
  }
}

const readJson = (dir) => JSON.parse(readFileSync(join(dir, 'session.json'), 'utf8'));

test('a file dropped in the inbox is posted, recorded as chat, and moved to posted/', async () => {
  const { base, textChannel, dice } = fixture();
  const s = new RecordingSession(base);
  await s.start();
  assert.ok(existsSync(inbox(s.dir, 'posted')) && existsSync(inbox(s.dir, 'failed')), 'the folders are there from the start');
  assert.equal(readJson(s.dir).inbox, INBOX_DIR, 'session.json says where to write');

  drop(s.dir, '01-minutes.md', '---\nauthor: Computer\n---\nThe party owes the ferryman **2 gp**.\n');
  await until('the post', () => textChannel.sent.length === 1);
  await until('posted/', () => listing(s.dir, 'posted').includes('01-minutes.md'));
  assert.deepEqual(textChannel.sent[0], { content: 'The party owes the ferryman **2 gp**.', allowedMentions: { parse: [] } });
  assert.deepEqual(listing(s.dir), ['failed', 'posted']);

  drop(s.dir, '02-elsewhere.md', `---\nchannel: ${dice.id}\nauthor: Ready Room\ntitle: unused when it fits\n---\nrolled for you: 17\n`);
  await until('the second post', () => dice.sent.length === 1);
  await until('posted/', () => listing(s.dir, 'posted').length === 2);

  await s.settled();
  await s.saveState(); // waits for live.md
  const chat = await readJsonl(join(s.dir, 'chat.jsonl'));
  assert.equal(chat.length, 2);
  assert.equal(chat[0].author, 'Computer');
  assert.equal(chat[0].bot, true);
  assert.equal(chat[0].authorId, 'bot');
  assert.equal(chat[0].messageId, 'm1');
  assert.equal(chat[0].channel, 'table-talk');
  assert.equal(chat[0].channelId, 't');
  assert.equal(chat[0].text, 'The party owes the ferryman **2 gp**.');
  assert.equal(chat[0].post, '01-minutes.md');
  assert.ok(chat[0].atMs >= 0);
  assert.equal(chat[1].author, 'Ready Room');
  assert.equal(chat[1].channel, 'dice');
  const live = readFileSync(join(s.dir, LIVE_FILE), 'utf8');
  assert.match(live, /💬 \*\*\[00:00:00\] Computer in #table-talk:\*\* The party owes the ferryman \*\*2 gp\*\*\./);
  assert.match(live, /💬 \*\*\[00:00:00\] Ready Room in #dice:\*\* rolled for you: 17/);

  const res = await s.stop('stopped');
  assert.equal(res.chat.length, 2);
  const md = readFileSync(join(s.dir, 'transcript.md'), 'utf8');
  assert.match(md, /Computer in #table-talk:\*\* The party owes the ferryman/);
  assert.equal(readJson(s.dir).inbox, undefined, 'no longer taking posts');
});

test('a long post goes as a .md attachment, with the attachment on record', async () => {
  const { base, textChannel } = fixture();
  const s = new RecordingSession(base);
  await s.start();
  const body = '# Recap\n\n' + 'The abbey. '.repeat(400) + '\n';
  drop(s.dir, 'recap.md', '---\ntitle: Session recap\n---\n' + body);
  await until('the post', () => textChannel.sent.length === 1);
  await until('posted/', () => listing(s.dir, 'posted').includes('recap.md'));
  assert.equal(textChannel.sent[0].content, 'Session recap');
  assert.equal(textChannel.sent[0].files[0].name, 'recap.md');
  await s.settled();
  const [entry] = await readJsonl(join(s.dir, 'chat.jsonl'));
  assert.deepEqual(entry.attachments, [{ name: 'recap.md', url: 'https://cdn.example/recap.md' }]);
  assert.ok(entry.text.startsWith('# Recap'), 'the transcript carries the whole post, not just the lead');
  await s.stop('stopped');
});

test('a file that cannot be posted lands in failed/ with a .error saying why, and nothing else is disturbed', async () => {
  const { base, textChannel } = fixture();
  const s = new RecordingSession(base);
  await s.start();
  drop(s.dir, 'bad-front-matter.md', '---\nauthor: x\ntitle: never closed\n');
  drop(s.dir, 'no-such-channel.md', '---\nchannel: 999999999999\n---\nhello\n');
  drop(s.dir, 'voice-only.md', '---\nchannel: 222222222222\n---\nhello\n');
  drop(s.dir, 'fine.md', 'this one is fine\n');
  writeFileSync(join(s.dir, INBOX_DIR, 'notes.txt'), 'not a post');
  writeFileSync(join(s.dir, INBOX_DIR, 'half-written.md.tmp'), '---\nauthor: still being');
  await until('the good post', () => textChannel.sent.length === 1);
  await until('failed/', () => listing(s.dir, 'failed').length === 3);
  await until('posted/', () => listing(s.dir, 'posted').length === 1);
  assert.deepEqual(listing(s.dir), ['failed', 'half-written.md.tmp', 'notes.txt', 'posted'], 'other names are left alone');
  const why = (n) => readFileSync(inbox(s.dir, `failed/${n}.error`), 'utf8').trim();
  assert.match(why('bad-front-matter.md'), /never closed/);
  assert.match(why('no-such-channel.md'), /channel 999999999999 is not in Column & Coin/);
  assert.match(why('voice-only.md'), /#Stage is not a text channel/);
  await s.settled();
  assert.equal((await readJsonl(join(s.dir, 'chat.jsonl'))).length, 1, 'only the posted one is on record');
  await s.stop('stopped');
});

test('a refused send fails the file instead of recording it', async () => {
  const { base } = fixture();
  const textChannel = fakeChannel('t', 'table-talk', { fail: 'Missing Permissions' });
  const s = new RecordingSession({ ...base, textChannel });
  await s.start();
  drop(s.dir, 'nope.md', 'hello\n');
  await until('failed/', () => listing(s.dir, 'failed').includes('nope.md'));
  assert.match(readFileSync(inbox(s.dir, 'failed/nope.md.error'), 'utf8'), /Discord refused the message: Missing Permissions/);
  await s.stop('stopped');
  assert.equal(existsSync(join(s.dir, 'chat.jsonl')), false);
});

test('nothing is posted while paused; it goes out on resume, and what is left at the stop is failed', async () => {
  const { base, textChannel } = fixture();
  const s = new RecordingSession(base);
  await s.start();
  assert.ok(s.pause('Gig'));
  drop(s.dir, 'during-pause.md', 'said while paused\n');
  await new Promise((ok) => setTimeout(ok, 120)); // several polls
  assert.equal(textChannel.sent.length, 0);
  assert.deepEqual(listing(s.dir), ['during-pause.md', 'failed', 'posted']);

  assert.ok(s.resume());
  await until('the post after resume', () => textChannel.sent.length === 1);
  await until('posted/', () => listing(s.dir, 'posted').includes('during-pause.md'));

  assert.ok(s.pause('Gig'));
  drop(s.dir, 'never.md', 'too late\n');
  await new Promise((ok) => setTimeout(ok, 60));
  await s.stop('stopped by Gig');
  assert.equal(textChannel.sent.length, 1);
  assert.deepEqual(listing(s.dir, 'failed'), ['never.md']);
  assert.match(readFileSync(inbox(s.dir, 'failed/never.md.error'), 'utf8'), /recording stopped before this was posted/);
  assert.deepEqual(listing(s.dir), ['failed', 'posted']);
});

test('a restart neither re-posts what went out nor posts what was mid-flight; what was waiting goes out', async () => {
  const { cfg, base, textChannel } = fixture();
  const before = new RecordingSession(base);
  await before.start();
  drop(before.dir, '01-done.md', 'posted before the restart\n');
  await until('the first post', () => textChannel.sent.length === 1);
  await until('posted/', () => listing(before.dir, 'posted').includes('01-done.md'));
  await before.suspend();
  await before.settled();
  await before.saveState();
  // Left behind by a crash mid-send, and dropped while the bot was down.
  writeFileSync(join(before.dir, INBOX_DIR, `02-midflight.md${SENDING}`), 'may or may not have gone out\n');
  drop(before.dir, '03-waiting.md', 'dropped while the bot was down\n');

  const state = JSON.parse(readFileSync(join(before.dir, RESUME_FILE), 'utf8'));
  const s = await RecordingSession.restore({ state, ...base, cfg });
  s.requeue();
  await s.rejoin();
  assert.equal(readJson(s.dir).inbox, INBOX_DIR);
  await until('the waiting post', () => textChannel.sent.length === 2);
  await until('posted/', () => listing(s.dir, 'posted').length === 2);
  assert.deepEqual(textChannel.sent.map((m) => m.content), ['posted before the restart', 'dropped while the bot was down']);
  assert.deepEqual(listing(s.dir, 'posted'), ['01-done.md', '03-waiting.md']);
  assert.deepEqual(listing(s.dir, 'failed'), ['02-midflight.md']);
  assert.match(readFileSync(inbox(s.dir, 'failed/02-midflight.md.error'), 'utf8'), /may already be in Discord/);

  await s.settled();
  const res = await s.stop('stopped');
  assert.deepEqual(res.chat.map((m) => m.post), ['01-done.md', '03-waiting.md'], 'the restored chat log has both, once each');
  assert.equal(textChannel.sent.length, 2);
});

test('a suspended recording that cannot resume files its leftovers instead of posting them', async () => {
  const { cfg, base, textChannel } = fixture();
  const before = new RecordingSession(base);
  await before.start();
  await before.suspend();
  await before.saveState();
  drop(before.dir, 'late.md', 'nobody is here to read this\n');
  const state = JSON.parse(readFileSync(join(before.dir, RESUME_FILE), 'utf8'));
  const s = await RecordingSession.restore({ state, ...base, cfg });
  s.requeue();
  s.endAtSuspend();
  await s.stop('everyone left while the bot was restarting');
  assert.equal(textChannel.sent.length, 0);
  assert.deepEqual(listing(s.dir, 'failed'), ['late.md']);
});

test('with the inbox off there is no folder and no inbox field', async () => {
  const { base, cfg } = fixture({ inbox: false });
  const s = new RecordingSession({ ...base, cfg });
  await s.start();
  assert.equal(existsSync(inbox(s.dir)), false);
  assert.equal(readJson(s.dir).inbox, undefined);
  await s.stop('stopped');
  assert.equal(basename(s.dir).endsWith('_Office'), true);
});
