import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { request as httpsRequest } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import { pool, seal, unseal } from './db.js';
import { callWorker as defaultCallWorker } from './legacy_sessions.js';
import { clearWorker as defaultClearWorker } from './session_removal.js';
import { hash } from './state.js';

const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_S2S_BODY = 256 * 1024;
const MAX_ARCHIVE_BYTES = 8 * 1024 * 1024 * 1024;
const HMAC_WINDOW_SEC = 300;
const CALLBACK_BASE_DELAY_MS = 30_000;
const CALLBACK_MAX_DELAY_MS = 3_600_000;
const CALLBACK_TTL_MS = 24 * 3_600_000;
const WORKER_RETRY_BASE_MS = 15_000;
const WORKER_RETRY_MAX_MS = 600_000;
const JOB_TTL_MS = 24 * 3_600_000;
const DOWNLOAD_MAX_ATTEMPTS = 3;
const WORKER_PHASES = ['extract', 'extract', 'mix', 'compile', 'transcribe', 'transcribe', 'summary'];
const ARTIFACT_KEYS = ['mp3', 'vtt', 'srt', 'txt', 'resumoJson', 'transcriptJson', 'transcriptHtml'];

function validHttpUrl(raw, { requireHttps = false } = {}) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    const parsed = new URL(raw.trim());
    if (parsed.username || parsed.password) return null;
    if (requireHttps && parsed.protocol !== 'https:') return null;
    if (!requireHttps && !['https:', 'http:'].includes(parsed.protocol)) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function travelrpgConfigured() {
  const secret = process.env.PIA_TRAVELRPG_S2S_SECRET?.trim();
  const publicUrl = validHttpUrl(process.env.PIA_TRAVELRPG_PUBLIC_URL);
  const callbackUrl = validHttpUrl(process.env.PIA_TRAVELRPG_CALLBACK_URL);
  return Boolean(secret && publicUrl && callbackUrl);
}

function callbackBaseUrl() {
  const parsed = validHttpUrl(process.env.PIA_TRAVELRPG_CALLBACK_URL);
  if (!parsed) throw new Error('Integração com TravelRPG não configurada.');
  return parsed;
}

function publicOrigin() {
  const parsed = validHttpUrl(process.env.PIA_TRAVELRPG_PUBLIC_URL);
  if (!parsed) throw new Error('Integração com TravelRPG não configurada.');
  return parsed.origin;
}

function s2sSecret() {
  const secret = process.env.PIA_TRAVELRPG_S2S_SECRET?.trim();
  if (!secret) throw new Error('Integração com TravelRPG não configurada.');
  return secret;
}

function buildReturnUrl(params) {
  const url = callbackBaseUrl();
  for (const [key, value] of Object.entries(params)) {
    url.searchParams.set(key, value);
  }
  return url.toString();
}

export function maskEmail(email) {
  if (typeof email !== 'string' || !email.includes('@')) return '';
  const [local, domain] = email.split('@');
  if (!local) return '***@' + domain;
  return local[0] + '***@' + domain;
}

export function signTravelRpgHeaders(method, pathAndQuery, rawBodyBuf, secret, nowSec = Math.floor(Date.now() / 1000)) {
  const ts = String(nowSec);
  const bodyHash = createHash('sha256').update(rawBodyBuf).digest('hex');
  const payload = `${ts}.${method.toUpperCase()}.${pathAndQuery}.${bodyHash}`;
  const sig = createHmac('sha256', secret).update(payload).digest('hex');
  return {
    'X-TravelRPG-Timestamp': ts,
    'X-TravelRPG-Signature': `sha256=${sig}`,
  };
}

