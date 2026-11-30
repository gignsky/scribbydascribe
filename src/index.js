#!/usr/bin/env node
// scribbydascribe: records a Discord voice call and writes a per-speaker transcript.
//
//   /scribe start   join your voice channel and begin recording
//   /scribe pause   stop capturing audio, but stay in the call
//   /scribe resume  capture again after a pause
//   /scribe stop    finish, write the files, post the transcript here
//   /scribe status  what is being recorded, or how far a stopped one has got
//   /scribe export  combine chosen sessions' transcripts into one file, or get their audio
//   /scribe transpose  split one Discord user's shared mic into named party members
//   /scribe changelog  what changed in this build, and how to test it; one roll in full; or the file
//   /scribe help    list the commands
//   /roll           roll dice, e.g. `/roll 2d20kh1+5`; kept in any recording

import { copyFile, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ActionRowBuilder,
  AttachmentBuilder,
  ChannelType,
  Client,
  Events,
  InteractionContextType,
  MessageFlags,
  SlashCommandBuilder,
  StringSelectMenuBuilder,
} from 'discord.js';
import { loadConfig } from './config.js';
import { intentsFor, isDisallowedIntents, probeChatIntent } from './intents.js';
import { RecordingSession, Suspended, findSuspended } from './session.js';
import { sweepStale } from './sweep.js';
import { isRecordingNick, restoreNick, wearRecordingNick } from './nickname.js';
import { Transcriber } from './transcriber.js';
import { clock } from './output.js';
import {
  helpText,
  describe,
  describeLast,
  finishedLine,
  inviteUrl,
  joinedRecording,
  ownerAlert,
  ownerDone,
  ownerOf,
  shouldAlertOwner,
} from './status.js';
import { roll } from './dice.js';
import {
  CHANGELOG_FILE,
  NO_CHANGELOG,
  findEntry,
  loadChangelog,
  loadVersion,
  noSuchRoll,
  renderEntry,
  rollNumber,
  splitMessage,
  summary,
  versionLine,
} from './changelog.js';
import { greetedMark, greeting, joinLine, noticePlan, startNotice, textDue } from './notice.js';
import {
  FORMATS,
  MAX_CHOICES,
  attachmentContents,
  audioFiles,
  choiceFor,
  exportRows,
  listSessions,
  planUpload,
  renderExport,
  renderMarkdown,
} from './export.js';
import { MAX_PARTY_MEMBERS, clearMembers, parseNames, setMembers } from './transpose.js';
import { rawSpeakerId } from './diarize.js';
import { applyTranspose } from './retranspose.js';

const cfg = loadConfig();
await mkdir(cfg.dataDir, { recursive: true });

// The build identifies itself: the version from package.json, in the log,
// under /scribe status and /scribe help, and at the top of /scribe changelog.
// CHANGELOG.md ships with the build; a build without it still runs.
const version = await loadVersion();
const changelog = await loadChangelog();
if (!changelog) console.warn(`[bot] ${NO_CHANGELOG}: CHANGELOG.md is not beside package.json`);

const transcriber = new Transcriber(cfg);
transcriber.start();

// Text chat is recorded alongside speech when the privileged Message Content
// intent is switched on for the bot. If it is not, carry on without: voice is
// the point, chat is the bonus.
let recordChat = cfg.recordChat;

const HOW_TO_ENABLE_CHAT =
  'Turn on "Message Content Intent" under Bot at https://discord.com/developers/applications and restart, ' +
  'or set SCRIBBYDASCRIBE_RECORD_CHAT=false to stop asking.';

// Asking Discord for a privileged intent it has not granted is fatal, not
// merely refused: the gateway closes with 4014 and the error surfaces as an
// uncaught exception from inside the websocket stack, where neither the
// try/catch around login() below nor the unhandledRejection handler can
// reach it. So settle the question over REST first, while a plain answer is
// still on offer. A null verdict means the probe could not tell, and the
// gateway decides after all -- see withoutChat.
if (recordChat && (await probeChatIntent(cfg.token)) === false) {
  recordChat = false;
  console.error(`[bot] Message Content is not enabled for this bot, so text chat will NOT be recorded. ${HOW_TO_ENABLE_CHAT}`);
}

function makeClient() {
  const c = new Client({ intents: intentsFor(recordChat) });
  c.once(Events.ClientReady, onReady);
  c.on(Events.InteractionCreate, onInteraction);
  c.on(Events.VoiceStateUpdate, onVoiceStateUpdate);
  c.on(Events.MessageCreate, onMessage);
  c.on(Events.ShardDisconnect, (ev) => {
    if (isDisallowedIntents(ev)) withoutChat();
  });
  // A discord.js client is a Node EventEmitter, which throws whatever it is
  // handed when nothing is listening for "error". Listening keeps a bad
  // moment on the gateway from becoming a dead process.
  for (const event of [Events.Error, Events.ShardError]) {
    c.on(event, (err) => {
      if (isDisallowedIntents(err)) withoutChat();
      else console.error('[bot] gateway error:', err);
    });
  }
  return c;
}

let fallback = null;
function withoutChat() {
  if (!recordChat) return fallback;
  recordChat = false;
  console.error(`[bot] Discord refused the Message Content intent, so text chat will NOT be recorded. ${HOW_TO_ENABLE_CHAT}`);
  fallback = reconnect();
  return fallback;
}

