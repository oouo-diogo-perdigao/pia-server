import assert from 'node:assert/strict';
import { test } from 'node:test';
import { describe,failure } from '../src/podcast_diagnostics.js';
test('publication identifies the missing reader without raw payload',()=>{
  const d=describe(failure('worker',{stageIndex:9,file:'reader.css',errno:2,exception:'FileNotFoundError',frames:[['transcripts_page.py',50]],message:'SECRET'}),'Publicação','now');
  assert.match(d.stage,/RSS/);
  assert.match(d.reason,/reader/);
  assert.match(d.technical,/errno 2/);
  assert.doesNotMatch(JSON.stringify(d),/SECRET/);
});
test('provider status and unknown errors do not expose credentials',()=>{
  assert.match(describe(failure('worker',{status_code:403}),'Resumo').technical,/403/);
  assert.doesNotMatch(JSON.stringify(describe(new Error('SECRET'),'Resumo')),/SECRET/);
});

import {steps,enqueueRecording} from '../src/session_actions.js';
test('resume after a feed error preserves poll, artifact, and prevents double submit',async()=>{
 const a={pro:true,server_processing:true,id:1};
 const item={meta:{publication:{status:'failed',stageIndex:9},poll:{status:'closed',winner:{label:'Título'}},
   processing:{status:'prepared',artifactId:'abc',statePath:'state'},failures:[{at:'now'}]}};
 const deps={find:()=>item,patch:(_,v)=>Object.assign(item.meta,v),resume:'publish',at:'now'};
 assert.equal(steps(a,item.meta).current,10);
 await enqueueRecording(a,'id',async()=>{},deps);
 assert.equal(item.meta.poll.winner.label,'Título');
 assert.equal(item.meta.processing.artifactId,'abc');
 assert.equal(item.meta.publication.status,'publishing');
 await assert.rejects(enqueueRecording(a,'id',async()=>{},deps));
});
