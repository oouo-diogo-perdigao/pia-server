import {execFile} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {correctFiles} from './episode_files.js';

export async function migrateCampaigns(db) {
  await db.query(`
    CREATE TABLE IF NOT EXISTS pia_server.campaigns (
      account_id bigint NOT NULL REFERENCES pia_server.accounts(id) ON DELETE CASCADE,
      rss_key text NOT NULL, name text NOT NULL, title text NOT NULL,
      description text NOT NULL, author text NOT NULL, link text NOT NULL,
      narrator text NOT NULL DEFAULT '', players jsonb NOT NULL DEFAULT '{}',
      explicit boolean NOT NULL DEFAULT false, closed boolean NOT NULL DEFAULT false,
      edited boolean NOT NULL DEFAULT false, revision integer NOT NULL DEFAULT 1,
      updated_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(account_id,rss_key)
    );
    ALTER TABLE pia_server.campaigns ADD COLUMN IF NOT EXISTS cover text;
    -- ETag da página de transcrições. NULL pede uma página nova na próxima sincronização.
    ALTER TABLE pia_server.campaigns ADD COLUMN IF NOT EXISTS page text;
    -- E-mail do dono já gravado no RSS. Diferente do e-mail da conta, o feed é corrigido.
    ALTER TABLE pia_server.campaigns ADD COLUMN IF NOT EXISTS owner_email text;
    DROP INDEX IF EXISTS pia_server.campaign_narrator;
    CREATE TABLE IF NOT EXISTS pia_server.episode_moves (
      account_id bigint NOT NULL, audio text NOT NULL, target text NOT NULL,
      season integer NOT NULL, episode integer NOT NULL, origins text[] NOT NULL,
      item text NOT NULL, updated_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY(account_id,audio), FOREIGN KEY(account_id,target) REFERENCES pia_server.campaigns(account_id,rss_key) ON DELETE CASCADE,
      UNIQUE(account_id,target,season,episode)
    );
    ALTER TABLE pia_server.episode_moves ADD COLUMN IF NOT EXISTS title text,
      ADD COLUMN IF NOT EXISTS files text NOT NULL DEFAULT 'cast' CHECK (files IN ('cast','names','done')),
      ADD COLUMN IF NOT EXISTS retag boolean NOT NULL DEFAULT true,
      ADD COLUMN IF NOT EXISTS bytes bigint;
    ALTER TABLE pia_server.session_sources ADD COLUMN IF NOT EXISTS rss_pending boolean NOT NULL DEFAULT false,
      ADD COLUMN IF NOT EXISTS rss_failed boolean NOT NULL DEFAULT false,
      ADD COLUMN IF NOT EXISTS rss_checked timestamptz;
  `);
}

export async function listCampaigns(db,id) {
  return (await db.query(`SELECT rss_key,name,title,description,author,link,narrator,players,explicit,closed,revision,edited,cover
    FROM pia_server.campaigns WHERE account_id=$1 ORDER BY closed,name`,[id])).rows;
}

export function overlay(config,rows) {
  const tables = config.campaign_details || {};
  const byKey = new Map(rows.map(c=>[c.rss_key,c]));
  const active = Object.entries(tables).filter(([,d])=>!byKey.has(d.rss_key) && d.closed !== true);
  for (const c of rows) {
    if (c.closed || !c.narrator) continue;
    const original=Object.values(tables).find(d=>d.rss_key===c.rss_key);
    const {name,title,description,author,link,players,explicit,closed,rss_key}=c;
    active.push([c.narrator,{...original,Campanha:name,title,description,author,link,players,explicit,closed,rss_key}]);
  }
  // O worker agrupa as mesas pelo campo narrator. A chave da primeira mesa continua sendo o narrador.
  const details={};
  for (const [narrator,table] of active) {
    if (!Object.hasOwn(details,narrator)) details[narrator]=table;
    else details[narrator+' · '+table.rss_key]={...table,narrator};
  }
  return {...config,campaign_details:details};
}

