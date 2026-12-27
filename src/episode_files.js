// Ajusta os arquivos já publicados quando um episódio muda de nome, número ou campanha.
// Os endereços e o identificador do episódio não mudam, para manter os links e não duplicar nos aplicativos.
import {rss} from './campaigns.js';

const crossed=m=>m.origins.some(key=>key!==m.target);
const campaign=m=>({name:m.name,link:m.link,players:m.players});
const pending=`SELECT m.account_id,m.audio,m.target,m.season,m.episode,m.origins,m.item,m.title,m.files,m.updated_at::text AS version,
  c.name,c.link,c.players FROM pia_server.episode_moves m
  JOIN pia_server.campaigns c ON c.account_id=m.account_id AND c.rss_key=m.target`;

// Roda com a conta bloqueada, antes de reaplicar os feeds.
export async function correctFiles(db,id,storage,run=rss) {
  const {rows}=await db.query(pending+" WHERE m.account_id=$1 AND m.files<>'done' ORDER BY m.updated_at,m.audio",[id]);
  for (const m of rows) {
    let result;
    try {
      result=await run(storage,{action:'files',audio:m.audio,item:m.item,title:m.title,
        cast:m.files==='cast' && crossed(m),campaign:campaign(m)});
    } catch {
      // O feed ainda recebe o nome e o número novos. Os arquivos ficam para a próxima verificação.
      console.error('Falha ao ajustar os arquivos de um episódio.');
      continue;
    }
    await db.query("UPDATE pia_server.episode_moves SET item=$3,files='done' WHERE account_id=$1 AND audio=$2",[id,m.audio,result.item]);
    // A página de transcrições usa estes textos.
    await db.query('UPDATE pia_server.campaigns SET page=NULL WHERE account_id=$1 AND rss_key=ANY($2::text[])',[id,[m.target,...m.origins]]);
  }
}

const waiting=new Map();
// Regravar o MP3 leva mais tempo, por isso roda à parte e sem bloquear a conta.
export async function retagEpisodes(pool,resolveConfig,{run=rss,stopped=()=>false,now=Date.now}={}) {
  const {rows}=await pool.query(pending+" WHERE m.retag AND m.files='done' ORDER BY m.updated_at,m.audio");
  let updated=0;
  for (const m of rows) {
    const key=m.account_id+' '+m.audio;
    if (stopped()) break;
    if (waiting.get(key)>now()) continue;
    try {
      const {rows:[account]}=await pool.query('SELECT * FROM pia_server.accounts WHERE id=$1',[m.account_id]);
      const {rows:[source]}=await pool.query('SELECT * FROM pia_server.session_sources WHERE account_id=$1',[m.account_id]);
      const storage=(await resolveConfig(account)).value?.storage;
      if (!storage || !source || storage.endpoint!==source.endpoint || storage.bucket!==source.bucket || storage.publicUrl!==source.public_url)
        throw new Error('Origem alterada');
      const {bytes}=await run(storage,{action:'tags',audio:m.audio,target:m.target,season:m.season,episode:m.episode,
        title:m.title,item:m.item,cast:crossed(m),campaign:campaign(m)},15*60000);
      waiting.delete(key);
      // Se o episódio mudou de novo enquanto o áudio era regravado, a próxima rodada refaz com os dados novos.
      const {rowCount,affectedRows}=await pool.query(`UPDATE pia_server.episode_moves SET retag=false,bytes=$4
        WHERE account_id=$1 AND audio=$2 AND updated_at=$3::timestamptz`,[m.account_id,m.audio,m.version,bytes]);
      if (!(rowCount ?? affectedRows)) continue;
      await pool.query('UPDATE pia_server.session_sources SET rss_pending=true WHERE account_id=$1',[m.account_id]);
      updated++;
    } catch {
      waiting.set(key,now()+60*60000);
      console.error('Falha ao atualizar os dados do áudio de um episódio.');
    }
  }
  return updated;
}
