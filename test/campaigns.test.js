import assert from 'node:assert/strict';
import test from 'node:test';
import {PGlite} from '@electric-sql/pglite';
import {createPages} from '../src/feed_rebuild.js';
import {applyCampaigns,campaignKey,createCampaign,listCampaigns,migrateCampaigns,reconcileCampaigns,saveCover,validateCampaign,overlay,campaignData} from '../src/campaigns.js';
const c={rss_key:'campaigns/B/rss.xml',name:'Nova',title:'Teste',description:'Texto',
  link:'https://example.com',author:'Autor',narrator:'Novo',explicit:false,closed:false,players:{Alice:'Lia'}};
test('preserves unrelated settings, removes closed campaigns from detection and replaces narrator',()=>{
  const base={other:true,campaign_details:{Old:{rss_key:c.rss_key},A:{rss_key:'campaigns/A/rss.xml'}}};
  const cfg=overlay(base,[c,{...c,rss_key:'campaigns/A/rss.xml',closed:true}]);
  assert.deepEqual(Object.keys(cfg.campaign_details),['Novo']);
  assert.equal(cfg.campaign_details.Novo.Campanha,'Nova');
  assert.equal(cfg.other,true);
  assert.equal(validateCampaign(c).players.Alice,'Lia');
  for(const change of [{narrator:''},{link:'javascript:alert(1)'},{players:{a:''}},{closed:'false'}])
    assert.throws(()=>validateCampaign({...c,...change}));
  assert.equal(validateCampaign({...c,closed:true,narrator:''}).closed,true);
});
test('catalog applies moved campaign without replacing original audio and video',async()=>{
  const sessions=[{campaign:'A',links:{MP3:'file',YouTube:'video',RSS:'a'}},{campaign:'B',links:{RSS:'b'}}];
  const db={query:async(sql,args)=>{
    assert.equal(args[0],42);
    return {rows:sql.includes('episode_moves')?[{audio:'file',target:c.rss_key,season:2,episode:4}]:sql.includes('public_url')?[]:[c]};
  }};
  await campaignData(db,42,sessions);
  assert.equal(sessions[0].campaign,'Nova');
  assert.equal(sessions[0].links.RSS,'b');
  assert.equal(sessions[0].links.MP3,'file');
  assert.equal(sessions[0].links.YouTube,'video');
  assert.equal(sessions[0].code,'S02E04');
});

test('sends every active table of a narrator and keeps single tables unchanged',()=>{
  const details=overlay({},[c,{...c,rss_key:'campaigns/C/rss.xml',name:'Segunda'},
    {...c,rss_key:'campaigns/D/rss.xml',narrator:'Outro'},{...c,rss_key:'campaigns/E/rss.xml',narrator:''},
    {...c,rss_key:'campaigns/F/rss.xml',closed:true}]).campaign_details;
  assert.deepEqual(Object.keys(details),['Novo','Novo · campaigns/C/rss.xml','Outro']);
  assert.equal(details['Novo · campaigns/C/rss.xml'].narrator,'Novo');
  assert.equal(details['Novo · campaigns/C/rss.xml'].Campanha,'Segunda');
  assert.equal('narrator' in details.Novo || 'narrator' in details.Outro,false);
});

test('creates a campaign once, asks for its feed, and stores its cover',async()=>{
  const db=new PGlite();
  await db.exec(`CREATE SCHEMA pia_server; CREATE TABLE pia_server.accounts(id bigint PRIMARY KEY,email text NOT NULL DEFAULT ''); INSERT INTO pia_server.accounts VALUES(1);
    CREATE TABLE pia_server.session_sources(account_id bigint PRIMARY KEY,endpoint text,bucket text,public_url text);
    CREATE TABLE pia_server.session_catalog(account_id bigint,source text,details jsonb);
    INSERT INTO pia_server.session_sources VALUES(1,'e','b','p')`);
  await migrateCampaigns({query:sql=>db.exec(sql)});
  const pool={connect:async()=>({query:(...a)=>db.query(...a),release(){}})};
  const config=async()=>({value:{storage:{endpoint:'e',bucket:'b',publicUrl:'p'}}});
  const account={id:1}, input={...c,name:'Crônica Nova'};
  assert.deepEqual(await createCampaign(pool,account,config,input),{ok:true,key:'campaigns/Crônica Nova/rss.xml',pending:true});
  await assert.rejects(createCampaign(pool,account,config,{...input,name:'crônica nova'}),/já está em uso/);
  await assert.rejects(createCampaign(pool,account,config,{...input,name:'Outra',players:{}}),/pelo menos um jogador/);
  const jpeg=Buffer.from([0xff,0xd8,0xff,1]);
  const run=async(storage,job)=>{assert.equal(Buffer.from(job.image,'base64').length,4);return {cover:'https://example.org/cover.jpg'};};
  await saveCover(pool,account,config,'campaigns/Crônica Nova/rss.xml',jpeg,run);
  await assert.rejects(saveCover(pool,account,config,'campaigns/X/rss.xml',jpeg,run),/indisponível/);
  await assert.rejects(saveCover(pool,account,config,'campaigns/Crônica Nova/rss.xml',Buffer.from('<svg>'),run),/JPEG/);
  const [saved]=await listCampaigns(db,1);
  assert.match(saved.cover,/^https:\/\/example\.org\/cover\.jpg\?v=\d+$/);
  assert.equal(saved.edited,false);
  // A sincronização cria as páginas uma vez e só repete quando pedida.
  const jobs=[];
  const pages=createPages({resolveConfig:async()=>({value:{config:{publication:{brand:'M'}}}}),
    run:async job=>{jobs.push(job);return {pages:Object.fromEntries(job.items.map(i=>[i.table.rss_key,'v1']))};}});
  await reconcileCampaigns({...pool,query:(...a)=>db.query(...a)},config,pages);
  await reconcileCampaigns({...pool,query:(...a)=>db.query(...a)},config,pages);
  assert.equal(jobs.length,1);
  assert.deepEqual([jobs[0].items[0].table.Campanha,jobs[0].items[0].page],['Crônica Nova',null]);
  assert.equal((await db.query('SELECT rss_pending FROM pia_server.session_sources')).rows[0].rss_pending,false);
  const [listed]=await campaignData(db,1,[]);
  assert.equal(listed.rss,'p/campaigns/Cr%C3%B4nica%20Nova/rss.xml');
  assert.equal(listed.transcripts,'p/campaigns/Cr%C3%B4nica%20Nova/transcripts.html');
  // O e-mail da conta vai uma vez para cada feed, e de novo quando a conta muda de e-mail.
  const sent=[];
  const sync=()=>applyCampaigns(db,1,{},undefined,async(storage,job)=>{sent.push([job.owners,job.email]);});
  for (const email of ['ana@example.org','ana@example.org','bia@example.org']) {
    await db.query('UPDATE pia_server.accounts SET email=$1',[email]);
    await sync();
  }
  assert.deepEqual(sent,['ana@example.org','bia@example.org'].map(email=>[['campaigns/Crônica Nova/rss.xml'],email]));
  for(const name of ['a/b','..','a?b','50%']) assert.throws(()=>campaignKey(name));
  await db.close();
});
