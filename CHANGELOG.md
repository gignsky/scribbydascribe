# Changelog

What changed in Scribby, newest version first. Every roll (a roll-flow work
branch, `roll/N-MMDD-slug`) is one entry: what it does, the configuration it
adds, and the steps to test it from Discord, with where to look on spacedock
when the result is a file. The bot reads this file: `/scribe changelog` lists
the running build's entries, `/scribe changelog <roll>` shows one in full, and
`/scribe changelog all` attaches the file. Every roll adds its entry here before
it graduates.

Paths below are spacedock's. Session folders are
`/var/lib/scribbydascribe/sessions/<start time>_<voice channel>/`, and the bot's
log is `journalctl -u podman-scribbydascribe -f`.

## 0.1.4

Shortened the greeting, so it wasn't so intrusive.

## 0.1.3

Hotfix `hotfix/1-1130-image-version-tag`. The OCI image is now tagged with the
`package.json` version (`scribbydascribe:0.1.3`) instead of `latest`, so
`podman ps` on spacedock shows which build is running, and `.dotfiles` reads the
tag from `imageFile.imageTag`. No behaviour change in the bot, and no
configuration.

### Roll 8: a one-line spoken recording notice

Branch `roll/8-1214-short-greeting`, tip: this build.

Scribby's spoken greeting was three sentences long. It is now one line: "Scribby
here, {name}: this call is being recorded." (old: "Greetings, {name}! Scribby
the Scribe here, quill inked and ready. {channel} is being recorded and
transcribed{chat}, so everything you say goes in the book. Speak clearly; I
write down exactly what I hear."). The notice itself stays: it is still spoken
on start, to each joiner and after a resume, and the text notice from
`/scribe start` is unchanged. Shorter, not silent. `SCRIBBYDASCRIBE_TTS_PHRASE`
still overrides the words.

**Config:** none (`SCRIBBYDASCRIBE_TTS_PHRASE` keeps working and now defaults to
the short line).

**How to test**

1. Join a voice channel and run `/scribe start`. The text notice appears where
   you ran it, as before. In the call, Scribby says "Scribby here, everyone:
   this call is being recorded." and nothing more, in about three seconds.
2. Have someone else join. Scribby says "Scribby here, <name>: this call is
   being recorded." once.
3. On spacedock, `live.md` in the session folder still has
   `_[HH:MM:SS] Scribby greeted everyone in the call._` near the top.

## 0.1.2 (unreleased)

### Roll 7: a changelog Scribby can read out

Branch `roll/7-1130-changelog`, tip: this build.

This file, and the `/scribe changelog` command that reads it, so a build can be
tested from Discord without a checkout at hand. The running version (from
`package.json`) is now in the startup log line, at the end of `/scribe status`
and `/scribe help`, and at the top of `/scribe changelog`, so a deployed build
identifies itself. Rolls 4, 5 and 6 are integrated into this roll, so one build
carries every untested change. If the file is missing from a build, the command
says "no changelog in this build" and nothing else is affected.

**Config:** none.

**How to test**

1. In any channel, run `/scribe changelog`. Only you see the reply: the running
   version in bold on the first line, then one line per roll in the newest
   version (roll number and title), and a last line saying how to see one in
   full.
2. Run `/scribe changelog` with `6` as the roll. The reply is roll 6's whole
   entry: title, branch and tip, the paragraph, its config, and the How-to-test
   steps as a numbered list. A long entry arrives as more than one message,
   split between paragraphs, never cut short.
3. Run `/scribe changelog` with `all` as the roll. The reply attaches
   `CHANGELOG.md` itself.
4. Run `/scribe changelog` with `99` as the roll. The reply says there is no
   such roll and which rolls there are.
5. Run `/scribe status` and `/scribe help`. Each ends with a small line naming
   the version, e.g. `Scribby 0.1.2-roll7`.
6. On spacedock, `journalctl -u podman-scribbydascribe | grep 'logged in'` shows
   the version in the startup line:
   `[bot] scribbydascribe 0.1.2-roll7 logged in as …`.

### Roll 6: crashed recordings closed at startup, a `(recording)` nickname, and an owner DM when a recording ends

Branch `roll/6-1130-stale-live-sessions`, tip `e4a0d71`.

