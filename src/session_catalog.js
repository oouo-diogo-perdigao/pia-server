import { migratePeople } from './podcast_people.js';
import { migrateSettings } from './podcast_settings.js';
import { migrateCampaigns, campaignData, importCampaigns, listCampaigns } from './campaigns.js';
import { attachVideos } from './session_youtube.js';
import { hash } from './state.js';
import { decorate, legacyRows, migrateLegacy } from './legacy_sessions.js';
import { eligible } from './audio_parts.js';
import { canStart, canRemove } from './session_actions.js';
import { manageable } from './recording_zip.js';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { listProcessedSessions, isServerRecording } from './server_recording.js';

export async function migrateCatalog(db) {
  await db.query(String.raw`
    CREATE TABLE IF NOT EXISTS pia_server.session_catalog (
      account_id bigint NOT NULL REFERENCES pia_server.accounts(id) ON DELETE CASCADE,
      source text NOT NULL CHECK (source IN ('recording','storage')),
      source_key text NOT NULL,
      details jsonb NOT NULL,
      updated_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY(account_id, source, source_key)
    );
    CREATE TABLE IF NOT EXISTS pia_server.session_sources (
      account_id bigint PRIMARY KEY REFERENCES pia_server.accounts(id) ON DELETE CASCADE,
      endpoint text NOT NULL, bucket text NOT NULL, public_url text NOT NULL,
      synced_at timestamptz, failed boolean NOT NULL DEFAULT false
    );
    ALTER TABLE pia_server.session_sources
      ADD COLUMN IF NOT EXISTS channel_id text,
      ADD COLUMN IF NOT EXISTS youtube jsonb NOT NULL DEFAULT '{}',
      ADD COLUMN IF NOT EXISTS youtube_checked timestamptz,
      ADD COLUMN IF NOT EXISTS youtube_failed boolean NOT NULL DEFAULT false;
  `);
  await migrateCampaigns(db);
  await migratePeople(db);
  await migrateSettings(db);
  await migrateLegacy(db);
}

function stage(account, m) {
  if (m.state === 'recording') return 'Gravando';
  if (m.publication?.status === 'published') return 'Publicada';
  if (m.processing?.status === 'failed' || m.publication?.status === 'failed' || m.lastError) return 'Falha';
  if (m.state === 'empty' || m.processing?.status === 'skipped') return 'Sem áudio';
  if (m.publication?.status === 'publishing') return 'Publicando';
  if (m.poll?.status === 'open') return 'Em votação';
  if (m.processing?.status === 'campaign') return 'Escolher mesa';
  if (m.processing?.status === 'prepared') return 'Preparada';
  if (m.processing?.status === 'processing') return 'Processando';
  if (isServerRecording(account, m)) return 'Na fila';
  if (m.zipDeletedAt) return 'ZIP excluído';
  if (m.zipTrashedAt) return 'ZIP na lixeira';
  return m.state === 'uploaded' ? 'Enviada ao Drive' : 'Aguardando envio';
}

export function recordingRows(account, items) {
  const published = new Map(listProcessedSessions(items).map(row => [row.id, row]));
  return Object.fromEntries(items.map(({meta: m}) => {
    const p = published.get(m.id);
    const info = p || m.processing || {};
    const links = {...p?.links};
    if (m.driveId && m.state === 'uploaded' && !m.zipDeletedAt && !m.zipTrashedAt) links['ZIP no Drive'] = 'https://drive.google.com/open?id=' + encodeURIComponent(m.driveId);
    const progress = m.processing?.progress;
    const code = info.season != null && info.episode != null
      ? 'S' + String(info.season).padStart(2,'0') + 'E' + String(info.episode).padStart(2,'0') : null;
    const names=[...new Set((m.tracks||[]).map(id=>m.usernames?.[id]).filter(Boolean))];
    const ms=m.durationMs || (Date.parse(m.endedAt)-Date.parse(m.startedAt));
    return [m.id, { recordingId:m.id,
      joinable:eligible(m), origin:m.craig?'Craig':m.parts?'Junção':undefined,
      fileName:m.name,stopReason:m.note, endedAt:m.endedAt,
      people:names.length?names:undefined, peopleCount:m.tracks?.length || undefined,
      seconds:ms>0?Math.round(ms/1000):undefined, failures:m.failures?.slice(-10), canStart:canStart(account,m), canRemove:canRemove(m), manageZip:manageable(m,account),
      zipState:m.zipDeletedAt ? 'Excluído' : m.zipTrashedAt ? 'Na lixeira' : undefined,
      title: p?.title || m.sessionTitle || m.name || 'Gravação', campaign: info.campaign, code,
      date: m.startedAt || p?.publishedAt, status: stage(account,m), links,
      publishedAt: p?.publishedAt, destination: p?.destination,
      phase: m.processing?.status === 'processing' ? progress?.label || m.processing.stage || m.processing.phase : undefined,
      participants: m.processing?.status === 'processing' && progress?.participantsTotal &&
        Number.isInteger(progress.participantsCompleted) ? progress.participantsCompleted + '/' + progress.participantsTotal : undefined,
      percent: m.processing?.status === 'processing' ? progress?.percent : undefined }];
  }));
}

export async function saveRows(db, id, source, rows) {
  if (!Object.keys(rows).length) return;
  await db.query(`
    INSERT INTO pia_server.session_catalog AS c(account_id,source,source_key,details)
    SELECT $1,$2,key,value FROM jsonb_each($3::jsonb)
    ON CONFLICT(account_id,source,source_key) DO UPDATE SET details=excluded.details, updated_at=now()
    WHERE c.details IS DISTINCT FROM excluded.details AND NOT (c.details ? 'removed')`, [id, source, JSON.stringify(rows)]);
}

