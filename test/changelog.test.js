import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  CHANGELOG_FILE,
  MESSAGE_LIMIT,
  NO_CHANGELOG,
  findEntry,
  loadChangelog,
  loadVersion,
  noSuchRoll,
  parseChangelog,
  renderEntry,
  rollNumber,
  rolls,
  splitMessage,
  summary,
  versionLine,
} from '../src/changelog.js';

const SAMPLE = `# Changelog

Intro paragraph.

## 0.2.0 (unreleased)

### Roll 9: the newest thing

Branch \`roll/9-1201-newest\`, tip: this build.

What changed, in a paragraph.

A second paragraph.

**Config:** \`SOME_VAR\` (default \`1\`).

**How to test**

1. Do the first thing. See the first result.
2. Do the second thing, which
   wraps onto another line.
3. Look in \`/var/lib/x\`.

### Roll 8: an older thing

Branch \`roll/8-1130-older\`, tip \`abc1234\`.

Only a paragraph, no config, no steps.

- Roll 7 (\`roll/7-1130-line\`, tip \`def5678\`): a one-liner. With a second sentence.

## 0.1.0

Released long ago.
`;

test('parseChangelog finds versions, entries, marks, config and steps', () => {
  const log = parseChangelog(SAMPLE);
  assert.deepEqual(log.intro, ['Intro paragraph.']);
  assert.deepEqual(
    log.versions.map((v) => v.version),
    ['0.2.0 (unreleased)', '0.1.0'],
  );
  assert.deepEqual(rolls(log), [9, 8, 7]);
  const nine = findEntry(log, 9);
  assert.equal(nine.title, 'the newest thing');
  assert.equal(nine.branch, 'roll/9-1201-newest');
  assert.equal(nine.commit, 'this build');
  assert.deepEqual(nine.body, ['What changed, in a paragraph.', 'A second paragraph.']);
  assert.equal(nine.config, '`SOME_VAR` (default `1`).');
  assert.deepEqual(nine.steps, [
    'Do the first thing. See the first result.',
    'Do the second thing, which\nwraps onto another line.',
    'Look in `/var/lib/x`.',
  ]);
  assert.equal(nine.version, '0.2.0 (unreleased)');
  const eight = findEntry(log, 8);
  assert.equal(eight.commit, 'abc1234');
  assert.equal(eight.config, null);
  assert.deepEqual(eight.steps, []);
  assert.deepEqual(eight.body, ['Only a paragraph, no config, no steps.']);
  assert.deepEqual(log.versions[1].intro, ['Released long ago.']);
  assert.equal(findEntry(log, 3), null);
});

test('a one-line entry is an entry too, and ends the one before it', () => {
  const log = parseChangelog(SAMPLE);
  const seven = findEntry(log, 7);
  assert.equal(seven.oneLine, true);
  assert.equal(seven.title, 'a one-liner');
  assert.equal(seven.branch, 'roll/7-1130-line');
  assert.equal(seven.commit, 'def5678');
  assert.deepEqual(seven.body, ['a one-liner. With a second sentence.']);
  assert.equal(findEntry(log, 8).body.length, 1, 'the line did not land in roll 8');
});

test('rollNumber takes a number, roll N, a branch name or #N, and nothing else', () => {
  assert.equal(rollNumber('6'), 6);
  assert.equal(rollNumber(' roll 6 '), 6);
  assert.equal(rollNumber('Roll/6-1130-stale-live-sessions'), 6);
  assert.equal(rollNumber('#6'), 6);
  assert.equal(rollNumber('all'), null);
  assert.equal(rollNumber('6a'), null);
  assert.equal(rollNumber(''), null);
  assert.equal(rollNumber(undefined), null);
});

test('the summary names the version and lists the newest entries one per line', () => {
  const s = summary(parseChangelog(SAMPLE), '0.2.0-roll9');
  const lines = s.split('\n');
  assert.equal(lines[0], '**Scribby 0.2.0-roll9**');
  assert.equal(lines[1], 'Changes in 0.2.0 (unreleased):');
  assert.deepEqual(lines.slice(2, 5), ['• Roll 9: the newest thing', '• Roll 8: an older thing', '• Roll 7: a one-liner']);
  assert.match(s, /Earlier: 0\.1\.0\./);
  assert.match(s, /`\/scribe changelog <roll>`/);
  assert.match(s, /`\/scribe changelog all`/);
  assert.match(summary(parseChangelog('# Nothing\n'), null), /unknown version/);
  assert.match(summary(parseChangelog('# Nothing\n'), null), /empty/);
});