// Reconnect asking for voice only. Losing this leaves the bot logged out and
// silent, which looks like it is working, so make it a visible death that
// the service manager will restart instead.
async function reconnect() {
  const old = client;
  client = makeClient();
  try {
    await old.destroy();
    await client.login(cfg.token);
  } catch (err) {
    console.error('[bot] could not reconnect without the chat intent:', err);
    process.exit(1);
  }
}

/** guildId -> RecordingSession (one recording per server at a time) */
const sessions = new Map();
/** RecordingSession -> promise, for sessions stopped but not yet posted */
const finishing = new Map();
/** guildId -> timeout handle while the bot sits alone */
const aloneTimers = new Map();
/** guildId -> the last finished recording, for `/scribe status` afterwards */
const lastFinished = new Map();
/** interaction id -> { guildId, userId, names }, for the "also re-split a past recording?" menu */
const pendingRetranspose = new Map();
const RETRANSPOSE_MENU_MS = 10 * 60_000;

// How often a stopped recording's progress message is refreshed.
const PROGRESS_EVERY_MS = 10_000;

const command = new SlashCommandBuilder()
  .setName('scribe')
  .setDescription('Record and transcribe this voice call')
  .setContexts(InteractionContextType.Guild)
  .addSubcommand((s) => s.setName('start').setDescription('Join your voice channel and start recording'))
  .addSubcommand((s) => s.setName('pause').setDescription('Stop capturing audio for now, but stay in the call'))
  .addSubcommand((s) => s.setName('resume').setDescription('Start capturing audio again after a pause'))
  .addSubcommand((s) => s.setName('stop').setDescription('Stop recording and post the transcript'))
  .addSubcommand((s) => s.setName('status').setDescription('Show the recording, or the progress of its transcript'))
  .addSubcommand((s) =>
    s
      .setName('export')
      .setDescription('Combine chosen sessions into one file, or get their audio')
      .addStringOption((o) =>
        o
          .setName('format')
          .setDescription('jsonl or csv rows, a Markdown transcript, or the call audio (default: jsonl)')
          .addChoices(...FORMATS.map((f) => ({ name: f, value: f }))),
      ),
  )
  .addSubcommand((s) =>
    s
      .setName('transpose')
      .setDescription("Split one Discord user's shared mic into named party members, by voice")
      .addUserOption((o) => o.setName('user').setDescription('The Discord account whose mic several people share').setRequired(true))
      .addStringOption((o) =>
        o
          .setName('names')
          .setDescription(`Comma-separated party member names, e.g. "Alice, Bob" (blank stops splitting them)`),
      ),
  )
  .addSubcommand((s) =>
    s
      .setName('changelog')
      .setDescription('What changed in this build and how to test it')
      .addStringOption((o) => o.setName('roll').setDescription('A roll number for its full entry with test steps, or "all" for the whole file').setMaxLength(40)),
  )
  .addSubcommand((s) => s.setName('help').setDescription('List the /scribe commands'));

const rollCommand = new SlashCommandBuilder()
  .setName('roll')
  .setDescription('Roll dice, e.g. d20, 2d6+3, 4d6kh3 or 2d20kh1+5')
  .setContexts(InteractionContextType.Guild)
  .addStringOption((o) => o.setName('dice').setDescription('Dice notation (default: d20)').setMaxLength(100))
  .addStringOption((o) => o.setName('for').setDescription('What the roll is for, e.g. "perception"').setMaxLength(100));

const commands = [command.toJSON(), rollCommand.toJSON()];

// A bot upload is capped at 10 MiB; anything larger is saved on the host instead.
const MAX_UPLOAD = 10 * 1024 * 1024;

/** /scribe export: offer this server's finished sessions to choose from. */
async function offerExport(i) {
  const format = i.options.getString('format') ?? 'jsonl';
  const all = await listSessions(cfg.dataDir, i.guildId);
  if (!all.length) return i.reply({ content: 'No finished sessions to export yet.', flags: MessageFlags.Ephemeral });
  const shown = all.slice(0, MAX_CHOICES);
  const menu = new StringSelectMenuBuilder()
    .setCustomId(`scribe-export:${format}`)
    .setPlaceholder(format === 'audio' ? 'Sessions to get the audio of' : 'Sessions to combine')
    .setMinValues(1)
    .setMaxValues(shown.length)
    .addOptions(shown.map(choiceFor));
  const blurb =
    format === 'md'
      ? `Pick the sessions to combine into one **md** transcript, laid out like a single recording's transcript.md.`
      : format === 'audio'
        ? `Pick the sessions to get as **audio**: the whole call mixed down, one file per session.`
        : `Pick the sessions to combine into one **${format}** file, one row per spoken line.`;
  return i.reply({
    content: blurb + (all.length > shown.length ? ` Showing the ${shown.length} most recent of ${all.length}.` : ''),
    components: [new ActionRowBuilder().addComponents(menu)],
    flags: MessageFlags.Ephemeral,
  });
}

