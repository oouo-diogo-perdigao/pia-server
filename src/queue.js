import { describe } from './podcast_diagnostics.js';
import { editWindowMs } from './recording_panel.js';
import { audacityProject, recordingFolder, recordingTracks } from './recording_format.js';
import { existsSync, mkdirSync, readdirSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { hash, read, root, save, snowflake } from './state.js';
import { uploadRecording, uploadRecordingSidecar } from './drive.js';

const run = promisify(execFile);
const UUID = /^[0-9a-f-]{36}$/;
const preparing = new Map();

export function findRecording(account, id) {
  if (!UUID.test(id)) return null;
  const dir = join(root, String(account.id), id);
  const meta = read(join(dir, 'recording.json'), null);
  return meta ? { dir, meta } : null;
}

export function recordings(account) {
  const base = join(root, String(account.id));
  if (!existsSync(base)) return [];
  return readdirSync(base).map((id) => findRecording(account, id)).filter(Boolean);
}

export function recover(account) {
  for (const { dir, meta } of recordings(account)) {
    if (meta.state !== 'recording') continue;
    const tracks = Array.isArray(meta.tracks) ? meta.tracks : [];
    meta.tracks = tracks.filter((id) => snowflake.test(id) && existsSync(join(dir, id + '.pcm')) &&
      statSync(join(dir, id + '.pcm')).size >= 2);
    meta.state = meta.tracks.length ? 'queued' : 'empty';
    const end = Date.now();
    meta.endedAt = new Date(end).toISOString();
    meta.durationMs = Math.max(0, end - Date.parse(meta.startedAt));
    if (meta.panelMessageId) meta.editUntil = new Date(end + editWindowMs).toISOString();
    meta.stoppedBy = { label: 'Sistema' };
    meta.note = 'O serviço foi interrompido durante a gravação.';
    save(join(dir, 'recording.json'), meta);
  }
}

export function patchRecording(dir, fields) {
  const path = join(dir, 'recording.json');
  const current = read(path, {});
  const updated = { ...current, ...fields };
  save(path, updated);
  return updated;
}

export function saveRecordingEdits(dir, meta) {
  patchRecording(dir, {
    sessionTitle: meta.sessionTitle,
    sessionTitleBy: meta.sessionTitleBy,
    seasonEnd: meta.seasonEnd,
    metadataEdited: true,
  });
}

function sidecarContent(meta) {
  return JSON.stringify({ version: 1, source: 'pia-server-discord', id: meta.id,
    guildId: meta.guildId, channelId: meta.channelId, startedAt: meta.startedAt,
    sessionTitle: meta.poll?.winner?.label || meta.sessionTitle || '', seasonEnd: Boolean(meta.seasonEnd) }) + '\n';
}

export function needsSidecar(meta, now = Date.now()) {
  return meta.state === 'uploaded' && (meta.metadataEdited || meta.poll?.winner?.label || meta.sessionTitle || meta.seasonEnd) &&
    meta.sidecarHash !== hash(sidecarContent(meta)) && (meta.sidecarRetryAt || 0) <= now;
}

export async function processRecordingSidecar(account, { dir, meta }) {
  const content = sidecarContent(meta);
  try {
    await uploadRecordingSidecar(account, meta, meta.name.replace(/\.zip$/i, '.json'), content,
      (sidecarId) => patchRecording(dir, { sidecarId }));
    patchRecording(dir, { sidecarHash: hash(content), sidecarRetryAt: null });
  } catch {
    patchRecording(dir, { sidecarRetryAt: Date.now() + 30000 });
    console.error('Falha ao enviar metadados da gravação; nova tentativa agendada.');
  }
}

export function recordingDriveTarget(account, meta) {
  // A newer recording already captures its destination, including an empty one.
  if (Object.hasOwn(meta, 'folderId')) return meta;
  return { ...meta, folderId: recordingFolder(account), driveAccount: meta.driveAccount ?? account.recording_drive_account };
}

// Mesas do mesmo narrador podem usar o mesmo canal. Com a mesa escolhida, só as gravações dela contam.
export function previousRecording(account, meta) {
  return recordings(account).map((item) => item.meta)
    .filter((item) => item.guildId === meta.guildId && item.channelId === meta.channelId &&
      (!meta.campaignKey || (item.publication?.rssKey ?? item.processing?.rssKey ?? item.campaignKey) === meta.campaignKey) &&
      item.startedAt < meta.startedAt && item.tracks?.length && item.state !== 'recording')
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt))[0];
}

function archivePath(dir, name) {
  if (typeof name !== 'string' || basename(name) !== name || /[/\\]/.test(name) ||
      !/\.zip$/i.test(name) || /\.partial\.zip$/i.test(name)) return null;
  return join(dir, name);
}

