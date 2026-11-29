import { saveRecordingEdits } from './queue.js';
import { editWindowMs, RecordingPanels } from './recording_panel.js';
import { recordingFolder, recordingName } from './recording_format.js';
import { guildAccount } from './discord_guild_links.js';
import { handleRecordingCommand, recordingCommands, registerRecordingCommands } from './recording_commands.js';
import { mkdirSync, closeSync, ftruncateSync, openSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Client, Events, GatewayIntentBits } from 'discord.js';
import { EndBehaviorType, entersState, joinVoiceChannel, VoiceConnectionStatus } from '@discordjs/voice';
import OpusScript from 'opusscript';
import { root, save, snowflake } from './state.js';

const recordingChannels = new Set();
const RATE = 48000;
const SINGLE_PLAYER_MS = 120000;
const SILENCE_MS = 5 * 60 * 1000;
const NOTICE = '🔴 A PIA vai gravar este canal de voz em faixas separadas e guardar a sessão no Google Drive. Saia do canal se não quiser participar.';
const SERVER_NOTICE = '🔴 A PIA vai gravar este canal de voz em faixas separadas para processamento no servidor. Saia do canal se não quiser participar.';

function usesServerProcessing(account) {
  return Boolean(account.pro && account.server_processing);
}

function botFolder(account) {
  return Object.hasOwn(account, 'bot_recording_folder_id')
    ? (account.bot_recording_folder_id || null)
    : (recordingFolder(account) || null);
}

function botDriveAccount(account) {
  return Object.hasOwn(account, 'bot_recording_drive_account')
    ? (account.bot_recording_drive_account || null)
    : (account.recording_drive_account || null);
}

export function hasRecordingDestination(account) {
  if (!account) return false;
  return usesServerProcessing(account) ||
    (Boolean(botFolder(account)) && (Object.hasOwn(account, 'drive_ready') ? Boolean(account.drive_ready) : Boolean(account.drive_refresh)));
}

export function memberHasRole(member, roleId) {
  if (!member || member.user?.bot || !roleId) return false;
  const roles = member.roles;
  if (Array.isArray(roles)) return roles.includes(roleId);
  if (roles instanceof Set) return roles.has(roleId);
  return Boolean(roles?.cache?.has(roleId));
}

export function memberMatchesTrigger(member, rule) {
  if (!member || member.user?.bot || !rule) return false;
  const memberId = member.id || member.user?.id;
  if (memberId && Array.isArray(rule.triggerUsers) && rule.triggerUsers.includes(memberId)) return true;
  if (Array.isArray(rule.triggerRoles) && rule.triggerRoles.some((roleId) => memberHasRole(member, roleId))) return true;
  return false;
}

const humanMembers = (channel) => channel.members.filter((member) => !member.user?.bot);

function meetsRecordingRule(humans, rule, requester) {
  const hasTriggers = rule.triggerUsers?.length || rule.triggerRoles?.length;
  return humans.size >= rule.minPeople &&
    (Boolean(requester) || !hasTriggers || humans.some((member) => memberMatchesTrigger(member, rule)));
}

export function silenceAction(elapsed) {
  if (elapsed >= 2 * SILENCE_MS) return 'stop';
  if (elapsed >= SILENCE_MS) return 'warn';
  return 'wait';
}

export function positionForFrame(samplesWritten, elapsedMs, frameSamples) {
  const expected = Math.max(0, Math.floor(elapsedMs * RATE / 1000) - frameSamples);
  // Leave room for packet jitter. Preserve longer gaps and late arrivals.
  return expected > samplesWritten + RATE * 0.06 ? expected : samplesWritten;
}

