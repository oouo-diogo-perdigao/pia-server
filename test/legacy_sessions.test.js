import assert from 'node:assert/strict';
import test from 'node:test';
import {PGlite} from '@electric-sql/pglite';
import {createLegacySessions,knownVoices,validateNames} from '../src/legacy_sessions.js';
import {catalog,migrateCatalog} from '../src/session_catalog.js';
import {listCampaigns} from '../src/campaigns.js';
import {createServerRecordingRunner} from '../src/server_recording.js';
import {hash} from '../src/state.js';

const stem='campaigns/Mesa/2025-04-10 - S01E01 - Início';
const id=hash(stem);
const speakers=[{seconds:900,vector:[1,0],clips:[{start:1,end:3,text:'Boa noite',audio:'bXAz'}],suggested:null,score:null},
  {seconds:300,vector:[0,1],clips:[],suggested:null,score:null},{seconds:12,vector:[0.6,0.8],clips:[],suggested:null,score:null}];

async function harness(call,{missing=[]}={}) {
  const db=new PGlite();
  await db.exec(`CREATE SCHEMA pia_server; CREATE TABLE pia_server.accounts(id bigint PRIMARY KEY,email text NOT NULL DEFAULT '',pro boolean DEFAULT true);
    INSERT INTO pia_server.accounts VALUES(1)`);
  const pool={query:(sql,args)=>args?db.query(sql,args).then(r=>({...r,rowCount:r.affectedRows||r.rows.length})):db.exec(sql).then(r=>r.at(-1))};
  await migrateCatalog(pool);
  await migrateCatalog(pool);
  await db.exec(`INSERT INTO pia_server.session_sources(account_id,endpoint,bucket,public_url,synced_at) VALUES(1,'e','b','p',now());
    INSERT INTO pia_server.campaigns(account_id,rss_key,name,title,description,author,link,narrator,players)
    VALUES(1,'campaigns/Mesa/rss.xml','Mesa','Mesa','d','a','','Caio','{"Roque":"Nox"}')`);
  const add=(key,links)=>db.query("INSERT INTO pia_server.session_catalog(account_id,source,source_key,details) VALUES(1,'storage',$1,$2)",
    [key,JSON.stringify({title:'Início',campaign:'Mesa',code:'S01E01',status:'No acervo',links:{MP3:'https://exemplo/'+encodeURI(key)+'.mp3',...links}})]);
  await add(stem,{});
  await add('campaigns/Mesa/2026-01-01 - S02E01 - Com texto',{'Transcrição':'https://exemplo/x.txt'});
  const events=[];
  const sessions=createLegacySessions({pool,readCatalog:catalog,listCampaigns,busy:()=>false,exclusive:fn=>fn(),
    profileConfig:async()=>({nomes_reais:{roquescra:'Roque',dota01:'Dota'}}),
    resolveConfig:async()=>({missing,value:{id:'1',config:{},storage:{}}}),
    published:async(account,audio)=>events.push(audio),
    call:async(action,payload,options)=>call(action,payload,options)});
  const state=async()=>(await catalog(pool,1)).sessions.find(s=>s.storageRef===id);
  return {db,pool,sessions,events,state,account:{id:1,pro:true}};
}

