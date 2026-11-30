// Text attachments posted in chat during a recording: which ones are worth
// keeping, where they are saved in the session folder, and how their content
// is shown under the chat line in live.md and the transcript.
//
// Discord's CDN links expire (`?ex=...` in the URL), so a message's
// attachments recorded as links alone are gone from the record within a day
// or so. A Markdown or text file posted into the call (notes, a handout, a
// JSON dump) is small and is what the poster wanted in the log, so it is
// downloaded as soon as the message arrives and inlined. Images, audio and
// anything over the size cap stay links.

import { mkdir, writeFile } from 'node:fs/promises';
import { extname, join } from 'node:path';

/** Where saved attachments go, relative to the session folder. */
export const ATTACHMENTS_DIR = 'attachments';

const TEXT_EXTENSIONS = new Set(['.md', '.markdown', '.txt', '.json', '.csv']);
const MARKDOWN_EXTENSIONS = new Set(['.md', '.markdown']);
/** How long a download may take before it is given up as failed. */
const FETCH_TIMEOUT_MS = 30_000;

/** Whether an attachment is text we would inline: by content type, or by name. */
export function isTextAttachment({ name, contentType }) {
  const type = (contentType ?? '').split(';')[0].trim().toLowerCase();
  if (type.startsWith('text/') || type === 'application/json') return true;
  return TEXT_EXTENSIONS.has(extname(name ?? '').toLowerCase());
}

/** Whether a saved attachment is Markdown, to be quoted rather than fenced. */
export function isMarkdown(name) {
  return MARKDOWN_EXTENSIONS.has(extname(name ?? '').toLowerCase());
}

/**
 * Whether an attachment is to be downloaded: text, and within the cap. A
 * cap of 0 turns saving off. Discord always reports an attachment's size;
 * one that somehow has none is tried, and the download checks the bytes.
 */
export function shouldSave(attachment, maxBytes) {
  if (!(maxBytes > 0)) return false;
  if (!isTextAttachment(attachment)) return false;
  return !(attachment.size > maxBytes);
}

/**
 * A filesystem-safe version of an attachment's name: no path separators, no
 * leading dots (so `../x` becomes `x`, never a step out of the folder), and
 * not unreasonably long. The extension survives where there is one.
 */
export function safeAttachmentName(name) {
  const cleaned = String(name ?? '')
    .replace(/[^\p{L}\p{N}._-]+/gu, '_')
    .replace(/^[._]+/, '')
    .replace(/_+$/, '');
  if (!cleaned) return 'attachment';
  if (cleaned.length <= 100) return cleaned;
  const ext = extname(cleaned).slice(0, 10);
  return cleaned.slice(0, 100 - ext.length) + ext;
}

/** The session-relative path a message's attachment is saved at. */
export function attachmentPath(messageId, name) {
  return join(ATTACHMENTS_DIR, `${messageId}-${safeAttachmentName(name)}`);
}

/**
 * Download one attachment into the session folder. Resolves with the
 * session-relative `path`, the `bytes` written and the `content` as text;
 * rejects with a reason (HTTP status, over the cap, network) and leaves no
 * file behind.
 * @param {object} o
 * @param {string} o.dir the session folder
 * @param {string} o.messageId
 * @param {{name:string, url:string}} o.attachment
 * @param {number} o.maxBytes
 * @param {typeof fetch} [o.fetch] for tests
 */
export async function saveAttachment({ dir, messageId, attachment, maxBytes, fetch = globalThis.fetch }) {
  const res = await fetch(attachment.url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const declared = Number(res.headers?.get?.('content-length'));
  if (declared > maxBytes) throw new Error(`${declared} bytes is over the ${maxBytes} byte cap`);
  const body = Buffer.from(await res.arrayBuffer());
  if (body.length > maxBytes) throw new Error(`${body.length} bytes is over the ${maxBytes} byte cap`);
  const path = attachmentPath(messageId, attachment.name);
  await mkdir(join(dir, ATTACHMENTS_DIR), { recursive: true });
  await writeFile(join(dir, path), body);
  return { path, bytes: body.length, content: body.toString('utf8') };
}

/** A fence long enough that the content cannot close it early. */
function fenceFor(content) {
  const longest = Math.max(2, ...[...content.matchAll(/`{3,}/g)].map((m) => m[0].length));
  return '`'.repeat(longest + 1);
}

function fenceLanguage(name) {
  const ext = extname(name ?? '').toLowerCase().slice(1);
  return ['json', 'csv', 'txt'].includes(ext) ? (ext === 'txt' ? 'text' : ext) : '';
}

/**
 * A saved text attachment as a block to sit under its chat line: a heading
 * line `📎 **name**`, then the content, quoted (`> `) when it is Markdown so
 * it reads as a document inside the transcript, or fenced otherwise so a
 * JSON dump or a CSV stays verbatim. Ends with a blank line, like every
 * other block in the transcript.
 *
 * With `maxLines`, only that many lines of the content are shown and a note
 * points at the saved file for the rest (live.md); without it everything
 * goes in (the transcript).
 * @param {{name:string, path?:string, bytes?:number}} attachment
 * @param {string} content
 * @param {{maxLines?: number, heading?: string}} [o]
 */
export function renderAttachment(attachment, content, { maxLines = Infinity, heading } = {}) {
  const text = content.replace(/\r\n?/g, '\n').replace(/\n+$/, '');
  const all = text ? text.split('\n') : [];
  const shown = all.slice(0, maxLines);
  const left = all.length - shown.length;
  const head = heading ?? `📎 **${attachment.name}**`;
  const lines = [head];
  if (isMarkdown(attachment.name)) {
    lines.push('>', ...shown.map((l) => (l ? `> ${l}` : '>')));
    if (left > 0) lines.push('>', `> _… ${left} more line(s) in ${attachment.path}._`);
  } else {
    const fence = fenceFor(shown.join('\n'));
    lines.push(`${fence}${fenceLanguage(attachment.name)}`, ...shown, fence);
    if (left > 0) lines.push(`_… ${left} more line(s) in ${attachment.path}._`);
  }
  return lines.join('\n') + '\n';
}