export function validateCampaign(input) {
  const result={};
  for (const [key,max] of Object.entries({name:250,title:300,description:10000,author:300,link:2000,narrator:120})) {
    const value=input[key];
    if (typeof value!=='string'||value.length>max||/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(value))
      throw new Error('Verifique os textos e limites dos campos da campanha.');
    result[key]=value.trim();
  }
  if (!result.name || !result.title || !result.description || !result.author)
    throw new Error('Preencha nome, título, descrição e autor.');
  if (result.link) {
    const url=URL.canParse(result.link) && new URL(result.link);
    if (!url || !['https:','http:'].includes(url.protocol)||url.username||url.password)
      throw new Error('Informe um link HTTP ou HTTPS válido.');
  }
  if (typeof input.closed!=='boolean'||typeof input.explicit!=='boolean') throw new Error('Opção inválida.');
  if (!input.closed && !result.narrator) throw new Error('Informe o narrador para ativar a campanha.');
  if (!input.players || Array.isArray(input.players)||typeof input.players!=='object') throw new Error('Jogadores inválidos.');
  const entries=Object.entries(input.players);
  if (entries.length>100 || entries.some(([k,v])=>!k.trim()||typeof v!=='string'||!v.trim()||k.length>120||v.length>300))
    throw new Error('Preencha o jogador e o personagem em cada linha.');
  return {...result,closed:input.closed,explicit:input.explicit,players:input.players};
}

const feedKey = /^campaigns\/[^/]+\/rss\.xml$/;
export async function importCampaigns(db,id,storage,config,keys,options={}) {
  const known=await listCampaigns(db,id);
  const missing=keys.filter(k=>feedKey.test(k)&&!known.some(c=>c.rss_key===k));
  if (!missing.length) return;
  const feeds=await rss(storage,{action:'import',keys:missing});
  for (const key of missing) {
    const [narrator,settings]=Object.entries(config.campaign_details||{}).find(([,d])=>d.rss_key===key)||['',{}];
    const channel=feeds[key];
    const title=settings.title || channel.title || key.split('/')[1];
    const closed=settings.closed ?? Boolean(options.closedKeys?.includes(key));
    await db.query(`INSERT INTO pia_server.campaigns(account_id,rss_key,name,title,description,author,link,narrator,players,explicit,closed)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT(account_id,rss_key) DO NOTHING`,
      [id,key,settings.Campanha||title,title,settings.description||channel.description,settings.author||channel.author||title,
       settings.link||channel.link,narrator,JSON.stringify(settings.players||{}),settings.explicit??channel.explicit,closed]);
  }
}

export function rss(storage,job,timeout=90000) {
  const url=new URL(storage.endpoint);
  if (url.protocol!=='https:' || url.port || url.username || url.password || url.search || url.hash ||
      url.pathname!=='/' || !/^[a-f0-9]{32}(?:[.]eu|[.]fedramp)?[.]r2[.]cloudflarestorage[.]com$/.test(url.hostname))
    throw new Error('Origem inválida.');
  return new Promise((resolve,reject)=>{
    const failure=()=>reject(new Error('Não foi possível confirmar o RSS no armazenamento.'));
    const child=execFile('python3',[fileURLToPath(new URL('./campaign_rss.py',import.meta.url))],
      {timeout,maxBuffer:8000000,env:{PATH:process.env.PATH}},(error,out)=>{
        if (error) return failure();
        try {
          const result=JSON.parse(out);
          if (result.error) return reject(new Error(({missing:'O episódio não foi localizado no RSS de origem.',
            conflict:'Esse número já está ocupado no RSS de destino.',guid:'Identificador de episódio ambíguo.'})[result.error]||'Feed inválido.'));
          resolve(result);
        } catch { failure(); }
      });
    child.stdin.on('error',failure);
    child.stdin.end(JSON.stringify({storage,job}));
  });
}

