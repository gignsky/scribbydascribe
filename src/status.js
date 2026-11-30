// The words behind /scribe help and /scribe status. Pure functions of a
// session snapshot (RecordingSession#snapshot), so they are easy to test.

import { clock } from './output.js';
import { versionLine } from './changelog.js';

export const HELP = [
  '**scribbydascribe** records this server\'s voice calls and writes a transcript labelled by speaker.',
  '',
  '`/scribe start`: join your voice channel and start recording, along with messages posted in this server\'s text channels. Scribby says so to the call, and greets anyone who joins later.',
  '`/scribe pause`: stop capturing but stay in the call. Nothing said or posted while paused is saved.',
  '`/scribe resume`: start capturing again after a pause.',
  '`/scribe stop`: end the recording. A progress message keeps count of the transcription backlog until the transcript is posted here.',
  '`/scribe status`: what is being recorded and whether transcription is keeping up, or how far along a stopped recording\'s transcript is, with a rough time left.',
  '`/scribe export`: pick past sessions and get their transcripts combined into one JSONL, CSV or Markdown file, or get their call audio.',
  '`/scribe transpose @user [names]`: split that account\'s shared mic into named party members, best-effort by voice (e.g. `Alice, Bob`). Leave names blank to stop splitting them. Offers to re-split a past recording of theirs too.',
  '`/scribe changelog [roll]`: what changed in this build, one line per roll; give a roll number for its full entry with the steps to test it, or `all` for the whole changelog as a file.',
  '`/scribe help`: this message.',
  '`/roll [dice] [for]`: roll dice, like `d20`, `2d6+3`, `4d6kh3` (keep the highest 3) or `2d20kh1+5` (advantage). A roll made during a recording goes into its transcript.',
  '',
  'The bot also stops by itself two minutes after everyone has left the call.',
  'After a stop, the transcript is posted here as `transcript.md`.',
].join('\n');

/** The help text, ending with the line that names the running build. */
export function helpText(version) {
  return `${HELP}\n${versionLine(version)}`;
}

/** A text progress bar, e.g. `▓▓▓▓▓▓░░░░ 60%`. */
export function bar(done, total, width = 10) {
  const f = total > 0 ? Math.min(1, Math.max(0, done / total)) : 1;
  const n = Math.round(f * width);
  return `${'▓'.repeat(n)}${'░'.repeat(width - n)} ${Math.floor(f * 100)}%`;
}

/**
 * Time left to transcribe the backlog. After a stop, from the rate audio has
 * been getting through since; before that, or until the stop has given enough
 * to go on, from the worker's measured speed (`rate`, audio ms per ms). Null
 * when there is nothing to go on yet.
 */
export function etaMs(snap, now) {
  const left = snap.audioMs - snap.audioDoneMs;
  if (left <= 0) return 0;
  if (snap.modelLoading) return null;
  if (snap.drain) {
    const elapsed = now - snap.drain.atMs;
    const done = snap.audioDoneMs - snap.drain.audioDoneMs;
    if (elapsed >= 5_000 && done > 0) return Math.round((left / done) * elapsed);
  }
  return snap.rate > 0 ? Math.round(left / snap.rate) : null;
}

function roughly(ms) {
  if (ms < 60_000) return 'under a minute';
  const min = Math.round(ms / 60_000);
  return min === 1 ? 'about 1 minute' : `about ${min} minutes`;
}

const LOADING = '\n⌛ The speech model is still loading; transcription starts once it is ready.';

/** While recording: how far transcription lags behind the call, if at all. */
function backlog(s, now) {
  const clips = s.clips - s.clipsDone;
  const left = s.audioMs - s.audioDoneMs;
  if (clips <= 0) return 'transcription is keeping up.';
  const eta = etaMs(s, now);
  return (
    `${clips} clip(s) waiting to transcribe` +
    (left > 0 ? ` (${clock(left)} of audio${eta ? `, ${roughly(eta)} to catch up` : ''})` : '') +
    '.'
  );
}

function soFar(s) {
  return `${s.speakers} speaker(s), ${s.lines} line(s)` + (s.chat ? `, ${s.chat} chat message(s)` : '') + ' so far';
}

