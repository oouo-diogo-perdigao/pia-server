import { randomInt as cryptoRandomInt } from 'node:crypto';
import { guildAccount, hasRecordingRole } from './discord_guild_links.js';
import { origin } from './auth.js';
import { read } from './state.js';
import {
  MAX_OPTION_LENGTH,
  addRecordingPollOption,
  campaignOptionId,
  chooseRecordingCampaign,
  closeRecordingPoll,
  getPersistedPollWinner,
  isPollOpen,
  openRecordingPoll,
  recordingMetaPath,
  restoreRecordingPoll,
  suggestedPollOptions,
  toggleRecordingSeasonEnd,
  voteRecordingPoll,
} from './recording_poll.js';
import { ActionRowBuilder, ButtonStyle, ComponentType, ModalBuilder, PermissionFlagsBits, Routes,
  TextInputBuilder, TextInputStyle, escapeMarkdown } from 'discord.js';

export const editWindowMs = 30 * 60 * 1000;
const maxNotes = 50;
const componentId = /^pia-rec:(stop|note|season):([a-f0-9-]{36})$/;
const pollComponentId = /^pia-poll:(vote|add):([a-f0-9-]{36})(?::([a-z0-9-]+))?$/;
const campaignComponentId = /^pia-mesa:([a-f0-9-]{36}):([a-f0-9]{12})$/;
const timestamp = (date) => '<t:' + Math.floor(Date.parse(date) / 1000) + ':t>';
const relativeTimestamp = (date) => '<t:' + Math.floor(Date.parse(date) / 1000) + ':R>';
const actor = (who) => who?.user ? '<@' + who.user + '>' : (who?.label || 'Sistema');

function duration(ms) {
  const seconds = Math.floor(ms / 1000);
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map((part) => String(part).padStart(2, '0')).join(':');
}

export function editableRecording(meta, now = Date.now()) {
  return meta.state !== 'recording' && Date.parse(meta.editUntil) > now;
}

// Rodapé do embed: apenas o link da Política de Privacidade.
export function privacyUrl(publicOrigin = origin) {
  return new URL(publicOrigin).origin + '/privacidade';
}

// Rótulo do botão descreve a ação: depois de marcar, o próximo clique mantém a temporada.
const seasonButtonLabel = (meta) => meta.seasonEnd === true ? 'Manter temporada' : 'Nova temporada';
const seasonStateLabel = (meta) => meta.seasonEnd === true ? 'Encerrada após esta gravação' : 'Em andamento';

function canEditSeason(meta, now) {
  if (meta.publication || meta.processing?.status === 'skipped') return false;
  if (meta.poll) return isPollOpen(meta.poll, now);
  return meta.state === 'recording' || Boolean(meta.processing) ||
    (meta.processingMode === 'server' && ['queued', 'uploaded'].includes(meta.state)) || editableRecording(meta, now);
}

function button(custom_id, label, style, disabled = false) {
  return { type: ComponentType.Button, custom_id, label, style, disabled };
}

const row = (components) => ({ type: ComponentType.ActionRow, components });
const seasonButton = (meta) => button('pia-rec:season:' + meta.id, seasonButtonLabel(meta), ButtonStyle.Secondary);
const titleWithId = (title, id) => id ? title + ' · `' + id + '`' : title;

export function formatPollButtonLabel(index, label) {
  const prefix = index + '. ';
  const maxName = 80 - prefix.length;
  let short = label;
  if (label.length > maxName) {
    short = '';
    for (const character of label) {
      if (short.length + character.length >= maxName) break;
      short += character;
    }
    short = short.trimEnd() + '…';
  }
  return prefix + short;
}

function campaignRows(meta) {
  const buttons = meta.processing.campaigns.map(({ key, name }, index) =>
    button('pia-mesa:' + meta.id + ':' + campaignOptionId(key), formatPollButtonLabel(index + 1, name), ButtonStyle.Primary));
  return Array.from({ length: Math.ceil(buttons.length / 5) }, (_, index) => row(buttons.slice(index * 5, index * 5 + 5)));
}

