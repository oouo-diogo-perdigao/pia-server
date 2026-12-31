import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync, writeFileSync, chmodSync } from 'node:fs';
import { createServer as createHttpsServer } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';

process.env.PIA_ENCRYPTION_KEY ||= '11'.repeat(32);
process.env.PIA_ADMIN_EMAIL ||= 'admin@example.invalid';

const { migrate, pool } = await import('../src/db.js');
const { callWorker } = await import('../src/legacy_sessions.js');
const {
  approve,
  createTravelRpgService,
  deny,
  getIntegrationStatus,
  isTravelRpgWorkerReady,
  linkRequest,
  setIntegrationEnabled,
  signTravelRpgHeaders,
  unlinkIntegration,
} = await import('../src/travelrpg.js');

const SECRET = 'test-s2s-secret-0055';
const PUBLIC_URL = 'https://be.travelrpg.example';
const CALLBACK_URL = 'https://fe.travelrpg.example/integrations/pia';
const PIA_ORIGIN = 'https://pia.travelrpg.example';

function setTravelRpgEnv(enabled = true) {
  if (enabled) {
    process.env.PIA_TRAVELRPG_S2S_SECRET = SECRET;
    process.env.PIA_TRAVELRPG_PUBLIC_URL = PUBLIC_URL;
    process.env.PIA_TRAVELRPG_CALLBACK_URL = CALLBACK_URL;
  } else {
    delete process.env.PIA_TRAVELRPG_S2S_SECRET;
    delete process.env.PIA_TRAVELRPG_PUBLIC_URL;
    delete process.env.PIA_TRAVELRPG_CALLBACK_URL;
  }
}

async function setupDb(t) {
  const db = new PGlite();
  const query = async (sql, args) => {
    if (args) {
      const r = await db.query(sql, args);
      return { ...r, rowCount: r.affectedRows ?? r.rows.length };
    }
    const r = await db.exec(sql);
    const last = r.at(-1) || { rows: [], affectedRows: 0 };
    return { ...last, rowCount: last.affectedRows ?? last.rows.length };
  };
  t.mock.method(pool, 'query', query);
  t.mock.method(pool, 'connect', async () => ({
    query,
    release() {},
  }));
  await migrate();
  const { rows: [account] } = await pool.query(
    `INSERT INTO pia_server.accounts (email, pro, server_processing)
     VALUES ('narrator@example.com', true, true)
     RETURNING *`,
  );
  return { db, account };
}

function mockRes() {
  let statusCode = 0;
  let headers = {};
  let raw = '';
  return {
    writeHead(status, hdrs) {
      statusCode = status;
      headers = hdrs || {};
    },
    end(chunk = '') {
      raw += chunk;
    },
    get status() { return statusCode; },
    get headers() { return headers; },
    json() { return JSON.parse(raw); },
  };
}

async function callS2s(service, method, pathAndQuery, bodyObj, { nowSec, secret = SECRET, headers: extraHeaders = {} } = {}) {
  const bodyBuf = bodyObj === undefined ? Buffer.alloc(0) : Buffer.from(JSON.stringify(bodyObj), 'utf8');
  const req = new PassThrough();
  req.method = method;
  req.url = pathAndQuery;
  const sigHeaders = signTravelRpgHeaders(method, pathAndQuery, bodyBuf, secret, nowSec);
  req.headers = {
    'content-type': 'application/json',
    ...Object.fromEntries(Object.entries(sigHeaders).map(([k, v]) => [k.toLowerCase(), v])),
    ...extraHeaders,
  };
  req.end(bodyBuf);
  const res = mockRes();
  const handled = await service.handleS2s(req, res, new URL(pathAndQuery, PIA_ORIGIN), { origin: PIA_ORIGIN });
  assert.equal(handled, true);
  return res;
}

function sampleJobPayload(jobId, linkId, travelrpgUserId = '42') {
  return {
    jobId,
    linkId,
    travelrpgUserId,
    room: { id: randomUUID(), name: 'Crônicas de Eldoria', game: 'D&D 5e' },
    session: {
      title: '',
      startedAt: '2026-12-31T00:00:00.000Z',
      endedAt: '2026-12-31T01:00:00.000Z',
      durationSeconds: 3600,
      narrator: { userId: '42', nick: 'Diogo' },
      season: 1,
      episode: 5,
      previousTitles: ['O Pacto da Névoa'],
      minimumSessionSeconds: 10,
      language: 'pt-BR',
    },
    input: {
      format: 'zip',
      archiveUrl: 'https://r2.example.invalid/signed-archive?token=secret-get',
      archiveName: 'eldoria-5.zip',
      metadata: {
        source: 'travelrpg-voice',
        tracks: ['42'],
        usernames: { 42: 'Diogo' },
        members: { 42: { role: 'narrator', character: 'Mestre' } },
        trackFiles: [{ participantId: '42', username: 'Diogo', role: 'narrator', character: 'Mestre', filename: '42.webm', offsetMs: 0 }],
      },
    },
    output: {
      uploadUrls: {
        mp3: 'https://r2.example.invalid/put/mp3?sig=secret',
        vtt: 'https://r2.example.invalid/put/vtt?sig=secret',
        srt: 'https://r2.example.invalid/put/srt?sig=secret',
        txt: 'https://r2.example.invalid/put/txt?sig=secret',
        resumoJson: 'https://r2.example.invalid/put/resumo?sig=secret',
        transcriptJson: 'https://r2.example.invalid/put/tjson?sig=secret',
        transcriptHtml: 'https://r2.example.invalid/put/thtml?sig=secret',
      },
      callbackUrl: `${PUBLIC_URL}/v1/api/pia/jobs/${jobId}/callback`,
    },
  };
}

