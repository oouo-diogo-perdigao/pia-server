import { randomBytes } from 'node:crypto';
import { pool } from './db.js';
import { hash, snowflake } from './state.js';
import { validateBotSlot } from './discord_bots.js';
import { hasGoogleDriveAccess, isSecondaryGoogle, registry } from './connectors.js';
import { recordingFolder } from './recording_format.js';

const validToken = (token) => typeof token === 'string' && /^[A-Za-z0-9_-]{43}$/.test(token);

const confirmations = new Map();

const reviewCandidates = /^review-primary:(\d{17,20}):(\d{17,20})$/;
const sameAccount = (left, right) => left != null && right != null && String(left) === String(right);
const staleReview = () => new Error('O vínculo em revisão mudou ou não pode ser identificado. Execute /bless novamente.');
const alreadyLinked = () => new Error('Este servidor já está vinculado. Use /unbless para trocar a conta.');

async function reviewLinks(db, guild, botAccount, botId) {
  const { rows } = await db.query(`SELECT * FROM pia_server.discord_guild_links
    WHERE guild_id=$1 AND bot_account_id=$2 AND bot_slot LIKE 'review-primary:%'
    ORDER BY bot_slot FOR UPDATE`, [guild, botAccount]);
  return rows.filter(({ bot_slot }) => {
    const match = reviewCandidates.exec(bot_slot);
    return match && match[1] !== match[2] && match.slice(1).includes(botId);
  });
}

async function activeLink(db, guild, botAccount, slot) {
  const { rows: [link] } = await db.query(`SELECT * FROM pia_server.discord_guild_links
    WHERE guild_id=$1 AND bot_account_id=$2 AND bot_slot=$3 FOR UPDATE`, [guild, botAccount, slot]);
  return link;
}

function canRestore(review, active) {
  // A previous partial confirmation may have created only an empty link. Do
  // not overwrite a link subsequently configured or belonging to another PIA.
  return !active || (sameAccount(review.account_id, active.account_id) &&
    active.default_channel_id === null && active.access_roles.length === 0 &&
    (active.rules === null || (Array.isArray(active.rules) && active.rules.length === 0)));
}

export async function requestGuildLink(botAccount, guild, user, guildName, notify, slot, botId) {
  validateBotSlot(slot);
  if (typeof guild !== 'string' || !snowflake.test(guild) || typeof user !== 'string' || !snowflake.test(user) ||
      typeof botId !== 'string' || !snowflake.test(botId)) throw new Error('Conexão Discord inválida.');
  const token = randomBytes(32).toString('base64url');
  const digest = hash(token);
  await changeGuildLink(guild, async (db) => {
    const { rows: [owner] } = await db.query(`SELECT b.discord_id
      FROM pia_server.accounts a JOIN pia_server.discord_bots b ON b.account_id=a.id AND b.slot=$2
      WHERE a.id=$1 FOR UPDATE OF a,b`, [botAccount, slot]);
    if (!botId || owner?.discord_id !== botId) throw new Error('A conexão deste bot mudou. Atualize o cadastro e tente novamente.');
    const held = await reviewLinks(db, guild, botAccount, botId);
    if (held.length > 1) throw staleReview();
    const review = held[0];
    const existing = await activeLink(db, guild, botAccount, slot);
    if (existing && (!review || !canRestore(review, existing))) throw alreadyLinked();
    await db.query(`DELETE FROM pia_server.discord_link_requests WHERE bot_account_id=$1
      AND expires <= now() AND bot_slot NOT LIKE 'review-primary:%'`, [botAccount]);
    // A second fresh /bless supersedes older operational requests for this bot.
    // Quarantined requests remain preserved and can never be revived.
    await db.query(`UPDATE pia_server.discord_link_requests SET expires=clock_timestamp()
      WHERE guild_id=$1 AND bot_account_id=$2 AND bot_slot=$3 AND expires > now()`, [guild, botAccount, slot]);
    await db.query(`INSERT INTO pia_server.discord_link_requests
      (digest,guild_id,discord_user,bot_account_id,guild_name,bot_slot,bot_discord_id,review_bot_slot,account_id,expires)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,clock_timestamp() + interval '10 minutes')`,
    [digest, guild, user, botAccount, guildName, slot, botId, review?.bot_slot ?? null, review?.account_id ?? null]);
  });
  confirmations.set(digest, notify);
  setTimeout(() => confirmations.delete(digest), 600000).unref();
  return token;
}

