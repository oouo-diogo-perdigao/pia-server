import {createWriteStream} from 'node:fs';
import {statfs,rename,unlink,stat} from 'node:fs/promises';
import {pipeline} from 'node:stream/promises';
import {join,basename} from 'node:path';
import {recordingAccess} from './drive.js';
import {findRecording,patchRecording,prepareRecording} from './queue.js';
import {hasPendingAnnouncement,isServerRecording} from './server_recording.js';

const busy=new Set();
export async function exclusive(account,id,fn) {
  const key=account.id+'/'+id;
  if (busy.has(key)) throw new Error('Já existe uma ação em andamento para esta sessão.');
  busy.add(key);
  try {return await fn();} finally {busy.delete(key);}
}

export function canStart(account,m) {
  if (!account.pro || !account.server_processing || m.state!=='uploaded' || !m.driveId || !m.folderId ||
    m.zipDeletedAt || m.zipTrashedAt || m.poll || m.publication || m.removing) return false;
  return !isServerRecording(account,m) || m.processing?.status==='failed';
}

export function resumeKind(account,m) {
  if (!account.pro || !account.server_processing || m.removing) return null;
  if (m.publication?.status==='published' && m.publication.announced===false && hasPendingAnnouncement(m)) return 'announcement';
  if (m.publication?.status==='failed' && m.poll?.status==='closed' && m.poll.winner?.label &&
      m.processing?.artifactId && m.processing.statePath) return 'publish';
  if (m.processing?.status==='failed' && canStart(account,m)) return 'prepare';
  return null;
}

export function steps(account,m) {
  const p=m.processing||{}, pub=m.publication||{};
  const kind=resumeKind(account,m);
  const published=pub.status==='published';
  const failed=published ? pub.announced===false : pub.status==='failed'||p.status==='failed'||!!m.lastError;
  const current=published ? (pub.announced ? 13 : 12) :
    pub.status ? (Number.isInteger(pub.stageIndex)?pub.stageIndex:7)+1 :
    m.poll || p.status==='prepared' ? 7 : p.stageIndex ?? 0;
  return {current,failed,kind,at:m.failures?.at(-1)?.at,
    reason:failed ? m.failures?.at(-1)?.reason || m.lastError || p.error : undefined,
    progress:!pub.status && p.status==='processing'?p.progress:undefined,
    label:!pub.status && !m.poll ? p.stage || (m.state==='recording'?'Gravando':'Aguardando processamento'):undefined,
    stopped:p.status==='skipped' || m.state==='empty'};
}

export function canRemove(m) {
  if (m.removing || ['recording','queued'].includes(m.state)) return false;
  if (m.publication?.status==='published') return true;
  return !m.poll && !m.publication &&
    !['waiting','processing','campaign','prepared'].includes(m.processing?.status) &&
    (m.processingMode!=='server'||['failed','skipped'].includes(m.processing?.status));
}

export async function driveFile(account,m,sidecar=false,deps={}) {
  const id=sidecar?m.sidecarId:m.driveId;
  if (!id || !/^[\w-]+$/.test(id) || !m.folderId) throw new Error('Arquivo sem vínculo válido no Drive.');
  const headers=await (deps.access||recordingAccess)(account,m.driveAccount);
  const url='https://www.googleapis.com/drive/v3/files/'+id+'?supportsAllDrives=true';
  const r=await (deps.send||fetch)(url+'&fields=id,name,size,md5Checksum,parents,mimeType,trashed,capabilities(canTrash,canDownload)',
    {headers,redirect:'error',signal:AbortSignal.timeout(15000)});
  if (!r.ok) throw new Error('Arquivo não encontrado ou sem acesso no Drive vinculado.');
  const file=await r.json();
  const valid=sidecar ? file.mimeType==='application/json' && /[.]json$/i.test(file.name)
    : ['application/zip','application/x-zip-compressed'].includes(file.mimeType) && /[.]zip$/i.test(file.name);
  if (!sidecar && m.checksum && file.md5Checksum && m.checksum!==file.md5Checksum) throw Error('O ZIP foi substituído no Drive. Importe uma nova cópia.');
  if (file.id!==id || !file.parents?.includes(m.folderId) || !valid) throw new Error('Arquivo ou pasta divergente no Drive.');
  return {file,headers,url};
}