export async function campaignData(db,id,sessions) {
  const campaigns=await listCampaigns(db,id);
  const {rows:moves}=await db.query('SELECT audio,target,season,episode,title FROM pia_server.episode_moves WHERE account_id=$1',[id]);
  const byAudio=new Map(moves.map(m=>[m.audio,m]));
  const byKey=new Map(campaigns.map(c=>[c.rss_key,c]));
  const {rows:made}=await db.query(`SELECT c.rss_key,s.public_url FROM pia_server.campaigns c
    JOIN pia_server.session_sources s USING(account_id) WHERE account_id=$1 AND c.page<>''`,[id]);
  const bases=new Map(made.map(m=>[m.rss_key,m.public_url]));
  for (const c of campaigns) {
    const folder=c.rss_key.split('/')[1];
    const samples=sessions.filter(s=>s.campaign===folder);
    c.cover=c.cover || samples.find(s=>s.cover)?.cover;
    c.rss=samples.find(s=>s.links?.RSS)?.links.RSS;
    c.transcripts=samples.find(s=>s.links?.['Transcrições gerais'])?.links['Transcrições gerais'];
    if (bases.has(c.rss_key)) {
      // Uma campanha sem episódio próprio também tem feed e página.
      const base=bases.get(c.rss_key).replace(/\/$/,'')+'/campaigns/'+encodeURIComponent(folder);
      c.rss=base+'/rss.xml';
      c.transcripts=base+'/transcripts.html';
    }
  }
  for (const s of sessions) {
    const move=byAudio.get(s.links?.MP3);
    const c=move ? byKey.get(move.target) : campaigns.find(x=>x.rss_key.split('/')[1]===s.campaign ||
      (x.rss && x.rss===s.links?.RSS) || (s.recordingId && x.name===s.campaign));
    if (!c) continue;
    s.campaignKey=c.rss_key;
    s.campaign=c.name;
    s.closed=c.closed;
    s.cover=c.cover;
    if (move) {
      if (move.title) s.title=move.title;
      s.code='S'+String(move.season).padStart(2,'0')+'E'+String(move.episode).padStart(2,'0');
      s.links.RSS=c.rss;
      s.links['Transcrições gerais']=c.transcripts;
    }
  }
  return campaigns;
}

export async function locked(pool,account,resolveConfig,fn,wait=false) {
  const value=(await resolveConfig(account)).value;
  const db=await pool.connect();
  try {
    await db.query('BEGIN');
    // Pedidos da tela esperam uma sincronização curta. Tarefas de fundo tentam mais tarde.
    if (wait) await db.query("SET LOCAL lock_timeout='20s'");
    const {rows:[source]}=await db.query('SELECT * FROM pia_server.session_sources WHERE account_id=$1 FOR UPDATE'+(wait?'':' NOWAIT'),[account.id]);
    const storage=value?.storage;
    if (!storage || !source || storage.endpoint!==source.endpoint || storage.bucket!==source.bucket || storage.publicUrl!==source.public_url)
      throw new Error('Confira a conta de armazenamento da campanha.');
    const result=await fn(db,source,storage);
    await db.query('COMMIT');
    return result;
  } catch (error) {
    await db.query('ROLLBACK');
    if (error.code==='55P03') throw new Error('Sincronização em andamento. Tente novamente em instantes.');
    if (error.code==='23505') throw new Error('Já existe um episódio com esse número.');
    throw error;
  } finally { db.release(); }
}