export async function guildLinkRequest(token) {
  if (!validToken(token)) throw new Error('Link inválido ou expirado. Execute /bless novamente.');
  const { rows: [request] } = await pool.query(`SELECT r.guild_id,r.guild_name FROM pia_server.discord_link_requests r
    JOIN pia_server.discord_bots b ON b.account_id=r.bot_account_id AND b.slot=r.bot_slot AND b.discord_id=r.bot_discord_id
    WHERE r.digest=$1 AND r.guild_name IS NOT NULL AND r.expires > now() AND r.bot_slot NOT LIKE 'review-primary:%'`, [hash(token)]);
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
  await changeGuildLink(guild_id, async (db) => {
    const { rows: [request] } = await db.query(`SELECT * FROM pia_server.discord_link_requests
      WHERE digest=$1 AND guild_id=$2 AND expires > clock_timestamp() AND bot_slot NOT LIKE 'review-primary:%'`, [digest, guild_id]);
    if (!request?.bot_discord_id) throw new Error('Link inválido ou expirado. Execute /bless novamente.');
    // Match saveDiscordBot's lock order: account/bot before requests and links.
    // This also prevents deletion, reassignment or an ID change during claim.
    const { rows: [bot] } = await db.query(`SELECT b.discord_id FROM pia_server.accounts a
      JOIN pia_server.discord_bots b ON b.account_id=a.id AND b.slot=$2
      WHERE a.id=$1 FOR UPDATE OF a,b`, [request.bot_account_id, request.bot_slot]);
    if (bot?.discord_id !== request.bot_discord_id) throw staleReview();
    const { rows: [claimed] } = await db.query(`SELECT * FROM pia_server.discord_link_requests
      WHERE digest=$1 AND guild_id=$2 AND expires > clock_timestamp() AND bot_slot NOT LIKE 'review-primary:%' FOR UPDATE`, [digest, guild_id]);
    if (!claimed) throw new Error('Link já usado ou expirado. Execute /bless novamente.');
    if (!sameAccount(claimed.bot_account_id, request.bot_account_id) || claimed.bot_slot !== request.bot_slot ||
        claimed.bot_discord_id !== request.bot_discord_id || claimed.review_bot_slot !== request.review_bot_slot ||
        String(claimed.account_id) !== String(request.account_id)) throw staleReview();
    const held = await reviewLinks(db, guild_id, request.bot_account_id, bot.discord_id);
    const active = await activeLink(db, guild_id, request.bot_account_id, request.bot_slot);
    if (request.review_bot_slot !== null) {
      if (held.length !== 1 || held[0].bot_slot !== request.review_bot_slot ||
          !sameAccount(held[0].account_id, request.account_id) || !sameAccount(accountId, request.account_id)) throw staleReview();
      const review = held[0];
      if (!canRestore(review, active)) throw staleReview();
      // NULL rules are filled from the originally linked PIA, not the bot owner.
      // Explicit [] and all stored metadata remain intact.
      const { rows: [restored] } = await db.query(`UPDATE pia_server.discord_guild_links l SET rules=COALESCE(l.rules,
          (SELECT COALESCE(jsonb_agg(rule ORDER BY position),'[]'::jsonb)
           FROM pia_server.accounts a, jsonb_array_elements(a.rules) WITH ORDINALITY AS entries(rule,position)
           WHERE a.id=l.account_id AND rule->>'guildId'=l.guild_id))
        WHERE l.guild_id=$1 AND l.bot_account_id=$2 AND l.bot_slot=$3 RETURNING l.*`,
      [guild_id, request.bot_account_id, review.bot_slot]);
      if (active) {
        await db.query(`UPDATE pia_server.discord_guild_links SET default_channel_id=$4,access_roles=$5,rules=$6,
          linked_by=$7,guild_name=COALESCE($8,guild_name) WHERE guild_id=$1 AND bot_account_id=$2 AND bot_slot=$3`,
        [guild_id, request.bot_account_id, request.bot_slot, restored.default_channel_id, restored.access_roles,
          JSON.stringify(restored.rules), restored.linked_by, restored.guild_name]);
        await db.query(`DELETE FROM pia_server.discord_guild_links WHERE guild_id=$1 AND bot_account_id=$2 AND bot_slot=$3`,
          [guild_id, request.bot_account_id, review.bot_slot]);
      } else {
        await db.query(`UPDATE pia_server.discord_guild_links SET bot_slot=$4
          WHERE guild_id=$1 AND bot_account_id=$2 AND bot_slot=$3`, [guild_id, request.bot_account_id, review.bot_slot, request.bot_slot]);
      }
    } else {
      // A request created before quarantine is not an authenticated selection of
      // that review record. Require a new /bless instead of creating a blank link.
      if (held.length) throw staleReview();
      if (active) throw alreadyLinked();
      await db.query(`INSERT INTO pia_server.discord_guild_links(guild_id,bot_account_id,account_id,linked_by,bot_slot,guild_name)
        VALUES($1,$2,$3,$4,$5,$6)`, [guild_id, request.bot_account_id, accountId, request.discord_user, request.bot_slot, request.guild_name]);
    }
    // Recheck at consumption as row locks/restoration can also have waited
    // beyond the deadline. Failure rolls back every preceding restoration.
    const { rowCount: consumed } = await db.query(`DELETE FROM pia_server.discord_link_requests
      WHERE digest=$1 AND expires > clock_timestamp() AND bot_discord_id=$2 RETURNING digest`, [digest, bot.discord_id]);
    if (consumed !== 1) throw new Error('Link já usado ou expirado. Execute /bless novamente.');
  });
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
