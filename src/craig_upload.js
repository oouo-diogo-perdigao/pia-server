import { createHash, randomUUID } from 'node:crypto';
import { appendFile, mkdir, rm, statfs, truncate } from 'node:fs/promises';
import { join } from 'node:path';
import { root } from './state.js';

// O navegador envia o ZIP em partes, para não depender do limite de corpo e de tempo dos proxies.
export const CHUNK = 4 * 1024 ** 2;
const LIMIT = 8 * 1024 ** 3;
const RESERVE = 2 * 1024 ** 3;
const IDLE = 60 * 60 * 1000;
const uploads = new Map();

function touch(accountId, upload) {
  clearTimeout(upload.timer);
  upload.timer = setTimeout(() => { if (!upload.busy) void discardUpload(accountId, upload.id); }, IDLE);
  upload.timer.unref();
}

export async function discardUpload(accountId, id) {
  const upload = uploads.get(accountId);
  if (!upload || upload.id !== id) return;
  uploads.delete(accountId);
  clearTimeout(upload.timer);
  await rm(upload.dir, { recursive: true, force: true });
}

export async function startUpload(accountId, { name, size }, { dataDir = root, disk = statfs } = {}) {
  if (typeof name !== 'string' || name.length > 200 || !/^[^/\\\u0000-\u001f]+\.zip$/i.test(name))
    throw new Error('Escolha um arquivo .zip do Craig.');
  if (!Number.isSafeInteger(size) || size <= 0 || size > LIMIT) throw new Error('O ZIP está vazio ou passa do limite de 8 GiB.');
  const current = uploads.get(accountId);
  if (current?.busy) throw new Error('Há um envio em andamento. Aguarde e tente novamente.');
  if (current) await discardUpload(accountId, current.id);
  const free = await disk(dataDir);
  if (free.bavail * free.bsize < size + RESERVE) throw new Error('Espaço insuficiente no servidor para receber o ZIP.');
  const id = randomUUID();
  const dir = join(dataDir, '.upload-' + id);
  await mkdir(dir, { recursive: true });
  const upload = { id, dir, path: join(dir, 'craig.zip'), name, size, offset: 0, md5: createHash('md5'), busy: false };
  uploads.set(accountId, upload);
  touch(accountId, upload);
  return { id, chunk: CHUNK, offset: 0 };
}

export async function appendUpload(accountId, id, offset, stream) {
  const upload = uploads.get(accountId);
  if (!upload || upload.id !== id) throw new Error('O envio expirou. Comece de novo.');
  if (upload.busy) throw new Error('Há uma parte em andamento.');
  if (offset !== upload.offset) return { offset: upload.offset };
  upload.busy = true;
  try {
    const parts = [];
    let length = 0;
    for await (const part of stream) {
      length += part.length;
      if (length > CHUNK || offset + length > upload.size) throw new Error('Parte acima do tamanho informado.');
      parts.push(part);
    }
    if (!length) throw new Error('Parte vazia.');
    const data = Buffer.concat(parts);
    try { await appendFile(upload.path, data); }
    catch (error) {
      await truncate(upload.path, offset).catch(() => {});
      throw error;
    }
    upload.md5.update(data);
    upload.offset += length;
    return { offset: upload.offset };
  } finally {
    upload.busy = false;
    touch(accountId, upload);
  }
}

// Entrega o arquivo completo ao importador e apaga a cópia ao terminar.
export async function consumeUpload(accountId, id, fn) {
  const upload = uploads.get(accountId);
  if (!upload || upload.id !== id) throw new Error('O envio expirou. Comece de novo.');
  if (upload.busy || upload.offset !== upload.size) throw new Error('O envio do ZIP ainda não terminou.');
  upload.busy = true;
  try { return await fn({ path: upload.path, name: upload.name, checksum: upload.md5.digest('hex') }); }
  finally { await discardUpload(accountId, id); }
}
