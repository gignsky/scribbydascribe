# Scribby (scribbydascribe)

**A Discord bot that sits in your voice call and writes down who said what.** Start it with `/scribe start`, play your session or hold your meeting, and when you `/scribe stop` it posts a timestamped transcript, with every line labelled by the person who said it.

It was built for a D&D game, so it also rolls dice, keeps the table's text chat next to the speech, and makes a best-effort split of several players sharing one mic.

> **Status: early.** Scribby runs on one machine its maintainer looks after, and is being tried on a handful of servers. Expect rough edges, and expect the transcript to arrive a while after a long call (see [How long a transcript takes](#how-long-a-transcript-takes)).

## What you get

When a recording stops, Scribby posts `transcript.md` in the channel where it was started. An example (names and words made up):

```markdown
# The Gilded Table / Session Zero — 2026-11-14 23:00 UTC

- Started: 2026-11-14T23:00:04.000Z
- Duration: 02:41:17
- Speakers: Rook, Mara, Teodor, Wren
- Chat: 12 message(s) in 2 text channel(s), marked 💬
- Timestamps are offsets from the start time above.

---

**[00:00:12] Rook:** Okay, everyone's here. Last time you'd just reached the gate of the drowned abbey.

**[00:00:19] Mara:** And we still haven't paid the ferryman, right?

**[00:00:23] Rook:** You have not paid the ferryman.

💬 **[00:00:31] Wren in #table-talk:** brb, grabbing snacks

**[00:00:35] Teodor:** I'll check the gate for traps while Wren's away.
```

Each person's line comes from their own audio stream, so speakers are never guessed. You can also export past sessions as JSONL, CSV or Markdown, or get a session's call audio with `/scribe export audio`. Each recording also keeps one audio track per speaker on the host.

## Getting Scribby on your server

**[Add Scribby to your server](https://discord.com/oauth2/authorize?client_id=1552827800128327680&permissions=68193280&integration_type=0&scope=bot+applications.commands)**

Someone with **Manage Server** opens that link and picks your server. That is the whole install: nothing to host and no token to set up. The maintainer gets a note whenever a recording starts, so new servers don't go unnoticed.

The link asks for only what the bot uses:

| Permission | Why |
|---|---|
| View Channels, Send Messages, Attach Files | To announce recordings and post the transcript files |
| Connect | To join the voice channel it records |
| Change Nickname | To call itself `Scribby (recording)` while it records; it manages without |
| Slash commands (`applications.commands`) | So `/scribe` and `/roll` show up |

Then:
1. Run `/scribe help` to check the commands are there. New servers can take up to an hour to see them.
2. Tell your members before the first recording, and pin a short note saying the server uses Scribby (see below).
3. To limit who can record, use **Server Settings → Integrations → scribbydascribe** and restrict `/scribe`. By default anyone who can see the command can start a recording.
4. To keep a text channel out of transcripts, hide it from the bot's role.

## Privacy and consent

Please read this before you record anyone.

- **Everyone is told.** `/scribe start` posts one notice, in the channel it was run in, and Scribby then says so out loud in the call: a short greeting that the call is being recorded and transcribed. Anyone who joins while it is recording gets the same greeting, by name, once. The chat is not pinged for each arrival; the maintainer can switch the greeting to a rate-limited text line instead (`SCRIBBYDASCRIBE_JOIN_NOTICE`, below). Pausing and resuming are announced where the command was run.
- **What is kept:** the audio of each speaker, the transcript, and, while recording, messages posted in any text channel the bot can see, with any small text file posted along (a channel hidden from the bot's role is never read, and the maintainer can turn chat recording off altogether). Nothing is captured while a recording is paused.
- **Live notes:** while a recording runs, the transcript so far is also kept on the host as it is transcribed (`live.md`), so the maintainer's own tools (the Ready Room, and Claude through it) can read the call while it is still going. The start announcement says so.
- **The name says so.** While it records, the bot's nickname in the server reads `Scribby (recording)`, so anyone looking at the member list can tell.
- **Where it lives:** on the maintainer's own machine, not a cloud service. Speech is turned into text on that machine too (with Whisper), so audio is never sent to a transcription company.
- **Who sees it:** the transcript is posted in your server. Exports only ever show your own server's sessions to people in your server.
- **Opting out:** anyone who doesn't want to be recorded can leave the call or ask for `/scribe stop`. Ask everyone first: in some places (several US states, and much of Europe) recording a conversation needs everyone's consent, not just one person's.
- **Deleting a recording:** recordings are kept until deleted. Ask the maintainer to delete a session and its audio.

## How long a transcript takes

Transcription runs on a CPU, in the order recordings come in, shared between every server using this copy of Scribby. It usually keeps up with one lively call as it goes, and falls behind when several servers record at once. After `/scribe stop`, a progress message shows the steps left and a rough time remaining, and the transcript posts when it is done. `/scribe status` shows the same at any time.

## Commands

| Command | What it does |
|---|---|
| `/scribe start` | Joins your current voice channel and starts recording. It posts one notice in the channel where you ran the command, and Scribby greets the call out loud to say it is being recorded (see [Recording notices](#recording-notices)). |
| `/scribe pause` | Stops capturing audio but stays in the call. The pause is announced where the command was run. Nothing said while paused is saved. |
| `/scribe resume` | Starts capturing again, and says so where the command was run. |
| `/scribe stop` | Stops recording, finishes transcribing, and posts `transcript.md` in the channel where recording started. Until then, its reply is a progress message that updates itself every 10 seconds: the step it is on, a progress bar and a rough time left. When the transcript is out it reads ✅. A recording that stops by itself (everyone left, the connection dropped, the container stopped) posts the same progress message in the channel where it was started. |
| `/scribe status` | While recording: how long, the speakers so far, the line count, and whether transcription is keeping up. If it is behind, it shows how much audio is waiting and roughly how long catching up will take. After a stop, until the transcript is posted: which step it is on (transcribing, writing files, building tracks, posting), with a progress bar, clips done and a rough time left. Once it is posted: when the last recording finished and where its transcript went. It also says if the speech model is still loading, and ends with the running version. Only you can see the reply. |
| `/scribe export [format]` | Offers this server's finished sessions (the 25 most recent) in a menu. Pick any number and you get one file: `jsonl` (default) or `csv`, one row per spoken line from all of them, or `md`, each session laid out like its own `transcript.md`, oldest first. `audio` instead gets each chosen session's call audio (see below). Only you see the menu and the files. |
| `/scribe transpose @user [names]` | Declares that `@user`'s mic carries several party members sharing it, as a comma-separated list of names (`Alice, Bob`), split apart best-effort by voice (see below). Leave `names` blank to stop splitting them. Takes effect in the current recording, if any, and every future one. If that account has spoken in a past recording here, offers a menu to re-split it too. |
| `/scribe changelog [roll]` | What changed in the build that is running: the version, then one line per roll (a roll-flow work branch) in the newest version. Give a roll number for that entry in full, with the steps to test it; give `all` to get `CHANGELOG.md` itself as a file. Only you can see the reply. |
| `/scribe help` | Lists the commands, and names the running version. Only you can see the reply. |
| `/roll [dice] [for]` | Rolls dice in the open and shows the working, e.g. `@Ferren 🎲 rolled \`2d20kh1 + 5\` for stealth: [~~4~~, 17] + 5 = **22**`. Takes `NdM` terms joined by `+`/`-`, plain numbers, `d%` for d100, and `khN`/`klN` to keep the highest or lowest N dice (`4d6kh3`, `2d20kh1` for advantage, `2d20kl1` for disadvantage). With no dice given it rolls a `d20`. Up to 100 dice of up to 1000 sides per term. A roll made while the server is being recorded goes into the transcript as a chat line credited to whoever rolled, even when text chat is not being recorded. |

The bot also stops by itself two minutes after the last person leaves. When it stops for that reason, or any other, it writes the files and posts the transcript before it exits. Restarts are the exception (see below).

### Recording notices

`/scribe start` posts its notice once, where it was run, and that is the only text the bot posts about it by default. Everything else is said out loud: Scribby joins unmuted and greets the call with a short text-to-speech phrase that says it is being recorded and transcribed, then greets each person who joins mid-recording by name, once per person. Greetings are played one after another, never over each other, and after a restart the call is greeted again. Each spoken greeting is noted in `live.md` and the transcript (`_[00:12:30] Scribby greeted Gig._`), so the record shows people were told.

`SCRIBBYDASCRIBE_JOIN_NOTICE` picks the behaviour: `speak` (the default), `text` (no speech; a short line in the voice channel's chat instead, with no mention, and at most one every five minutes however many people arrive), `both`, or `none` (the start notice only). In `text` and `none` modes the bot joins muted, as it used to. `SCRIBBYDASCRIBE_TTS_PHRASE` changes the words (`{name}`, `{channel}` and `{chat}` are filled in) and `SCRIBBYDASCRIBE_TTS_VOICE` the espeak-ng voice. If the greeting cannot be said, because espeak-ng is missing or playback fails, the failure is logged and a single quiet text line stands in; the recording is never affected.

The bot's own voice is never recorded: Discord does not send a member their own audio back, and the receiver ignores the bot's user and other bots regardless.

### Restarts and updates

Stopping the container, for example to update it, does not end a recording. The bot saves where each recording is up to and leaves the call. When it starts again it rejoins the same voice channel and keeps recording into the same session. It says so in the channel both times. The time it was down is a pause in the session, shown in `transcript.md` as `_[00:41:10] Recording paused while the bot restarted for 00:00:52._`, so later timestamps still match the wall clock and the audio tracks stay in sync. A recording someone had paused comes back still paused.

Clips that had not been transcribed yet are picked up again after the restart. So is a recording that had already been stopped and was still working through its backlog. Its progress message says it is on hold, and a new one is posted when the bot is back.

A suspended recording is finished instead of resumed, as it stood when the bot went down, in these cases:
- The bot is down longer than `SCRIBBYDASCRIBE_RESUME_WINDOW_MS` (15 minutes by default).
- Nobody is left in the voice channel when it comes back.
- It cannot rejoin the channel.

Nothing said while the bot was down is recorded, and neither is chat posted then. Set `SCRIBBYDASCRIBE_RESUME_AFTER_RESTART=false` to finish every recording on a stop, as before.

A crash, as opposed to a stop, does not get the chance to save state, so its recording is not resumed. Its session folder keeps the clips, `events.jsonl` and `chat.jsonl`, and the next start closes it: once any suspended recordings are back, every session folder whose `session.json` still says `live` and that has no `resume.json` is marked ended (`live: false`, `closedBy: "startup sweep"`, `closedAt`, and `stoppedAt` set to the last line in `live.md`, or failing that the folder's last change), `live.md` gets a final `_[HH:MM:SS] Recording ended: the bot was restarted without a chance to finish._`, and where anything had been transcribed `transcript.md`, `.srt` and `.json` are built from `events.jsonl` and `chat.jsonl`, so `/scribe export` can find it. Clips the worker never reached stay clips, speaker tracks are not built, nothing is posted to Discord and nothing is deleted; `session.json`'s `transcript` field says what was done. Its `inbox` field is dropped, and posts still waiting in `inbox/` (or half sent, as `.md.sending`) are filed under `inbox/failed/` with an `.error` saying why, as a stop would (`abandonedPosts` counts them). One log line per closed folder, and `/scribe status` mentions them until the next restart. `SCRIBBYDASCRIBE_SWEEP_STALE=false` turns the sweep off.

While a recording runs, the bot's nickname in that server reads `<its name> (recording)`, and the nickname it had comes back when the recording ends. A restart keeps it on, since the recording carries on; after a crash the next start takes it off wherever nothing is being recorded. This needs the Change Nickname permission; without it the bot logs once, per server, that it could not, and records all the same. `SCRIBBYDASCRIBE_RECORDING_NICKNAME=false` turns it off.

A pause does not stop the session clock. The paused stretch is silence in the audio tracks and a gap in the transcript, marked with a line like `_[00:12:30] Recording paused by Gig for 00:03:10._`, so every later timestamp still matches the wall clock. `session.json` and `transcript.json` list the pauses (`pauses`, `pausedMs`).

### Text chat

While a recording runs, every message posted in any text channel the bot can see is kept, including threads, the voice channel's own chat and other bots' messages (dice rollers, say). Each message gets its offset from the session start, so it lines up with the speech. In `transcript.md` it reads `💬 **[00:14:02] Ferren in #dice:** rolled 17`. The bot's own messages are skipped, and so is anything posted while the recording is paused. Edits and deletions after a message is posted are not tracked.

Attachments are kept as links, and text ones are also kept as files, because Discord's links expire within a day or so. A Markdown, `.txt`, JSON or CSV file (or anything Discord serves as `text/*`) of up to 256 KiB (`SCRIBBYDASCRIBE_ATTACHMENT_MAX_BYTES`) is downloaded as soon as the message arrives, in the background, into `attachments/<message id>-<name>` in the session folder, whole and untouched. Its content is then shown under the chat line: in `transcript.md` in full, quoted (`> `) when it is Markdown and fenced otherwise, and in `live.md` as a paragraph of its own that names the message's time and author, cut to 40 lines (`SCRIBBYDASCRIBE_ATTACHMENT_LIVE_LINES`) with a pointer to the file for the rest. `transcript.json` and the exports record the file's `path` and `bytes` on the attachment. Images, audio, PDFs and files over the cap stay links; so does a text file whose download fails, with the reason in the log. After a restart, a text attachment that was not saved before the bot went down is fetched once more.

This needs Discord's privileged **Message Content** intent (see the setup steps below). The bot checks on startup whether it has been granted it, and if not simply doesn't ask for it: voice is still recorded, and a line in the log says chat is not. Set `SCRIBBYDASCRIBE_RECORD_CHAT=false` to turn chat recording off and stop the check.

### Live notes

While a recording runs, `live.md` in the session folder grows as each clip is transcribed, in the same format as [scribby-live](#scribby-live-a-live-transcript-in-a-text-file-cli): one Markdown paragraph per utterance, `**[00:14:02] Lilu:** text`, with chat (`💬`), the content of text files posted in chat (`📎`, a moment after their line, once downloaded; see [Text chat](#text-chat)) and notes about the recording itself (`_[00:20:10] Recording paused by Gig._`) between them. It is only ever appended to, a whole paragraph per write, so anything reading it while it grows (`tail -f`, Ready Room) never sees half a line.

Clips are transcribed as they finish, not in the order they were said, so a line can land a few seconds out of sequence; every line carries its own time. A line appears after the speaker pauses, or after 10 s of unbroken speech (`SCRIBBYDASCRIBE_MAX_CLIP_MS`), plus however long transcription takes. If transcription is behind, `/scribe status` says by how much.

`session.json` has `"live": true` while the file is still growing, and `false` once the transcript is written. A crash, as opposed to a stop, leaves it `true` until the bot next starts, which closes the session (see [Restarts and updates](#restarts-and-updates)); in the meantime a reader should also look at when `live.md` last changed. After a stop, lines still being transcribed land after the `Recording stopped` note, and the file ends with `_Live notes end here…_`. Across a restart the same file carries on, with the gap noted. Set `SCRIBBYDASCRIBE_LIVE_NOTES=false` to stop keeping it.

### Posting into a call

Live notes go one way: out of the call. The inbox is the other direction. While a recording runs, Scribby watches `inbox/` in the session folder, and a Markdown file dropped there is posted in Discord by the bot and recorded in the transcript as if it had been said at the table. It is how the maintainer's own tools (Ready Room) talk back into a call. This section is the contract a writer builds against.

**Where to write.** `session.json` has `"inbox": "inbox"` while posts are taken (from the start until the recording stops, including while it is paused); the folder is `<session folder>/inbox/`, created at the start with `posted/` and `failed/` inside it. Write the file under any name that does not end in `.md` (`minutes.md.tmp`, say), then rename it to `<name>.md`: Scribby only reads files named `*.md` directly in `inbox/`, so a rename, which is atomic, is the only way a file ever comes into view, and it is always complete when it does. Files are taken in name order, so a timestamp or counter at the front of the name (`2026-11-30T20-14-02_minutes.md`) keeps them in sequence. Names are not reused: a second `minutes.md` is kept as `minutes-2.md` in `posted/` or `failed/`.

**What to write.** Markdown, with optional YAML-style front matter: a `---` line, `key: value` lines, and a closing `---`. Three keys mean something; values may be quoted; anything else is ignored. Lists, nested keys and multi-line values are not understood.

| Key | Default | Meaning |
|---|---|---|
| `author` | `Computer` | The name the post is credited to, in Discord and in the transcript (`💬 **[00:14:02] Computer in #table-talk:** …`). |
| `channel` | the channel `/scribe start` was run in | The id of a text channel in the same server to post in. A channel in another server, or a voice-only channel, fails the post. |
| `title` | the body's first paragraph | The message text when the body goes out as a file (see below). |

Everything after the front matter is the body, posted as-is. It must not be empty.

```markdown
---
author: Computer
title: Minutes so far
---
# Minutes so far

- The party owes the ferryman **2 gp**.
- Wren is back from snacks.
```

**What happens.** A body within Discord's 2000-character limit is posted as the message itself. A longer one is attached as a `.md` file named after the inbox file, and the message text is the `title`, or the body's first paragraph (a heading loses its `#`), cut to fit. Mentions in a post never ping anyone. The posted file is moved to `inbox/posted/`. A file that could not be posted is moved to `inbox/failed/` with a `<name>.error` beside it saying why: unterminated or malformed front matter, an empty body, an unknown or wrong channel, or Discord refusing the message. Other files in `inbox/` are left alone.

Each post is recorded like a `/roll` is: one chat entry in `chat.jsonl`, one `💬` line in `live.md` and `transcript.md`, and a `chat` row in exports, credited to the `author`, with `"bot": true`, the Discord message id, the whole body as `text` (also when it went out as a file, whose link is under `attachments`), and `"post": "<name>.md"` naming the inbox file. Its time is the moment it was sent. Scribby does not otherwise record its own messages, so a post is never on record twice.

**While paused.** Nothing is posted or recorded while the recording is paused: files wait in `inbox/` and go out, in name order, when it resumes. Files still waiting when the recording stops (or when a pause is ended by a stop) are moved to `failed/` with that as the reason; after a stop nothing is read from the folder any more, and `session.json` drops its `inbox` field. A post already being sent when the stop comes goes out and is recorded.

**Across a restart.** Nothing is ever posted twice. What is in `posted/` stays there and is not looked at again. A file that was being posted when the bot went down is in `inbox/` as `<name>.md.sending`; since the message may or may not have reached Discord, the restored session files it under `failed/` (its `.error` says so) rather than send it again. Files dropped while the bot was down are posted when the recording resumes; if the recording is finished instead of resumed (see [Restarts and updates](#restarts-and-updates)), they are filed under `failed/`. After a crash, which leaves nothing to resume, the next start closes the session and files whatever is in its inbox under `failed/` the same way.

**How quickly.** The folder is watched with `fs.watch` and listed every `SCRIBBYDASCRIBE_INBOX_POLL_MS` (2 s) besides, because on a podman volume watch events can go missing. Expect a post within a poll interval. Set `SCRIBBYDASCRIBE_INBOX=false` to turn the inbox off: no folder is created and `session.json` has no `inbox` field.

**On the host** the writer needs write access to each session folder's `inbox/`. Scribby's container runs as root on its volume, so a writer running as another user needs the sessions folder shared with it writable; see the note in `deploy/scribbydascribe.nix`.

### Party mode (`/scribe transpose`)

Sometimes several people are in the room with one Discord account, sharing its mic — a table of players around one laptop, say. `/scribe transpose @user Alice, Bob, Cara` tells the bot to split that account's clips between up to 8 named party members instead of labelling everything with the Discord display name.

Splitting is done by voice, not by anything Discord tells the bot (it only ever sees one audio stream per account): each clip gets a voice embedding from a small speech model, and clips are clustered online into the declared names as the call goes, one cluster per name. It is best-effort, not real diarization — expect some lines under the wrong name, especially early in a call before each voice has said enough, or when voices sound alike. `SCRIBBYDASCRIBE_VOICE_SPLIT_THRESHOLD` (below) tunes how readily it starts a new cluster rather than reusing an existing one.

A party member's lines read `**[00:03:40] Bob (via Gig):**` in `transcript.md`, so the underlying Discord account is never lost, and each gets its own file under `tracks/`. The speech model downloads once, the first time any server uses `/scribe transpose` (see Deploying, below).

Declaring a roster only changes clips from then on; it does not relabel what already happened automatically. To fix up a recording that already finished — whether it predates party mode entirely, or was split under different names — `/scribe transpose` offers a menu of that account's past recordings here, and re-splitting one rewrites its `transcript.md`/`.srt`/`.json`, `events.jsonl` and `tracks/` in place.

The roster itself (who is declared behind which account, per server) lives in `transpose.json` at the top of the sessions directory, not inside any one session's folder.

### House vocabulary

Whisper has never heard of your server. Left alone it writes Lilu as "Lelu" or "Leeloo", Scribby as "Scrooby" and Column & Coin as "Column and Coing". So before each clip Scribby primes it with a short sentence naming the people in the call and the server's own words, and the model spells them that way.

The names take care of themselves: everyone in the voice channel (by display name), everyone who has spoken, and everyone who has posted in chat during the recording, refreshed for each clip, so someone who joins mid-call is in the list from their first line. The words are yours to give, as a **glossary**: a file on the host, under the sessions directory, read at the start of each recording.

```
<data dir>/glossary/<server id>.md   # one server's words (the server ID, from Discord's developer mode)
<data dir>/glossary/default.md       # for any server without its own file
```

One term per line, spelled the way you want it to appear, with `#` starting a comment:

```markdown
# the house
Scribby
Lord Gig
Lilu
# the campaign
Column & Coin
Majórem Glóriam
# tools people mention
Ready Room
MusicBrainz
```

On spacedock the data directory is `/var/lib/scribbydascribe/sessions`. Words for every server can also be given in the environment, as `SCRIBBYDASCRIBE_GLOSSARY="Scribby, Ready Room"`, and `scribby-live` uses that list too. A name that appears in both the call and the glossary is spelled the glossary's way.

The sentence is capped at about 320 characters so it stays well inside Whisper's prompt window: a long glossary and a crowded call are trimmed from the end of whichever is taking up more room, so keep the words that matter most near the top of the file. It is passed as faster-whisper's `initial_prompt`, and as its `hotwords` where the installed version has them. Priming costs a little: on spacedock-like hardware a clip takes roughly a tenth longer to transcribe with a full prompt than without (measured on the `small` model: about 4.4 s against 5.0 s for a 7 s clip). `/scribe status` measures the real rate, so its time estimates stay right either way. A server with no glossary and nobody in the call pays nothing.

### Breath noise and "Thank you."

Whisper, trained on subtitled video, invents a line when it hears nothing much: "Thank you.", "You", "Mm-hmm", "Thanks for watching!" or subtitle credits, out of a breath or a click. Clips shorter than `SCRIBBYDASCRIBE_MIN_CLIP_MS` are never transcribed, and the worker drops a segment:

- when Whisper's own `no_speech_prob` for it is above `WHISPER_MAX_NO_SPEECH` (0.6);
- when its text is one of those stock phrases (case and trailing punctuation aside) and Whisper was unsure of it, `avg_logprob` under `WHISPER_MIN_LOGPROB` (-1.0);
- when its text is one of those phrases and the clip is shorter than `WHISPER_MIN_PHRASE_MS` (1500 ms), however sure Whisper sounds.

A real "Thank you." spoken over a couple of seconds, or any other words Whisper merely mumbled through, stays. Each drop is logged at debug level with its text and numbers (`WHISPER_LOG_LEVEL=debug`), so the thresholds can be tuned from the journal. The rule itself is `worker/segment_filter.py`.

### Export format

`md` keeps each session's own transcript as-is. For `jsonl`/`csv`, each row is one spoken line, in time order across all the chosen sessions:

| Field | Meaning |
|---|---|
| `session` | The session's folder name |
| `guild`, `channel` | Server and voice channel names |
| `session_started_at` | ISO time the session started |
| `kind` | `speech` or `chat` |
| `text_channel` | For chat, the text channel it was posted in; empty for speech |
| `speaker`, `speaker_id` | Display name and Discord user ID (the author, for chat; for an inbox post, the front-matter author and the bot's ID) |
| `start_ms`, `end_ms` | Offsets from the session start (equal, for chat) |
| `start_at` | ISO time the line was said or posted |
| `text` | What was said or posted; chat attachments are appended as URLs |
| `attachments` | For chat, the saved text attachments as `<session folder>/attachments/<file>` paths, space-separated; empty otherwise |

JSONL has one JSON object per line. CSV has a header row and uses CRLF line endings, with RFC 4180 quoting. Discord caps a bot's upload at 10 MiB. A larger export is saved on the host in `/var/lib/scribbydascribe/exports/` (`SCRIBBYDASCRIBE_EXPORT_DIR` in the container) instead, and the reply names the file.

An `audio` export is one Ogg Opus file per session, named after its folder: the call mixed down (`tracks/mix.ogg`), or the one speaker's track when only one person spoke. As many as fit in 10 MiB (and 10 files) come with the reply. The rest are copied to the exports folder on the host, and the reply names them. At 64 kbit/s that is roughly 20 minutes of call per upload, so a long session will usually land on the host. A session whose tracks could not be built is listed as having no audio. The per-speaker tracks stay in each session's `tracks/` folder.

## What a session leaves behind

`/var/lib/scribbydascribe/sessions/2026-09-24T20-00-00_Council/`

| File | Contents |
|---|---|
| `transcript.md` | A readable transcript, e.g. `**[00:01:12] Lord Gig:** …`. A speaker's lines that follow closely on each other are joined into one paragraph. |
| `transcript.srt` | Subtitles, one cue per line. Load this against a video to check the sync. Kept on the host only; it is not posted to Discord. |
| `transcript.json` | Every line with start and end in ms, speaker ID and name, plus the list of clips. |
| `live.md` | The transcript so far, growing during the call (see [Live notes](#live-notes)). |
| `inbox/` | Where something outside the bot drops a Markdown file to have it posted into the call (see [Posting into a call](#posting-into-a-call)). Posted files end up in `inbox/posted/`, failed ones in `inbox/failed/` with a `.error` beside each. |
| `events.jsonl` | Transcribed clips, appended as the call goes, so a crash still leaves a record. |
| `chat.jsonl` | Text messages posted anywhere in the server during the recording, appended as they arrive, and posts made through the inbox (`"bot": true`, with `post` naming the file). They are also interleaved into `transcript.md` (marked 💬) and listed under `chat` in `transcript.json`. |
| `attachments/<message id>-<name>` | Text files posted in chat (Markdown, `.txt`, JSON, CSV, up to the size cap), saved as posted. `transcript.json` names each on its message as `path`. |
| `resume.json` | Only while the bot is down mid-recording: what it needs to carry on. It is removed when the session is picked up again. |
| `session.json` | Metadata. `startedAtMs` is the sync anchor: every timestamp is an offset from it. `live` says whether `live.md` is still growing; `inbox` names the inbox folder while posts are taken. A session a crash left open and the next start closed has `closedBy: "startup sweep"`, `closedAt`, and `transcript` saying whether one could be built, and no `inbox`. |
| `tracks/<name>.ogg` | One track per speaker. Every track is exactly as long as the session and is silent while that person isn't talking. |
| `tracks/mix.ogg` | All speakers mixed together. |
| `clips/*.wav` | The raw clips, one per speaking turn. |

Because every track starts at the same moment as the transcript, lining up video recorded later (see the roadmap) only needs one offset.

## Running Scribby yourself

The rest of this README is for whoever hosts the bot.

### Setting up the Discord bot (one time)

1. Go to <https://discord.com/developers/applications>, choose **New Application**, open **Bot**, and choose **Reset Token**. Copy the token.
2. On the same **Bot** page, under Privileged Gateway Intents, switch on **Message Content Intent**. This lets the bot record text chat alongside the call. It is the only privileged intent needed; without it, voice is still recorded.
3. Build the invite URL. Open **OAuth2 → URL Generator** and set:
   - **Scopes:** tick both `bot` and `applications.commands`. Without `applications.commands` the bot joins but the server gets no slash commands. The **Bot Permissions** box appears only after you tick `bot`.
   - **Bot Permissions:** View Channels, Send Messages and Attach Files (under Text Permissions), Connect (under Voice Permissions), and Change Nickname (under General Permissions, for the `(recording)` nickname; without it the bot logs that it cannot and records all the same). Nothing else is needed.
   - **Integration Type:** Guild Install.
   - **Redirect URL:** leave it empty.

   The generated URL should look like this, with your application ID from **General Information** (the hosted Scribby's is `1552827800128327680`, used in the link at the top):
   ```
   https://discord.com/oauth2/authorize?client_id=<APPLICATION_ID>&permissions=68193280&integration_type=0&scope=bot+applications.commands
   ```
   `68193280` is those five permissions together, so you can also type the URL by hand. A server that added the bot before Change Nickname was asked for can grant it under Server Settings → Roles → the bot's role, with no need to invite it again. The bot also prints this link to its log when it starts (`[bot] invite link: …`). Open it, pick the server, and authorize. You need Manage Server on that server. Use the same URL for every server you add the bot to.

   Chat is only recorded from text channels where the bot has View Channels, so hide a channel from the bot's role to keep it out.
4. Optional: to control who may record, use Server Settings → Integrations → scribbydascribe.
5. For anyone but you to add the bot, **Public Bot** must be on under **Bot**. Turn it off to keep the invite link to yourself.
6. You get a DM whenever someone else starts a recording, on any server, and another when it ends saying whether the bot is now idle and safe to update (see `SCRIBBYDASCRIBE_NOTIFY_OWNER` below).

**If a server has the bot but no commands:**
- `DISCORD_GUILD_ID` may be set (see the deployment section below). It registers the commands in that one server only, so any other server gets none. Remove it to register them everywhere. Global commands can take up to an hour to appear.
- The bot may have been invited without the `applications.commands` scope. Kick it and invite it again with the URL above.

### Deploying on spacedock

1. Release to the `master` branch of `github:gignsky/scribbydascribe`. `master` is the release branch that spacedock deploys, and it only moves through [roll-flow](https://github.com/gignsky/roll-flow): work on a `roll/` branch (`rf create <slug>`), `rf graduate` it into `rolling`, then `rf promote` `rolling` into `master`. The gates in `.roll-flow.toml` run the tests and build the image first.
2. Add the secret with `just sops`, as a key `scribbydascribe-env` whose value is an env file:
   ```
   DISCORD_TOKEN=...
   DISCORD_GUILD_ID=...   # optional, for testing: registers the commands instantly, but ONLY in that server. Leave it out to use the bot in more than one server.
   ```
3. In `.dotfiles/flake.nix`, add the input:
   ```nix
   scribbydascribe = {
     url = "github:gignsky/scribbydascribe/master";
     inputs.nixpkgs.follows = "nixpkgs";
   };
   ```
4. Copy `deploy/scribbydascribe.nix` to `containers/services/scribbydascribe.nix` and add `./scribbydascribe.nix` to the imports in `containers/services/default.nix`.
5. Run `just rebuild` on spacedock, then `journalctl -u podman-scribbydascribe -f`. On first start it downloads the Whisper model (about 500 MB for `small`) into `/var/lib/scribbydascribe/models`. The `/scribe transpose` speaker-embedding model downloads the same way, the first time any server uses it (a couple hundred MB more).

## Configuration

These are all environment variables. The defaults suit spacedock.

| Variable | Default | Meaning |
|---|---|---|
| `WHISPER_MODEL` | `small` | Whisper model size: `base`, `small`, `medium` or `large-v3`. Larger models are more accurate and slower on the CPU. |
| `WHISPER_LANGUAGE` | `en` | Language of the speech. Leave it empty to auto-detect per clip. |
| `WHISPER_DEVICE` / `WHISPER_COMPUTE_TYPE` | `cpu` / `int8` | The Polaris GPU has no CUDA, so transcription runs on the CPU. |
| `WHISPER_MAX_NO_SPEECH` | `0.6` | A segment whose `no_speech_prob` is above this is dropped. See [Breath noise](#breath-noise-and-thank-you). |
| `WHISPER_MIN_LOGPROB` | `-1.0` | A stock Whisper phrase ("Thank you.", "You", subtitle credits) with `avg_logprob` below this is dropped. |
| `WHISPER_MIN_PHRASE_MS` | `1500` | A stock Whisper phrase on a clip shorter than this (ms) is dropped. |
| `WHISPER_LOG_LEVEL` | `info` | `debug` logs each dropped segment with its numbers, for tuning the three above. |
| `SCRIBBYDASCRIBE_GLOSSARY` | empty | House words for every server, comma-separated, on top of the glossary files under `<data dir>/glossary/`. See [House vocabulary](#house-vocabulary). |
| `SCRIBBYDASCRIBE_SILENCE_MS` | `800` | Silence that ends a speaker's clip. |
| `SCRIBBYDASCRIBE_MAX_CLIP_MS` | `10000` | Long speeches are split at this length so they transcribe, and reach the live notes, while the call is still going. |
| `SCRIBBYDASCRIBE_LIVE_NOTES` | `true` | Keep `live.md`, the transcript so far, in each session folder as the call goes. |
| `SCRIBBYDASCRIBE_MIN_CLIP_MS` | `400` | Clips shorter than this are kept as audio but not transcribed, because Whisper invents words on coughs and clicks. Longer ones go through the [hallucination sieve](#breath-noise-and-thank-you). |
| `SCRIBBYDASCRIBE_INBOX` | `true` | Watch `inbox/` in each session folder and post the Markdown files dropped there into the call (see [Posting into a call](#posting-into-a-call)). |
| `SCRIBBYDASCRIBE_INBOX_POLL_MS` | `2000` | How often the inbox is listed, on top of the filesystem watch, which can miss events on a podman volume. |
| `SCRIBBYDASCRIBE_ALONE_TIMEOUT_MS` | `120000` | How long the bot stays alone in the channel before it stops. |
| `SCRIBBYDASCRIBE_RESUME_AFTER_RESTART` | `true` | On a container stop, suspend recordings and carry on with them when the bot starts again, instead of finishing them. |
| `SCRIBBYDASCRIBE_RESUME_WINDOW_MS` | `900000` | If the bot is down longer than this, suspended recordings are finished as they stood instead of resumed. |
| `SCRIBBYDASCRIBE_SWEEP_STALE` | `true` | On startup, close the recordings a crash left open: mark them ended in `session.json` and `live.md`, and build their transcripts from what is on disk. See [Restarts and updates](#restarts-and-updates). |
| `SCRIBBYDASCRIBE_RECORDING_NICKNAME` | `true` | Wear `<name> (recording)` as the bot's nickname in a server while it records there, and put the old one back when the recording ends. Needs the Change Nickname permission. |
| `SCRIBBYDASCRIBE_RECORD_CHAT` | `true` | Also record text messages posted in the server while recording. Needs the Message Content intent. |
| `SCRIBBYDASCRIBE_ATTACHMENT_MAX_BYTES` | `262144` | A text attachment posted in chat (Markdown, `.txt`, JSON, CSV, or anything served as `text/*`) up to this size is saved into the session folder and inlined in the transcript; bigger ones, images and audio stay links. `0` keeps every attachment as a link. |
| `SCRIBBYDASCRIBE_ATTACHMENT_LIVE_LINES` | `40` | How many lines of a saved attachment `live.md` shows, with a pointer to the file for the rest. The transcript always has all of it. |
| `SCRIBBYDASCRIBE_EXPORT_DIR` | `/data/exports` | Where an export too big to upload to Discord is saved. On spacedock that is `/var/lib/scribbydascribe/exports`. |
| `SCRIBBYDASCRIBE_VOICE_SPLIT_THRESHOLD` | `0.75` | `/scribe transpose`'s voice-matching cosine similarity (0-1). Lower catches more of the same person's lines but blurs similar voices together; higher keeps voices apart but can splinter one person into several. |
| `SCRIBBYDASCRIBE_NOTIFY_OWNER` | `true` | DM the bot's owner whenever someone else starts a recording, on any server: who started it, the server, the voice channel and a link to it. A second DM when that recording ends says how long it ran and whether any other recording is still running, ending "Scribby is idle, safe to update" when none is. Recordings the owner starts are not reported. The owner must share a server with the bot and accept DMs from it. |
| `SCRIBBYDASCRIBE_OWNER_ID` | the application's owner | The Discord user ID to DM instead of the application's owner (or, for an app owned by a team, the team's owner). |
| `SCRIBBYDASCRIBE_JOIN_NOTICE` | `speak` | How the call is told it is being recorded, beyond the one text notice `/scribe start` posts: `speak` (Scribby says a greeting over the call, on start and once to each person who joins), `text` (a short line in the voice channel's chat instead, at most one every five minutes), `both`, or `none`. See [Recording notices](#recording-notices). |
| `SCRIBBYDASCRIBE_TTS_PHRASE` | Scribby's greeting | What is said. `{name}` is who is greeted (`everyone` on start), `{channel}` the voice channel, and `{chat}` becomes `, text chat included` when chat is recorded. The default: "Greetings, {name}! Scribby the Scribe here, quill inked and ready. {channel} is being recorded and transcribed{chat}, so everything you say goes in the book. Speak clearly; I write down exactly what I hear." |
| `SCRIBBYDASCRIBE_TTS_VOICE` | `en-gb-x-rp` | The espeak-ng voice (`espeak-ng --voices`), with an optional variant after a plus sign, e.g. `en-gb-x-rp+m3` or `en-us+f2`. |
| `SCRIBBYDASCRIBE_TTS_SPEED` | `150` | Its speed, in words per minute. |
| `SCRIBBYDASCRIBE_ESPEAK` | `espeak-ng` | The espeak-ng binary. The image sets it to its own copy. |

## Development

```sh
nix develop          # node 22, python + faster-whisper, ffmpeg, espeak-ng (Scribby's voice, and the test voices)
npm ci
npm test             # unit tests + a speech round trip through Opus and Whisper
DISCORD_TOKEN=... npm start
nix build            # the OCI image  (nix build .#scribbydascribe for just the program)
```

`CHANGELOG.md` is part of the build: every roll adds an entry there (what changed, the configuration it adds, and the steps to test it from Discord), and `/scribe changelog` reads it, so a deployed build can say what is in it and how to try it. The version it names comes from `package.json`, which roll-flow owns.

The round-trip test synthesises two voices with espeak-ng and encodes them to Opus the way a Discord client does. It then runs them through the bot's decoder, clip builder, Whisper worker and transcript writer, and checks that each voice's words land under the right speaker at the right time.

## Limits

- **No video.** Discord's bot API cannot receive cameras or Go Live streams. The only tools that can are selfbots, which break Discord's terms of service.
- **Encryption.** Discord has end-to-end encrypted all calls (DAVE) since 2026. Receiving audio needs `@discordjs/voice` ≥ 0.19.2 with `@snazzah/davey`, and both are pinned here. If Discord changes the protocol, update those two packages first.
- **Consent.** Recording is announced when it starts, and Scribby greets each person who joins while it runs. It cannot tell who has agreed: anyone who has not should leave the call. See [Privacy and consent](#privacy-and-consent).

## Roadmap

- Video sync: a capture machine records the Discord client window with OBS, and a small helper reads `session.json` to trim or offset the video to `startedAtMs`.

## scribby-live: a live transcript in a text file (CLI)

The same Whisper pipeline without Discord, for a shell on a workstation (merlin). It listens to a microphone, or whatever the machine is playing, and appends what it hears to a plain text file as it is said, so Claude (or `tail -f`) can read the file while it grows.

```
nix shell .#scribbydascribe -c scribby-live -o ~/live.txt
```

From a checkout: `nix develop -c node src/cli.js -o ~/live.txt` (or `npm run live -- -o ~/live.txt`).

The file only ever grows. Each utterance is complete when it appears, as a Markdown paragraph, `**[HH:MM:SS] label:** text` (`--format txt`, or a `.txt` file name, gives plain `[HH:MM:SS] label: text` lines), with the time counted from the start of the run (the header line the run writes says when that was). Point Claude at the file, e.g. `tail -n 40 ~/live.txt`, or watch it with the Monitor tool.

| Option | |
|---|---|
| `-o, --output FILE` | transcript file (default `./live-transcript.md`); appended to, `--fresh` empties it first |
| `-s, --source label=device` | what to hear; repeat it to label several. On a call, `-s me=default -s them=<sink>.monitor` (`pactl list short sources`) tells your voice from everyone else's |
| `--no-follow` | by default, on a terminal, new lines are also shown there as they are written, like `tail -f`; this turns that off (`--follow` forces it when piped) |
| `-f, --file PATH` | read raw 16 kHz mono s16le from a file or `-` (stdin) instead of a mic |
| `-m, --model` | `tiny`/`base`/`small`/`medium`. Default `small`; if it logs "falling behind", go smaller |
| `-l, --language` | e.g. `en`, `de`, or `auto` |
| `--translate` | write English for speech in any language (Whisper's translate task) |
| `--silence`, `--max-clip`, `--threshold` | how pauses cut utterances (ms, ms, loudness) |

An utterance appears after you pause (0.7 s by default) or after 10 s of continuous speech. Ctrl-C finishes what was heard and exits. Needs `parecord` or `pw-record` on the PATH. Speech is labelled by source only; there is no per-person split within one source.