export class Recording {
  constructor(account, connection, rule, channel, requester, notice, runtime) {
    this.connection = connection;
    this.channel = channel;
    this.panels = runtime.panels;
    this.runtime = runtime;
    this.rule = rule;
    this.accountId = account.id;
    this.started = performance.now();
    this.closed = false;
    this.tracks = new Map();
    const date = new Date();
    const id = randomUUID();
    const name = recordingName(channel.guild.name, channel.name, date);
    this.folder = join(root, String(account.id), id);
    mkdirSync(this.folder, { recursive: true, mode: 0o700 });
    this.meta = { id, name, channelId: rule.channelId, guildId: rule.guildId, startedAt: date.toISOString(),
      folderId: botFolder(account), driveAccount: botDriveAccount(account),
      state: 'recording', tracks: [], usernames: {}, members: {},
      processingMode: usesServerProcessing(account) ? 'server' : 'local',
      botAccountId: runtime.account.id, botSlot: runtime.slot, noticeChannelId: notice.channelId, panelMessageId: notice.id,
      ...(requester ? { requester } : {}) };
    this.syncMembers(date.toISOString());
    this.persist();
    this.panels.update(this.meta, connection.ping);
    this.panelTimer = setInterval(() => {
      this.checkAttendance();
      if (!this.closed) this.panels.update(this.meta, connection.ping);
    }, 15000);
    this.panelTimer.unref();
    connection.receiver.speaking.on('start', (userId) => this.listen(userId));
    this.lastSound = this.started;
    this.silenceTimer = setTimeout(() => this.checkSilence(), SILENCE_MS);
  }

  persist() { save(join(this.folder, 'recording.json'), this.meta); }

  syncMembers(now = new Date().toISOString()) {
    let changed = false;
    const present = new Set();
    for (const [id, member] of this.channel.members) {
      if (member.user?.bot) continue;
      present.add(id);
      const entry = this.meta.members[id];
      if (!entry || entry.leftAt) {
        this.meta.members[id] = { joinedAt: now };
        changed = true;
      }
    }
    for (const [id, member] of Object.entries(this.meta.members)) {
      if (present.has(id) || member.leftAt) continue;
      member.leftAt = now;
      changed = true;
    }
    return changed;
  }

  checkAttendance() {
    if (this.closed) return;
    const humans = humanMembers(this.channel).size;
    if (this.attendanceTimer && this.attendanceCount === humans) return;
    clearTimeout(this.attendanceTimer);
    this.attendanceTimer = null;
    if (humans > 1) return;

    const reason = humans === 0 ? 'Canal de voz sem participantes.' : 'Apenas um participante por dois minutos.';
    const emptyWait = this.meta?.requester ? 0 : (this.rule?.emptySeconds ?? 30) * 1000;
    const wait = humans === 1 ? SINGLE_PLAYER_MS : emptyWait;
    if (!wait) { this.finish(reason); return; }
    this.attendanceCount = humans;
    this.attendanceTimer = setTimeout(() => {
      this.attendanceTimer = null;
      if (this.closed) return;
      if (humanMembers(this.channel).size !== humans) { this.checkAttendance(); return; }
      if (this.syncMembers()) this.persist();
      this.finish(reason);
    }, wait);
    this.attendanceTimer.unref();
  }

  checkSilence() {
    if (this.closed) return;
    const elapsed = performance.now() - this.lastSound;
    const action = silenceAction(elapsed);
    if (action === 'stop') {
      this.finish('Dez minutos sem áudio captado.', { label: this.meta.requester ? 'Sistema' : 'Autorecord' });
      return;
    }
    if (action === 'warn') {
      void this.panels.client.rest.post('/channels/' + this.meta.noticeChannelId + '/messages', { body: {
        content: '⚠️ A gravação está há cinco minutos sem captar áudio. Será encerrada após mais cinco minutos de silêncio.',
        allowed_mentions: { parse: [] },
      } }).catch((error) => console.error('Discord: falha ao avisar sobre silêncio, código ' + (error.code || 'request')));
    }
    const next = (action === 'warn' ? 2 : 1) * SILENCE_MS - elapsed;
    this.silenceTimer = setTimeout(() => this.checkSilence(), Math.max(1, Math.ceil(next)));
  }