export function verifyTravelRpgSignature({
  method,
  pathAndQuery,
  rawBodyBuf,
  timestampHeader,
  signatureHeader,
  secret,
  nowSec = Math.floor(Date.now() / 1000),
}) {
  if (typeof timestampHeader !== 'string' || !/^\d{1,12}$/.test(timestampHeader)) return false;
  if (typeof signatureHeader !== 'string' || !/^sha256=[0-9a-f]{64}$/i.test(signatureHeader)) return false;
  const ts = Number(timestampHeader);
  if (!Number.isSafeInteger(ts) || Math.abs(nowSec - ts) > HMAC_WINDOW_SEC) return false;

  const bodyHash = createHash('sha256').update(rawBodyBuf).digest('hex');
  const payload = `${timestampHeader}.${method.toUpperCase()}.${pathAndQuery}.${bodyHash}`;
  const expected = createHmac('sha256', secret).update(payload).digest();
  const actual = Buffer.from(signatureHeader.slice(7), 'hex');
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

export function isTravelRpgWorkerReady({
  baseReady = false,
  appContextRaw = process.env.PIA_PODCAST_APP_CONTEXT,
  certPath = '/run/podcast-client/tls.crt',
} = {}) {
  if (!baseReady) return false;
  try {
    const parsed = JSON.parse(appContextRaw || '');
    const endpoint = new URL(parsed?.url || '');
    if (endpoint.protocol !== 'https:') return false;
    readFileSync(certPath);
    return true;
  } catch {
    return false;
  }
}

export function computeEligibility(account, link, { workerReady = false } = {}) {
  const pro = Boolean(account?.pro);
  const serverProcessing = Boolean(pro && account?.server_processing);
  const worker = Boolean(workerReady);

  if (!link) {
    return {
      linked: false,
      pro,
      serverProcessing,
      workerReady: worker,
      eligible: false,
      reason: 'not_linked',
    };
  }
  if (link.revoked_at) {
    return {
      linked: false,
      pro,
      serverProcessing,
      workerReady: worker,
      eligible: false,
      reason: 'link_revoked',
    };
  }

  const piaEnabled = Boolean(link.enabled);
  let reason = null;
  if (!piaEnabled) reason = 'integration_disabled_in_pia';
  else if (!worker) reason = 'worker_unavailable';

  return {
    linked: true,
    pro,
    serverProcessing,
    workerReady: worker,
    eligible: reason === null,
    reason,
  };
}

export async function linkRequest(token) {
  if (typeof token !== 'string' || !TOKEN_RE.test(token)) {
    throw new Error('Não foi possível concluir o vínculo. O pedido expirou ou é inválido. Volte ao TravelRPG e tente novamente.');
  }
  const { rows: [row] } = await pool.query(
    `SELECT travelrpg_user_id, travel_user_hint, state, expires
     FROM pia_server.travelrpg_link_requests
     WHERE digest = $1 AND expires > now() AND code_digest IS NULL AND used_at IS NULL`,
    [hash(token)],
  );
  if (!row) {
    throw new Error('Não foi possível concluir o vínculo. O pedido expirou ou é inválido. Volte ao TravelRPG e tente novamente.');
  }
  return {
    travelrpgUserId: row.travelrpg_user_id,
    travelUserHint: row.travel_user_hint,
    state: row.state,
    expiresAt: new Date(row.expires).toISOString(),
  };
}

export async function approve(token, account) {
  if (typeof token !== 'string' || !TOKEN_RE.test(token) || !account?.id) {
    throw new Error('Não foi possível concluir o vínculo. O pedido expirou ou é inválido. Volte ao TravelRPG e tente novamente.');
  }
  callbackBaseUrl();
  const code = randomBytes(32).toString('base64url');
  const { rows: [row] } = await pool.query(
    `UPDATE pia_server.travelrpg_link_requests
     SET code_digest = $2, code_expires = clock_timestamp() + interval '5 minutes', account_id = $3
     WHERE digest = $1 AND expires > clock_timestamp() AND code_digest IS NULL AND used_at IS NULL
     RETURNING state`,
    [hash(token), hash(code), account.id],
  );
  if (!row) {
    throw new Error('Não foi possível concluir o vínculo. O pedido expirou ou é inválido. Volte ao TravelRPG e tente novamente.');
  }
  return buildReturnUrl({ code, state: row.state });
}

export async function deny(token) {
  if (typeof token !== 'string' || !TOKEN_RE.test(token)) {
    throw new Error('Não foi possível concluir o vínculo. O pedido expirou ou é inválido. Volte ao TravelRPG e tente novamente.');
  }
  callbackBaseUrl();
  const { rows: [row] } = await pool.query(
    `DELETE FROM pia_server.travelrpg_link_requests
     WHERE digest = $1 AND expires > clock_timestamp() AND code_digest IS NULL AND used_at IS NULL
     RETURNING state`,
    [hash(token)],
  );
  if (!row) {
    throw new Error('Não foi possível concluir o vínculo. O pedido expirou ou é inválido. Volte ao TravelRPG e tente novamente.');
  }
  return buildReturnUrl({ error: 'access_denied', state: row.state });
}

export async function getIntegrationStatus(account, { workerReady = false } = {}) {
  const { rows: [link] } = await pool.query(
    `SELECT id, travel_user_hint, enabled, linked_at, revoked_at
     FROM pia_server.travelrpg_links
     WHERE account_id = $1 AND revoked_at IS NULL`,
    [account.id],
  );
  const eligibility = computeEligibility(account, link, { workerReady });
  return {
    linked: eligibility.linked,
    travelUserHint: link ? link.travel_user_hint : null,
    linkedAt: link ? new Date(link.linked_at).toISOString() : null,
    enabled: link ? Boolean(link.enabled) : false,
    pro: eligibility.pro,
    serverProcessing: eligibility.serverProcessing,
    workerReady: eligibility.workerReady,
    eligible: eligibility.eligible,
    reason: eligibility.reason,
  };
}

export async function setIntegrationEnabled(account, enabled, { workerReady = false } = {}) {
  if (typeof enabled !== 'boolean') {
    throw new Error('Valor inválido para enabled.');
  }
  const { rows: [updated] } = await pool.query(
    `UPDATE pia_server.travelrpg_links
     SET enabled = $2
     WHERE account_id = $1 AND revoked_at IS NULL
     RETURNING id, travel_user_hint, enabled, linked_at, revoked_at`,
    [account.id, enabled],
  );
  if (!updated) {
    throw new Error('Nenhuma conta do TravelRPG vinculada.');
  }
  const eligibility = computeEligibility(account, updated, { workerReady });
  return {
    linked: eligibility.linked,
    travelUserHint: updated.travel_user_hint,
    linkedAt: new Date(updated.linked_at).toISOString(),
    enabled: Boolean(updated.enabled),
    pro: eligibility.pro,
    serverProcessing: eligibility.serverProcessing,
    workerReady: eligibility.workerReady,
    eligible: eligibility.eligible,
    reason: eligibility.reason,
  };
}

export async function unlinkIntegration(account) {
  await pool.query(
    `UPDATE pia_server.travelrpg_links
     SET revoked_at = now(), enabled = false
     WHERE account_id = $1 AND revoked_at IS NULL`,
    [account.id],
  );
  return { ok: true };
}

function sendJson(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

async function readRawS2sBody(req, limit = MAX_S2S_BODY) {
  let size = 0;
  const parts = [];
  for await (const part of req) {
    size += part.length;
    if (size > limit) {
      const err = new Error('Corpo acima do limite.');
      err.status = 413;
      throw err;
    }
    parts.push(part);
  }
  return Buffer.concat(parts);
}

function parseJsonObject(rawBuf) {
  let data;
  try {
    data = JSON.parse(rawBuf.toString('utf8'));
  } catch {
    return null;
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  return data;
}

function validString(value, maxLen = 256) {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= maxLen;
}

export async function defaultDownloadArchive(urlString, destPath) {
  const url = validHttpUrl(urlString, { requireHttps: true });
  if (!url) throw new Error('URL de pacote inválida.');

  await new Promise((resolve, reject) => {
    const req = httpsRequest(url, { method: 'GET', timeout: 120_000 }, async (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400) {
        res.resume();
        return reject(new Error('Redirecionamento não permitido.'));
      }
      if (res.statusCode < 200 || res.statusCode >= 300) {
        res.resume();
        return reject(new Error(`Falha ao baixar pacote (${res.statusCode}).`));
      }
      let bytes = 0;
      const limiter = new Transform({
        transform(chunk, _enc, cb) {
          bytes += chunk.length;
          if (bytes > MAX_ARCHIVE_BYTES) {
            cb(new Error('Pacote excede o limite de 8 GB.'));
          } else {
            cb(null, chunk);
          }
        },
      });
      try {
        await pipeline(res, limiter, createWriteStream(destPath));
        resolve();
      } catch (err) {
        reject(err);
      }
    });
    req.on('timeout', () => req.destroy(new Error('Tempo esgotado no download do pacote.')));
    req.on('error', reject);
    req.end();
  });
}

export async function defaultSendCallback(callbackUrl, bodyBuf, headers) {
  const response = await fetch(callbackUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...headers },
    body: bodyBuf,
    redirect: 'manual',
    signal: AbortSignal.timeout(15_000),
  });
  return response.ok;
}