const progressStages = [
  ['extract', 'Preparação e extração dos áudios'],
  ['mix', 'Junção dos áudios'],
  ['compile', 'Remoção de silêncio e compilação'],
  ['transcribe', 'Transcrição e legendas'],
  ['summary', 'Resumos e sugestões de nome'],
];
const progressStates = {
  completed: '✅ Concluída', current: '🔄 Em andamento', pending: '⏳ Aguardando', failed: '❌ Falhou',
};
const escape = (value) => escapeMarkdown(String(value));
const resultWithDir = (result, dir) => ({ ...result, dir });
const closedMessage = 'Esta enquete já foi encerrada. A sessão já está sendo publicada ou foi publicada.';

function progressText(processing) {
  const data = processing.progress || {};
  return progressStages.map(([key, title]) => {
    const state = processing.stages?.[key] || 'pending';
    const details = [];
    if (key === processing.phase) {
      if (data.label || processing.stage) details.push(escape(data.label || processing.stage));
      if (key === 'transcribe' && Number.isInteger(data.completed) && data.total > 0) {
        details.push(data.completed + '/' + data.total + ' faixas');
      }
      if (key === 'transcribe' && Number.isInteger(data.participantsCompleted) && data.participantsTotal > 0) {
        details.push(data.participantsCompleted + '/' + data.participantsTotal + ' participantes');
      }
      if (Number.isFinite(data.percent)) details.push(Math.round(data.percent) + '%');
      if (key === 'transcribe' && data.participant) details.push(escape(data.participant));
    }
    return (progressStates[state] || progressStates.pending) + ' · **' + title + '**' + (details.length ? ' · ' + details.join(' · ') : '');
  }).join('\n').slice(0, 1024);
}

function publicationFields(meta) {
  const publication = meta.publication;
  if (publication?.status === 'published') {
    const fields = [];
    if (publication.announced === false) fields.push({ name: 'Anúncio',
      value: 'Sessão publicada, mas não foi possível enviar o anúncio a todos os canais.' });
    if (publication.announced === null) fields.push({ name: 'Anúncio', value: 'Envio do anúncio no canal não confirmado.' });
    const links = Object.entries(publication.links || {}).flatMap(([label, value]) => {
      try {
        const url = new URL(value);
        if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return [];
        return ['[' + escape(label) + '](<' + url.href + '>)'];
      } catch { return []; }
    });
    for (const link of links.filter((item) => item.length <= 1024)) {
      const last = fields.at(-1);
      const combined = last?.name === 'Links' ? last.value + ' · ' + link : null;
      if (combined && combined.length <= 1024) last.value = combined;
      else fields.push({ name: 'Links', value: link });
    }
    return { title: 'Sessão publicada', color: 0x57f287, fields };
  }
  if (publication?.status === 'failed') {
    return { title: 'Não foi possível publicar a sessão.', color: 0xed4245, fields: [{
      name: 'Publicação', value: 'O nome escolhido foi preservado. '+(meta.failures?.at(-1)?.reason || 'Confira o RSS antes de reenviar.'),
    }] };
  }
  return { title: 'Publicando sessão…', color: 0x5865f2, fields: [] };
}

export function canParticipateInPoll(interaction, meta) {
  if (!interaction || !meta) return false;
  if (interaction.guildId !== meta.guildId || interaction.channelId !== meta.noticeChannelId) return false;
  if (!interaction.user?.id || interaction.user.bot) return false;
  if (!interaction.member) return false;
  if (typeof interaction.channel?.permissionsFor === 'function') {
    const perms = interaction.channel.permissionsFor(interaction.member);
    return perms?.has?.(PermissionFlagsBits.ViewChannel) === true;
  }
  return interaction.memberPermissions?.has?.(PermissionFlagsBits.ViewChannel) === true;
}

