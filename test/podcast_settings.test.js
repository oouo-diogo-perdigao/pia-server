import assert from 'node:assert/strict';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
process.env.PIA_ENCRYPTION_KEY ||= '22'.repeat(32);
const { pool, seal, unseal } = await import('../src/db.js');
const { createMemoryConnectorsStore } = await import('./fixtures/memory_connectors_store.js');
const { applySettings, defaults, listSettings, migrateSettings, saveSettings, settingsFromConfig, validateSettings } = await import('../src/podcast_settings.js');

const TAVERN = '11111111-1111-4111-8111-111111111111/22222222-2222-4222-8222-222222222222';
const profile = { nomes_reais:{a:'A'}, outputs:{srt:false,mp3:true}, publication:{brand:'Mesa',unpublished_prefix:'x'},
  processing:{minimum_session_seconds:600,duplicate_max_seconds:3600}, audio:{loudness_lufs:-14,extra:1},
  integrations:{storage_account:'r2',storage_bucket:'sessions',taverns_notify:true,taverns_channels:[TAVERN],google_folder:'g'} };
const valid = change => ({ ...structuredClone(defaults), storage:{account:'r2',bucket:''}, ...change });

test('settings keep the profile values and fields the web does not edit',()=>{
  const settings = settingsFromConfig(profile);
  assert.equal(settings.outputs.srt,false);
  assert.equal(settings.outputs.vtt,true);
  assert.equal(settings.minimumSeconds,600);
  assert.equal(settings.audio.loudness_lufs,-14);
  assert.equal('ownerEmail' in settings.publication,false);
  assert.deepEqual(validateSettings(settings),settings);
  const config = applySettings(profile,settings);
  assert.deepEqual(config.nomes_reais,profile.nomes_reais);
  assert.equal(config.publication.unpublished_prefix,'x');
  assert.equal(config.processing.duplicate_max_seconds,3600);
  assert.equal(config.integrations.google_folder,'g');
  assert.deepEqual(config.integrations.taverns_channels,[TAVERN]);
  const old = applySettings(profile,{...settings,publication:{...settings.publication,ownerEmail:'x@y.org'}});
  assert.equal(JSON.stringify(old).includes('x@y.org'),false);
});

test('an account without a desktop profile gets a complete worker configuration',()=>{
  const config = applySettings({},settingsFromConfig(undefined));
  assert.equal(Object.keys(config.audio).length,12);
  assert.equal(config.outputs.mp3,true);
  assert.equal(config.publication.unpublished_prefix,'unpublish');
});

test('invalid settings are refused',()=>{
  const s=valid();
  for (const change of [{outputs:{...s.outputs,srt:'x'}},{minimumSeconds:-1},{minimumSeconds:null},{audio:{...s.audio,compressor_ratio:0}},
    {audio:{...s.audio,loudness_lufs:null}},{audio:{...s.audio,keep_silence_seconds:9}},{publication:{...s.publication,website:'x.com'}},
    {publication:{...s.publication,language:'portugues'}},{publication:{...s.publication,brand:' '}},
    {taverns:{notify:true,channels:[]}},{taverns:{notify:true,channels:['x']}},{storage:null}])
    assert.throws(()=>validateSettings({...s,...change}),JSON.stringify(change));
  assert.throws(()=>validateSettings(undefined));
});

test('saving checks revision and refuses a storage that leaves the feeds behind',async t=>{
  const store = createMemoryConnectorsStore({seal,unseal});
  store.install(t,pool);
  const account = store.addAccount({id:1,connectors_initialized:true});
  const { saveConnector } = await import('../src/connectors.js');
  for (const id of ['one','other']) await saveConnector(account,{provider:'object_storage',name:id,type:'r2',
    endpoint:'https://'+'a'.repeat(32)+'.r2.cloudflarestorage.com',publicUrl:'https://'+id+'.example.org',bucket:id,accessKey:'k',secretKey:'s'});
  const { storageAccounts } = await import('../src/podcast_settings.js');
  const [first,second] = await storageAccounts(account);
  const db = new PGlite();
  t.after(()=>db.close());
  await db.exec(`CREATE SCHEMA pia_server; CREATE TABLE pia_server.accounts(id bigint PRIMARY KEY); INSERT INTO pia_server.accounts VALUES(1);
    CREATE TABLE pia_server.session_sources(account_id bigint,endpoint text,bucket text,public_url text)`);
  await migrateSettings(db);
  await migrateSettings(db);
  assert.equal((await listSettings(db,1,async()=>profile)).revision,0);
  const settings=valid({storage:{account:first.id,bucket:''}});
  await assert.rejects(saveSettings(db,account,{settings:valid({storage:{account:'nope',bucket:''}}),revision:0}),/conta de armazenamento/);
  assert.equal((await saveSettings(db,account,{settings,revision:0})).revision,1);
  await assert.rejects(saveSettings(db,account,{settings,revision:0}),/outra janela/);
  const { runtime } = await import('../src/connectors.js');
  const chosen=(await runtime(account,'object_storage')).config.accounts.find(a=>a.id===first.id);
  await db.query('INSERT INTO pia_server.session_sources VALUES(1,$1,$2,$3)',[chosen.endpoint,chosen.bucket,chosen.public_url]);
  assert.equal((await saveSettings(db,account,{settings,revision:1})).revision,2);
  await assert.rejects(saveSettings(db,account,{settings:valid({storage:{account:second.id,bucket:''}}),revision:2}),/migrar os arquivos/);
  assert.equal((await listSettings(db,1,async()=>{throw new Error('unused');})).settings.storage.account,first.id);
});
