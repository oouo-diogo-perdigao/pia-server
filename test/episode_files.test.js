import assert from 'node:assert/strict';
import test from 'node:test';
import {PGlite} from '@electric-sql/pglite';
import {migrateCampaigns} from '../src/campaigns.js';
import {createPages} from '../src/feed_rebuild.js';
import {correctFiles,retagEpisodes} from '../src/episode_files.js';

const A='campaigns/A/rss.xml', B='campaigns/B/rss.xml';
async function database() {
  const db=new PGlite();
  await db.exec(`CREATE SCHEMA pia_server; CREATE TABLE pia_server.accounts(id bigint PRIMARY KEY); INSERT INTO pia_server.accounts VALUES(1);
    CREATE TABLE pia_server.session_sources(account_id bigint PRIMARY KEY,endpoint text,bucket text,public_url text);
    INSERT INTO pia_server.session_sources VALUES(1,'e','b','p')`);
  await migrateCampaigns({query:sql=>db.exec(sql)});
  for (const [key,name] of [[A,'Mesa A'],[B,'Mesa B']])
    await db.query(`INSERT INTO pia_server.campaigns(account_id,rss_key,name,title,description,author,link,players) VALUES(1,$1,$2,'t','d','a','l','{"Caio":"Miauro"}')`,[key,name]);
  await db.query(`INSERT INTO pia_server.episode_moves(account_id,audio,target,season,episode,origins,item,title) VALUES
    (1,'moved',$1,1,1,ARRAY[$2::text],'old',NULL),(1,'renamed',$2,1,2,ARRAY[$2::text],'same','Novo')`,[B,A]);
  return db;
}
const storage={endpoint:'e',bucket:'b',publicUrl:'p'}, config=async()=>({value:{storage}});
const state=async db=>(await db.query('SELECT audio,files,retag,item,bytes FROM pia_server.episode_moves ORDER BY audio')).rows;

test('corrects each pending episode once and retries only what failed',async()=>{
  const db=await database(), jobs=[];
  let broken=true;
  await db.query("UPDATE pia_server.campaigns SET page='v1'");
  const run=async(_storage,job)=>{ jobs.push(job); if (broken && job.audio==='renamed') throw new Error('x'); return {item:job.item+'+'}; };
  await correctFiles(db,1,storage,run);
  assert.deepEqual(jobs.map(j=>[j.audio,j.cast,j.campaign.name]),[['moved',true,'Mesa B'],['renamed',false,'Mesa A']]);
  assert.deepEqual((await state(db)).map(r=>[r.files,r.item]),[['done','old+'],['cast','same']]);
  assert.deepEqual((await db.query('SELECT page FROM pia_server.campaigns')).rows,[{page:null},{page:null}]);
  broken=false;
  await correctFiles(db,1,storage,run);
  await correctFiles(db,1,storage,run);
  assert.equal(jobs.length,3);
  await db.close();
});

test('retags after the files, keeps a change made meanwhile and waits after a failure',async()=>{
  const db=await database();
  let clock=0, mode='ok', calls=0;
  const run=async(_storage,job)=>{
    calls++;
    if (mode==='fail') throw new Error('x');
    if (mode==='edited') await db.query("UPDATE pia_server.episode_moves SET updated_at=now()+interval '1 second' WHERE audio=$1",[job.audio]);
    return {bytes:7};
  };
  const retag=()=>retagEpisodes(db,config,{run,now:()=>clock});
  assert.equal(await retag(),0);
  assert.equal(calls,0);
  await db.query("UPDATE pia_server.episode_moves SET files='done' WHERE audio='moved'");
  mode='fail'; assert.equal(await retag(),0);
  mode='ok'; assert.equal(await retag(),0);
  assert.equal(calls,1);
  clock=61*60000; mode='edited'; assert.equal(await retag(),0);
  assert.equal((await state(db))[0].retag,true);
  mode='ok'; assert.equal(await retag(),1);
  const [moved]=await state(db);
  assert.equal(moved.retag,false);
  assert.equal(Number(moved.bytes),7);
  assert.equal((await db.query('SELECT rss_pending FROM pia_server.session_sources')).rows[0].rss_pending,true);
  await db.close();
});

test('a page asked after a removal is made even in a closed campaign',async()=>{
  const db=await database();
  await db.query("UPDATE pia_server.campaigns SET closed=true,page=CASE WHEN rss_key=$1 THEN '' END",[A]);
  let keys;
  const pages=createPages({resolveConfig:async()=>({value:{config:{publication:{brand:'x'}}}}),
    run:async job=>{ keys=job.items.map(i=>i.table.rss_key); return {pages:{[A]:'v2'}}; }});
  await pages({id:1},db,1,storage,[]);
  assert.deepEqual(keys,[A]);
  assert.equal((await db.query('SELECT page FROM pia_server.campaigns WHERE rss_key=$1',[A])).rows[0].page,'v2');
  await db.close();
});