export function recordingPanel(meta, ping, now = Date.now(), publicOrigin = origin) {
  const active = meta.state === 'recording';
  const canToggleSeason = canEditSeason(meta, now);
  // Layout em grade de 3 colunas: Canal | Iniciada por | Encerrada por; Início | Duração total.
  const fields = [
    { name: 'Canal', value: meta.channelId ? '<#' + meta.channelId + '>' : 'Não informado', inline: true },
    { name: 'Iniciada por', value: meta.craig?'Importação do Craig':meta.parts?'Junção de gravações':meta.requester ? '<@' + meta.requester + '>' : 'Autorecord', inline: true },
  ];
  if (!active) fields.push({ name: 'Encerrada por', value: meta.stoppedBy ? actor(meta.stoppedBy) : 'Não informado', inline: true });
  fields.push({ name: 'Início', value: Number.isFinite(Date.parse(meta.startedAt)) ? timestamp(meta.startedAt) : 'Não informado', inline: true });
  if (!active) fields.push({ name: 'Duração total', value: Number.isFinite(meta.durationMs) ? duration(meta.durationMs) : 'Não informado', inline: true });
  const members = Object.entries(meta.members || {});
  const visible = members.sort(([, a], [, b]) => Number(Boolean(a.leftAt)) - Number(Boolean(b.leftAt))).slice(0, 12);
  const participants = visible.map(([id, member]) => '<@' + id + '>' +
    (member.joinedAt ? ' · entrou ' + timestamp(member.joinedAt) : '') +
    (member.leftAt ? ' · saiu ' + timestamp(member.leftAt) : ''));
  if (members.length > visible.length) participants.push('+' + (members.length - visible.length) + ' participantes');
  fields.push({ name: 'Participantes · ' + members.filter(([, member]) => !member.leftAt).length + (active ? ' no canal' : ' ao encerrar'),
    value: participants.join('\n') || 'Nenhum participante informado.' });

  const measured = ping || meta.latency;
  const latency = [['Voz', measured?.udp], ['WebSocket', measured?.ws]]
    .filter(([, value]) => Number.isFinite(value) && value >= 0)
    .map(([type, value]) => type + ': ' + Math.round(value) + ' ms');
  if (active || latency.length) fields.push({ name: 'Latência', value: latency.join(' · ') || 'Aguardando medição.' });
  fields.push({ name: 'Temporada', value: seasonStateLabel(meta) });
  if (canToggleSeason) fields.push({ name: 'Alterar temporada', value: 'Clique para alterar o estado da temporada.' });
  if (meta.campaignName) fields.push({ name: 'Mesa', value: escape(meta.campaignName) });
  const notes = meta.notes || [];
  fields.push({ name: notes.length ? 'Notas · ' + notes.length : 'Notas',
    value: notes.length ? notes.slice(-2).map((note) => '`' + duration(note.offsetMs) + '` ' +
      escape(note.text.replace(/\s+/g, ' ').slice(0, 140))).join('\n') : 'Nenhuma nota adicionada.' });

  let title;
  let color;
  let description;
  let components = canToggleSeason ? [row([seasonButton(meta)])] : [];

  if (active) {
    title = 'Gravação em andamento';
    color = 0xed4245;
    description = 'A gravação está ativa.';
    components = [row([
      button('pia-rec:stop:' + meta.id, 'Parar gravação', ButtonStyle.Danger),
      button('pia-rec:note:' + meta.id, 'Adicionar nota', ButtonStyle.Secondary),
      seasonButton(meta),
    ])];
  } else if (meta.poll?.status === 'closed' || meta.publication) {
    const publication = publicationFields(meta);
    ({ title, color } = publication);
    const winner = meta.publication?.winnerTitle || meta.poll?.winner?.label;
    if (winner) fields.push({ name: meta.publication?.status === 'published' ? 'Nome' : 'Nome escolhido', value: escape(winner) });
    fields.push(...publication.fields);
    components = [];
  } else if (meta.poll) {
    title = 'Escolha o nome da sessão';
    color = 0x5865f2;
    description = 'O primeiro voto em uma sugestão ou o envio de um nome personalizado encerra a enquete e inicia imediatamente a publicação da sessão.';
    const expired = !isPollOpen(meta.poll, now);
    if (meta.poll.endsAt && Number.isFinite(Date.parse(meta.poll.endsAt))) {
      fields.push({ name: 'Encerramento', value: 'Encerra ' + relativeTimestamp(meta.poll.endsAt) + ' (' + timestamp(meta.poll.endsAt) + ')' });
    }
    const options = suggestedPollOptions(meta.poll);
    if (options.length) {
      fields.push({ name: 'Sugestões', value: options.map(({ label }, index) => '**' + (index + 1) + '.** ' + escape(label)).join('\n') });
    }
    components = [
      ...(options.length ? [row(options.map((option, index) => button('pia-poll:vote:' + meta.id + ':' + option.id,
        formatPollButtonLabel(index + 1, option.label), ButtonStyle.Secondary, expired)))] : []),
      row([button('pia-poll:add:' + meta.id, '4. Nome personalizado', ButtonStyle.Primary, expired),
        ...(canToggleSeason ? [seasonButton(meta)] : [])]),
    ];
  } else if (meta.processing?.status === 'campaign') {
    title = 'Escolha a mesa da sessão';
    color = 0x5865f2;
    description = (meta.processing.narrator ? escape(meta.processing.narrator) + ' narra mais de uma mesa. ' : '') +
      'Escolha de qual mesa é esta sessão. As sugestões de nome do episódio aparecem depois da transcrição e do resumo.';
    fields.push({ name: 'Mesas', value: meta.processing.campaigns
      .map(({ name }, index) => '**' + (index + 1) + '.** ' + escape(name)).join('\n').slice(0, 1024) });
    // O Discord aceita cinco linhas de botões. A temporada volta a aparecer depois da escolha.
    components = campaignRows(meta).concat(components).slice(0, 5);
  } else if (meta.processing?.status === 'waiting') {
    title = 'Aguardando processamento';
    color = 0x5865f2;
    description = meta.processing.waitingReason === 'campaign_chosen' ?
      'Mesa escolhida. O processamento continuará automaticamente.' :
      'Aguardando o término de outras gravações ativas no servidor. O processamento começará automaticamente.';
  } else if (meta.processing) {
    const processing = meta.processing;
    color = 0x5865f2;
    title = 'Processando sessão';
    if (processing.status === 'failed') {
      title = 'Não foi possível concluir o processamento';
      color = 0xed4245;
      const missing = processing.missingConfig;
      fields.push({ name: 'Processamento', value: Array.isArray(missing) && missing.length ?
        'Para processar no servidor, configure ' + missing.join(' e ') + '.' :
        meta.failures?.at(-1)?.reason || 'Não foi possível concluir o processamento. Consulte os detalhes e tente novamente quando a opção estiver disponível.' });
    }
    if (processing.status === 'skipped') {
      title = 'Gravação abaixo da duração mínima';
      description = 'A gravação ficou abaixo da duração mínima e não foi publicada.';
    } else {
      fields.push({ name: 'Progresso do processamento', value: progressText(processing) });
    }
  } else {
    title = 'Gravação encerrada';
    color = 0x7652c6;
    if (meta.sessionTitle) fields.push({ name: 'Nome da sessão', value: escape(meta.sessionTitle) });
    if (editableRecording(meta, now)) fields.push({ name: 'Editar até', value: timestamp(meta.editUntil) });
  }

  return { embeds: [{ title: titleWithId(title, meta.id), color, ...(description ? { description } : {}), fields,
    footer: { text: privacyUrl(publicOrigin) } }],
    components, allowed_mentions: { parse: [] } };
}

