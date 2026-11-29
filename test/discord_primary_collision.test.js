import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';

process.env.PIA_ENCRYPTION_KEY ||= '33'.repeat(32);
process.env.PIA_ADMIN_EMAIL ||= 'admin@example.invalid';
const { migrate, pool, seal, unseal } = await import('../src/db.js');
const { discordBots } = await import('../src/discord_bots.js');
const { guildLinkRequest, confirmGuildLink } = await import('../src/discord_guild_links.js');
const { hash } = await import('../src/state.js');
const { lockSunoTables } = await import('./fixtures/pg_suno_lock.js');

async function checkCollision(query) {
  await migrate();
  const idA = '840000000000000101', idB = '840000000000000102';
  const guild = '840000000000000103', member = '840000000000000104';
  const thirdSlot = randomUUID();
  const rules = [{ guildId: guild, minPeople: 2 }];
  const { rows: [account] } = await query(`INSERT INTO pia_server.accounts
    (email,discord_bot_id,discord_bot_name,discord_token,recording_folder_id,recording_folder_name,
     recording_drive_account,rules) VALUES($1,$2,'Origem',$3,'pasta-a','Pasta A','conta-a',$4) RETURNING id`,
  [randomUUID() + '@example.invalid', idA, seal('credential-a'), JSON.stringify(rules)]);
  await query(`INSERT INTO pia_server.discord_bots(account_id,slot,discord_id,name,token,recording_folder_id,
    recording_folder_name,recording_drive_account) VALUES($1,'primary',$2,'Ocupante',$3,'pasta-b','Pasta B','conta-b')`,
  [account.id, idB, seal('credential-b')]);
  await query(`INSERT INTO pia_server.discord_guild_links(guild_id,bot_account_id,account_id,linked_by,
    access_roles,default_channel_id,rules) VALUES($1,$2,$2,$3,ARRAY[$3::text],$1,$4)`,
  [guild, account.id, member, JSON.stringify(rules)]);
  // The same guild also has a known link for a bot with a distinct slot.
  await query(`INSERT INTO pia_server.discord_bots(account_id,slot,discord_id,name,token)
    VALUES($1,$2,'840000000000000105','Terceiro',$3)`, [account.id, thirdSlot, seal('fixture-third')]);
  await query(`INSERT INTO pia_server.discord_guild_links(guild_id,bot_account_id,account_id,linked_by,bot_slot,rules)
    VALUES($1,$2,$2,$3,$4,$5)`, [guild, account.id, member, thirdSlot, JSON.stringify(rules)]);
  const token = randomBytes(32).toString('base64url');
  await query(`INSERT INTO pia_server.discord_link_requests(digest,guild_id,guild_name,discord_user,bot_account_id,expires)
    VALUES($1,$2,'Servidor',$3,$4,now()+interval '10 minutes')`, [hash(token), guild, member, account.id]);
  await migrate();
  const bots = await discordBots(account, () => null);
  assert.equal(bots.length, 3);
  const knownGuilds = bots.find(bot => bot.slot === thirdSlot).guilds;
  assert.equal(knownGuilds.length, 1);
  assert.equal(knownGuilds[0].id, guild);
  assert.deepEqual(knownGuilds[0].rules, rules);
  const [legacy, occupant] = ['Origem', 'Ocupante'].map(name => bots.find(bot => bot.name === name));
  assert.equal(legacy.slot, 'primary');
  assert.match(occupant.slot, /^[0-9a-f-]{36}$/);
  for (const [bot, identity, suffix] of [[legacy, idA, 'a'], [occupant, idB, 'b']]) {
    assert.equal(new URL(bot.inviteUrl).searchParams.get('client_id'), identity);
    assert.equal(bot.folderId, 'pasta-' + suffix);
    assert.equal(bot.recordingDriveAccount, 'conta-' + suffix);
    assert.equal(bot.guilds.length, 0);
    const { rows: [row] } = await query('SELECT token FROM pia_server.discord_bots WHERE account_id=$1 AND slot=$2', [account.id, bot.slot]);
    assert.equal(unseal(row.token), 'credential-' + suffix);
  }
  const { rows: [origin] } = await query('SELECT discord_token,discord_bot_id,discord_bot_name,rules FROM pia_server.accounts WHERE id=$1', [account.id]);
  assert.deepEqual(origin, { discord_token: null, discord_bot_id: null, discord_bot_name: null, rules });
  const heldLinks = () => query("SELECT * FROM pia_server.discord_guild_links WHERE bot_account_id=$1 AND bot_slot LIKE 'review-primary:%'", [account.id]).then(r => r.rows);
  const [held] = await heldLinks();
  assert.equal(held.bot_slot, 'review-primary:' + idA + ':' + idB);
  assert.equal(held.guild_id, guild);
  assert.equal(held.default_channel_id, guild);
  assert.equal(held.linked_by, member);
  assert.deepEqual(held.access_roles, [member]);
  assert.deepEqual(held.rules, rules);
  await assert.rejects(guildLinkRequest(token), /inválido ou expirado/);
  await assert.rejects(confirmGuildLink(token, account.id), /inválido ou expirado/);
  await migrate();
  assert.deepEqual(await discordBots(account, () => null), bots);
  assert.deepEqual(await heldLinks(), [held]);
  const { rows: [request] } = await query('SELECT bot_slot FROM pia_server.discord_link_requests WHERE digest=$1', [hash(token)]);
  assert.equal(request.bot_slot, held.bot_slot);
}

test('dois primary permanecem acessíveis; referências ambíguas ficam preservadas e inativas', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  const query = (sql, params) => params ? db.query(sql, params) : db.exec(sql).then(result => result.at(-1));
  t.mock.method(pool, 'query', query);
  await checkCollision(query);
});

test('colisão primary e reexecução no PostgreSQL', { skip: process.env.PIA_TEST_PG !== '1' }, async t => {
  const unlock = await lockSunoTables(pool);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const query = client.query.bind(client);
    t.mock.method(pool, 'query', query);
    await checkCollision(query);
  } finally {
    await client.query('ROLLBACK');
    client.release();
    await unlock();
    await pool.end();
  }
});
