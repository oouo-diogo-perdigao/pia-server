import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { after, test } from 'node:test';

const dataDir = mkdtempSync(join(import.meta.dirname, '.pia-history-'));
process.env.PIA_DATA = dataDir;
after(() => rmSync(dataDir, { recursive: true, force: true }));

const { formatProcessedSession, listProcessedSessions, podcastSessionsForDevice } = await import('../src/server_recording.js');
const { recordings } = await import('../src/queue.js');
const { save } = await import('../src/state.js');

function store(account, metadata, workerState) {
  const id = randomUUID();
  const dir = join(dataDir, account.id, id);
  mkdirSync(dir, { recursive: true });
  save(join(dir, 'recording.json'), { id, ...metadata });
  if (workerState) {
    mkdirSync(join(dir, 'podcast'));
    save(join(dir, 'podcast', 'state.json'), { recordingId: id, published: true, ...workerState });
  }
  return id;
}

test('formats only published sessions with confirmed destinations and valid links', () => {
  const meta = {
    id: 'fixture',
    publication: {
      status: 'published', winnerTitle: 'Escolhido', campaign: 'Dragões', season: 1, episode: 2,
      destination: 'bucket/campaign', rssKey: 'campaign/rss.xml', publishedAt: '2026-11-26T12:00:00Z',
      links: { MP3: 'https://example.com/mp3', Inválido: 'javascript:alert(1)', Outro: null },
    },
  };
  assert.equal(formatProcessedSession({ publication: { status: 'publishing' } }), null);
  assert.deepEqual(formatProcessedSession(meta), {
    id: 'fixture', title: 'Escolhido', winnerTitle: 'Escolhido', campaign: 'Dragões', season: 1, episode: 2,
    destination: 'bucket/campaign', rssKey: 'campaign/rss.xml', publishedAt: '2026-11-26T12:00:00Z',
    links: { MP3: 'https://example.com/mp3' },
  });
});

test('returns the authenticated device account history, including published legacy recordings', async () => {
  const account = { id: 'owner' };
  const other = { id: 'other' };
  const legacy = store(account, {
    publication: { status: 'published', announced: true }, poll: { winner: { label: 'Título antigo' } },
  }, {
    campaign: 'Dragões', season: 4, episode: 1, rssKey: 'campaign/rss.xml',
    links: { 'Transcrição TXT': 'https://example.com/legacy.txt' }, publishedAt: '2026-11-23T00:00:00Z',
  });
  const recent = store(account, {
    publication: { status: 'published', winnerTitle: 'Título novo', publishedAt: '2026-11-26T03:00:00+03:00' },
  });
  store(account, { publication: { status: 'failed' } });
  store(account, { publication: { status: 'publishing' } });
  store(account, { state: 'uploaded' });
  store(other, { publication: { status: 'published', winnerTitle: 'Outra conta', publishedAt: '2026-11-27T00:00:00Z' } });

  const authenticate = async (header) => header === 'Bearer simulated-device' ? account : null;
  assert.equal((await podcastSessionsForDevice(undefined, authenticate)).status, 401);
  const response = await podcastSessionsForDevice('Bearer simulated-device', authenticate);
  assert.equal(response.status, 200);
  assert.deepEqual(response.body.sessions.map(({ id }) => id), [recent, legacy]);
  assert.deepEqual(response.body.sessions, listProcessedSessions(recordings(account)));
  assert.deepEqual(response.body.sessions[1], {
    id: legacy, title: 'Título antigo', winnerTitle: 'Título antigo', campaign: 'Dragões', season: 4, episode: 1,
    destination: null, rssKey: 'campaign/rss.xml', publishedAt: '2026-11-23T00:00:00Z',
    links: { 'Transcrição TXT': 'https://example.com/legacy.txt' },
  });
});