async function createLinkedAccount(service, account, travelrpgUserId = '42', travelUserHint = 'Mestre', { nowSec } = {}) {
  const startRes = await callS2s(service, 'POST', '/s2s/travelrpg/link/start', {
    travelrpgUserId,
    travelUserHint,
    state: 'st-123',
  }, { nowSec });
  assert.equal(startRes.status, 200);
  const { authorizeUrl } = startRes.json();
  const token = authorizeUrl.split('/').pop();
  const reqInfo = await linkRequest(token);
  assert.equal(reqInfo.travelUserHint, travelUserHint);
  const returnUrl = await approve(token, account);
  const parsedReturn = new URL(returnUrl);
  const code = parsedReturn.searchParams.get('code');
  assert.equal(parsedReturn.searchParams.get('state'), 'st-123');
  const tokenRes = await callS2s(service, 'POST', '/s2s/travelrpg/token', { code, travelrpgUserId }, { nowSec });
  assert.equal(tokenRes.status, 200);
  return { token, code, link: tokenRes.json() };
}

test('S2S retorna 503 quando envs TravelRPG não estão configuradas', async (t) => {
  await setupDb(t);
  setTravelRpgEnv(false);
  const service = createTravelRpgService({ workerReady: () => true });
  const res = await callS2s(service, 'GET', '/s2s/travelrpg/status?linkId=00000000-0000-0000-0000-000000000000&travelrpgUserId=42');
  assert.equal(res.status, 503);
});

test('S2S recusa HMAC inválido, expirado ou de outro segredo', async (t) => {
  await setupDb(t);
  setTravelRpgEnv(true);
  const nowMs = 1_700_000_000_000;
  const service = createTravelRpgService({ workerReady: () => true, now: () => nowMs });

  const badSig = await callS2s(service, 'POST', '/s2s/travelrpg/link/start',
    { travelrpgUserId: '42', travelUserHint: 'Mestre', state: 's1' },
    { nowSec: Math.floor(nowMs / 1000), secret: 'wrong-secret' });
  assert.equal(badSig.status, 401);

  const expired = await callS2s(service, 'POST', '/s2s/travelrpg/link/start',
    { travelrpgUserId: '42', travelUserHint: 'Mestre', state: 's1' },
    { nowSec: Math.floor(nowMs / 1000) - 301 });
  assert.equal(expired.status, 401);
});

test('vínculo: hash no banco, code de uso único preso ao travelrpgUserId e deny', async (t) => {
  const { account } = await setupDb(t);
  setTravelRpgEnv(true);
  const service = createTravelRpgService({ workerReady: () => true });

  const { token, code, link } = await createLinkedAccount(service, account, '42', 'Mestre');
  assert.equal(link.eligible, true);
  assert.equal(link.piaEmailMasked, 'n***@example.com');

  const { rows: reqRows } = await pool.query('SELECT digest, code_digest FROM pia_server.travelrpg_link_requests');
  assert.equal(reqRows.length, 1);
  assert.notEqual(reqRows[0].digest, token);
  assert.notEqual(reqRows[0].code_digest, code);

  // Code reuse is rejected
  const reuseRes = await callS2s(service, 'POST', '/s2s/travelrpg/token', { code, travelrpgUserId: '42' });
  assert.equal(reuseRes.status, 400);

  // Code bound to another travelrpgUserId is rejected
  const start2 = await callS2s(service, 'POST', '/s2s/travelrpg/link/start', {
    travelrpgUserId: '42', travelUserHint: 'Mestre', state: 's2',
  });
  const token2 = start2.json().authorizeUrl.split('/').pop();
  const code2 = new URL(await approve(token2, account)).searchParams.get('code');
  const wrongUserRes = await callS2s(service, 'POST', '/s2s/travelrpg/token', { code: code2, travelrpgUserId: '999' });
  assert.equal(wrongUserRes.status, 400);

  // Deny returns access_denied and invalidates token
  const start3 = await callS2s(service, 'POST', '/s2s/travelrpg/link/start', {
    travelrpgUserId: '42', travelUserHint: 'Mestre', state: 's3',
  });
  const token3 = start3.json().authorizeUrl.split('/').pop();
  const denyUrl = new URL(await deny(token3));
  assert.equal(denyUrl.searchParams.get('error'), 'access_denied');
  assert.equal(denyUrl.searchParams.get('state'), 's3');
  await assert.rejects(() => linkRequest(token3));
});

test('elegibilidade cobre todos os reasons e isolamento entre usuários (sem object_storage)', async (t) => {
  const { account } = await setupDb(t);
  setTravelRpgEnv(true);
  let workerReadyFlag = true;
  const service = createTravelRpgService({ workerReady: () => workerReadyFlag });

  // not_linked
  const notLinked = await getIntegrationStatus(account, { workerReady: true });
  assert.equal(notLinked.linked, false);
  assert.equal(notLinked.reason, 'not_linked');

  const { link } = await createLinkedAccount(service, account, '42', 'Mestre');

  // status S2S com outro travelrpgUserId -> not_linked
  const otherStatus = await callS2s(service, 'GET', `/s2s/travelrpg/status?linkId=${link.linkId}&travelrpgUserId=999`);
  assert.equal(otherStatus.status, 200);
  assert.equal(otherStatus.json().reason, 'not_linked');

  // conta sem pro e sem server_processing continua elegível (apenas informativo)
  await pool.query('UPDATE pia_server.accounts SET pro = false, server_processing = false WHERE id = $1', [account.id]);
  let st = await callS2s(service, 'GET', `/s2s/travelrpg/status?linkId=${link.linkId}&travelrpgUserId=42`);
  assert.equal(st.json().eligible, true);
  assert.equal(st.json().reason, null);
  assert.equal(st.json().pro, false);
  assert.equal(st.json().serverProcessing, false);

  await pool.query('UPDATE pia_server.accounts SET pro = true, server_processing = false WHERE id = $1', [account.id]);
  st = await callS2s(service, 'GET', `/s2s/travelrpg/status?linkId=${link.linkId}&travelrpgUserId=42`);
  assert.equal(st.json().eligible, true);
  assert.equal(st.json().reason, null);
  assert.equal(st.json().pro, true);
  assert.equal(st.json().serverProcessing, false);

  // integration_disabled_in_pia
  await pool.query('UPDATE pia_server.accounts SET server_processing = true WHERE id = $1', [account.id]);
  await setIntegrationEnabled(account, false, { workerReady: true });
  st = await callS2s(service, 'GET', `/s2s/travelrpg/status?linkId=${link.linkId}&travelrpgUserId=42`);
  assert.equal(st.json().reason, 'integration_disabled_in_pia');

  // worker_unavailable
  await setIntegrationEnabled(account, true, { workerReady: true });
  workerReadyFlag = false;
  st = await callS2s(service, 'GET', `/s2s/travelrpg/status?linkId=${link.linkId}&travelrpgUserId=42`);
  assert.equal(st.json().reason, 'worker_unavailable');

  // eligible
  workerReadyFlag = true;
  st = await callS2s(service, 'GET', `/s2s/travelrpg/status?linkId=${link.linkId}&travelrpgUserId=42`);
  assert.equal(st.json().eligible, true);
  assert.equal(st.json().reason, null);

  // unlink por outro usuário é recusado
  const badUnlink = await callS2s(service, 'POST', '/s2s/travelrpg/unlink', { linkId: link.linkId, travelrpgUserId: '999' });
  assert.equal(badUnlink.status, 403);

  // link_revoked após unlink
  await unlinkIntegration(account);
  st = await callS2s(service, 'GET', `/s2s/travelrpg/status?linkId=${link.linkId}&travelrpgUserId=42`);
  assert.equal(st.json().linked, false);
  assert.equal(st.json().reason, 'link_revoked');
});

