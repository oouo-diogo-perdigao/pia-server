// Sessões antigas que só têm o áudio integral. O serviço de áudio separa as falas por voz, a pessoa
// confere quem é cada um, e os arquivos saem no formato de uma sessão com faixas separadas.
import {randomUUID} from 'node:crypto';
import {createReadStream,readFileSync,statSync} from 'node:fs';
import {request as https} from 'node:https';
import {listPeople} from './podcast_people.js';
import {hash} from './state.js';

export async function migrateLegacy(db) {
  await db.query(`
    CREATE TABLE IF NOT EXISTS pia_server.legacy_sessions (
      account_id bigint NOT NULL REFERENCES pia_server.accounts(id) ON DELETE CASCADE,
      audio text NOT NULL, job uuid NOT NULL UNIQUE,
      state text NOT NULL CHECK (state IN ('separating','review','composing','ready','releasing','published','failed')),
      step text, percent real, error text, failed_state text, attempts integer NOT NULL DEFAULT 0,
      speakers jsonb, names jsonb, draft jsonb, retry_at timestamptz NOT NULL DEFAULT now(),
      created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY(account_id,audio)
    );
    -- Voz de cada jogador, aprendida quando a pessoa confere uma sessão. Serve para sugerir nomes nas próximas.
    CREATE TABLE IF NOT EXISTS pia_server.podcast_voices (
      account_id bigint NOT NULL REFERENCES pia_server.accounts(id) ON DELETE CASCADE,
      name text NOT NULL, audio text NOT NULL, vector jsonb NOT NULL, seconds real NOT NULL,
      PRIMARY KEY(account_id,name,audio)
    );`);
  await dropClips(db);
}

// Os trechos de áudio e os vetores de voz só servem para a conferência. Saem quando a sessão é publicada ou fica 30 dias parada.
export const dropClips = db => db.query(`UPDATE pia_server.legacy_sessions SET speakers=(
    SELECT jsonb_agg(jsonb_set(s-'vector','{clips}',(SELECT coalesce(jsonb_agg(c-'audio' ORDER BY n),'[]')
      FROM jsonb_array_elements(s->'clips') WITH ORDINALITY AS x(c,n))) ORDER BY i)
    FROM jsonb_array_elements(speakers) WITH ORDINALITY AS y(s,i))
  WHERE jsonb_array_length(speakers)>0 AND (state='published' OR updated_at<now()-interval '30 days')`);

const working = ['separating','composing','releasing'];
const labels = {separating:'Separando falas',review:'Conferir vozes',composing:'Gerando arquivos',ready:'Revisar arquivos',
  releasing:'Publicando arquivos',failed:'Falha na separação'};
const steps = {audio:'Baixar áudio',transcribe:'Transcrever',voices:'Separar vozes',files:'Gerar legendas',
  summary:'Gerar resumo',release:'Enviar arquivos'};
const minimumVoice = 30;
const texts = ['Transcrição','Transcrição TXT','SRT','VTT','Resumo'];

// Mostra no catálogo quais sessões aceitam a separação e em que ponto cada uma está.
export function decorate(sessions,rows,keys) {
  const byAudio = new Map(rows.map(r=>[r.audio,r]));
  for (const s of sessions) {
    const key = keys.get(s.storageRef);
    if (!key || s.recordingId || !s.campaignKey || !s.links?.MP3) continue;
    const job = byAudio.get(key+'.mp3');
    if (job) s.voices = {state:job.state};
    else if (s.status==='No acervo' && !texts.some(t=>s.links[t])) s.voices = {state:'available'};
    if (!job || !labels[job.state]) continue;
    s.status = labels[job.state];
    if (working.includes(job.state)) {
      s.phase = steps[job.step] || 'Na fila';
      s.percent = job.percent ?? undefined;
    }
  }
  return sessions;
}

export const legacyRows = async (db,id) =>
  (await db.query('SELECT audio,state,step,percent FROM pia_server.legacy_sessions WHERE account_id=$1',[id])).rows;

// Um vetor por pessoa, com peso pelo tempo de fala em cada sessão conferida.
export async function knownVoices(db,id,audio='') {
  const {rows} = await db.query('SELECT name,vector,seconds FROM pia_server.podcast_voices WHERE account_id=$1 AND audio<>$2 ORDER BY name,audio',[id,audio]);
  const people = new Map();
  for (const {name,vector,seconds} of rows) {
    const total = people.get(name) || vector.map(()=>0);
    if (total.length===vector.length) people.set(name,total.map((v,i)=>v+vector[i]*seconds));
  }
  return [...people].map(([name,total])=>{
    const size = Math.hypot(...total) || 1;
    return {name,vector:total.map(v=>+(v/size).toFixed(5))};
  });
}

