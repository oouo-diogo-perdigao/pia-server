import { failure, describe } from './podcast_diagnostics.js';
import { statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { needsLocalArchive, patchRecording, previousRecording, recordingDriveTarget, recordings } from './queue.js';
import { closeRecordingPoll, isPollOpen, openRecordingPoll, recordingMetaPath } from './recording_poll.js';
import { read } from './state.js';

const phases = ['extract', 'mix', 'compile', 'transcribe', 'summary'];
const workerPhases = ['extract', 'extract', 'mix', 'compile', 'transcribe', 'transcribe', 'summary'];
const workerStages = ['Obter ZIP', 'Extrair e identificar', 'Mixar áudio', 'Editar e compilar',
  'Transcrever', 'Gerar legendas', 'Gerar resumo'];

export function isServerRecording(account, meta) {
  return Boolean(meta.processing ||
    (meta.processingMode === 'server' && ['queued', 'uploaded'].includes(meta.state)) ||
    (meta.state === 'queued' && meta.processingMode === undefined && account.pro && account.server_processing));
}

export function hasDriveUploadTarget(account, meta) {
  return Boolean(meta?.folderId && ((meta.driveAccount && meta.driveAccount !== 'server-google-primary') ||
    account?.drive_refresh));
}

export const hasPendingAnnouncement = meta => Boolean(meta.pendingAnnouncement?.parts?.length || meta.pendingAnnouncement?.taverns?.length);
const stringOrNull = (value) => typeof value === 'string' && value.trim() ? value : null;
const dateOrNull = (value) => Number.isFinite(Date.parse(stringOrNull(value))) ? value : null;

function publicationLinks(links) {
  return Object.fromEntries(Object.entries(links || {}).filter(([, value]) => {
    if (typeof value !== 'string') return false;
    try {
      const url = new URL(value);
      return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password;
    } catch { return false; }
  }));
}

export function formatProcessedSession(meta, workerState = {}) {
  const publication = meta?.publication;
  if (publication?.status !== 'published') return null;
  const winnerTitle = publication.winnerTitle || meta.poll?.winner?.label || workerState.winnerTitle || meta.sessionTitle || null;
  return {
    id: meta.id,
    title: winnerTitle || meta.name || null,
    winnerTitle,
    campaign: stringOrNull(publication.campaign ?? workerState.campaign),
    season: publication.season ?? workerState.season ?? null,
    episode: publication.episode ?? workerState.episode ?? null,
    destination: stringOrNull(publication.destination ?? workerState.destination),
    rssKey: stringOrNull(publication.rssKey ?? workerState.rssKey),
    links: publicationLinks(publication.links ?? workerState.links),
    publishedAt: dateOrNull(publication.publishedAt) || dateOrNull(workerState.publishedAt) ||
      dateOrNull(meta.poll?.closedAt) || dateOrNull(meta.endedAt),
  };
}

function workerStateForRecording(dir, id) {
  try {
    const state = read(join(dir, 'podcast', 'state.json'), null);
    return state?.recordingId === id ? state : null;
  } catch { return null; }
}

function publishedRecording({ dir, meta }) {
  if (meta.publication?.status !== 'published') return null;
  // Older recording.json files only recorded the publication and announcement flags.
  const state = dir && !meta.publication.publishedAt ? workerStateForRecording(dir, meta.id) : null;
  return formatProcessedSession(meta, state?.published === true ? state : undefined);
}

const publicationDate = (session) => Date.parse(session.publishedAt) || 0;

export function listProcessedSessions(items) {
  return items.map(publishedRecording).filter(Boolean)
    .sort((a, b) => publicationDate(b) - publicationDate(a));
}

function startsSeasonForPublication(account, dir, meta) {
  const rssKey = meta.processing?.rssKey ?? workerStateForRecording(dir, meta.id)?.rssKey;
  // An open poll can still change its season flag. Only a confirmed publication can advance the next season.
  const previous = recordings(account)
    .filter(({ meta: candidate }) => candidate.guildId === meta.guildId && candidate.channelId === meta.channelId)
    .flatMap((item) => {
      const session = publishedRecording(item);
      if (!session || (rssKey && session.rssKey && session.rssKey !== rssKey)) return [];
      return [{ ...session, seasonEnd: item.meta.seasonEnd }];
    }).sort((a, b) => publicationDate(b) - publicationDate(a) ||
      (b.season ?? 0) - (a.season ?? 0) || (b.episode ?? 0) - (a.episode ?? 0))[0];
  return previous?.seasonEnd === true;
}

function hasCompletePreparation(result) {
  return Array.isArray(result?.checkpoints) && result.checkpoints.includes('transcribed') &&
    result.checkpoints.includes('summarized') &&
    Boolean(stringOrNull(result.summary?.quick) && stringOrNull(result.summary?.full));
}

// Um painel do Discord comporta 25 botões.
function campaignChoices(items) {
  return (Array.isArray(items) ? items : []).filter((item) => stringOrNull(item?.key) && stringOrNull(item?.name))
    .slice(0, 25).map(({ key, name }) => ({ key, name }));
}

function restorePreparedRecording(dir, meta) {
  const processing = meta.processing;
  const statePath = join(dir, 'podcast', 'state.json');
  if (processing?.status !== 'prepared' || typeof processing.statePath !== 'string' ||
      resolve(processing.statePath) !== resolve(statePath) || !processing.artifactId) return null;

  const state = workerStateForRecording(dir, meta.id);
  if (state?.status !== 'prepared' || state.artifactId !== processing.artifactId || !hasCompletePreparation(state)) return null;
  try {
    const files = [state.artifacts?.audio_path, state.artifacts?.roteiro_path];
    if (!files.every((file) => typeof file === 'string' && statSync(file, { throwIfNoEntry: false })?.isFile())) return null;
    return { ...processing, campaign: state.campaign, season: state.season, episode: state.episode, rssKey: state.rssKey,
      suggestions: state.suggestions ?? processing.suggestions };
  } catch {
    return null;
  }
}

export async function podcastSessionsForDevice(authorization, authenticateDevice) {
  const account = await authenticateDevice(authorization);
  if (!account) return { status: 401, body: { error: 'Pareamento inválido.' } };
  return { status: 200, body: { sessions: listProcessedSessions(recordings(account)) } };
}

function progressData(event) {
  const value = {};
  for (const key of ['label', 'participant', 'state']) {
    if (typeof event[key] === 'string') value[key] = event[key].slice(0, 120);
  }
  for (const key of ['completed', 'total', 'participantsCompleted', 'participantsTotal']) {
    if (Number.isSafeInteger(event[key]) && event[key] >= 0) value[key] = event[key];
  }
  if (Number.isFinite(event.percent) && event.percent >= 0 && event.percent <= 100) value.percent = event.percent;
  return value;
}

function stageState(phase, status = 'processing') {
  const current = phases.indexOf(phase);
  return Object.fromEntries(phases.map((key, index) => [key,
    status === 'prepared' || index < current ? 'completed' : index === current ?
      (status === 'failed' ? 'failed' : 'current') : 'pending']));
}

function progressReporter(update, now, throttleMs) {
  let current = { status: 'processing', stage: 'Preparar gravação', stageIndex: 0, progress: {}, stages: stageState('') };
  let lastUpdate = -Infinity;
  let timer;
  const stop = () => { clearTimeout(timer); timer = undefined; };
  const flush = () => {
    stop();
    lastUpdate = now();
    return update({ processing: { ...current, updatedAt: new Date(lastUpdate).toISOString() } });
  };
  const report = (stage, index, event) => {
    const stageIndex = Number.isInteger(index) && workerPhases[index] ? index :
      stage ? workerStages.indexOf(stage) : current.stageIndex;
    if (stageIndex >= 0 && stageIndex < current.stageIndex) return;
    const phase = workerPhases[stageIndex] || current.phase;
    const stageChanged = Boolean(stage && stage !== current.stage) || stageIndex > current.stageIndex;
    const previous = current.progress;
    const progress = { ...(stageChanged ? {} : previous), ...(event ? progressData(event) : {}) };
    current = { ...current, stage: stage || current.stage,
      stageIndex: stageIndex >= 0 ? stageIndex : current.stageIndex, phase, progress, stages: stageState(phase) };
    const progression = ['completed', 'participantsCompleted'].some((key) => progress[key] > (previous[key] ?? 0));
    const stateChanged = ['label', 'state'].some((key) => progress[key] !== previous[key]);
    const finished = progress.percent === 100 && previous.percent !== 100;
    const remaining = lastUpdate + throttleMs - now();
    if (stageChanged || progression || stateChanged || finished || remaining <= 0) return flush();
    timer ??= setTimeout(() => {
      void Promise.resolve().then(flush).catch(() => console.error('Falha ao atualizar o progresso do podcast.'));
    }, remaining);
    timer.unref();
  };
  return { start: flush, stop, current: () => current, report };
}

export function createServerRecordingRunner({ worker, prepareArchive, resolveConfig, panelsFor, announce,
  hasActiveRecording = () => false, cleanupLocal = null, progressThrottleMs = 2500, now = Date.now }) {
  const jobs = new Map();
  let preparing = Promise.resolve();
  let publishing = Promise.resolve();

  const announcementFailure = (services = ['Discord']) => describe(
    failure(services.includes('Discord') ? 'announcement' : 'tavernsAnnouncement'),
    'Anúncio · ' + services.join(' e '), new Date(now()).toISOString());

  async function cleanup(account, dir) {
    if (!cleanupLocal) return;
    const fresh = read(recordingMetaPath(dir), null);
    if (!fresh || needsLocalArchive(fresh, true)) return;
    if (fresh.state === 'uploaded' || !hasDriveUploadTarget(account, recordingDriveTarget(account, fresh))) {
      await cleanupLocal(dir, fresh);
    }
  }

  async function process(account, { dir }) {
    const getMeta = () => read(recordingMetaPath(dir), null);
    let meta = getMeta();
    if (!meta || !isServerRecording(account, meta)) return;
    if (!needsLocalArchive(meta, true)) return cleanup(account, dir);
    const panels = panelsFor(meta, account);
    const update = (fields) => {
      if (fields.processing?.status==='failed' || fields.publication?.status==='failed') {
        const p=fields.processing;
        const stage=p ? [p.stage,p.progress?.label].filter(Boolean).join(' · ') || 'Preparação' : 'Publicação';
        const at=new Date(now()).toISOString();
        fields.failures=[...(meta.failures||[]).slice(-9),describe(fields.failure,stage,at)];
        if (p?.error) p.error=fields.failures.at(-1).reason;
        delete fields.failure;
      }
      meta = patchRecording(dir, fields);
      return panels?.update(meta);
    };

    if (!meta.poll) {
      if (['failed', 'campaign'].includes(meta.processing?.status) || !panels) return;
      let prepared = restorePreparedRecording(dir, meta);
      if (!prepared) {
        const reporter = progressReporter(update, now, progressThrottleMs);
        const waitForRecording = () => {
          if (meta.processing?.status === 'waiting' && meta.processing.waitingReason === 'active_recording') return;
          return update({ processing: { status: 'waiting', stage: 'Aguardando término de outra gravação ativa no servidor',
            waitingReason: 'active_recording', updatedAt: new Date(now()).toISOString() } });
        };
        try {
          if (await hasActiveRecording()) return waitForRecording();
          const config = await resolveConfig(account, meta);
          if (config.missing.length) {
            await update({ failure:failure('config'), processing: { status: 'failed', missingConfig: config.missing } });
            return;
          }
          const { archive } = await prepareArchive(account, { dir, meta });
          // The Drive upload and configuration lookup can outlive a new recording starting.
          if (await hasActiveRecording()) return waitForRecording();
          const previousAtStart = previousRecording(account, meta);
          // Start the worker in this turn, before waiting for the Discord request.
          void reporter.start()?.catch(() => console.error('Falha ao atualizar o progresso do podcast.'));
          prepared = await worker.prepare({
            ...((meta.craig || meta.parts) && {longRecordingMs:meta.durationMs}),
            recordingId: meta.id,
            archive,
            workDir: join(dir, 'podcast'),
            account: config.value,
            recordingMetadata: { sessionTitle: meta.sessionTitle, seasonEnd: meta.seasonEnd,
              ...(meta.campaignKey ? { campaignKey: meta.campaignKey } : {}),
              ...(previousAtStart || meta.campaignKey ? { startsSeason: Boolean(previousAtStart?.seasonEnd) } : {}) },
          }, (stage, index) => reporter.report(stage, index),
          (event) => reporter.report(event.stage, event.stageIndex, event));
          reporter.stop();
          if (prepared.status === 'skipped') {
            await update({ processing: { ...reporter.current(), status: 'skipped',
              stage: 'Gravação abaixo da duração mínima', updatedAt: new Date(now()).toISOString() } });
            return cleanup(account, dir);
          }
          if (prepared.status === 'needs_campaign') {
            const campaigns = campaignChoices(prepared.campaigns);
            if (campaigns.length < 2) throw failure('missing');
            await update({ processing: { ...reporter.current(), status: 'campaign', stage: 'Escolha da mesa',
              narrator: stringOrNull(prepared.narrator), campaigns, updatedAt: new Date(now()).toISOString() } });
            return;
          }
          if (!prepared.statePath || !prepared.artifactId || !hasCompletePreparation(prepared)) {
            throw failure('missing');
          }
        } catch (error) {
          reporter.stop();
          const progress = reporter.current();
          await update({ failure:error, processing: { ...progress, status: 'failed', stages: stageState(progress.phase, 'failed'),
            error: 'Falha ao preparar os artefatos da gravação.', updatedAt: new Date(now()).toISOString() } });
          return;
        }

        const { statePath, artifactId, suggestions, campaign, season, episode, rssKey } = prepared;
        prepared = { ...reporter.current(), status: 'prepared', stages: stageState('', 'prepared'),
          statePath, artifactId, suggestions, campaign, season, episode, rssKey, updatedAt: new Date(now()).toISOString() };
        await update({ processing: prepared });
      }

      // Restore feed metadata for recordings persisted by earlier versions of the Node runner.
      if (meta.processing?.rssKey !== prepared.rssKey) await update({ processing: prepared });
      const opened = await openRecordingPoll(dir, { ...prepared, now });
      meta = opened.meta;
    }

    if (meta.poll.status === 'open') {
      if (isPollOpen(meta.poll, now())) {
        await panels?.restorePoll(dir, { autoClose: false, refreshPanel: !panels?.polls.has(meta.id) });
        meta = getMeta();
        if (meta.poll.status !== 'closed') return;
      } else {
        const closed = await closeRecordingPoll(dir, { now });
        meta = closed.meta;
      }
    }

    const publication = publishing.then(() => publish(account, dir, getMeta(), update, panels));
    publishing = publication.catch(() => {});
    return publication;
  }

  async function publish(account, dir, meta, update, panels) {
    const winner = meta.poll.winner;
    const status = meta.publication?.status;
    if (!winner || ['failed', 'published'].includes(status) || (!panels && status !== 'publishing')) return;
    const startsSeason = meta.publication?.startsSeason ?? startsSeasonForPublication(account, dir, meta);
    void update({ publication: { status: 'publishing', startsSeason } })?.catch(() => {
      console.error('Falha ao atualizar o estado de publicação do podcast.');
    });
    let result;
    try {
      const config = await resolveConfig(account, meta);
      if (config.missing.length) throw failure('config');
      result = await worker.publish({
        recordingId: meta.id,
        statePath: meta.processing?.statePath,
        artifactId: meta.processing?.artifactId,
        winnerTitle: winner.label,
        recordingMetadata: { startsSeason },
        account: config.value,
        publishDirect: true,
      }, (stage,index)=>{
        if (Number.isInteger(index) && index>=7 && index<=10)
          patchRecording(dir,{publication:{status:'publishing',startsSeason,stageIndex:index}});
      });
      if (result.published !== true) throw failure('unconfirmed');
    } catch (error) {
      const last=read(recordingMetaPath(dir),{}).publication;
      await update({ failure:error, publication: { status: 'failed', startsSeason,
        stageIndex:error?.podcast?.detail?.stageIndex ?? last?.stageIndex ?? 7 } });
      return;
    }

    const publication = {
      status: 'published', announced: null, winnerTitle: winner.label,
      campaign: stringOrNull(result.campaign ?? meta.processing?.campaign),
      season: result.season ?? meta.processing?.season ?? null,
      episode: result.episode ?? meta.processing?.episode ?? null,
      destination: stringOrNull(result.destination),
      rssKey: stringOrNull(result.rssKey ?? meta.processing?.rssKey),
      links: publicationLinks(result.links),
      publishedAt: dateOrNull(result.publishedAt) || new Date(now()).toISOString(),
    };
    // Persist confirmation before announcing so an interrupted send isn't duplicated on restart.
    await update({ publication, pendingAnnouncement: result.announcement });
    let announced = false, services;
    try {
      await announce(meta, result.announcement, account, pendingAnnouncement=>patchRecording(dir,{pendingAnnouncement}));
      announced = true;
    } catch (error) { services = error.services; /* Publication succeeded. Only the announcement failed. */ }
    await update({ publication: { ...publication, announced },
      ...(announced && {pendingAnnouncement:null}),
      ...(!announced && { failures:[...(meta.failures||[]).slice(-9),
        announcementFailure(services)] }) });
    await cleanup(account, dir);
  }

  function run(account, item) {
    const existing = jobs.get(item.dir);
    if (existing) return existing;

    const task = () => process(account, item);
    let completion;
    if (item.meta.poll) {
      completion = task();
    } else {
      completion = preparing.then(task);
      preparing = completion.catch(() => {});
    }
    completion = completion.finally(() => jobs.delete(item.dir));
    jobs.set(item.dir, completion);
    return completion;
  }

  // Outros trabalhos do serviço de áudio esperam a preparação e a publicação em curso, e as duas esperam por eles.
  function exclusive(task) {
    const completion = Promise.all([preparing, publishing]).then(task);
    preparing = publishing = completion.catch(() => {});
    return completion;
  }

  async function retryAnnouncement(account,{dir,meta}) {
    if (meta.publication?.status!=='published' || meta.publication.announced!==false ||
        !hasPendingAnnouncement(meta)) throw new Error('Não há anúncio pendente.');
    try {
      await announce(meta,meta.pendingAnnouncement,account,pendingAnnouncement=>patchRecording(dir,{pendingAnnouncement}));
      patchRecording(dir,{publication:{...meta.publication,announced:true},pendingAnnouncement:null});
    } catch (error) {
      patchRecording(dir,{failures:[...(meta.failures||[]).slice(-9),announcementFailure(error.services)]});
      throw new Error((error.services || ['Discord']).join(' e ')+' não confirmou o anúncio. Confira canal e permissões.');
    }
  }
  return { run, exclusive, retryAnnouncement, cleanup, running:dir=>jobs.has(dir) };
}