test('runner: completed, skipped, failed, idempotência, sigilo de URLs, retomada e reenvio de callback', async (t) => {
  const { account } = await setupDb(t);
  setTravelRpgEnv(true);
  process.env.PIA_PODCAST_APP_CONTEXT = JSON.stringify({ url: 'https://worker.invalid', token: 'tok', model: 'm', max_upload_bytes: 100 });
  const workRoot = mkdtempSync(join(tmpdir(), 'pia-trpg-test-'));
  t.after(() => {
    delete process.env.PIA_PODCAST_APP_CONTEXT;
    rmSync(workRoot, { recursive: true, force: true });
  });

  let nowMs = 1_700_000_000_000;
  let workerMode = 'completed';
  let callbackOk = false;
  let busyFlag = false;
  const callbacks = [];
  const cleared = [];

  const service = createTravelRpgService({
    workerReady: () => true,
    workRoot,
    now: () => nowMs,
    busy: async () => busyFlag,
    clearWorker: async (_acc, id) => { cleared.push(id); },
    downloadArchive: async (_url, dest) => {
      if (workerMode === 'download_fail') throw new Error('network error');
      const { writeFileSync } = await import('node:fs');
      writeFileSync(dest, 'fake-zip');
    },
    sendCallback: async (url, bodyBuf) => {
      const payload = JSON.parse(bodyBuf.toString('utf8'));
      callbacks.push({ url, payload });
      return callbackOk;
    },
    call: async (action, payload, { onProgress }) => {
      assert.equal(action, 'prepare');
      assert.equal(payload.travelrpg.uploadUrls.mp3, 'https://r2.example.invalid/put/mp3?sig=secret');
      await onProgress({ stage: 'Transcrever', index: 4, phase: 'transcribe', percent: 50 });
      if (workerMode === 'busy_once') {
        workerMode = 'completed';
        throw Object.assign(new Error('Ocupado'), { worker: 'busy' });
      }
      if (workerMode === 'throw') throw new Error('boom');
      if (workerMode === 'skipped') {
        return { status: 'skipped', recordingId: payload.recordingId, code: 'below_minimum_duration', message: 'Curta.' };
      }
      return {
        status: 'completed',
        recordingId: payload.recordingId,
        episode: { title: 'A Ponte', suggestions: ['A Ponte'], summaryQuick: 'q', summaryFull: 'f', campaign: 'C', season: 1, episode: 5, durationSeconds: 120, participants: [] },
        artifacts: { mp3: { uploaded: true, bytes: 10, contentType: 'audio/mpeg', sha256: 'aa' } },
      };
    },
  });

  const { link } = await createLinkedAccount(service, account, '42', 'Mestre', { nowSec: Math.floor(nowMs / 1000) });

  // 1) Idempotência e isolamento de vínculo (com busyFlag = true antes do POST para testar espera)
  busyFlag = true;
  const jobId1 = randomUUID();
  const body1 = sampleJobPayload(jobId1, link.linkId, '42');
  const sub1 = await callS2s(service, 'POST', '/s2s/travelrpg/jobs', body1, { nowSec: Math.floor(nowMs / 1000) });
  assert.equal(sub1.status, 202);
  const dupSame = await callS2s(service, 'POST', '/s2s/travelrpg/jobs', body1, { nowSec: Math.floor(nowMs / 1000) });
  assert.equal(dupSame.status, 202);
  const dupOther = await callS2s(service, 'POST', '/s2s/travelrpg/jobs', sampleJobPayload(jobId1, link.linkId, '999'), { nowSec: Math.floor(nowMs / 1000) });
  assert.equal(dupOther.status, 403);

  // Espera hasActiveRecording (busyFlag = true) sem processar
  await service.tick();
  let get1 = await callS2s(service, 'GET', `/s2s/travelrpg/jobs/${jobId1}`, undefined, { nowSec: Math.floor(nowMs / 1000) });
  assert.equal(get1.json().status, 'queued');

  // Worker ocupado na primeira tentativa -> volta para queued, conclui após espera
  busyFlag = false;
  workerMode = 'busy_once';
  await service.tick();
  get1 = await callS2s(service, 'GET', `/s2s/travelrpg/jobs/${jobId1}`, undefined, { nowSec: Math.floor(nowMs / 1000) });
  assert.equal(get1.json().status, 'queued');

  nowMs += 20_000;
  await service.tick();
  get1 = await callS2s(service, 'GET', `/s2s/travelrpg/jobs/${jobId1}`, undefined, { nowSec: Math.floor(nowMs / 1000) });
  assert.equal(get1.json().status, 'completed');
  assert.equal(existsSync(join(workRoot, jobId1)), false);
  assert.ok(cleared.includes(jobId1));

  // sealed_urls apagada e URLs ausentes do banco/saída
  const { rows: [jobRow1] } = await pool.query('SELECT sealed_urls, callback_status, callback_attempts, request_payload FROM pia_server.travelrpg_jobs WHERE job_id = $1', [jobId1]);
  assert.equal(jobRow1.sealed_urls, null);
  assert.equal(jobRow1.callback_status, 'pending');
  assert.equal(jobRow1.callback_attempts, 1);
  assert.equal(JSON.stringify(jobRow1.request_payload).includes('secret'), false);

  // Reenvio do callback final: só entrega quando callbackOk = true (e não reenvia processing)
  const countBefore = callbacks.length;
  callbackOk = true;
  nowMs += 35_000;
  await service.tick();
  assert.equal(callbacks.length, countBefore + 1);
  assert.equal(callbacks.at(-1).payload.status, 'completed');
  const { rows: [deliveredRow] } = await pool.query('SELECT callback_status FROM pia_server.travelrpg_jobs WHERE job_id = $1', [jobId1]);
  assert.equal(deliveredRow.callback_status, 'delivered');

  // 2) Skipped
  const jobId2 = randomUUID();
  workerMode = 'skipped';
  await callS2s(service, 'POST', '/s2s/travelrpg/jobs', sampleJobPayload(jobId2, link.linkId, '42'), { nowSec: Math.floor(nowMs / 1000) });
  await service.tick();
  const get2 = await callS2s(service, 'GET', `/s2s/travelrpg/jobs/${jobId2}`, undefined, { nowSec: Math.floor(nowMs / 1000) });
  assert.equal(get2.json().status, 'skipped');
  assert.equal(get2.json().code, 'below_minimum_duration');

  // 3) Failed (worker_error) + recover() após reinício em processing
  const jobId3 = randomUUID();
  workerMode = 'throw';
  await callS2s(service, 'POST', '/s2s/travelrpg/jobs', sampleJobPayload(jobId3, link.linkId, '42'), { nowSec: Math.floor(nowMs / 1000) });
  await pool.query("UPDATE pia_server.travelrpg_jobs SET status = 'processing' WHERE job_id = $1", [jobId3]);
  await service.recover();
  await service.tick();
  const get3 = await callS2s(service, 'GET', `/s2s/travelrpg/jobs/${jobId3}`, undefined, { nowSec: Math.floor(nowMs / 1000) });
  assert.equal(get3.json().status, 'failed');
  assert.equal(get3.json().code, 'worker_error');
});

