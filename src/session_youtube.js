import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';

const run = promisify(execFile);
const normalize = value => value.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim();

function key(title) {
  const match = /^s(\d+)e(\d+)\s*[-–—:]\s*(.+)$/i.exec(title.trim());
  if (!match) return null;
  const name = normalize(match[3]);
  return name && [Number(match[1]), Number(match[2]), name].join(':');
}

function unique(list, identify) {
  const index = new Map();
  for (const item of list) {
    const id = identify(item);
    if (id) index.set(id,index.has(id) ? null : item);
  }
  return index;
}

export function attachVideos(sessions,videos) {
  const rows = unique(sessions.filter(s=>s.links?.MP3 && s.code),s=>key(s.code+' - '+s.title));
  const uploads = unique(videos,v=>key(v.title));
  for (const [k,row] of rows) {
    const id = uploads.get(k)?.id;
    if (row && typeof id === 'string' && /^[A-Za-z0-9_-]{11}$/.test(id))
      row.links.YouTube = 'https://www.youtube.com/watch?v=' + id;
  }
  return sessions;
}

export async function refreshVideos(db) {
  const {rows} = await db.query("SELECT account_id,channel_id FROM pia_server.session_sources WHERE channel_id IS NOT NULL AND (youtube_checked IS NULL OR youtube_checked < now() - interval '15 minutes')");
  for (const {account_id:id,channel_id:channel} of rows) {
    try {
      if (!/^UC[\w-]{22}$/.test(channel)) throw new Error('Canal inválido');
      const {stdout} = await run('python3',[fileURLToPath(new URL('./session_feed.py',import.meta.url)),channel],
        {timeout:20000,env:{PATH:process.env.PATH}});
      const updates = JSON.parse(stdout);
      if (!Object.keys(updates).length) throw new Error('Feed vazio');
      await db.query('UPDATE pia_server.session_sources SET youtube= youtube || $3::jsonb, youtube_checked=now(), youtube_failed=false WHERE account_id=$1 AND channel_id=$2',
        [id,channel,JSON.stringify(updates)]);
    } catch {
      await db.query('UPDATE pia_server.session_sources SET youtube_checked=now(),youtube_failed=true WHERE account_id=$1 AND channel_id=$2',[id,channel]);
      console.error('Não foi possível atualizar os vídeos das sessões.');
    }
  }
}
