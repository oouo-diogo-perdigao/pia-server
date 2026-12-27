import { randomInt as cryptoRandomInt } from 'node:crypto';
import { join } from 'node:path';
import { hash, read, save } from './state.js';

export const MAX_OPTION_LENGTH = 100;

const locks = new Map();

function withRecordingLock(dir, task) {
  const key = String(dir);
  const previous = locks.get(key) || Promise.resolve();
  const current = previous.catch(() => {}).then(task);
  locks.set(key, current);
  current.finally(() => {
    if (locks.get(key) === current) locks.delete(key);
  }).catch(() => {});
  return current;
}

export function recordingMetaPath(dir) {
  return join(dir, 'recording.json');
}

export function cleanOptionLabel(raw) {
  return String(raw ?? '').replace(/\r?\n/g, ' ').trim();
}

export function normalizeOptionKey(raw) {
  return cleanOptionLabel(raw).normalize('NFC').toLowerCase();
}

export function optionVoteCount(option) {
  const voters = Array.isArray(option?.voters) ? option.voters.length : 0;
  return voters + (option?.initialSystemVote ? 1 : 0);
}

export function pollRemainingMs(poll, now = Date.now()) {
  if (!poll || poll.status !== 'open') return 0;
  if (!poll.endsAt) return null;
  const endsAt = Date.parse(poll.endsAt);
  if (!Number.isFinite(endsAt)) return 0;
  return Math.max(0, endsAt - now);
}

export function isPollOpen(poll, now = Date.now()) {
  return poll?.status === 'open' && (!poll.endsAt || Date.parse(poll.endsAt) > now);
}

export function selectPollWinner(poll, randomInt = cryptoRandomInt) {
  const options = Array.isArray(poll?.options) ? poll.options : [];
  if (!options.length) throw new Error('A enquete não possui opções.');

  let maxVotes = -1;
  for (const option of options) {
    const count = optionVoteCount(option);
    if (count > maxVotes) maxVotes = count;
  }

  const tied = options.filter((option) => optionVoteCount(option) === maxVotes);
  let winner;
  let tieBreakReason;

  if (tied.length === 1) {
    winner = tied[0];
    tieBreakReason = 'highest';
  } else {
    const tiedCustom = tied.filter((option) => option.kind === 'custom');
    if (tiedCustom.length === 1) {
      winner = tiedCustom[0];
      tieBreakReason = 'custom_priority';
    } else if (tiedCustom.length > 1) {
      tiedCustom.sort((a, b) => {
        const orderDiff = (a.createdOrder ?? 0) - (b.createdOrder ?? 0);
        if (orderDiff !== 0) return orderDiff;
        return Date.parse(a.createdAt || 0) - Date.parse(b.createdAt || 0);
      });
      winner = tiedCustom[0];
      tieBreakReason = 'earliest_custom';
    } else {
      const index = randomInt(tied.length);
      if (!Number.isInteger(index) || index < 0 || index >= tied.length) {
        throw new Error('Índice de sorteio inválido.');
      }
      winner = tied[index];
      tieBreakReason = 'random_suggested';
    }
  }

  return {
    optionId: winner.id,
    label: winner.label,
    kind: winner.kind,
    votes: optionVoteCount(winner),
    tieBreakReason,
  };
}

function loadRecordingMeta(dir) {
  const path = recordingMetaPath(dir);
  const meta = read(path, null);
  if (!meta) throw new Error('Gravação não encontrada.');
  return { path, meta };
}

export function suggestedPollOptions(poll) {
  return (poll.options || []).filter(({ kind }) => kind === 'suggested').slice(0, 3);
}

