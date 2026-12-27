const el = id => document.getElementById('catalog-' + id);
const normalize = s => s.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase();
const active = ['Separando falas','Gerando arquivos','Publicando arquivos','Gravando','Na fila','Processando','Escolher mesa','Preparada','Em votação','Publicando'];
const files = ['MP3','YouTube','SRT','VTT','Resumo','Transcrição','ZIP no Drive'];
const pageSize = 20;
const chosen=new Set();
let campaignList = [];
let page = 0, tab = 'all', allSessions = [], sessions = [], source, loading = false, version;
const date = value => value.length === 10 ? value.split('-').reverse().join('/') :
  new Date(value).toLocaleString('pt-BR',{dateStyle:'short',timeStyle:'short'});
const parts = row => /^S(\d+)E(\d+)$/i.exec(row.code || '') || [];
const season = row => parts(row)[1]?.padStart(2,'0') || '';
function sessionName(row) {
  const [,s,e] = parts(row);
  if (!s || !e) return row.title;
  const code = 'S'+s.padStart(2,'0')+'E'+e.padStart(2,'0');
  const title = row.title.replace(/^S(\d+)E(\d+)\s*[-–—]\s*/i,
    (all,a,b) => Number(a)===Number(s) && Number(b)===Number(e) ? '' : all);
  return code+' - '+title;
}
// Uma sessão antiga em separação continua sendo um episódio do acervo.
const isFile = row => Boolean(row.recordingId || row.status === 'Material avulso' || (active.includes(row.status) && !row.voices));
const unfinished = row => isFile(row) && !['Publicada','ZIP excluído','ZIP na lixeira','Sem áudio'].includes(row.status);
const distinct = values => [...new Set(values.filter(Boolean))].sort((a,b)=>a.localeCompare(b,'pt-BR',{numeric:true}));

function node(tag,text='',cls='') {
  const n = document.createElement(tag);
  n.textContent = text;
  if (cls) n.className = cls;
  return n;
}

function link(label,url) {
  if (typeof url !== 'string' || !URL.canParse(url)) return null;
  const target = new URL(url);
  if (!['http:','https:'].includes(target.protocol) || target.username || target.password) return null;
  const a = node('a',label);
  a.href = target.href;
  a.target = '_blank';
  a.rel = 'noopener noreferrer';
  return a;
}

function material(row,key) {
  const links = row.links || {};
  if (key === 'Transcrição') return links['Transcrição TXT'] || links[key];
  return links[key] || links['Legenda ' + key] || links['Transcrição ' + key];
}

function campaignArt(row) {
  const name = row.campaign || 'Outros';
  const initials = name.replace(/^RPG\s+\d{4}\s+/i,'').split(/\s+/).slice(0,2)
    .map(word=>word[0]).join('').toUpperCase();
  const frame = node('span','','campaign-art');
  frame.title = name + (row.closed ? ' · Finalizada' : '');
  frame.setAttribute('role','img');
  frame.setAttribute('aria-label',frame.title);
  const fallback = () => { frame.textContent = initials || '?'; };
  if (row.cover && URL.canParse(row.cover) && new URL(row.cover).origin==='https://rpgsv2.travelrpg.com') {
    const image = node('img');
    image.alt = '';
    image.decoding = 'async';
    image.onerror = fallback;
    image.src = row.cover;
    frame.append(image);
  } else fallback();
  return frame;
}

function elapsed(seconds) {
  if (!Number.isFinite(seconds) || seconds<0) return '—';
  return [Math.floor(seconds/3600),Math.floor(seconds/60)%60,Math.floor(seconds)%60]
    .map(n=>String(n).padStart(2,'0')).join(':');
}

function rowNode(row) {
  const tr = node('tr');
  const title = node('th',sessionName(row));
  title.scope = 'row';
  if(row.joinable){
    const box=node('input');
    box.type='checkbox';box.checked=chosen.has(row.recordingId);
    box.setAttribute('aria-label','Selecionar parte · '+sessionName(row));
    box.onchange=()=>{
      if(box.checked)chosen.add(row.recordingId);else chosen.delete(row.recordingId);
      selectionCount();
    };
    title.prepend(box);
    if(row.origin)title.append(node('small',' · '+row.origin));
    if(row.fileName && row.fileName!==row.title)title.append(node('small',row.fileName,'part-file'));
    if(row.stopReason)title.append(node('small',row.stopReason,'part-file'));
  }
  if (row.campaign && !tab.startsWith('campaign:')) title.prepend(campaignArt(row));
  for (const [label,url] of Object.entries(row.links || {})) {
    if (['RSS','Transcrições gerais'].includes(label) || files.some(k => material(row,k) === url)) continue;
    const a = link(label,url);
    if (a) title.append(a);
  }
  const actions=node('td','','session-actions');
  const add=(label,fn,kind='')=>{
    const b=node('button',label,kind);
    b.title=label;
    b.setAttribute('aria-label',label+' · '+sessionName(row));
    b.type='button';
    b.onclick=fn;
    actions.append(b);
    return b;
  };
  if(row.joinable){
    add('Renomear sessão',async()=>{
      const title=prompt('Nome da sessão na PIA. O ZIP original será mantido.',row.title);
      if(!title?.trim())return;
      try{await sessionRequest('parts',{action:'rename',id:row.recordingId,title});version=undefined;await load();}
      catch(e){alert(e.message);}
    },'mini-action').textContent='✎';
  }
  if (row.recordingId) add('Ver etapas',()=>showSteps(row),'catalog-log-button');
  if (row.canStart && row.status!=='Falha') add('Processar no servidor',()=>sessionAction(row,false),'start-session');
  if (row.voices) add(row.voices.state==='available'?'Separar falas':row.voices.state==='published'?'Corrigir vozes':row.status,
    ()=>openVoices(row),'catalog-log-button');
  if (row.campaignKey && row.links?.MP3) {
    for (const [caption,label,field] of [['✎','Editar título','episode-title'],['S✎','Editar temporada','new-season'],['E✎','Editar episódio','new-episode']]) {
      const b=add(label,()=>{openMove(row,true);el(field).focus?.();},'mini-action');
      b.textContent=caption;
      b.disabled=Boolean(source?.rss_pending || source?.rss_failed);
    }
  }
  if (row.campaignKey && row.links?.MP3 && campaignList.length>1) {
    const move=node('button','⇄','mini-action');
    move.title='Mover episódio';
    move.setAttribute('aria-label',move.title+' · '+sessionName(row));
    move.type='button';
    move.disabled=Boolean(source?.rss_pending || source?.rss_failed);
    move.onclick=()=>openMove(row);
    actions.append(move);
  }
  const state = node('td');
  const badge = node('span',row.status,'catalog-state');
  if (active.includes(row.status)) badge.className += ' live';
  if (row.status === 'Falha' || row.voices?.state === 'failed') badge.className += ' error';
  state.append(badge);
  if (row.failures?.length) {
    const latest=row.failures.at(-1);
    if (row.status==='Falha') {
      state.append(node('small',latest.stage+' — '+latest.reason));
    }
    const button=node('button','Ver falhas ('+row.failures.length+')','catalog-log-button');
    button.type='button';
    button.onclick=()=>{
      el('log-name').textContent=row.title;
      el('log-entries').replaceChildren(...row.failures.slice().reverse().map(entry=>{
        const card=node('article');
        const time=new Date(entry.at).toLocaleString('pt-BR',{timeZone:'America/Sao_Paulo'});
        card.append(node('small',time+' · Brasília'),node('strong',entry.stage),node('p',entry.reason));
        if (entry.technical) card.append(node('code',entry.technical));
        return card;
      }),node('small','Referência da sessão · '+row.recordingId));
      el('log').showModal();
    };
    state.append(button);
  }
  if (row.status==='Enviada ao Drive') state.append(node('small','Sem publicação vinculada'));
  if (row.phase) state.append(node('small',row.phase));
  if (row.participants) state.append(node('small',row.participants + ' participantes'));
  if (Number.isFinite(row.percent)) {
    const bar = node('progress');
    bar.max = 100;
    bar.value = row.percent;
    bar.setAttribute('aria-label','Progresso da etapa');
    state.append(bar,node('small',Math.round(row.percent)+'%'));
  }
  tr.append(node('td',row.date ? date(row.date) : '—'),title,state);
  const duration=node('td',elapsed(row.seconds),'session-duration');
  duration.title=row.recordingId?'Duração da gravação':'Duração publicada no RSS';
  const people=node('td','','session-people');
  const names=row.people||[];
  if (names.length) {
    const details=node('details');
    details.append(node('summary',(row.peopleCount||names.length)+' · '+names.slice(0,2).join(', ')+(names.length>2?'…':'')),
      node('div',names.join(', ')));
    details.title=names.join(', ');
    people.append(details);
  } else people.textContent=row.peopleCount?String(row.peopleCount):'—';
  const materials=node('td'),group=node('div','','session-materials');
  materials.append(group);
  tr.append(duration,people,materials);
  for (const key of files) {
    const zip = key === 'ZIP no Drive';
    const caption=({'YouTube':'▶ YT','Transcrição':'TXT','ZIP no Drive':'ZIP','Resumo':'Res.'})[key]||key;
    const a = link(caption,material(row,key));
    const control=a||node('button',caption);
    control.title=key+(a?'':' · '+(zip&&row.zipState||'Indisponível'));
    control.setAttribute('aria-label',control.title+' · '+sessionName(row));
    if (!a) { control.type='button';control.disabled=true; }
    group.append(control);
    if (zip && row.manageZip) {
      const action = node('button','Gerenciar');
      action.type = 'button';
      action.onclick = () => inspectZip(row);
      action.textContent='ZIP ⚙';
      action.title='Gerenciar ZIP';
      action.setAttribute('aria-label',action.title+' · '+sessionName(row));
      actions.append(action);
    }
  }
  if (row.canRemove && (row.recordingId || row.storageRef))
    add('Excluir sessão',()=>sessionAction(row,true),'delete-session mini-action').textContent='🗑︎';
  if (!actions.children.length) actions.textContent='—';
  tr.append(actions);
  return tr;
}

