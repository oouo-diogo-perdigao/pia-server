import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { after, test } from 'node:test';

const dataDir = mkdtempSync(join(import.meta.dirname, '.pia-server-recording-'));
process.env.PIA_DATA = dataDir;
after(() => rmSync(dataDir, { recursive: true, force: true }));

const { createServerRecordingRunner, hasDriveUploadTarget, isServerRecording } = await import('../src/server_recording.js');
const { addRecordingPollOption, toggleRecordingSeasonEnd, voteRecordingPoll } = await import('../src/recording_poll.js');
const { patchRecording } = await import('../src/queue.js');
const { read, save } = await import('../src/state.js');

const clock = Date.UTC(2026, 10, 19);
const date = new Date(clock).toISOString();
const links = { MP3: 'https://example.com/session.mp3', RSS: 'https://example.com/rss.xml' };
const result = { published: true, campaign: 'Dragões', season: 2, episode: 3, destination: 'bucket/campaign',
  rssKey: 'campaign/rss.xml', links, publishedAt: date, announcement: ['Dragões - S02E03 - Nome escolhido'] };

function recording(account, fields) {
  const id = randomUUID();
  const dir = join(dataDir, account.id, id);
  mkdirSync(dir, { recursive: true });
  const path = join(dir, 'recording.json');
  save(path, { id, state: 'queued', processingMode: 'server', name: 'session.aup.zip',
    guildId: 'guild-1', channelId: 'voice-1', startedAt: date, tracks: ['100000000000000001'],
    sessionTitle: 'Nome inicial', ...fields });
  return { dir, get: () => read(path, null), patch: (fields) => patchRecording(dir, fields) };
}

function fixture(overrides = {}, meta = {}) {
  const account = { id: randomUUID(), pro: true, server_processing: true };
  const job = recording(account, meta);
  const calls = [];
  const snapshots = [];
  const panels = { polls: new Map(), update: async (updated) => snapshots.push(updated), restorePoll: async () => {} };
  const runner = createServerRecordingRunner({
    worker: {
      prepare: async (input, onStage) => {
        calls.push(['prepare', input]);
        await onStage('Transcrever', 4);
        return { statePath: 'state.json', artifactId: 'artifacts-1', suggestions: ['Sugestão'] };
      },
      publish: async (input) => { calls.push(['publish', input]); return result; },
    },
    resolveConfig: async () => ({ missing: [], value: { campaign: 'Dragões' } }),
    prepareArchive: async () => ({ archive: 'fixture.zip' }),
    panelsFor: () => panels,
    announce: async (_, messages) => { calls.push(['announce', messages]); },
    now: () => clock,
    ...overrides,
  });
  const run = (owner = account, item = job) => runner.run(owner, { dir: item.dir, meta: item.get() });
  return { ...job, account, calls, panels, snapshots, run, runner };
}

test('persists active-recording wait once and starts even if the archive already reached Drive', async () => {
  let active = true;
  const job = fixture({ hasActiveRecording: () => active }, { state: 'uploaded' });
  assert.equal(isServerRecording(job.account, job.get()), true);
  await job.run();
  await job.run();
  assert.deepEqual(job.calls, []);
  assert.equal(job.snapshots.length, 1);
  assert.equal(job.get().processing.waitingReason, 'active_recording');

  active = false;
  await job.run();
  assert.deepEqual(job.calls.map(([event]) => event), ['prepare']);
  assert.equal(job.get().processing.status, 'prepared');
  assert.equal(job.get().poll.status, 'open');
  assert.equal(job.get().poll.options.length, 3);
  assert.equal(job.get().poll.endsAt, null);
});

test('rechecks the global recording gate after concurrent packaging', async () => {
  let active = false;
  const job = fixture({
    hasActiveRecording: () => active,
    prepareArchive: async () => { active = true; return { archive: 'fixture.zip' }; },
  });
  await job.run();
  assert.deepEqual(job.calls, []);
  assert.equal(job.get().processing.waitingReason, 'active_recording');
});

