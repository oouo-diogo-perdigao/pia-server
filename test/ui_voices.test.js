import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

test('the person hears each voice, confirms the names and reviews before publishing',async()=>{
  class Node {
    constructor(text='',value='') { this.textContent=text; this.value=value; }
    dataset={}; children=[];
    showModal() { this.open=true; }
    close() { this.open=false; this.onclose?.(); }
    prepend(...c) { this.children.unshift(...c); }
    append(...c) { this.children.push(...c); }
    replaceChildren(...c) { this.children=c; }
    setAttribute(k,v) { this[k]=v; }
  }
  const html=readFileSync(new URL('../web/index.html',import.meta.url),'utf8');
  const nodes=new Map([...html.matchAll(/id="(catalog-[^"]+)"/g)].map(m=>[m[1],new Node()]));
  const el=id=>nodes.get('catalog-'+id);
  const row={title:'Início',code:'S01E01',campaign:'Mesa',campaignKey:'campaigns/Mesa/rss.xml',status:'No acervo',
    storageRef:'ref',links:{MP3:'https://example.org/a.mp3'},voices:{state:'available'}};
  let detail={state:'available',people:['Caio','Roque'],narrator:'Caio',characters:{Roque:'Nox'}};
  const sent=[];
  const next={start:{state:'review',speakers:[{seconds:4000,suggested:'Caio',score:.81,clips:[{start:65,end:70,text:'Boa noite',audio:'bXAz'}]},
    {seconds:40,suggested:null,score:null,clips:[]}]},names:{state:'ready',draft:{draft:'abc',quick:'Curto',full:'Longo',text:'Caio: Boa noite'}},release:{state:'published'}};
  const sandbox={URL,Option:Node,location:{hash:'#recordings'},window:{addEventListener(){}},setInterval(){},setTimeout:()=>1,clearTimeout(){},
    document:{getElementById:id=>nodes.get(id),createElement:()=>new Node(),addEventListener(){}},
    fetch:async(url,opts)=>{
      if (url==='/api/podcast/voices') {
        sent.push(JSON.parse(opts.body));
        detail={...detail,...next[sent.at(-1).action]};
        return {ok:true,json:async()=>({ok:true})};
      }
      if (url==='/api/podcast/voices?id=ref') return {ok:true,json:async()=>detail};
      return {ok:true,json:async()=>({sessions:[row],campaigns:[]}),headers:new Map()};
    }};
  vm.runInNewContext(readFileSync(new URL('../web/catalog.js',import.meta.url),'utf8'),sandbox);
  await new Promise(resolve=>setImmediate(resolve));
  const actions=el('list').children[0].children.at(-1).children;
  await actions.find(b=>b.textContent==='Separar falas').onclick();
  const submit=()=>el('voices-form').onsubmit({preventDefault(){}});
  assert.equal(el('voices').open,true);
  assert.equal(el('voices-submit').textContent,'Separar falas');
  await submit();
  const [first,second]=el('voices-list').children;
  assert.match(first.children[0].textContent,/Voz 1 · 01:06:40/);
  assert.equal(first.children[1].children[0].src,'data:audio/mpeg;base64,bXAz');
  const select=first.children[2];
  assert.equal(select.value,'Caio');
  assert.deepEqual(select.children.map(o=>o.textContent),['Quem é?','Caio · Narrador','Roque · Nox','Outra pessoa…','Ignorar (ruído, música)']);
  const unknown=second.children[1], name=second.children[2];
  assert.equal(unknown.value,'');
  assert.equal(name.hidden,true);
  unknown.value=unknown.children[3].value;
  unknown.onchange();
  assert.equal(name.hidden,false);
  name.value=' Convidada ';
  assert.equal(el('voices-remember').checked,false);
  el('voices-remember').checked=true;
  await submit();
  assert.deepEqual(sent.at(-1),{action:'names',id:'ref',names:['Caio','Convidada'],remember:true});
  assert.equal(el('voices-text').textContent,'Caio: Boa noite');
  assert.equal(el('voices-submit').textContent,'Publicar arquivos');
  assert.equal(sent.some(s=>s.action==='release'),false);
  detail.names=['Caio',null];
  el('voices-back').onclick();
  assert.deepEqual([...el('voices-list').children].map(line=>line.choice()),['Caio',null]);
  assert.equal(el('voices-draft').hidden,true);
  detail.names=undefined;
  el('voices-close').onclick();
  assert.equal(el('voices-list').children.length,0);
});