/** The menu choice: build the file and hand it back. */
async function sendExport(i) {
  const format = i.customId.split(':')[1];
  if (!FORMATS.includes(format)) return;
  await i.update({ content: `Building the ${format} export…`, components: [] });
  // Resolve choices against the listing, never against the raw values.
  const chosen = (await listSessions(cfg.dataDir, i.guildId)).filter((s) => i.values.includes(s.key));
  if (format === 'audio') return sendAudio(i, chosen);
  const rows = format === 'md' ? null : exportRows(chosen);
  const body = Buffer.from(format === 'md' ? renderMarkdown(chosen, await attachmentContents(cfg.dataDir, chosen)) : renderExport(rows, format));
  const name = `scribbydascribe-export_${new Date().toISOString().replace(/[:]/g, '-').replace(/\..+$/, '')}.${format}`;
  const lineCount = rows ? rows.length : chosen.reduce((n, s) => n + (s.lines?.length ?? 0) + (s.chat?.length ?? 0), 0);
  const summary = `${chosen.length} session(s), ${lineCount} line(s)`;
  if (body.length <= MAX_UPLOAD) {
    return i.editReply({ content: `📦 Export ready: ${summary}.`, files: [new AttachmentBuilder(body, { name })] });
  }
  await mkdir(cfg.exportDir, { recursive: true });
  await writeFile(join(cfg.exportDir, name), body);
  return i.editReply({
    content: `📦 Export ready: ${summary}. It is ${(body.length / 1048576).toFixed(1)} MiB, too big to upload here, so it was saved on the host as \`${name}\` in the exports folder.`,
  });
}

/** /scribe transpose: declare (or clear) the party members behind a shared mic. */
async function transposeUser(i) {
  const target = i.options.getUser('user', true);
  const raw = i.options.getString('names');

  if (!raw || !raw.trim()) {
    const was = await clearMembers(cfg.dataDir, i.guildId, target.id);
    return i.reply({
      content: was
        ? `${target} is no longer split into party members; their mic records as one speaker again, from the next clip on.`
        : `${target} was not being split into party members.`,
      flags: MessageFlags.Ephemeral,
    });
  }

  let names;
  try {
    names = parseNames(raw);
  } catch (err) {
    return i.reply({ content: err.message, flags: MessageFlags.Ephemeral });
  }
  await setMembers(cfg.dataDir, i.guildId, target.id, names);
  const notice =
    `🎭 **${target}**'s mic will be split into ${names.length} party member(s): ${names.join(', ')}. ` +
    `scribbydascribe does its best to tell them apart by voice, but it is not perfect -- expect some lines under the wrong name, ` +
    `especially before each voice has said much. This takes effect in the current recording (if any) and every future one, until changed or cleared.`;

  // Offer to re-split a past recording of theirs too, since this only
  // changes clips from here on. Not every server will have one to offer.
  const past = (await listSessions(cfg.dataDir, i.guildId)).filter((s) => (s.lines ?? []).some((l) => rawSpeakerId(l.speakerId) === target.id));
  if (!past.length) return i.reply(notice);

  const token = i.id;
  pendingRetranspose.set(token, { guildId: i.guildId, userId: target.id, names });
  setTimeout(() => pendingRetranspose.delete(token), RETRANSPOSE_MENU_MS);
  const shown = past.slice(0, MAX_CHOICES);
  const menu = new StringSelectMenuBuilder()
    .setCustomId(`scribe-transpose-past:${token}`)
    .setPlaceholder('Also re-split a past recording (optional)')
    .setMinValues(1)
    .setMaxValues(1)
    .addOptions(shown.map(choiceFor));
  return i.reply({
    content: `${notice}\n\n${target} also spoke in ${past.length} past recording(s) here; pick one to re-split it the same way, or ignore this.`,
    components: [new ActionRowBuilder().addComponents(menu)],
  });
}

/** The "also re-split a past recording" menu choice. */
async function retransposePast(i) {
  const token = i.customId.split(':')[1];
  const pending = pendingRetranspose.get(token);
  if (!pending) return i.update({ content: 'That request has expired; run `/scribe transpose` again.', components: [] });
  pendingRetranspose.delete(token);

  await i.update({ content: 'Re-splitting that recording…', components: [] });
  const chosen = (await listSessions(cfg.dataDir, pending.guildId)).find((s) => s.key === i.values[0]);
  if (!chosen) return i.editReply('That session is no longer available.');
  try {
    const res = await applyTranspose({ cfg, transcriber, sessionDir: join(cfg.dataDir, chosen.folder), userId: pending.userId, names: pending.names });
    return i.editReply(
      `🎭 Re-split **${chosen.channelName}**: ${res.relabeled} clip(s) sorted into ${res.names.length} name(s) (${res.names.join(', ')}). ` +
        `${res.lines} line(s) in the updated transcript.`,
    );
  } catch (err) {
    console.error('[bot] retroactive transpose failed:', err);
    return i.editReply(`Could not re-split that recording: ${err.message}`);
  }
}

const mib = (bytes) => `${(bytes / 1048576).toFixed(1)} MiB`;

/**
 * The audio choice: each session's mixed-down call audio. As many as fit go
 * up with the reply; the rest are copied to the exports folder on the host.
 */
