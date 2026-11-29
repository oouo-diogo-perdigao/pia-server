import { PGlite } from '@electric-sql/pglite';
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { Readable } from 'node:stream';

process.env.PIA_ENCRYPTION_KEY ||= '33'.repeat(32);
process.env.PIA_ADMIN_EMAIL ||= 'admin@example.invalid';
const { migrate, pool, seal, unseal } = await import('../src/db.js');
const { saveDiscordBot, saveDiscordGuild, discordBots, hasSharedLinkInReview } = await import('../src/discord_bots.js');
const { botCredential, hasGoogleDriveAccess, isSecondaryGoogle, publicConnectors, registry, runtime } = await import('../src/connectors.js');
const { botRecordingDestination, guildAccount, requestGuildLink } = await import('../src/discord_guild_links.js');
const { recordingDestination, recordingFolderPath } = await import('../src/drive.js');
const { recordingFolder } = await import('../src/recording_format.js');
const { listProcessedSessions } = await import('../src/server_recording.js');
const { recordingDriveTarget, needsLocalArchive } = await import('../src/queue.js');

const guild = '100000000000000001';
const channel = '100000000000000002';
const botId = '100000000000000003';
const anotherBotId = '100000000000000004';
const candidateToken = 'fixture.discord.candidate.token.only';
const read = (file) => readFileSync(new URL(file, import.meta.url), 'utf8');

// Executa as funções reais de index.js com dependências injetadas, sem iniciar
// servidor, filas externas ou importar o recorder legado pendente de integração.
function indexFunction(start, end, dependencies, result) {
  const source = read('../src/index.js');
  const code = source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start)));
  return new Function(...Object.keys(dependencies), code + '\nreturn ' + result)(...Object.values(dependencies));
}

async function database(t) {
  const db = new PGlite();
  t.after(() => db.close());
  const query = async (sql, params) => {
    const result = !params && sql.includes(';') ? (await db.exec(sql)).at(-1) : await db.query(sql, params);
    return { ...result, rowCount: result.affectedRows || result.rows?.length || 0 };
  };
  t.mock.method(pool, 'query', query);
  t.mock.method(pool, 'connect', async () => ({ query, release() {} }));
  return db;
}