// A pasta da campanha no armazenamento nasce do nome e não muda depois.
export function campaignKey(name) {
  if (/[/\\?#%]/.test(name) || /^\.+$/.test(name)) throw new Error('O nome não pode ter os símbolos / \\ ? # %.');
  return 'campaigns/'+name+'/rss.xml';
}

export async function createCampaign(pool,account,resolveConfig,request) {
  return locked(pool,account,resolveConfig,async db=>{
    const c=validateCampaign(request);
    const key=campaignKey(c.name);
    const same=value=>value.normalize('NFC').toLowerCase();
    if ((await listCampaigns(db,account.id)).some(other=>[other.name,other.rss_key.split('/')[1]].some(v=>same(v)===same(c.name))))
      throw new Error('Esse nome já está em uso.');
    if (!Object.keys(c.players).length) throw new Error('Adicione pelo menos um jogador e o personagem dele.');
    await db.query(`INSERT INTO pia_server.campaigns(account_id,rss_key,name,title,description,author,link,narrator,players,explicit,closed)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,[account.id,key,c.name,c.title,c.description,c.author,c.link,c.narrator,
      JSON.stringify(c.players),c.explicit,c.closed]);
    await db.query('UPDATE pia_server.session_sources SET rss_pending=true WHERE account_id=$1',[account.id]);
    return {ok:true,key,pending:true};
  },true);
}

export async function saveCover(pool,account,resolveConfig,key,image,run=rss) {
  if (!image.subarray(0,3).equals(Buffer.from([0xff,0xd8,0xff]))) throw new Error('Envie a capa em JPEG.');
  return locked(pool,account,resolveConfig,async(db,source,storage)=>{
    if (!(await listCampaigns(db,account.id)).some(c=>c.rss_key===key)) throw new Error('Campanha indisponível.');
    const {cover}=await run(storage,{action:'cover',key,image:image.toString('base64')});
    // O parâmetro evita que o navegador mostre a imagem anterior. No RSS o endereço continua o mesmo.
    const url=cover+'?v='+Date.now();
    await db.query('UPDATE pia_server.campaigns SET cover=$3,page=NULL,updated_at=now() WHERE account_id=$1 AND rss_key=$2',[account.id,key,url]);
    await db.query('UPDATE pia_server.session_sources SET rss_pending=true WHERE account_id=$1',[account.id]);
    return {ok:true,cover:url};
  },true);
}

export async function changeCampaign(pool,account,resolveConfig,request,readCatalog) {
  const id=account.id;
  return locked(pool,account,resolveConfig,async(db,source,storage)=>{
    const campaigns=await listCampaigns(db,id);
    const current=campaigns.find(c=>c.rss_key===request.key);
    if (!current) throw new Error('Campanha indisponível.');
    let pending=false;
    if (request.action==='edit') {
      if (request.revision!==current.revision) throw new Error('A campanha mudou. Reabra o formulário.');
      const c=validateCampaign(request);
      if (campaigns.some(other=>other.rss_key!==current.rss_key && other.name.toLowerCase()===c.name.toLowerCase()))
        throw new Error('Esse nome já está em uso.');
      pending=['title','description','author','link','explicit'].some(k=>current[k]!==c[k]);
      await db.query(`UPDATE pia_server.campaigns SET name=$3,title=$4,description=$5,author=$6,link=$7,
        narrator=$8,players=$9,explicit=$10,closed=$11,edited=edited OR $12,page=CASE WHEN $12 THEN NULL ELSE page END,revision=revision+1,updated_at=now()
        WHERE account_id=$1 AND rss_key=$2`,[id,current.rss_key,c.name,c.title,c.description,c.author,c.link,
        c.narrator,JSON.stringify(c.players),c.explicit,c.closed,pending]);
    } else if (['move','episode'].includes(request.action)) {
      if (source.rss_pending || source.rss_failed) throw new Error('Aguarde a sincronização anterior dos feeds.');
      const {audio,season,episode,target}=request;
      if ((request.action==='move')===(target===current.rss_key) || !campaigns.some(c=>c.rss_key===target) ||
          ![season,episode].every(n=>Number.isInteger(n)&&n>=1&&n<=999))
        throw new Error('Confira a campanha de destino e a numeração.');
      const {sessions}=await readCatalog(db,id);
      const matches=sessions.filter(s=>s.links?.MP3===audio && s.campaignKey===current.rss_key);
      if (!audio || matches.length!==1) throw new Error('Atualize o catálogo e selecione novamente o episódio.');
      const title=request.action==='episode' ? request.title : null;
      if (request.action==='episode' && (typeof title!=='string'||!title.trim()||title.length>300||/[\u0000-\u001f]/.test(title)))
        throw new Error('Informe um título válido de até 300 caracteres.');
      if (request.action==='episode' && (request.previousTitle!==matches[0].title || request.previousCode!==matches[0].code))
        throw new Error('O episódio mudou. Reabra a edição.');
      if (sessions.some(s=>{
        const parts=/^S(\d+)E(\d+)$/i.exec(s.code||'');
        return s.links?.MP3!==audio && s.campaignKey===target && parts && +parts[1]===season && +parts[2]===episode;
      })) throw new Error('Já existe um episódio com esse número na campanha de destino.');
      const {item}=await rss(storage,{action:'check',source:current.rss_key,target,audio,season,episode,title:title?.trim()});
      await db.query(`INSERT INTO pia_server.episode_moves AS m(account_id,audio,target,season,episode,origins,item,title,files)
        VALUES($1,$2,$3,$4,$5,ARRAY[$6::text],$7,$8,$9)
        ON CONFLICT(account_id,audio) DO UPDATE SET target=excluded.target,season=excluded.season,episode=excluded.episode,
        origins=ARRAY(SELECT DISTINCT unnest(m.origins||excluded.origins)),item=excluded.item,title=coalesce(excluded.title,m.title),
        files=CASE WHEN m.files='cast' THEN 'cast' ELSE excluded.files END,retag=true,bytes=NULL,updated_at=now()`,
        [id,audio,target,season,episode,current.rss_key,item,title?.trim()||null,request.action==='move'?'cast':'names']);
      await db.query('UPDATE pia_server.campaigns SET page=NULL WHERE account_id=$1 AND rss_key=ANY($2::text[])',[id,[current.rss_key,target]]);
      pending=true;
    } else throw new Error('Ação inválida.');
    if (pending) await db.query('UPDATE pia_server.session_sources SET rss_pending=true WHERE account_id=$1',[id]);
    return {pending};
  },true);
}

export async function listMoves(db,id) {
  return (await db.query('SELECT audio,target,season,episode,origins,item,title,bytes FROM pia_server.episode_moves WHERE account_id=$1 ORDER BY updated_at',[id])).rows;
}

// Cria feeds e páginas que faltam, reaplica as edições de campanha e os episódios movidos.
export async function applyCampaigns(db,id,storage,pages,apply=rss) {
  const edits=(await listCampaigns(db,id)).filter(c=>c.edited);
  const moves=await listMoves(db,id);
  await pages?.(db,id,storage,moves);
  const {rows:stale}=await db.query(`SELECT c.rss_key,a.email FROM pia_server.campaigns c JOIN pia_server.accounts a ON a.id=c.account_id
    WHERE a.id=$1 AND a.email<>'' AND c.owner_email IS DISTINCT FROM a.email`,[id]);
  const owners=stale.map(c=>c.rss_key), email=stale[0]?.email;
  if (edits.length || moves.length || owners.length) await apply(storage,{action:'apply',edits,moves,owners,email});
  if (owners.length) await db.query('UPDATE pia_server.campaigns SET owner_email=$3 WHERE account_id=$1 AND rss_key=ANY($2::text[])',[id,owners,email]);
  await db.query('UPDATE pia_server.session_sources SET rss_pending=false,rss_failed=false,rss_checked=now() WHERE account_id=$1',[id]);
}

export async function syncCampaigns(pool,account,resolveConfig,pages) {
  return locked(pool,account,resolveConfig,async(db,source,storage)=>{
    await correctFiles(db,account.id,storage);
    await applyCampaigns(db,account.id,storage,pages && ((...args)=>pages(account,...args)));
  });
}

export async function reconcileCampaigns(pool,resolveConfig,pages) {
  const {rows}=await pool.query(`SELECT a.* FROM pia_server.accounts a JOIN pia_server.session_sources s ON a.id=s.account_id
    WHERE (s.rss_pending OR s.rss_failed OR s.rss_checked IS NULL OR s.rss_checked<now()-interval '15 minutes'
      -- Publicar um episódio refaz o feed pelos arquivos. As edições voltam logo em seguida.
      OR EXISTS(SELECT 1 FROM pia_server.session_catalog c WHERE c.account_id=a.id AND c.source='recording'
        AND (c.details->>'publishedAt')::timestamptz>s.rss_checked))
      AND (EXISTS(SELECT 1 FROM pia_server.episode_moves WHERE account_id=a.id) OR
           EXISTS(SELECT 1 FROM pia_server.campaigns WHERE account_id=a.id AND
             (edited OR page='' OR (page IS NULL AND NOT closed) OR (a.email<>'' AND owner_email IS DISTINCT FROM a.email))))`);
  for (const account of rows) {
    try { await syncCampaigns(pool,account,resolveConfig,pages); }
    catch {
      await pool.query('UPDATE pia_server.session_sources SET rss_failed=true WHERE account_id=$1',[account.id]);
      console.error('Falha ao reconciliar o RSS da conta.');
    }
  }
}