export class RecordingPanels {
  entries = new Map();
  polls = new Map();
  updates = new Map();

  constructor(client, { now = Date.now, randomInt = cryptoRandomInt, onPollClosed = null, resolveRecording = null } = {}) {
    this.client = client;
    this.now = now;
    this.randomInt = randomInt;
    this.onPollClosed = onPollClosed;
    this.resolveRecording = resolveRecording;
  }

  update(meta, ping) {
    if (!meta?.noticeChannelId || !meta?.panelMessageId) return Promise.resolve();
    if (meta.state === 'recording' && ping) {
      const valid = Object.fromEntries(['udp', 'ws']
        .filter((kind) => Number.isFinite(ping[kind]) && ping[kind] >= 0).map((kind) => [kind, ping[kind]]));
      if (Object.keys(valid).length) meta.latency = { ...meta.latency, ...valid };
    }
    const body = recordingPanel(meta, ping, this.now());
    const previous = this.updates.get(meta.id) || Promise.resolve();
    const current = previous.then(() => this.client.rest.patch(Routes.channelMessage(meta.noticeChannelId, meta.panelMessageId),
      { body })).catch((error) => {
      if (meta.panelError !== error.code) {
        meta.panelError = error.code || 'request';
        console.error('Discord: falha ao atualizar painel de gravação, código ' + meta.panelError);
      }
    });
    this.updates.set(meta.id, current);
    void current.finally(() => { if (this.updates.get(meta.id) === current) this.updates.delete(meta.id); });
    return current;
  }