function drawTabs() {
  const available=campaignList.filter(c=>el('closed').checked||!c.closed);
  const campaigns = distinct([...sessions.map(r=>r.campaign),...available.map(c=>c.name)]);
  const groups = [['all','Todas',sessions.length],['files','Arquivos',sessions.filter(isFile).length],
    ['pending','Não processadas e em andamento',sessions.filter(unfinished).length],
    ...campaigns.map(c => ['campaign:'+c,c,sessions.filter(r=>r.campaign===c).length])];
  if (!groups.some(([id])=>tab===id)) tab='all';
  const nav = el('tabs');
  const offset = nav.scrollLeft;
  nav.replaceChildren(...groups.map(([id,label,count])=>{
    const campaign = id.startsWith('campaign:') && (sessions.find(r=>r.campaign===label)
      || {...available.find(c=>c.name===label),campaign:label});
    const b = node('button',campaign ? '' : label+' · '+count);
    if (campaign) {
      b.className='campaign-tab';
      const art=campaignArt(campaign);
      b.title=art.title+' · '+count;
      b.setAttribute('aria-label',b.title);
      b.append(art,node('span',String(count),'campaign-count'));
      if (campaign.closed) b.append(node('span','Finalizada','campaign-ended'));
    }
    b.type = 'button';
    b.setAttribute('aria-pressed',String(tab===id));
    b.onclick = () => {
      tab=id;
      el('list').parentElement?.scrollTo(0,0);
      page=0;
      for (const key of ['status','material','season','search']) el(key).value='';
      for (const sibling of nav.children) sibling.setAttribute('aria-pressed',String(sibling===b));
      render();
    };
    return b;
  }));
  nav.scrollLeft=offset;
}

function resources(rows) {
  // O mesmo endereço pode vir com espaços ou codificado. Cada campanha mostra um link de cada tipo.
  const shared = new Map();
  const add=(campaign,key,url)=>{
    const id=campaign+'\n'+key;
    const a=url && !shared.has(id) && link(key,url);
    if (a) shared.set(id,{a,campaign});
  };
  const visible=new Set(rows.map(row=>row.campaignKey));
  for (const c of campaignList) {
    if (!visible.has(c.rss_key) && tab!=='campaign:'+c.name) continue;
    add(c.name,'RSS',c.rss);
    add(c.name,'Transcrições gerais',c.transcripts);
  }
  for (const row of rows) for (const key of ['RSS','Transcrições gerais']) add(row.campaign || 'Outros',key,row.links?.[key]);
  const groups = new Map();
  for (const {campaign,a} of shared.values()) {
    if (!groups.has(campaign)) {
      const group=node('div');
      group.append(campaignArt(rows.find(row=>row.campaign===campaign) || {campaign,cover:campaignList.find(c=>c.name===campaign)?.cover}));
      groups.set(campaign,group);
    }
    groups.get(campaign).append(a);
  }
  const box=el('resources');
  box.replaceChildren();
  if (groups.size > 1) {
    const details = node('details');
    details.append(node('summary','RSS e transcrições por campanha'),...groups.values());
    box.append(details);
  } else box.append(...groups.values());
}

function render() {
  const q=normalize(el('search').value.trim());
  const rows=sessions.filter(r=>tab==='all'||(tab==='files'?isFile(r):tab==='pending'?unfinished(r):tab==='campaign:'+r.campaign));
  resources(rows);
  const filtered=rows.filter(r=>(!el('season').value||season(r)===el('season').value)
    && (!el('material').value||material(r,el('material').value))
    && (!el('status').value||el('status').value===r.status)
    && normalize([sessionName(r),r.origin,r.fileName,r.code,r.campaign,r.date,...(r.people||[])].join(' ')).includes(q));
  const pages=Math.max(1,Math.ceil(filtered.length/pageSize));
  page=Math.min(page,pages-1);
  el('info').textContent=(filtered.length ? filtered.length+' de '+rows.length+' registros' : 'Nenhum resultado')
    +' · '+rows.filter(r=>active.includes(r.status)).length+' em andamento ou na fila'
    +(source?.synced_at ? ' · Acervo sincronizado em '+date(source.synced_at) : '');
  el('list').replaceChildren(...filtered.slice(page*pageSize,(page+1)*pageSize).map(rowNode));
  el('prev').disabled=page===0;
  el('next').disabled=page===pages-1;
  el('page').textContent=(page+1)+' / '+pages;
}

function options(key,values) {
  const select=el(key);
  const saved=select.value;
  select.replaceChildren(new Option(key==='material'?'Todos':'Todas',''),...values.map(v=>new Option(v,v)));
  select.value=values.includes(saved)?saved:'';
}

el('closed').onchange=()=>{
  page=0;
  el('list').parentElement?.scrollTo(0,0);
  refresh();
};

function refresh() {
  for(const id of chosen)if(!allSessions.some(r=>r.recordingId===id&&r.joinable))chosen.delete(id);
  selectionCount();
  el('edit').disabled=!source;
  sessions=allSessions.filter(row=>el('closed').checked || !row.closed);
  options('status',distinct(sessions.map(r=>r.status)));
  options('season',distinct(sessions.map(season)));
  options('material',files);
  drawTabs();
  render();
}

