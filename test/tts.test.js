// Scribby's voice: espeak-ng -> ffmpeg -> PCM -> an AudioPlayer, and what
// happens when any of that is missing. The synthesis and playback tests
// need espeak-ng and ffmpeg and are skipped with SCRIBBYDASCRIBE_SKIP_E2E=1,
// like the Whisper round trip; the failure paths run anywhere.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { Announcer, durationMs, synthesize } from '../src/tts.js';
import { DEFAULT_VOICE } from '../src/notice.js';

const have = (cmd, args) => spawnSync(cmd, args).status === 0;
const ready = !process.env.SCRIBBYDASCRIBE_SKIP_E2E && have('espeak-ng', ['--version']) && have('ffmpeg', ['-version']);
const skip = !ready && 'espeak-ng / ffmpeg missing or SCRIBBYDASCRIBE_SKIP_E2E set';

function quietLog() {
  const lines = [];
  return { lines, error: (...a) => lines.push(a.join(' ')) };
}

/** Enough of a VoiceConnection for an Announcer: it takes a player. */
function fakeConnection() {
  const c = { players: [] };
  c.subscribe = (player) => {
    c.players.push(player);
    return { player, connection: c, unsubscribe() {} };
  };
  return c;
}

test('a phrase becomes 48 kHz stereo PCM of a plausible length', { skip }, async () => {
  const pcm = await synthesize('Greetings, everyone! Scribby the Scribe here.', { voice: DEFAULT_VOICE });
  assert.ok(pcm.length > 0);
  assert.equal(pcm.length % 4, 0, 'whole stereo s16le frames');
  const ms = durationMs(pcm);
  assert.ok(ms > 1_000 && ms < 10_000, `${ms} ms for a short sentence`);
  assert.ok(pcm.some((b) => b !== 0), 'not silence');
});

test('an announcer plays phrases one after another and reports each as said', { skip, timeout: 60_000 }, async () => {
  const log = quietLog();
  const a = new Announcer({ ttsVoice: DEFAULT_VOICE, ttsSpeed: 300 }, { log });
  const c = fakeConnection();
  const expected = durationMs(await synthesize('One.', { voice: DEFAULT_VOICE, speed: 300 }));
  const order = [];
  const t0 = Date.now();
  const first = a.say(c, 'One.').then((ok) => (order.push(['one', Date.now() - t0]), ok));
  const second = a.say(c, 'Two.').then((ok) => (order.push(['two', Date.now() - t0]), ok));
  assert.deepEqual(await Promise.all([first, second]), [true, true]);
  assert.deepEqual(order.map(([n]) => n), ['one', 'two'], 'the second waits for the first');
  assert.ok(order[0][1] >= expected * 0.8, `"One." (${expected} ms) was played to the end, not skipped (${order[0][1]} ms)`);
  assert.equal(c.players.length, 1, 'one player, subscribed once');
  assert.deepEqual(log.lines, []);

  // Cut off mid-phrase: not said.
  const cut = a.say(c, 'A longer sentence that will be stopped before it ends.');
  setTimeout(() => a.stop(), 300);
  assert.equal(await cut, false);
  assert.match(log.lines[0], /cut off/);
});

test('a missing espeak-ng is logged and reported, never thrown', async () => {
  const log = quietLog();
  const a = new Announcer({ espeak: '/nonexistent/espeak-ng', ttsVoice: 'en' }, { log });
  assert.equal(await a.say(fakeConnection(), 'Hello.'), false);
  assert.equal(log.lines.length, 1);
  assert.match(log.lines[0], /could not say "Hello\."/);
  assert.match(log.lines[0], /espeak-ng/);
  assert.equal(await a.say(null, 'Hello.'), false, 'no connection');
  assert.equal(log.lines.length, 2);
});

test('an unknown voice is a failure to say, not a crash', { skip }, async () => {
  const log = quietLog();
  const a = new Announcer({ ttsVoice: 'no-such-voice-xyz' }, { log });
  const ok = await a.say(fakeConnection(), 'Hello.');
  // espeak-ng falls back to a default voice for an unknown one on some
  // builds and fails on others; either way the answer is a boolean.
  assert.equal(typeof ok, 'boolean');
  if (!ok) assert.match(log.lines[0], /could not say/);
});

test('a connection that will not take a player is a failure to say', { skip }, async () => {
  const log = quietLog();
  const a = new Announcer({ ttsVoice: DEFAULT_VOICE, ttsSpeed: 300 }, { log });
  assert.equal(await a.say({ subscribe: () => undefined }, 'Hello.'), false);
  assert.match(log.lines[0], /would not take an audio player/);
});

test('a session that cannot speak says so, and still notes who was told', async () => {
  const { mkdtempSync, readFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { RecordingSession } = await import('../src/session.js');
  const { greetedMark } = await import('../src/notice.js');
  const connects = [];
  const s = new RecordingSession({
    cfg: { ffmpeg: 'ffmpeg', minClipMs: 400, silenceMs: 800, maxClipMs: 30_000, joinNotice: 'speak', espeak: '/nonexistent/espeak-ng', inbox: false },
    transcriber: {},
    voiceChannel: { id: 'v', name: 'Council', guild: { id: 'g', name: 'Realm', members: { cache: new Map() } } },
    textChannel: {},
    startedBy: { tag: 'gig' },
    connect: async (_channel, o) => (connects.push(o), { on() {}, destroy() {}, subscribe: () => undefined, receiver: { speaking: { users: new Map(), on() {} } } }),
  });
  s.dir = mkdtempSync(join(tmpdir(), 'scribbydascribe-say-'));
  s.startedAt = Date.now() - 5_000;
  assert.equal(s.speaks, true);
  await s.rejoin();
  assert.deepEqual(connects, [{ selfMute: false }], 'joins unmuted when it is going to speak');

  const errors = [];
  const orig = console.error;
  console.error = (...a) => errors.push(a.join(' '));
  try {
    assert.equal(await s.say('Greetings!'), false);
  } finally {
    console.error = orig;
  }
  assert.equal(errors.length, 1);
  assert.match(errors[0], /\[tts\] could not say/);
  s.mark(greetedMark('Gig'));
  await s.stop('done');
  assert.match(readFileSync(join(s.dir, 'live.md'), 'utf8'), /_\[00:00:0\d\] Scribby greeted Gig\._/);
  assert.equal(await s.say('Too late.'), false, 'nothing is said after the stop');
});

test('a session that is not going to speak joins muted', async () => {
  const { mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { RecordingSession } = await import('../src/session.js');
  const connects = [];
  const s = new RecordingSession({
    cfg: { ffmpeg: 'ffmpeg', joinNotice: 'text', inbox: false },
    transcriber: {},
    voiceChannel: { id: 'v', name: 'Council', guild: { id: 'g', name: 'Realm', members: { cache: new Map() } } },
    textChannel: {},
    startedBy: { tag: 'gig' },
    connect: async (_channel, o) => (connects.push(o), { on() {}, destroy() {}, receiver: { speaking: { users: new Map(), on() {} } } }),
  });
  s.dir = mkdtempSync(join(tmpdir(), 'scribbydascribe-muted-'));
  s.startedAt = Date.now();
  assert.equal(s.speaks, false);
  await s.rejoin();
  assert.deepEqual(connects, [{ selfMute: true }]);
});
