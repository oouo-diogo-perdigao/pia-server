import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {enqueueRecording,prepareServerArchive,canStart,canRemove} from '../src/session_actions.js';
import {requireConfirmation,sessionName} from '../src/session_removal.js';

const account={id:42,pro:true,server_processing:true};
function setup(){
  const meta={id:'test',name:'recording.zip',state:'uploaded',driveId:'drive',folderId:'folder'};
  const deps={find:()=>({meta,dir:'example'}),patch:(_,fields)=>Object.assign(meta,fields),access:async()=>({}),
    send:async url=>url.includes('alt=media')?new Response('ZIP'):Response.json({id:'drive',parents:['folder'],
      name:'renamed.zip',size:'3',mimeType:'application/zip',trashed:false})};
  return {meta,deps};
}
test('only exact, fresh, bound confirmation works',()=>{
  const name=sessionName({code:'S1E2',title:'A sessão'});
  assert.equal(name,'S01E02 - A sessão');
  const review={name,token:'once',until:5};
  assert.throws(()=>requireConfirmation(review,{token:'once',confirm:'EXCLUIR'},1));
  assert.throws(()=>requireConfirmation(review,{token:'once',confirm:name+' '},1));
  assert.throws(()=>requireConfirmation(review,{token:'other',confirm:name},1));
  assert.throws(()=>requireConfirmation(review,{token:'once',confirm:name},6));
  requireConfirmation(review,{token:'once',confirm:name},1);
});
test('server request queues once, never for a live recording, unpublished queue or free account',async()=>{
  const {meta,deps}=setup();
  assert.equal(canStart({...account,pro:false},meta),false);
  assert.equal(canRemove({...meta,state:'recording'}),false);
  assert.equal(canStart(account,{...meta,publication:{status:'published'}}),false);
  await enqueueRecording(account,'test',async()=>{},deps);
  assert.equal(meta.processingMode,'server');
  assert.equal(canRemove(meta),false);
  await assert.rejects(enqueueRecording(account,'test',async()=>{},deps));
});
test('Drive download is bounded and uses only the original local name',async t=>{
  const {meta,deps}=setup();
  const dir=await mkdtemp(join(tmpdir(),'pia-action-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  meta.manualProcessing=true;
  const {archive}=await prepareServerArchive(account,{dir,meta},deps);
  assert.equal(archive,join(dir,meta.name));
  assert.equal(await readFile(archive,'utf8'),'ZIP');
  await assert.rejects(prepareServerArchive(account,{dir,meta:{...meta,name:'../bad.zip'}},deps));
});
