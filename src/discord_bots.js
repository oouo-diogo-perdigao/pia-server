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

export function validateBotSlot(slot) {
  if (typeof slot !== 'string' || !/^(primary|dark|[0-9a-f-]{36})$/.test(slot)) throw new Error('Bot Discord inválido.');
  return slot;
}

export async function saveDiscordBot(account, data) {
  const slot = validateBotSlot(data.slot === 'new' ? randomUUID() : data.slot);
  const name = typeof data.name === 'string' ? data.name.trim() : '';
  if (name.length > 80 || (data.slot === 'new' && !name)) throw new Error('Informe um nome de até 80 caracteres para o bot.');
  const token = typeof data.token === 'string' ? data.token.trim() : '';
  const remove = data.remove === true;
  if (remove && data.slot === 'new') throw new Error('Bot Discord inválido.');
  const bot = remove || (!token && data.slot !== 'new' && name) ? null : await identifyDiscordBot(token);
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    await db.query('SELECT id FROM pia_server.accounts WHERE id=$1 FOR UPDATE', [account.id]);
    if (remove) {
      await db.query('DELETE FROM pia_server.discord_link_requests WHERE bot_account_id=$1 AND bot_slot=$2', [account.id, slot]);
      await db.query('DELETE FROM pia_server.discord_guild_links WHERE bot_account_id=$1 AND bot_slot=$2', [account.id, slot]);
    }
    if (remove) {
      await db.query('DELETE FROM pia_server.discord_bots WHERE account_id=$1 AND slot=$2', [account.id, slot]);
    } else if (!bot) {
      const updated = await db.query('UPDATE pia_server.discord_bots SET name=$3 WHERE account_id=$1 AND slot=$2', [account.id, slot, name]);
      if (!updated.rowCount) throw new Error('Bot Discord não encontrado.');
    } else {
      await db.query("SELECT pg_advisory_xact_lock(hashtextextended('pia-discord-bot:' || $1, 0))", [bot.id]);
      const duplicate = await db.query(`SELECT 1 FROM pia_server.discord_bots WHERE discord_id=$1 AND (account_id<>$2 OR slot<>$3)`,
      [bot.id, account.id, slot]);
      if (duplicate.rowCount) throw new Error('Este bot já está cadastrado em outra conexão.');
      if (data.slot === 'new') {
        await db.query(`INSERT INTO pia_server.discord_bots(account_id,slot,name,token,discord_id)
          VALUES($1,$2,$3,$4,$5)`, [account.id, slot, name, seal(token), bot.id]);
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

export async function hasSharedLinkInReview(accountId) {
  const { rows: [result] } = await pool.query(`SELECT EXISTS (
    SELECT 1 FROM pia_server.discord_guild_links
    WHERE account_id=$1 AND bot_account_id<>account_id AND bot_slot LIKE 'review-primary:%'
  ) AS pending`, [accountId]);
  return result.pending;
}

export async function discordBots(account, getRuntime) {
  const { rows: bots } = await pool.query(`SELECT b.slot,b.name,b.discord_id,b.recording_folder_id,b.recording_folder_name,b.recording_drive_account,
    EXISTS(SELECT 1 FROM pia_server.discord_guild_links r WHERE r.bot_account_id=b.account_id AND r.account_id=$1
      AND r.bot_slot ~ '^review-primary:[0-9]{17,20}:[0-9]{17,20}$'
      AND split_part(r.bot_slot,':',2)<>split_part(r.bot_slot,':',3)
      AND b.discord_id IN (split_part(r.bot_slot,':',2),split_part(r.bot_slot,':',3))) AS review_pending
    FROM pia_server.discord_bots b WHERE b.account_id=$1 ORDER BY b.name,b.slot`, [account.id]);
  const { rows: links } = await pool.query(`SELECT guild_id,guild_name,bot_slot,account_id,default_channel_id,rules
    FROM pia_server.discord_guild_links WHERE bot_account_id=$1`, [account.id]);
  return bots.map(({ slot, name, discord_id, recording_folder_id, recording_folder_name, recording_drive_account, review_pending }) => {
    const runtime = getRuntime(slot);
    const connected = runtime?.client.isReady() || false;
    const application = runtime?.client.application?.id || discord_id;
    const botLinks = new Map(links.filter((link) => link.bot_slot === slot).map((link) => [link.guild_id, link]));
    const liveGuilds = connected ? runtime.client.guilds.cache : new Map();
    const guildIds = new Set([...liveGuilds.keys(), ...botLinks.keys()]);
    return {
      slot, name, connected, error: runtime?.error || runtime?.commandsError || '',
      reviewPending: Boolean(review_pending),
      folderId: recording_folder_id || null, folderName: recording_folder_name || null,
      recordingDriveAccount: recording_drive_account || null,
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
          rules: ownLink ? link.rules ?? [] : undefined };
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
