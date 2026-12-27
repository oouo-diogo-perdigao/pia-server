import assert from 'node:assert/strict';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { applyPeople, listPeople, migratePeople, peopleFromConfig, savedPeople, savePeople, validatePeople } from '../src/podcast_people.js';

const config = { audio:{x:1}, nomes_reais:{dota1:'Dota',Dota2:'Dota',caio_:'Caio'}, discord_users:{Caio:'12345678901234567',Ana:'22345678901234567'} };

test('reads the desktop profile and rebuilds the same worker fields',()=>{
  const people = peopleFromConfig(config);
  assert.deepEqual(people.map(p=>p.name),['Ana','Caio','Dota']);
  assert.deepEqual(people[2].handles,['dota1','Dota2']);
  const result = applyPeople(config,validatePeople(people));
  assert.deepEqual(result,config);
  assert.deepEqual(peopleFromConfig(undefined),[]);
});

test('rejects duplicated names, users and IDs and keeps case variants of one user',()=>{
  const p=(name,handles,discordId='')=>({name,handles,discordId});
  assert.deepEqual(validatePeople([p(' Caio ',['Cai','cai','Cai'])]),[p('Caio',['Cai','cai'])]);
  for (const list of [[p('A',['x']),p('a',['y'])],[p('A',['x']),p('B',['X'])],[p('A',[],'12')],[p('A',[])],[p('',['x'])],
    [p('A',['x'],'12345678901234567'),p('B',['y'],'12345678901234567')],[null],{}])
    assert.throws(()=>validatePeople(list));
});

test('profile is used until the first save and stale revisions are refused',async()=>{
  const db = new PGlite();
  await db.exec('CREATE SCHEMA pia_server; CREATE TABLE pia_server.accounts(id bigint PRIMARY KEY); INSERT INTO pia_server.accounts VALUES(1),(2)');
  await migratePeople(db);
  await migratePeople(db);
  const first = await listPeople(db,1,async()=>config);
  assert.equal(first.revision,0);
  assert.equal(first.people.length,3);
  assert.equal(await savedPeople(db,1),undefined);
  const saved = await savePeople(db,1,first);
  assert.equal(saved.revision,1);
  await assert.rejects(savePeople(db,1,first),/outra janela/);
  const next = await savePeople(db,1,{people:saved.people.slice(1),revision:1});
  assert.equal(next.revision,2);
  await assert.rejects(savePeople(db,1,{people:[],revision:1}),/outra janela/);
  const listed = await listPeople(db,1,async()=>{ throw new Error('unused'); });
  assert.deepEqual(listed.people.map(p=>p.name),['Caio','Dota']);
  assert.equal((await listPeople(db,2,async()=>undefined)).people.length,0);
  await db.close();
});
