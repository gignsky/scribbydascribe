import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_MODE,
  DEFAULT_PHRASE,
  JOIN_TEXT_COOLDOWN_MS,
  LIVE_NOTES_LINE,
  MODES,
  greetedMark,
  greeting,
  joinLine,
  noticePlan,
  startNotice,
  textDue,
} from '../src/notice.js';

test('the start notice says what is saved, who can read along, and how to stop', () => {
  const full = startNotice({ channelName: 'Council', starter: '<@1>', recordChat: true, liveNotes: true });
  assert.match(full, /^🔴 \*\*Recording and transcribing Council\*\*, started by <@1>\. /);
  assert.match(full, /every message posted in this server's text channels/);
  assert.ok(full.includes(LIVE_NOTES_LINE));
  assert.equal(LIVE_NOTES_LINE, 'Live notes are on: the Ready Room, and Claude through it, can read this call as it goes.');
  assert.match(full, /Use `\/scribe stop` to end it\.$/);

  const bare = startNotice({ channelName: 'Council', starter: '<@1>', recordChat: false, liveNotes: false });
  assert.doesNotMatch(bare, /text channels/);
  assert.doesNotMatch(bare, /Live notes/);
  assert.match(bare, /Everything said in the channel is being saved\. Use/);
});

test('the start notice is always the one text notice; speaking follows the mode', () => {
  assert.deepEqual(noticePlan({ event: 'start', mode: 'speak' }), { speak: true, text: true });
  assert.deepEqual(noticePlan({ event: 'start', mode: 'both' }), { speak: true, text: true });
  assert.deepEqual(noticePlan({ event: 'start', mode: 'text' }), { speak: false, text: true });
  assert.deepEqual(noticePlan({ event: 'start', mode: 'none' }), { speak: false, text: true });
  assert.deepEqual(noticePlan({ event: 'resume', mode: 'speak' }), { speak: true, text: true });
  assert.deepEqual(noticePlan({ event: 'resume', mode: 'none' }), { speak: false, text: true });
});

test('a joiner is greeted out loud, or with a line, or both, or not at all', () => {
  assert.deepEqual(noticePlan({ event: 'join', mode: 'speak' }), { speak: true, text: false }, 'no text mention per joiner');
  assert.deepEqual(noticePlan({ event: 'join', mode: 'text' }), { speak: false, text: true });
  assert.deepEqual(noticePlan({ event: 'join', mode: 'both' }), { speak: true, text: true });
  assert.deepEqual(noticePlan({ event: 'join', mode: 'none' }), { speak: false, text: false });
});

test('the default is to speak, and an unknown mode falls back to it', () => {
  assert.equal(DEFAULT_MODE, 'speak');
  assert.ok(MODES.includes(DEFAULT_MODE));
  assert.deepEqual(noticePlan({ event: 'join' }), noticePlan({ event: 'join', mode: 'speak' }));
  assert.deepEqual(noticePlan({ event: 'join', mode: 'shout' }), noticePlan({ event: 'join', mode: 'speak' }));
  assert.throws(() => noticePlan({ event: 'leave', mode: 'speak' }), /unknown notice event/);
});

test('the join line is rate-limited, never one per joiner', () => {
  assert.equal(textDue(0, 1_000_000), true, 'never posted yet');
  assert.equal(textDue(1_000_000, 1_000_000 + 1_000), false, 'a second joiner moments later');
  assert.equal(textDue(1_000_000, 1_000_000 + JOIN_TEXT_COOLDOWN_MS - 1), false);
  assert.equal(textDue(1_000_000, 1_000_000 + JOIN_TEXT_COOLDOWN_MS), true);
  assert.equal(textDue(1_000_000, 1_000_000 + 10_000, 10_000), true, 'a custom cooldown');
});

test('the greeting is Scribby\'s, names the person, and says plainly what is happening', () => {
  const g = greeting({ name: 'Gig', channelName: 'Council', recordChat: true });
  assert.match(g, /^Greetings, Gig!/);
  assert.match(g, /Scribby the Scribe/);
  assert.match(g, /Council is being recorded and transcribed, text chat included/);
  assert.doesNotMatch(g, /[{}]/, 'every placeholder filled');

  const everyone = greeting({ name: 'everyone', channelName: 'Council', recordChat: false });
  assert.match(everyone, /^Greetings, everyone!/);
  assert.match(everyone, /Council is being recorded and transcribed, so/);
  assert.doesNotMatch(everyone, /text chat/);
});

test('a configured phrase is used as given, placeholders optional', () => {
  assert.equal(greeting({ phrase: 'Hi {name}, {channel} is on the record{chat}.', name: 'Gig', channelName: 'Office', recordChat: true }), 'Hi Gig, Office is on the record, text chat included.');
  assert.equal(greeting({ phrase: 'Recording!  Mind  your words.', name: 'Gig' }), 'Recording! Mind your words.');
  assert.match(DEFAULT_PHRASE, /\{name\}/);
  assert.match(DEFAULT_PHRASE, /recorded and transcribed/);
});

test('the join line pings nobody and reads the same whoever joins', () => {
  const line = joinLine({ channelName: 'Council', recordChat: true, paused: false });
  assert.doesNotMatch(line, /<@/, 'no mention');
  assert.match(line, /\*\*Council\*\* is being recorded and transcribed \(text chat included\)/);
  assert.match(line, /\/scribe stop/);
  assert.doesNotMatch(joinLine({ channelName: 'Council', recordChat: false, paused: false }), /text chat/);
  assert.match(joinLine({ channelName: 'Council', recordChat: false, paused: true }), /paused right now/);
});

test('the live.md note says who was greeted', () => {
  assert.equal(greetedMark('Gig'), 'Scribby greeted Gig.');
  assert.equal(greetedMark('everyone'), 'Scribby greeted everyone in the call.');
});