  finish(meta, dir) {
    if (!meta.panelMessageId || !meta.editUntil || this.entries.has(meta.id)) return;
    const remaining = Date.parse(meta.editUntil) - this.now();
    if (remaining < -editWindowMs) return;
    const entry = { meta, dir: typeof dir === 'string' ? dir : undefined, timer: null };
    const refresh = () => {
      try {
        const fresh = this.resolveRecording?.(meta.id, meta.guildId)?.meta || entry.meta;
        if (!fresh.processing && !fresh.poll && !fresh.publication) void this.update(fresh);
      } catch { console.error('Falha ao atualizar o painel de gravação encerrada.'); }
    };
    const expire = () => {
      refresh();
      entry.timer = setTimeout(() => this.entries.delete(meta.id), Math.max(0, Date.parse(meta.editUntil) + editWindowMs - this.now()));
      entry.timer.unref();
    };
    this.entries.set(meta.id, entry);
    if (remaining <= 0) expire();
    else {
      refresh();
      entry.timer = setTimeout(expire, remaining);
      entry.timer.unref();
    }
  }

  watchPoll(dir, meta, options = {}) {
    if (!meta?.id || !meta.poll) return;
    const existing = this.polls.get(meta.id);
    if (existing) {
      existing.dir = dir;
      existing.meta = meta;
      if (options.onPollClosed) existing.onPollClosed = options.onPollClosed;
      return existing;
    }
    const entry = { dir, meta, timer: null, onPollClosed: options.onPollClosed || this.onPollClosed };
    this.polls.set(meta.id, entry);
    if (meta.poll.status === 'open' && meta.poll.endsAt) {
      const remaining = Math.max(0, Date.parse(meta.poll.endsAt) - this.now());
      entry.timer = setTimeout(() => {
        void this.closePoll(dir, { onPollClosed: entry.onPollClosed }).catch(() => {
          console.error('Discord: falha ao encerrar enquete de gravação.');
        });
      }, remaining);
      entry.timer.unref();
    }
    return entry;
  }

  async openPoll(dir, options = {}) {
    const result = await openRecordingPoll(dir, {
      ...options,
      now: options.now || this.now,
    });
    const prevEntry = this.entries.get(result.meta.id);
    if (prevEntry) {
      clearTimeout(prevEntry.timer);
      this.entries.delete(result.meta.id);
    }
    this.watchPoll(dir, result.meta, options);
    await this.update(result.meta);
    return result;
  }

  async restorePoll(dir, options = {}) {
    const result = await restoreRecordingPoll(dir, {
      now: options.now || this.now,
      randomInt: options.randomInt || this.randomInt,
      autoClose: options.autoClose !== false,
    });
    if (!result) return null;
    const callback = options.onPollClosed || this.onPollClosed;
    if (result.status === 'open') {
      this.watchPoll(dir, result.meta, { onPollClosed: callback });
      if (options.refreshPanel) await this.update(result.meta);
    } else if (result.closedNow) {
      this.polls.set(result.meta.id, { dir, meta: result.meta, timer: null, onPollClosed: callback });
      await this.update(result.meta);
      if (typeof callback === 'function') await callback(resultWithDir(result, dir));
    }
    return result;
  }

  async closePoll(dir, options = {}) {
    const result = await closeRecordingPoll(dir, {
      now: options.now || this.now,
      randomInt: options.randomInt || this.randomInt,
      force: Boolean(options.force),
    });
    if (result.pending) return result;
    const existing = this.polls.get(result.meta.id);
    if (existing?.timer) clearTimeout(existing.timer);
    const callback = options.onPollClosed || existing?.onPollClosed || this.onPollClosed;
    this.polls.set(result.meta.id, { dir, meta: result.meta, timer: null, onPollClosed: callback });
    await this.update(result.meta);
    if (!result.alreadyClosed && typeof callback === 'function') {
      await callback(resultWithDir(result, dir));
    }
    return result;
  }

  getPollWinner(dir) {
    return getPersistedPollWinner(dir);
  }

  close() {
    for (const { timer } of this.entries.values()) clearTimeout(timer);
    this.entries.clear();
    for (const { timer } of this.polls.values()) clearTimeout(timer);
    this.polls.clear();
  }

