import test from 'node:test';
import assert from 'node:assert/strict';
import { manageZip } from '../src/recording_zip.js';

function fixture() {
  const meta={id:'session',driveAccount:'linked',driveId:'file',name:'old.zip',folderId:'folder',state:'uploaded'};
  const file={id:'file',name:'new.zip',size:'123',mimeType:'application/zip',parents:['folder'],
    trashed:false,capabilities:{canTrash:true,canDelete:true}};
  const calls=[];
  const deps={
    find:(a,id)=>a.id===7 && id===meta.id ? {meta,dir:'dir'} : null,
    access:async(a,identity)=>{assert.equal(identity,'linked');return {};},
    patch:(_,values)=>Object.assign(meta,values),
    send:async(url,options)=>{
      assert.match(url,/files\/file\?/);
      if (!options.method) return Response.json(file);
      calls.push(options.method);
      if (options.method==='PATCH') {
        assert.deepEqual(JSON.parse(options.body),{trashed:true});
        file.trashed=true;
        return Response.json(file);
      }
      return new Response(null,{status:204});
    }
  };
  const run=(action,params={})=>manageZip({id:7},{action,id:'session',name:'new.zip',size:'123',...params},deps);
  return {run,calls,meta,file};
}

test('rechecks current name and requires two distinct confirmations',async()=>{
  const {run,calls,meta}=fixture();
  assert.equal((await run('inspect')).name,'new.zip');
  await assert.rejects(run('delete',{confirm:'old.zip'}));
  await assert.rejects(run('trash',{confirm:'old.zip',name:'old.zip'}));
  await run('trash',{confirm:'old.zip'});
  assert.ok(meta.zipTrashedAt);
  await assert.rejects(run('delete',{confirm:'wrong'}));
  assert.deepEqual(calls,['PATCH']);
  await run('delete',{confirm:'old.zip'});
  assert.ok(meta.zipDeletedAt);
  await assert.rejects(run('delete',{confirm:'old.zip'}));
  assert.deepEqual(calls,['PATCH','DELETE']);
});

test('blocks wrong account recording, active jobs, unrelated files and externally trashed files',async()=>{
  const {run,calls,meta,file}=fixture();
  await assert.rejects(run('inspect',{id:'other'}));
  for(const state of ['queued','recording']) {
    meta.state=state;
    await assert.rejects(run('trash',{confirm:'old.zip'}));
  }
  meta.state='uploaded';
  meta.processingMode='server';
  await assert.rejects(run('inspect'));
  meta.processingMode='desktop';
  file.parents=['elsewhere'];
  await assert.rejects(run('inspect'));
  file.parents=['folder'];
  file.trashed=true;
  await assert.rejects(run('delete',{confirm:'old.zip'}));
  assert.deepEqual(calls,[]);
});