async function sendAudio(i, chosen) {
  const found = await audioFiles(cfg.dataDir, chosen);
  const missing = found.filter((f) => !f.path);
  const { upload, save } = planUpload(found.filter((f) => f.path), MAX_UPLOAD);
  if (save.length) {
    await mkdir(cfg.exportDir, { recursive: true });
    for (const f of save) await copyFile(f.path, join(cfg.exportDir, f.name));
  }
  const notes = [`🔊 Audio ready for ${found.length - missing.length} of ${chosen.length} session(s).`];
  if (save.length) {
    notes.push(
      `Too big to upload here all at once, so saved on the host in the exports folder: ` +
        save.map((f) => `\`${f.name}\` (${mib(f.size)})`).join(', ') + '.',
    );
  }
  if (missing.length) notes.push(`No audio for: ${missing.map((f) => `\`${f.session.folder}\``).join(', ')}.`);
  notes.push('Per-speaker tracks, aligned to the session start, are in each session\'s `tracks/` folder on the host.');
  return i.editReply({
    content: notes.join('\n'),
    files: upload.map((f) => new AttachmentBuilder(f.path, { name: f.name })),
  });
}

/**
 * /scribe changelog: the running version and the newest version's entries;
 * with a roll number, that entry in full, split into as many ephemeral
 * messages as it takes; with "all", CHANGELOG.md itself. Only the asker sees
 * any of it.
 */
async function showChangelog(i) {
  const flags = MessageFlags.Ephemeral;
  const quiet = { parse: [] };
  if (!changelog) return i.reply({ content: `${versionLine(version)}\n${NO_CHANGELOG[0].toUpperCase()}${NO_CHANGELOG.slice(1)}.`, flags });
  const arg = i.options.getString('roll')?.trim();
  if (!arg) return i.reply({ content: summary(changelog, version), flags, allowedMentions: quiet });
  if (/^all$/i.test(arg)) {
    return i.reply({
      content: `The whole changelog, as shipped in this build.\n${versionLine(version)}`,
      files: [new AttachmentBuilder(fileURLToPath(CHANGELOG_FILE), { name: 'CHANGELOG.md' })],
      flags,
    });
  }
  const n = rollNumber(arg);
  const entry = n === null ? null : findEntry(changelog, n);
  if (!entry) return i.reply({ content: noSuchRoll(changelog, arg), flags, allowedMentions: quiet });
  const [first, ...rest] = splitMessage(renderEntry(entry));
  await i.reply({ content: first, flags, allowedMentions: quiet });
  for (const piece of rest) await i.followUp({ content: piece, flags, allowedMentions: quiet });
}

/** /roll: roll in public, and into this server's recording if there is one. */
async function rollDice(i) {
  const expr = i.options.getString('dice') ?? 'd20';
  const label = i.options.getString('for');
  let r;
  try {
    r = roll(expr);
  } catch (err) {
    return i.reply({ content: `🎲 ${err.message}`, flags: MessageFlags.Ephemeral });
  }
  // Show the working only when there is some; `d20` alone is just the number.
  // A hundred dice of working can outrun Discord's 2000-character limit.
  const plain = r.terms.length === 1 && r.terms[0].count === 1;
  const shown = plain || r.working.length > 1500 ? '' : ` ${r.working} =`;
  const text = `🎲 rolled \`${r.notation}\`${label ? ` for ${label}` : ''}:${shown} **${r.total}**`;
  const reply = await i.reply({ content: `${i.user} ${text}`, withResponse: true });
  sessions.get(i.guildId)?.recordRoll({
    at: i.createdTimestamp,
    messageId: reply.resource?.message?.id ?? null,
    channel: i.channel,
    user: i.user,
    member: i.member,
    text,
  });
}

async function onReady(c) {
  console.log(`[bot] scribbydascribe ${version ?? 'unknown version'} logged in as ${c.user.tag}${recordChat ? '; recording text chat too' : ''}`);
  if (cfg.guildId) {
    const guild = await c.guilds.fetch(cfg.guildId);
    await guild.commands.set(commands);
    console.log(`[bot] commands registered in ${guild.name}`);
  } else {
    await c.application.commands.set(commands);
    console.log('[bot] commands registered globally');
  }
  console.log(`[bot] invite link: ${inviteUrl(c.application.id)}`);
  if (cfg.notifyOwner && !ownerId) {
    try {
      ownerId = cfg.ownerId ?? ownerOf(await c.application.fetch());
      console.log(ownerId ? `[bot] new recordings will be reported to the owner (${ownerId})` : '[bot] could not tell who owns the bot; recordings will not be reported');
    } catch (err) {
      console.error('[bot] could not look up the bot owner:', err);
    }
  }
  // Once only: a voice-only reconnect fires ready again.
  resuming ??= resumeSuspended(c)
    .catch((err) => console.error('[bot] resuming recordings failed:', err))
    .then(() => closeStale())
    .then(() => tidyNicknames(c));
}

let resuming = null;
/** The user told about recordings someone else starts (see SCRIBBYDASCRIBE_NOTIFY_OWNER). */
let ownerId = null;
/** guildId -> how many recordings a crash had left open there, closed at this start (see closeStale) */
const swept = new Map();

/**
 * Close the recordings a crash left open (session.json still live, no
 * resume.json): after the suspended ones are back, so theirs are not
 * mistaken for stale, and leaving alone whatever is recording or finishing
 * now. Never fails the start.
 */
async function closeStale() {
  if (!cfg.sweepStale) return;
  try {
    const active = [...sessions.values(), ...finishing.keys()].map((s) => s.dir);
    for (const r of await sweepStale(cfg.dataDir, { active })) swept.set(r.guildId, (swept.get(r.guildId) ?? 0) + 1);
  } catch (err) {
    console.error('[bot] closing stale recordings failed:', err);
  }
}

/** guildId -> the nickname to put back when the recording there ends */
const nicknames = new Map();
/** guilds already told, once, that the nickname cannot be changed */
const nickWarned = new Set();

function warnNick(guild, err) {
  if (nickWarned.has(guild.id)) return;
  nickWarned.add(guild.id);
  console.warn(`[bot] could not change the nickname in ${guild.name} (the bot needs Change Nickname): ${err.message}`);
}