  async handlePollInteraction(interaction, match) {
    const [, action, id, optionId] = match;
    try {
      let entry = this.polls.get(id);
      if (!entry) {
        const disk = this.resolveRecording?.(id, interaction.guildId);
        if (disk?.meta.poll) entry = this.watchPoll(disk.dir, disk.meta);
      }
      if (!entry) throw new Error('Esta enquete não está mais disponível.');
      const fresh = read(recordingMetaPath(entry.dir), null) || entry.meta;
      entry.meta = fresh;
      if (!canParticipateInPoll(interaction, fresh)) {
        throw new Error('Você não tem permissão para escolher o nome desta sessão.');
      }

      if (action === 'add' && interaction.isButton()) {
        if (!isPollOpen(fresh.poll, this.now())) {
          if (fresh.poll?.status === 'open') await this.closePoll(entry.dir);
          return await interaction.reply({ content: closedMessage, flags: 64 });
        }
        const input = new TextInputBuilder()
          .setCustomId('label')
          .setLabel('Nome da sessão')
          .setPlaceholder('Digite de 1 a 100 caracteres.')
          .setStyle(TextInputStyle.Short)
          .setRequired(true)
          .setMinLength(1)
          .setMaxLength(MAX_OPTION_LENGTH);
        return await interaction.showModal(new ModalBuilder()
          .setCustomId('pia-poll:add:' + id)
          .setTitle('Nome personalizado')
          .addComponents(new ActionRowBuilder().addComponents(input)));
      }

      let result;
      if (action === 'add' && interaction.isModalSubmit()) {
        result = await addRecordingPollOption(entry.dir, {
          label: interaction.fields.getTextInputValue('label'), userId: interaction.user.id, now: this.now,
        });
      } else if (action === 'vote' && interaction.isButton()) {
        result = await voteRecordingPoll(entry.dir, { optionId, userId: interaction.user.id, now: this.now });
      } else return;

      if (result.meta) entry.meta = result.meta;
      if (result.closedNow) {
        clearTimeout(entry.timer);
        entry.timer = null;
        try {
          void this.update(result.meta);
          await interaction.reply({ content: result.message, flags: 64, allowedMentions: { parse: [] } });
        } finally {
          await (entry.onPollClosed || this.onPollClosed)?.(resultWithDir(result, entry.dir));
        }
      } else {
        const content = result.code === 'closed' ? closedMessage :
          ['empty', 'too_long'].includes(result.code) ? 'Digite um nome com 1 a 100 caracteres.' : result.message;
        await interaction.reply({ content, flags: 64, allowedMentions: { parse: [] } });
        if (result.code === 'closed' && result.meta?.poll?.status === 'open') await this.closePoll(entry.dir);
      }
    } catch (error) {
      if (!interaction.replied) {
        const fallback = action === 'add' && interaction.isModalSubmit?.()
          ? 'Não foi possível registrar sua opção. Tente novamente.'
          : 'Não foi possível atualizar a enquete.';
        await interaction.reply({
          content: error.code ? fallback : error.message,
          flags: 64,
        }).catch(() => {});
      }
    }
  }

  async handleCampaign(interaction, [, id, optionId]) {
    const reply = (content) => interaction.reply({ content, flags: 64, allowedMentions: { parse: [] } });
    try {
      const item = this.resolveRecording?.(id, interaction.guildId);
      if (!item) return await reply('Este painel expirou.');
      if (!canParticipateInPoll(interaction, item.meta)) return await reply('Você não tem permissão para escolher a mesa desta sessão.');
      const result = await chooseRecordingCampaign(item.dir, { optionId, userId: interaction.user.id, now: this.now });
      if (result.ok) void this.update(result.meta);
      await reply(result.message);
      // A fila do servidor retoma a preparação em até cinco segundos.
    } catch {
      if (!interaction.replied) await reply('Não foi possível registrar a mesa. Tente novamente.').catch(() => {});
    }
  }