async function zipRequest(id,action,extra={}) {
  const response=await fetch('/api/sessions/zip',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({id,action,...extra})});
  const data=await response.json();
  if (!response.ok) throw new Error(data.error || 'Não foi possível acessar o ZIP.');
  return data;
}

const dialog=el('dialog');
const confirmButton=el('confirm');
const message=el('action-info');
let busy=false, sequence=0;
dialog.oncancel=event=>{ if (busy) event.preventDefault(); };
el('cancel').onclick=()=>dialog.close();

async function inspectZip(row) {
  const request=++sequence;
  const id=row.recordingId;
  el('file').textContent=row.title;
  el('typed').value='';
  el('verify').hidden=confirmButton.hidden=true;
  message.textContent='Verificando arquivo e permissões…';
  dialog.showModal();
  try {
    const {name,size,canDelete,canTrash,sessionName:expected}=await zipRequest(id,'inspect');
    if (request!==sequence || !dialog.open) return;
    el('file').textContent=name+' · '+(Number(size)/1048576).toLocaleString('pt-BR',{maximumFractionDigits:1})+' MB';
    if (!canTrash && !canDelete) {
      message.textContent='Este ZIP não pode ser removido pela PIA. Confira o arquivo no Drive.';
      return;
    }
    message.textContent=canDelete ? 'A exclusão permanente do ZIP é irreversível. O histórico e os materiais publicados serão mantidos.'
      : 'Este ZIP pode ser a única cópia das faixas originais. Na lixeira ainda ocupa espaço. Para liberar espaço, reabra Gerenciar e confirme a exclusão permanente.';
    el('verify').hidden=false;
    el('zip-name').textContent=expected;
    confirmButton.hidden=false;
    confirmButton.textContent=canDelete?'Excluir definitivamente':'Mover para a lixeira';
    confirmButton.disabled=true;
    el('typed').oninput=()=>{confirmButton.disabled=el('typed').value!==expected;};
    confirmButton.onclick=async()=>{
      if (busy || el('typed').value!==expected) return;
      busy=true;
      el('cancel').disabled=confirmButton.disabled=true;
      confirmButton.hidden=el('verify').hidden=true;
      message.textContent='Aguardando confirmação do Drive…';
      try {
        await zipRequest(id,canDelete?'delete':'trash',{name,size,confirm:el('typed').value});
        message.textContent=canDelete?'ZIP excluído definitivamente.':'ZIP movido para a lixeira. Para excluir definitivamente, feche e reabra Gerenciar.';
        version=undefined;
        await load();
      } catch (error) { message.textContent=error.message; }
      finally { busy=false; el('cancel').disabled=false; }
    };
  } catch (error) { if (request===sequence) message.textContent=error.message; }
}

async function load() {
  if (loading || document.hidden || !['','#recordings'].includes(location.hash.split('/')[0])) return;
  loading = true;
  el('update').disabled = true;
  try {
    const response = await fetch('/api/sessions', {headers: version ? {'If-None-Match':version} : {}});
    if (response.status === 401) {
      campaignList=[];
      allSessions = [];
      source = version = undefined;
      refresh();
      return;
    }
    if (response.status !== 304) {
      if (!response.ok) throw new Error();
      const data = await response.json();
      allSessions = data.sessions.sort((a,b) => Number(active.includes(b.status))-Number(active.includes(a.status)) || Number(b.status==="Gravando")-Number(a.status==="Gravando"));
      campaignList=data.campaigns || [];
      source = data.source;
      refresh();
      version = response.headers.get('ETag');
    }
    el('warning').hidden = !source?.failed && !source?.youtube_failed && !source?.rss_failed;
    if (source?.rss_pending || source?.rss_failed) notice('Atualização dos feeds pendente. A PIA tentará novamente automaticamente.',true);
    else if (el('notice').dataset?.pending==='yes') notice('Atualização dos feeds concluída.');
    el('warning').textContent = [source?.rss_failed && 'Não foi possível confirmar a atualização dos feeds.',source?.failed && 'Falha na sincronização do armazenamento. Exibindo o último acervo disponível.',
      source?.youtube_failed && 'YouTube indisponível. Os links já encontrados foram mantidos.'].filter(Boolean).join(' ');
  } catch {
    el('warning').hidden = false;
    el('warning').textContent = 'Não foi possível atualizar o catálogo. Tente novamente.';
    if (!version) el('info').textContent = '';
  } finally {
    el('update').disabled = false;
    loading = false;
  }
}

for (const field of ['search','season','material','status']) el(field).oninput = () => { page = 0; el('list').parentElement?.scrollTo(0,0); render(); };
function turn(delta) {
  page += delta;
  const table=el('list').parentElement;
  if (table) table.scrollTop=0;
  render();
}
el('prev').onclick = () => turn(-1);
el('next').onclick = () => turn(1);
el('update').onclick = load;
window.addEventListener('hashchange',load);
document.addEventListener('visibilitychange',load);
setInterval(load,15000);
void load();



let editing, moving, editingEpisode=false, saving=false;
const choice=el('choice'), destination=el('destination');
const editor=el('editor'), mover=el('mover');

function notice(text,pending=false) {
  el('notice').textContent=text;
  el('notice').hidden=false;
  el('notice').dataset.pending=pending?'yes':'no';
}
function campaignOptions(select,rows) {
  select.replaceChildren(...rows.map(c=>new Option(c.name+(c.closed?' · Finalizada':''),c.rss_key)));
}

let registered=[];
function personOptions(select,value,empty) {
  const known=registered.includes(value) || !value;
  select.replaceChildren(new Option(empty,''),...registered.map(name=>new Option(name,name)),
    ...(known?[]:[new Option(value+' (não cadastrado)',value)]));
  select.value=value;
}
function playerLine(player='',character='') {
  const row=node('div','','player-line');
  const select=node('select'), input=node('input');
  personOptions(select,player,'Escolha o jogador');
  input.maxLength=300;
  input.placeholder='Personagem';
  input.value=character;
  for (const [field,label] of [[select,'Jogador'],[input,'Personagem']]) {
    field.required=true;
    field.setAttribute('aria-label',label);
    row.append(field);
  }
  const remove=node('button','Remover');
  remove.type='button';
  remove.onclick=()=>row.remove();
  row.append(remove);
  el('players').append(row);
}