test('isTravelRpgWorkerReady exige https e certificado TLS legível; 503 não tira elegibilidade', async (t) => {
  const { account } = await setupDb(t);
  setTravelRpgEnv(true);
  const dir = mkdtempSync(join(tmpdir(), 'pia-trpg-cert-'));
  const certPath = join(dir, 'tls.crt');
  t.after(() => {
    try { chmodSync(certPath, 0o600); } catch {}
    rmSync(dir, { recursive: true, force: true });
  });

  const httpsCtx = JSON.stringify({ url: 'https://worker.invalid', token: 'tok', model: 'm', max_upload_bytes: 100 });
  const httpCtx = JSON.stringify({ url: 'http://worker.invalid', token: 'tok', model: 'm', max_upload_bytes: 100 });

  // Certificado ausente -> worker_unavailable
  assert.equal(isTravelRpgWorkerReady({ baseReady: true, appContextRaw: httpsCtx, certPath }), false);

  // URL http -> worker_unavailable
  writeFileSync(certPath, 'CERT');
  assert.equal(isTravelRpgWorkerReady({ baseReady: true, appContextRaw: httpCtx, certPath }), false);

  // Certificado legível e https -> ready
  assert.equal(isTravelRpgWorkerReady({ baseReady: true, appContextRaw: httpsCtx, certPath }), true);

  // Certificado ilegível -> worker_unavailable (exceto se rodando como root)
  if (process.getuid?.() !== 0) {
    chmodSync(certPath, 0o000);
    assert.equal(isTravelRpgWorkerReady({ baseReady: true, appContextRaw: httpsCtx, certPath }), false);
    chmodSync(certPath, 0o600);
  }

  // Worker ocupado (503 / busy) mantém conta elegível e job espera na fila
  const workRoot = mkdtempSync(join(tmpdir(), 'pia-trpg-503-'));
  t.after(() => rmSync(workRoot, { recursive: true, force: true }));
  let nowMs = 1_700_000_000_000;
  let attempts = 0;
  const service = createTravelRpgService({
    workerReady: () => isTravelRpgWorkerReady({ baseReady: true, appContextRaw: httpsCtx, certPath }),
    workRoot,
    now: () => nowMs,
    downloadArchive: async (_u, dest) => writeFileSync(dest, 'zip'),
    sendCallback: async () => true,
    call: async (_action, payload) => {
      attempts++;
      if (attempts === 1) throw Object.assign(new Error('Ocupado'), { worker: 'busy' });
      return {
        status: 'completed',
        recordingId: payload.recordingId,
        episode: { title: 'Ok', suggestions: ['Ok'], summaryQuick: 'q', summaryFull: 'f', campaign: 'C', season: 1, episode: 1, durationSeconds: 60, participants: [] },
        artifacts: {},
      };
    },
  });

  const { link } = await createLinkedAccount(service, account, '42', 'Mestre', { nowSec: Math.floor(nowMs / 1000) });
  const jobId = randomUUID();
  await callS2s(service, 'POST', '/s2s/travelrpg/jobs', sampleJobPayload(jobId, link.linkId, '42'), { nowSec: Math.floor(nowMs / 1000) });

  await service.tick();
  const statusRes = await callS2s(service, 'GET', `/s2s/travelrpg/status?linkId=${link.linkId}&travelrpgUserId=42`, undefined, { nowSec: Math.floor(nowMs / 1000) });
  assert.equal(statusRes.json().eligible, true);
  assert.equal(statusRes.json().reason, null);
  const jobQueued = await callS2s(service, 'GET', `/s2s/travelrpg/jobs/${jobId}`, undefined, { nowSec: Math.floor(nowMs / 1000) });
  assert.equal(jobQueued.json().status, 'queued');

  nowMs += 20_000;
  await service.tick();
  const jobDone = await callS2s(service, 'GET', `/s2s/travelrpg/jobs/${jobId}`, undefined, { nowSec: Math.floor(nowMs / 1000) });
  assert.equal(jobDone.json().status, 'completed');
});