  listen(userId) {
    const user = this.channel.members.get(userId)?.user;
    if (this.closed || !snowflake.test(userId) || !user || user.bot || this.tracks.has(userId)) return;
    let fd, stream, decoder;
    try {
      fd = openSync(join(this.folder, userId + '.pcm'), 'w', 0o600);
      decoder = new OpusScript(RATE, 1, OpusScript.Application.AUDIO);
      stream = this.connection.receiver.subscribe(userId, { end: { behavior: EndBehaviorType.Manual } });
      const track = { fd, stream, decoder, samples: 0 };
      this.tracks.set(userId, track);
      this.meta.tracks.push(userId);
      this.meta.usernames[userId] = user.username;
      this.persist();
      stream.on('data', (packet) => {
        if (this.closed) return;
        let frame;
        try { frame = decoder.decode(packet); } catch { return; }
        try {
          const offset = positionForFrame(track.samples, performance.now() - this.started, frame.length / 2);
          const bytes = writeSync(fd, frame, 0, frame.length, offset * 2);
          if (bytes !== frame.length) throw new Error('short write');
          track.samples = offset + bytes / 2;
          if (frame.some((byte) => byte !== 0)) this.lastSound = performance.now();
        } catch { this.finish('Falha ao gravar áudio no disco.'); }
      });
      stream.on('error', () => this.finish('Recepção de áudio interrompida.'));
    } catch {
      if (!this.tracks.has(userId)) {
        stream?.destroy();
        decoder?.delete();
        if (fd !== undefined) closeSync(fd);
      }
      this.finish('Falha ao abrir uma faixa.');
    }
  }

  finish(reason = '', stoppedBy = { label: 'Sistema' }) {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.silenceTimer);
    clearTimeout(this.attendanceTimer);
    clearInterval(this.panelTimer);
    const samples = Math.floor((performance.now() - this.started) * RATE / 1000);
    this.meta.tracks = [];
    for (const [id, track] of this.tracks) {
      track.stream.destroy();
      track.decoder.delete();
      if (track.samples) {
        this.meta.tracks.push(id);
        try { ftruncateSync(track.fd, Math.max(samples, track.samples) * 2); }
        catch { reason ||= 'Falha ao completar a duração da faixa.'; }
      }
      closeSync(track.fd);
    }
    this.meta.state = this.meta.tracks.length ? 'queued' : 'empty';
    const destination = this.runtime.destinations.get(this.meta.guildId);
    if (destination?.id === this.accountId) {
      this.meta.processingMode = usesServerProcessing(destination) ? 'server' : 'local';
    }
    this.meta.durationMs = Math.max(0, Math.floor(performance.now() - this.started));
    const end = Date.now();
    this.meta.endedAt = new Date(end).toISOString();
    this.meta.editUntil = new Date(end + editWindowMs).toISOString();
    this.meta.stoppedBy = stoppedBy;
    this.meta.note = reason;
    try {
      this.persist();
      this.panels.finish(this.meta, () => saveRecordingEdits(this.folder, this.meta));
    }
    finally {
      if (this.connection.state.status !== VoiceConnectionStatus.Destroyed) this.connection.destroy();
    }
  }
}

export class DiscordRecorder {
  sessions = new Map();
  pending = new Set();
  blocked = new Set();
  error = '';
  commandsError = '';
  closed = false;