export function validateNames(names,count) {
  if (!Array.isArray(names) || names.length!==count) throw new Error('Reabra a conferência das vozes.');
  const result = names.map(name=>{
    if (name===null) return null;
    if (typeof name!=='string' || !name.trim() || name.length>120 || /[\u0000-\u001f:,]/.test(name))
      throw new Error('Escolha quem é cada voz, ou marque para ignorar.');
    return name.trim();
  });
  if (!result.some(Boolean)) throw new Error('Identifique pelo menos uma voz.');
  return result;
}

export function callWorker(action,payload,{onProgress,onStage,archivePath,idleMs=45*60000,caPath='/run/podcast-client/tls.crt'}={}) {
  const context = JSON.parse(process.env.PIA_PODCAST_APP_CONTEXT);
  const text = Buffer.from(JSON.stringify({action,...payload}));
  const head = Buffer.from(text.length+'\n');
  const fileSize = archivePath ? statSync(archivePath).size : 0;
  const totalLength = head.length+text.length+fileSize;
  const headers = {Authorization:'Bearer '+context.token,'Content-Length':totalLength};
  if (archivePath) headers.Expect = '100-continue';
  return new Promise((resolve,reject)=>{
    let settled = false;
    let stream;
    const fail = (code,detail) => {
      if (settled) return;
      settled = true;
      stream?.destroy();
      reject(Object.assign(new Error('Falha no serviço de áudio.'),{worker:code,detail}));
    };
    const req = https(new URL('/job',context.url),{method:'POST',timeout:idleMs,ca:readFileSync(caPath),headers},res=>{
      if (res.statusCode===503) { res.resume(); req.destroy(); return fail('busy'); }
      let rest = '', result, diagnostic;
      const read = line => {
        if (!line) return;
        const event = JSON.parse(line);
        if (event.event==='progress') onProgress?.(event);
        else if (event.event==='stage') onStage?.(event);
        else if (event.event==='result') result = event.result;
        else if (event.event==='error') diagnostic ??= event.diagnostic || {};
      };
      res.setEncoding('utf8');
      res.on('data',chunk=>{
        const lines = (rest+chunk).split('\n');
        rest = lines.pop();
        try { for (const line of lines) read(line); } catch { req.destroy(); }
      });
      res.on('error',()=>fail('offline'));
      res.on('end',()=>{
        try { read(rest); } catch { return fail('offline'); }
        if (diagnostic) return fail('failed',diagnostic);
        if (result) { settled = true; resolve(result); } else fail('offline');
      });
    });
    req.on('timeout',()=>req.destroy()).on('error',()=>fail('offline'));
    if (!archivePath) {
      req.end(Buffer.concat([head,text]));
    } else {
      req.on('continue',()=>{
        if (settled) return;
        req.write(Buffer.concat([head,text]));
        stream = createReadStream(archivePath);
        stream.on('error',()=>{ req.destroy(); fail('offline'); });
        stream.pipe(req);
      });
    }
  });
}

function reason(error,state) {
  const {detail={}} = error;
  if (detail.issue==='existing') return 'Já existe um arquivo com esse nome no armazenamento. Nada foi substituído.';
  if (detail.status_code===429) return 'O limite do serviço de resumo foi atingido. Tente mais tarde.';
  if (error.worker==='offline') return 'O serviço de áudio não respondeu. Tente novamente.';
  if (error.public) return error.message;
  return {separating:'Não foi possível separar as falas.',composing:'Não foi possível gerar os arquivos.',
    releasing:'Não foi possível enviar os arquivos.'}[state]+' Tente novamente.';
}
const known = message => Object.assign(new Error(message),{public:true});