test('callWorker com ZIP em HTTPS local (200, 503 sem corpo, queda no meio) e chamada sem ZIP', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'pia-https-worker-'));
  const keyPath = join(dir, 'key.pem');
  const certPath = join(dir, 'cert.pem');
  const zipPath = join(dir, 'session.zip');
  const zipBytes = Buffer.from('PK\x03\x04fake-zip-content-for-streaming');
  writeFileSync(zipPath, zipBytes);
  execFileSync('openssl', [
    'req', '-x509', '-newkey', 'rsa:2048', '-keyout', keyPath, '-out', certPath,
    '-days', '1', '-nodes', '-subj', '/CN=127.0.0.1',
    '-addext', 'subjectAltName=IP:127.0.0.1',
  ], { stdio: 'ignore' });

  let mode = '200';
  let sawExpect = null;
  let receivedBody = Buffer.alloc(0);

  const { readFileSync } = await import('node:fs');
  const server = createHttpsServer({ key: readFileSync(keyPath), cert: readFileSync(certPath) }, (req, res) => {
    sawExpect = req.headers.expect || null;
    receivedBody = Buffer.alloc(0);
    const chunks = [];
    req.on('data', (chunk) => {
      chunks.push(chunk);
      if (mode === 'drop') {
        req.socket.destroy();
      }
    });
    req.on('end', () => {
      receivedBody = Buffer.concat(chunks);
      res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
      res.write(JSON.stringify({ event: 'stage', stage: 'Mixar áudio', index: 2 }) + '\n');
      res.write(JSON.stringify({ event: 'progress', phase: 'transcribe', percent: 75 }) + '\n');
      res.write(JSON.stringify({ event: 'result', result: { status: 'completed', recordingId: 'r1', episode: {}, artifacts: {} } }) + '\n');
      res.end();
    });
  });

  server.on('checkContinue', (req, res) => {
    sawExpect = req.headers.expect || null;
    if (mode === '503') {
      receivedBody = Buffer.alloc(0);
      res.writeHead(503);
      res.end();
      return;
    }
    res.writeContinue();
    server.emit('request', req, res);
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const prevCtx = process.env.PIA_PODCAST_APP_CONTEXT;
  process.env.PIA_PODCAST_APP_CONTEXT = JSON.stringify({
    url: `https://127.0.0.1:${port}`,
    token: 'tok-test',
    model: 'm',
    max_upload_bytes: 1000,
  });

  t.after(async () => {
    if (prevCtx === undefined) delete process.env.PIA_PODCAST_APP_CONTEXT;
    else process.env.PIA_PODCAST_APP_CONTEXT = prevCtx;
    await new Promise((resolve) => server.close(resolve));
    rmSync(dir, { recursive: true, force: true });
  });

  // 1) 200 com ZIP + Expect: 100-continue + evento stage e progress
  mode = '200';
  const stages = [];
  const progresses = [];
  const res200 = await callWorker('prepare', { recordingId: 'r1', archive: 'session.zip' }, {
    archivePath: zipPath,
    caPath: certPath,
    onStage: (e) => stages.push(e),
    onProgress: (e) => progresses.push(e),
  });
  assert.equal(sawExpect, '100-continue');
  assert.equal(res200.status, 'completed');
  assert.equal(stages[0].stage, 'Mixar áudio');
  assert.equal(progresses[0].percent, 75);
  const nl = receivedBody.indexOf('\n');
  const jsonLen = Number(receivedBody.subarray(0, nl).toString('utf8'));
  const parsedMeta = JSON.parse(receivedBody.subarray(nl + 1, nl + 1 + jsonLen).toString('utf8'));
  assert.equal(parsedMeta.action, 'prepare');
  assert.deepEqual(receivedBody.subarray(nl + 1 + jsonLen), zipBytes);

  // 2) 503 antes de enviar o corpo
  mode = '503';
  await assert.rejects(
    () => callWorker('prepare', { recordingId: 'r2', archive: 'session.zip' }, { archivePath: zipPath, caPath: certPath }),
    (err) => err.worker === 'busy',
  );
  assert.equal(receivedBody.length, 0);

  // 3) Queda de conexão no meio
  mode = 'drop';
  await assert.rejects(
    () => callWorker('prepare', { recordingId: 'r3', archive: 'session.zip' }, { archivePath: zipPath, caPath: certPath }),
    (err) => err.worker === 'offline',
  );

  // 4) Chamada sem ZIP (como hoje, sem Expect: 100-continue)
  mode = '200';
  const resNoZip = await callWorker('separate', { audio: 'a.mp3' }, { caPath: certPath });
  assert.equal(sawExpect, null);
  assert.equal(resNoZip.status, 'completed');
});

