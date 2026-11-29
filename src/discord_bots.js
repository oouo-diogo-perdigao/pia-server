import { randomUUID } from 'node:crypto';
import { ChannelType, PermissionFlagsBits } from 'discord.js';
import { pool, seal } from './db.js';
import { snowflake, validateRules } from './state.js';

export async function identifyDiscordBot(token, request = fetch) {
  if (!/^[\w.-]{30,180}$/.test(token)) throw new Error('Token do bot inválido.');
  let response;
  try {
    response = await request('https://discord.com/api/v10/users/@me', {
      headers: { Authorization: 'Bot ' + token }, signal: AbortSignal.timeout(10000),
    });
  } catch {
    throw new Error('Não foi possível verificar o token com o Discord. Tente novamente.');
  }
  if (response.status === 401 || response.status === 403) throw new Error('O Discord não aceitou o token do bot.');
  if (!response.ok) throw new Error('O Discord está indisponível para verificar o token. Tente novamente.');
  const bot = await response.json().catch(() => null);
  if (!bot?.bot || !snowflake.test(bot.id || '')) throw new Error('O Discord não identificou um bot com este token.');
  return bot;
}

export async function saveDiscordBot(account, data) {
  const slot = data.slot === 'new' ? randomUUID() : data.slot ?? 'primary';
  if (typeof slot !== 'string' || !/^(primary|dark|[0-9a-f-]{36})$/.test(slot)) throw new Error('Bot Discord inválido.');
  const primary = slot === 'primary';
  const name = typeof data.name === 'string' ? data.name.trim() : '';
  if (name.length > 80 || (data.slot === 'new' && !name)) throw new Error('Informe um nome de até 80 caracteres para o bot.');
  const token = typeof data.token === 'string' ? data.token.trim() : '';
  const remove = data.remove === true && !primary;
  const bot = remove || (!token && data.slot !== 'new' && name) ? null : await identifyDiscordBot(token);
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    const { rows: [owner] } = await db.query('SELECT discord_bot_id FROM pia_server.accounts WHERE id=$1 FOR UPDATE', [account.id]);
    if (remove || (primary && bot && owner.discord_bot_id !== bot.id)) {
      await db.query('DELETE FROM pia_server.discord_link_requests WHERE bot_account_id=$1 AND bot_slot=$2', [account.id, slot]);
      await db.query('DELETE FROM pia_server.discord_guild_links WHERE bot_account_id=$1 AND bot_slot=$2', [account.id, slot]);
    }
    if (remove) {
      await db.query('DELETE FROM pia_server.discord_bots WHERE account_id=$1 AND slot=$2', [account.id, slot]);
    } else if (!bot) {
      const updated = primary
        ? await db.query('UPDATE pia_server.accounts SET discord_bot_name=$2 WHERE id=$1 AND discord_token IS NOT NULL', [account.id, name])
        : await db.query('UPDATE pia_server.discord_bots SET name=$3 WHERE account_id=$1 AND slot=$2', [account.id, slot, name]);
      if (!updated.rowCount) throw new Error('Bot Discord não encontrado.');
    } else {
      await db.query("SELECT pg_advisory_xact_lock(hashtextextended('pia-discord-bot:' || $1, 0))", [bot.id]);
      const duplicate = await db.query(`SELECT 1 FROM pia_server.accounts WHERE discord_bot_id=$1 AND (id<>$2 OR $3<>'primary')
        UNION ALL SELECT 1 FROM pia_server.discord_bots WHERE discord_id=$1 AND (account_id<>$2 OR slot<>$3)`,
      [bot.id, account.id, slot]);
      if (duplicate.rowCount) throw new Error('Este bot já está cadastrado em outra conexão.');
      if (primary) {
        await db.query(`UPDATE pia_server.accounts SET discord_token=$2, discord_bot_id=$3,
          discord_bot_name=COALESCE(NULLIF($4,''),discord_bot_name,$5) WHERE id=$1`,
        [account.id, seal(token), bot.id, name, bot.username || 'PIA']);
      } else if (data.slot === 'new' || slot === 'dark') {
        const saved = await db.query(`INSERT INTO pia_server.discord_bots(account_id,slot,name,token,discord_id)
          VALUES($1,$2,$3,$4,$5) ON CONFLICT(account_id,slot) DO UPDATE
          SET name=COALESCE(NULLIF($6,''),discord_bots.name),token=EXCLUDED.token
          WHERE discord_bots.discord_id=EXCLUDED.discord_id`,
        [account.id, slot, name || (slot === 'dark' ? 'PIA Darth' : bot.username), seal(token), bot.id, name]);
        if (!saved.rowCount) throw new Error('O token pertence a outro bot. Cadastre-o separadamente.');
      } else {
        const saved = await db.query(`UPDATE pia_server.discord_bots SET token=$4,name=COALESCE(NULLIF($5,''),name)
          WHERE account_id=$1 AND slot=$2 AND discord_id=$3`, [account.id, slot, bot.id, seal(token), name]);
        if (!saved.rowCount) throw new Error('O token pertence a outro bot ou este cadastro foi removido.');
      }
    }
    await db.query('COMMIT');
  } catch (error) {
    await db.query('ROLLBACK');
    if (error.code === '23505') throw new Error('Este bot já está cadastrado em outra conexão.');
    throw error;
  } finally {
    db.release();
  }
  return { ok: true, slot };
}

