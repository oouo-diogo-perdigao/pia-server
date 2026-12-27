import test from 'node:test';
import assert from 'node:assert/strict';
import { catalog, combine, inventory, recordingRows, saveRows } from '../src/session_catalog.js';

test('keeps legacy Drive uploads out of the waiting queue and drops private data', () => {
  const rows = recordingRows({pro:true,server_processing:true}, [
    {meta:{id:'a',state:'uploaded',driveId:'file',requester:'private'}},
    {meta:{id:'b',state:'queued',processingMode:'server'}},
    {meta:{id:'c',processing:{status:'processing',progress:{label:'Transcrever',percent:52}}}},
  ]);
  assert.equal(rows.a.status,'Enviada ao Drive');
  assert.match(rows.a.links['ZIP no Drive'], /id=file$/);
  assert.equal(rows.b.status,'Na fila');
  assert.equal(rows.c.percent,52);
  assert.ok(!JSON.stringify(rows).includes('private'));
});

test('merges only by identical media URL, preserving both sources of links', () => {
  const details = {title:'Mesmo título',links:{MP3:'https://example.org/a.mp3'}};
  const result = combine([
    {source:'recording',details:{...details,links:{...details.links,Drive:'https://example.org/file'}}},
    {source:'storage',details:{...details,links:{...details.links,VTT:'https://example.org/a.vtt'}}},
    {source:'storage',details:{...details,links:{MP3:'https://example.org/b.mp3'}}},
  ]);
  assert.equal(result.length,2);
  assert.ok(result.some(item => item.links.VTT && item.links.Drive));
});

test('read and upsert are scoped to the authenticated account',async () => {
  const db = {query:async (sql,params) => {
    assert.equal(params[0],42);
    assert.match(sql,/account_id/);
    if (sql.includes('INSERT')) assert.match(sql,/ON CONFLICT\(account_id,source,source_key\)/);
    else assert.match(sql,/WHERE account_id=\$1/);
    return {rows:[]};
  }};
  await saveRows(db,42,'recording',{a:{title:'ok'}});
  assert.deepEqual((await catalog(db,42)).sessions,[]);
});
test('storage rejects external endpoints before using credentials', () => {
  assert.throws(()=>inventory({endpoint:'https://example.com',publicUrl:'https://example.org'}));
});