test('publishes and cleans up once after a first vote, preserving the complete publication', async () => {
  const cleanups = [];
  const job = fixture({ cleanupLocal: (dir, meta) => cleanups.push({ dir, meta }) }, { state: 'uploaded', folderId: 'folder' });
  await job.run();
  const vote = await voteRecordingPoll(job.dir, { optionId: job.get().poll.options[0].id, userId: 'voter', now: () => clock });
  assert.equal(vote.closedNow, true);
  await Promise.all([job.run(), job.run(), job.run()]);
  assert.deepEqual(job.calls.map(([event]) => event), ['prepare', 'publish', 'announce']);
  assert.equal(job.calls[1][1].artifactId, 'artifacts-1');
  assert.equal(job.calls[1][1].winnerTitle, 'Sugestão');
  assert.deepEqual(job.get().publication, {
    status: 'published', announced: true, winnerTitle: 'Sugestão', campaign: 'Dragões', season: 2, episode: 3,
    destination: 'bucket/campaign', rssKey: 'campaign/rss.xml', links, publishedAt: date,
  });
  assert.deepEqual(cleanups.map(({ dir, meta }) => [dir, meta.publication.announced]), [[job.dir, true]]);
});

test('keeps a confirmed publication when announcing fails and does not post again', async () => {
  let announcements = 0;
  const job = fixture({ announce: async () => { announcements++; throw new Error('Discord indisponível'); } });
  await job.run();
  await addRecordingPollOption(job.dir, { label: 'Escolha', userId: 'person', now: () => clock });
  await job.run();
  await job.run();
  assert.deepEqual(job.calls.map(([event]) => event), ['prepare', 'publish']);
  assert.equal(announcements, 1);
  assert.equal(job.get().publication.announced, false);
  assert.equal(job.get().publication.winnerTitle, 'Escolha');
  assert.deepEqual(job.get().publication.links, links);
});

test('recovers publishing after restart with the persisted title and without preparing again', async () => {
  const job = fixture({}, {
    processing: { status: 'prepared', statePath: 'state.json', artifactId: 'artifact-legacy' },
    poll: { status: 'closed', winner: { label: 'Escolhido antes do reinício' } },
    publication: { status: 'publishing' },
  });
  await job.run();
  assert.deepEqual(job.calls.map(([event]) => event), ['publish', 'announce']);
  assert.equal(job.calls[0][1].winnerTitle, 'Escolhido antes do reinício');
});

test('preserves the chosen title when publication fails', async () => {
  let attempts = 0;
  const job = fixture({ worker: { publish: async () => { attempts++; throw new Error('storage'); } } }, {
    processing: { status: 'prepared' }, poll: { status: 'closed', winner: { label: 'Escolha' } },
  });
  await job.run();
  await job.run();
  assert.equal(job.get().publication.status, 'failed');
  assert.equal(job.get().poll.winner.label, 'Escolha');
  assert.equal(attempts, 1);
});

test('serializes preparation across accounts and allows publication while preparation is running', async () => {
  const { promise: started, resolve: markStarted } = Promise.withResolvers();
  const { promise: held, resolve: release } = Promise.withResolvers();
  const prepared = [];
  const job = fixture({
    worker: {
      async prepare(input) {
        prepared.push(input.recordingId);
        if (prepared.length === 1) { markStarted(); await held; }
        return { statePath: 'state.json', artifactId: input.recordingId, suggestions: ['Uma opção'] };
      },
      async publish() { return result; },
    },
  });
  const otherAccount = { id: randomUUID(), pro: true, server_processing: true };
  const second = recording(otherAccount);
  const voting = recording(otherAccount, {
    poll: { status: 'closed', winner: { label: 'Escolha' } },
    processing: { status: 'prepared', statePath: 'state.json', artifactId: 'ready' },
  });
  const firstRun = job.run();
  await started;
  const secondRun = job.run(otherAccount, second);
  try {
    await job.run(otherAccount, voting);
    assert.equal(voting.get().publication.status, 'published');
    assert.deepEqual(prepared, [job.get().id]);
  } finally { release(); }
  await Promise.all([firstRun, secondRun]);
  assert.deepEqual(prepared, [job.get().id, second.get().id]);
});

