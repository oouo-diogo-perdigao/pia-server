import {randomUUID} from 'node:crypto';
import {readFileSync,realpathSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {request as https} from 'node:https';
import {locked,rss} from './campaigns.js';
import {canRemove,driveFile,exclusive} from './session_actions.js';
import {findRecording} from './queue.js';
import {catalog} from './session_catalog.js';
import {hash,root} from './state.js';

const reviews=new Map();
const ttl=5*60*1000;

export function sessionName(row) {
  const parts=/^S(\d+)E(\d+)$/i.exec(row.code||'');
  if (!parts) return row.title;
  const [,s,e]=parts;
  const title=row.title.replace(/^S(\d+)E(\d+)\s*[-–—]\s*/i,
    (whole,a,b)=>+a===+s && +b===+e?'':whole);
  return 'S'+s.padStart(2,'0')+'E'+e.padStart(2,'0')+' - '+title;
}

export function requireConfirmation(review,input,now=Date.now()) {
  if (!review || review.until<now || input.confirm!==review.name || input.token!==review.token)
    throw new Error('Digite o nome exato da sessão ou reabra a confirmação.');
}

export async function clearWorker(account,recordingId) {
  const ctx=JSON.parse(process.env.PIA_PODCAST_APP_CONTEXT);
  const body=JSON.stringify({account:String(account.id),recordingId});
  await new Promise((resolve,reject)=>{
    const fail=()=>reject(new Error('O serviço de áudio está ocupado ou indisponível. Tente novamente.'));
    const req=https(new URL('/remove-job',ctx.url),{method:'POST',timeout:30000,
      ca:readFileSync('/run/podcast-client/tls.crt'),
      headers:{Authorization:'Bearer '+ctx.token,'Content-Length':Buffer.byteLength(body)}},
      res=>{res.resume();if(res.statusCode===204)resolve();else fail();});
    req.on('timeout',()=>req.destroy()).on('error',fail);
    req.end(body);
  });
}

async function resolvePlan(db,account,storage,input,ready) {
  const {sessions,source}=await catalog(db,account.id);
  if (source?.rss_pending || source?.rss_failed) throw new Error('Aguarde a sincronização dos feeds.');
  const candidates=sessions.filter(s=>s.canRemove && (s.recordingId||s.storageRef)===input.id);
  if (candidates.length!==1) throw new Error('Sessão indisponível ou em andamento.');
  const row=candidates[0];
  const recording=row.recordingId ? findRecording(account,row.recordingId) : null;
  if (row.recordingId && (!recording || !canRemove(recording.meta) || !ready(recording)))
    throw new Error('Aguarde o término do processamento da sessão.');
  const drive=[];
  if (recording) {
    const m=recording.meta;
    if (m.id!==row.recordingId || !/^[a-f0-9-]{36}$/.test(m.id) ||
        realpathSync(recording.dir)!==join(realpathSync(root),String(account.id),m.id))
      throw new Error('Origem local inválida.');
    for (const sidecar of [false,true]) {
      if (sidecar ? !m.sidecarId : !m.driveId || m.zipDeletedAt) continue;
      const d=await driveFile(account,m,sidecar);
      if (!d.file.trashed && !d.file.capabilities?.canTrash) throw new Error('Sem permissão para mover o arquivo à lixeira.');
      drive.push(d);
    }
  }
  const audio=row.links?.MP3;
  let job,preview;
  if (row.storageRef) {
    const {rows}=await db.query("SELECT source_key FROM pia_server.session_catalog WHERE account_id=$1 AND source='storage' AND NOT (details ? 'removed')",[account.id]);
    const stem=rows.find(r=>hash(r.source_key)===row.storageRef)?.source_key;
    if (!stem) throw new Error('Arquivo não encontrado no catálogo.');
    const original=stem.split('/').slice(0,2).join('/')+'/rss.xml';
    const feeds=new Set();
    if (original.startsWith('campaigns/') && row.links?.RSS) feeds.add(original);
    if (row.campaignKey) feeds.add(row.campaignKey);
    const {rows:[move]}=await db.query('SELECT origins FROM pia_server.episode_moves WHERE account_id=$1 AND audio=$2',[account.id,audio]);
    for (const key of move?.origins || []) feeds.add(key);
    job={stem,audio,feeds:[...feeds]};
    preview=await rss(storage,{...job,action:'preview'});
  } else if (audio) throw new Error('Aguarde o inventário do R2 antes de excluir este episódio.');
  const name=sessionName(row);
  const signature=hash(JSON.stringify([input.id,name,row.storageRef,preview?.fingerprint,
    drive.map(d=>[d.file.id,d.file.name,d.file.size,d.file.trashed])]));
  return {recording,row,drive,job,preview,name,signature};
}

export async function sessionRemoval(pool,account,config,input,ready) {
  const id=account.id;
  if (typeof input.id!=='string' || !input.id || !['preview','remove'].includes(input.action))
    throw new Error('Selecione uma sessão.');
  const key=id+'/'+input.id;
  for (const [k,v] of reviews) if(v.until<Date.now()) reviews.delete(k);
  return exclusive(account,input.id,()=>locked(pool,account,config,async(db,source,storage)=>{
    const review=reviews.get(key);
    if (input.action==='remove') requireConfirmation(review,input);
    const {recording,row,drive,job,preview,name,signature}=await resolvePlan(db,account,storage,input,ready);
    if (input.action==='preview') {
      const token=randomUUID();
      reviews.set(key,{name,signature,token,until:Date.now()+ttl});
      return {name,token,files:preview?.objects||[],feeds:preview?.feeds||[],transcript:preview?.transcript,
        drive:drive.map(d=>d.file.name),local:Boolean(recording),video:Boolean(row.links?.YouTube)};
    }
    requireConfirmation(review,input);
    if (review.signature!==signature) throw new Error('Os arquivos mudaram. Reabra a confirmação.');
    reviews.delete(key);
    const audio=row.links?.MP3;
    if (recording && !ready(recording)) throw new Error('Sessão ocupada.');
    if (recording?.meta.processing || recording?.meta.publication) await clearWorker(account,row.recordingId);
    for (const {file,url,headers} of drive) {
      if (file.trashed) continue;
      const response=await fetch(url+'&fields=id,trashed',{method:'PATCH',headers:{...headers,'Content-Type':'application/json'},
        body:JSON.stringify({trashed:true}),signal:AbortSignal.timeout(20000),redirect:'error'});
      const result=response.ok && await response.json();
      if (result?.id!==file.id || result.trashed!==true) throw new Error('O Drive não confirmou o envio à lixeira. Confira e tente novamente.');
    }
    if (job) await rss(storage,{...job,action:'remove',fingerprint:preview.fingerprint});
    // The tombstones prevent a concurrent stale inventory from restoring deleted entries.
    await db.query("UPDATE pia_server.session_catalog SET details='{\"removed\":true}',updated_at=now() WHERE account_id=$1 AND ((source='recording' AND source_key=$2) OR (source='storage' AND source_key=$3))",[id,row.recordingId,job?.stem]);
    if (audio) await db.query("DELETE FROM pia_server.episode_moves WHERE account_id=$1 AND audio=$2",[id,audio]);
    // A página pode mostrar o episódio com outro nome ou em outra campanha. O valor vazio pede uma página nova até em campanha finalizada.
    if (job?.feeds.length) {
      await db.query("UPDATE pia_server.campaigns SET page='' WHERE account_id=$1 AND rss_key=ANY($2::text[])",[id,job.feeds]);
      await db.query('UPDATE pia_server.session_sources SET rss_pending=true WHERE account_id=$1',[id]);
    }
    if (recording) rmSync(recording.dir,{recursive:true});
    return {ok:true};
  }));
}
