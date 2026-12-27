import assert from 'node:assert/strict';
import test from 'node:test';
process.env.PIA_ENCRYPTION_KEY ||= '22'.repeat(32);
const { deliverAnnouncement } = await import('../src/taverns.js');

const announcement = { parts:['Mesa - S01E02 - Nome\nMP3: https://x/a','<@12345678901234567> <@22345678901234567>'], mentions:['12345678901234567'] };
function harness(broken=[]) {
  const sent=[], state={pending:announcement};
  const deps={ channels:async()=>['A','B'], save:p=>{state.pending=p;},
    discord:async text=>{ if (broken.includes('discord')) throw new Error('x'); sent.push(['discord',text]); },
    taverns:async(to,text)=>{ if (broken.includes(to)) throw new Error('x'); sent.push([to,text]); } };
  return {sent,state,deps,broken};
}

test('sends to Discord and Tav.gg without Discord mentions',async()=>{
  const h=harness();
  await deliverAnnouncement(announcement,h.deps);
  assert.deepEqual(h.sent,[['discord',announcement.parts[0]],['discord',announcement.parts[1]],['A',announcement.parts[0]],['B',announcement.parts[0]]]);
  assert.deepEqual([h.state.pending.parts,h.state.pending.taverns],[[],[]]);
});

test('a retry sends only what is missing',async()=>{
  const h=harness(['A']);
  await assert.rejects(deliverAnnouncement(announcement,h.deps),e=>{ assert.deepEqual(e.services,['Tav.gg']); return true; });
  assert.deepEqual(h.state.pending.taverns,[{destination:'A',parts:[announcement.parts[0]]}]);
  h.broken.length=h.sent.length=0;
  await deliverAnnouncement(h.state.pending,h.deps);
  assert.deepEqual(h.sent,[['A',announcement.parts[0]]]);
});

test('a Discord failure does not block Tav.gg and empty announcements are refused',async()=>{
  const h=harness(['discord']);
  await assert.rejects(deliverAnnouncement(announcement,h.deps),e=>{ assert.deepEqual(e.services,['Discord']); return true; });
  assert.deepEqual(h.sent.map(([to])=>to),['A','B']);
  assert.equal(h.state.pending.parts.length,2);
  await assert.rejects(deliverAnnouncement({parts:[]},h.deps),/indisponível/);
  await assert.rejects(deliverAnnouncement(undefined,h.deps),/indisponível/);
});