A container stop suspends recordings and the next start resumes them, but a
crash (out of memory, a pulled plug, a `kill -9`) leaves `session.json` saying
`live: true` for ever, and anything listing live calls from it (the Ready Room)
shows a call that ended days ago. Now every start, once suspended recordings are
back, closes each session folder still open that has no `resume.json`:
`session.json` gets `live: false`, `stoppedAt` (the last stamp in `live.md`,
else the folder's last change), `closedBy: "startup sweep"` and `closedAt`;
`live.md` gets a final
`_Recording ended: the bot was restarted without a chance to finish._`; and
where anything was transcribed, `transcript.md`, `.srt` and `.json` are built
from `events.jsonl` and `chat.jsonl` so `/scribe export` finds it. Posts still
waiting in its `inbox/` are filed under `inbox/failed/`. Nothing is deleted,
nothing is transcribed and nothing is posted to Discord. While it records, the
bot's nickname in that server reads `<name> (recording)`, and the old nickname
comes back when the recording ends (a restart keeps it on; after a crash the
next start takes it off wherever nothing is recording). The `/scribe start`
notice now says "Live notes are on: the Ready Room, and Claude through it, can
read this call as it goes." And when a recording someone else started ends, the
owner gets a second DM saying how long it ran, why it ended, and whether Scribby
is now idle and safe to update.

**Config:** `SCRIBBYDASCRIBE_SWEEP_STALE` (default `true`),
`SCRIBBYDASCRIBE_RECORDING_NICKNAME` (default `true`). The invite link now asks
for Change Nickname as well (`permissions=68193280`); a server that added the
bot before can grant it under Server Settings → Roles → the bot's role.

**How to test**

1. The first start of this build closes the stale session the Ready Room has
   been listing. On spacedock,
   `journalctl -u podman-scribbydascribe | grep sweep` shows
   `[sweep] closed 2026-11-21T22-51-42_General: live until HH:MM:SS in (from live.md); transcript …`.
   In that folder under `/var/lib/scribbydascribe/sessions/`, `session.json` now
   has `"live": false`, `"closedBy": "startup sweep"` and a `closedAt`;
   `live.md` ends with the `Recording ended` note; and `transcript.md` exists if
   anything had been transcribed.
2. In Discord, run `/scribe status` in that server before any new recording. It
   ends with "1 recording(s) from before the restart was closed when the bot
   started."
3. Join a voice channel and run `/scribe start`. The notice now includes the
   sentence "Live notes are on: the Ready Room, and Claude through it, can read
   this call as it goes."
4. Look at the member list: the bot is shown as `Scribby (recording)`. Run
   `/scribe stop`: the name goes back to what it was as soon as the call ends,
   before the transcript is done. If the name does not change, the bot's role
   lacks Change Nickname: the journal says so once
   (`could not change the nickname in <server>`), and Server Settings → Roles →
   the bot's role → Change Nickname fixes it without a new invite.
5. To see a crash closed: start a recording, say a few lines, then on spacedock
   run `sudo podman kill --signal KILL scribbydascribe` (a kill, not a stop, so
   no `resume.json` is written). The service restarts on its own (if not,
   `sudo systemctl start podman-scribbydascribe`). In the journal, the new start
   logs `[sweep] closed <that session folder>`, the folder's `session.json` has
   `closedBy: "startup sweep"`, `live.md` ends with the note, `transcript.md`
   holds what had been transcribed, and the `(recording)` nickname is taken off
   (`taking the recording nickname off in <server>` in the journal). Nothing is
   posted in Discord for it.
6. Have someone else (not you, the owner) start a recording and stop it. Besides
   the usual start DM, you get one when it ends:
   `⏹️ The recording of **<channel>** in **<server>** ended after 00:MM:SS (stopped by <name>). Scribby is idle, safe to update.`
   (or `N recording(s) still running.`).

### Roll 5: house vocabulary for Whisper, and a sieve for "Thank you."

Branch `roll/5-1130-whisper-vocabulary`, tip `3726559`.

Whisper spells Lilu "Leeloo" and Scribby "Scrooby". Before each clip Scribby now
primes it with a short sentence naming the people in the call (everyone in the
voice channel, everyone who has spoken, everyone who has posted in chat,
refreshed per clip) and the server's own words from a glossary file on the host,
so the model spells them the house way. The sentence is capped at about 320
characters and goes to faster-whisper as `initial_prompt`, and as `hotwords`
where supported; a clip takes roughly a tenth longer with a full prompt.
Separately, the worker now drops the lines Whisper invents out of breath noise
("Thank you.", "You", "Mm-hmm", "Thanks for watching!", subtitle credits): a
segment goes when Whisper's own `no_speech_prob` is above 0.6, or when its text
is one of those stock phrases and either Whisper was unsure of it (`avg_logprob`
under -1.0) or the clip is under 1.5 s. Each drop is logged at debug level with
its numbers. `scribby-live` uses the environment glossary too.

**Config:** `SCRIBBYDASCRIBE_GLOSSARY` (comma-separated words for every server,
default empty), and a glossary file at
`/var/lib/scribbydascribe/sessions/glossary/<server id>.md` (or `default.md`),
one term per line, `#` for comments; `WHISPER_MAX_NO_SPEECH` (`0.6`),
`WHISPER_MIN_LOGPROB` (`-1.0`), `WHISPER_MIN_PHRASE_MS` (`1500`),
`WHISPER_LOG_LEVEL` (`info`; `debug` logs each dropped segment).

**How to test**

1. On spacedock, create
   `/var/lib/scribbydascribe/sessions/glossary/<server id>.md` (the server ID
   from Discord's developer mode, or `default.md` for every server) with a few
   lines such as `Scribby`, `Column & Coin`, `MusicBrainz`, `Majórem Glóriam`.
   No restart is needed: it is read at the start of each recording.
2. In Discord, join a voice channel, run `/scribe start`, and say sentences with
   those words and with people's display names ("Scribby, tell MusicBrainz about
   Column and Coin"). Run `/scribe stop`. In the posted `transcript.md` the
   words are spelled the glossary's way and the names as Discord shows them.
   Compare with a recording made before this build if one is at hand.
3. Have someone join mid-call and say their own name and another member's. From
   their first line on, those names are spelled as Discord displays them.
4. Breathe, click, or say "mm-hmm" into the mic a few times, with pauses
   between, then stop. The transcript has no stray "Thank you." or "You" lines
   for them. A real "thank you" spoken clearly stays.
5. On spacedock, `journalctl -u podman-scribbydascribe | grep 'drop rule'` shows
   the worker's startup line with the active thresholds and whether hotwords are
   on, e.g.
   `[worker] drop rule: no_speech_prob > 0.6, or a stock phrase with avg_logprob < -1.0 or on a clip under 1500 ms; hotwords on`.
   With `WHISPER_LOG_LEVEL=debug` set in the service, each drop is logged as
   `[worker] job N dropped 'Thank you.' (reason; no_speech_prob=… avg_logprob=… clip_ms=…)`.
6. `/scribe status` while recording still says whether transcription is keeping
   up; the time estimates are measured, so the prompt's cost is already in them.

### Roll 4: text files posted in chat are kept, not just linked

Branch `roll/4-1130-chat-attachments`, tip `3db55d1`.

Discord's attachment links expire within a day or so, so a handout or notes file
posted into the call used to be gone from the record. Now a Markdown, `.txt`,
JSON or CSV file (or anything Discord serves as `text/*`) of up to 256 KiB
posted in a text channel while recording is downloaded as the message arrives,
in the background, into `attachments/<message id>-<name>` in the session folder,
whole and untouched. Its content is shown under the chat line: in
`transcript.md` in full, quoted (`>`) for Markdown and fenced otherwise, and in
`live.md` as a paragraph of its own a moment after the chat line, cut to 40
lines with a pointer to the file for the rest. `transcript.json` and the exports
record each saved attachment's `path` and `bytes`; the JSONL and CSV exports
gain a last column, `attachments`. Images, audio, PDFs and bigger files stay
links, as does a text file whose download fails (the reason goes to the log, and
the recording is never affected). After a restart a text attachment that was not
yet saved is fetched once more.

**Config:** `SCRIBBYDASCRIBE_ATTACHMENT_MAX_BYTES` (default `262144`; `0` keeps
every attachment as a link), `SCRIBBYDASCRIBE_ATTACHMENT_LIVE_LINES` (default
`40`).

**How to test**

1. Join a voice channel and run `/scribe start`. In any text channel the bot can
   see, post a short message with a small `.md` or `.txt` file attached (a few
   lines of notes).
2. On spacedock, the session folder under `/var/lib/scribbydascribe/sessions/`
   now has `attachments/<message id>-<file name>` with the file's content, and
   `live.md` has, after the `💬` chat line, a paragraph starting
   `📎 **[HH:MM:SS] <file name>** (posted by <you> in #<channel>, saved as attachments/…)`
   followed by the content, quoted with `>` for Markdown.
3. Post an image, and a text file bigger than 256 KiB. Neither gets an
   `attachments/` file; both stay links in `live.md`.
4. Run `/scribe stop`. In the posted `transcript.md`, the chat line reads
   `(saved as attachments/…)` after the link and the whole content follows under
   a `📎 **<file name>**` block.
5. Run `/scribe export` with format `csv` and pick that session: the last
   column, `attachments`, holds `<session folder>/attachments/<file>` on the
   chat row and is empty on speech rows. With format `md` the file content is
   inlined as in `transcript.md`.
6. Post a text file with more than 40 lines: `live.md` shows the first 40 and
   then `_… N more line(s) in attachments/…_`; the transcript has all of them.

### Roll 3: posting into a call from a file (the inbox)

Branch `roll/3-1130-ready-room-posts`, tip `0b549d5`.

Live notes go one way, out of the call. The inbox is the other direction: while
a recording runs, Scribby watches `inbox/` in the session folder, and a Markdown
file dropped there is posted in Discord by the bot and recorded in the
transcript as a chat line, so the Ready Room (and Claude through it) can talk
back into a call. `session.json` has `"inbox": "inbox"` while posts are taken. A
writer saves the file under a name not ending in `.md`, then renames it to
`<name>.md`; files are taken in name order. Optional front matter sets `author`
(default `Computer`), `channel` (a text channel ID in the same server; default
the channel `/scribe start` was run in) and `title`. A body within 2000
characters is the message; a longer one goes as a `.md` attachment introduced by
the title. Mentions never ping. The file moves to `inbox/posted/` or, with a
`<name>.error` saying why, to `inbox/failed/`. Nothing is posted while paused:
files wait and go out on resume; files still waiting at a stop are filed as
failed. Nothing is ever posted twice across a restart. The posting itself is
recorded like a `/roll`: a `💬` line credited to the author, with `"bot": true`
and `"post": "<name>.md"` in `chat.jsonl`.

**Config:** `SCRIBBYDASCRIBE_INBOX` (default `true`),
`SCRIBBYDASCRIBE_INBOX_POLL_MS` (default `2000`). On spacedock the writer needs
write access to each session's `inbox/`, which the bot creates as root with mode
0755 (see the note in `deploy/scribbydascribe.nix`).

**How to test**

1. Join a voice channel and run `/scribe start` in a text channel. On spacedock,
   the new session folder under `/var/lib/scribbydascribe/sessions/` has
   `inbox/`, `inbox/posted/` and `inbox/failed/`, and its `session.json` has
   `"inbox": "inbox"`.
2. As root on spacedock, in that `inbox/`, write a file and rename it into view:
   `printf -- '---\nauthor: Computer\n---\nThe party owes the ferryman **2 gp**.\n' > minutes.md.tmp && mv minutes.md.tmp minutes.md`.
   Within a couple of seconds the bot posts "The party owes the ferryman **2
   gp**." in the channel `/scribe start` was run in, the file is in
   `inbox/posted/`, and the journal says
   `[inbox] <voice channel>: minutes.md posted`. `live.md` has a
   `💬 **[HH:MM:SS] Computer in #<channel>:** …` line.
3. Drop a file whose body is empty, or whose front matter names a channel ID
   that is not in the server. It lands in `inbox/failed/` with a
   `<name>.md.error` beside it saying why, and nothing is posted.
4. Run `/scribe pause`, drop a file, and watch: nothing is posted. Run
   `/scribe resume`: it goes out. Pause again, drop another, and `/scribe stop`:
   that one is filed under `failed/` with "the recording stopped before this was
   posted".
5. Drop a body longer than 2000 characters with a `title:` line. The bot posts
   the title with the body attached as a `.md` file named after the inbox file.
6. After `/scribe stop`, the posted `transcript.md` has each post as a `💬` line
   credited to `Computer`, and `chat.jsonl` rows for them carry `"bot": true`
   and `"post": "<name>.md"`. `session.json` no longer has an `inbox` field.

### Roll 2: a quiet recording notice, spoken by Scribby

Branch `roll/2-1130-recording-notice`, tip `8de2655`.

`/scribe start` posts one text notice, in the channel it was run in, and that is
the only text the bot posts about it. No more text mention per joiner: Scribby
joins the call unmuted and greets it out loud over text-to-speech (espeak-ng, in
the image) to say it is being recorded and transcribed, then greets each person
who joins mid-recording by name, once, and greets the call again when a
recording resumes after a restart. Greetings play one after another, never over
each other. Each is noted in `live.md` and the transcript as
`_[HH:MM:SS] Scribby greeted Gig._`. A greeting that cannot be said (no
espeak-ng, a playback error) is logged and a single quiet text line in the voice
channel's chat stands in, at most one every five minutes; the recording is never
affected. The bot's own voice is never recorded. In `text` and `none` modes the
bot joins muted, as before.

**Config:** `SCRIBBYDASCRIBE_JOIN_NOTICE` (`speak`, the default; `text`; `both`;
`none`), `SCRIBBYDASCRIBE_TTS_PHRASE` (with `{name}`, `{channel}`, `{chat}`
filled in), `SCRIBBYDASCRIBE_TTS_VOICE` (default `en-gb-x-rp`),
`SCRIBBYDASCRIBE_TTS_SPEED` (default `150` words per minute),
`SCRIBBYDASCRIBE_ESPEAK` (the binary; set by the image).

**How to test**

1. Join a voice channel and run `/scribe start` from a text channel. One notice
   appears there, and nothing is posted in the voice channel's own chat. In the
   call, Scribby joins unmuted and says, in a British voice, "Greetings,
   everyone! Scribby the Scribe here, quill inked and ready. <channel> is being
   recorded and transcribed, text chat included, so everything you say goes in
   the book. Speak clearly; I write down exactly what I hear."
2. Have someone else join the call. Scribby greets them by name, once; no text
   mention of them is posted anywhere. Have them leave and rejoin: no second
   greeting.
3. Have two people join within a second of each other. The two greetings play
   one after the other, not over each other.
4. On spacedock, `live.md` in the session folder has
   `_[HH:MM:SS] Scribby greeted everyone in the call._` near the top and
   `_[HH:MM:SS] Scribby greeted <name>._` for each joiner. The greeting itself
   is not in the transcript (the bot's own audio is never received).
5. While recording, restart the bot on spacedock
   (`sudo systemctl restart podman-scribbydascribe`). When it rejoins, it posts
   the "resumed after a restart" notice and greets the call again out loud.
6. `/scribe pause` and `/scribe resume` each post one line where the command was
   run, with nothing spoken.
7. Optional: set `SCRIBBYDASCRIBE_JOIN_NOTICE = "text"` in the service and
   restart. Scribby then joins muted and says nothing; a joiner gets one short
   line in the voice channel's chat with no mention, and a second joiner within
   five minutes gets none. If espeak-ng ever fails in `speak` mode, the journal
   shows `[tts] could not say "…": …` and that same quiet line is posted
   instead.

- Roll 1 (`roll/1-1130-roll-flow-setup`, tip `f4edc8d`): roll-flow setup.
  `.roll-flow.toml` declares the branches (`roll/N` → `rolling` → `master`), the
  gates and the version policy; `rf` owns the version in `package.json` and
  `nix/package.nix` reads it from there; direnv (`.envrc`) and a dev shell that
  prints the roll-flow cheat sheet; `CLAUDE.md` describes the workflow. Nothing
  changes in the running bot.

## 0.1.1

The build spacedock ran before roll-flow (`master` as of 21 November 2026):
`/scribe start`, `pause`, `resume`, `stop`, `status`, `export` (JSONL, CSV,
Markdown, audio) and `transpose` (party mode, splitting a shared mic by voice),
`/roll` kept in the transcript, text chat recorded alongside speech, recordings
carried across a container restart, per-speaker audio tracks, live notes
(`live.md`) growing during the call, a text mention for late joiners, the owner
DM when someone else starts a recording, and `scribby-live`, the no-Discord CLI.