const blankCampaign={name:'',title:'',description:'',link:'',author:'',narrator:'',closed:false,explicit:false,players:{'':''}};
const coverHint='Imagem quadrada, de preferência com 1400 a 3000 pixels. Outras proporções são cortadas no centro.';
let coverBlob;
function resetCover() {
  coverBlob=undefined;
  el('cover-preview').hidden=true;
  el('cover-info').textContent=(editing.cover?'A capa atual será mantida. ':'Esta campanha ainda não tem capa. ')+coverHint;
}
async function readCover(file) {
  let bitmap;
  try { bitmap=await createImageBitmap(file); } catch { throw new Error('Não foi possível ler essa imagem. Use JPG, PNG ou WebP.'); }
  const side=Math.min(bitmap.width,bitmap.height);
  if (side<300) throw new Error('A imagem é pequena demais. Use pelo menos 300 × 300 pixels.');
  const draw=(canvas,size)=>{
    canvas.width=canvas.height=size;
    const context=canvas.getContext('2d');
    context.fillStyle='#fff';
    context.fillRect(0,0,size,size);
    context.drawImage(bitmap,(bitmap.width-side)/2,(bitmap.height-side)/2,side,side,0,0,size,size);
  };
  const canvas=node('canvas');
  draw(canvas,Math.min(3000,Math.max(1400,side)));
  for (const quality of [.9,.8,.65]) {
    const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',quality));
    if (blob && blob.size<=5000000) {
      draw(el('cover-preview'),140);
      return blob;
    }
  }
  throw new Error('A imagem ficou grande demais. Escolha outra.');
}
async function sendCover(key) {
  const response=await fetch('/api/campaigns/cover?key='+encodeURIComponent(key),
    {method:'POST',headers:{'Content-Type':'image/jpeg'},body:coverBlob});
  const data=await response.json().catch(()=>({}));
  if (!response.ok) throw new Error('A campanha foi salva, mas a capa não. '+(data.error||'Tente enviar a imagem de novo.'));
}
function fillEditor() {
  editing=campaignList.find(c=>c.rss_key===choice.value) || blankCampaign;
  for (const key of ['name','title','description','link','author'])
    el(key==='title'?'title-input':key).value=editing[key];
  personOptions(el('narrator'),editing.narrator,'Sem narrador');
  el('ended').checked=editing.closed;
  el('explicit').checked=editing.explicit;
  el('players').replaceChildren();
  for (const [name,character] of Object.entries(editing.players)) playerLine(name,character);
  el('edit-save').textContent=editing===blankCampaign?'Criar campanha':'Salvar campanha';
  resetCover();
  el('edit-error').textContent='';
}

el('edit').onclick=()=>{
  campaignOptions(choice,campaignList);
  choice.prepend(new Option('+ Nova campanha',''));
  const current=campaignList.find(c=>'campaign:'+c.name===tab);
  choice.value=(current || campaignList[0])?.rss_key || '';
  fillEditor();
  editor.showModal();
  void loadRegistered();
};
async function loadRegistered() {
  const info=el('players-info');
  try {
    const {people}=await peopleRequest({cache:'no-store'});
    registered=people.map(p=>p.name);
    info.textContent=registered.length?'Falta alguém? Cadastre em Jogadores e nicks.':'Cadastre os jogadores em Jogadores e nicks para escolher aqui.';
  } catch (error) { info.textContent=error.message; }
  // Mantém o que já foi escolhido enquanto a lista carregava.
  personOptions(el('narrator'),el('narrator').value,'Sem narrador');
  for (const row of el('players').children) personOptions(row.children[0],row.children[0].value,'Escolha o jogador');
}
choice.onchange=fillEditor;
el('cover-pick').onclick=()=>el('cover-file').click();
el('cover-file').onchange=async()=>{
  const file=el('cover-file').files[0], campaign=editing;
  el('cover-file').value='';
  if (!file) return;
  try {
    const blob=await readCover(file);
    if (campaign!==editing) return;
    coverBlob=blob;
    el('cover-preview').hidden=false;
    el('cover-info').textContent='A nova capa será enviada ao salvar.';
  } catch (error) { el('cover-info').textContent=error.message; }
};
el('add-player').onclick=()=>playerLine();

function occupied(target,seasonNumber) {
  return new Set(allSessions.filter(r=>r.links?.MP3!==moving?.links?.MP3 && r.campaignKey===target && +season(r)===seasonNumber)
    .map(r=>Number(parts(r)[2])).filter(Number.isInteger));
}
function suggest() {
  const used=occupied(destination.value,+el('new-season').value);
  const original=+parts(moving)[2] || 1;
  let next=original;
  if (used.has(original)) {
    while (used.has(next)) next++;
    if (next>999) {
      next=1;
      while (used.has(next)) next++;
    }
  }
  el('new-episode').value=next;
  el('suggestion').textContent=next===original?'Número original disponível. Você pode alterá-lo.':
    'O episódio '+original+' já existe nesta temporada. Sugestão de número livre: '+next+'.';
}
const moveExplanation=el('move-explanation').textContent;
function openMove(row,editOnly=false) {
  editingEpisode=editOnly;
  el('move-heading').textContent=editOnly?'Editar episódio':'Mover episódio';
  el('episode-label').hidden=!editOnly;
  el('episode-title').value=row.title;
  el('episode-title').required=editOnly;
  el('destination-label').hidden=editOnly;
  destination.disabled=editOnly;
  el('move-explanation').textContent=editOnly?'O título e a numeração serão atualizados no catálogo e no RSS. Os links e arquivos originais serão preservados.':moveExplanation;
  el('move-save').textContent=editOnly?'Salvar e atualizar RSS':'Mover e atualizar feeds';
  moving=row;
  el('moving').textContent=row.campaign+' · '+sessionName(row);
  el('move-error').textContent='';
  campaignOptions(destination,campaignList.filter(c=>c.rss_key!==row.campaignKey));
  destination.prepend(new Option('Escolha uma campanha',''));
  destination.value='';
  el('new-season').value=+season(row)||1;
  el('new-episode').value=+parts(row)[2]||1;
  el('suggestion').textContent='';
  mover.showModal();
}
destination.onchange=suggest;
el('new-season').onchange=()=>{if(!editingEpisode) suggest();};