test('runner: sem worker espera na fila; offline reaproveita ZIP e expira em 24h; backoff 15s..10min', async (t) => {
  const { account } = await setupDb(t);
  setTravelRpgEnv(true);
  process.env.PIA_PODCAST_APP_CONTEXT = JSON.stringify({ url: 'https://worker.invalid', token: 'tok', model: 'm', max_upload_bytes: 100 });
  const workRoot = mkdtempSync(join(tmpdir(), 'pia-trpg-offline-'));
  t.after(() => {
    delete process.env.PIA_PODCAST_APP_CONTEXT;
    rmSync(workRoot, { recursive: true, force: true });
  });

  let nowMs = 1_700_000_000_000;
  let ready = false;
  let downloads = 0;
  let cleanups = 0;
  let calls = 0;
  const service = createTravelRpgService({
    workerReady: () => ready,
    workRoot,
    now: () => nowMs,
    downloadArchive: async (_u, dest) => { downloads++; writeFileSync(dest, 'zip'); },
    clearWorker: async () => { cleanups++; },
    sendCallback: async () => true,
    call: async () => {
      calls++;
      throw Object.assign(new Error('offline'), { worker: 'offline' });
    },
  });

  const { link } = await createLinkedAccount(service, account, '42', 'Mestre', { nowSec: Math.floor(nowMs / 1000) });
  const jobId = randomUUID();
  ready = true;
  await callS2s(service, 'POST', '/s2s/travelrpg/jobs', sampleJobPayload(jobId, link.linkId, '42'), { nowSec: Math.floor(nowMs / 1000) });
  // Aguarda kick() terminar com ready=false antes do próximo passo
  ready = false;
  await service.tick();
  await pool.query('UPDATE pia_server.travelrpg_jobs SET created_at = $2 WHERE job_id = $1', [jobId, new Date(nowMs)]);

  // 1) Sem worker: espera na fila sem chamar callWorker nem processar localmente
  await service.tick();
  assert.equal(calls, 0);
  assert.equal(downloads, 0);

  // 2) Worker fica ready mas offline: baixa 1 vez, não limpa no meio, respeita backoff 15s -> 30s
  ready = true;
  nowMs += 20_000;
  await service.tick();
  assert.equal(downloads, 1);
  assert.equal(calls, 1);
  assert.equal(cleanups, 0);
  assert.equal(existsSync(join(workRoot, jobId, 'archive.zip')), true);

  // Antes dos 30s de backoff (dobrado de 15s) não tenta de novo
  nowMs += 20_000;
  await service.tick();
  assert.equal(calls, 1);

  // Após 30s tenta de novo sem baixar novamente
  nowMs += 11_000;
  await service.tick();
  assert.equal(downloads, 1);
  assert.equal(calls, 2);
  assert.equal(cleanups, 0);

  // Após 24h de created_at expira como failed / worker_error e limpa ZIP + remote
  nowMs += 24 * 3_600_000;
  await service.tick();
  const { rows: [row] } = await pool.query('SELECT status, final_payload, sealed_urls FROM pia_server.travelrpg_jobs WHERE job_id = $1', [jobId]);
  assert.equal(row.status, 'failed');
  assert.equal(row.final_payload.code, 'worker_error');
  assert.equal(row.sealed_urls, null);
  assert.equal(cleanups, 1);
  assert.equal(existsSync(join(workRoot, jobId)), false);
});

test('runner: processing nunca sai depois do final, etapas 7/8 mantêm summary e download tenta 3x', async (t) => {
  const { account } = await setupDb(t);
  setTravelRpgEnv(true);
  const workRoot = mkdtempSync(join(tmpdir(), 'pia-trpg-order-'));
  t.after(() => rmSync(workRoot, { recursive: true, force: true }));

  let nowMs = 1_700_000_000_000;
  const sent = [];
  let dlAttempts = 0;
  const service = createTravelRpgService({
    workerReady: () => true,
    workRoot,
    now: () => nowMs,
    downloadArchive: async (_u, dest) => {
      dlAttempts++;
      if (dlAttempts < 3) throw new Error('502');
      writeFileSync(dest, 'zip');
    },
    sendCallback: async (_u, bodyBuf) => {
      const p = JSON.parse(bodyBuf.toString('utf8'));
      if (p.status === 'processing' && p.percent > 0) {
        await new Promise((r) => setTimeout(r, 80));
      }
      sent.push({ status: p.status, phase: p.phase, percent: p.percent });
      return true;
    },
    call: async (_a, p, o) => {
      o.onStage({ stage: 'Resumo', index: 7 });
      o.onProgress({ stageIndex: 8, percent: 90 });
      return {
        status: 'completed',
        recordingId: p.recordingId,
        episode: { title: 'Ok', suggestions: ['Ok'], summaryQuick: 'q', summaryFull: 'f', campaign: 'C', season: 1, episode: 1, durationSeconds: 60, participants: [] },
        artifacts: {},
      };
    },
  });

  const { link } = await createLinkedAccount(service, account, '42', 'Mestre', { nowSec: Math.floor(nowMs / 1000) });
  const jobId = randomUUID();
  await callS2s(service, 'POST', '/s2s/travelrpg/jobs', sampleJobPayload(jobId, link.linkId, '42'), { nowSec: Math.floor(nowMs / 1000) });
  await service.tick();

  assert.equal(dlAttempts, 3);
  assert.equal(sent.at(-1).status, 'completed');
  assert.ok(sent.slice(0, -1).every((s) => s.status === 'processing'));
  const summaryStages = sent.filter((s) => s.status === 'processing' && s.percent > 0);
  assert.ok(summaryStages.every((s) => s.phase === 'summary'));
});