test('migração real: cópia, colisões preservadas, regras por guild, reexecução e backfill único', async (t) => {
  const db = await database(t);
  await db.exec(`CREATE SCHEMA pia_server;
    CREATE TABLE pia_server.accounts (
      id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, email text NOT NULL UNIQUE,
      google_sub text UNIQUE, admin boolean NOT NULL DEFAULT false, drive_refresh text,
      discord_token text, discord_bot_id text UNIQUE, discord_bot_name text,
      discord_dark_token text, discord_dark_bot_id text UNIQUE,
      folder_id text, recording_folder_id text, recording_folder_name text, recording_drive_account text,
      rules jsonb NOT NULL DEFAULT '[]');
    CREATE TABLE pia_server.discord_bots (
      account_id bigint NOT NULL REFERENCES pia_server.accounts(id), slot text NOT NULL,
      name text NOT NULL, token text NOT NULL, discord_id text NOT NULL UNIQUE,
      PRIMARY KEY(account_id,slot));
    CREATE TABLE pia_server.discord_guild_links (
      guild_id text NOT NULL, bot_account_id bigint NOT NULL REFERENCES pia_server.accounts(id),
      account_id bigint NOT NULL REFERENCES pia_server.accounts(id), linked_by text NOT NULL,
      bot_slot text NOT NULL DEFAULT 'primary', rules jsonb,
      PRIMARY KEY(guild_id,bot_account_id,bot_slot));`);
  const rules = [{ guildId: guild, channelId: channel }, { guildId: '200000000000000001', channelId: channel }];
  await db.query(`INSERT INTO pia_server.accounts(email,discord_token,discord_bot_id,discord_bot_name,
    folder_id,recording_folder_name,recording_drive_account,rules) VALUES($1,$2,$3,'','device-folder','Legado','secondary',$4)`,
  ['one@example.invalid', seal('fixture-primary'), botId, JSON.stringify(rules)]);
  await db.query(`INSERT INTO pia_server.accounts(email,discord_token,discord_bot_id,folder_id)
    VALUES('collision@example.invalid',$1,$2,'must-not-backfill')`, [seal('fixture-origin'), anotherBotId]);
  await db.query(`INSERT INTO pia_server.discord_bots VALUES(2,'primary','Preservado',$1,'100000000000000005')`, [seal('fixture-target')]);
  await db.query(`INSERT INTO pia_server.discord_bots VALUES(1,'dark','Dark',$1,'100000000000000006')`, [seal('fixture-dark')]);
  await db.exec(`INSERT INTO pia_server.discord_guild_links VALUES
    ('${guild}',1,1,'${botId}','primary',NULL), ('${guild}',1,1,'${botId}','dark',NULL),
    ('200000000000000001',1,1,'${botId}','dark','[]');`);
  await migrate();
  const { rows: bots } = await db.query('SELECT * FROM pia_server.discord_bots ORDER BY account_id,slot');
  const primary = bots.find((b) => b.account_id === 1 && b.slot === 'primary');
  assert.equal(primary.name, 'PIA');
  assert.equal(unseal(primary.token), 'fixture-primary');
  assert.equal(primary.recording_folder_id, 'device-folder');
  assert.equal(primary.recording_drive_account, 'secondary');
  assert.equal(bots.find((b) => b.slot === 'dark').recording_folder_id, 'device-folder');
  const { rows: [account] } = await db.query('SELECT * FROM pia_server.accounts WHERE id=1');
  assert.equal(account.discord_token, null);
  assert.equal(account.discord_bot_id, null);
  assert.equal(account.discord_bot_name, null);
  assert.equal(account.folder_id, 'device-folder');
  const { rows: [collision] } = await db.query('SELECT * FROM pia_server.accounts WHERE id=2');
  assert.equal(collision.discord_token, null);
  assert.equal(collision.discord_bot_id, null);
  const visible = await discordBots({ id: 2 }, () => null);
  assert.equal(visible.length, 2);
  const legacy = visible.find((bot) => bot.inviteUrl.includes('client_id=' + anotherBotId));
  assert.equal(legacy.slot, 'primary');
  assert.equal(legacy.folderId, 'must-not-backfill');
  const target = bots.find((b) => b.account_id === 2 && b.discord_id !== anotherBotId);
  assert.match(target.slot, /^[a-f0-9-]{36}$/);
  assert.equal(unseal(bots.find((b) => b.account_id === 2 && b.slot === 'primary').token), 'fixture-origin');
  assert.equal(unseal(target.token), 'fixture-target');
  assert.equal(target.recording_folder_id, null);
  const { rows: links } = await db.query('SELECT rules FROM pia_server.discord_guild_links ORDER BY guild_id,bot_slot');
  assert.deepEqual(links.map((l) => l.rules), [[rules[0]], [rules[0]], []]);
  await db.query(`INSERT INTO pia_server.discord_bots(account_id,slot,name,token,discord_id)
    VALUES(1,'30000000-0000-4000-8000-000000000000','Novo',$1,'100000000000000007')`, [seal('fixture-new')]);
  await migrate();
  assert.deepEqual((await db.query(`SELECT * FROM pia_server.discord_bots WHERE slot<>'30000000-0000-4000-8000-000000000000' ORDER BY account_id,slot`)).rows, bots);
  assert.equal((await db.query(`SELECT recording_folder_id FROM pia_server.discord_bots WHERE name='Novo'`)).rows[0].recording_folder_id, null);
  assert.equal((await db.query('SELECT discord_token FROM pia_server.accounts WHERE id=2')).rows[0].discord_token, null);
});

