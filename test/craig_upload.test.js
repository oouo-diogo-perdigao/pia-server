import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { appendUpload, CHUNK, consumeUpload, startUpload } from '../src/craig_upload.js';
import { craigRecording, sameRecording } from '../src/audio_parts.js';

const disk = async () => ({ bavail: 100, bsize: 1024 ** 3 });
async function* stream(...parts) { yield* parts; }

test('joins the parts in order, tells the client where to resume and removes the copy',async t=>{
  const dataDir = mkdtempSync(join(tmpdir(),'craig-test-'));
  t.after(()=>rmSync(dataDir,{recursive:true,force:true}));
  const options={dataDir,disk};
  const bytes = Buffer.alloc(CHUNK+7,3);
  const {id,chunk} = await startUpload(1,{name:'craig_x.aup.zip',size:bytes.length},options);
  assert.equal(chunk,CHUNK);
  assert.deepEqual(await appendUpload(1,id,0,stream(bytes.subarray(0,10),bytes.subarray(10,CHUNK))),{offset:CHUNK});
  assert.deepEqual(await appendUpload(1,id,0,stream(bytes.subarray(0,CHUNK))),{offset:CHUNK});
  await assert.rejects(consumeUpload(1,id,()=>{}),/ainda não terminou/);
  await assert.rejects(appendUpload(1,id,CHUNK,stream(Buffer.alloc(8))),/tamanho informado/);
  await assert.rejects(appendUpload(2,id,CHUNK,stream(Buffer.alloc(7))),/expirou/);
  assert.deepEqual(await appendUpload(1,id,CHUNK,stream(bytes.subarray(CHUNK))),{offset:bytes.length});
  let used;
  const result = await consumeUpload(1,id,async file=>{
    used=file;
    assert.ok(readFileSync(file.path).equals(bytes));
    return 'ok';
  });
  assert.equal(result,'ok');
  assert.equal(used.checksum,createHash('md5').update(bytes).digest('hex'));
  assert.equal(existsSync(used.path),false);
  await assert.rejects(consumeUpload(1,id,()=>{}),/expirou/);
  const other = await startUpload(1,{name:'a.zip',size:1},options);
  await startUpload(1,{name:'b.zip',size:1},options);
  await assert.rejects(appendUpload(1,other.id,0,stream(Buffer.alloc(1))),/expirou/);
  assert.equal(readdirSync(dataDir).length,1);
});

test('refuses other files, oversized ZIPs and a full disk',async()=>{
  for (const file of [{name:'a.txt',size:1},{name:'../a.zip',size:1},{name:'a.zip',size:0},{name:'a.zip',size:9*1024**3},{}])
    await assert.rejects(startUpload(3,file,{disk}));
  await assert.rejects(startUpload(3,{name:'a.zip',size:1},{disk:async()=>({bavail:1,bsize:1})}),/Espaço/);
});

test('uses the bot rule of the channel and recognizes a recording that already exists',()=>{
  const info={source:'Craig',guildId:'g',channelId:'c',startedAt:'2026-12-02T23:00:00+00:00',samples:96000,tracks:{'1':{username:'ana'}}};
  const links=[{guild_id:'g',bot_slot:'primary',bot_account_id:'1',rules:[{channelId:'c',noticeChannelId:'n'}]}];
  const m=craigRecording(info,{name:'a.zip',checksum:'x'},{folderId:'f',driveAccount:null,links},'id');
  assert.equal(m.noticeChannelId,'n');
  assert.equal(m.durationMs,2000);
  assert.equal(m.state,'uploaded');
  assert.equal(m.processingMode,'manual');
  assert.deepEqual(m.usernames,{'1':'ana'});
  assert.equal('driveId' in m,false);
  assert.equal(craigRecording({...info,channelId:'z'},{},{links}),null);
  assert.equal(sameRecording(info,'x',[{checksum:'x'}]).checksum,'x');
  assert.ok(sameRecording(info,'y',[m]));
  assert.equal(sameRecording(info,'y',[{...m,zipDeletedAt:'t'}]),undefined);
  assert.equal(sameRecording({...info,channelId:'z'},'y',[m]),undefined);
});