export async function openRecordingPoll(dir, { suggestions = [], campaign, season, episode,
  durationMs = null, now = Date.now } = {}) {
  return withRecordingLock(dir, () => {
    const { path, meta } = loadRecordingMeta(dir);
    if (meta.poll) return { meta, poll: meta.poll, created: false };

    const openedMs = now();
    const openedAt = new Date(openedMs).toISOString();
    const options = [];
    const seen = new Set();
    const addSuggestion = (label) => {
      const clean = cleanOptionLabel(label).slice(0, MAX_OPTION_LENGTH).trimEnd();
      const key = normalizeOptionKey(clean);
      if (!key || seen.has(key)) return;
      seen.add(key);
      options.push({ id: 'opt-' + (options.length + 1), label: clean, kind: 'suggested',
        createdAt: openedAt, createdOrder: options.length, createdBy: null, voters: [] });
    };

    for (const suggestion of Array.isArray(suggestions) ? suggestions : []) {
      if (options.length === 3) break;
      if (typeof suggestion === 'string') addSuggestion(suggestion);
    }
    const number = episode != null ? ' · Episódio ' + episode : '';
    const seasonLabel = season != null ? ' · Temporada ' + season : '';
    const base = cleanOptionLabel(campaign || meta.name?.replace(/\.aup\.zip$/i, '') || 'Sessão') + seasonLabel + number;
    for (let i = 1; options.length < 3; i++) {
      const suffix = ' · Opção ' + i;
      addSuggestion(base.slice(0, MAX_OPTION_LENGTH - suffix.length) + suffix);
    }

    meta.poll = {
      version: 1,
      status: 'open',
      openedAt,
      endsAt: durationMs == null ? null : new Date(openedMs + durationMs).toISOString(),
      durationMs,
      options,
      closedAt: null,
      winner: null,
    };
    save(path, meta);
    return { meta, poll: meta.poll, created: true };
  });
}

function selectRecordingTitle(dir, { userId, now, select, reason }) {
  return withRecordingLock(dir, () => {
    const { path, meta } = loadRecordingMeta(dir);
    const poll = meta.poll;
    const currentMs = now();
    if (!isPollOpen(poll, currentMs)) {
      return { ok: false, code: 'closed', meta, poll, message: 'A enquete já foi encerrada.' };
    }

    const { option, code, message } = select(poll, currentMs);
    if (!option) return { ok: false, code, meta, poll, message };

    option.voters = [...new Set([...(option.voters || []), userId])];
    poll.status = 'closed';
    poll.closedAt = new Date(currentMs).toISOString();
    poll.winner = { optionId: option.id, label: option.label, kind: option.kind,
      votes: 1, tieBreakReason: reason, chosenBy: userId };
    save(path, meta);
    return { ok: true, changed: true, closedNow: true, meta, poll, option, winner: poll.winner,
      message: 'Nome escolhido: ‘' + option.label + '’. A publicação será iniciada.' };
  });
}

export function voteRecordingPoll(dir, { optionId, userId, now = Date.now } = {}) {
  return selectRecordingTitle(dir, { userId, now, reason: 'first_vote', select(poll) {
    const option = suggestedPollOptions(poll).find((item) => item.id === optionId);
    return option ? { option } : { code: 'not_found', message: 'Opção não encontrada.' };
  } });
}

export function addRecordingPollOption(dir, { label, userId, now = Date.now } = {}) {
  return selectRecordingTitle(dir, { userId, now, reason: 'custom_submission', select(poll, currentMs) {
    const clean = cleanOptionLabel(label);
    if (!clean) return { code: 'empty', message: 'Informe um nome.' };
    if (clean.length > MAX_OPTION_LENGTH) return { code: 'too_long', message: 'Informe um nome com até 100 caracteres.' };

    const option = { id: 'custom-' + (poll.nextOptionSeq || poll.options.length + 1), label: clean,
      kind: 'custom', createdBy: userId, createdAt: new Date(currentMs).toISOString(),
      createdOrder: poll.options.length, voters: [] };
    poll.options.push(option);
    return { option };
  } });
}

export const campaignOptionId = (key) => hash(key).slice(0, 12);