export function inventory(storage) {
  const endpoint = new URL(storage.endpoint);
  const base = new URL(storage.publicUrl);
  if (!/^[a-f0-9]{32}(?:[.]eu|[.]fedramp)?[.]r2[.]cloudflarestorage[.]com$/.test(endpoint.hostname) ||
      [endpoint,base].some(u => u.protocol !== 'https:' || u.username || u.password || u.port || u.search || u.hash)
      || endpoint.pathname !== '/') throw new Error('Origem inválida');
  return new Promise((resolve,reject) => {
    const child = execFile('python3', [fileURLToPath(new URL('./session_inventory.py', import.meta.url))],
      {timeout:90000, maxBuffer:32*1024*1024}, (error, stdout) => {
        if (error) return reject(new Error('Falha ao listar arquivos'));
        try { resolve(JSON.parse(stdout)); } catch { reject(new Error('Inventário inválido')); }
      });
    child.stdin.on('error', reject);
    child.stdin.end(JSON.stringify(storage));
  });
}

export async function refreshStorage(db, resolveConfig) {
  const {rows} = await db.query("SELECT * FROM pia_server.session_sources WHERE synced_at IS NULL OR synced_at < now() - interval '15 minutes'");
  for (const source of rows) {
    const id = source.account_id;
    try {
      const { rows:[account] } = await db.query('SELECT * FROM pia_server.accounts WHERE id=$1',[id]);
      const value = (await resolveConfig(account)).value;
      const s = value?.storage;
      if (!s || s.endpoint !== source.endpoint || s.bucket !== source.bucket || s.publicUrl !== source.public_url)
        throw new Error('Origem alterada');
      const closedFeeds = (await listCampaigns(db,id)).filter(c=>c.closed).map(c=>c.rss_key);
      const {rows:cache}=await db.query(`SELECT source_key, details->'mediaVersion' AS version,
        details->'seconds' AS seconds, details->'people' AS people FROM pia_server.session_catalog
        WHERE account_id=$1 AND source='storage' AND details ? 'mediaVersion'`,[id]);
      const rows=await inventory({...s,closedFeeds,cache:Object.fromEntries(cache.map(c=>[c.source_key,c]))});
      const keys=[...new Set(Object.entries(rows).filter(([k,r])=>k.startsWith('campaigns/') && r.links.RSS)
        .map(([,r])=>'campaigns/'+r.campaign+'/rss.xml'))];
      await importCampaigns(db,id,s,value.config,keys);
      await saveRows(db,id,'storage',rows);
      await db.query('UPDATE pia_server.session_sources SET synced_at=now(),failed=false WHERE account_id=$1',[id]);
    } catch {
      await db.query('UPDATE pia_server.session_sources SET failed=true WHERE account_id=$1',[id]);
      console.error('Falha ao atualizar o acervo de sessões.');
    }
  }
}

function mediaId(row) {
  const link = row.links?.MP3;
  if (!link) return null;
  try { return decodeURI(new URL(link).href); } catch { return link; }
}

export function combine(rows) {
  const campaigns = new Map();
  for (const {source,details} of rows) {
    if (source !== 'storage' || !details.campaign) continue;
    const info = campaigns.get(details.campaign) || {};
    info.cover ||= details.cover;
    info.closed ||= details.closed === true;
    campaigns.set(details.campaign, info);
  }
  const stored = new Map();
  const result = [];
  for (const {source, details} of rows) {
    if (source === 'storage' && mediaId(details)) stored.set(mediaId(details),details);
    else result.push(details);
  }
  for (const item of result) {
    const id = mediaId(item);
    if (!id || !stored.has(id)) continue;
    const media = stored.get(id);
    item.links = {...media.links,...item.links};
    item.storageRef=media.storageRef;
    item.seconds ??= media.seconds;
    if(media.people?.length) { item.people=media.people; item.peopleCount=media.people.length; }
    item.campaign = media.campaign || item.campaign;
    item.code ||= media.code;
    stored.delete(id);
  }
  const sessions = result.concat([...stored.values()]);
  for (const item of sessions) Object.assign(item,campaigns.get(item.campaign));
  return sessions.sort((a,b) => (b.date || '').localeCompare(a.date || '') ||
    a.title.localeCompare(b.title,'pt-BR',{numeric:true}));
}

export async function catalog(db,id) {
  const {rows} = await db.query(`SELECT source,source_key,details FROM pia_server.session_catalog
    WHERE account_id=$1 AND NOT (details ? 'removed') AND (source='recording' OR source_key LIKE 'campaigns/%' OR source_key LIKE 'Ainda sem feed/%')`,[id]);
  const {rows:[source]} = await db.query('SELECT synced_at,failed,youtube_failed,youtube,rss_pending,rss_failed FROM pia_server.session_sources WHERE account_id=$1',[id]);
  const {youtube={},...metadata} = source || {};
  const videos = Object.entries(youtube).map(([id,title])=>({id,title}));
  const keys = new Map();
  for (const row of rows) {
    if (row.source==='storage') {
      keys.set(hash(row.source_key),row.source_key);
      delete row.details.mediaVersion;
      row.details.storageRef=hash(row.source_key);
      row.details.canRemove=true;
    }
  }
  const sessions=attachVideos(combine(rows),videos);
  const campaigns=await campaignData(db,id,sessions);
  decorate(sessions,await legacyRows(db,id),keys);
  return {sessions,campaigns,source:source && metadata};
}
