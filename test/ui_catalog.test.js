import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

test('catalog filters by code, title without accents and campaign, paginates and blocks unsafe links',async () => {
  class Node {
    value = '';
    dataset = {};
    showModal() { this.open=true; }
    close() { this.open=false; }
    children = [];
    prepend(...children) { this.children.unshift(...children); }
    append(...children) { this.children.push(...children); }
    replaceChildren(...children) { this.children = children; }
    scrollIntoView() { throw new Error('Unexpected page scroll'); }
    setAttribute(k,v) { this[k]=v; }
  }
  const html = readFileSync(new URL('../web/index.html',import.meta.url),'utf8');
  const nodes = new Map([...html.matchAll(/id="(catalog-[^"]+)"/g)].map(m=>[m[1],new Node()]));
  const el = id => nodes.get('catalog-'+id);
  const sessions = Array.from({length:22},(_,i)=>({
    title: i===11?'O dragão':'Sessão '+i,code:'S01E'+i,campaign:i===11?'Sul':'Norte',status:'No acervo',
    links:{MP3:'https://example.org/'+i+'.mp3',unsafe:'javascript:alert(1)'}
  }));
  sessions[0] = {recordingId:'one',title:'Agora',status:'Gravando'};
  sessions[1] = {recordingId:'two',title:'Áudio',status:'Processando',phase:'Mixar',percent:31};
  sessions[0].failures=[{at:'2026-05-04T15:00:00Z',stage:'Editar',reason:'Sem espaço',technical:'errno 28'}];
  sessions[2].people=['Ana','Bia'];sessions[2].seconds=8625;
  sessions[2].date='2026-05-04';
  sessions[2].links.YouTube='https://www.youtube.com/watch?v=abcdefghijk';
  sessions[2].links.RSS='https://example.org/rss.xml';
  sessions[3].links.RSS=sessions[2].links.RSS;
  sessions[2].cover='https://rpgsv2.travelrpg.com/campaigns/Norte/cover.jpg';
  sessions.push({campaign:'Terminada',closed:true,title:'Final',status:'Arquivada',links:{}});
  const campaigns=['Norte','Sul'].map(name=>({name,rss_key:'campaigns/'+name+'/rss.xml',title:name,
    revision:2,players:{Alice:'Lia'},description:'Sinopse',narrator:'Mestre',author:'Autor',link:'',explicit:false,closed:false}));
  sessions[11].campaignKey=campaigns[1].rss_key;
  sessions[2].campaignKey=campaigns[0].rss_key;
  const sent=[];
  const sandbox = {
    URL,Option:Node,location:{hash:'#recordings'},window:{addEventListener(){}},setInterval(){},
    document:{getElementById:id=>nodes.get(id),createElement:()=>new Node(),addEventListener(){}},
    fetch: async (url,opts)=>{
      if (url==='/api/campaigns') {
        sent.push(JSON.parse(opts.body));
        return {ok:true,json:async()=>({pending:true})};
      }
      assert.equal(url,'/api/sessions');
      return {ok:true,json:async()=>({sessions,campaigns}),headers:new Map()};
    },
  };
  vm.runInNewContext(readFileSync(new URL('../web/catalog.js',import.meta.url),'utf8'),sandbox);
  await new Promise(resolve=>setImmediate(resolve));
  const cards=()=>el('list').children;
  assert.equal(cards().length,20);
  sandbox.document.body=new Node();
  const originalFetch=sandbox.fetch;
  sandbox.setTimeout=()=>1;
  sandbox.fetch=async url=>{
    assert.equal(url,'/api/sessions/steps?id=one');
    return {ok:true,json:async()=>({current:10,failed:true,kind:'publish',reason:'Faltava reader.css'})};
  };
  await cards()[0].children.at(-1).children.find(b=>b.textContent==='Ver etapas').onclick();
  const modal=sandbox.document.body.children[0];
  assert.equal(modal.open,true);
  assert.equal(modal.children[1].children[10].children.at(-1).textContent,'Faltava reader.css');
  assert.equal(modal.children[3].textContent,'Retomar · RSS e transcrições');
  assert.equal(modal.children[3].hidden,false);
  modal.close();
  sandbox.fetch=originalFetch;
  cards()[0].children[2].children[1].onclick();
  assert.equal(el('log').open,true);
  assert.equal(el('log-entries').children[0].children[2].textContent,'Sem espaço');
  el('log').close();
  assert.equal(el('tabs').children.length,5);
  assert.equal(el('tabs').children[3].children[0].children[0].src,sessions[2].cover);
  el('closed').checked=true;
  el('closed').onchange();
  assert.equal(el('tabs').children.length,6);
  el('tabs').children[5].onclick();
  assert.equal(cards().length,1);
  assert.equal(cards()[0].children[1].textContent,'Final');
  el('closed').checked=false;
  el('closed').onchange();
  assert.equal(el('tabs').children.length,5);
  assert.equal(cards().length,20);
  assert.equal(cards()[2].children.length,7);
  assert.equal(cards()[2].children[0].textContent,'04/05/2026');
  assert.equal(cards()[2].children[1].textContent,'S01E02 - Sessão 2');
  assert.equal(cards()[2].children[3].textContent,'02:23:45');
  assert.match(cards()[2].children[4].children[0].title,/Ana, Bia/);
  const controls=cards()[2].children[5].children[0].children;
  assert.equal(controls[1].href,sessions[2].links.YouTube);
  assert.equal(controls[2].disabled,true);
  assert.equal(cards()[2].children[1].children.length,1);
  el('edit').onclick();
  assert.ok(el('editor').open);
  assert.equal(el('players').children[0].children[1].value,'Lia');
  el('ended').checked=true;
  el('edit-form').onsubmit({preventDefault(){}});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(sent[0].revision,2);
  assert.equal(sent[0].closed,true);
  cards()[2].children[6].children[0].onclick();
  assert.equal(el('episode-title').value,'Sessão 2');
  assert.equal(el('destination').disabled,true);
  el('move-close').onclick();
  cards()[2].children[6].children.at(-1).onclick();
  el('destination').value=campaigns[1].rss_key;
  el('new-season').value='1';
  el('destination').onchange();
  assert.equal(+el('new-episode').value,2);
  el('new-episode').value='11';
  el('move-form').onsubmit({preventDefault(){}});
  assert.equal(sent.length,1);
  el('move-close').onclick();
  assert.equal(el('resources').children[0].children.length,2);
  el('next').onclick();
  assert.equal(cards().length,2);
  for (const q of ['dragao','s01e11']) {
    el('search').value=q;
    el('search').oninput();
    assert.equal(cards().length,1);
    assert.equal(cards()[0].children[1].textContent,'S01E11 - O dragão');
  }
  el('tabs').children[1].onclick();
  assert.equal(cards().length,2);
  assert.equal(cards()[0].children[2].children[0].textContent,'Gravando');
  assert.equal(cards()[1].children[2].children[2].value,31);
  el('tabs').children[2].onclick();
  assert.equal(cards().length,2);
  el('tabs').children[4].onclick();
  assert.equal(cards().length,1);
  el('material').value='VTT';
  el('material').oninput();
  assert.equal(cards().length,0);
  el('material').value='';
  for(const [index,r] of sessions.slice(0,2).entries()){
    Object.assign(r,{joinable:true,status:'Enviada ao Drive',date:'2026-12-02T23:1'+index+':00Z',
      endedAt:'2026-12-03T00:00:00Z',origin:'Craig'});
  }
  el('tabs').children[1].onclick();
  for(const card of cards()){
    const box=card.children[1].children[0];
    box.checked=true;box.onchange();
  }
  assert.equal(el('join').disabled,false);
  el('join').onclick();
  assert.equal(el('join-list').children.length,2);
  assert.equal(el('join-save').disabled,true);
  el('join-mode').value='continuous';el('join-mode').onchange();
  assert.equal(el('join-save').disabled,false);
});
