import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
process.env.PIA_ENCRYPTION_KEY = '25'.repeat(32);
const { pool, seal } = await import('../src/db.js');
const { cleanupRecordingLocalFiles, needsSidecar, patchRecording, prepareRecording,
  processRecording, processRecordingSidecar, saveRecordingEdits } = await import('../src/queue.js');

test('reuses a prepared archive without uploading or changing the recording state', async (t) => {
  const dir = mkdtempSync(join(import.meta.dirname, '.pia-queue-'));
  t.after(() => rmSync(dir, { recursive: true }));
  const id = '123456789012345678';
  const meta = { name: 'fixture.zip', state: 'queued', tracks: [id] };
  const archive = join(dir, meta.name);
  const statePath = join(dir, 'recording.json');
  const rawTrack = join(dir, id + '.pcm');
  writeFileSync(archive, 'prepared archive');
  writeFileSync(statePath, JSON.stringify(meta));
  writeFileSync(rawTrack, 'fixture track');

  const first = prepareRecording({ id: 'fixture' }, { dir, meta });
  const second = prepareRecording({ id: 'fixture' }, { dir, meta });
  assert.strictEqual(first, second, 'Drive and worker share one packaging operation');
  const result = await first;

  assert.equal(result.archive, archive);
  assert.ok(result.files.includes(rawTrack));
  assert.equal(readFileSync(archive, 'utf8'), 'prepared archive');
  assert.equal(readFileSync(rawTrack, 'utf8'), 'fixture track');
  assert.deepEqual(JSON.parse(readFileSync(statePath, 'utf8')), meta);
  assert.equal(meta.state, 'queued');
});

test('preserves legacy title metadata for existing recorder callers', (t) => {
  const dir = mkdtempSync(join(import.meta.dirname, '.pia-queue-'));
  t.after(() => rmSync(dir, { recursive: true }));
  const statePath = join(dir, 'recording.json');
  writeFileSync(statePath, JSON.stringify({ state: 'queued' }));
  const title = { sessionTitle: 'Título inicial', sessionTitleBy: '123456789012345678', seasonEnd: false };

  saveRecordingEdits(dir, title);

  assert.deepEqual(JSON.parse(readFileSync(statePath, 'utf8')), {
    state: 'queued', ...title, metadataEdited: true,
  });
});
test('retains a Drive-uploaded archive for server processing and updates the sidecar with the chosen title', async (t) => {
  const dir = mkdtempSync(join(import.meta.dirname, '.pia-drive-'));
  t.after(() => rmSync(dir, { recursive: true }));
  const account = { id: 'fixture', drive_refresh: seal('fake-token'), folder_id: 'legacy-folder' };
  const doc = join(dir, 'recording.json');
  const meta = { id: 'id', name: 'fixture.zip', state: 'queued', tracks: [], driveId: 'file', sidecarId: 'sidecar' };
  writeFileSync(doc, JSON.stringify(meta));
  writeFileSync(join(dir, meta.name), 'zip');

  let sidecar;
  const fetch = t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url === 'https://oauth2.googleapis.com/token') return Response.json({ access_token: 'simulated' });
    if (url.startsWith('https://www.googleapis.com/drive/v3/files/file?')) {
      return Response.json({ name: meta.name, size: 3, parents: [account.folder_id] });
    }
    if (url.startsWith('https://www.googleapis.com/upload/drive/v3/files/sidecar?')) {
      sidecar = JSON.parse(options.body);
      return Response.json({ id: 'sidecar' });
    }
    assert.fail('unexpected simulated Drive request: ' + url);
  });

  await processRecording(account, { dir, meta }, { preserveLocal: true });
  let fresh = JSON.parse(readFileSync(doc, 'utf8'));
  assert.equal(fresh.state, 'uploaded');
  assert.equal(fresh.processingMode, 'server');
  assert.equal(fresh.folderId, 'legacy-folder');
  assert.ok(existsSync(join(dir, meta.name)));

  fresh = patchRecording(dir, {
    seasonEnd: true, poll: { status: 'closed', winner: { label: 'Título escolhido' } },
    publication: { status: 'published' },
  });
  assert.equal(needsSidecar(fresh), true);
  await processRecordingSidecar(account, { dir, meta: fresh });
  assert.equal(sidecar.sessionTitle, 'Título escolhido');
  assert.equal(sidecar.seasonEnd, true);
  assert.equal(needsSidecar(JSON.parse(readFileSync(doc, 'utf8'))), false);
  assert.equal(fetch.mock.callCount(), 4);
  cleanupRecordingLocalFiles(dir, fresh);
  assert.ok(!existsSync(join(dir, meta.name)) && existsSync(doc));
});

test('uploads an archive to a secondary Google Drive without primary credentials', async (t) => {
  const dir = mkdtempSync(join(import.meta.dirname, '.pia-secondary-drive-'));
  t.after(() => rmSync(dir, { recursive: true }));
  const account = { id: 42 };
  const meta = { name: 'fixture.zip', state: 'queued', tracks: [], folderId: 'bot-folder',
    driveAccount: 'secondary-id', processingMode: 'server' };
  const doc = join(dir, 'recording.json');
  writeFileSync(doc, JSON.stringify(meta));
  writeFileSync(join(dir, meta.name), 'zip');

  const connector = seal(JSON.stringify({ secrets: {
    'token:google:secondary-id': { access_token: 'simulated-secondary', expires_at: Date.now() / 1000 + 3600 },
  } }));
  t.mock.method(pool, 'query', async (_query, parameters) => {
    assert.deepEqual(parameters, [account.id]);
    return { rows: [{ initialized: true, ciphertext: connector }] };
  });
  let uploaded;
  t.mock.method(globalThis, 'fetch', async (rawUrl, options) => {
    const url = new URL(rawUrl);
    assert.equal(url.origin, 'https://www.googleapis.com');
    assert.equal(options.headers.Authorization, 'Bearer simulated-secondary');
    if (url.pathname.endsWith('/generateIds')) return Response.json({ ids: ['file'] });
    if (url.pathname.endsWith('/files/file')) return new Response(null, { status: 404 });
    assert.equal(url.pathname, '/upload/drive/v3/files');
    if (options.method === 'POST') {
      assert.deepEqual(JSON.parse(options.body).parents, ['bot-folder']);
      return new Response(null, { headers: { location: url.origin + url.pathname + '?upload_id=simulated' } });
    }
    assert.equal(options.method, 'PUT');
    const chunks = [];
    for await (const chunk of options.body) chunks.push(chunk);
    uploaded = Buffer.concat(chunks).toString('utf8');
    return Response.json({ id: 'file', size: uploaded.length });
  });

  await processRecording(account, { dir, meta }, { preserveLocal: true });
  assert.equal(uploaded, 'zip');
  assert.equal(JSON.parse(readFileSync(doc, 'utf8')).state, 'uploaded');
  assert.equal(readFileSync(join(dir, meta.name), 'utf8'), 'zip');
});