async function submitChange(kind,body) {
  if (saving) return;
  const modal=kind==='edit'?editor:mover;
  const error=el(kind+'-error');
  error.textContent='';
  saving=true;
  el(kind+'-save').disabled=el(kind+'-close').disabled=true;
  try {
    const response=await fetch('/api/campaigns',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    const data=await response.json();
    if (!response.ok) throw new Error(data.error || 'Falha ao salvar.');
    if (kind==='edit' && coverBlob) {
      try { await sendCover(data.key || body.key); }
      catch (e) {
        // A campanha já mudou no servidor. Recarrega a revisão para permitir outra tentativa.
        version=undefined;
        await load();
        const kept=coverBlob;
        campaignOptions(choice,campaignList);
        choice.prepend(new Option('+ Nova campanha',''));
        choice.value=data.key || body.key;
        fillEditor();
        coverBlob=kept;
        el('cover-preview').hidden=false;
        throw e;
      }
    }
    modal.close();
    const target=campaignList.find(c=>c.rss_key===body.target);
    if (target) {
      if (target.closed) el('closed').checked=true;
      tab='campaign:'+target.name;
    } else if (kind==='edit' && (body.action==='create' || tab==='campaign:'+editing.name)) tab='campaign:'+body.name;
    for (const field of ['search','season','material','status']) el(field).value='';
    page=0;
    version=undefined;
    notice(body.action==='create'?'Campanha criada. Gerando o feed e a página de transcrições…':data.pending?'Alteração salva. Atualizando os feeds…':'Campanha salva.',data.pending);
    await load();
  } catch (e) { error.textContent=e.message; }
  finally {
    saving=false;
    el(kind+'-save').disabled=el(kind+'-close').disabled=false;
  }
}
for (const [kind,modal] of [['edit',editor],['move',mover]]) {
  el(kind+'-close').onclick=()=>modal.close();
  modal.oncancel=e=>{ if (saving) e.preventDefault(); };
}
el('edit-form').onsubmit=e=>{
  e.preventDefault();
  const entries=[...el('players').children].map(line=>[line.children[0].value.trim(),line.children[1].value.trim()]);
  if (new Set(entries.map(([name])=>normalize(name))).size!==entries.length) {
    el('edit-error').textContent='Um jogador foi informado duas vezes.';
    return;
  }
  const fields=Object.fromEntries(['name','description','link','author','narrator'].map(k=>[k,el(k).value]));
  const target=editing===blankCampaign?{action:'create'}:{action:'edit',key:editing.rss_key,revision:editing.revision};
  void submitChange('edit',{...fields,...target,
    title:el('title-input').value,closed:el('ended').checked,explicit:el('explicit').checked,players:Object.fromEntries(entries)});
};
el('move-form').onsubmit=e=>{
  e.preventDefault();
  const s=+el('new-season').value, episode=+el('new-episode').value;
  const target=editingEpisode?moving.campaignKey:destination.value;
  if (occupied(target,s).has(episode)) {
    el('move-error').textContent='Esse número já existe na temporada de destino. Escolha outro.';
    return;
  }
  void submitChange('move',{action:editingEpisode?'episode':'move',key:moving.campaignKey,target,
    title:el('episode-title').value,previousTitle:moving.title,previousCode:moving.code,
    season:s,episode,audio:moving.links.MP3});
};

const peopleModal=el('people-dialog');
let peopleRevision, savingPeople=false;
function personLine({name='',handles=[],discordId=''}={}) {
  const row=node('div','','player-line person-line');
  for (const [label,value,limit] of [['Nome',name,120],['Usuários do Discord',handles.join(', '),2400],['ID do Discord',discordId,20]]) {
    const input=node('input');
    input.maxLength=limit;
    input.placeholder=label;
    input.setAttribute('aria-label',label);
    input.value=value;
    if (label==='Nome') {
      input.required=true;
      input.setAttribute('list','catalog-people-names');
    } else input.spellcheck=false;
    if (label==='ID do Discord') input.inputMode='numeric';
    row.append(input);
  }
  const remove=node('button','Remover');
  remove.type='button';
  remove.onclick=()=>row.remove();
  row.append(remove);
  el('people-list').append(row);
}
async function peopleRequest(options) {
  const response=await fetch('/api/podcast/people',options);
  const data=await response.json();
  if (!response.ok) throw new Error(data.error||'Não foi possível acessar os jogadores.');
  return data;
}
el('people').onclick=async()=>{
  el('people-list').replaceChildren();
  el('people-error').textContent='';
  el('people-missing').hidden=true;
  el('people-save').disabled=el('people-add').disabled=true;
  peopleModal.showModal();
  try {
    const {people,revision}=await peopleRequest({cache:'no-store'});
    peopleRevision=revision;
    el('people-list').replaceChildren();
    for (const person of people) personLine(person);
    const active=campaignList.filter(c=>!c.closed);
    const names=distinct(active.flatMap(c=>[c.narrator,...Object.keys(c.players)]));
    el('people-names').replaceChildren(...names.map(name=>new Option(name,name)));
    const known=new Set(people.filter(p=>p.handles.length).map(p=>p.name));
    const missing=names.filter(name=>!known.has(name));
    el('people-missing').textContent='Sem usuário do Discord em campanhas ativas: '+missing.join(', ')+'.';
    el('people-missing').hidden=!missing.length;
    el('people-save').disabled=el('people-add').disabled=false;
  } catch (error) { el('people-error').textContent=error.message; }
};
el('people-add').onclick=()=>personLine();
el('people-close').onclick=()=>peopleModal.close();
peopleModal.oncancel=e=>{ if (savingPeople) e.preventDefault(); };
el('people-form').onsubmit=async e=>{
  e.preventDefault();
  if (savingPeople) return;
  savingPeople=true;
  el('people-error').textContent='';
  el('people-save').disabled=el('people-close').disabled=true;
  const people=[...el('people-list').children].map(row=>({name:row.children[0].value,
    handles:row.children[1].value.split(',').map(v=>v.trim()).filter(Boolean),discordId:row.children[2].value}));
  try {
    await peopleRequest({method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({people,revision:peopleRevision})});
    peopleModal.close();
    notice('Jogadores salvos. Valem a partir do próximo processamento.');
  } catch (error) { el('people-error').textContent=error.message; }
  finally {
    savingPeople=false;
    el('people-save').disabled=el('people-close').disabled=false;
  }
};

const settingsModal=el('settings-dialog');
const settingsForm=el('settings-form');
const audioFields=[['silence_threshold_db','Limiar de silêncio','dB'],['minimum_silence_seconds','Silêncio mínimo para cortar','s'],
  ['keep_silence_seconds','Silêncio mantido no corte','s'],['fade_seconds','Fade nos cortes','s'],
  ['compressor_threshold_db','Compressor, limiar','dB'],['compressor_ratio','Compressor, razão',': 1'],
  ['compressor_attack_ms','Compressor, ataque','ms'],['compressor_release_ms','Compressor, liberação','ms'],
  ['loudness_lufs','Volume alvo','LUFS'],['loudness_range','Faixa de volume','LU'],['true_peak_db','Pico máximo','dBTP']];
for (const [key,label,unit] of audioFields) {
  const field=node('label',label+' ('+unit+')'), input=node('input');
  input.name='audio.'+key;
  input.type='number';
  input.step='any';
  input.required=true;
  // Um campo inválido dentro da seção fechada não receberia foco.
  input.oninvalid=()=>{ input.closest('details').open=true; };
  field.append(input);
  el('settings-audio').append(field);
}
let settingsRevision, settingsData, savingSettings=false, feedTimer;
const settingsField=name=>settingsForm.elements.namedItem(name);
async function podcastRequest(name,payload) {
  const response=await fetch('/api/podcast/'+name,payload ? {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)} : {cache:'no-store'});
  const data=await response.json().catch(()=>({}));
  if (!response.ok) throw new Error(data.error||'Não foi possível acessar as configurações.');
  return data;
}
function fillSettings({settings,accounts}) {
  settingsData=settings;
  for (const [key,value] of Object.entries(settings.outputs)) settingsField('outputs.'+key).checked=value;
  const {ownerEmail,...publication}=settings.publication;
  el('settings-email').value=document.getElementById('account-email').textContent;
  for (const [key,value] of Object.entries(publication)) settingsField('publication.'+key).value=value;
  for (const [key,value] of Object.entries(settings.audio)) {
    if (key==='remove_silence') settingsField('audio.'+key).checked=value;
    else settingsField('audio.'+key).value=value;
  }
  settingsField('minimum').value=settings.minimumSeconds/60;
  const account=settingsField('storage.account'), bucket=settingsField('storage.bucket');
  account.replaceChildren(new Option('Escolha uma conta',''),...accounts.map(a=>new Option(a.name,a.id)));
  account.value=accounts.some(a=>a.id===settings.storage.account) ? settings.storage.account : '';
  account.onchange=()=>{ bucket.placeholder=accounts.find(a=>a.id===account.value)?.bucket||''; };
  account.onchange();
  bucket.value=settings.storage.bucket;
  settingsField('taverns.notify').checked=settings.taverns.notify;
}
function tavernsChoices(channels,selected) {
  const known=new Set(channels.map(c=>c.value));
  const list=[...channels,...selected.filter(value=>!known.has(value)).map(value=>({value,label:'Canal salvo '+value.split('/')[1]}))];
  el('settings-channels').replaceChildren(...list.map(({value,label})=>{
    const line=node('label'), input=node('input');
    input.type='checkbox';
    input.name='channel';
    input.value=value;
    input.checked=selected.includes(value);
    line.append(input,' '+label);
    return line;
  }));
}
async function loadTaverns(selected) {
  const info=el('settings-taverns-info');
  tavernsChoices([],selected);
  info.textContent='Consultando canais da Tav.gg…';
  try {
    const {configured,channels}=await podcastRequest('taverns');
    if (!settingsModal.open) return;
    tavernsChoices(channels,selected);
    info.textContent=!configured?'Salve o token do bot em Conectores → Taverns para escolher os canais.':
      channels.length?'Escolha onde o episódio será anunciado.':'O bot ainda não está em nenhuma taverna.';
  } catch (error) { info.textContent=error.message; }
}
async function showFeeds(start) {
  clearTimeout(feedTimer);
  const button=el('settings-rebuild'), info=el('settings-feeds-info');
  button.disabled=true;
  try {
    const state=await podcastRequest('feeds',start&&{});
    button.disabled=!!state.running;
    if (state.running) {
      info.textContent='Reconstruindo feeds: '+state.done+' de '+state.total+'. Pode fechar esta janela.';
      if (settingsModal.open) feedTimer=setTimeout(showFeeds,3000);
    } else info.textContent=state.total===undefined?'':state.failed.length?'Não foi possível reconstruir: '+state.failed.join(', ')+'.':
      'Feeds conferidos: '+state.total+'. Atualizados: '+state.changed+'.';
  } catch (error) { info.textContent=error.message;button.disabled=false; }
}
el('settings').onclick=async()=>{
  el('settings-error').textContent='';
  el('settings-save').disabled=true;
  el('settings-fields').disabled=true;
  settingsModal.showModal();
  try {
    const data=await podcastRequest('settings');
    settingsRevision=data.revision;
    fillSettings(data);
    el('settings-save').disabled=el('settings-fields').disabled=false;
    void loadTaverns(data.settings.taverns.channels);
    void showFeeds();
  } catch (error) { el('settings-error').textContent=error.message; }
};
el('settings-rebuild').onclick=()=>{
  if (confirm('Reconstruir os feeds de todas as campanhas ativas a partir dos arquivos publicados?')) void showFeeds(true);
};
el('settings-close').onclick=()=>settingsModal.close();
settingsModal.onclose=()=>clearTimeout(feedTimer);
settingsModal.oncancel=e=>{ if (savingSettings) e.preventDefault(); };
settingsForm.onsubmit=async e=>{
  e.preventDefault();
  if (savingSettings) return;
  savingSettings=true;
  el('settings-error').textContent='';
  el('settings-save').disabled=el('settings-close').disabled=true;
  const read=(group,value)=>Object.fromEntries(Object.keys(settingsData[group]).map(key=>[key,value(settingsField(group+'.'+key))]));
  const settings={
    outputs:read('outputs',f=>f.checked),
    publication:read('publication',f=>f.value),
    audio:read('audio',f=>f.type==='checkbox'?f.checked:f.valueAsNumber),
    storage:read('storage',f=>f.value),
    minimumSeconds:Math.round(settingsField('minimum').valueAsNumber*60),
    taverns:{notify:settingsField('taverns.notify').checked,
      channels:[...el('settings-channels').querySelectorAll('input:checked')].map(i=>i.value)},
  };
  try {
    await podcastRequest('settings',{settings,revision:settingsRevision});
    settingsModal.close();
    notice('Configurações salvas. Valem a partir do próximo processamento.');
  } catch (error) { el('settings-error').textContent=error.message; }
  finally {
    savingSettings=false;
    el('settings-save').disabled=el('settings-close').disabled=false;
  }
};