test('todos os slots: renomear, atualizar token, evitar troca de identidade/duplicidade, remover vínculos e isolar conta', async (t) => {
  const db = await database(t);
  await migrate();
  await db.exec(`INSERT INTO pia_server.accounts(email) VALUES('other@example.invalid');`);
  t.mock.method(globalThis, 'fetch', async () => Response.json({ id: botId, bot: true, username: 'Teste' }));
  for (const slot of ['primary', 'dark', '30000000-0000-4000-8000-000000000000']) {
    await db.query(`INSERT INTO pia_server.discord_bots(account_id,slot,name,token,discord_id) VALUES(1,$1,'Antes',$2,$3)`, [slot, seal('fixture-old'), botId]);
    await saveDiscordBot({ id: 1 }, { slot, name: 'Depois' });
    await saveDiscordBot({ id: 1 }, { slot, token: candidateToken });
    const row = (await db.query('SELECT * FROM pia_server.discord_bots WHERE account_id=1 AND slot=$1', [slot])).rows[0];
    assert.equal(row.name, 'Depois');
    assert.equal(unseal(row.token), candidateToken);
    await assert.rejects(saveDiscordBot({ id: 2 }, { slot, name: 'Intruso' }), /não encontrado/);
    await assert.rejects(saveDiscordBot({ id: 2 }, { slot: 'new', name: 'Duplicado', token: candidateToken }), /já está cadastrado/);
    await db.query(`INSERT INTO pia_server.discord_guild_links(guild_id,bot_account_id,account_id,linked_by,bot_slot) VALUES($1,1,1,$2,$3)`, [guild, botId, slot]);
    await db.query(`INSERT INTO pia_server.discord_link_requests(digest,guild_id,discord_user,bot_account_id,bot_slot,expires) VALUES('fixture',$1,$2,1,$3,now())`, [guild, botId, slot]);
    await saveDiscordBot({ id: 1 }, { slot, remove: true });
    for (const table of ['discord_bots', 'discord_guild_links', 'discord_link_requests']) {
      assert.equal((await db.query(`SELECT * FROM pia_server.${table}`)).rows.length, 0);
    }
  }
  await assert.rejects(saveDiscordBot({ id: 1 }, { name: 'Sem slot', token: candidateToken }), /inválido/);
  const added = await saveDiscordBot({ id: 1 }, { slot: 'new', name: 'Novo', token: candidateToken });
  assert.match(added.slot, /^[0-9a-f-]{36}$/);
  t.mock.method(globalThis, 'fetch', async () => Response.json({ id: anotherBotId, bot: true }));
  await assert.rejects(saveDiscordBot({ id: 1 }, { slot: added.slot, token: candidateToken }), /outro bot/);
  assert.equal((await db.query('SELECT discord_id FROM pia_server.discord_bots')).rows[0].discord_id, botId);
});

