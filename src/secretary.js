import { pool } from './db.js';

export function preferences() {
  return { mail: false, calendar: false, lead_minutes: 10 };
}

export function configure(_account, data) {
  if (data?.mail !== false || data?.calendar !== false)
    throw new Error('Os avisos do Gmail e do Google Agenda foram desativados.');
  return { ok: true };
}

export async function pendingNotices(device) {
  const { rows } = await pool.query(`
    SELECT n.id,n.title,n.text,n.url FROM pia_server.notices n
    WHERE n.account_id=$1
      AND n.event_key NOT LIKE 'gmail:%'
      AND n.event_key NOT LIKE 'calendar:%'
      AND n.event_key NOT LIKE 'calendar-change:%'
      AND NOT EXISTS (
      SELECT 1 FROM pia_server.notice_delivery d WHERE d.device_id=$2 AND d.notice_id=n.id
    ) ORDER BY n.id LIMIT 50
  `, [device.id, device.device_id]);
  return rows;
}

export async function acknowledge(device, ids) {
  if (!Array.isArray(ids) || ids.length > 50 || ids.some((id) => typeof id !== 'string' || !/^\d{1,18}$/.test(id)))
    throw new Error('Avisos inválidos.');
  await pool.query(`
    INSERT INTO pia_server.notice_delivery(device_id,notice_id)
    SELECT $2,n.id FROM pia_server.notices n WHERE n.account_id=$1 AND n.id=ANY($3::bigint[])
    ON CONFLICT DO NOTHING
  `, [device.id, device.device_id, ids]);
  return { ok: true };
}