const sessionModal=el('session');
const typedName=el('session-typed');
const submitSession=el('session-submit');
let review, submitting=false, serial=0;
sessionModal.oncancel=e=>{if(submitting)e.preventDefault();};
el('session-close').onclick=()=>sessionModal.close();

async function sessionRequest(endpoint,payload) {
  const result=await fetch('/api/sessions/'+endpoint,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});
  const data=await result.json().catch(()=>({}));
  if (!result.ok || (!data.ok&&!data.token)) throw new Error(data.error||'Falha na solicitação. Atualize o catálogo e confira a situação.');
  return data;
}

async function sessionAction(row,remove) {
  const id=row.recordingId||row.storageRef;
  const current=++serial;
  review=null;
  typedName.value='';
  el('session-files').replaceChildren();
  el('session-heading').textContent=remove?'Excluir sessão':'Processar no servidor';
  el('session-name').textContent=sessionName(row);
  el('session-error').textContent='';
  el('session-verify').hidden=true;
  submitSession.disabled=true;
  submitSession.textContent=remove?'Excluir sessão':'Iniciar processamento';
  submitSession.className=remove?'delete-session':'';
  el('session-info').textContent=remove?'Conferindo os arquivos vinculados…':
    (row.origin?'O bot criará um painel no Discord para a votação. ':'')+'O servidor vai recuperar o ZIP do Drive, processar o áudio, gerar o resumo e seguir o fluxo de votação e publicação. O Gemini pode gerar custos.';
  sessionModal.showModal();
  if (!remove) {
    review={id,remove};
    submitSession.disabled=false;
    return;
  }
  try {
    const data=await sessionRequest('remove',{action:'preview',id});
    if (!sessionModal.open || current!==serial) return;
    review={id,remove,token:data.token,name:data.name};
    el('session-name').textContent=data.name;
    el('session-info').textContent='Esta ação é irreversível para a PIA e o R2. Os arquivos identificados no Drive vão para a lixeira. Confira os itens abaixo.';
    const labels=['Registro no catálogo',...data.files.map(k=>'Excluir do R2 · '+k),
      ...data.feeds.map(k=>'Remover episódio de '+k),...data.drive.map(k=>'Lixeira do Drive · '+k)];
    if(data.transcript)labels.push('Retirar o texto da página compartilhada de transcrições');
    if(data.local)labels.push('Remover os arquivos locais desta gravação e suas cópias de processamento');
    if(data.video)labels.push('O vídeo externo continuará no YouTube');
    el('session-files').replaceChildren(...labels.map(label=>node('li',label)));
    el('session-verify').hidden=false;
  } catch(error) {
    if(current===serial) {
      el('session-info').textContent='Não foi possível confirmar os arquivos. A exclusão está bloqueada.';
      el('session-error').textContent=error.message;
    }
  }
}
typedName.oninput=()=>{submitSession.disabled=!review?.remove || typedName.value!==review.name;};
el('session-form').onsubmit=async event=>{
  event.preventDefault();
  if (submitting || !review || (review.remove && typedName.value!==review.name)) return;
  submitting=true;
  submitSession.disabled=el('session-close').disabled=true;
  const {remove,token,id}=review;
  review=null;
  try {
    await sessionRequest(remove?'remove':'start',remove?{action:'remove',id,token,confirm:typedName.value}:{id});
    sessionModal.close();
    notice(remove?'Sessão excluída.':'Sessão adicionada à fila do servidor.');
    version=undefined;
    await load();
  } catch(error) {
    el('session-error').textContent=error.message+' Feche e confira a situação antes de tentar novamente.';
  } finally {
    submitting=false;
    el('session-close').disabled=false;
  }
};

const voicesModal=el('voices'), voicesList=el('voices-list'), voicesSubmit=el('voices-submit'), voicesBack=el('voices-back');
let voicesTurn=0, voicesTimer, voicesSending=false;
el('voices-close').onclick=()=>voicesModal.close();
voicesModal.onclose=()=>{
  voicesTurn++;
  clearTimeout(voicesTimer);
  voicesList.replaceChildren();
};
voicesModal.oncancel=e=>{if(voicesSending)e.preventDefault();};

async function voicesRequest(options,id) {
  const result=await fetch('/api/podcast/voices'+(id?'?id='+encodeURIComponent(id):''),options);
  const data=await result.json().catch(()=>({}));
  if (!result.ok) throw new Error(data.error||'Não foi possível acessar a sessão.');
  return data;
}