test('separates, learns the voices, writes the files and publishes only when asked',async()=>{
  const calls=[];
  let turns=0;
  const h=await harness(async(action,payload,{onProgress})=>{
    calls.push([action,payload]);
    if (action==='separate') {
      onProgress({step:'transcribe',percent:40});
      return turns++ ? {done:true,speakers} : {done:false,step:'transcribe',percent:50};
    }
    if (action==='compose') return {draft:'abc',quick:'Curto',full:'Longo',text:'Caio: Boa noite'};
    return {links:{}};
  });
  const {sessions,account}=h;
  const rows=(await catalog(h.pool,1)).sessions;
  assert.deepEqual(rows.map(r=>r.voices?.state).sort(),['available',undefined]);
  await assert.rejects(sessions.change({...account,pro:false},{action:'start',id}),/Pro/);
  await assert.rejects(sessions.change(account,{action:'start',id:hash('campaigns/Mesa/2026-01-01 - S02E01 - Com texto')}),/indisponível/);
  await sessions.change(account,{action:'start',id});
  await sessions.tick();
  let row=await h.state();
  assert.equal(row.status,'Separando falas');
  assert.equal(row.phase,'Transcrever');
  assert.equal(row.percent,50);
  await assert.rejects(sessions.change(account,{action:'start',id}),/andamento/);
  await sessions.tick();
  assert.equal((await h.state()).status,'Conferir vozes');
  const detail=await sessions.detail(account,id);
  assert.deepEqual(detail.people,['Caio','Roque','Dota']);
  assert.equal(detail.speakers[0].clips[0].audio,'bXAz');
  assert.equal('vector' in detail.speakers[0],false);
  await assert.rejects(sessions.change(account,{action:'release',id,draft:'abc'}),/etapa/);
  await sessions.change(account,{action:'names',id,names:['Caio','Roque',null],remember:true});
  await sessions.tick();
  assert.equal((await h.state()).status,'Revisar arquivos');
  const compose=calls.find(c=>c[0]==='compose')[1];
  assert.deepEqual(compose.names,['Caio','Roque',null]);
  assert.equal(compose.audioKey,stem+'.mp3');
  assert.deepEqual(compose.episode,{campaign:'Mesa',narrator:'Caio',players:{Roque:'Nox'},rssKey:'campaigns/Mesa/rss.xml',title:'Início'});
  assert.deepEqual(await knownVoices(h.pool,1),[{name:'Caio',vector:[1,0]},{name:'Roque',vector:[0,1]}]);
  assert.deepEqual(await knownVoices(h.pool,1,stem+'.mp3'),[]);
  assert.equal(calls.some(c=>c[0]==='release'),false);
  await sessions.tick();
  assert.equal(calls.some(c=>c[0]==='release'),false);
  await assert.rejects(sessions.change(account,{action:'release',id,draft:'outro'}),/mudaram/);
  await sessions.change(account,{action:'release',id,draft:'abc'});
  await sessions.tick();
  row=await h.state();
  assert.equal(row.status,'No acervo');
  assert.equal(row.voices.state,'published');
  assert.deepEqual(h.events,[stem+'.mp3']);
  // O áudio da conferência não fica guardado depois da publicação.
  assert.deepEqual((await sessions.detail(account,id)).speakers[0].clips,[{start:1,end:3,text:'Boa noite'}]);
  const {rows:[{text}]}=await h.db.query('SELECT speakers::text AS text FROM pia_server.legacy_sessions');
  assert.doesNotMatch(text,/vector/);
  // Corrigir um nome apaga a voz que tinha sido guardada com o nome errado.
  await sessions.change(account,{action:'names',id,names:['Caio','Dota',null]});
  assert.deepEqual((await knownVoices(h.pool,1)).map(p=>p.name),['Caio']);
});

test('waits while the service is busy and lets a failure be retried from the same step',async()=>{
  const failures=['busy','failed'];
  const h=await harness(async()=>{
    const worker=failures.shift();
    if (worker) throw Object.assign(new Error('x'),{worker,detail:{}});
    return {done:true,speakers};
  });
  await h.sessions.change(h.account,{action:'start',id});
  await h.sessions.tick();
  assert.equal((await h.state()).status,'Separando falas');
  await h.sessions.tick();
  assert.equal(failures.length,1);
  await h.db.exec('UPDATE pia_server.legacy_sessions SET retry_at=now()');
  await h.sessions.tick();
  assert.equal((await h.state()).status,'Falha na separação');
  assert.match((await h.sessions.detail(h.account,id)).error,/separar as falas/);
  await h.sessions.change(h.account,{action:'retry',id});
  await h.sessions.tick();
  assert.equal((await h.state()).status,'Conferir vozes');
});

test('keeps a voice only with consent and forgets it on request',async()=>{
  const sent=[];
  const h=await harness(async(action,payload)=>{
    sent.push(payload);
    return action==='separate'?{done:true,speakers}:{draft:'abc',quick:'',full:'',text:''};
  });
  await h.sessions.change(h.account,{action:'start',id});
  await h.sessions.tick();
  await h.sessions.change(h.account,{action:'names',id,names:['Caio','Roque',null]});
  await h.sessions.tick();
  assert.equal((await h.state()).status,'Revisar arquivos');
  assert.deepEqual(sent[0].people,[]);
  assert.deepEqual(await knownVoices(h.pool,1),[]);
  await h.sessions.change(h.account,{action:'names',id,names:['Caio','Roque',null],remember:true});
  assert.deepEqual((await h.sessions.detail(h.account,id)).saved,['Caio','Roque']);
  await h.sessions.change(h.account,{action:'forget',id,name:'Roque'});
  assert.deepEqual((await h.sessions.detail(h.account,id)).saved,['Caio']);
});

test('validates the chosen names',()=>{
  assert.deepEqual(validateNames([' Ana ',null],2),['Ana',null]);
  for (const names of [['Ana'],[null,null],['Ana',''],['A: b',null],['A, b',null],[1,null],undefined])
    assert.throws(()=>validateNames(names,2));
});

test('exclusive work runs between a preparation and the next one',async()=>{
  const runner=createServerRecordingRunner({worker:{},prepareArchive:async()=>{},resolveConfig:async()=>{},panelsFor:()=>null,announce:async()=>{}});
  const order=[];
  let release;
  const first=runner.exclusive(()=>new Promise(resolve=>{order.push('a');release=resolve;}));
  const second=runner.exclusive(async()=>{order.push('b');throw new Error('x');});
  const third=runner.exclusive(async()=>{order.push('c');return 1;});
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(order,['a']);
  release();
  await first;
  await assert.rejects(second);
  assert.equal(await third,1);
  assert.deepEqual(order,['a','b','c']);
});