test('credencial por conta/slot, listagens sem segredo, regras primary, publicação e Drive secundário', async (t) => {
  const db = await database(t);
  await migrate();
  await db.exec(`INSERT INTO pia_server.accounts(email,folder_id,connectors_initialized) VALUES('second@example.invalid','device-folder',true);
    UPDATE pia_server.accounts SET connectors_initialized=true WHERE id=1;`);
  await db.query(`INSERT INTO pia_server.discord_bots(account_id,slot,name,token,discord_id,recording_folder_id,recording_drive_account)
    VALUES(1,'primary','PIA',$1,$2,'bot-folder','secondary')`, [seal(candidateToken), botId]);
  const state = { settings: { 'Connectors/taverns': { TAVERNS_BOT_TOKEN: 'tavbot_fixture' } },
    documents: { 'Connectors/google': { accounts: [{ id: 'secondary' }] } },
    secrets: { 'token:google:secondary': { refresh_token: 'fixture-refresh' } } };
  // Apenas as chaves google pertencem a esta linha; Taverns recebe sua própria linha.
  await db.query(`INSERT INTO pia_server.connectors VALUES(1,'google',$1),(1,'taverns',$2)`,
    [seal(JSON.stringify({ ...state, settings: {} })), seal(JSON.stringify({ settings: state.settings, documents: {}, secrets: {} }))]);
  assert.deepEqual(await botCredential({ id: 1 }, { provider: 'discord', slot: 'primary' }), { token: candidateToken });
  assert.deepEqual(await botCredential({ id: 1 }, { provider: 'taverns' }), { token: 'tavbot_fixture' });
  await assert.rejects(botCredential({ id: 2 }, { provider: 'discord', slot: 'primary' }), /não encontrado/);
  await assert.rejects(botCredential({ id: 1 }, { provider: 'discord', slot: '../primary' }), /inválido/);
  await assert.rejects(botCredential({ id: 1 }, { provider: 'google' }), /inválido/);
  assert.equal(hasGoogleDriveAccess({}, 'secondary', state), true);
  assert.equal(hasGoogleDriveAccess({}, null, state), false);
  assert.equal(hasGoogleDriveAccess({ drive_refresh: 'fixture' }, 'server-google-primary', state), true);
  assert.equal(hasGoogleDriveAccess({}, 'unauthorized', state), false);
  const account = { id: 1, folder_id: 'device-folder' };
  const own = botRecordingDestination(account, { recording_folder_id: null }, state);
  assert.equal(own.bot_recording_folder_id, null);
  assert.equal(botRecordingDestination(account, null, state).bot_recording_folder_id, 'device-folder');
  const recorder = { account, slot: 'primary', client: { isReady: () => true, guilds: { cache: new Map([[guild, { name: 'Campanha' }]]) } } };
  await db.query(`INSERT INTO pia_server.discord_guild_links(guild_id,bot_account_id,account_id,linked_by,default_channel_id) VALUES($1,1,1,$2,$3)`, [guild, botId, channel]);
  await saveDiscordGuild(account, recorder, { guildId: guild, rules: [{ guildId: guild, channelId: channel, noticeChannelId: channel, minPeople: 2, triggerUsers: [], emptySeconds: 30 }] });
  const bots = await discordBots(account, () => undefined);
  assert.equal(bots[0].guilds[0].rules[0].channelId, channel);
  assert.equal(JSON.stringify(bots).includes(candidateToken), false);
  const storedToken = (await db.query('SELECT token FROM pia_server.discord_bots')).rows[0].token;
  assert.equal(JSON.stringify(bots).includes(storedToken), false);
  const destination = await guildAccount(1, guild, 'primary');
  assert.equal(destination.bot_recording_folder_id, 'bot-folder');
  assert.equal(destination.bot_recording_drive_account, 'secondary');
  assert.equal(destination.drive_ready, true);
  assert.equal(destination.rules.length, 1);
  const publication = await runtime(account, 'discord', 'primary:' + guild);
  assert.equal(publication.settings.DISCORD_BOT_TOKEN, candidateToken);
  assert.equal(publication.settings.DISCORD_CHANNEL_ID, channel);
  assert.equal((await runtime(account, 'discord', 'destinations')).config.destinations.length, 1);
  await assert.rejects(runtime({ id: 2 }, 'discord', 'primary:' + guild), /perdeu o vínculo/);
  await assert.rejects(requestGuildLink(1, '200000000000000001', botId, 'Teste', () => {}, 'primary', anotherBotId), /conexão deste bot mudou/);
  // Mesmo bot com /bless para outra conta usa o destino da conta beneficiária.
  await db.exec('UPDATE pia_server.discord_guild_links SET account_id=2;');
  const external = await guildAccount(1, guild, 'primary');
  assert.equal(external.bot_recording_folder_id, 'device-folder');
  assert.equal(external.drive_ready, false);
  assert.equal((await registry({ id: 1 })).secrets['token:google:secondary'].refresh_token, 'fixture-refresh');
});