test('runner: falha no banco no tick e progresso não gera unhandledRejection; reenvio sai durante job longo; jobId concorrente é idempotente', async (t) => {
  const { account } = await setupDb(t);
  setTravelRpgEnv(true);
  const workRoot = mkdtempSync(join(tmpdir(), 'pia-trpg-resilience-'));
  t.after(() => rmSync(workRoot, { recursive: true, force: true }));

  const origQuery = pool.query.bind(pool);
  let breakDb = false;
  t.mock.method(pool, 'query', async (sql, args) => {
    if (breakDb) throw new Error('db fora');
    return origQuery(sql, args);
  });

  const unhandled = [];
  const onUnhandled = (err) => unhandled.push(err?.message || String(err));
  process.on('unhandledRejection', onUnhandled);
  t.after(() => process.off('unhandledRejection', onUnhandled));

  let nowMs = 1_700_000_000_000;
  let cbOk = false;
  let cbDeliveries = 0;
  const service = createTravelRpgService({
    workerReady: () => true,
    workRoot,
    now: () => nowMs,
    downloadArchive: async (_u, dest) => writeFileSync(dest, 'zip'),
    sendCallback: async (_u, bodyBuf) => {
      const p = JSON.parse(bodyBuf.toString('utf8'));
      if (p.status === 'completed') {
        cbDeliveries++;
        return cbOk;
      }
      return true;
    },
    call: async (_a, p, o) => {
      if (p.recordingId === jobId1) {
        breakDb = true;
        o.onProgress({ percent: 5 });
        await new Promise((r) => setTimeout(r, 40));
        breakDb = false;
      } else {
        await new Promise((r) => setTimeout(r, 300));
      }
      return {
        status: 'completed',
        recordingId: p.recordingId,
        episode: { title: 'Ok', suggestions: ['Ok'], summaryQuick: 'q', summaryFull: 'f', campaign: 'C', season: 1, episode: 1, durationSeconds: 60, participants: [] },
        artifacts: {},
      };
    },
  });

  const { link } = await createLinkedAccount(service, account, '42', 'Mestre', { nowSec: Math.floor(nowMs / 1000) });

  // Submissão concorrente com mesmo jobId não dá erro de chave duplicada
  const jobId1 = randomUUID();
  const payload1 = sampleJobPayload(jobId1, link.linkId, '42');
  const [rA, rB] = await Promise.all([
    callS2s(service, 'POST', '/s2s/travelrpg/jobs', payload1, { nowSec: Math.floor(nowMs / 1000) }),
    callS2s(service, 'POST', '/s2s/travelrpg/jobs', payload1, { nowSec: Math.floor(nowMs / 1000) }),
  ]);
  assert.equal(rA.status, 202);
  assert.equal(rB.status, 202);

  // callbackUrl http é recusada
  const badCb = sampleJobPayload(randomUUID(), link.linkId, '42');
  badCb.output.callbackUrl = 'http://be.travelrpg.example/cb';
  const badCbRes = await callS2s(service, 'POST', '/s2s/travelrpg/jobs', badCb, { nowSec: Math.floor(nowMs / 1000) });
  assert.equal(badCbRes.status, 400);

  // Executa jobId1 (quebra DB durante progresso -> sem unhandledRejection)
  await service.tick();
  assert.equal(unhandled.length, 0);

  // tick() com banco fora não rejeita
  breakDb = true;
  await service.tick();
  breakDb = false;
  assert.equal(unhandled.length, 0);

  // Reenvio de jobId1 sai mesmo enquanto jobId2 longo está rodando
  const before = cbDeliveries;
  cbOk = true;
  const jobId2 = randomUUID();
  await callS2s(service, 'POST', '/s2s/travelrpg/jobs', sampleJobPayload(jobId2, link.linkId, '42'), { nowSec: Math.floor(nowMs / 1000) });
  nowMs += 60_000;
  const longTick = service.tick();
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(cbDeliveries - before, 1);
  await longTick;
});