test('renderEntry lays out heading, mark, paragraphs, config and numbered steps', () => {
  const log = parseChangelog(SAMPLE);
  const r = renderEntry(findEntry(log, 9));
  const parts = r.split('\n\n');
  assert.equal(parts[0], '**Roll 9: the newest thing**');
  assert.equal(parts[1], '-# branch `roll/9-1201-newest`, tip: this build, in 0.2.0 (unreleased)');
  assert.equal(parts[2], 'What changed, in a paragraph.');
  assert.equal(parts[3], 'A second paragraph.');
  assert.equal(parts[4], '**Config:** `SOME_VAR` (default `1`).');
  assert.equal(parts[5], '**How to test**\n1. Do the first thing. See the first result.\n2. Do the second thing, which\nwraps onto another line.\n3. Look in `/var/lib/x`.');
  assert.match(renderEntry(findEntry(log, 8)), /tip `abc1234`/);
  assert.doesNotMatch(renderEntry(findEntry(log, 8)), /Config|How to test/);
});

test('noSuchRoll lists the rolls there are', () => {
  assert.equal(noSuchRoll(parseChangelog(SAMPLE), '99'), 'No roll 99 in the changelog. It has rolls 9, 8, 7.');
});

test('splitMessage keeps every character and prefers paragraph breaks', () => {
  const paras = Array.from({ length: 12 }, (_, n) => `Paragraph ${n} ${'x'.repeat(300)}`);
  const text = paras.join('\n\n');
  const pieces = splitMessage(text);
  assert.ok(pieces.length > 1);
  for (const p of pieces) {
    assert.ok(p.length <= MESSAGE_LIMIT, `${p.length} chars`);
    assert.ok(p.length > 0);
    assert.match(p, /^Paragraph \d+ /, 'each piece starts at a paragraph');
  }
  assert.equal(pieces.join('\n\n'), text, 'nothing lost');
  // No break to be had: cut at the limit, still losing nothing.
  const wall = 'y'.repeat(4500);
  const hard = splitMessage(wall);
  assert.deepEqual(hard.map((p) => p.length), [2000, 2000, 500]);
  assert.equal(hard.join(''), wall);
  assert.deepEqual(splitMessage('short'), ['short']);
  assert.deepEqual(splitMessage('   '), []);
});

test('versionLine is the small line under help and status', () => {
  assert.equal(versionLine('0.1.2-roll7'), '-# Scribby 0.1.2-roll7');
  assert.equal(versionLine(null), '-# Scribby unknown version');
});

test("the repo's own CHANGELOG.md parses, with an entry per roll from 2 up, each with test steps", async () => {
  const log = await loadChangelog(CHANGELOG_FILE);
  assert.ok(log, 'CHANGELOG.md is in the tree');
  assert.match(log.versions[0].version, /^\d+\.\d+\.\d+/);
  const known = rolls(log);
  for (let n = 1; n <= 7; n++) assert.ok(known.includes(n), `roll ${n} has an entry`);
  for (const v of log.versions) {
    for (const e of v.entries) {
      assert.ok(e.branch?.startsWith(`roll/${e.roll}-`), `roll ${e.roll} names its branch`);
      assert.ok(e.commit, `roll ${e.roll} names its tip`);
      if (e.oneLine) continue;
      assert.ok(e.body.length >= 1, `roll ${e.roll} says what changed`);
      assert.ok(e.config, `roll ${e.roll} lists its config (or says none)`);
      assert.ok(e.steps.length >= 3, `roll ${e.roll} has How-to-test steps`);
      for (const piece of splitMessage(renderEntry(e))) assert.ok(piece.length <= MESSAGE_LIMIT);
    }
  }
  const version = await loadVersion();
  assert.match(version, /^\d+\.\d+\.\d+/);
  // The newest section is the running version's, roll suffix and "(unreleased)" aside.
  assert.equal(log.versions[0].version.split(' ')[0], version.split('-')[0]);
});

test('a build without the file fails soft', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'scribby-changelog-'));
  assert.equal(await loadChangelog(join(dir, 'CHANGELOG.md')), null);
  assert.equal(await loadVersion(join(dir, 'package.json')), null);
  writeFileSync(join(dir, 'package.json'), '{"version":"9.9.9"}');
  assert.equal(await loadVersion(join(dir, 'package.json')), '9.9.9');
  assert.equal(NO_CHANGELOG, 'no changelog in this build');
});