async function me(guild) {
  return guild.members.me ?? (await guild.members.fetchMe());
}

/** "<name> (recording)" while the session runs in its server. Never throws. */
async function wearNick(session) {
  if (!cfg.recordingNickname) return;
  const { guild } = session;
  try {
    nicknames.set(guild.id, await wearRecordingNick(await me(guild)));
  } catch (err) {
    warnNick(guild, err);
  }
}

/** The nickname from before the recording, or the name under the suffix when that is not known. Never throws. */
async function dropNick(guild) {
  if (!cfg.recordingNickname) return;
  const previous = nicknames.get(guild.id);
  nicknames.delete(guild.id);
  try {
    await restoreNick(await me(guild), previous);
  } catch (err) {
    warnNick(guild, err);
  }
}

/** After a crash the recording nickname is still on: take it off wherever nothing is recording. */
async function tidyNicknames(c) {
  if (!cfg.recordingNickname) return;
  for (const guild of c.guilds.cache.values()) {
    if (sessions.has(guild.id) || !isRecordingNick(guild.members.me?.nickname)) continue;
    console.log(`[bot] taking the recording nickname off in ${guild.name}: nothing is being recorded there`);
    await dropNick(guild);
  }
}

// DM the owner that a recording started, unless they started it. A failed DM
// (DMs closed, no shared server) is logged and never gets in the recording's way.
function alertOwner(session, starter) {
  if (!shouldAlertOwner({ notify: cfg.notifyOwner, ownerId, starterId: starter.id })) return;
  const { guild } = session.voiceChannel;
  const content = ownerAlert({
    starter: `${starter.displayName ?? starter.username} (${starter.username})`,
    guildName: guild.name,
    channelName: session.voiceChannel.name,
    channelUrl: `https://discord.com/channels/${guild.id}/${session.voiceChannel.id}`,
    recordChat,
  });
  client.users
    .send(ownerId, { content, allowedMentions: { parse: [] } })
    .catch((err) => console.error('[bot] could not tell the owner about a new recording:', err.message));
}

// ...and that it has ended, with whether the bot is now idle, so an update
// does not land in the middle of someone else's call. Once per recording;
// a restart mid-transcript is not an end.
function alertOwnerDone(session, reason) {
  if (!shouldAlertOwner({ notify: cfg.notifyOwner, ownerId, starterId: session.startedBy.id })) return;
  const running = sessions.size + [...finishing.keys()].filter((s) => s !== session).length;
  const content = ownerDone({
    guildName: session.guild.name,
    channelName: session.voiceChannel.name,
    durationMs: session.meta.durationMs,
    reason,
    running,
  });
  client.users
    .send(ownerId, { content, allowedMentions: { parse: [] } })
    .catch((err) => console.error('[bot] could not tell the owner a recording ended:', err.message));
}

/** Pick up every recording the last shutdown left suspended. */
async function resumeSuspended(c) {
  for (const { file, state } of await findSuspended(cfg.dataDir)) {
    try {
      await resumeOne(c, state);
    } catch (err) {
      console.error(`[bot] could not resume ${file}:`, err);
    }
  }
}

async function resumeOne(c, state) {
  const guild = await c.guilds.fetch(state.guildId);
  const voiceChannel = await guild.channels.fetch(state.voiceChannelId);
  const textChannel =
    (state.textChannelId && (await guild.channels.fetch(state.textChannelId).catch(() => null))) ||
    (voiceChannel.isTextBased() ? voiceChannel : null);
  const startedBy = await c.users.fetch(state.startedById).catch(() => ({ id: state.startedById, tag: state.startedByTag }));
  const session = await RecordingSession.restore({
    state,
    cfg,
    transcriber,
    voiceChannel,
    textChannel,
    startedBy,
    onLost: (reason) => finishAndPost(session, reason),
  });
  session.requeue();
  const name = voiceChannel.name;
  const down = clock(Date.now() - state.suspendedAt);

  // Stopped before the restart: only the transcript was left to finish.
  if (state.stopping) {
    console.log(`[bot] finishing the transcript of ${name} after a restart`);
    finishAndPost(session, state.reason ?? 'stopped');
    return;
  }

  const late = Date.now() - state.suspendedAt > cfg.resumeWindowMs;
  const humans = voiceChannel.members.filter((m) => !m.user.bot).size;
  let why = late ? `the bot was down for ${down}, too long to pick up again` : humans === 0 ? 'everyone left while the bot was restarting' : null;
  if (!why) {
    try {
      await session.rejoin();
    } catch (err) {
      why = `could not rejoin after a restart: ${err.message}`;
    }
  }
  if (why) {
    console.log(`[bot] not resuming ${name}: ${why}`);
    session.endAtSuspend();
    finishAndPost(session, why);
    return;
  }

  sessions.set(guild.id, session);
  wearNick(session); // still on from before the restart, as a rule
  console.log(`[bot] resumed recording ${name} after ${down} down`);
  const notice = session.pausedAt
    ? `⏸️ **scribbydascribe is back** after a restart (${down}). The recording of ${name} is still paused; \`/scribe resume\` continues.`
    : `🔴 **Recording of ${name} resumed** after a restart. The ${down} the bot was down is marked as a gap in the transcript. ` +
      (recordChat ? 'Everything said in the channel and posted in the server is being saved again.' : 'Everything said in the channel is being saved again.');
  await textChannel?.send(notice).catch(() => {});
  if (!session.pausedAt) tell(session, 'resume', { name: 'everyone', toldIn: textChannel });
}