test('rotas reais: Drive por bot exige sessão, origem e propriedade; falha externa não altera pasta', async (t) => {
  const db = await database(t);
  await migrate();
  await db.exec(`UPDATE pia_server.accounts SET connectors_initialized=true WHERE id=1;
    INSERT INTO pia_server.accounts(email,connectors_initialized) VALUES('second@example.invalid',true);`);
  await db.query(`INSERT INTO pia_server.discord_bots(account_id,slot,name,token,discord_id) VALUES(1,'primary','PIA',$1,$2)`, [seal(candidateToken), botId]);
  await db.query(`INSERT INTO pia_server.discord_bots(account_id,slot,name,token,discord_id) VALUES(1,'dark','Dark',$1,$2)`, [seal('fixture-dark'), anotherBotId]);
  await db.query(`INSERT INTO pia_server.connectors VALUES(1,'google',$1)`, [seal(JSON.stringify({ settings: {}, documents: {},
    secrets: { 'token:google:secondary': { refresh_token: 'fixture', access_token: 'fixture-secondary', expires_at: Date.now() / 1000 + 1000 } } }))]);
  const calls = [];
  let fail = false;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push({ url, options });
    assert.equal(options.headers.Authorization, 'Bearer fixture-secondary');
    if (fail) return new Response(null, { status: 403 });
    const id = new URL(url).pathname.split('/').at(-1);
    return Response.json({ id: id === 'root' ? 'root-id' : id, name: 'Pasta do bot',
      mimeType: 'application/vnd.google-apps.folder', parents: id === 'root' ? [] : ['root-id'], capabilities: { canAddChildren: true } });
  });
  const deps = { origin: 'https://example.invalid', URL, publicFiles: new Map(), publicResponse: () => null,
    cookie: (req) => req.headers.cookie, identify: async (session, purpose) => {
      assert.equal(purpose, 'web');
      return session === 'one' ? { id: 1 } : session === 'two' ? { id: 2 } : null;
    }, pool, recordingDestination, recordingFolderPath, recordingFolder, validateBotSlot: (await import('../src/discord_bots.js')).validateBotSlot,
    botCredential, publicConnectors,
    json: (res, status, value) => Object.assign(res, { status, value }),
  };
  deps.body = indexFunction('async function body(', 'async function status(', {}, 'body');
  const route = indexFunction('async function route(', 'const uploads =', deps, 'route');
  async function call(method, path, data, session = 'one', requestOrigin = deps.origin) {
    const req = Readable.from([Buffer.from(JSON.stringify(data || {}))]);
    Object.assign(req, { method, url: path, headers: { cookie: session, origin: requestOrigin, 'content-type': 'application/json' } });
    const res = { setHeader() {} };
    await route(req, res);
    return res;
  }
  assert.equal((await call('POST', '/api/recording-folder', { slot: 'primary' }, '')).status, 401);
  assert.equal((await call('POST', '/api/recording-folder', { slot: 'primary' }, 'one', 'https://other.invalid')).status, 403);
  await assert.rejects(call('POST', '/api/recording-folder', { slot: 'primary', identity: 'secondary', folder: 'folder-a' }, 'two'), /não encontrado/);
  await assert.rejects(call('POST', '/api/recording-folder', { identity: 'secondary', folder: 'folder-a' }), /inválido/);
  assert.equal(calls.length, 0);
  const saved = await call('POST', '/api/recording-folder', { slot: 'primary', identity: 'secondary', folder: 'folder-a' });
  assert.equal(saved.value.slot, 'primary');
  assert.equal(saved.value.driveAccount, 'secondary');
  assert.equal(saved.value.id, 'folder-a');
  const loaded = await call('GET', '/api/recording-folder?slot=primary');
  assert.deepEqual(loaded.value, { slot: 'primary', id: 'folder-a', path: ['Meu Drive', 'Pasta do bot'] });
  assert.deepEqual((await call('GET', '/api/recording-folder?slot=dark')).value, { slot: 'dark', id: null, path: [] });
  await assert.rejects(call('GET', '/api/recording-folder?slot=primary', null, 'two'), /não encontrado/);
  fail = true;
  await assert.rejects(call('POST', '/api/recording-folder', { slot: 'primary', identity: 'secondary', folder: 'failed-folder' }), /HTTP 403/);
  assert.equal((await db.query(`SELECT recording_folder_id FROM pia_server.discord_bots WHERE slot='primary'`)).rows[0].recording_folder_id, 'folder-a');
  assert.deepEqual((await call('POST', '/api/connectors/bot-credential', { provider: 'discord', slot: 'primary' })).value, { token: candidateToken });
  assert.equal((await call('POST', '/api/connectors/discord-link', {})).status, 404);
  assert.equal(JSON.stringify((await call('GET', '/api/connectors')).value).includes(candidateToken), false);
});

