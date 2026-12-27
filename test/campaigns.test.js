import assert from 'node:assert/strict';
import test from 'node:test';
import {validateCampaign,overlay,campaignData} from '../src/campaigns.js';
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
    return {rows:sql.includes('episode_moves')?[{audio:'file',target:c.rss_key,season:2,episode:4}]:[c]};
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