/** Text messages anywhere in a server being recorded go into its session. */
function onMessage(msg) {
  if (!recordChat || !msg.inGuild() || msg.author.id === msg.client.user.id) return;
  sessions.get(msg.guildId)?.recordMessage(msg);
}

/**
 * Stop a session and post its transcript. Idempotent: a stop, a dropped
 * connection and the alone timer can all race here, and it posts once.
 */
function finishAndPost(session, reason, progress) {
  if (!finishing.has(session)) {
    const job = postTranscript(session, reason, progress).finally(() => finishing.delete(session));
    finishing.set(session, job);
  }
  return finishing.get(session);
}

/**
 * Keep a message showing a stopped session's progress until it is done, so
 * nobody has to keep asking `/scribe status`. Edits only when the words change.
 * @param {(content: string) => Promise<unknown>} edit
 */
function showProgress(session, edit) {
  let shown = '';
  let busy = false;
  const tick = async () => {
    if (busy) return;
    const content = describe(session.snapshot);
    if (content === shown) return;
    busy = true;
    try {
      await edit(content);
      shown = content;
    } catch (err) {
      console.warn('[bot] could not update progress:', err.message);
    } finally {
      busy = false;
    }
  };
  tick();
  const timer = setInterval(tick, PROGRESS_EVERY_MS);
  return () => clearInterval(timer);
}

/**
 * @param {(content: string) => Promise<unknown>} [progress] edits a message to
 *   show progress; without one, a progress message is posted in the channel
 *   the recording was started from.
 */
async function postTranscript(session, reason, progress) {
  // Only clear the slot if it is still ours; a new recording may have started.
  if (sessions.get(session.guild.id) === session) {
    sessions.delete(session.guild.id);
    clearTimeout(aloneTimers.get(session.guild.id));
    aloneTimers.delete(session.guild.id);
  }
  // The call is over as far as the server can see, however long the
  // transcript takes; unless a newer recording has the name already.
  if (!sessions.has(session.guild.id)) dropNick(session.guild);

  const stopping = session.stop(reason);
  if (!progress) {
    const msg = await session.textChannel?.send(describe(session.snapshot)).catch((err) => {
      console.warn('[bot] could not post progress:', err.message);
      return null;
    });
    if (msg) progress = (content) => msg.edit(content);
  }
  const stopProgress = progress ? showProgress(session, progress) : () => {};
  let res;
  try {
    res = await stopping;
  } catch (err) {
    if (!(err instanceof Suspended)) {
      alertOwnerDone(session, `${reason}; its transcript failed: ${err.message}`);
      throw err;
    }
    stopProgress();
    await progress?.(`⏸️ Transcript of **${session.voiceChannel.name}** on hold: the bot is restarting. It picks up where it left off once the bot is back.`).catch(() => {});
    return null;
  } finally {
    stopProgress();
  }
  // Only the readable transcript is posted. transcript.srt (subtitles) stays in
  // the session folder: without the audio or a video to play it against, it
  // only repeats transcript.md.
  const files = [new AttachmentBuilder(`${res.dir}/transcript.md`)];
  const speakers = new Set(res.lines.map((l) => l.speaker)).size;
  const notes = [];
  if (res.failed) notes.push(`${res.failed} clip(s) failed to transcribe`);
  if (res.tracksError) notes.push('speaker tracks could not be built');

  const paused = res.meta.pausedMs > 0 ? ` (${clock(res.meta.pausedMs)} paused)` : '';
  const text =
    `⏹️ Recording of **${session.voiceChannel.name}** ended (${reason}). ` +
    `${clock(res.meta.durationMs)}${paused}, ${speakers} speaker(s), ${res.lines.length} line(s)` +
    (res.chat.length ? `, ${res.chat.length} chat message(s).` : '.') +
    (notes.length ? `\n⚠️ ${notes.join('; ')}.` : '');
  let posted = true;
  try {
    await session.textChannel.send({ content: text, files });
  } catch (err) {
    posted = false;
    console.error('[bot] could not post transcript:', err.message);
  }
  const done = { channelName: session.voiceChannel.name, lines: res.lines.length, failed: res.failed, posted };
  await progress?.(finishedLine(done)).catch(() => {});
  lastFinished.set(session.guild.id, { ...done, finishedAt: Date.now(), postedIn: session.textChannel.toString?.() });
  console.log(`[bot] session saved to ${res.dir}`);
  alertOwnerDone(session, reason);
  return res;
}

