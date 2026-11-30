// House vocabulary for Whisper: the names of the people in the call and the
// server's own words (a bot called Scribby, a campaign called Column & Coin),
// handed to faster-whisper with each clip so it spells them the house way
// instead of guessing ("Lelu", "Column and Coing").
//
// Two sources, both optional: a per-server glossary file under the data
// directory, and SCRIBBYDASCRIBE_GLOSSARY for every server. The names come
// from the recording itself (see RecordingSession#vocabulary). Nothing here
// is specific to any one house; the README has an example glossary.

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

/** Where a server's glossary lives: `<dataDir>/glossary/<guildId>.md`, else `default.md`. */
export const GLOSSARY_DIR = 'glossary';

/**
 * Characters, not tokens: Whisper's prompt window holds 224 tokens, and
 * names tokenise badly (two or three characters a token), so this keeps the
 * prompt well under half of it. Beyond this a longer list only slows the
 * decoder and crowds out the audio's own context.
 */
export const MAX_PROMPT_CHARS = 320;

const MAX_TERM_CHARS = 64;

/**
 * Parse a glossary file: one term per line, `#` starts a comment, blank
 * lines are skipped. A term is kept exactly as written (its spelling is the
 * point), minus surrounding whitespace.
 * @param {string} text
 * @returns {string[]}
 */
export function parseGlossary(text) {
  return dedupe(
    text
      .split(/\r?\n/)
      .map((line) => line.replace(/\s#.*$|^#.*$/, '').trim())
      .filter(Boolean),
  );
}

/**
 * Parse SCRIBBYDASCRIBE_GLOSSARY: terms separated by commas.
 * @param {string | undefined | null} raw
 * @returns {string[]}
 */
export function parseGlossaryList(raw) {
  if (!raw) return [];
  return dedupe(raw.split(',').map((t) => t.trim()).filter(Boolean));
}

/**
 * The glossary for one server: its own file if there is one, else the
 * default file, plus the environment's list. A missing or unreadable file is
 * simply no glossary; it never fails a recording.
 * @param {object} o
 * @param {string | null | undefined} o.dataDir
 * @param {string} [o.guildId]
 * @param {string} [o.envList] the SCRIBBYDASCRIBE_GLOSSARY value
 * @returns {Promise<string[]>}
 */
export async function loadGlossary({ dataDir, guildId, envList }) {
  const fromFile = dataDir ? await readGlossaryFile(dataDir, guildId) : [];
  return dedupe([...fromFile, ...parseGlossaryList(envList)]);
}

async function readGlossaryFile(dataDir, guildId) {
  const candidates = [guildId && `${guildId}.md`, 'default.md'].filter(Boolean);
  for (const name of candidates) {
    try {
      return parseGlossary(await readFile(join(dataDir, GLOSSARY_DIR, name), 'utf8'));
    } catch (err) {
      if (err.code !== 'ENOENT') console.warn(`[vocabulary] could not read ${name}: ${err.message}`);
    }
  }
  return [];
}

/**
 * Deduplicate case-insensitively, keeping the first spelling, and drop
 * anything that could not be a term (empty, or absurdly long).
 * @param {Iterable<string>} terms
 * @returns {string[]}
 */
export function dedupe(terms) {
  const seen = new Set();
  const out = [];
  for (const raw of terms) {
    const term = String(raw ?? '').trim();
    if (!term || term.length > MAX_TERM_CHARS) continue;
    const key = term.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(term);
  }
  return out;
}

/**
 * One recording's vocabulary: the names of the people (in the voice channel
 * first, so they survive the cap, then anyone who has spoken or posted) and
 * the glossary, each deduplicated, and names already in the glossary left
 * to the glossary.
 * @param {object} o
 * @param {Iterable<string>} [o.names] display names, most relevant first
 * @param {Iterable<string>} [o.glossary]
 * @returns {{ names: string[], terms: string[] }}
 */
export function buildVocabulary({ names = [], glossary = [] }) {
  const terms = dedupe(glossary);
  const known = new Set(terms.map((t) => t.toLowerCase()));
  return { names: dedupe(names).filter((n) => !known.has(n.toLowerCase())), terms };
}

function list(items) {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;
}

/**
 * The sentence Whisper reads before each clip: natural prose (it is a prompt
 * that pretends to be the transcript so far, not a word list), naming who is
 * in the call and what they talk about. Empty when there is nothing to say.
 * @param {{ names: string[], terms: string[] }} vocabulary
 */
export function renderPrompt({ names, terms }) {
  const one = names.length === 1;
  if (names.length && terms.length) return `In this call, ${list(names)} ${one ? 'talks' : 'talk'} about ${list(terms)}.`;
  if (names.length) return `In this call, ${list(names)} ${one ? 'is' : 'are'} talking.`;
  if (terms.length) return `In this call, people talk about ${list(terms)}.`;
  return '';
}

/**
 * Cap a vocabulary so its prompt fits in maxChars, dropping from the end of
 * whichever list is taking up more room, so a server with a long glossary
 * still gets the people in the call and vice versa.
 * @param {{ names: string[], terms: string[] }} vocabulary
 * @param {number} [maxChars]
 * @returns {{ names: string[], terms: string[] }}
 */
export function capVocabulary({ names, terms }, maxChars = MAX_PROMPT_CHARS) {
  names = [...names];
  terms = [...terms];
  const width = (items) => items.join(', ').length;
  while ((names.length || terms.length) && renderPrompt({ names, terms }).length > maxChars) {
    if (!terms.length || (names.length && width(names) > width(terms))) names.pop();
    else terms.pop();
  }
  return { names, terms };
}

/**
 * What the worker gets with a clip: `prompt`, the sentence for
 * `initial_prompt`, and `hotwords`, the bare terms for faster-whisper's
 * hotwords (the same words, capped the same way). Null when empty, so a
 * call with no names and no glossary is transcribed exactly as before.
 * @param {{ names?: Iterable<string>, glossary?: Iterable<string> }} o
 * @param {number} [maxChars]
 * @returns {{ prompt: string, hotwords: string } | null}
 */
export function vocabularyFor(o, maxChars = MAX_PROMPT_CHARS) {
  const { names, terms } = capVocabulary(buildVocabulary(o), maxChars);
  if (!names.length && !terms.length) return null;
  return { prompt: renderPrompt({ names, terms }), hotwords: [...terms, ...names].join(', ') };
}
