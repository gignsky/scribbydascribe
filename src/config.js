// All configuration comes from the environment, so the same image runs
// anywhere. Secrets (the bot token) belong in an env file, never in Nix.

import { DEFAULT_MODE, DEFAULT_PHRASE, DEFAULT_VOICE, MODES } from './notice.js';

function int(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number.parseInt(raw, 10);
  if (Number.isNaN(n)) throw new Error(`${name} must be an integer, got "${raw}"`);
  return n;
}

function float(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number.parseFloat(raw);
  if (Number.isNaN(n)) throw new Error(`${name} must be a number, got "${raw}"`);
  return n;
}

function bool(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  if (/^(1|true|yes|on)$/i.test(raw)) return true;
  if (/^(0|false|no|off)$/i.test(raw)) return false;
  throw new Error(`${name} must be true or false, got "${raw}"`);
}

function str(name, fallback) {
  const raw = process.env[name];
  return raw === undefined || raw === '' ? fallback : raw;
}

function choice(name, fallback, allowed) {
  const raw = str(name, fallback).toLowerCase();
  if (!allowed.includes(raw)) throw new Error(`${name} must be one of ${allowed.join(', ')}, got "${raw}"`);
  return raw;
}

/** The speech-to-text worker's settings; needs no Discord token. */
export function loadWorkerConfig() {
  return {
    python: str('SCRIBBYDASCRIBE_PYTHON', 'python3'),
    workerScript: str('SCRIBBYDASCRIBE_WORKER', new URL('../worker/transcribe.py', import.meta.url).pathname),
    whisperModel: str('WHISPER_MODEL', 'small'),
    whisperDevice: str('WHISPER_DEVICE', 'cpu'),
    whisperCompute: str('WHISPER_COMPUTE_TYPE', 'int8'),
    whisperLanguage: str('WHISPER_LANGUAGE', 'en'),
    // 'transcribe', or 'translate' (speech in any language to English text).
    whisperTask: str('WHISPER_TASK', 'transcribe'),
    whisperThreads: int('WHISPER_THREADS', 0),
    // The hallucination sieve (worker/segment_filter.py). A segment is
    // dropped when Whisper's no_speech_prob is above the first, or when its
    // text is a stock Whisper invention ("Thank you.", "You", subtitle
    // credits) and either its avg_logprob is below the second or the clip is
    // shorter than the third (ms). null: the worker's defaults (0.6, -1.0,
    // 1500). Each drop is logged with its numbers at debug level.
    whisperMaxNoSpeech: float('WHISPER_MAX_NO_SPEECH', null),
    whisperMinLogprob: float('WHISPER_MIN_LOGPROB', null),
    whisperMinPhraseMs: int('WHISPER_MIN_PHRASE_MS', null),
    whisperLogLevel: str('WHISPER_LOG_LEVEL', null),
    // House words for every server, comma-separated, on top of the per-server
    // glossary files under <dataDir>/glossary/ (src/vocabulary.js).
    glossary: str('SCRIBBYDASCRIBE_GLOSSARY', ''),
  };
}

