// The changelog Scribby can read out: CHANGELOG.md at the repo root, parsed
// into versions and roll entries, and rendered for Discord. The parsing and
// rendering are pure functions of the text; the two loaders at the bottom
// read the files the build ships (CHANGELOG.md, package.json) and never
// throw, so a build without a changelog still runs.
//
// The file's shape (see CHANGELOG.md itself):
//
//   ## 0.1.2 (unreleased)                 a version
//   ### Roll 6: title                     an entry
//   Branch `roll/6-...`, tip `e4a0d71`.   its mark (tip optional)
//   paragraphs                            what changed
//   **Config:** ...                       the configuration it adds
//   **How to test**                       then a numbered list of steps
//   - Roll 1 (`roll/1-...`, tip `abc`): a one-line entry, outside any ###

import { readFile } from 'node:fs/promises';

export const CHANGELOG_FILE = new URL('../CHANGELOG.md', import.meta.url);
export const PACKAGE_FILE = new URL('../package.json', import.meta.url);
/** What the command says when the build has no CHANGELOG.md. */
export const NO_CHANGELOG = 'no changelog in this build';
/** Discord's limit on one message's content. */
export const MESSAGE_LIMIT = 2000;

/**
 * @typedef {object} Entry
 * @property {number} roll
 * @property {string} title
 * @property {string | null} branch
 * @property {string | null} commit
 * @property {string[]} body paragraphs of what changed
 * @property {string | null} config
 * @property {string[]} steps the How-to-test steps, without their numbers
 * @property {string} version the version the entry is under
 * @property {boolean} oneLine true for a `- Roll N (...)` line
 */

/** `Branch \`x\`, tip \`y\`.` -> { branch, commit }; the tip may be words, or missing. */
function parseMark(line) {
  const m = /^Branch `([^`]+)`(?:,\s*tip:?\s*(?:`([^`]+)`|([^.]+)))?\.?\s*$/.exec(line.trim());
  if (!m) return null;
  return { branch: m[1], commit: m[2] ?? m[3]?.trim() ?? null };
}