function validateZip(file) {
  if (file.trashed || file.capabilities?.canDownload===false) throw new Error('O ZIP não está disponível para download.');
  const size=Number(file.size);
  if (!Number.isSafeInteger(size)||size<=0||size>8*1024**3) throw new Error('ZIP vazio ou acima do limite de 8 GiB.');
  return size;
}

export async function enqueueRecording(account,id,ready,deps={}) {
  if (typeof id!=='string') throw new Error('Sessão inválida.');
  return exclusive(account,id,async()=>{
    const find=deps.find||findRecording;
    const item=find(account,id);
    if (deps.resume) {
      const kind=item && resumeKind(account,item.meta);
      if (!kind || kind!==deps.resume || item.meta.failures?.at(-1)?.at!==deps.at)
        throw new Error('A etapa mudou. Atualize a sessão.');
      if (kind!=='prepare') {
        await ready(item);
        const fresh=find(account,id);
        if (!fresh || resumeKind(account,fresh.meta)!==kind || fresh.meta.failures?.at(-1)?.at!==deps.at)
          throw new Error('A sessão mudou.');
        if (kind==='announcement') return deps.announce(account,fresh);
        (deps.patch||patchRecording)(fresh.dir,{publication:{...fresh.meta.publication,status:'publishing'}});
        return;
      }
    }
    if (!item || !canStart(account,item.meta)) throw new Error('A sessão está indisponível, já entrou na fila ou falta habilitar o processamento no servidor.');
    await ready(item);
    validateZip((await driveFile(account,item.meta,false,deps)).file);
    const fresh=find(account,id);
    if (!fresh || !canStart(account,fresh.meta) || fresh.meta.driveId!==item.meta.driveId) throw new Error('A gravação mudou. Atualize a lista.');
    await deps.ensurePanel?.(fresh);
    (deps.patch||patchRecording)(item.dir,{processingMode:'server',manualProcessing:true,lastError:null,
      processing:{status:'waiting',stage:'Na fila',updatedAt:new Date().toISOString()}});
  });
}

export async function prepareServerArchive(account,item,deps={}) {
  const {dir,meta:m}=item;
  if (!m.manualProcessing || m.state!=='uploaded') return prepareRecording(account,item);
  if (!m.name || basename(m.name)!==m.name || /[/\\]/.test(m.name) || !/[.]zip$/i.test(m.name)) throw new Error('Nome de ZIP inválido.');
  if(m.craig&&!deps.raw){
    const {normalizeCraig}=await import('./audio_parts.js');
    patchRecording(dir,{processing:{status:'processing',stage:'Preparando faixas do Craig'}});
    return normalizeCraig(account,item);
  }
  const archive=join(dir,m.name);
  const {file,headers,url}=await driveFile(account,m,false,deps);
  const size=validateZip(file);
  if ((await stat(archive).catch(()=>null))?.size===size) return {archive};
  const disk=await statfs(dir);
  if (disk.bavail*disk.bsize<size+1024**3) throw new Error('Espaço insuficiente.');
  const temp=archive+'.partial.zip';
  (deps.patch||patchRecording)(dir,{processing:{status:'processing',stage:'Baixando ZIP do Drive'}});
  const response=await (deps.send||fetch)(url+'&alt=media',{headers,redirect:'error',signal:AbortSignal.timeout(1800000)});
  if (!response.ok || !response.body) throw new Error('Download indisponível.');
  let received=0;
  try {
    await pipeline(response.body,async function* (chunks) {
      for await (const chunk of chunks) {
        received+=chunk.length;
        if (received>size) throw new Error('Tamanho divergente.');
        yield chunk;
      }
    },createWriteStream(temp,{flags:'wx',mode:0o600}));
    if (received!==size) throw new Error('Download incompleto.');
    await rename(temp,archive);
    return {archive};
  } finally {await unlink(temp).catch(()=>{});}
}
