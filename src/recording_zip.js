import { recordingAccess } from './drive.js';
import { findRecording, patchRecording, needsLocalArchive } from './queue.js';
import { isServerRecording } from './server_recording.js';

const pending = new Set();

const zipSessionName=m=>m.publication?.winnerTitle || m.sessionTitle || m.name;
export function manageable(m, account) {
  return m.state === 'uploaded' && Boolean(m.folderId && m.driveId) &&
    /^[A-Za-z0-9_-]+$/.test(m.driveId) && /[.]zip$/i.test(m.name) &&
    !m.zipDeletedAt && !needsLocalArchive(m, isServerRecording(account,m)) &&
    m.poll?.status !== 'open' && m.processing?.status !== 'processing' && m.publication?.status !== 'publishing';
}

export async function manageZip(account, request, deps = {}) {
  const find = deps.find || findRecording;
  const send = deps.send || fetch;
  const {id,action} = request;
  if (typeof id !== 'string' || !['inspect','trash','delete'].includes(action)) throw new Error('Operação inválida.');
  const key = account.id + '/' + id;
  if (pending.has(key)) throw new Error('Uma ação sobre este ZIP já está em andamento.');
  pending.add(key);
  try {
    const item = find(account,id);
    if (!item || !manageable(item.meta,account)) throw new Error('ZIP indisponível ou sessão ainda em andamento.');
    const {meta:m,dir} = item;
    const headers = await (deps.access || recordingAccess)(account,m.driveAccount);
    const url = 'https://www.googleapis.com/drive/v3/files/' + m.driveId + '?supportsAllDrives=true';
    const options = () => ({headers,redirect:'error',signal:AbortSignal.timeout(15000)});
    const result = await send(url+'&fields=id,name,size,parents,mimeType,trashed,capabilities(canTrash,canDelete)',options());
    if (!result.ok) throw new Error('Não foi possível localizar o ZIP na conta vinculada. Confira o acesso ao Drive.');
    const file = await result.json();
    if (file.id !== m.driveId || !file.parents?.includes(m.folderId) || !/[.]zip$/i.test(file.name) ||
        !['application/zip','application/x-zip-compressed'].includes(file.mimeType))
      throw new Error('O arquivo não corresponde ao ZIP da gravação na pasta original.');
    const {name,size,trashed,capabilities} = file;
    const canDelete = Boolean(trashed && m.zipTrashedAt && capabilities?.canDelete);
    const canTrash = Boolean(trashed === false && capabilities?.canTrash);
    if (action === 'inspect') return {name,size,trashed,canDelete,canTrash,sessionName:zipSessionName(m)};
    const current = find(account,id)?.meta;
    if (request.confirm !== zipSessionName(m)) throw new Error('Digite o nome exato da sessão.');
    if (!current || !manageable(current,account) || current.driveId !== m.driveId ||
        current.driveAccount !== m.driveAccount || current.folderId !== m.folderId ||
        request.name !== name || request.size !== size || request.confirm !== zipSessionName(current))
      throw new Error('Reabra a confirmação para conferir o ZIP.');
    const patch = deps.patch || patchRecording;
    if (action === 'trash' && canTrash) {
      const response = await send(url+'&fields=id,trashed',{...options(),method:'PATCH',
        headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify({trashed:true})});
      const data = response.ok && await response.json();
      if (data?.id !== m.driveId || !data.trashed) throw new Error('O Drive não confirmou o envio à lixeira.');
      return patch(dir,{zipTrashedAt:new Date().toISOString()});
    }
    if (action === 'delete' && canDelete) {
      const response = await send(url,{...options(),method:'DELETE'});
      if (response.status !== 204) throw new Error('O Drive não confirmou a exclusão.');
      return patch(dir,{zipDeletedAt:new Date().toISOString()});
    }
    throw new Error('Ação não permitida para este ZIP. Confira o estado e as permissões no Drive.');
  } finally { pending.delete(key); }
}