/** `- Roll 1 (\`branch\`, tip \`abc\`): text` -> an entry, or null. */
function parseOneLine(line, version) {
  const m = /^-\s+Roll\s+(\d+)\s*\(([^)]*)\):\s*(.+)$/.exec(line.trim());
  if (!m) return null;
  const inside = m[2];
  const branch = /`([^`]+)`/.exec(inside)?.[1] ?? null;
  const commit = /tip\s*:?\s*`([^`]+)`/.exec(inside)?.[1] ?? null;
  const text = m[3].trim();
  const title = text.split(/\.\s|\.$/)[0].trim();
  return { roll: Number(m[1]), title, branch, commit, body: [text], config: null, steps: [], version, oneLine: true };
}

/**
 * Parse CHANGELOG.md.
 * @param {string} text
 * @returns {{ title: string | null, intro: string[], versions: Array<{ version: string, intro: string[], entries: Entry[] }> }}
 */
export function parseChangelog(text) {
  const out = { title: null, intro: [], versions: [] };
  let version = null;
  let entry = null;
  let section = 'body'; // 'body' | 'steps'
  let para = [];

  const flushPara = () => {
    if (!para.length) return;
    const p = para.join('\n').trim();
    para = [];
    if (!p) return;
    if (entry) {
      if (section === 'steps') return pushStep(p);
      const mark = parseMark(p);
      if (mark && entry.branch === null && !entry.body.length) {
        Object.assign(entry, mark);
        return;
      }
      const config = /^\*\*Config:?\*\*:?\s*([\s\S]*)$/.exec(p);
      if (config) {
        entry.config = config[1].trim();
        return;
      }
      entry.body.push(p);
    } else if (version) version.intro.push(p);
    else out.intro.push(p);
  };

  const pushStep = (p) => {
    // A numbered item, possibly continued on indented lines; several items
    // can share one paragraph when written without blank lines between.
    for (const item of p.split(/\n(?=\d+\.\s)/)) {
      const m = /^(\d+)\.\s+([\s\S]*)$/.exec(item.trim());
      if (m) entry.steps.push(m[2].replace(/\n\s+/g, '\n').trim());
      else if (entry.steps.length) entry.steps[entry.steps.length - 1] += '\n' + item.trim();
      else entry.body.push(item.trim());
    }
  };

  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trimEnd();
    let m;
    if ((m = /^#\s+(.+)$/.exec(line))) {
      flushPara();
      out.title ??= m[1].trim();
      continue;
    }
    if ((m = /^##\s+(.+)$/.exec(line)) && !line.startsWith('###')) {
      flushPara();
      entry = null;
      section = 'body';
      version = { version: m[1].trim(), intro: [], entries: [] };
      out.versions.push(version);
      continue;
    }
    if ((m = /^###\s+Roll\s+(\d+)\s*:\s*(.+)$/.exec(line))) {
      flushPara();
      version ??= { version: '', intro: [], entries: [] };
      if (!out.versions.includes(version)) out.versions.push(version);
      entry = { roll: Number(m[1]), title: m[2].trim(), branch: null, commit: null, body: [], config: null, steps: [], version: version.version, oneLine: false };
      version.entries.push(entry);
      section = 'body';
      continue;
    }
    if (/^\*\*How to test:?\*\*:?\s*$/.test(line) && entry) {
      flushPara();
      section = 'steps';
      continue;
    }
    // A one-line entry, anywhere under a version; it ends the entry before it.
    if (version && /^-\s+Roll\s+\d+\s*\(/.test(line)) {
      flushPara();
      const one = parseOneLine(line, version.version);
      if (one) {
        entry = null;
        section = 'body';
        version.entries.push(one);
        continue;
      }
    }
    if (line.trim() === '') {
      flushPara();
      continue;
    }
    para.push(line);
  }
  flushPara();
  return out;
}

/** Every roll number in the changelog, newest first. */
export function rolls(changelog) {
  return changelog.versions.flatMap((v) => v.entries.map((e) => e.roll));
}

/** The entry for a roll, in any version, or null. */
export function findEntry(changelog, roll) {
  for (const v of changelog.versions) for (const e of v.entries) if (e.roll === roll) return e;
  return null;
}

/** "6", "roll 6", "roll/6-1130-slug", "#6" -> 6; anything else -> null. */
export function rollNumber(arg) {
  const m = /^\s*(?:#|roll\s*\/?\s*)?(\d+)(?:\s*[-:].*)?\s*$/i.exec(arg ?? '');
  return m ? Number(m[1]) : null;
}

/** The small last line naming the build, under help, status and the changelog. */
export function versionLine(version) {
  return `-# Scribby ${version ?? 'unknown version'}`;
}

/**
 * `/scribe changelog` with no argument: the running version, then the newest
 * version's entries as one line each.
 */
export function summary(changelog, version) {
  const newest = changelog.versions[0];
  const lines = [`**Scribby ${version ?? 'unknown version'}**`];
  if (!newest) return lines.concat('The changelog is empty.').join('\n');
  lines.push(`Changes in ${newest.version}:`);
  for (const e of newest.entries) lines.push(`• Roll ${e.roll}: ${e.title}`);
  const older = changelog.versions.slice(1).map((v) => v.version);
  if (older.length) lines.push(`Earlier: ${older.join(', ')}.`);
  lines.push('', '`/scribe changelog <roll>` shows one in full, with its test steps; `/scribe changelog all` attaches the whole file.');
  return lines.join('\n');
}

/** What `/scribe changelog <roll>` says for a roll that is not in the file. */
export function noSuchRoll(changelog, arg) {
  const known = rolls(changelog);
  return `No roll ${arg} in the changelog. It has roll${known.length === 1 ? '' : 's'} ${known.join(', ')}.`;
}

/** One entry in full, as Discord Markdown: heading, mark, paragraphs, config, numbered steps. */
export function renderEntry(entry) {
  const parts = [`**Roll ${entry.roll}: ${entry.title}**`];
  const mark = [];
  if (entry.branch) mark.push(`branch \`${entry.branch}\``);
  if (entry.commit) mark.push(/^[0-9a-f]{7,40}$/i.test(entry.commit) ? `tip \`${entry.commit}\`` : `tip: ${entry.commit}`);
  if (entry.version) mark.push(`in ${entry.version}`);
  if (mark.length) parts.push(`-# ${mark.join(', ')}`);
  parts.push(...entry.body);
  if (entry.config) parts.push(`**Config:** ${entry.config}`);
  if (entry.steps.length) parts.push('**How to test**\n' + entry.steps.map((s, n) => `${n + 1}. ${s}`).join('\n'));
  return parts.join('\n\n');
}

/**
 * Cut text into messages within Discord's limit, at paragraph breaks
 * where possible, then at line breaks, then wherever it must; nothing is
 * dropped. Every piece is non-empty.
 */
export function splitMessage(text, limit = MESSAGE_LIMIT) {
  const out = [];
  let rest = text.trim();
  while (rest.length > limit) {
    let cut = rest.lastIndexOf('\n\n', limit);
    if (cut < limit / 4) cut = rest.lastIndexOf('\n', limit);
    if (cut < limit / 4) cut = rest.lastIndexOf(' ', limit);
    if (cut < limit / 4) cut = limit;
    const piece = rest.slice(0, cut).trim();
    if (piece) out.push(piece);
    rest = rest.slice(cut).trim();
  }
  if (rest) out.push(rest);
  return out;
}

/**
 * Read and parse the changelog the build ships. Null when there is none (a
 * build made without the file), never a throw.
 */
export async function loadChangelog(file = CHANGELOG_FILE) {
  try {
    return parseChangelog(await readFile(file, 'utf8'));
  } catch {
    return null;
  }
}

/** The running version, from the package.json the build ships; null when it cannot be read. */
export async function loadVersion(file = PACKAGE_FILE) {
  try {
    return JSON.parse(await readFile(file, 'utf8')).version ?? null;
  } catch {
    return null;
  }
}