export async function discordBots(account, getRuntime) {
  const { rows: bots } = await pool.query('SELECT slot,name,discord_id FROM pia_server.discord_bots WHERE account_id=$1 ORDER BY name,slot', [account.id]);
  if (account.discord_token) bots.unshift({ slot: 'primary', name: account.discord_bot_name || 'PIA', discord_id: account.discord_bot_id });
  const { rows: links } = await pool.query(`SELECT guild_id,guild_name,bot_slot,account_id,default_channel_id,rules
    FROM pia_server.discord_guild_links WHERE bot_account_id=$1`, [account.id]);
  return bots.map(({ slot, name, discord_id }) => {
    const runtime = getRuntime(slot);
    const connected = runtime?.client.isReady() || false;
    const application = runtime?.client.application?.id || discord_id;
    const botLinks = new Map(links.filter((link) => link.bot_slot === slot).map((link) => [link.guild_id, link]));
    const liveGuilds = connected ? runtime.client.guilds.cache : new Map();
    const guildIds = new Set([...liveGuilds.keys(), ...botLinks.keys()]);
    return {
      slot, name, connected, error: runtime?.error || runtime?.commandsError || '',
      inviteUrl: application ? 'https://discord.com/oauth2/authorize?' + new URLSearchParams({
        client_id: application, scope: 'bot applications.commands', integration_type: '0',
        permissions: (PermissionFlagsBits.ViewChannel | PermissionFlagsBits.SendMessages |
          PermissionFlagsBits.Connect | PermissionFlagsBits.ReadMessageHistory).toString(),
      }) : null,
      guilds: [...guildIds].map((id) => {
        const guild = liveGuilds.get(id);
        const link = botLinks.get(id);
        const ownLink = link?.account_id === account.id;
        return { id, name: guild?.name || link?.guild_name || id, present: Boolean(guild),
          linked: Boolean(link), ownLink, defaultChannelId: ownLink ? link.default_channel_id : null,
          rules: ownLink && slot !== 'primary' ? link.rules ?? [] : undefined };
      }),
    };
  });
}

function requireGuild(runtime, guildId) {
  if (typeof guildId !== 'string' || !snowflake.test(guildId) || !runtime?.client.isReady() ||
      !runtime.client.guilds.cache.has(guildId)) throw new Error('Este bot precisa estar conectado ao servidor Discord.');
}

async function publicationChannel(runtime, guildId, channelId) {
  if (typeof channelId !== 'string' || !snowflake.test(channelId)) throw new Error('Informe um ID de canal válido.');
  const channel = await runtime.client.channels.fetch(channelId).catch(() => null);
  if (channel?.guildId !== guildId || ![ChannelType.GuildText, ChannelType.GuildAnnouncement, ChannelType.GuildVoice].includes(channel.type) ||
      !channel.permissionsFor(runtime.client.user)?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages]))
    throw new Error('Escolha um canal deste servidor em que o bot possa enviar mensagens.');
  return channel;
}

export async function testDiscordGuild(account, runtime, guildId) {
  requireGuild(runtime, guildId);
  const { rows: [link] } = await pool.query(`SELECT l.default_channel_id FROM pia_server.discord_guild_links l
    WHERE l.bot_account_id=$1 AND l.bot_slot=$2 AND l.guild_id=$3 AND l.account_id=$1`,
  [account.id, runtime.slot, guildId]);
  if (!link?.default_channel_id) throw new Error('Salve o canal padrão antes de enviar uma mensagem de teste.');
  const channel = await publicationChannel(runtime, guildId, link.default_channel_id);
  const message = await channel.send({ content: 'PIA · Mensagem de teste do conector.', allowedMentions: { parse: [] } });
  return { id: message.id };
}

export async function saveDiscordGuild(account, runtime, { guildId, defaultChannelId, rules }) {
  requireGuild(runtime, guildId);
  if (rules !== undefined && runtime.slot === 'primary') throw new Error('Edite as regras da PIA em Gravações.');
  if (rules !== undefined) {
    rules = validateRules(rules);
    if (rules.some((rule) => rule.guildId !== guildId)) throw new Error('Todas as regras devem pertencer ao servidor selecionado.');
  }
  if (defaultChannelId !== undefined && defaultChannelId !== '') await publicationChannel(runtime, guildId, defaultChannelId);
  const { rowCount } = await pool.query(`UPDATE pia_server.discord_guild_links
    SET guild_name=$8, default_channel_id=CASE WHEN $5 THEN $6 ELSE default_channel_id END,
        rules=COALESCE($7,rules)
    WHERE bot_account_id=$1 AND bot_slot=$2 AND guild_id=$3 AND account_id=$4`,
  [runtime.account.id, runtime.slot, guildId, account.id, defaultChannelId !== undefined, defaultChannelId || null,
    rules === undefined ? null : JSON.stringify(rules), runtime.client.guilds.cache.get(guildId)?.name ?? null]);
  if (!rowCount) throw new Error('Vincule o servidor a esta conta com /bless.');
  return { ok: true };
}
