import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { lockSunoTables } from './fixtures/pg_suno_lock.js';

process.env.PIA_ENCRYPTION_KEY ||= '33'.repeat(32);
process.env.PIA_ADMIN_EMAIL ||= 'admin@example.invalid';
const { migrate, pool, seal } = await import('../src/db.js');
const { hash } = await import('../src/state.js');
const { discordBots, hasSharedLinkInReview, saveDiscordBot } = await import('../src/discord_bots.js');
const { requestGuildLink, guildLinkRequest, confirmGuildLink, guildAccount } = await import('../src/discord_guild_links.js');

let next = 800000000000000000n + BigInt('0x' + randomBytes(6).toString('hex')) * 100n;
const id = () => String(next++);

async function fixture(query, { external = false, rules = 'stored' } = {}) {
  const [a, b, c, guild, otherGuild, member, role, channel, changedId] = Array.from({ length: 9 }, id);
  const legacyRules = [{ guildId: guild, channelId: channel, createdBy: member, triggerRoles: [role] },
    { guildId: otherGuild, channelId: id() }];
  const storedRules = [{ guildId: guild, channelId: channel, noticeChannelId: channel,
    minPeople: 2, emptySeconds: 30, triggerUsers: [member], triggerRoles: [role], createdBy: member }];
  const { rows: [owner] } = await query(`INSERT INTO pia_server.accounts(email,discord_bot_id,discord_token,discord_bot_name,rules)
    VALUES($1,$2,$3,'Legado',$4) RETURNING *`, [randomUUID() + '@example.invalid', a, seal('fixture-legacy'), JSON.stringify(external ? [] : legacyRules)]);
  let original = owner;
  if (external) {
    ({ rows: [original] } = await query(`INSERT INTO pia_server.accounts(email,rules) VALUES($1,$2) RETURNING *`,
      [randomUUID() + '@example.invalid', JSON.stringify(legacyRules)]));
  }
  const { rows: [other] } = await query(`INSERT INTO pia_server.accounts(email) VALUES($1) RETURNING *`, [randomUUID() + '@example.invalid']);
  await query(`INSERT INTO pia_server.discord_bots(account_id,slot,discord_id,name,token,recording_folder_id)
    VALUES($1,'primary',$2,'Ocupante',$3,'drive-b'),($1,'dark',$4,'Terceiro',$3,'drive-c')`, [owner.id, b, seal('fixture-bot'), c]);
  await query(`INSERT INTO pia_server.discord_guild_links(guild_id,bot_account_id,account_id,linked_by,guild_name,access_roles,default_channel_id,rules)
    VALUES($1,$2,$3,$4,'Nome original',ARRAY[$5::text],$6,$7)`,
  [guild, owner.id, original.id, member, role, channel, rules === 'null' ? null : JSON.stringify(rules === 'empty' ? [] : storedRules)]);
  await query(`INSERT INTO pia_server.discord_guild_links(guild_id,bot_account_id,account_id,linked_by,bot_slot,guild_name)
    VALUES($1,$2,$3,$4,'dark','Outro servidor')`, [otherGuild, owner.id, other.id, member]);
  const oldToken = randomBytes(32).toString('base64url');
  await query(`INSERT INTO pia_server.discord_link_requests(digest,guild_id,discord_user,bot_account_id,account_id,guild_name,expires)
    VALUES($1,$2,$3,$4,$5,'Antigo',now()+interval '10 minutes')`, [hash(oldToken), guild, member, owner.id, original.id]);
  await migrate();
  const { rows: bots } = await query('SELECT * FROM pia_server.discord_bots WHERE account_id=$1', [owner.id]);
  const slotA = bots.find(bot => bot.discord_id === a).slot;
  const slotB = bots.find(bot => bot.discord_id === b).slot;
  const reviewSlot = 'review-primary:' + a + ':' + b;
  const rows = (sql, params) => query(sql, params).then(result => result.rows);
  const held = () => rows('SELECT * FROM pia_server.discord_guild_links WHERE guild_id=$1 AND bot_account_id=$2 AND bot_slot=$3', [guild, owner.id, reviewSlot]);
  const links = () => rows('SELECT * FROM pia_server.discord_guild_links WHERE bot_account_id=$1 ORDER BY guild_id,bot_slot', [owner.id]);
  const request = (slot = slotA, bot = a, notify = () => {}) => requestGuildLink(owner.id, guild, member, 'Nome atual', notify, slot, bot);
  return { query, rows, owner, original, other, a, b, c, guild, otherGuild, member, role, channel, changedId,
    slotA, slotB, reviewSlot, oldToken, legacyRules, storedRules, held, links, request };
}

