// The inbox: `inbox/` in a session folder, watched while the call goes, so
// something outside the bot (Ready Room) can post into the call. A Markdown
// file dropped there is posted in Discord and lands in the transcript; this
// is the other direction of live.md. The contract for writers is the
// "Posting into a call" section of the README.
//
// This module owns the folder: finding files, parsing them, and moving each
// one to `posted/` or `failed/` exactly once. Posting itself (Discord, the
// session's chat log) is the session's, through the `post` callback.
//
// Only files named `*.md` count, so a writer that writes to any other name
// (`foo.md.tmp`) and renames to `.md` is never read half-written. A file
// being posted is renamed to `*.md.sending` first; if the bot goes down in
// between, the message may or may not have gone out, so a restore files it
// under `failed/` rather than risk posting it twice.

import { watch } from 'node:fs';
import { mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';

export const INBOX_DIR = 'inbox';
export const POSTED_DIR = 'posted';
export const FAILED_DIR = 'failed';
export const SENDING = '.sending';

/** Discord's limit on a message's text. Longer bodies go as a file. */
export const MESSAGE_LIMIT = 2000;
export const DEFAULT_AUTHOR = 'Computer';

/** The three keys a post's front matter may set. Anything else is ignored. */
const KEYS = new Set(['author', 'channel', 'title']);

/** A file that cannot be posted; its message goes in the `.error` sidecar. */
export class PostError extends Error {
  constructor(message) {
    super(message);
    this.name = 'PostError';
  }
}

/** Unquote a front-matter scalar: `"x"`, `'x'` or bare. */
function scalar(raw) {
  const v = raw.trim();
  const m = /^(["'])(.*)\1$/.exec(v);
  return m ? m[2] : v;
}

/**
 * Split a post into its front matter and body.
 *
 * The front matter is optional: a `---` line first, `key: value` lines, and a
 * closing `---`. Only `author`, `channel` and `title` mean anything; values
 * may be quoted. It is a subset of YAML on purpose, so a writer never needs a
 * YAML library to produce it and a reader never needs one to check it.
 *
 * @returns {{ author: string, channel: string|null, title: string|null, body: string }}
 * @throws {PostError} when the front matter is unterminated or not `key: value` lines, or the body is empty
 */
export function parsePost(text) {
  let body = text.replace(/^﻿/, '');
  const meta = { author: DEFAULT_AUTHOR, channel: null, title: null };
  if (/^---[ \t]*\r?\n/.test(body)) {
    const lines = body.split(/\r?\n/);
    let end = -1;
    for (let i = 1; i < lines.length; i++) {
      if (/^---[ \t]*$/.test(lines[i])) {
        end = i;
        break;
      }
      const line = lines[i];
      if (!line.trim() || line.trim().startsWith('#')) continue;
      const m = /^([A-Za-z_][\w-]*)\s*:\s*(.*)$/.exec(line);
      if (!m) throw new PostError(`front matter line ${i + 1} is not "key: value": ${line.trim()}`);
      const [, key, raw] = m;
      if (!KEYS.has(key)) continue;
      const value = scalar(raw);
      if (key === 'channel') {
        if (!/^\d{5,}$/.test(value)) throw new PostError(`channel must be a Discord channel id, got "${value}"`);
        meta.channel = value;
      } else if (value) {
        meta[key] = value;
      }
    }
    if (end < 0) throw new PostError('front matter is never closed: no second "---" line');
    body = lines.slice(end + 1).join('\n');
  }
  body = body.replace(/^\s*\n/, '').trimEnd();
  if (!body.trim()) throw new PostError('the post has no body');
  return { ...meta, body: body + '\n' };
}

/**
 * How a post goes out: as the message text when it fits, otherwise as a
 * `.md` attachment introduced by the title, or the first paragraph.
 * @returns {{ content: string, files?: Array<{ attachment: Buffer, name: string }> }}
 */
export function messageFor({ title, body }, name) {
  const text = body.trimEnd();
  if (text.length <= MESSAGE_LIMIT) return { content: text };
  let lead = title ?? text.split(/\n\s*\n/)[0].replace(/^#+\s*/, '').trim();
  const room = MESSAGE_LIMIT - 2;
  if (lead.length > room) lead = lead.slice(0, room - 1) + '…';
  return { content: lead, files: [{ attachment: Buffer.from(body), name: name.endsWith('.md') ? name : `${name}.md` }] };
}

/**
 * A sweep of `inbox/*.md` in name order: each file is handed to `post`, then
 * moved to `posted/` (returned normally) or `failed/` (threw, with the reason
 * in a `.error` sidecar beside it).
 */
export class Inbox {
  #dir;
  #pollMs;
  #post;
  #held;
  #log;
  #watcher = null;
  #timer = null;
  #pending = false;
  #run = null;
  #stopped = false;
  #first = true;

  /**
   * @param {object} o
   * @param {string} o.dir the `inbox/` folder itself
   * @param {number} o.pollMs how often to list the folder even without a watch event
   * @param {(file: string, post: ReturnType<typeof parsePost>) => Promise<unknown>} o.post posts one file; throw to fail it
   * @param {() => boolean} [o.held] when true, files wait where they are (the recording is paused)
   * @param {(msg: string) => unknown} [o.log]
   */
  constructor({ dir, pollMs, post, held = () => false, log = (m) => console.log(`[inbox] ${m}`) }) {
    this.#dir = dir;
    this.#pollMs = pollMs;
    this.#post = post;
    this.#held = held;
    this.#log = log;
  }

  get dir() {
    return this.#dir;
  }

  /** Create the folders and start watching. Anything already waiting is posted. */
  async start() {
    await mkdir(join(this.#dir, POSTED_DIR), { recursive: true });
    await mkdir(join(this.#dir, FAILED_DIR), { recursive: true });
    this.#stopped = false;
    try {
      this.#watcher = watch(this.#dir, () => this.kick());
      this.#watcher.on('error', (err) => this.#log(`watch failed, polling only: ${err.message}`));
    } catch (err) {
      this.#log(`cannot watch ${this.#dir}, polling only: ${err.message}`);
    }
    this.#timer = setInterval(() => this.kick(), this.#pollMs);
    this.#timer.unref?.();
    this.kick();
  }

  /** Look at the folder soon (a watch event, the poll, or a resume). */
  kick() {
    if (this.#stopped) return;
    this.#pending = true;
    this.#run ??= this.#loop().finally(() => (this.#run = null));
  }

  async #loop() {
    while (this.#pending && !this.#stopped) {
      this.#pending = false;
      try {
        await this.#sweep();
      } catch (err) {
        this.#log(`sweep failed: ${err.message}`);
      }
    }
  }

  /**
   * Stop watching and wait for a post in flight. Files still waiting stay
   * where they are; {@link abandon} files them under `failed/`.
   */
  async stop() {
    this.#stopped = true;
    this.#watcher?.close();
    this.#watcher = null;
    clearInterval(this.#timer);
    this.#timer = null;
    await this.#run;
  }

  /** What is waiting right now, in the order it would be posted. */
  async waiting() {
    let names;
    try {
      names = await readdir(this.#dir);
    } catch {
      return [];
    }
    return names.filter((n) => n.endsWith('.md') && !n.startsWith('.')).sort();
  }

  /**
   * Move every file still waiting to `failed/`, with `why` as the reason,
   * and any `.sending` leftover with its own. Call after {@link stop}.
   */
  async abandon(why) {
    await this.#sweepInterrupted();
    for (const name of await this.waiting()) await this.#fail(join(this.#dir, name), name, why);
  }

  async #sweep() {
    if (this.#first) {
      this.#first = false;
      await this.#sweepInterrupted();
    }
    for (const name of await this.waiting()) {
      if (this.#stopped || this.#held()) return;
      await this.#handle(name);
    }
  }

  /** A `*.md.sending` left by a crash: it may have been posted, so never again. */
  async #sweepInterrupted() {
    let names;
    try {
      names = await readdir(this.#dir);
    } catch {
      return;
    }
    for (const name of names.filter((n) => n.endsWith(SENDING)).sort()) {
      await this.#fail(
        join(this.#dir, name),
        name.slice(0, -SENDING.length),
        'the bot went down while this was being posted, so it may already be in Discord; not posting it again',
      );
    }
  }

  async #handle(name) {
    const file = join(this.#dir, name);
    const sending = file + SENDING;
    try {
      await rename(file, sending);
    } catch (err) {
      if (err.code === 'ENOENT') return; // gone already (a writer renamed it away)
      throw err;
    }
    let text;
    try {
      text = await readFile(sending, 'utf8');
    } catch (err) {
      await this.#fail(sending, name, `could not read the file: ${err.message}`);
      return;
    }
    try {
      const post = parsePost(text);
      await this.#post(name, post);
    } catch (err) {
      await this.#fail(sending, name, err.message);
      this.#log(`${name} failed: ${err.message}`);
      return;
    }
    await rename(sending, await this.#slot(POSTED_DIR, name));
    this.#log(`${name} posted`);
  }

  async #fail(from, name, why) {
    const to = await this.#slot(FAILED_DIR, name);
    await rename(from, to);
    await writeFile(`${to}.error`, `${why}\n`);
  }

  /** A free name under `posted/` or `failed/`, so a name used twice never overwrites. */
  async #slot(sub, name) {
    const taken = new Set(await readdir(join(this.#dir, sub)).catch(() => []));
    if (!taken.has(name)) return join(this.#dir, sub, name);
    const stem = basename(name, '.md');
    for (let n = 2; ; n++) {
      const alt = `${stem}-${n}.md`;
      if (!taken.has(alt)) return join(this.#dir, sub, alt);
    }
  }
}

