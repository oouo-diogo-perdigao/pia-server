import { randomBytes } from 'node:crypto';
import { pool } from './db.js';
import { hash } from './state.js';

const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

function callbackBaseUrl() {
  const raw = process.env.PIA_TRAVELRPG_CALLBACK_URL?.trim();
  if (!raw) throw new Error('Integração com TravelRPG não configurada.');
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error('Integração com TravelRPG não configurada.');
  }
  if (!['https:', 'http:'].includes(parsed.protocol)) {
    throw new Error('Integração com TravelRPG não configurada.');
  }
  return parsed;
}

function buildReturnUrl(params) {
  const url = callbackBaseUrl();
  for (const [key, value] of Object.entries(params)) {
    url.searchParams.set(key, value);
  }
  return url.toString();
}

export function computeEligibility(account, link, { workerReady = false } = {}) {
  const pro = Boolean(account?.pro);
  const serverProcessing = Boolean(pro && account?.server_processing);
  const worker = Boolean(workerReady);

  if (!link) {
    return {
      linked: false,
      pro,
      serverProcessing,
      workerReady: worker,
      eligible: false,
      reason: 'not_linked',
    };
  }
  if (link.revoked_at) {
    return {
      linked: false,
      pro,
      serverProcessing,
      workerReady: worker,
      eligible: false,
      reason: 'link_revoked',
    };
  }

  const piaEnabled = Boolean(link.enabled);
  let reason = null;
  if (!pro) reason = 'pro_required';
  else if (!serverProcessing) reason = 'server_processing_disabled';
  else if (!piaEnabled) reason = 'integration_disabled_in_pia';
  else if (!worker) reason = 'worker_unavailable';

  return {
    linked: true,
    pro,
    serverProcessing,
    workerReady: worker,
    eligible: reason === null,
    reason,
  };
}

export async function linkRequest(token) {
  if (typeof token !== 'string' || !TOKEN_RE.test(token)) {
    throw new Error('Não foi possível concluir o vínculo. O pedido expirou ou é inválido. Volte ao TravelRPG e tente novamente.');
  }
  const { rows: [row] } = await pool.query(
    `SELECT travelrpg_user_id, travel_user_hint, state, expires
     FROM pia_server.travelrpg_link_requests
     WHERE digest = $1 AND expires > now() AND code_digest IS NULL AND used_at IS NULL`,
    [hash(token)],
  );
  if (!row) {
    throw new Error('Não foi possível concluir o vínculo. O pedido expirou ou é inválido. Volte ao TravelRPG e tente novamente.');
  }
  return {
    travelrpgUserId: row.travelrpg_user_id,
    travelUserHint: row.travel_user_hint,
    state: row.state,
    expiresAt: new Date(row.expires).toISOString(),
  };
}

export async function approve(token, account) {
  if (typeof token !== 'string' || !TOKEN_RE.test(token) || !account?.id) {
    throw new Error('Não foi possível concluir o vínculo. O pedido expirou ou é inválido. Volte ao TravelRPG e tente novamente.');
  }
  callbackBaseUrl();
  const code = randomBytes(32).toString('base64url');
  const { rows: [row] } = await pool.query(
    `UPDATE pia_server.travelrpg_link_requests
     SET code_digest = $2, code_expires = clock_timestamp() + interval '5 minutes', account_id = $3
     WHERE digest = $1 AND expires > clock_timestamp() AND code_digest IS NULL AND used_at IS NULL
     RETURNING state`,
    [hash(token), hash(code), account.id],
  );
  if (!row) {
    throw new Error('Não foi possível concluir o vínculo. O pedido expirou ou é inválido. Volte ao TravelRPG e tente novamente.');
  }
  return buildReturnUrl({ code, state: row.state });
}

export async function deny(token) {
  if (typeof token !== 'string' || !TOKEN_RE.test(token)) {
    throw new Error('Não foi possível concluir o vínculo. O pedido expirou ou é inválido. Volte ao TravelRPG e tente novamente.');
  }
  callbackBaseUrl();
  const { rows: [row] } = await pool.query(
    `DELETE FROM pia_server.travelrpg_link_requests
     WHERE digest = $1 AND expires > clock_timestamp() AND code_digest IS NULL AND used_at IS NULL
     RETURNING state`,
    [hash(token)],
  );
  if (!row) {
    throw new Error('Não foi possível concluir o vínculo. O pedido expirou ou é inválido. Volte ao TravelRPG e tente novamente.');
  }
  return buildReturnUrl({ error: 'access_denied', state: row.state });
}

export async function getIntegrationStatus(account, { workerReady = false } = {}) {
  const { rows: [link] } = await pool.query(
    `SELECT id, travel_user_hint, enabled, linked_at, revoked_at
     FROM pia_server.travelrpg_links
     WHERE account_id = $1 AND revoked_at IS NULL`,
    [account.id],
  );
  const eligibility = computeEligibility(account, link, { workerReady });
  return {
    linked: eligibility.linked,
    travelUserHint: link ? link.travel_user_hint : null,
    linkedAt: link ? new Date(link.linked_at).toISOString() : null,
    enabled: link ? Boolean(link.enabled) : false,
    pro: eligibility.pro,
    serverProcessing: eligibility.serverProcessing,
    workerReady: eligibility.workerReady,
    eligible: eligibility.eligible,
    reason: eligibility.reason,
  };
}

export async function setIntegrationEnabled(account, enabled, { workerReady = false } = {}) {
  if (typeof enabled !== 'boolean') {
    throw new Error('Valor inválido para enabled.');
  }
  const { rows: [updated] } = await pool.query(
    `UPDATE pia_server.travelrpg_links
     SET enabled = $2
     WHERE account_id = $1 AND revoked_at IS NULL
     RETURNING id, travel_user_hint, enabled, linked_at, revoked_at`,
    [account.id, enabled],
  );
  if (!updated) {
    throw new Error('Nenhuma conta do TravelRPG vinculada.');
  }
  const eligibility = computeEligibility(account, updated, { workerReady });
  return {
    linked: eligibility.linked,
    travelUserHint: updated.travel_user_hint,
    linkedAt: new Date(updated.linked_at).toISOString(),
    enabled: Boolean(updated.enabled),
    pro: eligibility.pro,
    serverProcessing: eligibility.serverProcessing,
    workerReady: eligibility.workerReady,
    eligible: eligibility.eligible,
    reason: eligibility.reason,
  };
}

export async function unlinkIntegration(account) {
  await pool.query(
    `UPDATE pia_server.travelrpg_links
     SET revoked_at = now(), enabled = false
     WHERE account_id = $1 AND revoked_at IS NULL`,
    [account.id],
  );
  return { ok: true };
}