async function scenarios(t, query, postgres) {
  await migrate();
  for (const selected of ['a', 'b']) await t.test('novo /bless recupera pelo candidato ' + selected + ' e reexecuta sem duplicar', async () => {
    const f = await fixture(query);
    const [before] = await f.held();
    const slot = selected === 'a' ? f.slotA : f.slotB;
    const botId = f[selected];
    const visible = await discordBots(f.owner, () => null);
    assert.deepEqual(visible.filter(bot => bot.reviewPending).map(bot => bot.slot).sort(), [f.slotA, f.slotB].sort());
    for (const bot of visible) assert.equal(bot.guilds.some(guild => guild.id === f.guild), false);
    await assert.rejects(guildLinkRequest(f.oldToken), /inválido ou expirado/);
    await assert.rejects(confirmGuildLink(f.oldToken, f.original.id), /inválido ou expirado/);
    let notifications = 0;
    const token = await f.request(slot, botId, () => { notifications++; });
    const [pending] = await f.rows('SELECT * FROM pia_server.discord_link_requests WHERE digest=$1', [hash(token)]);
    assert.equal(pending.bot_discord_id, botId);
    assert.equal(pending.review_bot_slot, f.reviewSlot);
    assert.equal(pending.account_id, f.original.id);
    assert.equal(await confirmGuildLink(token, f.original.id), 'Nome atual');
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(notifications, 1);
    assert.deepEqual(await f.held(), []);
    const [restored] = await f.rows('SELECT * FROM pia_server.discord_guild_links WHERE guild_id=$1 AND bot_account_id=$2 AND bot_slot=$3', [f.guild, f.owner.id, slot]);
    assert.deepEqual(restored, { ...before, bot_slot: slot });
    assert.equal((await guildAccount(f.owner.id, f.guild, slot)).default_channel_id, f.channel);
    assert.equal(await guildAccount(f.owner.id, f.guild, selected === 'a' ? f.slotB : f.slotA), undefined);
    await assert.rejects(confirmGuildLink(token, f.original.id), /inválido ou expirado/);
    const beforeMigration = await f.links();
    await migrate();
    assert.deepEqual(await f.links(), beforeMigration);
    assert.equal((await discordBots(f.owner, () => null)).some(bot => bot.reviewPending), false);
    assert.equal((await f.rows('SELECT bot_slot FROM pia_server.discord_link_requests WHERE digest=$1', [hash(f.oldToken)]))[0].bot_slot, f.reviewSlot);
  });

  await t.test('conta incorreta não consome pedido nem revisão; conta original pode confirmar depois', async () => {
    const f = await fixture(query);
    const before = await f.held();
    const token = await f.request();
    await assert.rejects(confirmGuildLink(token, f.other.id), /revisão/);
    assert.deepEqual(await f.held(), before);
    assert.equal((await guildLinkRequest(token)).guild_id, f.guild);
    await confirmGuildLink(token, f.original.id);
    assert.deepEqual(await f.held(), []);
  });

  await t.test('NULL usa regras da PIA originalmente vinculada por guild; [] explícito é preservado', async () => {
    for (const rules of ['null', 'empty']) {
      const f = await fixture(query, { external: true, rules });
      const ownerBots = await discordBots(f.owner, () => null);
      assert.equal(ownerBots.some(bot => bot.reviewPending), false);
      assert.equal(JSON.stringify(ownerBots).includes(f.guild), false);
      assert.equal(JSON.stringify(ownerBots).includes(f.channel), false);
      assert.equal(JSON.stringify(ownerBots).includes(f.role), false);
      assert.deepEqual(await discordBots(f.original, () => null), []);
      assert.equal(await hasSharedLinkInReview(f.original.id), true);
      assert.equal(await hasSharedLinkInReview(f.owner.id), false);
      assert.equal(await hasSharedLinkInReview(f.other.id), false);
      const token = await f.request();
      await assert.rejects(confirmGuildLink(token, f.owner.id), /revisão/);
      await confirmGuildLink(token, f.original.id);
      assert.equal(await hasSharedLinkInReview(f.original.id), false);
      const [link] = await f.rows('SELECT * FROM pia_server.discord_guild_links WHERE guild_id=$1 AND bot_account_id=$2 AND bot_slot=$3', [f.guild, f.owner.id, f.slotA]);
      assert.deepEqual(link.rules, rules === 'empty' ? [] : [f.legacyRules[0]]);
      assert.equal(link.account_id, f.original.id);
      assert.deepEqual(link.access_roles, [f.role]);
      assert.equal(link.default_channel_id, f.channel);
    }
  });

  await t.test('outro bot, outra conta dona e outro servidor não capturam revisão; fluxo normal continua', async () => {
    const f = await fixture(query);
    const before = await f.held();
    const third = await f.request('dark', f.c);
    await confirmGuildLink(third, f.other.id);
    assert.deepEqual(await f.held(), before);
    const independent = await requestGuildLink(f.owner.id, id(), f.member, 'Independente', () => {}, f.slotA, f.a);
    await confirmGuildLink(independent, f.other.id);
    assert.deepEqual(await f.held(), before);
    await assert.rejects(requestGuildLink(f.other.id, f.guild, f.member, 'Inválido', () => {}, f.slotA, f.a), /conexão deste bot mudou/);
    await assert.rejects(f.request('dark', f.a), /conexão deste bot mudou/);
    assert.deepEqual(await f.held(), before);
  });

  await t.test('ID é conferido novamente dentro da confirmação, mesmo após a leitura pública válida', async child => {
    const f = await fixture(query);
    const before = await f.held();
    const token = await f.request();
    const originalQuery = pool.query.bind(pool);
    let changed = false;
    child.mock.method(pool, 'query', async (sql, params) => {
      const result = await originalQuery(sql, params);
      if (!changed && sql.includes('SELECT r.guild_id,r.guild_name')) {
        changed = true;
        await query('UPDATE pia_server.discord_bots SET discord_id=$3 WHERE account_id=$1 AND slot=$2', [f.owner.id, f.slotA, f.changedId]);
      }
      return result;
    });
    await assert.rejects(confirmGuildLink(token, f.original.id), /revisão/);
    assert.equal(changed, true);
    assert.deepEqual(await f.held(), before);
    assert.equal((await f.rows('SELECT 1 FROM pia_server.discord_link_requests WHERE digest=$1', [hash(token)])).length, 1);
  });

  await t.test('remoção e reutilização do slot não dão identidade ao pedido antigo', async () => {
    const f = await fixture(query);
    const before = await f.held();
    const token = await f.request();
    await saveDiscordBot(f.owner, { slot: f.slotA, remove: true });
    await query(`INSERT INTO pia_server.discord_bots(account_id,slot,discord_id,name,token) VALUES($1,$2,$3,'Novo',$4)`,
      [f.owner.id, f.slotA, f.changedId, seal('fixture-other')]);
    await assert.rejects(confirmGuildLink(token, f.original.id), /inválido ou expirado/);
    assert.deepEqual(await f.held(), before);
    const normal = await f.request(f.slotA, f.changedId);
    await confirmGuildLink(normal, f.other.id);
    assert.deepEqual(await f.held(), before);
  });

  await t.test('pedido não vinculado à revisão, expirado ou substituído por novo /bless não restaura', async () => {
    const f = await fixture(query);
    const before = await f.held();
    const unproven = randomBytes(32).toString('base64url');
    await query(`INSERT INTO pia_server.discord_link_requests(digest,guild_id,discord_user,bot_account_id,bot_slot,guild_name,expires)
      VALUES($1,$2,$3,$4,$5,'Sem ID comprovado',clock_timestamp()+interval '10 minutes')`,
    [hash(unproven), f.guild, f.member, f.owner.id, f.slotA]);
    await assert.rejects(guildLinkRequest(unproven), /inválido ou expirado/);
    await assert.rejects(confirmGuildLink(unproven, f.original.id), /inválido ou expirado/);
    const unbound = await f.request();
    await query('UPDATE pia_server.discord_link_requests SET review_bot_slot=NULL,account_id=NULL WHERE digest=$1', [hash(unbound)]);
    await assert.rejects(confirmGuildLink(unbound, f.original.id), /revisão/);
    const expired = await f.request();
    await query("UPDATE pia_server.discord_link_requests SET expires=now()-interval '1 second' WHERE digest=$1", [hash(expired)]);
    await assert.rejects(confirmGuildLink(expired, f.original.id), /inválido ou expirado/);
    const older = await f.request();
    const newer = await f.request();
    await assert.rejects(confirmGuildLink(older, f.original.id), /inválido ou expirado/);
    assert.deepEqual(await f.held(), before);
    await confirmGuildLink(newer, f.original.id);
  });

  await t.test('confirmação do segundo candidato não reutiliza revisão já recuperada pelo primeiro', async () => {
    const f = await fixture(query);
    const a = await f.request();
    const b = await f.request(f.slotB, f.b);
    await confirmGuildLink(a, f.original.id);
    await assert.rejects(confirmGuildLink(b, f.original.id), /revisão/);
    const active = (await f.links()).filter(link => link.guild_id === f.guild);
    assert.equal(active.length, 1);
    assert.equal(active[0].bot_slot, f.slotA);
    assert.equal((await f.rows('SELECT 1 FROM pia_server.discord_link_requests WHERE digest=$1', [hash(b)])).length, 1);
  });

  await t.test('vínculo básico da versão anterior pode receber dados, mas configuração divergente fica preservada', async () => {
    for (const configured of [false, true]) {
      const f = await fixture(query);
      const before = await f.held();
      await query(`INSERT INTO pia_server.discord_guild_links(guild_id,bot_account_id,account_id,bot_slot,linked_by,default_channel_id)
        VALUES($1,$2,$3,$4,$5,$6)`, [f.guild, f.owner.id, f.original.id, f.slotA, f.member, configured ? id() : null]);
      if (configured) {
        await assert.rejects(f.request(), /já está vinculado/);
        assert.deepEqual(await f.held(), before);
      } else {
        const token = await f.request();
        await confirmGuildLink(token, f.original.id);
        const [restored] = await f.rows('SELECT * FROM pia_server.discord_guild_links WHERE guild_id=$1 AND bot_account_id=$2 AND bot_slot=$3', [f.guild, f.owner.id, f.slotA]);
        assert.deepEqual(restored, { ...before[0], bot_slot: f.slotA });
      }
    }
  });

  await t.test('mudança da conta ou do vínculo ativo depois do pedido impede recuperação', async () => {
    for (const mutation of ['original', 'active']) {
      const f = await fixture(query);
      const token = await f.request();
      if (mutation === 'original') {
        await query('UPDATE pia_server.discord_guild_links SET account_id=$4 WHERE guild_id=$1 AND bot_account_id=$2 AND bot_slot=$3',
          [f.guild, f.owner.id, f.reviewSlot, f.other.id]);
      } else {
        await query(`INSERT INTO pia_server.discord_guild_links(guild_id,bot_account_id,account_id,bot_slot,linked_by)
          VALUES($1,$2,$3,$4,$5)`, [f.guild, f.owner.id, f.other.id, f.slotA, f.member]);
      }
      const before = await f.links();
      await assert.rejects(confirmGuildLink(token, f.original.id), /revisão/);
      assert.deepEqual(await f.links(), before);
    }
  });

  await t.test('mais de uma revisão candidata conserva dados sem escolher arbitrariamente', async () => {
    const f = await fixture(query);
    await query(`INSERT INTO pia_server.discord_guild_links(guild_id,bot_account_id,account_id,bot_slot,linked_by)
      VALUES($1,$2,$3,$4,$5)`, [f.guild, f.owner.id, f.other.id, 'review-primary:' + f.a + ':' + f.c, f.member]);
    const before = await f.links();
    await assert.rejects(f.request(), /não pode ser identificado/);
    assert.deepEqual(await f.links(), before);
  });

  await t.test('falha na gravação reverte restauração e mantém token utilizável', async child => {
    const f = await fixture(query, { rules: 'null' });
    const token = await f.request();
    const before = await f.held();
    const connect = pool.connect.bind(pool);
    const mock = child.mock.method(pool, 'connect', (callback) => {
      // pg.Pool.query uses connect(callback); inject only the explicit
      // transactional connect() made by changeGuildLink.
      if (typeof callback === 'function') return connect(callback);
      return connect().then(client => {
        return { release: () => client.release(), query: (sql, params) => {
          if (/DELETE FROM pia_server\.discord_link_requests\s+WHERE digest=\$1/.test(sql)) throw new Error('fixture-write-failed');
          return client.query(sql, params);
        } };
      });
    });
    await assert.rejects(confirmGuildLink(token, f.original.id), /fixture-write-failed/);
    mock.mock.restore();
    assert.deepEqual(await f.held(), before);
    await confirmGuildLink(token, f.original.id);
  });

  await t.test('PostgreSQL: duas confirmações simultâneas do mesmo token têm um único consumo', { skip: !postgres }, async () => {
    const f = await fixture(query);
    const token = await f.request();
    const results = await Promise.allSettled([confirmGuildLink(token, f.original.id), confirmGuildLink(token, f.original.id)]);
    assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
    assert.equal(results.filter(result => result.status === 'rejected').length, 1);
    assert.equal((await f.links()).filter(link => link.guild_id === f.guild).length, 1);
  });

  await t.test('PostgreSQL: candidatos concorrentes têm um único vencedor e nenhum vínculo em branco', { skip: !postgres }, async () => {
    const f = await fixture(query);
    const a = await f.request();
    const b = await f.request(f.slotB, f.b);
    const results = await Promise.allSettled([confirmGuildLink(a, f.original.id), confirmGuildLink(b, f.original.id)]);
    assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
    const links = (await f.links()).filter(link => link.guild_id === f.guild);
    assert.equal(links.length, 1);
    assert.equal(links[0].default_channel_id, f.channel);
    assert.deepEqual(links[0].rules, f.storedRules);
    assert.deepEqual(await f.held(), []);
  });

  await t.test('PostgreSQL: expiração durante espera no lock exige novo /bless', { skip: !postgres }, async () => {
    for (const stage of ['guild', 'review']) {
      const f = await fixture(query);
      const token = await f.request();
      const before = await f.held();
      const blocker = await pool.connect();
      let claim;
      try {
        await blocker.query('BEGIN');
        if (stage === 'guild') {
          await blocker.query("SELECT pg_advisory_xact_lock(hashtextextended('pia-discord:' || $1,0))", [f.guild]);
        } else {
          await blocker.query(`SELECT * FROM pia_server.discord_guild_links
            WHERE guild_id=$1 AND bot_account_id=$2 AND bot_slot=$3 FOR UPDATE`, [f.guild, f.owner.id, f.reviewSlot]);
        }
        await query("UPDATE pia_server.discord_link_requests SET expires=clock_timestamp()+interval '2 seconds' WHERE digest=$1", [hash(token)]);
        claim = confirmGuildLink(token, f.original.id).then(value => ({ value }), error => ({ error }));
        let waiting = false;
        const deadline = Date.now() + 1500;
        while (Date.now() < deadline) {
          waiting = stage === 'guild'
            ? (await query("SELECT 1 FROM pg_locks WHERE locktype='advisory' AND NOT granted")).rows.length > 0
            : (await query("SELECT 1 FROM pg_stat_activity WHERE wait_event_type='Lock' AND query LIKE 'SELECT * FROM pia_server.discord_guild_links%'" )).rows.length > 0;
          if (waiting) break;
          await new Promise(resolve => setTimeout(resolve, 10));
        }
        assert.equal(waiting, true);
        await blocker.query('SELECT pg_sleep(2.1)');
        await blocker.query('COMMIT');
        const result = await claim;
        assert.match(result.error?.message ?? '', /inválido ou expirado|já usado ou expirado/);
        assert.deepEqual(await f.held(), before);
        assert.equal((await f.rows('SELECT 1 FROM pia_server.discord_link_requests WHERE digest=$1', [hash(token)])).length, 1);
      } finally {
        await blocker.query('ROLLBACK');
        blocker.release();
        if (claim) await claim;
      }
    }
  });
}

test('recuperação review-primary em PGlite', async t => {
  const db = new PGlite();
  const query = async (sql, params) => {
    const result = !params && sql.includes(';') ? (await db.exec(sql)).at(-1) : await db.query(sql, params);
    return { ...result, rowCount: result.affectedRows || result.rows?.length || 0 };
  };
  t.mock.method(pool, 'query', query);
  t.mock.method(pool, 'connect', async () => ({ query, release() {} }));
  try { await scenarios(t, query, false); }
  finally { await db.close(); }
});

test('recuperação review-primary e corridas em PostgreSQL', { skip: process.env.PIA_TEST_PG !== '1' }, async t => {
  const unlock = await lockSunoTables(pool);
  try { await scenarios(t, pool.query.bind(pool), true); }
  finally { await unlock(); await pool.end(); }
});