/** One session's status line(s). */
export function describe(s, now = Date.now()) {
  const paused = s.pausedMs > 0 ? ` (${clock(s.pausedMs)} of it paused)` : '';
  const loading = s.modelLoading ? LOADING : '';

  switch (s.phase) {
    case 'recording':
      return (
        `🔴 Recording **${s.channelName}** for ${clock(s.durationMs)}${paused}: ` +
        `${soFar(s)}; ${backlog(s, now)}` +
        loading
      );
    case 'paused':
      return (
        `⏸️ **${s.channelName}** is paused` +
        (s.pausedBy ? ` by ${s.pausedBy}` : '') +
        ` (for ${clock(s.pausedForMs)}). Nothing is being recorded; \`/scribe resume\` continues. ` +
        `Session ${clock(s.durationMs)}${paused}, ${soFar(s)}.`
      );
    case 'transcribing': {
      const eta = etaMs(s, now);
      return (
        `⏳ Recording of **${s.channelName}** stopped (${s.reason}); finishing the transcript.\n` +
        `Transcribing: ${bar(s.audioDoneMs, s.audioMs)}, ` +
        `${s.clipsDone} of ${s.clips} clip(s) done, ${clock(s.audioMs - s.audioDoneMs)} of audio left` +
        (eta === null ? '.' : `, ${roughly(eta)} to go.`) +
        `\n${s.lines} line(s) transcribed so far.` +
        loading
      );
    }
    case 'writing':
      return `📝 Recording of **${s.channelName}** stopped (${s.reason}). Transcription done; writing the transcript files.`;
    case 'tracks':
      return `🎚️ Recording of **${s.channelName}** stopped (${s.reason}). Transcript written; building the per-speaker audio tracks.`;
    case 'done':
      return `📤 Recording of **${s.channelName}** is finished; posting the transcript.`;
    default:
      return `**${s.channelName}**: ${s.phase}`;
  }
}

/**
 * The line a stopped recording's progress message ends on once its
 * transcript is out.
 * @param {{ channelName: string, lines: number, failed?: number, posted: boolean }} r
 */
export function finishedLine(r) {
  return r.posted
    ? `✅ Transcript of **${r.channelName}** finished and posted: ${r.lines} line(s)` +
        (r.failed ? `, ${r.failed} clip(s) failed` : '') +
        '.'
    : `⚠️ Transcript of **${r.channelName}** finished (${r.lines} line(s)), but it could not be posted. It is saved on the host.`;
}

/**
 * `/scribe status` when nothing is recording or finishing: when the last
 * recording ended, so "Not recording" is not mistaken for "lost".
 * @param {{ channelName: string, finishedAt: number, lines: number, posted: boolean, postedIn?: string } | undefined} last
 */
export function describeLast(last, swept = 0) {
  const note = swept > 0 ? ` ${swept} recording(s) from before the restart ${swept === 1 ? 'was' : 'were'} closed when the bot started.` : '';
  if (!last) return `Not recording.${note}`;
  const when = `<t:${Math.floor(last.finishedAt / 1000)}:R>`;
  return (
    `Not recording. The last recording, of **${last.channelName}**, finished ${when} with ${last.lines} line(s)` +
    (last.posted ? `; its transcript was posted${last.postedIn ? ` in ${last.postedIn}` : ''}.` : ', but its transcript could not be posted. It is saved on the host.') +
    note
  );
}

/**
 * Did this voice-state change bring a person (not a bot) into the recorded
 * channel? Moving between other channels, muting or unmuting, and rejoining
 * the same channel without leaving it are not joins.
 */
export function joinedRecording(oldState, newState, channelId) {
  if (newState.channelId !== channelId || oldState.channelId === channelId) return false;
  return !(newState.member?.user?.bot ?? true);
}

/** Bot permissions the invite asks for: View Channels, Send Messages, Attach Files, Connect, Change Nickname. */
export const INVITE_PERMISSIONS = '68193280';

/** The guild-install invite URL for an application. */
export function inviteUrl(applicationId) {
  return `https://discord.com/oauth2/authorize?client_id=${applicationId}&permissions=${INVITE_PERMISSIONS}&integration_type=0&scope=bot+applications.commands`;
}

/** Who owns the bot: the application's owner, or its team's owner. */
export function ownerOf(application) {
  const owner = application?.owner;
  if (!owner) return null;
  return owner.ownerId ?? owner.id ?? null;
}

/** The owner hears about every recording except the ones they start. */
export function shouldAlertOwner({ notify, ownerId, starterId }) {
  return Boolean(notify && ownerId && starterId !== ownerId);
}

/**
 * The DM the owner gets when someone else's recording ends, so they know
 * whether the bot can be taken down for an update. `running` is how many
 * other recordings the bot still has going (live, or finishing a transcript).
 */
export function ownerDone({ guildName, channelName, durationMs, reason, running }) {
  const rest = running > 0 ? `${running} recording(s) still running.` : 'Scribby is idle, safe to update.';
  return `⏹️ The recording of **${channelName}** in **${guildName}** ended after ${clock(durationMs)} (${reason}). ${rest}`;
}

/** The DM the owner gets when someone else starts a recording. */
export function ownerAlert({ starter, guildName, channelName, channelUrl, recordChat }) {
  return (
    `🔴 **${starter}** started recording **${channelName}** in **${guildName}**` +
    (recordChat ? ', with text chat' : '') +
    `.\n${channelUrl}`
  );
}
