import assert from 'node:assert/strict';
import test from 'node:test';
import { ApplicationCommandOptionType, ApplicationCommandType, MessageFlags } from 'discord.js';
import { pool } from '../src/db.js';
import { autorecordViewEmbeds, handleRecordingCommand, recordingCommands, registerRecordingCommands, visibleRecordings, wave } from '../src/recording_commands.js';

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
      return sql.includes('SELECT b.discord_id')
        ? { rows: [{ discord_id: botId }], rowCount: 1 }
        : { rows: [], rowCount: 0 };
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
  assert.deepEqual(request.args.slice(1), [guildId, userId, '1', 'Campanha', 'dark', botId, null, null]);
  assert.match(replies[0].components[0].components[0].url, /\/discord\/bless\/[\w-]{43}$/);
});

test('removes only slash /link in each scope and safely re-registers with other commands installed', async () => {
  const app = '100000000000000001';
  const guild = '100000000000000002';
  const emptyGuild = '100000000000000003';
  const globalRoute = '/applications/' + app + '/commands';
  const guildRoute = '/applications/' + app + '/guilds/' + guild + '/commands';
  const emptyRoute = '/applications/' + app + '/guilds/' + emptyGuild + '/commands';
  const slash = (name, id) => ({ name, id, type: ApplicationCommandType.ChatInput });
  const integration = slash('integration', '3');
  const scopedIntegration = slash('other-tool', '4');
  const contextAction = { name: 'link', id: '5', type: ApplicationCommandType.Message };
  const installed = new Map([
    [globalRoute, [slash('link', '1'), integration, contextAction]],
    [guildRoute, [slash('link', '2'), scopedIntegration, slash('bless', '6'), slash('unbless', '7')]],
    [emptyRoute, []],
  ]);
  const requests = [];
  const deletions = [];
  const client = {
    application: { id: app },
    guilds: { cache: new Map([[guild, { id: guild }], [emptyGuild, { id: emptyGuild }]]) },
    rest: {
      post: async (route, { body }) => {
        requests.push({ route, body });
        const commands = installed.get(route);
        const existing = commands.find(({ name, type }) => name === body.name && type === ApplicationCommandType.ChatInput);
        if (existing) Object.assign(existing, body);
        else commands.push(slash(body.name, body.name));
      },
      get: async (route) => installed.get(route),
      delete: async (route) => {
        deletions.push(route);
        const split = route.lastIndexOf('/');
        const base = route.slice(0, split);
        const id = route.slice(split + 1);
        installed.set(base, installed.get(base).filter((item) => item.id !== id));
      },
    },
  };
  await registerRecordingCommands(client);
  assert.deepEqual(deletions, [globalRoute + '/1', guildRoute + '/2']);
  assert.deepEqual(requests.filter(({ route }) => route === globalRoute).map(({ body }) => body.name),
    ['join', 'stop', 'recordings', 'voice-test', 'info', 'bless', 'unbless', 'server-settings', 'autorecord', 'bot-profile']);
  const local = requests.filter(({ route }) => route === guildRoute);
  assert.deepEqual(local.map(({ body }) => body.name), ['bless', 'unbless']);
  assert.equal(local[0].body.contexts, undefined);
  assert.equal(local[0].body.integration_types, undefined);
  assert.equal(requests.some(({ route }) => route === emptyRoute), false);

  await registerRecordingCommands(client);
  assert.deepEqual(deletions, [globalRoute + '/1', guildRoute + '/2']);
  assert.ok(installed.get(globalRoute).includes(integration));
  assert.ok(installed.get(globalRoute).includes(contextAction));
  assert.ok(installed.get(guildRoute).includes(scopedIntegration));
  assert.equal([...installed.values()].flat().some(({ name, type }) =>
    name === 'link' && type === ApplicationCommandType.ChatInput), false);
  const autorecord = recordingCommands.find(({ name }) => name === 'autorecord');
  assert.deepEqual(autorecord.options.map(({ name }) => name), ['on', 'off', 'view', 'prune']);
  assert.equal(autorecord.options[0].options.find(({ name }) => name === 'trigger-role').type, ApplicationCommandOptionType.Role);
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

const guildId = '100000000000000001';
const userId = '100000000000000002';
const channelId = '100000000000000003';
const noticeChannelId = '100000000000000004';
const triggerId = '100000000000000005';
const roleId = '100000000000000006';
const legacy = { guildId, channelId, noticeChannelId, minPeople: 2 };

function autorecordInteraction(action, replies, trigger, role) {
  return {
    guildId, user: { id: userId }, commandName: 'autorecord', deferred: true,
    inGuild: () => true, memberPermissions: { has: () => true },
    deferReply: async ({ flags }) => assert.equal(flags, MessageFlags.Ephemeral),
    editReply: async (reply) => replies.push(reply),
    followUp: async (reply) => replies.push(reply),
    options: {
      getSubcommand: () => action,
      getChannel: (name) => ({ id: name === 'channel' ? channelId : noticeChannelId }),
      getUser: () => trigger,
      getRole: () => role,
      getInteger: () => 3,
    },
  };
}

test('/autorecord on stores both triggers and author on the guild link for any bot slot', async (t) => {
  const preceding = { ...legacy, channelId: '100000000000000007' };
  const account = { id: 'owner', rules: [preceding] };
  t.mock.method(pool, 'query', async () => ({ rows: [account] }));
  const queries = [];
  let releases = 0;
  t.mock.method(pool, 'connect', async () => ({
    async query(sql, args) {
      queries.push({ sql, args });
      return { rows: [{ rules: [legacy, preceding] }] };
    },
    release() { releases++; },
  }));

  for (const slot of ['primary', 'dark']) {
    const replies = [];
    const runtime = { account: { id: 'bot-owner' }, slot, destinations: new Map(),
      setDestinations(destinations) { this.destinations = destinations; } };
    await handleRecordingCommand(runtime, autorecordInteraction('on', replies, { id: triggerId }, { id: roleId }));
    const [begin, read, write, commit] = queries.splice(0);
    assert.equal(begin.sql, 'BEGIN');
    assert.match(read.sql, /FROM pia_server\.discord_guild_links l[\s\S]*FOR UPDATE OF l$/);
    assert.deepEqual(read.args, [guildId, 'bot-owner', slot, 'owner']);
    assert.match(write.sql, /UPDATE pia_server\.discord_guild_links SET rules/);
    assert.deepEqual(write.args.slice(0, 4), read.args);
    const rules = JSON.parse(write.args[4]);
    assert.deepEqual(rules, [
      { ...preceding, triggerUsers: [], triggerRoles: [], emptySeconds: 30, createdBy: null },
      { ...legacy, minPeople: 3, triggerUsers: [triggerId], triggerRoles: [roleId], createdBy: userId, emptySeconds: 30 },
    ]);
    assert.equal(commit.sql, 'COMMIT');
    assert.deepEqual(runtime.destinations.get(guildId).rules, rules);
    assert.equal(replies[0].content, 'Regra atualizada.');
  }
  assert.equal(releases, 2);
});

test('/autorecord on rejects bot and everyone triggers before changing rules', async (t) => {
  t.mock.method(pool, 'query', async () => ({ rows: [{ id: 'owner' }] }));
  const connect = t.mock.method(pool, 'connect', async () => assert.fail('Unexpected transaction'));
  for (const [trigger, role, message] of [
    [{ id: triggerId, bot: true }, undefined, 'Escolha um usuário humano. Bots não são contados na sala.'],
    [undefined, { id: guildId }, 'Escolha um cargo específico do servidor.'],
  ]) {
    const replies = [];
    await handleRecordingCommand({ account: { id: 'bot-owner' }, slot: 'primary' },
      autorecordInteraction('on', replies, trigger, role));
    assert.equal(replies[0].content, message);
  }
  assert.equal(connect.mock.callCount(), 0);
});

test('/autorecord view shows all four fields or an empty embed, with mentions disabled', async (t) => {
  const configured = { ...legacy, triggerUsers: [triggerId], triggerRoles: [roleId], createdBy: userId, emptySeconds: 47 };
  const otherGuild = { ...legacy, guildId: '100000000000000007' };
  const account = { rules: [otherGuild, configured, legacy] };
  t.mock.method(pool, 'query', async () => ({ rows: [account] }));
  const replies = [];
  const runtime = { account: { id: 'bot-owner' }, slot: 'dark' };
  await handleRecordingCommand(runtime, autorecordInteraction('view', replies));
  const [reply] = replies;
  assert.equal(reply.content, undefined);
  assert.deepEqual(reply.allowedMentions, { parse: [] });
  assert.equal(reply.embeds.length, 2);
  const [first, second] = reply.embeds;
  assert.equal(first.color, 0x5865f2);
  assert.deepEqual(first.fields.map(({ name }) => name), [
    'Sala', 'Criada por', 'Regra para o início da gravação', 'Regra para o fim da gravação',
  ]);
  assert.equal(first.fields[0].value, '<#' + channelId + '> · Aviso: <#' + noticeChannelId + '>');
  assert.equal(first.fields[1].value, '<@' + userId + '>');
  assert.ok(first.fields[2].value.includes('<@' + triggerId + '>'));
  assert.ok(first.fields[2].value.includes('<@&' + roleId + '>'));
  assert.match(first.fields[3].value, /47s.*2 minutos.*10 minutos/);
  assert.equal(second.fields[1].value, 'Painel PIA Server');
  assert.match(second.fields[2].value, /Qualquer usuário humano/);
  assert.match(second.fields[3].value, /30s/);

  account.rules = [otherGuild];
  await handleRecordingCommand(runtime, autorecordInteraction('view', replies));
  assert.deepEqual(replies[1], { embeds: [{
    title: '📋 Regras de gravação automática', color: 0x5865f2, description: 'Nenhuma regra configurada neste servidor.',
  }], allowedMentions: { parse: [] } });
});

test('large rule lists stay within Discord embed limits and preserve every trigger', async (t) => {
  const triggerUsers = Array.from({ length: 99 }, (_, index) => String(10000000000000000000n + BigInt(index)));
  const triggerRoles = Array.from({ length: 99 }, (_, index) => String(11000000000000000000n + BigInt(index)));
  const rules = Array.from({ length: 40 }, (_, index) => ({
    ...legacy, channelId: String(100000000000000000n + BigInt(index)),
    ...(index < 2 ? { triggerUsers, triggerRoles } : {}),
  }));
  const embeds = autorecordViewEmbeds(rules);
  for (const embed of embeds.slice(0, 2)) {
    assert.equal(embed.fields.length, 4);
    assert.ok(embed.description.length <= 4096);
    const mentions = embed.fields[2].value + '\n' + embed.description;
    assert.equal(mentions.match(/<@&?\d+>/g).length, 198);
    assert.ok(triggerUsers.every((id) => mentions.includes('<@' + id + '>')));
    assert.ok(triggerRoles.every((id) => mentions.includes('<@&' + id + '>')));
  }
  t.mock.method(pool, 'query', async () => ({ rows: [{ rules }] }));
  const replies = [];
  await handleRecordingCommand({ account: { id: 'bot-owner' }, slot: 'dark' }, autorecordInteraction('view', replies));
  assert.deepEqual(replies.flatMap((reply) => reply.embeds), embeds);
  assert.ok(replies.slice(1).every(({ flags }) => flags === MessageFlags.Ephemeral));
  for (const reply of replies) {
    assert.ok(reply.embeds.length <= 10);
    assert.deepEqual(reply.allowedMentions, { parse: [] });
    let length = 0;
    for (const { title, description, fields } of reply.embeds) {
      length += title.length + (description?.length ?? 0);
      for (const { name, value } of fields) {
        assert.ok(value.length <= 1024);
        length += name.length + value.length;
      }
    }
    assert.ok(length <= 6000);
  }
});