export function chooseRecordingCampaign(dir, { optionId, userId, now = Date.now } = {}) {
  return withRecordingLock(dir, () => {
    const { path, meta } = loadRecordingMeta(dir);
    if (meta.processing?.status !== 'campaign') {
      return { ok: false, meta, message: 'A mesa desta sessão já foi escolhida.' };
    }
    const option = meta.processing.campaigns.find(({ key }) => campaignOptionId(key) === optionId);
    if (!option) return { ok: false, meta, message: 'Mesa não encontrada.' };
    meta.campaignKey = option.key;
    meta.campaignName = option.name;
    meta.campaignChosenBy = userId;
    meta.processing = { ...meta.processing, status: 'waiting', stage: 'Na fila', waitingReason: 'campaign_chosen',
      updatedAt: new Date(now()).toISOString() };
    save(path, meta);
    return { ok: true, meta, option, message: 'Mesa escolhida: ‘' + option.name + '’. O processamento vai continuar.' };
  });
}

export function toggleRecordingSeasonEnd(dir, canEdit = () => true) {
  return withRecordingLock(dir, () => {
    const { path, meta } = loadRecordingMeta(dir);
    if (meta.poll?.status === 'closed' || meta.publication || meta.processing?.status === 'skipped' || !canEdit(meta)) {
      throw new Error('O prazo para esta ação terminou.');
    }
    meta.seasonEnd = !Boolean(meta.seasonEnd);
    meta.metadataEdited = true;
    save(path, meta);
    return meta;
  });
}

export async function closeRecordingPoll(dir, {
  now = Date.now,
  randomInt = cryptoRandomInt,
  force = false,
} = {}) {
  return withRecordingLock(dir, () => {
    const { path, meta } = loadRecordingMeta(dir);
    const poll = meta.poll;
    if (!poll) throw new Error('Enquete não encontrada.');

    if (poll.status === 'closed' && poll.winner) {
      return {
        meta,
        poll,
        winner: poll.winner,
        alreadyClosed: true,
        pending: false,
        remainingMs: 0,
      };
    }

    const currentMs = now();
    const remainingMs = pollRemainingMs(poll, currentMs);
    if (!force && isPollOpen(poll, currentMs)) {
      return {
        meta,
        poll,
        winner: null,
        alreadyClosed: false,
        pending: true,
        remainingMs,
      };
    }

    const winner = selectPollWinner(poll, randomInt);
    poll.status = 'closed';
    poll.closedAt = new Date(currentMs).toISOString();
    poll.winner = winner;
    save(path, meta);

    return {
      meta,
      poll,
      winner,
      alreadyClosed: false,
      pending: false,
      remainingMs: 0,
    };
  });
}

export async function restoreRecordingPoll(dir, {
  now = Date.now,
  randomInt = cryptoRandomInt,
  autoClose = true,
} = {}) {
  const path = recordingMetaPath(dir);
  const meta = read(path, null);
  if (!meta?.poll) return null;

  if (meta.poll.status === 'closed') {
    return {
      status: 'closed',
      meta,
      poll: meta.poll,
      winner: meta.poll.winner || null,
      remainingMs: 0,
      closedNow: false,
    };
  }

  const currentMs = now();
  const remainingMs = pollRemainingMs(meta.poll, currentMs);
  if (!isPollOpen(meta.poll, currentMs) && autoClose) {
    const closed = await closeRecordingPoll(dir, { now, randomInt, force: false });
    return {
      status: 'closed',
      meta: closed.meta,
      poll: closed.poll,
      winner: closed.winner,
      remainingMs: 0,
      closedNow: !closed.alreadyClosed,
    };
  }

  return {
    status: 'open',
    meta,
    poll: meta.poll,
    winner: null,
    remainingMs,
    closedNow: false,
  };
}

export function getPersistedPollWinner(dir) {
  const meta = read(recordingMetaPath(dir), null);
  if (!meta?.poll || meta.poll.status !== 'closed' || !meta.poll.winner) return null;
  return {
    ...meta.poll.winner,
    closedAt: meta.poll.closedAt || null,
    recordingId: meta.id,
  };
}
