import assert from 'node:assert/strict';
import test from 'node:test';
import { createFeedRebuilder } from '../src/feed_rebuild.js';

const storage = { endpoint:'e', bucket:'b', publicUrl:'u' };
function harness({ busy=0, broken=[], publishing=false, missing=[] }={}) {
  const folders=[], queries=[];
  const db={ release(){}, async query(sql) {
    queries.push(sql.trim().split(' ')[0]);
    if (sql.includes('FOR UPDATE')) {
      if (busy-->0) throw Object.assign(new Error('lock'),{code:'55P03'});
      return {rows:[{endpoint:'e',bucket:'b',public_url:'u'}]};
    }
    return {rows:[]};
  } };
  const tables={A:{Campanha:'Mesa A',rss_key:'campaigns/A/rss.xml'},B:{Campanha:'Mesa B',rss_key:'campaigns/B/rss.xml'}};
  const rebuilder=createFeedRebuilder({ pool:{connect:async()=>db}, publishing:()=>publishing, retryMs:1,
    resolveConfig:async()=>({missing,value:{config:{campaign_details:tables},storage}}),
    run:async job=>{ folders.push(job.folder); if (broken.includes(job.folder)) throw new Error('x'); return {changed:job.folder.endsWith('A')}; } });
  return {rebuilder,folders,queries};
}

test('rebuilds one campaign at a time, waits for the catalog and reports failures',async()=>{
  const h=harness({busy:2,broken:['campaigns/B']});
  assert.equal(h.rebuilder.status(1),null);
  const job=await h.rebuilder.start({id:1});
  await assert.rejects(h.rebuilder.start({id:1}),/já estão/);
  await job.finished;
  assert.deepEqual(h.folders,['campaigns/A','campaigns/B']);
  const {running,done,total,changed,failed}=h.rebuilder.status(1);
  assert.deepEqual({running,done,total,changed,failed},{running:false,done:2,total:2,changed:1,failed:['Mesa B']});
});

test('refuses during a publication or with a missing configuration',async()=>{
  await assert.rejects(harness({publishing:true}).rebuilder.start({id:1}),/publicado/);
  const h=harness({missing:['campanha']});
  await assert.rejects(h.rebuilder.start({id:1}),/campanha/);
  assert.equal(h.rebuilder.status(1),null);
});
