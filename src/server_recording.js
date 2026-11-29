import { join } from 'node:path';
import { needsLocalArchive, patchRecording, previousRecording, recordingDriveTarget, recordings } from './queue.js';
import { closeRecordingPoll, isPollOpen, openRecordingPoll, recordingMetaPath } from './recording_poll.js';
import { read } from './state.js';

const waitStages = {
  active_recording: 'Aguardando término de outra gravação ativa no servidor',
  previous_publication: 'Aguardando publicação da sessão anterior',
};
const waitsForPreviousPublication = (previous) =>
  previous?.poll && !['published', 'failed'].includes(previous.publication?.status);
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

export function listProcessedSessions(items) {
  return items.flatMap(({ dir, meta }) => {
    if (meta.publication?.status !== 'published') return [];
    let workerState;
    if (dir && !meta.publication.publishedAt) {
      // Older recording.json files only recorded the publication and announcement flags.
      try {
        const state = read(join(dir, 'podcast', 'state.json'), null);
        if (state?.published === true && state.recordingId === meta.id) workerState = state;
      } catch { /* Historical metadata is optional. */ }
    }
    return [formatProcessedSession(meta, workerState)];
  }).sort((a, b) => (Date.parse(b.publishedAt) || 0) - (Date.parse(a.publishedAt) || 0));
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
      meta = patchRecording(dir, fields);
      return panels?.update(meta);
    };

    if (!meta.poll) {
      if (meta.processing?.status === 'failed' || !panels) return;
      let prepared = meta.processing?.status === 'prepared' ? meta.processing : null;
      if (!prepared) {
        const reporter = progressReporter(update, now, progressThrottleMs);
        const wait = (reason) => {
          if (meta.processing?.status !== 'waiting' || meta.processing.waitingReason !== reason) {
            return update({ processing: { status: 'waiting', stage: waitStages[reason],
              waitingReason: reason, updatedAt: new Date(now()).toISOString() } });
          }
        };
        try {
          if (await hasActiveRecording()) return wait('active_recording');
          if (waitsForPreviousPublication(previousRecording(account, meta))) return wait('previous_publication');
          const config = await resolveConfig(account, meta);
          if (config.missing.length) {
            await update({ processing: { status: 'failed', missingConfig: config.missing } });
            return;
          }
          const { archive } = await prepareArchive(account, { dir, meta });
          // The Drive upload and configuration lookup can outlive a new recording starting.
          if (await hasActiveRecording()) return wait('active_recording');
          const previousAtStart = previousRecording(account, meta);
          if (waitsForPreviousPublication(previousAtStart)) return wait('previous_publication');
          // Start the worker in this turn, before waiting for the Discord request.
          void reporter.start()?.catch(() => console.error('Falha ao atualizar o progresso do podcast.'));
          prepared = await worker.prepare({
            recordingId: meta.id,
            archive,
            workDir: join(dir, 'podcast'),
            account: config.value,
            recordingMetadata: { sessionTitle: meta.sessionTitle, seasonEnd: meta.seasonEnd,
              ...(previousAtStart ? { startsSeason: Boolean(previousAtStart.seasonEnd) } : {}) },
          }, (stage, index) => reporter.report(stage, index),
          (event) => reporter.report(event.stage, event.stageIndex, event));
          reporter.stop();
          if (prepared.status === 'skipped') {
            await update({ processing: { ...reporter.current(), status: 'skipped',
              stage: 'Gravação abaixo da duração mínima', updatedAt: new Date(now()).toISOString() } });
            return cleanup(account, dir);
          }
          if (!prepared.statePath || !prepared.artifactId) throw new Error('Artefatos indisponíveis');
        } catch {
          reporter.stop();
          const progress = reporter.current();
          await update({ processing: { ...progress, status: 'failed', stages: stageState(progress.phase, 'failed'),
            error: 'Falha ao preparar os artefatos da gravação.', updatedAt: new Date(now()).toISOString() } });
          return;
        }

        const { statePath, artifactId, suggestions, campaign, season, episode, rssKey } = prepared;
        prepared = { ...reporter.current(), status: 'prepared', stages: stageState('', 'prepared'),
          statePath, artifactId, suggestions, campaign, season, episode, rssKey, updatedAt: new Date(now()).toISOString() };
        await update({ processing: prepared });
      }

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
    if (!winner || !panels || ['failed', 'published'].includes(meta.publication?.status)) return;
    void update({ publication: { status: 'publishing' } })?.catch(() => {
      console.error('Falha ao atualizar o estado de publicação do podcast.');
    });
    let result;
    try {
      const config = await resolveConfig(account, meta);
      if (config.missing.length) throw new Error('Configuração indisponível');
      result = await worker.publish({
        recordingId: meta.id,
        statePath: meta.processing?.statePath,
        artifactId: meta.processing?.artifactId,
        winnerTitle: winner.label,
        account: config.value,
        publishDirect: true,
      });
      if (result.published !== true) throw new Error('Publicação não confirmada');
    } catch {
      await update({ publication: { status: 'failed' } });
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
    await update({ publication });
    let announced = false;
    try {
      await announce(meta, result.announcement, account);
      announced = true;
    } catch { /* Publication succeeded. Only the announcement failed. */ }
    await update({ publication: { ...publication, announced } });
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

  return { run, cleanup };
}