test('cleanup of skipped recordings waits for a configured Drive upload', async () => {
  const cleaned = [];
  const job = fixture({ worker: { prepare: async () => ({ status: 'skipped' }) },
    cleanupLocal: (dir) => cleaned.push(dir) }, { folderId: 'folder', driveAccount: 'secondary' });
  assert.equal(hasDriveUploadTarget({}, job.get()), true);
  assert.equal(hasDriveUploadTarget({}, { folderId: 'folder', driveAccount: 'server-google-primary' }), false);
  assert.equal(hasDriveUploadTarget({ drive_refresh: 'fixture' }, { folderId: 'folder' }), true);
  await job.run();
  assert.equal(job.get().processing.status, 'skipped');
  assert.deepEqual(cleaned, []);
  job.patch({ state: 'uploaded' });
  await job.runner.cleanup(job.account, job.dir);
  assert.deepEqual(cleaned, [job.dir]);

  const noDrive = fixture({ worker: { prepare: async () => ({ status: 'skipped' }) },
    cleanupLocal: (dir) => cleaned.push(dir) });
  await noDrive.run();
  assert.deepEqual(cleaned, [job.dir, noDrive.dir]);
});

test('keeps season edits during progress and incorporates the preceding session state after packaging', async () => {
  const calls = [];
  let previous;
  const job = fixture({
    prepareArchive: async () => {
      await toggleRecordingSeasonEnd(previous.dir);
      return { archive: 'fixture.zip' };
    },
    worker: { async prepare(input, stage, progress) {
      calls.push(input);
      await stage('Mixar áudio', 2);
      await progress({ stage: 'Mixar áudio', stageIndex: 2, percent: 10, label: 'Mixar áudio' });
      await progress({ stage: 'Mixar áudio', stageIndex: 2, percent: 20, label: 'Mixar áudio' });
      await toggleRecordingSeasonEnd(job.dir);
      await progress({ stage: 'Mixar áudio', stageIndex: 2, percent: 30, label: 'Mixar áudio' });
      await stage('Transcrever', 4);
      await progress({ stage: 'Transcrever', stageIndex: 4, completed: 1, total: 3, percent: 40,
        participantsCompleted: 1, participantsTotal: 3, participant: 'Ana' });
      await progress({ stage: 'Transcrever', stageIndex: 4, completed: 2, total: 3, percent: 60 });
      await stage('Gerar resumo', 6);
      return { statePath: 'state.json', artifactId: 'id', suggestions: ['Nome'] };
    } },
  });
  previous = recording(job.account, { startedAt: '2026-11-01T00:00:00Z', state: 'uploaded' });
  await job.run();
  assert.equal(calls[0].recordingMetadata.startsSeason, true);
  assert.equal(job.get().seasonEnd, true);
  const displayed = job.snapshots.map((meta) => meta.processing);
  assert.equal(displayed.some(({ progress }) => progress?.percent === 20 || progress?.percent === 30), false);
  assert.ok(displayed.some(({ progress, phase, stages }) => progress?.completed === 1 && phase === 'transcribe' &&
    stages.mix === 'completed' && progress.participant === 'Ana'));
  assert.ok(displayed.some(({ progress }) => progress?.completed === 2));
  assert.ok(displayed.some(({ phase }) => phase === 'summary'));
  assert.ok(job.snapshots.filter(({ processing }) => processing.phase === 'transcribe').every(({ seasonEnd }) => seasonEnd));
});

test('records missing prerequisites and preserves legacy server eligibility once processing starts', async () => {
  const job = fixture({ resolveConfig: async () => ({ missing: ['bucket/Object Storage'] }) }, { processingMode: undefined });
  assert.equal(isServerRecording({ pro: false, server_processing: true }, job.get()), false);
  assert.equal(isServerRecording(job.account, job.get()), true);
  await job.run();
  assert.deepEqual(job.get().processing, { status: 'failed', missingConfig: ['bucket/Object Storage'] });
  assert.equal(isServerRecording({ pro: false, server_processing: false }, job.get()), true);
  assert.equal(job.get().poll, undefined);
  assert.deepEqual(job.calls, []);
});

test('does not assign the next season while an earlier poll in the same channel can change it', async () => {
  const job = fixture({}, { startedAt: '2026-11-20T00:00:00Z' });
  const previous = recording(job.account, { poll: { status: 'open', options: [] } });
  await job.run();
  assert.equal(job.get().processing.waitingReason, 'previous_publication');
  assert.deepEqual(job.calls, []);
  previous.patch({ poll: { status: 'closed' }, seasonEnd: true, publication: { status: 'published' } });
  await job.run();
  assert.equal(job.calls[0][1].recordingMetadata.startsSeason, true);
});
