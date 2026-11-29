import assert from 'node:assert/strict';
import test from 'node:test';
import { pool } from '../src/db.js';
import { discordBots, identifyDiscordBot } from '../src/discord_bots.js';

test('each bot reports its own servers, default channel and rules without credentials', async (t) => {
  const guildId = '100000000000000001';
  const extraSlot = 'd741b8b1-9256-40bd-b394-64ee6843bb32';
  const rule = { guildId, channelId: '100000000000000003' };
  t.mock.method(pool, 'query', async (sql) => {
    if (sql.includes('discord_bots')) return { rows: [
      { slot: 'primary', name: 'PIA', discord_id: '100000000000000002', recording_folder_id: 'folder-primary', recording_drive_account: 'secondary' },
      { slot: 'dark', name: 'PIA Darth', discord_id: '100000000000000004' },
      { slot: extraSlot, name: 'Outro bot', discord_id: '100000000000000005' },
    ] };
    return { rows: [
      { bot_slot: 'primary', guild_id: guildId, account_id: '1', default_channel_id: '100000000000000006' },
      { bot_slot: 'dark', guild_id: guildId, guild_name: 'Campanha', account_id: '1', default_channel_id: '100000000000000007', rules: [rule] },
    ] };
  });
  const runtime = { client: { isReady: () => true, guilds: { cache: new Map([[guildId, { name: 'Campanha' }]]) } } };
  const bots = await discordBots({ id: '1', discord_token: 'encrypted-secret' }, (slot) =>
    slot === 'primary' ? runtime : undefined);
  assert.equal(bots.length, 3);
  assert.equal(bots[0].guilds[0].present, true);
  assert.equal(bots[0].folderId, 'folder-primary');
  assert.equal(bots[0].recordingDriveAccount, 'secondary');
  assert.deepEqual(bots[0].guilds[0].rules, []);
  assert.equal(bots[0].guilds[0].defaultChannelId, '100000000000000006');
  assert.equal(bots[1].guilds[0].present, false);
  assert.equal(bots[1].guilds[0].defaultChannelId, '100000000000000007');
  assert.deepEqual(bots[1].guilds[0].rules, [rule]);
  assert.deepEqual(bots[2].guilds, []);
  assert.equal(JSON.stringify(bots).includes('encrypted-secret'), false);
});

test('Discord verifies the candidate token as a bot before saving', async () => {
  const token = 'fake.token.for.testing.only.fake';
  const identity = { id: '100000000000000001', bot: true, username: 'PIA Darth' };
  const bot = await identifyDiscordBot(token, async (url, request) => {
    assert.equal(url, 'https://discord.com/api/v10/users/@me');
    assert.equal(request.headers.Authorization, 'Bot ' + token);
    return Response.json(identity);
  });
  assert.deepEqual(bot, identity);

  await assert.rejects(identifyDiscordBot(token, async () => new Response(null, { status: 401 })), /não aceitou/);
  await assert.rejects(identifyDiscordBot(token, async () => Response.json({ ...identity, bot: false })), /não identificou/);
  await assert.rejects(identifyDiscordBot(token, async () => { throw new Error(token); }), (error) => {
    assert.match(error.message, /Não foi possível verificar/);
    assert.equal(error.message.includes(token), false);
    return true;
  });
});