test('item 9: conta sem Pro aceita job; output.transcribe (validação, ausente=true, false até callback final e fases)', async (t) => {
  const { account } = await setupDb(t);
  setTravelRpgEnv(true);
  await pool.query('UPDATE pia_server.accounts SET pro = false, server_processing = false WHERE id = $1', [account.id]);

  const workRoot = mkdtempSync(join(tmpdir(), 'pia-trpg-transcribe-'));
  t.after(() => rmSync(workRoot, { recursive: true, force: true }));

  const workerCalls = [];
  const callbacks = [];
  const service = createTravelRpgService({
    workerReady: () => true,
    workRoot,
    downloadArchive: async (_u, dest) => writeFileSync(dest, 'zip'),
    sendCallback: async (_u, bodyBuf) => {
      callbacks.push(JSON.parse(bodyBuf.toString('utf8')));
      return true;
    },
    call: async (_a, p, o) => {
      workerCalls.push({ recordingId: p.recordingId, transcribe: p.travelrpg.transcribe, uploadKeys: Object.keys(p.travelrpg.uploadUrls) });
      if (p.travelrpg.transcribe === false) {
        const pause = () => new Promise((r) => setTimeout(r, 25));
        o.onStage({ stage: 'Extrair', index: 1 });
        o.onStage({ stage: 'Mixar', index: 2 });
        o.onStage({ stage: 'Compilar MP3', index: 3 });
        await pause();
        o.onProgress({ phase: 'transcribe', percent: 60 });
        await pause();
        o.onProgress({ phase: 'summary', percent: 80 });
        await pause();
        o.onStage({ stage: 'Finalizar MP3', index: 8 });
        await pause();
        return {
          status: 'completed',
          recordingId: p.recordingId,
          episode: {
            title: '',
            suggestions: [],
            summaryQuick: '',
            summaryFull: '',
            campaign: 'Crônicas de Eldoria',
            season: 1,
            episode: 5,
            durationSeconds: 120,
            participants: [],
          },
          artifacts: {
            mp3: { uploaded: true, bytes: 1024, contentType: 'audio/mpeg', sha256: 'abc' },
          },
        };
      }
      return {
        status: 'completed',
        recordingId: p.recordingId,
        episode: {
          title: 'Com Transcrição',
          suggestions: ['Com Transcrição'],
          summaryQuick: 'q',
          summaryFull: 'f',
          campaign: 'Crônicas de Eldoria',
          season: 1,
          episode: 5,
          durationSeconds: 120,
          participants: [],
        },
        artifacts: {
          mp3: { uploaded: true, bytes: 1024, contentType: 'audio/mpeg', sha256: 'abc' },
        },
      };
    },
  });

  const { link } = await createLinkedAccount(service, account, '42', 'Mestre');

  // Conta sem Pro está elegível
  const st = await callS2s(service, 'GET', `/s2s/travelrpg/status?linkId=${link.linkId}&travelrpgUserId=42`);
  assert.equal(st.status, 200);
  assert.equal(st.json().eligible, true);
  assert.equal(st.json().pro, false);

  // output.transcribe não booleano -> 400 invalid_input sem criar job
  const nonBoolId = randomUUID();
  const nonBoolPayload = sampleJobPayload(nonBoolId, link.linkId, '42');
  nonBoolPayload.output.transcribe = 'false';
  const nonBoolRes = await callS2s(service, 'POST', '/s2s/travelrpg/jobs', nonBoolPayload);
  assert.equal(nonBoolRes.status, 400);
  assert.equal(nonBoolRes.json().code, 'invalid_input');
  assert.equal((await pool.query('SELECT 1 FROM pia_server.travelrpg_jobs WHERE job_id = $1', [nonBoolId])).rowCount, 0);

  // transcribe: false com 7 uploadUrls -> 400 invalid_input
  const mismatchFalseId = randomUUID();
  const mismatchFalse = sampleJobPayload(mismatchFalseId, link.linkId, '42');
  mismatchFalse.output.transcribe = false;
  const mismatchFalseRes = await callS2s(service, 'POST', '/s2s/travelrpg/jobs', mismatchFalse);
  assert.equal(mismatchFalseRes.status, 400);
  assert.equal(mismatchFalseRes.json().code, 'invalid_input');
  assert.equal((await pool.query('SELECT 1 FROM pia_server.travelrpg_jobs WHERE job_id = $1', [mismatchFalseId])).rowCount, 0);

  // transcribe: false sem mp3 -> 400 invalid_input
  const noMp3 = sampleJobPayload(randomUUID(), link.linkId, '42');
  noMp3.output.transcribe = false;
  noMp3.output.uploadUrls = { vtt: 'https://r2.example.invalid/put/vtt?sig=secret' };
  const noMp3Res = await callS2s(service, 'POST', '/s2s/travelrpg/jobs', noMp3);
  assert.equal(noMp3Res.status, 400);
  assert.equal(noMp3Res.json().code, 'invalid_input');

  // transcribe: true (ou ausente) só com mp3 -> 400 invalid_input
  const mismatchTrue = sampleJobPayload(randomUUID(), link.linkId, '42');
  mismatchTrue.output.uploadUrls = { mp3: 'https://r2.example.invalid/put/mp3?sig=secret' };
  const mismatchTrueRes = await callS2s(service, 'POST', '/s2s/travelrpg/jobs', mismatchTrue);
  assert.equal(mismatchTrueRes.status, 400);
  assert.equal(mismatchTrueRes.json().code, 'invalid_input');

  // transcribe: true com chave extra -> 400 invalid_input
  const extraKey = sampleJobPayload(randomUUID(), link.linkId, '42');
  extraKey.output.transcribe = true;
  extraKey.output.uploadUrls.extra = 'https://r2.example.invalid/put/extra?sig=secret';
  const extraKeyRes = await callS2s(service, 'POST', '/s2s/travelrpg/jobs', extraKey);
  assert.equal(extraKeyRes.status, 400);
  assert.equal(extraKeyRes.json().code, 'invalid_input');

  // transcribe ausente = true, aceito sem Pro, gravado em request_payload e idempotente
  const defaultJobId = randomUUID();
  const defaultPayload = sampleJobPayload(defaultJobId, link.linkId, '42');
  const defaultRes = await callS2s(service, 'POST', '/s2s/travelrpg/jobs', defaultPayload);
  assert.equal(defaultRes.status, 202);
  const repeatPayload = sampleJobPayload(defaultJobId, link.linkId, '42');
  repeatPayload.output.transcribe = false;
  repeatPayload.output.uploadUrls = { mp3: 'https://r2.example.invalid/put/mp3?sig=secret' };
  const repeatRes = await callS2s(service, 'POST', '/s2s/travelrpg/jobs', repeatPayload);
  assert.equal(repeatRes.status, 202);
  const { rows: [savedDefault] } = await pool.query('SELECT request_payload FROM pia_server.travelrpg_jobs WHERE job_id = $1', [defaultJobId]);
  assert.equal(savedDefault.request_payload.output.transcribe, true);

  // transcribe: false do envio ao callback final
  const falseJobId = randomUUID();
  const falsePayload = sampleJobPayload(falseJobId, link.linkId, '42');
  falsePayload.output.transcribe = false;
  falsePayload.output.uploadUrls = { mp3: 'https://r2.example.invalid/put/mp3?sig=secret' };
  const falseRes = await callS2s(service, 'POST', '/s2s/travelrpg/jobs', falsePayload);
  assert.equal(falseRes.status, 202);

  await service.tick();

  const defaultWorkerCall = workerCalls.find((c) => c.recordingId === defaultJobId);
  assert.equal(defaultWorkerCall.transcribe, true);
  assert.equal(defaultWorkerCall.uploadKeys.length, 7);

  const falseWorkerCall = workerCalls.find((c) => c.recordingId === falseJobId);
  assert.equal(falseWorkerCall.transcribe, false);
  assert.deepEqual(falseWorkerCall.uploadKeys, ['mp3']);

  const falseProgress = callbacks.filter((c) => c.jobId === falseJobId && c.status === 'processing');
  assert.ok(falseProgress.length >= 2);
  assert.ok(falseProgress.every((c) => c.phase !== 'transcribe' && c.phase !== 'summary'));
  assert.ok(falseProgress.some((c) => c.stageIndex === 8 && c.phase === 'compile'));

  const falseFinal = callbacks.find((c) => c.jobId === falseJobId && c.status === 'completed');
  assert.ok(falseFinal);
  assert.equal(falseFinal.episode.title, '');
  assert.deepEqual(falseFinal.episode.suggestions, []);
  assert.equal(falseFinal.episode.summaryQuick, '');
  assert.equal(falseFinal.episode.summaryFull, '');
  assert.deepEqual(Object.keys(falseFinal.artifacts), ['mp3']);
});
