import assert from 'node:assert/strict';
import test from 'node:test';
import { pool } from '../src/db.js';
import { handleRecordingCommand, recordingCommands, registerRecordingCommands, visibleRecordings, wave } from '../src/recording_commands.js';

test('/bless without a cached guild returns an installation instruction if Discord cannot find it', async () => {
  const replies = [];
  const guildId = '100000000000000001';
  const interaction = {
    guildId, guild: null, user: { id: '100000000000000002' }, commandName: 'bless',
    inGuild: () => true, memberPermissions: { has: () => true }, deferred: true,
    deferReply: async () => {},
    editReply: async (reply) => replies.push(reply),
    client: { guilds: { fetch: async (id) => {
      assert.equal(id, guildId);
      throw new Error('Unknown Guild');
    } } },
  };
  await handleRecordingCommand({}, interaction);
  assert.match(replies[0].content, /Adicione este bot ao servidor Discord/);
});

test('/bless fetches the uncached guild and creates a private request for the selected bot', async (t) => {
  const guildId = '100000000000000001';
  const userId = '100000000000000002';
  const botId = '100000000000000003';
  const queries = [];
  t.mock.method(pool, 'connect', async () => ({
    async query(sql, args) {
      queries.push({ sql, args });
      return { rows: [{ discord_id: botId }], rowCount: 0 };
    },
    release() {},
  }));
  const replies = [];
  await handleRecordingCommand({ account: { id: '1' }, slot: 'dark', client: { user: { id: botId } } }, {
    guildId, guild: null, user: { id: userId }, commandName: 'bless',
    inGuild: () => true, memberPermissions: { has: () => true }, deferred: true,
    deferReply: async ({ flags }) => assert.equal(flags, 64),
    editReply: async (reply) => replies.push(reply),
    client: { guilds: { fetch: async () => ({ name: 'Campanha' }) } },
  });
  const request = queries.find(({ sql }) => sql.includes('INSERT INTO pia_server.discord_link_requests'));
  assert.deepEqual(request.args.slice(1), [guildId, userId, '1', 'Campanha', 'dark']);
  assert.match(replies[0].components[0].components[0].url, /\/discord\/bless\/[\w-]{43}$/);
});

test('registers recording commands without replacing commands like /link', async () => {
  const requests = [];
  await registerRecordingCommands({ application: { id: '100000000000000001' },
    rest: { post: async (route, { body }) => requests.push({ route, body }) } });
  assert.deepEqual(requests.map(({ body }) => body.name),
    ['join', 'stop', 'recordings', 'voice-test', 'info', 'bless', 'unbless', 'server-settings', 'autorecord', 'bot-profile']);
  assert.ok(requests.every(({ route }) => route === '/applications/100000000000000001/commands'));
  assert.deepEqual(recordingCommands.find(({ name }) => name === 'autorecord').options.map(({ name }) => name),
    ['on', 'off', 'view', 'prune']);
});

test('recording history is isolated by Discord server and participation', () => {
  const item = (guildId, requester, tracks, startedAt) => ({ meta: { guildId, requester, tracks, startedAt } });
  const a = item('guild', 'me', [], '2026-01-01');
  const b = item('guild', 'other', ['me'], '2026-02-01');
  const c = item('guild', 'other', ['other'], '2026-03-01');
  const d = item('different', 'me', ['me'], '2026-04-01');
  assert.deepEqual(visibleRecordings([a, b, c, d], 'guild', 'me', false), [b, a]);
  assert.deepEqual(visibleRecordings([a, b, c, d], 'guild', 'me', true), [c, b, a]);
});

test('voice sample is a 48 kHz mono PCM WAV', () => {
  const payload = Buffer.from([1, 2, 3, 4]);
  const file = wave([payload]);
  assert.equal(file.toString('ascii', 0, 4), 'RIFF');
  assert.equal(file.readUInt32LE(4), file.length - 8);
  assert.equal(file.readUInt16LE(22), 1);
  assert.equal(file.readUInt32LE(24), 48000);
  assert.equal(file.readUInt32LE(40), payload.length);
  assert.deepEqual(file.subarray(44), payload);
});

test('updates server-scoped bless schema already installed by the previous release', async () => {
  const requests = [];
  await registerRecordingCommands({
    application: { id: '100000000000000001' },
    guilds: { cache: new Map([['guild', { id: '100000000000000002' }]]) },
    rest: { get: async () => [{ name: 'bless' }, { name: 'link' }],
      post: async (route, { body }) => requests.push({ route, body }) },
  });
  const local = requests.filter(({ route }) => route.includes('/guilds/'));
  assert.deepEqual(local.map(({ body }) => body.name), ['bless']);
  assert.deepEqual(local[0].body.options, []);
  assert.equal(local[0].body.contexts, undefined);
});