const spoken=seconds=>seconds<60?Math.round(seconds)+' s':Math.floor(seconds/3600)?elapsed(seconds):Math.round(seconds/60)+' min';
const other='\u0000outra';
function voiceLine(speaker,index,data) {
  const box=node('fieldset','','voice-line');
  box.append(node('legend','Voz '+(index+1)+' · '+spoken(speaker.seconds)+' de fala'));
  for (const clip of speaker.clips) {
    const line=node('div','','voice-clip');
    if (clip.audio) {
      const audio=node('audio');
      audio.controls=true;
      audio.preload='none';
      audio.src='data:audio/mpeg;base64,'+clip.audio;
      audio.setAttribute('aria-label','Trecho da voz '+(index+1)+' em '+elapsed(clip.start));
      line.append(audio);
    }
    line.append(node('small',elapsed(clip.start)+' · '+clip.text));
    box.append(line);
  }
  const select=node('select'), input=node('input');
  const label=name=>name===data.narrator?name+' · Narrador':data.characters[name]?name+' · '+data.characters[name]:name;
  const saved=data.names?data.names[index]:speaker.suggested;
  const names=saved && !data.people.includes(saved)?[...data.people,saved]:data.people;
  select.replaceChildren(new Option('Quem é?',''),...names.map(name=>new Option(label(name),name)),
    new Option('Outra pessoa…',other),new Option('Ignorar (ruído, música)','-'));
  select.value=data.names && saved===null?'-':saved||'';
  select.required=true;
  select.setAttribute('aria-label','Quem é a voz '+(index+1));
  input.maxLength=120;
  input.placeholder='Nome';
  input.setAttribute('aria-label','Nome da voz '+(index+1));
  const show=()=>{input.hidden=select.value!==other;input.required=!input.hidden;};
  select.onchange=show;
  show();
  box.append(select,input);
  if (!data.names && speaker.suggested) box.append(node('small','Sugestão pela voz · '+Math.round(speaker.score*100)+'% de semelhança'));
  box.choice=()=>select.value==='-'?null:select.value===other?input.value.trim():select.value;
  return box;
}

function drawSaved(row,names) {
  el('voices-saved').replaceChildren(...(names.length?[node('small','Vozes guardadas:')]:[]),...names.map(name=>{
    const button=node('button','Apagar a voz de '+name);
    button.type='button';
    button.onclick=async()=>{
      button.disabled=true;
      try {
        await voicesRequest({method:'POST',headers:{'Content-Type':'application/json'},
          body:JSON.stringify({action:'forget',id:row.storageRef,name})});
        drawSaved(row,names.filter(n=>n!==name));
      } catch (error) { el('voices-error').textContent=error.message; button.disabled=false; }
    };
    return button;
  }));
}

function drawVoices(row,data,correcting=false) {
  const {state}=data, choosing=state==='review'||correcting, waiting=['separating','composing','releasing'].includes(state);
  el('voices-info').textContent=choosing?'Ouça os trechos e confirme quem é cada voz. Se a mesma pessoa aparecer em mais de uma voz, repita o nome. Ao continuar, o Gemini escreve o resumo e pode gerar custos.':{
    available:'A PIA vai transcrever o áudio publicado e separar as falas por voz. Isso roda em segundo plano, um trecho por vez, e os episódios novos passam na frente. Depois você confere quem é cada voz.',
    separating:'Você pode fechar esta janela. O catálogo mostra quando as vozes estiverem prontas para conferir.',
    composing:'Gerando legendas, transcrição e resumo. Você pode fechar esta janela.',
    ready:'Confira o resultado. Publicar envia TXT, SRT, VTT e resumo para junto do MP3 e atualiza o RSS e a página de transcrições. O MP3 não muda.',
    releasing:'Enviando os arquivos.',published:'Arquivos publicados.',failed:'O trabalho já feito foi guardado.'}[state];
  el('voices-error').textContent=state==='failed'?data.error||'':'';
  const bar=el('voices-progress');
  bar.hidden=!waiting;
  if (waiting) {
    bar.value=data.percent||0;
    el('voices-info').textContent+=' '+(data.step?data.step+' · '+Math.round(data.percent||0)+'%':'Na fila.');
  }
  voicesList.replaceChildren(...(choosing?data.speakers.map((s,i)=>voiceLine(s,i,data)):[]));
  el('voices-memory').hidden=!choosing;
  el('voices-remember').checked=false;
  drawSaved(row,data.saved||[]);
  const draft=state==='ready'&&!correcting;
  el('voices-draft').hidden=!draft;
  if (draft) for (const key of ['quick','full','text']) el('voices-'+key).textContent=data.draft[key];
  const [caption,action]=choosing?['Gerar arquivos','names']:{available:['Separar falas','start'],ready:['Publicar arquivos','release'],
    failed:['Tentar novamente','retry']}[state]||[];
  voicesSubmit.hidden=!caption;
  voicesSubmit.disabled=false;
  voicesSubmit.textContent=caption||'';
  voicesBack.hidden=choosing||!['ready','published'].includes(state);
  voicesBack.onclick=()=>drawVoices(row,data,true);
  el('voices-form').onsubmit=async event=>{
    event.preventDefault();
    if (voicesSending||!action) return;
    const turn=voicesTurn;
    voicesSending=true;
    voicesSubmit.disabled=true;
    el('voices-error').textContent='';
    try {
      await voicesRequest({method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action,id:row.storageRef,
        ...(action==='names'&&{names:[...voicesList.children].map(line=>line.choice()),remember:el('voices-remember').checked}),
        ...(action==='release'&&{draft:data.draft.draft})})});
      version=undefined;
      void load();
      if (turn===voicesTurn) await pollVoices(row,turn);
    } catch (error) {
      if (turn===voicesTurn) { el('voices-error').textContent=error.message; voicesSubmit.disabled=false; }
    } finally { voicesSending=false; }
  };
}

async function pollVoices(row,turn) {
  clearTimeout(voicesTimer);
  try {
    const data=await voicesRequest({cache:'no-store'},row.storageRef);
    if (turn!==voicesTurn) return;
    drawVoices(row,data);
    if (!['separating','composing','releasing'].includes(data.state)) return;
  } catch (error) {
    if (turn!==voicesTurn) return;
    el('voices-error').textContent=error.message;
  }
  voicesTimer=setTimeout(()=>pollVoices(row,turn),5000);
}

function openVoices(row) {
  const turn=++voicesTurn;
  el('voices-name').textContent=sessionName(row);
  el('voices-info').textContent='Consultando…';
  el('voices-error').textContent='';
  for (const id of ['progress','memory','draft','submit','back']) el('voices-'+id).hidden=true;
  voicesModal.showModal();
  return pollVoices(row,turn);
}