function isWorkerTransientError(error) {
  if (!error) return false;
  if (error.worker === 'busy' || error.worker === 'offline') return true;
  if (['worker', 'offline', 'timeout'].includes(error.code)) {
    const issue = error.diagnostic?.issue;
    if (issue === 'clientStart' || issue === 'clientMissing' || !issue) return true;
  }
  return typeof error.message === 'string' &&
    (error.message.includes('indisponível') || error.message.includes('ocupado'));
}

function validateJobSubmission(data) {
  if (!UUID_RE.test(data.jobId || '') || !UUID_RE.test(data.linkId || '') || !validString(data.travelrpgUserId, 128)) {
    return 'Identificadores do job inválidos.';
  }
  if (!data.room || typeof data.room !== 'object' || !data.session || typeof data.session !== 'object') {
    return 'Dados da sala ou sessão inválidos.';
  }
  if (!data.input || data.input.format !== 'zip' || !validHttpUrl(data.input.archiveUrl, { requireHttps: true })) {
    return 'Entrada do job inválida.';
  }
  if (!data.input.metadata || data.input.metadata.source !== 'travelrpg-voice' || !Array.isArray(data.input.metadata.trackFiles)) {
    return 'Metadados das faixas inválidos.';
  }
  const rawTranscribe = data.output?.transcribe;
  if (rawTranscribe !== undefined && typeof rawTranscribe !== 'boolean') {
    return 'output.transcribe deve ser booleano.';
  }
  const transcribe = rawTranscribe === undefined ? true : rawTranscribe;
  const uploadUrls = data.output?.uploadUrls;
  if (!uploadUrls || typeof uploadUrls !== 'object' || Array.isArray(uploadUrls)) {
    return 'URLs de upload inválidas.';
  }
  const expectedKeys = transcribe ? ARTIFACT_KEYS : ['mp3'];
  const actualKeys = Object.keys(uploadUrls);
  if (
    actualKeys.length !== expectedKeys.length ||
    expectedKeys.some((key) => !Object.hasOwn(uploadUrls, key))
  ) {
    return 'Chaves de uploadUrls incompatíveis com output.transcribe.';
  }
  for (const key of expectedKeys) {
    if (!validHttpUrl(uploadUrls[key], { requireHttps: true })) {
      return `URL de upload inválida para ${key}.`;
    }
  }
  const callbackUrl = validHttpUrl(data.output?.callbackUrl, { requireHttps: true });
  if (!callbackUrl || callbackUrl.origin !== publicOrigin()) {
    return 'callbackUrl inválida para esta origem.';
  }
  return null;
}

