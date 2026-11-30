import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  MAX_PROMPT_CHARS,
  buildVocabulary,
  capVocabulary,
  loadGlossary,
  parseGlossary,
  parseGlossaryList,
  renderPrompt,
  vocabularyFor,
} from '../src/vocabulary.js';

test('parseGlossary takes one term per line, with comments and blanks ignored', () => {
  const text = ['# the house', 'Scribby', '', 'Column & Coin   # the campaign', '  Majórem Glóriam  ', 'scribby', '#', 'Lord Gig'].join('\n');
  assert.deepEqual(parseGlossary(text), ['Scribby', 'Column & Coin', 'Majórem Glóriam', 'Lord Gig']);
});

test('parseGlossary keeps a # inside a term', () => {
  assert.deepEqual(parseGlossary('C#\nTable #3\n'), ['C#', 'Table']);
});

test('parseGlossaryList splits SCRIBBYDASCRIBE_GLOSSARY on commas', () => {
  assert.deepEqual(parseGlossaryList(' Scribby, Ready Room ,,MusicBrainz '), ['Scribby', 'Ready Room', 'MusicBrainz']);
  assert.deepEqual(parseGlossaryList(''), []);
  assert.deepEqual(parseGlossaryList(undefined), []);
});

test('loadGlossary prefers the guild file, falls back to default.md, and adds the env list', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'scribbydascribe-glossary-'));
  assert.deepEqual(await loadGlossary({ dataDir, guildId: 'g1', envList: 'Lord Gig' }), ['Lord Gig'], 'no files: just the env list');

  mkdirSync(join(dataDir, 'glossary'));
  writeFileSync(join(dataDir, 'glossary', 'default.md'), '# everyone\nScribby\n');
  assert.deepEqual(await loadGlossary({ dataDir, guildId: 'g1', envList: '' }), ['Scribby']);

  writeFileSync(join(dataDir, 'glossary', 'g1.md'), 'Column & Coin\nscribby\n');
  assert.deepEqual(await loadGlossary({ dataDir, guildId: 'g1', envList: 'Lilu, Scribby' }), ['Column & Coin', 'scribby', 'Lilu']);
  assert.deepEqual(await loadGlossary({ dataDir, guildId: 'g2', envList: '' }), ['Scribby'], 'another server gets the default');
  assert.deepEqual(await loadGlossary({ dataDir: null, guildId: 'g1', envList: 'Lilu' }), ['Lilu'], 'no data dir: env only');
});

test('buildVocabulary dedupes names, and leaves a name the glossary spells to the glossary', () => {
  const v = buildVocabulary({ names: ['Lilu', 'lilu', 'Lord Gig', '', 'Scribby'], glossary: ['Scribby', 'Column & Coin', 'scribby'] });
  assert.deepEqual(v, { names: ['Lilu', 'Lord Gig'], terms: ['Scribby', 'Column & Coin'] });
});

test('renderPrompt is one natural sentence, in each shape', () => {
  assert.equal(renderPrompt({ names: ['Lilu', 'Lord Gig'], terms: ['Scribby', 'Column & Coin', 'MusicBrainz'] }), 'In this call, Lilu and Lord Gig talk about Scribby, Column & Coin and MusicBrainz.');
  assert.equal(renderPrompt({ names: ['Lilu'], terms: [] }), 'In this call, Lilu is talking.');
  assert.equal(renderPrompt({ names: ['Lilu', 'Lord Gig'], terms: [] }), 'In this call, Lilu and Lord Gig are talking.');
  assert.equal(renderPrompt({ names: ['Lilu'], terms: ['Scribby'] }), 'In this call, Lilu talks about Scribby.');
  assert.equal(renderPrompt({ names: [], terms: ['Scribby'] }), 'In this call, people talk about Scribby.');
  assert.equal(renderPrompt({ names: [], terms: [] }), '');
});

test('capVocabulary keeps the prompt under the cap, trimming the longer list first', () => {
  const names = Array.from({ length: 30 }, (_, i) => `Player Number ${i}`);
  const terms = ['Scribby', 'Column & Coin'];
  const capped = capVocabulary({ names, terms }, 160);
  assert.ok(renderPrompt(capped).length <= 160, renderPrompt(capped));
  assert.deepEqual(capped.terms, terms, 'the short glossary survives a crowd');
  assert.ok(capped.names.length > 0 && capped.names.length < names.length);
  assert.deepEqual(capped.names, names.slice(0, capped.names.length), 'names are dropped from the end');

  const many = Array.from({ length: 200 }, (_, i) => `Term${i}`);
  const other = capVocabulary({ names: ['Lilu', 'Lord Gig'], terms: many }, 200);
  assert.ok(renderPrompt(other).length <= 200);
  assert.deepEqual(other.names, ['Lilu', 'Lord Gig'], 'the people in the call survive a long glossary');
});

test('capVocabulary never loops forever on a single oversized term', () => {
  assert.deepEqual(capVocabulary({ names: ['x'.repeat(60)], terms: [] }, 10), { names: [], terms: [] });
});

test('vocabularyFor gives the worker a prompt and hotwords, or null when there is nothing', () => {
  assert.equal(vocabularyFor({ names: [], glossary: [] }), null);
  assert.equal(vocabularyFor({}), null);
  const v = vocabularyFor({ names: ['Lilu'], glossary: ['Scribby', 'Majórem Glóriam'] });
  assert.equal(v.prompt, 'In this call, Lilu talks about Scribby and Majórem Glóriam.');
  assert.equal(v.hotwords, 'Scribby, Majórem Glóriam, Lilu');
});

test('the default cap stays well under the 224-token prompt window', () => {
  // Names tokenise at two or three characters a token; even at two, the cap
  // is under 160 tokens, and the hotwords are shorter still.
  assert.ok(MAX_PROMPT_CHARS / 2 < 224 * 0.75, `${MAX_PROMPT_CHARS} chars`);
  const names = Array.from({ length: 40 }, (_, i) => `Majórem Glóriam ${i}`);
  const v = vocabularyFor({ names, glossary: names.map((n) => `${n} the Term`) });
  assert.ok(v.prompt.length <= MAX_PROMPT_CHARS);
  assert.ok(v.hotwords.length <= MAX_PROMPT_CHARS);
});