async function onInteraction(i) {
  if (i.isStringSelectMenu() && i.customId.startsWith('scribe-export:') && i.inGuild()) {
    return sendExport(i).catch((err) => {
      console.error('[bot] export failed:', err);
      return i.editReply({ content: `Export failed: ${err.message}`, components: [] }).catch(() => {});
    });
  }
  if (i.isStringSelectMenu() && i.customId.startsWith('scribe-transpose-past:') && i.inGuild()) {
    return retransposePast(i).catch((err) => {
      console.error('[bot] retroactive transpose failed:', err);
      return i.editReply({ content: `Could not re-split that recording: ${err.message}`, components: [] }).catch(() => {});
    });
  }
  if (i.isChatInputCommand() && i.commandName === 'roll' && i.inGuild()) return rollDice(i);
  if (!i.isChatInputCommand() || i.commandName !== 'scribe' || !i.inGuild()) return;
  const sub = i.options.getSubcommand();
  const current = sessions.get(i.guildId);

  if (sub === 'export') return offerExport(i);
  if (sub === 'transpose') return transposeUser(i);
  if (sub === 'changelog') return showChangelog(i);

  if (sub === 'help') {
    return i.reply({ content: helpText(version), flags: MessageFlags.Ephemeral });
  }

  if (sub === 'status') {
    // The live recording, if any, then any stopped ones still being finished.
    const now = Date.now();
    const here = [current, ...[...finishing.keys()].filter((s) => s.guild.id === i.guildId)].filter(Boolean);
    const content = here.length ? here.map((s) => describe(s.snapshot, now)).join('\n\n') : describeLast(lastFinished.get(i.guildId), swept.get(i.guildId));
    return i.reply({ content: `${content}\n${versionLine(version)}`, flags: MessageFlags.Ephemeral });
  }

  // Recordings are being suspended or finished; changing them now would race that.
  if (shuttingDown && ['start', 'stop', 'pause', 'resume'].includes(sub)) {
    return i.reply({ content: 'The bot is restarting. Try again in a minute.', flags: MessageFlags.Ephemeral });
  }

  if (sub === 'pause' || sub === 'resume') {
    if (!current) return i.reply({ content: 'Not recording.', flags: MessageFlags.Ephemeral });
    const name = current.voiceChannel.name;
    if (sub === 'pause' && !current.pause(i.user.displayName)) {
      return i.reply({ content: `Already paused. \`/scribe resume\` continues.`, flags: MessageFlags.Ephemeral });
    }
    if (sub === 'resume' && !current.resume()) {
      return i.reply({ content: 'Not paused.', flags: MessageFlags.Ephemeral });
    }
    // Like the start notice: said once, where the command was run.
    const notice =
      sub === 'pause'
        ? `⏸️ **Recording of ${name} paused** by ${i.user}. Nothing said or posted now is saved. \`/scribe resume\` continues.`
        : `🔴 **Recording of ${name} resumed** by ${i.user}. ` +
          (recordChat ? 'Everything said in the channel and posted in the server is being saved again.' : 'Everything said in the channel is being saved again.');
    await i.reply(notice);
    return;
  }

  if (sub === 'stop') {
    if (!current) return i.reply({ content: 'Not recording.', flags: MessageFlags.Ephemeral });
    const reply = await i.reply({ content: 'Stopping…', withResponse: true });
    // The interaction token lapses after 15 minutes, and a long backlog can
    // outlast it; the message itself can still be edited after that.
    const message = reply.resource?.message;
    const progress = (content) => i.editReply(content).catch((err) => (message ? message.edit(content) : Promise.reject(err)));
    await finishAndPost(current, `stopped by ${i.user.displayName}`, progress);
    return;
  }

  // start
  if (current) {
    const state = current.pausedAt ? 'Already recording (paused)' : 'Already recording';
    return i.reply({ content: `${state} **${current.voiceChannel.name}**.`, flags: MessageFlags.Ephemeral });
  }
  const member = await i.guild.members.fetch(i.user.id);
  const voiceChannel = member.voice.channel;
  if (!voiceChannel || voiceChannel.type === ChannelType.GuildStageVoice) {
    return i.reply({ content: 'Join a voice channel first, then run `/scribe start`.', flags: MessageFlags.Ephemeral });
  }
  if (!transcriber.ready) {
    await i.reply({ content: 'The speech model is still loading; recording will start, and transcription will catch up.', flags: MessageFlags.Ephemeral });
  } else {
    await i.deferReply();
  }

  const session = new RecordingSession({
    cfg,
    transcriber,
    voiceChannel,
    textChannel: i.channel,
    startedBy: i.user,
    onLost: (reason) => finishAndPost(session, reason),
  });
  try {
    await session.start();
  } catch (err) {
    const msg = `Could not start recording: ${err.message}`;
    return i.deferred ? i.editReply(msg) : i.followUp(msg);
  }
  sessions.set(i.guildId, session);
  wearNick(session);
  alertOwner(session, i.user);

  // Everyone in the call should know they are being recorded: one text
  // notice, where the command was run, and Scribby says so over the call.
  const notice = startNotice({ channelName: voiceChannel.name, starter: String(i.user), recordChat, liveNotes: cfg.liveNotes });
  if (i.deferred) await i.editReply(notice);
  else await i.channel.send(notice);
  tell(session, 'start', { name: 'everyone', toldIn: i.channel });
}

/** RecordingSession -> { seen: ids of people already greeted, lastTextAt: when the join line was last posted } */
const greeted = new WeakMap();

function greetedIn(session) {
  let g = greeted.get(session);
  if (!g) greeted.set(session, (g = { seen: new Set(), lastTextAt: 0 }));
  return g;
}

/**
 * Let the call know it is being recorded, the way SCRIBBYDASCRIBE_JOIN_NOTICE
 * says (src/notice.js): Scribby's spoken greeting, a short line in the
 * voice channel's chat, both or neither. A greeting that cannot be said is
 * logged and becomes the short line instead. The line is posted at most
 * once every few minutes, however many people arrive, and only where the
 * text notice did not already go (`toldIn`). Nothing here can fail the
 * recording: every failure is caught, and the caller does not wait.
 * @param {'start' | 'join' | 'resume'} event
 * @param {{ name: string, toldIn?: import('discord.js').TextBasedChannel | null }} o
 */
function tell(session, event, { name, toldIn = null }) {
  return tellAsync(session, event, { name, toldIn }).catch((err) => console.error('[bot] recording notice failed:', err));
}