  constructor(account, token, destinations = new Map(), slot = 'primary') {
    this.account = account;
    this.slot = slot;
    this.destinations = destinations;
    this.client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates] });
    this.panels = new RecordingPanels(this.client);
    this.client.on(Events.ClientReady, () => {
      this.error = '';
      this.evaluate();
      registerRecordingCommands(this.client).then(() => {
        this.commandsError = '';
      }).catch(() => {
        this.commandsError = 'Falha ao registrar os comandos de gravação no Discord.';
        console.error(this.commandsError);
      });
    });
    this.client.on(Events.VoiceStateUpdate, (before, after) => {
      if (before.channelId === after.channelId || after.member?.user?.bot || before.member?.user?.bot) return;
      this.evaluate();
    });
    this.client.on(Events.InteractionCreate, (interaction) => {
      if (interaction.isButton() || interaction.isModalSubmit()) {
        void this.panels.handle(this, interaction);
        return;
      }
      if (!interaction.isChatInputCommand()) return;
      if (recordingCommands.some(({ name }) => name === interaction.commandName))
        void handleRecordingCommand(this, interaction);
    });
    this.client.on(Events.Error, () => { this.error = 'Conexão com Discord interrompida.'; });
    this.client.login(token).catch(() => { this.error = 'O Discord recusou a conexão do bot.'; });
  }

  setDestinations(destinations) {
    const signature = (routes) => JSON.stringify([...routes].sort(([a], [b]) => a.localeCompare(b))
      .map(([guild, account]) => [guild, account.id, botFolder(account), botDriveAccount(account),
        hasRecordingDestination(account), usesServerProcessing(account), account.default_channel_id, account.rules]));
    const changed = signature(this.destinations) !== signature(destinations);
    this.destinations = destinations;
    if (changed) this.evaluate();
  }

  evaluate() {
    if (this.closed || !this.client.isReady()) return;
    const rules = new Map([...this.destinations].flatMap(([guild, account]) =>
      account.rules.filter((rule) => rule.guildId === guild).map((rule) => [rule.channelId, rule])));
    for (const [channelId, recording] of this.sessions) {
      if (recording.closed) { this.sessions.delete(channelId); continue; }
      const destination = this.destinations.get(recording.meta.guildId);
      const rule = recording.meta.requester || destination?.id !== recording.accountId
        ? recording.rule : rules.get(channelId);
      if (!rule) { recording.finish('Regra de gravação desativada.', { label: 'Autorecord' }); continue; }
      recording.rule = rule;
      const changed = recording.syncMembers();
      if (changed) recording.persist();
      recording.checkAttendance();
      if (changed && !recording.closed) this.panels.update(recording.meta, recording.connection.ping);
    }
    for (const rule of rules.values()) {
      const account = this.destinations.get(rule.guildId);
      const channel = this.client.channels.cache.get(rule.channelId);
      if (!channel?.isVoiceBased() || channel.guildId !== rule.guildId) continue;
      const humans = humanMembers(channel);
      if (!humans.size) this.blocked.delete(rule.channelId);
      if (!hasRecordingDestination(account)) continue;
      if (this.guildBusy(rule.guildId) || this.blocked.has(rule.channelId) || recordingChannels.has(channel.id)) continue;
      if (!meetsRecordingRule(humans, rule)) continue;
      this.pending.add(rule.guildId);
      this.start(account, rule, channel).catch(() => {
        this.error = 'Não foi possível iniciar. Confira acesso ao canal de voz e de aviso.';
      }).finally(() => this.pending.delete(rule.guildId));
    }
  }

  guildBusy(guildId) {
    return this.pending.has(guildId) ||
      [...this.sessions.values()].some((item) => !item.closed && item.meta.guildId === guildId);
  }

  async startManual(account, channel, requester, controlChannel) {
    if (this.guildBusy(channel.guildId)) throw new Error('Já há uma gravação ou teste neste servidor.');
    if (!hasRecordingDestination(account))
      throw new Error('Configure a pasta de gravações no Google Drive no painel da PIA Server.');
    this.pending.add(channel.guildId);
    try {
      const configured = account.rules.find((rule) => rule.channelId === channel.id);
      const rule = { guildId: channel.guildId, channelId: channel.id,
        noticeChannelId: channel.isSendable() ? channel.id : configured?.noticeChannelId || account.default_channel_id,
        minPeople: 1, emptySeconds: 30 };
      const session = await this.start(account, rule, channel, requester, controlChannel);
      if (!session) throw new Error('A gravação não começou. Confira se ainda há participantes no canal.');
      return session.meta;
    } finally { this.pending.delete(channel.guildId); }
  }

  connect(channel) {
    return joinVoiceChannel({ channelId: channel.id, guildId: channel.guildId,
      adapterCreator: channel.guild.voiceAdapterCreator, group: this.slot === 'primary' ? String(this.account.id) : this.account.id + ':' + this.slot,
      selfMute: true, selfDeaf: false });
  }

  async start(account, rule, channel, requester, controlChannel) {
    if (recordingChannels.has(channel.id)) {
      if (requester) throw new Error('Já há uma gravação em andamento nesta sala.');
      return;
    }
    recordingChannels.add(channel.id);
    let session;
    try {
      session = await this.startRecording(account, rule, channel, requester, controlChannel);
      if (session) {
        session.connection.once(VoiceConnectionStatus.Destroyed, () => recordingChannels.delete(channel.id));
      }
      return session;
    } finally {
      if (!session || session.connection.state.status === VoiceConnectionStatus.Destroyed) {
        recordingChannels.delete(channel.id);
      }
    }
  }

  async startRecording(account, rule, channel, requester, controlChannel) {
    const destination = async () => {
      if (this.closed) return;
      const current = await guildAccount(this.account.id, rule.guildId, this.slot);
      if (current?.id !== account.id || !hasRecordingDestination(current)) return;
      const configured = requester ? rule : current.rules.find((item) => item.channelId === rule.channelId);
      if (!configured || configured.noticeChannelId !== rule.noticeChannelId) return;
      if (meetsRecordingRule(humanMembers(channel), configured, requester)) return { account: current, rule: configured };
    };
    if (!await destination()) return;
    const notice = rule.noticeChannelId && await this.client.channels.fetch(rule.noticeChannelId);
    if (!notice?.isSendable() || notice.guildId !== rule.guildId) throw new Error('A PIA precisa enviar o aviso no chat do canal antes de gravar.');
    const announcement = await notice.send({ content: usesServerProcessing(account) ? SERVER_NOTICE : NOTICE, allowedMentions: { parse: [] } });
    const connection = this.connect(channel);
    try {
      await entersState(connection, VoiceConnectionStatus.Ready, 15000);
      const current = await destination();
      if (!current) {
        connection.destroy();
        return;
      }
      let panelMessage = announcement;
      if (controlChannel?.isSendable() && controlChannel.guildId === rule.guildId && controlChannel.id !== notice.id) {
        try {
          panelMessage = await controlChannel.send({ content: '🔴 Painel da gravação em <#' + channel.id + '>',
            allowedMentions: { parse: [] } });
        } catch (error) { console.error('Discord: painel mantido no canal de aviso, código ' + (error.code || 'request')); }
      }
      if (!meetsRecordingRule(humanMembers(channel), current.rule, requester)) {
        connection.destroy();
        return;
      }
      const session = new Recording(current.account, connection, current.rule, channel, requester, panelMessage, this);
      this.sessions.set(channel.id, session);
      this.blocked.add(channel.id);
      connection.on(VoiceConnectionStatus.Disconnected, () => session.finish('Conexão de voz interrompida.'));
      connection.on('error', () => session.finish('Falha na conexão de voz.'));
      this.error = '';
      session.checkAttendance();
      return session;
    } catch (error) {
      if (connection.state.status !== VoiceConnectionStatus.Destroyed) connection.destroy();
      throw error;
    }
  }

  stop(channelId, accountId, stoppedBy) {
    const session = this.sessions.get(channelId);
    if (!session || session.closed || (accountId !== undefined && session.accountId !== accountId)) return false;
    session.finish('', stoppedBy);
    return true;
  }

  close() {
    this.closed = true;
    for (const session of this.sessions.values()) session.finish('Serviço reiniciado.');
    this.panels.close();
    this.client.destroy();
  }
}
