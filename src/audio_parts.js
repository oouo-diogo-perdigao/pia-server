import {randomUUID} from 'node:crypto';
import {mkdir,mkdtemp,rename,rm,statfs,stat} from 'node:fs/promises';
import {join} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {root,save} from './state.js';
import {recordingFolder,recordingName} from './recording_format.js';
import {recordingAccess,uploadRecording} from './drive.js';
import {recordings,findRecording,patchRecording} from './queue.js';
import {prepareServerArchive,exclusive} from './session_actions.js';

import {consumeUpload,startUpload} from './craig_upload.js';

const jobs=new Map();
const script=fileURLToPath(new URL('./audio_parts.py',import.meta.url));
async function audio(...args) {
  let result;
  try {
    result=JSON.parse((await promisify(execFile)('nice',['-n','15','python3',script,...args],{timeout:7200000})).stdout);
  } catch {throw Error('A leitura das faixas falhou ou excedeu duas horas. Confira espaço e formato do ZIP.');}
  if(result.error)throw Error(result.error);
  return result;
}
async function temporary(fn) {
  const tmp=await mkdtemp(join(root,'.parts-'));
  try {return await fn(tmp);} finally {await rm(tmp,{recursive:true,force:true});}
}
async function download(a,m,tmp,index) {
  const dir=join(tmp,String(index));
  await mkdir(dir);
  return (await prepareServerArchive(a,{dir,meta:{...m,manualProcessing:true,state:'uploaded',name:'part.zip'}},
    {raw:true,patch:()=>{}})).archive;
}
export async function normalizeCraig(a,item) {
  return temporary(async tmp=>{
    const source=await download(a,item.meta,tmp,0);
    const input=await audio(source);
    if(input.source!=='Craig')throw Error('O projeto do Craig mudou. Verifique a gravação.');
    if(input.guildId!==item.meta.guildId||input.channelId!==item.meta.channelId||Date.parse(input.startedAt)!==Date.parse(item.meta.startedAt))
      throw Error('O projeto do Craig mudou. Verifique a gravação.');
    const name=recordingName('Craig',item.meta.id,new Date(item.meta.startedAt));
    const dest=join(tmp,name);
    await audio(dest,item.meta.id,'continuous',source);
    const archive=join(item.dir,name);
    await rename(dest,archive);
    patchRecording(item.dir,{normalizedName:name});
    return {archive};
  });
}
export function eligible(m) {
  return m?.state==='uploaded' && !!m.driveId && !!m.folderId && !m.removing && !m.zipDeletedAt && !m.zipTrashedAt &&
    !m.publication && !m.poll && !m.processing;
}
function base(id,ctx,start,durationMs,usernames) {
  const end=new Date(Date.parse(start)+durationMs).toISOString();
  const tracks=Object.keys(usernames);
  return {...ctx,id,state:'uploaded',startedAt:new Date(start).toISOString(),endedAt:end,durationMs,tracks,usernames,
    members:Object.fromEntries(tracks.map(uid=>[uid,{}])),processingMode:'manual'};
}
async function register(a,m) {
  const dir=join(root,String(a.id),m.id);
  await mkdir(dir,{recursive:true});
  save(join(dir,'recording.json'),m);
}
async function recordingFolders(db,a) {
  const {rows}=await db.query('SELECT l.guild_id,l.bot_slot,l.bot_account_id,l.rules,b.recording_folder_id,b.recording_drive_account FROM pia_server.discord_guild_links l LEFT JOIN pia_server.discord_bots b ON b.account_id=l.bot_account_id AND b.slot=l.bot_slot WHERE l.account_id=$1',[a.id]);
  const folders=new Map();
  for(const r of rows){
    const own=r.bot_account_id===a.id;
    const folderId=own&&r.recording_folder_id||recordingFolder(a);
    if(!folderId||!/^[-\w]+$/.test(folderId))continue;
    const driveAccount=own&&r.recording_folder_id?r.recording_drive_account:a.recording_drive_account;
    const key=[driveAccount,folderId].join(':');
    if(!folders.has(key))folders.set(key,{folderId,driveAccount,links:[]});
    folders.get(key).links.push(r);
  }
  if(!folders.size)throw Error('Configure uma pasta de gravações e um canal do Discord.');
  return folders;
}
export function craigRecording(info,file,{folderId,driveAccount,links},id=randomUUID()) {
  const match=links.find(r=>r.guild_id===info.guildId && r.rules?.some(rule=>rule.channelId===info.channelId));
  const rule=match?.rules.find(rule=>rule.channelId===info.channelId);
  if(!rule?.noticeChannelId)return null;
  const ctx={...(file.driveId?{driveId:file.driveId}:{}),folderId,driveAccount,botAccountId:match.bot_account_id,botSlot:match.bot_slot,
    channelId:info.channelId,guildId:info.guildId,noticeChannelId:rule.noticeChannelId};
  const users=Object.fromEntries(Object.entries(info.tracks).map(([uid,t])=>[uid,t.username]));
  return {...base(id,ctx,info.startedAt,Math.round(info.samples/48),users),name:file.name,craig:true,checksum:file.checksum};
}
export function sameRecording(info,checksum,metas) {
  return metas.find(m=>!m.zipDeletedAt&&!m.zipTrashedAt&&(m.checksum===checksum||
    m.craig&&m.guildId===info.guildId&&m.channelId===info.channelId&&Date.parse(m.startedAt)===Date.parse(info.startedAt)));
}
async function importUpload(db,a,data,job) {
  return consumeUpload(a.id,data.id,async({path,name,checksum})=>{
    job.message='Conferindo '+name;
    const info=await audio(path);
    if(info.source!=='Craig')throw Error('Este ZIP não é uma gravação do Craig.');
    if(sameRecording(info,checksum,recordings(a).map(({meta})=>meta)))throw Error('Esta gravação já está na PIA.');
    let m;
    for(const folder of (await recordingFolders(db,a)).values()){
      m=craigRecording(info,{name,checksum},folder);
      if(m)break;
    }
    if(!m)throw Error('O canal desta gravação não tem regra de gravação com canal de aviso. Configure em Conectores / Discord e envie de novo.');
    job.message='Salvando '+name+' no Drive';
    await uploadRecording(a,path,m,()=>{});
    await register(a,m);
    return name+' foi adicionado. Para gerar o episódio, use Processar no servidor.';
  });
}
async function scan(db,a,job) {
  const folders=await recordingFolders(db,a);
  const existing=new Map(recordings(a).map(({meta})=>[meta.driveId,meta]));
  let added=0,updated=0;
  const errors=[];
  for(const {folderId,driveAccount,links} of folders.values()){
    const headers=await recordingAccess(a,driveAccount);
    let token;
    do {
      const params=new URLSearchParams({q:"'"+folderId+"' in parents and trashed=false",fields:'nextPageToken,files(id,name,size,md5Checksum)',supportsAllDrives:true,includeItemsFromAllDrives:true,pageSize:1000});
      if(token)params.set('pageToken',token);
      const res=await fetch('https://www.googleapis.com/drive/v3/files?'+params,{headers,signal:AbortSignal.timeout(30000)});
      if(!res.ok)throw Error('Drive recusou a listagem da pasta (HTTP '+res.status+').');
      const page=await res.json();
      token=page.nextPageToken;
      for(const f of page.files){
        if(!/^[^/\\]+\.zip$/i.test(f.name))continue;
        const old=existing.get(f.id);
        if(!old && !/\.aup\.zip$/i.test(f.name) && !/^craig.*\.zip$/i.test(f.name)) continue;
        if(old && (!old.craig||!eligible(old)))continue;
        if(old?.checksum && old.checksum===f.md5Checksum){
          if(old.name!==f.name){
            patchRecording(findRecording(a,old.id).dir,{name:f.name});
            updated++;
          }
          continue;
        }
        job.message='Conferindo '+f.name;
        try{
          if(old)throw Error('Conteúdo substituído. Importe como novo arquivo para preservar o histórico.');
          const source={driveId:f.id,folderId,driveAccount};
          const info=await temporary(async tmp=>audio(await download(a,source,tmp,0)));
          if(info.source!=='Craig')continue;
          const m=craigRecording(info,{driveId:f.id,name:f.name,checksum:f.md5Checksum},{folderId,driveAccount,links});
          if(!m)throw Error('Canal sem regra de gravação ou aviso nesta pasta.');
          await register(a,m);existing.set(f.id,m);added++;
        }catch(e){errors.push(f.name+' — '+safe(e));}
      }
    }while(token);
  }
  return added+' importado(s), '+updated+' atualizado(s). '+errors.join(' · ');
}
function safe(e){return e.code||e instanceof TypeError?'Falha ao acessar o Drive ou o disco.':e.message;}
function label(value){
  if(typeof value!=='string'||!value.trim()||value.length>120||/[\r\n]/.test(value))throw Error('Informe um nome de até 120 caracteres.');
  return value.trim();
}
async function merge(a,data,job) {
  const ids=data.ids;
  if(!Array.isArray(ids)||ids.length<2||ids.length>12||new Set(ids).size!==ids.length)throw Error('Selecione de 2 a 12 gravações diferentes.');
  const title=label(data.title);
  if(!['clock','continuous'].includes(data.mode))throw Error('Selecione o alinhamento das partes.');
  const locked=async i=>{
    if(i<ids.length)return exclusive(a,ids[i],()=>locked(i+1));
    const items=ids.map(id=>findRecording(a,id)?.meta);
    if(items.some(m=>m?.processing))throw Error('Há processamento anterior nesta gravação.');
    const first=items[0];
    if(!items.every(m=>eligible(m)&&['guildId','channelId','botSlot','folderId','driveAccount'].every(k=>m[k]===first[k])))
      throw Error('Use gravações disponíveis do mesmo canal, bot e pasta.');
    return temporary(async tmp=>{
      const files=[];
      if (new Set(items.map(m=>m.driveId)).size!==items.length) throw Error('A mesma gravação foi selecionada duas vezes.');
      for(const [ix,m] of items.entries()){
        job.message='Baixando parte '+(ix+1)+' de '+ids.length;
        files.push(await download(a,m,tmp,ix));
      }
      const disk=await statfs(tmp);
      if(disk.bavail*disk.bsize<10*1024**3)throw Error('Espaço insuficiente para juntar as faixas.');
      const id=randomUUID();
      const name=recordingName('PIA',id,new Date(first.startedAt));
      const path=join(tmp,name);
      job.message='Alinhando faixas e preenchendo ausências com silêncio';
      const result=await audio(path,id,data.mode==='clock'?'clock':'continuous',...files);
      const {folderId,driveAccount,channelId,guildId,botSlot,botAccountId,noticeChannelId}=first;
      const m={...base(id,{folderId,driveAccount,channelId,guildId,botSlot,botAccountId,noticeChannelId},first.startedAt,result.durationMs,result.usernames),
        name,parts:ids,sessionTitle:title};
      if ((await stat(path)).size>8*1024**3)throw Error('O ZIP unido supera o limite de 8 GiB. Selecione menos partes.');
      job.message='Salvando novo ZIP no Drive';
      await uploadRecording(a,path,m,()=>{});
      await register(a,m);
      return 'Junção concluída — '+title+'. Os originais foram mantidos.';
    });
  };
  return locked(0);
}
export async function partsRequest(db,a,data,refresh) {
  const job=jobs.get(a.id);
  if(data.action==='status')return {ok:true,...job};
  if(!a.pro||!a.server_processing)throw Error('Habilite o processamento no servidor.');
  if(job?.running)throw Error('Há uma importação ou junção em andamento.');
  if(data.action==='rename')return exclusive(a,data.id,async()=>{
    const item=findRecording(a,data.id);
    if(!eligible(item?.meta))throw Error('Gravação indisponível.');
    patchRecording(item.dir,{sessionTitle:label(data.title)});
    await refresh();return {ok:true};
  });
  if(data.action==='upload')return {ok:true,...await startUpload(a.id,data)};
  if(!['scan','merge','import'].includes(data.action))throw Error('Ação inválida.');
  const next={running:true,message:'Iniciando…'};
  jobs.set(a.id,next);
  void (async()=>{
    try {
      next.message=await (data.action==='scan'?scan(db,a,next):data.action==='import'?importUpload(db,a,data,next):merge(a,data,next));
      await refresh();
    } catch(e){next.message=safe(e);next.failed=true;}
    finally{next.running=false;}
  })();
  return {ok:true,...next};
}