async function tellAsync(session, event, { name, toldIn }) {
  const plan = noticePlan({ event, mode: cfg.joinNotice });
  const channelName = session.voiceChannel.name;
  let said = false;
  if (plan.speak) {
    said = await session.say(greeting({ phrase: cfg.ttsPhrase, name, channelName, recordChat }));
    if (said) session.mark(greetedMark(name));
  }
  // The join line in text mode, or the quiet stand-in for a greeting that
  // could not be said. Start and resume already posted their notice.
  const wantsText = event === 'join' ? plan.text : false;
  if (!wantsText && !(plan.speak && !said)) return;
  if (session.stopping) return;
  const chat = session.voiceChannel.isTextBased() ? session.voiceChannel : session.textChannel;
  if (!chat || chat.id === toldIn?.id) return;
  const g = greetedIn(session);
  const now = Date.now();
  if (!textDue(g.lastTextAt, now)) return;
  g.lastTextAt = now;
  await chat.send({ content: joinLine({ channelName, recordChat, paused: Boolean(session.pausedAt) }), allowedMentions: { parse: [] } }).catch(() => {});
}

// Greet anyone who joins mid-recording, once per person per session.
function greetJoiner(session, oldState, newState) {
  if (session.stopping || !joinedRecording(oldState, newState, session.voiceChannel.id)) return;
  const g = greetedIn(session);
  if (g.seen.has(newState.id)) return;
  g.seen.add(newState.id);
  tell(session, 'join', { name: newState.member?.displayName ?? 'there' });
}

// Leave on our own once everyone else has gone.
function onVoiceStateUpdate(oldState, newState) {
  for (const guildId of new Set([oldState.guild.id, newState.guild.id])) {
    const session = sessions.get(guildId);
    if (!session) continue;
    greetJoiner(session, oldState, newState);
    const humans = session.voiceChannel.members.filter((m) => !m.user.bot).size;
    const timer = aloneTimers.get(guildId);
    if (humans === 0 && !timer) {
      aloneTimers.set(
        guildId,
        setTimeout(() => finishAndPost(session, 'everyone left'), cfg.aloneTimeoutMs),
      );
    } else if (humans > 0 && timer) {
      clearTimeout(timer);
      aloneTimers.delete(guildId);
    }
  }
}

// A failed reply or a lost interaction must never take down a recording.
process.on('unhandledRejection', (err) => console.error('[bot] unhandled:', err));

// The last net under the intent fallback. A refused intent is thrown out of a
// websocket close handler, so it arrives here rather than at any catch we can
// write; recovering is a reconnect, not a restart. Everything else keeps
// Node's usual fate -- report it and exit, so the service manager starts a
// clean process rather than one left in an unknown state.
process.on('uncaughtException', (err) => {
  if (recordChat && isDisallowedIntents(err)) {
    withoutChat();
    return;
  }
  console.error('[bot] fatal:', err);
  process.exit(1);
});

// systemd / podman stop. By default recordings are suspended, to carry on
// when the bot is back (an update is a restart); otherwise, or for a session
// already writing its files, they are finished properly before exiting.
let shuttingDown = false;
async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const t of aloneTimers.values()) clearTimeout(t);
  aloneTimers.clear();
  const all = [...sessions.values(), ...finishing.keys()];

  if (cfg.resumeAfterRestart && all.length) {
    console.log(`[bot] ${signal}: suspending ${all.length} recording(s) to resume after the restart`);
    const suspended = (await Promise.all(all.map(async (s) => ((await s.suspend()) ? s : null)))).filter(Boolean);
    // Abandon the worker's queue; the clips are requeued after the restart.
    if (suspended.length) await transcriber.kill();
    await Promise.allSettled(suspended.map((s) => s.settled()));
    await Promise.allSettled(
      suspended.map(async (s) => {
        await s.saveState();
        console.log(`[bot] suspended ${s.dir}`);
        if (s.stopping) return; // its progress message says so
        const notice =
          `⏸️ **scribbydascribe is restarting.** The recording of ${s.voiceChannel.name} is on hold and carries on when the bot is back, usually within a minute or two. ` +
          `If it is not back within ${Math.round(cfg.resumeWindowMs / 60_000)} minutes, the recording is finished as it stands now instead.`;
        await s.textChannel?.send(notice).catch(() => {});
      }),
    );
  } else {
    console.log(`[bot] ${signal}: finishing ${all.length} recording(s)`);
    // Stopped sessions still transcribing must finish too, or stopping the
    // worker below would cut their transcripts short.
    for (const s of sessions.values()) finishAndPost(s, 'bot shutting down');
  }
  // Suspended sessions have given up their slots in finishing by now; any
  // left were past transcribing and only need a moment.
  await Promise.allSettled([...finishing.values()]);
  transcriber.stop();
  await client.destroy();
  process.exit(0);
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

let client = makeClient();
try {
  await client.login(cfg.token);
} catch (err) {
  // A refusal may already have arrived by another route and started a
  // voice-only reconnect, in which case this failure is stale news and the
  // reconnect is the one whose outcome matters.
  if (fallback) await fallback;
  else if (isDisallowedIntents(err)) await withoutChat();
  else {
    // Rethrowing here only reaches the unhandledRejection handler above,
    // which would log the failure and leave a live process that is not
    // logged in to anything. Die instead, and let the service manager retry.
    console.error('[bot] could not log in:', err);
    process.exit(1);
  }
}
