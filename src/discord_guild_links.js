import { randomBytes } from 'node:crypto';
import { pool } from './db.js';
import { hash } from './state.js';
import { hasGoogleDriveAccess, isSecondaryGoogle, registry } from './connectors.js';
import { recordingFolder } from './recording_format.js';

const validToken = (token) => typeof token === 'string' && /^[A-Za-z0-9_-]{43}$/.test(token);

const confirmations = new Map();

export async function requestGuildLink(botAccount, guild, user, guildName, notify, slot, botId) {
  const token = randomBytes(32).toString('base64url');
  const digest = hash(token);
  await changeGuildLink(guild, async (db) => {
    const { rows: [owner] } = await db.query(`SELECT b.discord_id
      FROM pia_server.accounts a JOIN pia_server.discord_bots b ON b.account_id=a.id AND b.slot=$2
      WHERE a.id=$1 FOR UPDATE OF a`, [botAccount, slot]);
    if (!botId || owner?.discord_id !== botId) throw new Error('A conexão deste bot mudou. Atualize o cadastro e tente novamente.');
    const existing = await db.query('SELECT 1 FROM pia_server.discord_guild_links WHERE guild_id=$1 AND bot_account_id=$2 AND bot_slot=$3', [guild, botAccount, slot]);
    if (existing.rowCount) throw new Error('Este servidor já está vinculado. Use /unbless para trocar a conta.');
    await db.query("DELETE FROM pia_server.discord_link_requests WHERE expires <= now() AND bot_slot NOT LIKE 'review-primary:%'");
    await db.query(`INSERT INTO pia_server.discord_link_requests
      (digest,guild_id,discord_user,bot_account_id,guild_name,bot_slot,expires)
      VALUES ($1,$2,$3,$4,$5,$6,now() + interval '10 minutes')`, [digest, guild, user, botAccount, guildName, slot]);
  });
  confirmations.set(digest, notify);
  setTimeout(() => confirmations.delete(digest), 600000).unref();
  return token;
}

export async function guildLinkRequest(token) {
  if (!validToken(token)) throw new Error('Link inválido ou expirado. Execute /bless novamente.');
  const { rows: [request] } = await pool.query(`SELECT guild_id,guild_name FROM pia_server.discord_link_requests
    WHERE digest=$1 AND guild_name IS NOT NULL AND expires > now() AND bot_slot NOT LIKE 'review-primary:%'`, [hash(token)]);
  if (!request) throw new Error('Link inválido ou expirado. Execute /bless novamente.');
  return request;
}

async function changeGuildLink(guild, change) {
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    await db.query("SELECT pg_advisory_xact_lock(hashtextextended('pia-discord:' || $1, 0))", [guild]);
    const result = await change(db);
    await db.query('COMMIT');
    return result;
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  } finally { db.release(); }
}

export async function confirmGuildLink(token, accountId) {
  const { guild_id, guild_name } = await guildLinkRequest(token);
  const digest = hash(token);
  const { rowCount } = await changeGuildLink(guild_id, (db) => db.query(`
    WITH claim AS (
      DELETE FROM pia_server.discord_link_requests
      WHERE digest=$1 AND guild_id=$2 AND expires > now() AND bot_slot NOT LIKE 'review-primary:%'
      RETURNING guild_id,bot_account_id,discord_user,bot_slot,guild_name
    )
    INSERT INTO pia_server.discord_guild_links(guild_id,bot_account_id,account_id,linked_by,bot_slot,guild_name)
    SELECT guild_id,bot_account_id,$3,discord_user,bot_slot,guild_name FROM claim
    ON CONFLICT(guild_id,bot_account_id,bot_slot) DO NOTHING`, [digest, guild_id, accountId]));
  if (!rowCount) throw new Error('Link já usado ou servidor já vinculado.');
  const notify = confirmations.get(digest);
  confirmations.delete(digest);
  if (notify) void Promise.resolve().then(notify).catch(() => {});
  return guild_name;
}

export async function unlinkGuild(botAccount, guild, slot = 'primary') {
  const { rows } = await changeGuildLink(guild, (db) => db.query(`
    WITH pending AS (DELETE FROM pia_server.discord_link_requests WHERE guild_id=$1 AND bot_account_id=$2 AND bot_slot=$3)
    DELETE FROM pia_server.discord_guild_links WHERE guild_id=$1 AND bot_account_id=$2 AND bot_slot=$3 RETURNING guild_id`, [guild, botAccount, slot]));
  return rows.length > 0;
}

export async function guildAccount(botAccount, guild, slot = 'primary') {
  const { rows } = await pool.query(`SELECT a.*,l.access_roles,l.default_channel_id,
    COALESCE(l.rules,'[]'::jsonb) AS rules,
    CASE WHEN l.bot_account_id=l.account_id THEN b.recording_folder_id
      ELSE COALESCE(a.recording_folder_id,a.folder_id) END AS bot_recording_folder_id,
    CASE WHEN l.bot_account_id=l.account_id THEN b.recording_folder_name
      ELSE a.recording_folder_name END AS bot_recording_folder_name,
    CASE WHEN l.bot_account_id=l.account_id THEN b.recording_drive_account
      ELSE a.recording_drive_account END AS bot_recording_drive_account
    FROM pia_server.discord_guild_links l
    JOIN pia_server.accounts a ON a.id=l.account_id
    JOIN pia_server.discord_bots b ON b.account_id=l.bot_account_id AND b.slot=l.bot_slot
    WHERE l.bot_account_id=$1 AND l.guild_id=$2 AND l.bot_slot=$3`, [botAccount, guild, slot]);
  const account = rows[0];
  if (account) {
    const identity = account.bot_recording_drive_account;
    const state = isSecondaryGoogle(identity) ? await registry(account) : undefined;
    account.drive_ready = hasGoogleDriveAccess(account, identity, state);
  }
  return account;
}

export function botRecordingDestination(account, bot, state) {
  const folderId = bot ? bot.recording_folder_id : recordingFolder(account);
  const driveAccount = bot ? bot.recording_drive_account : account.recording_drive_account;
  return { ...account, bot_recording_folder_id: folderId || null,
    bot_recording_folder_name: (bot ? bot.recording_folder_name : account.recording_folder_name) || null,
    bot_recording_drive_account: driveAccount || null,
    drive_ready: hasGoogleDriveAccess(account, driveAccount, state) };
}


export function hasRecordingRole(interaction, roles = []) {
  const memberRoles = interaction.member?.roles;
  return roles.some((id) => Array.isArray(memberRoles) ? memberRoles.includes(id) : memberRoles?.cache?.has(id));
}

export async function setRecordingRole(botAccount, guild, role, add, slot = 'primary') {
  const update = add ? 'array_append(array_remove(access_roles,$3),$3)' : 'array_remove(access_roles,$3)';
  const { rowCount } = await pool.query(`UPDATE pia_server.discord_guild_links SET access_roles=${update}
    WHERE guild_id=$1 AND bot_account_id=$2 AND bot_slot=$4`, [guild, botAccount, role, slot]);
  if (!rowCount) throw new Error('Vincule o servidor com /bless antes de configurar cargos.');
}