export function createTravelRpgService({
  db = pool,
  call = defaultCallWorker,
  workerReady = () => false,
  exclusive = (fn) => fn(),
  busy = async () => false,
  clearWorker = defaultClearWorker,
  downloadArchive = defaultDownloadArchive,
  sendCallback = defaultSendCallback,
  workRoot = join(tmpdir(), 'pia-travelrpg'),
  now = () => Date.now(),
} = {}) {
  const retryState = new Map();
  const inFlightCallbacks = new Set();
  const remoteCalled = new Set();
  let jobsPromise = null;
  let jobsPending = false;
  let callbacksPromise = null;
  let callbacksPending = false;

  const isWorkerReady = () => (typeof workerReady === 'function' ? workerReady() : Boolean(workerReady));

  function scheduleWorkerRetry(jobId, currentMs) {
    const prev = retryState.get(jobId)?.attempts || 0;
    const attempts = prev + 1;
    const delayMs = Math.min(WORKER_RETRY_MAX_MS, WORKER_RETRY_BASE_MS * (2 ** (attempts - 1)));
    retryState.set(jobId, { attempts, nextAt: currentMs + delayMs });
  }

  async function deliverSignedCallback(callbackUrl, payloadObj) {
    const bodyBuf = Buffer.from(JSON.stringify(payloadObj), 'utf8');
    const url = validHttpUrl(callbackUrl, { requireHttps: true });
    if (!url || url.origin !== publicOrigin()) return false;
    const headers = signTravelRpgHeaders(
      'POST',
      url.pathname + url.search,
      bodyBuf,
      s2sSecret(),
      Math.floor(now() / 1000),
    );
    try {
      return Boolean(await sendCallback(callbackUrl, bodyBuf, headers));
    } catch {
      return false;
    }
  }

  async function cleanupJobArtifacts(job) {
    const workDir = join(workRoot, job.job_id);
    rmSync(workDir, { recursive: true, force: true });
    if (remoteCalled.has(job.job_id) && process.env.PIA_PODCAST_APP_CONTEXT) {
      try {
        await clearWorker({ id: job.account_id }, job.job_id);
      } catch {
        // Limpeza remota é best-effort; não sobrescreve o resultado do job.
      }
    }
    remoteCalled.delete(job.job_id);
  }

  async function finalizeJob(job, finalPayload) {
    const currentMs = now();
    const expiresAt = new Date(currentMs + CALLBACK_TTL_MS);
    await db.query(
      `UPDATE pia_server.travelrpg_jobs
       SET status = $2,
           sealed_urls = NULL,
           final_payload = $3,
           callback_status = 'pending',
           callback_attempts = 0,
           callback_next_at = now(),
           callback_expires_at = $4,
           updated_at = now()
       WHERE job_id = $1`,
      [job.job_id, finalPayload.status, JSON.stringify(finalPayload), expiresAt],
    );
    retryState.delete(job.job_id);
    await cleanupJobArtifacts(job);
    await attemptPendingCallback({
      job_id: job.job_id,
      callback_url: job.callback_url,
      final_payload: finalPayload,
      callback_attempts: 0,
      callback_expires_at: expiresAt,
    });
  }

  async function attemptPendingCallback(job) {
    if (inFlightCallbacks.has(job.job_id)) return;
    inFlightCallbacks.add(job.job_id);
    try {
      const currentMs = now();
      const expiresMs = new Date(job.callback_expires_at).getTime();
      if (currentMs >= expiresMs) {
        await db.query(
          `UPDATE pia_server.travelrpg_jobs
           SET callback_status = 'exhausted', updated_at = now()
           WHERE job_id = $1 AND callback_status = 'pending'`,
          [job.job_id],
        );
        return;
      }
      const ok = await deliverSignedCallback(job.callback_url, job.final_payload);
      if (ok) {
        await db.query(
          `UPDATE pia_server.travelrpg_jobs
           SET callback_status = 'delivered', callback_attempts = callback_attempts + 1, updated_at = now()
           WHERE job_id = $1 AND callback_status = 'pending'`,
          [job.job_id],
        );
        return;
      }
      const attempts = Number(job.callback_attempts || 0) + 1;
      const delayMs = Math.min(CALLBACK_MAX_DELAY_MS, CALLBACK_BASE_DELAY_MS * (2 ** (attempts - 1)));
      const nextAt = new Date(currentMs + delayMs);
      if (nextAt.getTime() >= expiresMs) {
        await db.query(
          `UPDATE pia_server.travelrpg_jobs
           SET callback_status = 'exhausted', callback_attempts = $2, updated_at = now()
           WHERE job_id = $1 AND callback_status = 'pending'`,
          [job.job_id, attempts],
        );
        return;
      }
      await db.query(
        `UPDATE pia_server.travelrpg_jobs
         SET callback_attempts = $2, callback_next_at = $3, updated_at = now()
         WHERE job_id = $1 AND callback_status = 'pending'`,
        [job.job_id, attempts, nextAt],
      );
    } finally {
      inFlightCallbacks.delete(job.job_id);
    }
  }

  async function processJob(job) {
    const currentMs = now();
    const createdMs = new Date(job.created_at).getTime();
    if (Number.isFinite(createdMs) && currentMs - createdMs >= JOB_TTL_MS) {
      await finalizeJob(job, {
        jobId: job.job_id,
        status: 'failed',
        code: 'worker_error',
        message: 'Tempo limite de processamento excedido.',
      });
      return;
    }

    const { rows: [row] } = await db.query(
      `SELECT l.id AS link_id, l.enabled, l.revoked_at, a.id AS account_id, a.pro, a.server_processing
       FROM pia_server.travelrpg_links l
       JOIN pia_server.accounts a ON a.id = l.account_id
       WHERE l.id = $1`,
      [job.link_id],
    );
    const eligibility = computeEligibility(
      row ? { pro: row.pro, server_processing: row.server_processing } : null,
      row ? { enabled: row.enabled, revoked_at: row.revoked_at } : null,
      { workerReady: isWorkerReady() },
    );

    if (!eligibility.eligible) {
      if (eligibility.reason === 'worker_unavailable') {
        scheduleWorkerRetry(job.job_id, currentMs);
        return;
      }
      await finalizeJob(job, {
        jobId: job.job_id,
        status: 'failed',
        code: 'ineligible',
        message: 'Conta inelegível para processamento.',
      });
      return;
    }

    if (!job.sealed_urls) {
      await finalizeJob(job, {
        jobId: job.job_id,
        status: 'failed',
        code: 'invalid_input',
        message: 'URLs do job indisponíveis.',
      });
      return;
    }

    let urls;
    try {
      urls = JSON.parse(unseal(job.sealed_urls));
    } catch {
      await finalizeJob(job, {
        jobId: job.job_id,
        status: 'failed',
        code: 'invalid_input',
        message: 'Credenciais do job inválidas.',
      });
      return;
    }

    const workDir = join(workRoot, job.job_id);
    mkdirSync(workDir, { recursive: true });
    const archivePath = join(workDir, 'archive.zip');
    const partPath = join(workDir, 'archive.zip.part');

    if (!existsSync(archivePath)) {
      let downloaded = false;
      for (let attempt = 1; attempt <= DOWNLOAD_MAX_ATTEMPTS; attempt++) {
        try {
          await downloadArchive(urls.archiveUrl, partPath);
          renameSync(partPath, archivePath);
          downloaded = true;
          break;
        } catch {
          rmSync(partPath, { force: true });
        }
      }
      if (!downloaded) {
        await finalizeJob(job, {
          jobId: job.job_id,
          status: 'failed',
          code: 'download_failed',
          message: 'Falha ao baixar o pacote de áudio.',
        });
        return;
      }
    }

    const payload = job.request_payload;
    const transcribe = payload.output?.transcribe !== false;
    let lastStage = 'Obter ZIP';
    let lastStageIndex = 0;
    let jobEnded = false;
    let latestProgress = null;
    let progressChain = Promise.resolve();
    let progressFlushing = false;

    const phaseForIndex = (idx) => {
      const mapped = WORKER_PHASES[idx] || (idx >= WORKER_PHASES.length ? 'summary' : 'extract');
      if (!transcribe && (mapped === 'transcribe' || mapped === 'summary')) return 'compile';
      return mapped;
    };

    const flushProgress = async () => {
      while (latestProgress && !jobEnded) {
        const next = latestProgress;
        latestProgress = null;
        try {
          const { rowCount } = await db.query(
            `UPDATE pia_server.travelrpg_jobs
             SET status = 'processing', progress_payload = $2, updated_at = now()
             WHERE job_id = $1 AND status IN ('queued', 'processing')`,
            [job.job_id, JSON.stringify(next)],
          );
          if (rowCount > 0 && !jobEnded) {
            await deliverSignedCallback(job.callback_url, next);
          }
        } catch {
          // Progresso é best-effort; falha no banco ou rede não derruba o processo.
        }
      }
    };

    const enqueueProgress = ({ stage, stageIndex, phase, percent }) => {
      if (jobEnded) return;
      latestProgress = {
        jobId: job.job_id,
        status: 'processing',
        stage,
        stageIndex,
        phase,
        percent,
        updatedAt: new Date(now()).toISOString(),
      };
      if (!progressFlushing) {
        progressFlushing = true;
        progressChain = progressChain
          .then(flushProgress)
          .catch(() => {})
          .finally(() => { progressFlushing = false; });
      }
    };

    enqueueProgress({ stage: lastStage, stageIndex: lastStageIndex, phase: 'extract', percent: 0 });

    const preparePayload = {
      recordingId: job.job_id,
      archive: archivePath,
      workDir,
      account: { id: String(job.account_id) },
      travelrpg: {
        room: payload.room,
        session: payload.session,
        metadata: payload.input.metadata,
        uploadUrls: urls.uploadUrls,
        transcribe,
      },
    };
    const onStage = (stageOrEvent, index) => {
      const stage = typeof stageOrEvent === 'string' ? stageOrEvent : stageOrEvent?.stage;
      const idx = Number.isInteger(index) ? index : (Number.isInteger(stageOrEvent?.stageIndex) ? stageOrEvent.stageIndex : stageOrEvent?.index);
      if (typeof stage === 'string') lastStage = stage.slice(0, 200);
      if (Number.isInteger(idx)) lastStageIndex = idx;
      const phase = phaseForIndex(lastStageIndex);
      const percent = Math.min(99, Math.max(0, Math.round(((lastStageIndex + 1) / WORKER_PHASES.length) * 100)));
      enqueueProgress({ stage: lastStage, stageIndex: lastStageIndex, phase, percent });
    };
    const onProgress = (event) => {
      if (typeof event?.stage === 'string') lastStage = event.stage.slice(0, 200);
      if (Number.isInteger(event?.index)) lastStageIndex = event.index;
      else if (Number.isInteger(event?.stageIndex)) lastStageIndex = event.stageIndex;
      const rawPhase = typeof event?.phase === 'string' ? event.phase : phaseForIndex(lastStageIndex);
      const phase = !transcribe && (rawPhase === 'transcribe' || rawPhase === 'summary')
        ? 'compile'
        : rawPhase;
      const percent = Number.isFinite(event?.percent)
        ? Math.min(99, Math.max(0, Math.round(event.percent)))
        : Math.min(99, Math.max(0, Math.round(((lastStageIndex + 1) / WORKER_PHASES.length) * 100)));
      enqueueProgress({ stage: lastStage, stageIndex: lastStageIndex, phase, percent });
    };

    let result;
    let callError = null;
    remoteCalled.add(job.job_id);
    try {
      result = await call('prepare', preparePayload, { archivePath, onStage, onProgress });
    } catch (error) {
      callError = error;
    }

    jobEnded = true;
    latestProgress = null;
    await progressChain;

    if (callError) {
      if (isWorkerTransientError(callError)) {
        try {
          await db.query(
            `UPDATE pia_server.travelrpg_jobs SET status = 'queued', updated_at = now() WHERE job_id = $1 AND status = 'processing'`,
            [job.job_id],
          );
        } catch {
          // Será retomado no próximo tick.
        }
        scheduleWorkerRetry(job.job_id, now());
        return;
      }
      await finalizeJob(job, {
        jobId: job.job_id,
        status: 'failed',
        code: 'worker_error',
        message: 'Falha inesperada no processamento da sessão.',
      });
      return;
    }

    if (result?.status === 'completed') {
      await finalizeJob(job, {
        jobId: job.job_id,
        status: 'completed',
        episode: result.episode,
        artifacts: result.artifacts,
      });
    } else if (result?.status === 'skipped') {
      await finalizeJob(job, {
        jobId: job.job_id,
        status: 'skipped',
        code: result.code || 'below_minimum_duration',
        message: result.message || 'Sessão abaixo da duração mínima.',
      });
    } else {
      await finalizeJob(job, {
        jobId: job.job_id,
        status: 'failed',
        code: result?.code || 'worker_error',
        message: result?.message || 'Falha no processamento da sessão.',
      });
    }
  }

  async function recover() {
    await db.query(
      `UPDATE pia_server.travelrpg_jobs
       SET status = 'queued', updated_at = now()
       WHERE status = 'processing'`,
    );
  }

  async function tickJobs() {
    if (jobsPromise) {
      jobsPending = true;
      return jobsPromise;
    }
    jobsPromise = (async () => {
      try {
        do {
          jobsPending = false;
          const currentMs = now();
          const { rows: jobs } = await db.query(
            `SELECT * FROM pia_server.travelrpg_jobs
             WHERE status IN ('queued', 'processing')
             ORDER BY created_at ASC`,
          );
          for (const job of jobs) {
            const waitUntil = retryState.get(job.job_id)?.nextAt || 0;
            if (waitUntil > currentMs) continue;
            if (await busy()) break;
            try {
              await exclusive(() => processJob(job));
            } catch (error) {
              console.error('Falha ao processar job TravelRPG:', job.job_id, error?.message || error);
            }
          }
        } while (jobsPending);
      } catch (error) {
        console.error('Falha na fila de jobs TravelRPG:', error?.message || error);
      } finally {
        jobsPromise = null;
      }
    })();
    return jobsPromise;
  }

  async function tickCallbacks() {
    if (callbacksPromise) {
      callbacksPending = true;
      return callbacksPromise;
    }
    callbacksPromise = (async () => {
      try {
        do {
          callbacksPending = false;
          const { rows: pendingCallbacks } = await db.query(
            `SELECT job_id, callback_url, final_payload, callback_attempts, callback_expires_at
             FROM pia_server.travelrpg_jobs
             WHERE callback_status = 'pending' AND callback_next_at <= $1
             ORDER BY callback_next_at ASC`,
            [new Date(now())],
          );
          for (const cbJob of pendingCallbacks) {
            try {
              await attemptPendingCallback(cbJob);
            } catch (error) {
              console.error('Falha ao reenviar callback TravelRPG:', cbJob.job_id, error?.message || error);
            }
          }
        } while (callbacksPending);
      } catch (error) {
        console.error('Falha na fila de callbacks TravelRPG:', error?.message || error);
      } finally {
        callbacksPromise = null;
      }
    })();
    return callbacksPromise;
  }

  async function tick() {
    await Promise.all([tickJobs(), tickCallbacks()]);
  }

  function kick() {
    void tickJobs();
  }

  async function handleS2s(req, res, url, { origin } = {}) {
    const path = url.pathname;
    if (path !== '/s2s/travelrpg' && !path.startsWith('/s2s/travelrpg/')) return false;

    if (!travelrpgConfigured()) {
      sendJson(res, 503, { error: 'Integração com TravelRPG não configurada.' });
      return true;
    }

    let rawBuf;
    try {
      rawBuf = await readRawS2sBody(req);
    } catch (error) {
      sendJson(res, error.status || 400, { error: error.message });
      return true;
    }

    const okSig = verifyTravelRpgSignature({
      method: req.method,
      pathAndQuery: url.pathname + url.search,
      rawBodyBuf: rawBuf,
      timestampHeader: req.headers['x-travelrpg-timestamp'],
      signatureHeader: req.headers['x-travelrpg-signature'],
      secret: s2sSecret(),
      nowSec: Math.floor(now() / 1000),
    });
    if (!okSig) {
      sendJson(res, 401, { error: 'Assinatura inválida.' });
      return true;
    }

    if (req.method === 'POST' && path === '/s2s/travelrpg/link/start') {
      const data = parseJsonObject(rawBuf);
      if (!data || !validString(data.travelrpgUserId, 128) || !validString(data.travelUserHint, 128) || !validString(data.state, 256)) {
        sendJson(res, 400, { error: 'Parâmetros inválidos.' });
        return true;
      }
      const token = randomBytes(32).toString('base64url');
      const { rows: [inserted] } = await db.query(
        `INSERT INTO pia_server.travelrpg_link_requests (digest, travelrpg_user_id, travel_user_hint, state, expires)
         VALUES ($1, $2, $3, $4, clock_timestamp() + interval '10 minutes')
         RETURNING expires`,
        [hash(token), data.travelrpgUserId.trim(), data.travelUserHint.trim(), data.state],
      );
      sendJson(res, 200, {
        authorizeUrl: `${origin}/integrations/travelrpg/authorize/${token}`,
        expiresAt: new Date(inserted.expires).toISOString(),
      });
      return true;
    }

    if (req.method === 'POST' && path === '/s2s/travelrpg/token') {
      const data = parseJsonObject(rawBuf);
      if (!data || !TOKEN_RE.test(data.code || '') || !validString(data.travelrpgUserId, 128)) {
        sendJson(res, 400, { error: 'Código ou usuário inválido.' });
        return true;
      }
      const travelrpgUserId = data.travelrpgUserId.trim();
      const client = await db.connect();
      try {
        await client.query('BEGIN');
        const { rows: [reqRow] } = await client.query(
          `SELECT * FROM pia_server.travelrpg_link_requests
           WHERE code_digest = $1 FOR UPDATE`,
          [hash(data.code)],
        );
        if (!reqRow || reqRow.used_at || !reqRow.account_id || new Date(reqRow.code_expires).getTime() <= now() ||
            reqRow.travelrpg_user_id !== travelrpgUserId) {
          await client.query('ROLLBACK');
          sendJson(res, 400, { error: 'Código inválido, expirado ou já utilizado.' });
          return true;
        }
        await client.query(
          `UPDATE pia_server.travelrpg_link_requests SET used_at = clock_timestamp() WHERE digest = $1`,
          [reqRow.digest],
        );
        await client.query(
          `UPDATE pia_server.travelrpg_links
           SET revoked_at = clock_timestamp(), enabled = false
           WHERE (account_id = $1 OR travelrpg_user_id = $2) AND revoked_at IS NULL`,
          [reqRow.account_id, travelrpgUserId],
        );
        const linkId = randomUUID();
        const { rows: [link] } = await client.query(
          `INSERT INTO pia_server.travelrpg_links (id, account_id, travelrpg_user_id, travel_user_hint, enabled)
           VALUES ($1, $2, $3, $4, true)
           RETURNING *`,
          [linkId, reqRow.account_id, travelrpgUserId, reqRow.travel_user_hint],
        );
        const { rows: [account] } = await client.query(
          `SELECT id, email, pro, server_processing FROM pia_server.accounts WHERE id = $1`,
          [reqRow.account_id],
        );
        await client.query('COMMIT');
        const eligibility = computeEligibility(account, link, { workerReady: isWorkerReady() });
        sendJson(res, 200, {
          linkId: link.id,
          piaAccountId: String(account.id),
          piaEmailMasked: maskEmail(account.email),
          pro: eligibility.pro,
          serverProcessing: eligibility.serverProcessing,
          piaEnabled: Boolean(link.enabled),
          workerReady: eligibility.workerReady,
          eligible: eligibility.eligible,
          reason: eligibility.reason,
          linkedAt: new Date(link.linked_at).toISOString(),
        });
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
      return true;
    }

    if (req.method === 'POST' && path === '/s2s/travelrpg/unlink') {
      const data = parseJsonObject(rawBuf);
      if (!data || !UUID_RE.test(data.linkId || '') || !validString(data.travelrpgUserId, 128)) {
        sendJson(res, 400, { error: 'Parâmetros inválidos.' });
        return true;
      }
      const { rows: [link] } = await db.query(
        `SELECT id, travelrpg_user_id, revoked_at FROM pia_server.travelrpg_links WHERE id = $1`,
        [data.linkId],
      );
      if (!link) {
        sendJson(res, 404, { error: 'Vínculo não encontrado.' });
        return true;
      }
      if (link.travelrpg_user_id !== data.travelrpgUserId.trim()) {
        sendJson(res, 403, { error: 'Vínculo não pertence a este usuário.' });
        return true;
      }
      if (!link.revoked_at) {
        await db.query(
          `UPDATE pia_server.travelrpg_links SET revoked_at = now(), enabled = false WHERE id = $1`,
          [link.id],
        );
      }
      sendJson(res, 200, { ok: true });
      return true;
    }

    if (req.method === 'GET' && path === '/s2s/travelrpg/status') {
      const linkId = url.searchParams.get('linkId') || '';
      const travelrpgUserId = url.searchParams.get('travelrpgUserId') || '';
      if (!UUID_RE.test(linkId) || !validString(travelrpgUserId, 128)) {
        sendJson(res, 400, { error: 'Parâmetros inválidos.' });
        return true;
      }
      const { rows: [row] } = await db.query(
        `SELECT l.id, l.travelrpg_user_id, l.enabled, l.revoked_at, a.id AS account_id, a.email, a.pro, a.server_processing
         FROM pia_server.travelrpg_links l
         JOIN pia_server.accounts a ON a.id = l.account_id
         WHERE l.id = $1`,
        [linkId],
      );
      if (!row || row.travelrpg_user_id !== travelrpgUserId.trim()) {
        sendJson(res, 200, { linked: false, eligible: false, reason: 'not_linked' });
        return true;
      }
      const eligibility = computeEligibility(
        { pro: row.pro, server_processing: row.server_processing },
        { enabled: row.enabled, revoked_at: row.revoked_at },
        { workerReady: isWorkerReady() },
      );
      if (!eligibility.linked) {
        sendJson(res, 200, { linked: false, linkId: row.id, eligible: false, reason: eligibility.reason });
        return true;
      }
      sendJson(res, 200, {
        linked: true,
        linkId: row.id,
        piaAccountId: String(row.account_id),
        piaEmailMasked: maskEmail(row.email),
        pro: eligibility.pro,
        serverProcessing: eligibility.serverProcessing,
        piaEnabled: Boolean(row.enabled),
        workerReady: eligibility.workerReady,
        eligible: eligibility.eligible,
        reason: eligibility.reason,
      });
      return true;
    }

    if (req.method === 'POST' && path === '/s2s/travelrpg/jobs') {
      const data = parseJsonObject(rawBuf);
      const validationError = data ? validateJobSubmission(data) : 'JSON inválido.';
      if (validationError) {
        sendJson(res, 400, { error: validationError, code: 'invalid_input' });
        return true;
      }
      const travelrpgUserId = data.travelrpgUserId.trim();
      const { rows: [existing] } = await db.query(
        `SELECT job_id, link_id, travelrpg_user_id, status FROM pia_server.travelrpg_jobs WHERE job_id = $1`,
        [data.jobId],
      );
      if (existing) {
        if (existing.link_id !== data.linkId || existing.travelrpg_user_id !== travelrpgUserId) {
          sendJson(res, 403, { error: 'Job pertence a outro vínculo.' });
          return true;
        }
        sendJson(res, 202, { jobId: existing.job_id, status: existing.status });
        return true;
      }

      const { rows: [link] } = await db.query(
        `SELECT l.id, l.travelrpg_user_id, l.enabled, l.revoked_at, a.id AS account_id, a.pro, a.server_processing
         FROM pia_server.travelrpg_links l
         JOIN pia_server.accounts a ON a.id = l.account_id
         WHERE l.id = $1`,
        [data.linkId],
      );
      if (!link || link.travelrpg_user_id !== travelrpgUserId) {
        sendJson(res, 403, { error: 'Vínculo inválido.', reason: 'not_linked' });
        return true;
      }
      const eligibility = computeEligibility(
        { pro: link.pro, server_processing: link.server_processing },
        { enabled: link.enabled, revoked_at: link.revoked_at },
        { workerReady: isWorkerReady() },
      );
      if (!eligibility.eligible) {
        sendJson(res, 403, { error: 'Conta inelegível para processamento.', reason: eligibility.reason });
        return true;
      }

      const sealedUrls = seal(JSON.stringify({
        archiveUrl: data.input.archiveUrl,
        uploadUrls: data.output.uploadUrls,
      }));
      const transcribe = data.output?.transcribe === undefined ? true : data.output.transcribe;
      const requestPayload = {
        room: data.room,
        session: data.session,
        input: {
          format: data.input.format,
          archiveName: data.input.archiveName,
          metadata: data.input.metadata,
        },
        output: {
          transcribe,
        },
      };
      const { rowCount } = await db.query(
        `INSERT INTO pia_server.travelrpg_jobs
         (job_id, link_id, account_id, travelrpg_user_id, status, request_payload, sealed_urls, callback_url)
         VALUES ($1, $2, $3, $4, 'queued', $5, $6, $7)
         ON CONFLICT (job_id) DO NOTHING`,
        [data.jobId, link.id, link.account_id, travelrpgUserId, JSON.stringify(requestPayload), sealedUrls, data.output.callbackUrl],
      );
      if (rowCount === 0) {
        const { rows: [concurrent] } = await db.query(
          `SELECT job_id, link_id, travelrpg_user_id, status FROM pia_server.travelrpg_jobs WHERE job_id = $1`,
          [data.jobId],
        );
        if (concurrent.link_id !== data.linkId || concurrent.travelrpg_user_id !== travelrpgUserId) {
          sendJson(res, 403, { error: 'Job pertence a outro vínculo.' });
          return true;
        }
        sendJson(res, 202, { jobId: concurrent.job_id, status: concurrent.status });
        return true;
      }
      kick();
      sendJson(res, 202, { jobId: data.jobId, status: 'queued' });
      return true;
    }

    const jobMatch = /^\/s2s\/travelrpg\/jobs\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.exec(path);
    if (req.method === 'GET' && jobMatch) {
      const jobId = jobMatch[1];
      const { rows: [job] } = await db.query(
        `SELECT job_id, status, progress_payload, final_payload FROM pia_server.travelrpg_jobs WHERE job_id = $1`,
        [jobId],
      );
      if (!job) {
        sendJson(res, 404, { error: 'Job não encontrado.' });
        return true;
      }
      if (job.status === 'queued') {
        sendJson(res, 200, { jobId: job.job_id, status: 'queued' });
        return true;
      }
      if (job.status === 'processing') {
        sendJson(res, 200, job.progress_payload || { jobId: job.job_id, status: 'processing' });
        return true;
      }
      sendJson(res, 200, job.final_payload);
      return true;
    }

    sendJson(res, 404, { error: 'Rota não encontrada.' });
    return true;
  }

  return {
    handleS2s,
    recover,
    tick,
    kick,
  };
}
