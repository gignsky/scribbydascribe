// How people in a call are told they are being recorded, as pure functions.
//
// /scribe start posts one text notice, in the channel the command came from.
// Beyond that, SCRIBBYDASCRIBE_JOIN_NOTICE decides what Scribby does for the
// call as a whole and for each person who joins while it is recording:
//
//   speak  Scribby says a greeting over the call (text-to-speech), on start,
//          once per joiner, and when a recording resumes after a restart.
//   text   a short line in the voice channel's chat instead, with no
//          mention, and at most one every JOIN_TEXT_COOLDOWN_MS, so a busy
//          call is not flooded.
//   both   speak, and post the line as well.
//   none   the start notice only.

export const MODES = ['speak', 'text', 'both', 'none'];
export const DEFAULT_MODE = 'speak';

/**
 * What Scribby says. `{name}` is who is being greeted ("everyone" for the
 * whole call), `{channel}` the voice channel, and `{chat}` is
 * ", text chat included" when chat is recorded too, else nothing.
 */
export const DEFAULT_PHRASE =
  'Greetings, {name}! Scribby the Scribe here, quill inked and ready. ' +
  '{channel} is being recorded and transcribed{chat}, so everything you say goes in the book. ' +
  'Speak clearly; I write down exactly what I hear.';

/** espeak-ng's received-pronunciation English: a scribe should sound the part. */
export const DEFAULT_VOICE = 'en-gb-x-rp';

/** In text/both mode, the gap between two join lines in chat. */
export const JOIN_TEXT_COOLDOWN_MS = 5 * 60_000;

/** The events a notice can be for. */
export const EVENTS = ['start', 'join', 'resume'];

/** The start notice's sentence about live notes: who can read along, and that they can. */
export const LIVE_NOTES_LINE = 'Live notes are on: the Ready Room, and Claude through it, can read this call as it goes.';

/**
 * The one text notice `/scribe start` posts, in the channel it was run in.
 * @param {{ channelName: string, starter: string, recordChat: boolean, liveNotes: boolean }} o
 *   starter is how the person is named in the notice (a mention, usually)
 */
export function startNotice({ channelName, starter, recordChat, liveNotes }) {
  return (
    `🔴 **Recording and transcribing ${channelName}**, started by ${starter}. ` +
    (recordChat
      ? `Everything said in the channel, and every message posted in this server's text channels, is being saved. `
      : `Everything said in the channel is being saved. `) +
    (liveNotes ? `${LIVE_NOTES_LINE} ` : '') +
    'Use `/scribe stop` to end it.'
  );
}

/**
 * What to do for an event: whether to say the greeting over the call, and
 * whether the event wants a text line beyond the start notice. For 'join',
 * `text` still has to pass {@link textDue}; for 'start' and 'resume' it is
 * the one notice their reply already is.
 * @param {{ event: 'start' | 'join' | 'resume', mode?: string }} o
 * @returns {{ speak: boolean, text: boolean }}
 */
export function noticePlan({ event, mode = DEFAULT_MODE }) {
  if (!EVENTS.includes(event)) throw new Error(`unknown notice event "${event}"`);
  if (!MODES.includes(mode)) mode = DEFAULT_MODE;
  const speak = mode === 'speak' || mode === 'both';
  if (event === 'join') return { speak, text: mode === 'text' || mode === 'both' };
  return { speak, text: true };
}

/** Whether enough time has passed since the last join line to post another. */
export function textDue(lastTextAt, now = Date.now(), cooldownMs = JOIN_TEXT_COOLDOWN_MS) {
  return !lastTextAt || now - lastTextAt >= cooldownMs;
}

/** Fill the greeting phrase in for one person (or "everyone"). */
export function greeting({ phrase = DEFAULT_PHRASE, name = 'everyone', channelName = 'this call', recordChat = false }) {
  return phrase
    .replaceAll('{name}', name)
    .replaceAll('{channel}', channelName)
    .replaceAll('{chat}', recordChat ? ', text chat included' : '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * The short text line for people joining mid-recording: no mention, so it
 * pings nobody, and the same line whoever joins, so it can be posted once
 * for several joiners.
 */
export function joinLine({ channelName, recordChat, paused }) {
  const what = recordChat ? ' (text chat included)' : '';
  const state = paused ? ', paused right now until someone runs `/scribe resume`' : '';
  return `🔴 **${channelName}** is being recorded and transcribed${what}${state}. If you'd rather not be, leave the call or ask for \`/scribe stop\`.`;
}

/** The live.md note that Scribby greeted someone, so the transcript shows they were told. */
export function greetedMark(name) {
  return name === 'everyone' ? 'Scribby greeted everyone in the call.' : `Scribby greeted ${name}.`;
}