export function loadConfig() {
  const token = process.env.DISCORD_TOKEN;
  if (!token) throw new Error('DISCORD_TOKEN is not set');

  return {
    ...loadWorkerConfig(),
    token,
    // When set, slash commands are registered to this guild only (instant).
    // When unset they are registered globally (can take a while to appear).
    guildId: str('DISCORD_GUILD_ID', null),
    // Where session folders are written.
    dataDir: str('SCRIBBYDASCRIBE_DATA_DIR', '/data/sessions'),
    // Also keep text messages posted anywhere in the server while recording.
    // Needs the Message Content intent switched on in the developer portal.
    recordChat: bool('SCRIBBYDASCRIBE_RECORD_CHAT', true),
    // A text attachment posted in chat while recording (Markdown, .txt,
    // JSON, CSV, or anything served as text/*) up to this many bytes is
    // downloaded into the session folder as it arrives and inlined in the
    // transcript, since Discord's CDN links expire. Bigger files, images and
    // audio stay links. 0 keeps every attachment as a link.
    attachmentMaxBytes: int('SCRIBBYDASCRIBE_ATTACHMENT_MAX_BYTES', 256 * 1024),
    // How many lines of a saved attachment live.md shows under the chat
    // line, with a pointer to the file for the rest. The transcript always
    // has all of it.
    attachmentLiveLines: int('SCRIBBYDASCRIBE_ATTACHMENT_LIVE_LINES', 40),
    // Where /scribe export saves files too big to upload to Discord.
    exportDir: str('SCRIBBYDASCRIBE_EXPORT_DIR', '/data/exports'),
    // A speaker's clip ends after this much silence (ms).
    silenceMs: int('SCRIBBYDASCRIBE_SILENCE_MS', 800),
    // Clips shorter than this are kept as audio but not transcribed (ms).
    // Whisper tends to invent words on tiny, near-empty clips.
    minClipMs: int('SCRIBBYDASCRIBE_MIN_CLIP_MS', 400),
    // A single clip is cut after this long, even mid-sentence (ms), so a
    // long monologue still transcribes as the call goes. Short enough that
    // the live notes keep pace with a long explanation, like scribby-live's
    // 10 s.
    maxClipMs: int('SCRIBBYDASCRIBE_MAX_CLIP_MS', 10_000),
    // Keep live.md in each session folder: the transcript so far, growing as
    // the call goes, for reading during the call (Ready Room, tail -f).
    liveNotes: bool('SCRIBBYDASCRIBE_LIVE_NOTES', true),
    // Watch `inbox/` in each session folder while the call goes: a Markdown
    // file dropped there (by Ready Room, say) is posted into the call's text
    // channel and recorded in the transcript. See "Posting into a call" in
    // the README.
    inbox: bool('SCRIBBYDASCRIBE_INBOX', true),
    // How often the inbox is listed (ms), on top of the fs.watch events. The
    // sessions folder is a podman volume, where watch events can go missing,
    // so the poll is the guarantee and the watch is what makes it quick.
    inboxPollMs: int('SCRIBBYDASCRIBE_INBOX_POLL_MS', 2_000),
    // Leave and finish the session after the bot has been alone this long (ms).
    aloneTimeoutMs: int('SCRIBBYDASCRIBE_ALONE_TIMEOUT_MS', 120_000),
    // When the bot is stopped (an update, a reboot), keep recordings where
    // they are and carry on with them when it starts again, instead of
    // finishing them.
    resumeAfterRestart: bool('SCRIBBYDASCRIBE_RESUME_AFTER_RESTART', true),
    // ...unless it is down longer than this (ms): then each suspended
    // recording is finished as it stood when the bot went down.
    resumeWindowMs: int('SCRIBBYDASCRIBE_RESUME_WINDOW_MS', 15 * 60_000),
    // On startup, once suspended recordings are back, close every session
    // folder a crash left open (session.json still says live, no
    // resume.json): mark it ended, note it in live.md, and build the
    // transcript from what is on disk. See src/sweep.js.
    sweepStale: bool('SCRIBBYDASCRIBE_SWEEP_STALE', true),
    // Wear "<name> (recording)" as the bot's nickname in a server while it
    // records there, and put the old one back when the recording ends. Needs
    // the Change Nickname permission; without it the nickname stays as it is.
    recordingNickname: bool('SCRIBBYDASCRIBE_RECORDING_NICKNAME', true),
    // ffmpeg is used to encode the per-speaker aligned tracks.
    ffmpeg: str('SCRIBBYDASCRIBE_FFMPEG', 'ffmpeg'),
    // /scribe transpose (party mode): how close (cosine similarity, 0-1) a
    // clip's voice embedding must be to an existing party member's cluster to
    // be called theirs, rather than starting a new cluster. Lower catches
    // more of the same person's lines but blurs similar-sounding voices
    // together; higher keeps voices apart but splinters one person into
    // several. Best-effort either way.
    voiceSplitThreshold: float('SCRIBBYDASCRIBE_VOICE_SPLIT_THRESHOLD', 0.75),
    // DM the bot's owner whenever someone else starts a recording, on any
    // server. The owner is the Discord application's owner (or its team's
    // owner) unless SCRIBBYDASCRIBE_OWNER_ID names a user.
    notifyOwner: bool('SCRIBBYDASCRIBE_NOTIFY_OWNER', true),
    ownerId: str('SCRIBBYDASCRIBE_OWNER_ID', null),
    // How the call is told it is being recorded, beyond the one text notice
    // /scribe start posts where it was run: 'speak' (Scribby says a greeting
    // over the call, on start and once to each person who joins), 'text' (a
    // short line in the voice channel's chat, at most one every few
    // minutes), 'both' or 'none'. See src/notice.js.
    joinNotice: choice('SCRIBBYDASCRIBE_JOIN_NOTICE', DEFAULT_MODE, MODES),
    // What Scribby says. {name} is who is greeted ("everyone" on start),
    // {channel} the voice channel, {chat} ", text chat included" when chat
    // is recorded.
    ttsPhrase: str('SCRIBBYDASCRIBE_TTS_PHRASE', DEFAULT_PHRASE),
    // An espeak-ng voice (`espeak-ng --voices`), with an optional variant
    // after a plus sign, e.g. en-gb-x-rp+m3 or en-us+f2.
    ttsVoice: str('SCRIBBYDASCRIBE_TTS_VOICE', DEFAULT_VOICE),
    // ...and its speed, in words per minute.
    ttsSpeed: int('SCRIBBYDASCRIBE_TTS_SPEED', 150),
    // espeak-ng synthesises the greeting; ffmpeg (above) converts it.
    espeak: str('SCRIBBYDASCRIBE_ESPEAK', 'espeak-ng'),
  };
}