async function showSteps(row) {
  const names=['Obter ZIP','Extrair e identificar','Mixar áudio','Editar e compilar','Transcrever',
    'Legendas e roteiro','Resumo e sugestões','Votação do nome','Nome e metadados','Envio ao R2',
    'RSS e transcrições','Confirmar publicação','Anúncio'];
  const modal=node('dialog'), title=node('h3',sessionName(row)), list=node('ol');
  const status=node('p'), retry=node('button','','start-session'), close=node('button','Fechar');
  status.setAttribute('role','status');
  modal.setAttribute('aria-label','Etapas do processamento');
  retry.hidden=true;
  modal.append(title,list,status,retry,close);
  document.body.append(modal);
  let timer, sending=false;
  close.onclick=()=>modal.close();
  modal.onclose=()=>{clearTimeout(timer);modal.remove();};
  modal.showModal();
  async function poll() {
    if (!modal.open || sending) return;
    try {
      const result=await fetch('/api/sessions/steps?id='+encodeURIComponent(row.recordingId),{cache:'no-store'});
      if (!result.ok) throw Error();
      const data=await result.json();
      if (!modal.open || sending) return;
      const p=data.progress||{};
      list.replaceChildren(...names.map((name,i)=>{
        const current=i===data.current;
        const label=i<data.current?'Concluída':!current?'Pendente':data.failed?'Falhou':
          data.stopped?'Encerrada':data.label||'Em andamento';
        const li=node('li',name+' · '+label);
        if (current) {
          li.append(node('strong', [p.participant,p.participantsTotal?(p.participantsCompleted||0)+'/'+p.participantsTotal:'',
            Number.isFinite(p.percent)?Math.round(p.percent)+'%':''].filter(Boolean).map(x=>' · '+x).join('')));
          if (Number.isFinite(p.percent)) {
            const bar=node('progress');
            bar.max=100;bar.value=p.percent;bar.setAttribute('aria-label',name);
            li.append(bar);
          }
          if (data.failed) li.append(node('p',data.reason||'O serviço não informou a causa.','catalog-state error'));
          li.setAttribute('aria-current','step');
        }
        return li;
      }));
      status.textContent=data.stopped?'Gravação sem áudio ou abaixo da duração mínima.':
        data.current===names.length?'Processo concluído.':'Atualizado às '+new Date().toLocaleTimeString('pt-BR');
      retry.hidden=!data.kind;
      retry.textContent='Retomar · '+names[data.current];
      retry.onclick=async()=>{
        const warning=data.kind==='publish'?'A votação e o áudio serão preservados. A publicação poderá atualizar o RSS e anunciar o episódio.':
          data.kind==='announcement'?'Confira se a mensagem já chegou ao Discord e à Tav.gg antes de reenviar.':
          'Os arquivos válidos serão reaproveitados. O Gemini pode gerar custos.';
        if (sending || !confirm('Retomar em '+names[data.current]+'? '+warning)) return;
        sending=true;retry.disabled=true;clearTimeout(timer);
        try {
          await sessionRequest('start',{id:row.recordingId,resume:data.kind,at:data.at});
          version=undefined;void load();
        } catch(e) { alert(e.message); }
        finally { sending=false;retry.disabled=false;void poll(); }
      };
    } catch {
      retry.hidden=true;
      status.textContent='Sem atualização. Confira a conexão e o acesso à sessão.';
    }
    if (modal.open && !sending) timer=setTimeout(poll,2000);
  }
  await poll();
}

function selectionCount(){
  el('join').textContent='Unir gravações ('+chosen.size+')';
  el('join').disabled=chosen.size<2||Boolean(el('scan').disabled);
}
const joinModal=el('join-dialog');
let joinParts=[],partTimer;
function showOrder(){
  const order=el('join-list');
  order.replaceChildren(...joinParts.map((row,index)=>{
    const li=node('li',date(row.date)+' · '+elapsed(row.seconds)+' · '+sessionName(row));
    for(const [delta,icon] of [[-1,'↑'],[1,'↓']]){
      const btn=node('button',icon);
      btn.type='button';btn.disabled=!joinParts[index+delta];
      btn.setAttribute('aria-label',delta===1?'Descer parte':'Subir parte');
      btn.onclick=()=>{joinParts.splice(index+delta,0,...joinParts.splice(index,1));showOrder();};
      li.append(btn);
    }
    return li;
  }));
  const overlap=joinParts.some((p,i)=>i && Date.parse(p.date)<Date.parse(joinParts[i-1].endedAt)-1000);
  el('join-warning').textContent=overlap?'Horários sobrepostos ou fora de ordem. Uma gravação completa do Craig pode repetir falas da PIA. Confira antes de emendar.':
    'Cada participante terá silêncio nos trechos em que estiver ausente.';
  el('join-save').disabled=overlap&&el('join-mode').value!=='continuous';
}
el('join').onclick=()=>{
  joinParts=allSessions.filter(r=>chosen.has(r.recordingId)).sort((a,b)=>Date.parse(a.date)-Date.parse(b.date));
  el('join-mode').value='clock';el('join-title').value='';
  showOrder();joinModal.showModal();
};
el('join-mode').onchange=showOrder;
el('join-close').onclick=()=>joinModal.close();
async function partAction(payload){
  clearTimeout(partTimer);
  const status=el('parts-status');
  el('scan').disabled=el('upload').disabled=true;selectionCount();
  try{
    const job=await sessionRequest('parts',payload);
    status.hidden=!job.message;status.textContent=job.message||'';
    if(job.running){
      partTimer=setTimeout(()=>partAction({action:'status'}),4000);
      return;
    }
    if(job.message){version=undefined;await load();}
  }catch(e){status.hidden=false;status.textContent=e.message;}
  el('scan').disabled=el('upload').disabled=false;selectionCount();
}
el('scan').onclick=()=>partAction({action:'scan'});
let sendingZip=false;
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function sendPart(id,offset,blob) {
  for (let attempt=0;;attempt++) {
    let response;
    try {
      response=await fetch('/api/sessions/upload?id='+encodeURIComponent(id)+'&offset='+offset,
        {method:'POST',headers:{'Content-Type':'application/octet-stream'},body:blob});
    } catch { /* Sem conexão. Tenta de novo abaixo. */ }
    const data=response && await response.json().catch(()=>({}));
    if (response?.ok && Number.isSafeInteger(data.offset)) return data.offset;
    if (response && response.status<500) throw new Error(data.error||'O servidor recusou o envio.');
    if (attempt===5) throw new Error('O envio foi interrompido. Confira a conexão e envie de novo.');
    await wait(1000*2**attempt);
  }
}
async function sendZip(file) {
  if (sendingZip) return;
  sendingZip=true;
  clearTimeout(partTimer);
  const status=el('parts-status');
  const show=text=>{status.hidden=false;status.textContent=text;};
  el('scan').disabled=el('upload').disabled=true;selectionCount();
  try {
    show('Preparando o envio de '+file.name+'…');
    const {id,chunk}=await sessionRequest('parts',{action:'upload',name:file.name,size:file.size});
    for (let offset=0;offset<file.size;) {
      show('Enviando '+file.name+' · '+Math.floor(offset/file.size*100)+'%. Mantenha esta página aberta.');
      offset=await sendPart(id,offset,file.slice(offset,offset+chunk));
    }
    sendingZip=false;
    await partAction({action:'import',id});
  } catch(e) {
    show(e.message);
    el('scan').disabled=el('upload').disabled=false;selectionCount();
  } finally { sendingZip=false; }
}
el('upload').onclick=()=>el('upload-file').click();
el('upload-file').onchange=()=>{
  const file=el('upload-file').files[0];
  el('upload-file').value='';
  if (file) void sendZip(file);
};
window.addEventListener('beforeunload',e=>{ if (sendingZip) e.preventDefault(); });
el('join-save').onclick=()=>{
  const title=el('join-title').value.trim();
  if(!title){el('join-title').focus();return;}
  const mode=el('join-mode').value;
  if(mode==='continuous'&&!confirm('Emendar todas as partes, inclusive trechos que possam estar repetidos?'))return;
  joinModal.close();chosen.clear();render();
  void partAction({action:'merge',ids:joinParts.map(r=>r.recordingId),title,mode});
};
if(typeof document!=='undefined' && (!location.hash||location.hash.startsWith('#recordings')) && typeof window.fetch==='function')void partAction({action:'status'});
