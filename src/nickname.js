// Scribby's name while it records: "<name> (recording)", so a glance at the
// member list says what it is doing. The nickname it had comes back when
// the recording ends. A restart keeps it on, because the recording carries
// on; a crash leaves it on, and the next start takes it off wherever
// nothing is being recorded. Needs the Change Nickname permission; without
// it the caller logs once and the name stays as it is.

export const SUFFIX = ' (recording)';
/** Discord's nickname limit. */
export const MAX_NICKNAME = 32;

/** Whether a nickname is the recording one. */
export function isRecordingNick(nick) {
  return typeof nick === 'string' && nick.endsWith(SUFFIX);
}

/** The name without the suffix; unchanged when it has none. */
export function plainName(name) {
  return isRecordingNick(name) ? name.slice(0, -SUFFIX.length) : name;
}

/** `<name> (recording)`, the name cut to keep the whole within Discord's limit. */
export function recordingNick(name) {
  const base = plainName(name).trim();
  return base.slice(0, MAX_NICKNAME - SUFFIX.length).trimEnd() + SUFFIX;
}

/**
 * A guild member as far as this module needs one: discord.js's GuildMember,
 * or a stand-in in tests.
 * @typedef {{ nickname: string | null, displayName: string, user: { username: string, displayName?: string }, setNickname(nick: string | null, reason?: string): Promise<unknown> }} Me
 */

/**
 * What to put back after a recording whose previous nickname nobody wrote
 * down (a restart, a crash): the name under the suffix, or no nickname at
 * all when that is just the account's own name.
 * @param {Me} me
 */
function under(me) {
  const base = plainName(me.nickname ?? '');
  return base && base !== me.user.username && base !== me.user.displayName ? base : null;
}

/**
 * Put the recording nickname on, if it is not on already. Resolves to the
 * nickname to restore afterwards (null for none). Rejects with what
 * setNickname rejects with, typically Missing Permissions.
 * @param {Me} me
 * @returns {Promise<string | null>}
 */
export async function wearRecordingNick(me, reason = 'recording') {
  const current = me.nickname ?? null;
  const previous = isRecordingNick(current) ? under(me) : current;
  const nick = recordingNick(me.displayName);
  if (current !== nick) await me.setNickname(nick, reason);
  return previous;
}

/**
 * Take the recording nickname off. `previous` is what {@link wearRecordingNick}
 * resolved to; leave it undefined when it was never known, and the name
 * under the suffix is used. A nickname that is not the recording one is
 * left alone in that case: someone changed it on purpose.
 * @param {Me} me
 * @param {string | null | undefined} previous
 * @returns {Promise<boolean>} whether anything was changed
 */
export async function restoreNick(me, previous, reason = 'recording ended') {
  const current = me.nickname ?? null;
  if (previous === undefined) {
    if (!isRecordingNick(current)) return false;
    previous = under(me);
  }
  if (current === previous) return false;
  await me.setNickname(previous, reason);
  return true;
}