test('status e reconcile reais: metadados por bot, fila secundária sem Google principal e runtime removido', async (t) => {
  const db = await database(t);
  await migrate();
  await db.exec('UPDATE pia_server.accounts SET connectors_initialized=true WHERE id=1;');
  await db.query(`INSERT INTO pia_server.discord_bots(account_id,slot,name,token,discord_id,recording_folder_id,recording_drive_account)
    VALUES(1,'primary','PIA',$1,$2,'bot-folder','secondary')`, [seal(candidateToken), botId]);
  await db.query(`INSERT INTO pia_server.discord_guild_links(guild_id,bot_account_id,account_id,linked_by,rules) VALUES($1,1,1,$2,'[]')`, [guild, botId]);
  const state = { secrets: { 'token:google:secondary': { refresh_token: 'fixture' } }, settings: {}, documents: {} };
  const items = [{ meta: { id: 'session', state: 'queued', folderId: 'bot-folder', driveAccount: 'secondary', botSlot: 'primary', guildId: guild, startedAt: '2026-01-01', processingMode: 'local', publication: { status: 'pending' } } }];
  const runtimes = new Map();
  let destination, uploaded;
  class Recorder {
    constructor(account, token, routes, slot) {
      assert.equal(token, candidateToken);
      this.client = { isReady: () => false };
      this.slot = slot;
      destination = routes.get(guild);
    }
    close() { this.closed = true; }
    setDestinations(routes) { destination = routes.get(guild); }
  }
  const deps = { monitor: async () => {}, pool, registry: async () => state, runtimeKey: (id, slot = 'primary') => id + ':' + slot,
    botRecordingDestination, closing: false, recovered: new Set(), recover() {}, runtimes,
    unseal, DiscordRecorder: Recorder, recordings: () => items, isServerRecording: () => false,
    recordingAccounts: [], connectRecordingPanels() {}, serverRecording: { async cleanup() {} },
    uploads: new Set(), hasGoogleDriveAccess, isSecondaryGoogle, recordingDriveTarget, needsLocalArchive,
    needsSidecar: () => false,
    processRecording: async (account, item) => { uploaded = item; },
  };
  const reconcile = indexFunction('async function reconcile()', 'await migrate();', deps, 'reconcile');
  await reconcile();
  assert.equal(destination.bot_recording_folder_id, 'bot-folder');
  assert.equal(destination.drive_ready, true);
  assert.deepEqual(destination.rules, []);
  assert.equal(uploaded.meta, items[0].meta);
  const status = indexFunction('async function status(', 'const mcpTools =', {
    ...deps, discordBots, hasSharedLinkInReview, accountProfile: () => ({}), accountStatusFlags: () => ({}), recordingFolder, listProcessedSessions,
  }, 'status');
  const snapshot = await status({ id: 1 }, {});
  assert.equal(snapshot.sharedDiscordLinkInReview, false);
  assert.equal(snapshot.recordings[0].botSlot, 'primary');
  assert.equal(snapshot.recordings[0].guildId, guild);
  assert.equal(snapshot.recordings[0].folderId, 'bot-folder');
  assert.equal(snapshot.recordings[0].driveAccount, 'secondary');
  assert.deepEqual(snapshot.recordings[0].publication, { status: 'pending' });
  assert.equal(JSON.stringify(snapshot).includes(candidateToken), false);
  const published = Array.from({ length: 51 }, (_, i) => ({ meta: {
    id: 'published-' + i, startedAt: '2026-06-01', publication: { status: 'published' },
  } }));
  items.push(...published);
  const history = await status({ id: 1 }, {});
  assert.equal(history.recordings.filter((item) => item.publication?.status === 'published').length, 50);
  assert.equal(history.processedSessions.length, 51);
  assert.ok(history.recordings.some((item) => item.id === snapshot.recordings[0].id && item.publication?.status === 'pending'));
  items.splice(1);
  const recorder = runtimes.get('1:primary').runtime;
  await saveDiscordBot({ id: 1 }, { slot: 'primary', remove: true });
  await reconcile();
  assert.equal(recorder.closed, true);
  assert.equal(runtimes.size, 0);
});
