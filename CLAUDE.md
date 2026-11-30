# CLAUDE.md: scribbydascribe

A Discord bot that records voice calls and writes per-speaker, timestamped transcripts. It ships as an OCI image that runs on the fleet host **spacedock**. The `.dotfiles` repo consumes it as a flake input, the same way it consumes avecmoi.

## Layout

| Path | Role |
|---|---|
| `src/index.js` | discord.js client, the `/scribe` commands (start, pause, resume, stop, status, export, changelog, help) and `/roll`, auto-stop, and shutdown: recordings are suspended on a stop and resumed on the next start |
| `src/intents.js` | which gateway intents to ask for, and the Message Content grant check that keeps a refusal from being fatal |
| `src/dice.js` | dice notation for `/roll`: parse, roll, and show the working |
| `src/changelog.js` | `CHANGELOG.md` parsed into versions and roll entries, and rendered for `/scribe changelog` (the summary, one entry in full, messages split under Discord's limit), as pure functions; plus the two soft-failing loaders for the file and the version in `package.json` |
| `src/status.js` | the help text, the `/scribe status` wording, and whether a voice-state change is someone joining the recorded call, as pure functions |
| `src/notice.js` | the recording-notice policy as pure functions: what is spoken and what is posted on start, join and resume (`SCRIBBYDASCRIBE_JOIN_NOTICE`), the greeting phrase, the rate-limited join line and the `live.md` note |
| `src/tts.js` | Scribby's voice: espeak-ng -> ffmpeg -> PCM, and `Announcer`, which plays phrases one at a time through an `@discordjs/voice` AudioPlayer and never throws |
| `src/sweep.js` | the startup sweep: closes session folders a crash left open (`session.json` still live, no `resume.json`), marks `live.md`, and builds the transcript from `events.jsonl`/`chat.jsonl` with `src/output.js`; never deletes, never posts |
| `src/nickname.js` | the `<name> (recording)` nickname as pure-ish functions over a guild member: put it on, keep it across a restart, put the old one back |
| `src/export.js` | lists finished sessions and renders the combined JSONL/CSV/Markdown export, or picks each session's audio |
| `src/session.js` | one recording: voice receive, a clip per speaker's turn, pause/resume, text chat, the transcription queue and its progress, live notes (`live.md`), final outputs, and suspend/restore across a restart (`resume.json`) |
| `src/cli.js`, `src/live.js` | `scribby-live`: the no-Discord CLI. Listens to a mic/monitor (parecord or pw-record) or a raw PCM file/stdin, cuts it into clips at pauses (`Endpointer`), and appends one `[HH:MM:SS] label: text` entry per utterance (Markdown by default) to a file that readers can tail while it grows |
| `src/livenotes.js` | the lines of `live.md`, the transcript a session appends as the call goes (scribby-live's format), for reading during the call |
| `src/attachments.js` | text attachments posted in chat: which are saved (type, size cap), the safe file name under `attachments/`, the download, and the quoted/fenced block that inlines one under its chat line |
| `src/inbox.js` | the other direction: `inbox/` in a session folder, watched (fs.watch plus a poll) for Markdown files to post into the call; parses the front matter, splits a long body into an attachment, and moves each file to `posted/` or `failed/` exactly once. The posting and `recordPost` are in `src/session.js`; the writer's contract is "Posting into a call" in the README |
| `src/audio.js` | PCM helpers and `ClipBuilder` (keeps clips true to the wall clock) |
| `src/transcriber.js` | drives the Python worker over JSON lines on stdin/stdout (a clip's job carries its `vocabulary`), and measures its speed for the status time estimates |
| `src/vocabulary.js` | the house vocabulary Whisper is primed with per clip: the glossary files (`<dataDir>/glossary/<guildId>.md`, `default.md`, `SCRIBBYDASCRIBE_GLOSSARY`), the names, and the capped `initial_prompt` sentence and `hotwords` |
| `src/output.js` | transcript md/srt/json and ffmpeg-built aligned speaker tracks |
| `worker/transcribe.py` | long-lived faster-whisper process; `worker/segment_filter.py` is its drop rule for hallucinated segments, a pure function with its own unittest run by `test/worker.test.js` |
| `nix/package.nix`, `nix/image.nix`, `flake.nix` | the program, the image (`packages.default`) and the dev shell |
| `CHANGELOG.md` | what each roll changed, its config, and how to test it from Discord; shipped in the build and read by `/scribe changelog` (see Workflow below) |
| `.roll-flow.toml` | the roll-flow declaration: branches, gates, versioning (see Workflow below) |
| `deploy/scribbydascribe.nix` | reference copy of the spacedock service payload; the live copy is in `.dotfiles/containers/services/` |

## Commands

```
nix develop -c npm ci
nix develop -c npm test      # incl. an Opus -> Whisper speech round trip
nix build .#scribbydascribe  # the program; runs the unit tests in checkPhase
nix build                    # the OCI image tarball
```

`nix/package.nix` builds the npm dependencies straight from `package-lock.json` (`importNpmLock`), so there is no `npmDepsHash` to keep up to date; commit the lockfile with any dependency change. `nix develop` prints the roll-flow cheat sheet and clears a host `LD_LIBRARY_PATH` that would break ffmpeg.

## Workflow: roll-flow

This repo follows [roll-flow](https://github.com/gignsky/roll-flow), always. `.roll-flow.toml` declares it; `rf` (alias of `roll-flow`) runs it.

```text
master                 <- stable, the release spacedock deploys; advanced only by `rf promote`
  └─ rolling           <- integration; advanced only by `rf graduate`
       └─ roll/N-MMDD-slug   <- numbered work branches, from `rf create <slug>`
```

`.dotfiles` pins the flake input to `github:gignsky/scribbydascribe/master`, so a promotion is a release: spacedock gets it on its next `nix flake update scribbydascribe`.

- Before changing anything, run `rf status`. If you are not on a roll branch, start one with `rf create <slug>` (or switch to the roll the work belongs to). Never commit to `rolling` or `master` by hand, and never merge into them with plain `git merge` or a GitHub PR merge; that bypasses the gates.
- A side branch (e.g. `claude/...`) is brought into a roll with `rf integrate <branch>`, not merged straight into `master`.
- `rf verify` runs the gates for the current branch. `rf graduate` merges a roll into `rolling` (gates: flake check, `npm ci`, unit tests, `nix build .#scribbydascribe`); `rf promote` merges `rolling` into `master` (adds the Whisper round trip and the OCI image build). Do not pass `--force` unless Gig asks, and give a real `--reason` when he does.
- The version lives in `package.json` and rf owns it: `rf create` marks it `X.Y.Z-roll<N>`, graduate and promote resolve it, and `nix/package.nix` reads it from there. Do not hand-edit it to a `-roll` or `-dev` value. A promotion needs `package.json` ahead of `master`; `rf promote` offers the bump.
- Graduating and promoting are Gig's calls unless he says otherwise. Finish a roll by getting `rf verify` green and say so.
- Every roll adds its entry to `CHANGELOG.md`, under the current `X.Y.Z (unreleased)` section, newest roll first: `### Roll N: title`, a `Branch \`roll/N-...\`, tip \`<commit>\`.` line, a short paragraph of what changed, `**Config:**` (the env vars it adds, or `none`), and a `**How to test**` numbered list of concrete steps for Gig in Discord (what to do, what he should see, where to look on spacedock when it is a file). The entry is written from the code and the README, not from memory; `test/changelog.test.js` checks the file parses and every entry has steps. `/scribe changelog` reads the file at startup, so the entry is part of the build it describes.

## Versioning

`package.json` is the single source of truth. `nix/package.nix` reads it, and `nix/image.nix` tags the OCI image with it (`scribbydascribe:<version>`), so `podman ps` on spacedock shows which build is running. Never hardcode a version or a `latest` tag anywhere else; `.dotfiles` reads the tag from `imageFile.imageTag`.

Releases go through roll-flow (`.roll-flow.toml`): `rf` bumps `package.json` natively, `version_gate` fails a verify/promote on an unbumped version, and `rf promote` tags the release. The graduate and promote gates run `scripts/check-changelog.sh`, which fails unless `CHANGELOG.md` has a `## X.Y.Z` heading for the `package.json` version (`-roll<N>`/`-dev` suffixes ignored), so every version bump ships with its changelog entry. When you bump `package.json`, bump the two version lines at the top of `package-lock.json` to match (`npm version --no-git-tag-version <v>` does both).

## Rules

- `@discordjs/voice` must stay ≥ 0.19.2 and keep `@snazzah/davey`, or audio receive breaks under Discord's DAVE end-to-end encryption.
- `opusscript` is pinned to `^0.0.8` to satisfy prism-media's peer range. Keep native `@discordjs/opus` out, because it complicates the Nix build.
- Recording chat needs the privileged Message Content intent. Asking for one Discord has not granted is fatal, not merely refused: the gateway closes with 4014 and the error escapes as an uncaught exception that no catch around `login()` can see. `src/intents.js` therefore checks the application's flags over REST before connecting, and keeps a reactive fallback plus a `process.on('uncaughtException')` net for when the probe cannot tell. Keep all three; voice-only is always better than offline.
- A container stop is usually an update, so it suspends recordings rather than ending them. Anything a session needs to carry on must be in `resume.json` (`RecordingSession#state`) or in its append-only `events.jsonl`/`chat.jsonl`. A clip whose transcription is cut off by the worker being killed is left for the requeue, never counted as failed.
- A session folder must never say `live: true` for ever. Only a suspended recording (`resume.json`) is resumed; anything else still open at startup is closed by the sweep (`src/sweep.js`), after `resumeSuspended` and leaving the sessions in `sessions`/`finishing` alone. The sweep rewrites `session.json` (dropping `inbox`), appends to `live.md` and files waiting inbox posts under `inbox/failed/`; it deletes nothing, transcribes nothing and posts nothing to Discord.
- Lifecycle side effects (the `(recording)` nickname, the owner DMs) never fail a recording: a missing permission or a closed DM is logged, once where it would repeat, and ignored. The nickname stays on across a suspend and resume, since the recording carries on, and comes off wherever nothing is recording at startup.
- Never commit tokens. The bot token only ever lives in sops (`scribbydascribe-env` in nix-secrets).
- Recording notices are quiet: `/scribe start` posts one text notice, where it was run, and everything else is Scribby's spoken greeting (`src/notice.js` decides, `src/tts.js` speaks). Never post a text mention per joiner. A greeting that cannot be said is logged and falls back to one rate-limited line; it must never fail the recording. The bot joins unmuted only when it is going to speak (`RecordingSession#speaks`), since Discord drops audio from a self-muted member.
- Video capture is out of scope for the bot: Discord's bot API can't receive video, and selfbots break Discord's terms.