export function createLegacySessions({pool,readCatalog,resolveConfig,listCampaigns,profileConfig,exclusive,busy,published,
  call=callWorker,now=Date.now,budget=600}) {
  let running = null, cleaned = now();

  // O endereço do arquivo vem do catálogo. O pedido traz só a referência da sessão.
  async function find(db,account,id) {
    const {sessions} = await readCatalog(db,account.id);
    const row = sessions.find(s=>typeof id==='string' && s.storageRef===id && s.voices);
    if (!row) throw new Error('Sessão indisponível. Atualize o catálogo.');
    const {rows} = await db.query("SELECT source_key FROM pia_server.session_catalog WHERE account_id=$1 AND source='storage'",[account.id]);
    const key = rows.find(r=>hash(r.source_key)===id)?.source_key;
    if (!key?.startsWith('campaigns/')) throw new Error('Sessão indisponível. Atualize o catálogo.');
    return {row,audio:key+'.mp3'};
  }
  const load = async (db,account,audio) =>
    (await db.query('SELECT * FROM pia_server.legacy_sessions WHERE account_id=$1 AND audio=$2',[account.id,audio])).rows[0];
  const campaignOf = async (db,account,row) => (await listCampaigns(db,account.id)).find(c=>c.rss_key===row.campaignKey);

  async function detail(account,id) {
    const {row,audio} = await find(pool,account,id);
    const job = await load(pool,account,audio);
    const {people} = await listPeople(pool,account.id,()=>profileConfig(account));
    const campaign = await campaignOf(pool,account,row);
    const names = [...new Set([campaign?.narrator,...Object.keys(campaign?.players||{}),...people.map(p=>p.name)].filter(Boolean))];
    return {state:job?.state || 'available',step:steps[job?.step],percent:job?.percent,error:job?.error,people:names,
      saved:(await knownVoices(pool,account.id)).map(p=>p.name),
      narrator:campaign?.narrator,characters:campaign?.players || {},names:job?.names,
      draft:job?.draft && {...job.draft,key:undefined},
      speakers:job?.speakers?.map(({vector,...speaker})=>speaker)};
  }

  async function change(account,data) {
    const {row,audio} = await find(pool,account,data.id);
    const job = await load(pool,account,audio);
    const expect = (...states) => {
      if (!job || !states.includes(job.state)) throw new Error('A sessão mudou de etapa. Reabra a janela.');
    };
    const set = async (state,fields='',values=[]) => {
      const {rowCount} = await pool.query(`UPDATE pia_server.legacy_sessions SET state=$3,step=NULL,percent=NULL,error=NULL,
        attempts=0,retry_at=now(),updated_at=now()${fields} WHERE account_id=$1 AND audio=$2 AND state=$4`,[account.id,audio,state,job.state,...values]);
      if (!rowCount) throw new Error('A sessão mudou de etapa. Reabra a janela.');
    };
    if (data.action==='start') {
      if (job) throw new Error('Esta sessão já está em andamento.');
      if (!account.pro) throw new Error('O processamento no servidor é do plano Pro.');
      const {missing} = await resolveConfig(account);
      if (missing.length) throw new Error('Falta configurar: '+missing.join(', ')+'.');
      if (!(await campaignOf(pool,account,row))?.narrator) throw new Error('Informe o narrador em Gerenciar campanhas.');
      await pool.query(`INSERT INTO pia_server.legacy_sessions(account_id,audio,job,state) VALUES($1,$2,$3,'separating')
        ON CONFLICT DO NOTHING`,[account.id,audio,randomUUID()]);
    } else if (data.action==='names') {
      expect('review','ready','published');
      const names = validateNames(data.names,job.speakers.length);
      await set('composing',',names=$5,draft=NULL',[JSON.stringify(names)]);
      // Sem a confirmação do consentimento, nenhuma voz nova é guardada.
      await learn(account,audio,job.speakers,names,data.remember===true);
    } else if (data.action==='release') {
      expect('ready');
      if (data.draft!==job.draft?.draft) throw new Error('Os arquivos mudaram. Reabra a janela.');
      await set('releasing');
    } else if (data.action==='retry') {
      expect('failed');
      await set(job.failed_state,',failed_state=NULL');
    } else if (data.action==='forget') {
      if (typeof data.name!=='string') throw new Error('Ação inválida.');
      await pool.query('DELETE FROM pia_server.podcast_voices WHERE account_id=$1 AND name=$2',[account.id,data.name]);
    } else throw new Error('Ação inválida.');
    void tick();
    return {ok:true};
  }

  async function learn(account,audio,speakers,names,remember) {
    const people = new Map();
    speakers.forEach(({vector,seconds},index)=>{
      const name = names[index];
      if (!remember || !name || !vector || seconds<minimumVoice) return;
      const saved = people.get(name) || {vector:vector.map(()=>0),seconds:0};
      people.set(name,{vector:saved.vector.map((v,i)=>v+vector[i]*seconds),seconds:saved.seconds+seconds});
    });
    const rows = [...people].map(([name,{vector,seconds}])=>{
      const size = Math.hypot(...vector) || 1;
      return {name,seconds,vector:vector.map(v=>+(v/size).toFixed(5))};
    });
    await pool.query(`WITH old AS (DELETE FROM pia_server.podcast_voices WHERE account_id=$1 AND audio=$2 AND name<>ALL($4::text[]))
      INSERT INTO pia_server.podcast_voices(account_id,name,audio,vector,seconds)
      SELECT $1,v.name,$2,v.vector,v.seconds FROM jsonb_to_recordset($3::jsonb) AS v(name text,vector jsonb,seconds real)
      ON CONFLICT(account_id,name,audio) DO UPDATE SET vector=excluded.vector,seconds=excluded.seconds`,
      [account.id,audio,JSON.stringify(rows),names.filter(Boolean)]);
  }

  async function step(job) {
    const save = (fields,values=[]) => pool.query(`UPDATE pia_server.legacy_sessions SET updated_at=now(),${fields}
      WHERE account_id=$1 AND audio=$2 AND state=$3`,[job.account_id,job.audio,job.state,...values]);
    try {
      const {rows:[account]} = await pool.query('SELECT * FROM pia_server.accounts WHERE id=$1',[job.account_id]);
      const {missing,value} = await resolveConfig(account);
      if (missing.length) throw known('Falta configurar: '+missing.join(', ')+'.');
      const base = {recordingId:job.job,audioKey:job.audio,account:value};
      let last = 0, saving = Promise.resolve();
      const onProgress = ({step:name,percent}) => {
        if (!steps[name] || !Number.isFinite(percent) || (now()-last<3000 && percent<100)) return;
        last = now();
        saving = saving.then(()=>save('step=$4,percent=$5',[name,percent])).catch(()=>{});
      };
      const ask = async (action,extra) => {
        try { return await call(action,{...base,...extra},{onProgress}); }
        finally { await saving; }
      };
      if (job.state==='separating') {
        const result = await ask('separate',{budget,people:await knownVoices(pool,account.id,job.audio)});
        if (!result.done) return await save('step=$4,percent=$5,attempts=0',[result.step,result.percent]);
        await save("state='review',step=NULL,percent=NULL,attempts=0,speakers=$4",[JSON.stringify(result.speakers)]);
      } else if (job.state==='composing') {
        const {sessions} = await readCatalog(pool,account.id);
        const row = sessions.find(s=>s.voices && s.storageRef===hash(job.audio.slice(0,-4)));
        const campaign = row && await campaignOf(pool,account,row);
        if (!campaign?.narrator) throw known('Confira o narrador e a campanha deste episódio.');
        const result = await ask('compose',{names:job.names,episode:{campaign:campaign.name,narrator:campaign.narrator,
          players:campaign.players,rssKey:campaign.rss_key,title:row.title}});
        await save("state='ready',step=NULL,percent=NULL,attempts=0,draft=$4",[JSON.stringify(result)]);
      } else {
        await ask('release',{draft:job.draft.draft});
        await save("state='published',step=NULL,percent=NULL,attempts=0");
        await dropClips(pool);
        await pool.query('UPDATE pia_server.session_sources SET synced_at=NULL WHERE account_id=$1',[account.id]);
        await published(account,job.audio);
      }
    } catch (error) {
      // Ocupado não é falha. Uma troca de versão do serviço também se resolve sozinha.
      const wait = error.worker==='busy' || (error.worker==='offline' && job.attempts<5);
      if (wait) await save(`retry_at=now()+interval '1 minute',attempts=attempts+${error.worker==='busy'?0:1}`);
      else {
        console.error('Falha em sessão antiga:',job.state,error.worker || error.name,JSON.stringify(error.detail || {}));
        await save("state='failed',failed_state=state,error=$4",[reason(error,job.state)]);
      }
    }
  }

  // Um trecho por vez. Entre um trecho e outro, os episódios novos passam na frente.
  function tick() {
    running ??= (async()=>{
      if (now()-cleaned>86400000) { cleaned = now(); await dropClips(pool); }
      const {rows:[job]} = await pool.query(`SELECT * FROM pia_server.legacy_sessions WHERE state=ANY($1) AND retry_at<=now()
        ORDER BY state='separating',created_at LIMIT 1`,[working]);
      if (job && !await busy()) await exclusive(()=>step(job));
    })().catch(()=>console.error('Falha na fila de sessões antigas.')).finally(()=>{ running = null; });
    return running;
  }
  return {detail,change,tick};
}