  async handle(runtime, interaction) {
    const campaignMatch = campaignComponentId.exec(interaction.customId || '');
    if (campaignMatch && interaction.isButton()) return this.handleCampaign(interaction, campaignMatch);

    const pollMatch = pollComponentId.exec(interaction.customId || '');
    if (pollMatch) return await this.handlePollInteraction(interaction, pollMatch);

    const match = componentId.exec(interaction.customId || '');
    if (!match) return;
    const [, action, id] = match;
    if (action === 'season' && interaction.isButton()) return this.handleSeason(runtime, interaction, id);

    const live = [...runtime.sessions.values()].find((session) => session.meta.id === id && !session.closed);
    try {
      if (!live || live.meta.guildId !== interaction.guildId || live.meta.noticeChannelId !== interaction.channelId)
        throw new Error('Este painel expirou.');
      const { meta } = live;
      const user = interaction.user.id;
      const manager = meta.requester === user || interaction.memberPermissions?.has(PermissionFlagsBits.Administrator);
      const roleAllowed = action === 'stop' && !manager &&
        hasRecordingRole(interaction, (await guildAccount(runtime.account.id, meta.guildId, runtime.slot))?.access_roles);
      if (interaction.user.bot || (!manager && !roleAllowed && !(action === 'note' && live.channel.members.has(user))))
        throw new Error('Você não tem permissão para esta ação.');
      if (interaction.isButton() && action === 'note') {
        const input = new TextInputBuilder().setCustomId('text').setLabel('Nota')
          .setStyle(TextInputStyle.Paragraph).setRequired(true).setMaxLength(400);
        return await interaction.showModal(new ModalBuilder().setCustomId(interaction.customId)
          .setTitle('Adicionar nota').addComponents(new ActionRowBuilder().addComponents(input)));
      }
      if (interaction.isButton() && action === 'stop') {
        live.finish('', { user });
        return await interaction.reply({ content: 'Gravação encerrada.', flags: 64 });
      }
      if (!interaction.isModalSubmit() || action !== 'note') return;
      const value = interaction.fields.getTextInputValue('text').trim();
      if (!value) throw new Error('Informe um texto.');
      const notes = meta.notes ||= [];
      if (notes.length >= maxNotes) throw new Error('Esta gravação já tem 50 notas.');
      notes.push({ text: value, user, offsetMs: Math.floor(performance.now() - live.started) });
      live.persist();
      void this.update(meta, live.connection.ping);
      await interaction.reply({ content: 'Nota adicionada.', flags: 64 });
    } catch (error) {
      if (!interaction.replied) await interaction.reply({
        content: error.code ? 'Não foi possível atualizar a gravação.' : error.message, flags: 64,
      }).catch(() => {});
    }
  }

  async handleSeason(runtime, interaction, id) {
    const reply = (content) => interaction.reply({ content, flags: 64 });
    try {
      const live = [...runtime.sessions.values()].find((session) => session.meta.id === id && !session.closed);
      const entry = this.polls.get(id) || this.entries.get(id);
      const dir = live?.folder || entry?.dir || this.resolveRecording?.(id, interaction.guildId)?.dir;
      const fresh = dir && read(recordingMetaPath(dir), null);
      if (!fresh || interaction.guildId !== fresh.guildId || interaction.channelId !== fresh.noticeChannelId)
        return await reply('Este painel expirou.');

      const user = interaction.user;
      const manager = fresh.requester === user?.id || interaction.memberPermissions?.has(PermissionFlagsBits.Administrator);
      const participant = canParticipateInPoll(interaction, fresh);
      const roleAllowed = !manager && !participant && user?.id && !user.bot &&
        hasRecordingRole(interaction, (await guildAccount(runtime.account.id, fresh.guildId, runtime.slot))?.access_roles);
      if (!user?.id || user.bot || !(manager || participant || roleAllowed))
        return await reply('Você não tem permissão para esta ação.');
      if (!canEditSeason(fresh, this.now())) return await reply('O prazo para esta ação terminou.');

      const updated = await toggleRecordingSeasonEnd(dir, (meta) => canEditSeason(meta, this.now()));
      if (live) Object.assign(live.meta, { seasonEnd: updated.seasonEnd, metadataEdited: true });
      if (entry) entry.meta = updated;
      void this.update(updated, live?.connection.ping);
      await reply(updated.seasonEnd === true
        ? 'Nova temporada marcada: esta gravação encerra a temporada atual.'
        : 'Temporada mantida: a gravação continua na temporada atual.');
    } catch {
      if (!interaction.replied) await reply('Não foi possível atualizar a temporada. Tente novamente.').catch(() => {});
    }
  }
}