export function recordingLocalFiles(dir, meta) {
  const files = [archivePath(dir, meta.normalizedName),archivePath(dir, meta.name), join(dir, 'pia.aup')];
  const tracks = Array.isArray(meta.tracks) ? meta.tracks : [];
  for (const { id, filename } of recordingTracks({ ...meta, tracks })) {
    if (snowflake.test(id)) files.push(join(dir, id + '.pcm'), join(dir, 'pia_data', filename));
  }
  return files.filter(Boolean);
}

export function cleanupRecordingLocalFiles(dir, meta) {
  for (const file of recordingLocalFiles(dir, meta)) {
    try { unlinkSync(file); } catch { /* Retry leftovers on boot. */ }
  }
}

export function needsLocalArchive(meta, server = meta.processingMode === 'server' || Boolean(meta.processing)) {
  return server && meta.publication?.status !== 'published' && meta.processing?.status !== 'skipped';
}

export function prepareRecording(account, { dir, meta }) {
  const key = resolve(dir);
  if (preparing.has(key)) return preparing.get(key);
  const pending = buildArchive(account, dir, meta).finally(() => preparing.delete(key));
  preparing.set(key, pending);
  return pending;
}

async function buildArchive(account, dir, meta) {
  const archive = archivePath(dir, meta.name);
  if (!archive) throw new Error('Nome de arquivo inválido.');
  if (!existsSync(archive)) {
    if (!Array.isArray(meta.tracks) || !meta.tracks.length) throw new Error('Nenhuma faixa disponível.');
    const tracks = join(dir, 'pia_data');
    const project = join(dir, 'pia.aup');
    const entries = recordingTracks(meta);
    mkdirSync(tracks, { recursive: true, mode: 0o700 });
    for (const { id, filename } of entries) {
      if (!snowflake.test(id)) throw new Error('Faixa inválida.');
      await run('ffmpeg', ['-v', 'error', '-y', '-f', 's16le', '-ar', '48000', '-ac', '1',
        '-i', join(dir, id + '.pcm'), '-c:a', 'flac', join(tracks, filename)],
      { timeout: 30 * 60 * 1000 });
    }
    const previous = previousRecording(account, meta);
    writeFileSync(project, audacityProject(entries, meta.notes), { mode: 0o600 });
    writeFileSync(join(dir, 'pia-session.json'), JSON.stringify({
      version: 1, source: 'pia-server-discord', id: meta.id, startedAt: meta.startedAt,
      endedAt: meta.endedAt, channelId: meta.channelId, participants: meta.tracks, tracks: entries,
      durationMs: meta.durationMs, requester: meta.requester, stoppedBy: meta.stoppedBy,
      notes: meta.notes || [], metadataEditableUntil: meta.editUntil,
      previousRecordingName: previous?.name, startsSeason: Boolean(previous?.seasonEnd),
    }) + '\n', { mode: 0o600 });
    const temp = archive + '.partial.zip';
    if (existsSync(temp)) unlinkSync(temp);
    await run('zip', ['-0', '-r', temp, 'pia.aup', ...entries.map(({ filename }) => 'pia_data/' + filename), 'pia-session.json'], { cwd: dir, timeout: 30 * 60 * 1000 });
    renameSync(temp, archive);
  }
  return {
    archive,
    files: recordingLocalFiles(dir, meta),
  };
}

export async function processRecording(account, { dir, meta }, { preserveLocal = false } = {}) {
  meta = recordingDriveTarget(account, meta);
  const persist = () => patchRecording(dir, { driveId: meta.driveId });
  let stage='Preparar ZIP';
  try {
    const { archive } = await prepareRecording(account, { dir, meta });
    stage='Envio ao Drive';
    await uploadRecording(account, archive, meta, persist);
    const fresh = patchRecording(dir, {
      state: 'uploaded', folderId: meta.folderId, driveAccount: meta.driveAccount ?? null, retryAt: null, lastError: null,
      ...(preserveLocal && meta.processingMode === undefined ? { processingMode: 'server' } : {}),
    });
    meta.state = 'uploaded';
    if (!preserveLocal && !needsLocalArchive(fresh)) cleanupRecordingLocalFiles(dir, fresh);
  } catch (error) {
    if (meta.state === 'uploaded') return;
    meta.attempts = (meta.attempts || 0) + 1;
    const entry=describe(error,stage,new Date().toISOString());
    meta.lastError = entry.reason+' Os arquivos locais foram preservados.';
    meta.retryAt = Date.now() + Math.min(3600000, 30000 * 2 ** Math.min(meta.attempts - 1, 7));
    patchRecording(dir, { failures:[...(meta.failures||[]).slice(-9),entry], attempts: meta.attempts, lastError: meta.lastError, retryAt: meta.retryAt });
  }
}
