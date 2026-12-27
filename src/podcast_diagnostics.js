const causes = {
  timeout:'O processamento excedeu o limite de duas horas. Confira a duração e o uso da CPU.',
  output:'O serviço excedeu o limite de mensagens de progresso. Confira o volume de eventos.',
  offline:'O serviço de áudio não respondeu com um resultado válido. Confira a conexão e os registros do pod.',
  missing:'A transcrição ou o resumo não foi gerado. Confira as configurações dos provedores.',
  config:'Configuração incompleta. Confira as contas conectadas e os serviços de publicação.',
  filter:'O FFmpeg 5.1.9 rejeitou -/filter_complex. O serviço foi ajustado para usar -filter_complex_script. A sessão pode ser reprocessada.',
  option:'O FFmpeg rejeitou uma opção. Confira a compatibilidade com a versão instalada.',
  disk:'Sem espaço para arquivos temporários. Libere espaço no servidor antes de tentar de novo.',
  memory:'Memória insuficiente. Confira os limites do pod e o consumo das outras sessões.',
  permission:'Acesso negado. Confira as permissões do serviço e da conta vinculada.',
  killed:'Processo interrompido pelo sistema (SIGKILL). Confira eventos de memória e reinícios do pod.',
  quota:'Limite do provedor atingido. Confira a cota antes de repetir.',
  input:'Não foi possível ler a entrada. Confira o formato e a integridade da gravação.',
  unknown:'O serviço não informou uma causa específica. Consulte os registros do pod com a referência abaixo.'
};

export function failure(code, detail={}) {
  const error=new Error('Falha no worker de podcast');
  error.podcast={code,detail};
  return error;
}

const phases=['Preparação','Extração','Mixagem','Edição e compilação','Transcrição','Legendas e roteiro','Resumo e sugestões','Nome e metadados','Envio ao R2','RSS e transcrições','Conclusão da publicação'];
const files=['reader.css','reader.js','state.json','rss.xml','transcripts.html','ffprobe','ffmpeg'];
const httpMessages={400:'A solicitação foi rejeitada. Confira os dados enviados.',401:'A credencial foi recusada. Renove a autorização do serviço.',403:'O serviço negou acesso. Confira as permissões da conta.',404:'O recurso solicitado não foi encontrado. Confira o endereço e o vínculo da conta.',409:'Conflito com um registro existente. Confira o que já foi gravado.',413:'O arquivo excede o limite de envio.',429:'O provedor limitou as requisições. Confira a cota antes de tentar novamente.',503:'O serviço está temporariamente indisponível ou ocupado.'};
const messages=new Map([
  ['O projeto do Craig mudou. Verifique a gravação.','O projeto do Craig mudou. Verifique data e canal no Drive.'],
  ['O ZIP foi substituído no Drive. Importe uma nova cópia.','O ZIP foi substituído no Drive. Importe uma nova cópia.'],
  ['A duração da faixa diverge do áudio decodificado.','Uma faixa está incompleta. Confira o ZIP original do Craig.'],
  ['A autorização Google precisa ser renovada.','Renove a autorização do Google Drive.'],
  ['Conecte o Google Drive da conta.','Conecte o Google Drive da conta.'],
  ['O Drive já tem um arquivo diferente para esta gravação.','O arquivo do Drive diverge do ZIP local. Confira antes de substituir.'],
  ['Upload não confirmado.','O Drive não confirmou a identidade e o tamanho do arquivo enviado.'],
  ['Arquivo não encontrado ou sem acesso no Drive vinculado.','Confira se o ZIP existe e se a conta vinculada tem acesso no Drive.'],
  ['O ZIP não está disponível para download.','O ZIP está na lixeira ou sem permissão para download.'],
]);
const problems={
  longTimeout:'A preparação excedeu o tempo reservado para a duração desta gravação. Confira o andamento da transcrição antes de retomar.',
  clientPermission:'A PIA não tem permissão para executar o cliente de áudio. Confira proprietário, grupo e permissão de execução do cliente.',
  clientMissing:'Executável do cliente de áudio ou diretório de trabalho ausente. Confira a instalação da PIA.',
  clientStart:'Não foi possível iniciar o cliente de áudio. Confira o executável configurado e os recursos do servidor.',
  summary:'O resumo ficou incompleto. Confira a resposta e a cota do Gemini.',
  number:'Não foi possível determinar a numeração. Confira temporada e episódio no RSS.',
  state:'O estado da preparação não foi encontrado. Verifique os arquivos da sessão no worker.',
  mismatch:'O identificador da sessão diverge do material preparado. Confira o vínculo antes de publicar.',
  title:'O título diverge do episódio já publicado. Confira o RSS antes de qualquer reenvio.',
  zipPath:'O ZIP contém um caminho fora da pasta da sessão. Use um arquivo válido.',
  archive:'O arquivo da gravação não foi encontrado. Confira o ZIP no Drive.',
  rssKey:'O caminho do RSS é inválido. Configure a pasta da campanha seguida de /rss.xml.',
  duplicate:'Há duas campanhas apontando para a mesma pasta. Corrija a configuração do catálogo.',
  campaign:'A configuração da campanha está incompleta. Confira o narrador e o RSS.',
  skippedFeed:'Nenhum feed foi atualizado. Confira se a campanha está configurada e aberta.',
  feed:'A reconstrução do RSS ou da página de transcrições falhou. Verifique o que já está publicado antes de reenviar.',
  invalid:'O worker rejeitou os dados da sessão. Confira os arquivos e a configuração.',
  disk:causes.disk,
  transport:'O cliente de áudio perdeu a conexão com o pod. Confira a VPN e a disponibilidade do serviço.',
  tls:'Falha ao validar o certificado do serviço de áudio. Confira o certificado e o hostname.',
  protocol:'A resposta do serviço de áudio estava incompleta ou fora do formato esperado.',
  unconfirmed:'O worker não confirmou a publicação. Confira o RSS antes de reenviar.',
  announcement:'O episódio foi publicado, mas o anúncio no Discord falhou. Confira canal e permissões. Não republique o episódio.',
  tavernsAnnouncement:'O episódio foi publicado, mas o anúncio na Tav.gg falhou. Confira o bot em Conectores e os canais escolhidos. Não republique o episódio.'
};

export function describe(error,stage,at) {
  const d=error?.podcast?.detail || {};
  const has=s=>Array.isArray(d.signals)&&d.signals.includes(s);
  const rc=Number.isInteger(d.returncode)?d.returncode:null;
  const status=[d.status_code,error?.status,error?.statusCode].find(x=>Number.isInteger(x)&&x>=400&&x<600);
  const file=files.includes(d.file)?d.file:'';
  const kind=[d.exception,error?.name].find(x=>typeof x==='string'&&/^[A-Za-z]{1,40}(Error|Exception)$/.test(x))||'';
  const frames=Array.isArray(d.frames)?d.frames.filter(f=>Array.isArray(f)&&typeof f[0]==='string'&&/^[A-Za-z_]{1,55}\.py$/.test(f[0])&&Number.isInteger(f[1])):[];
  const frame=frames.findLast(f=>/^(resumable|audioManager|audioEditing|server_worker|inference|audio_windows|rssTranscriptionUpdate|transcripts_page|storage|objectStorageManager|transcription|geradorResumoSessao)\.py$/.test(f[0]))||frames.at(-1);
  const where=frame?frame[0]+':'+frame[1]:'';
  const errno=Number.isInteger(d.errno)?d.errno:null;
  const net=error?.cause?.code||error?.code;
  const location=Number.isInteger(d.stageIndex)?phases[d.stageIndex]:null;
  if(location && stage==='Publicação')stage+=' · '+location;
  const storage=['NoSuchKey','NoSuchBucket','AccessDenied','SignatureDoesNotMatch','InvalidAccessKeyId','RequestTimeout','SlowDown'].includes(d.storage)?d.storage:'';
  const code=error?.podcast?.code;
  let reason;
  if(errno===30||net==='EROFS') reason='Tentativa de gravação em pasta somente leitura. Use a pasta de trabalho da sessão em /data/jobs.';
  else if(errno===2||kind==='FileNotFoundError'||net==='ENOENT'||has('no such file')){
    reason=file.startsWith('reader.')?'Falta '+file+' no serviço de áudio. A página de transcrições não foi gerada. Instale os arquivos do leitor e confira o RSS antes de reenviar.':
      file?'Arquivo ou programa ausente: '+file+'. Confira a instalação e os arquivos da sessão.':
      'Arquivo ou programa não encontrado. Confira os arquivos da sessão e as dependências da etapa.';
  } else if(errno===28||net==='ENOSPC'||has('no space left'))reason=causes.disk;
  else if(errno===12||kind==='MemoryError'||has('out of memory')||has('cannot allocate memory'))reason=causes.memory;
  else if(errno===13||net==='EACCES'||has('permission denied'))reason=causes.permission;
  else if(rc===-9)reason=causes.killed;
  else if(storage)reason='O armazenamento R2 retornou '+storage+'. Confira o bucket, o objeto e as permissões.';
  else if(status)reason=httpMessages[status]||'O serviço respondeu com HTTP '+status+'. Confira a disponibilidade do provedor.';
  else if(has('quota')||has('rate limit'))reason=causes.quota;
  else if(has('unrecognized option')||has('option not found')||has('invalid option'))reason=causes.option;
  else if(has('invalid data')||has('error opening input')||kind==='BadZipFile')reason=causes.input;
  else if(has('timed out')||/Timeout/.test(kind)||net==='ETIMEDOUT')reason='O serviço não respondeu dentro do prazo. Verifique a conexão e o estado da operação antes de repetir.';
  else if(['ENOTFOUND','ECONNREFUSED','ECONNRESET','EAI_AGAIN'].includes(net))reason='Falha de conexão com o serviço da etapa. Verifique a rede e a disponibilidade do destino.';
  else if(Object.hasOwn(problems,d.issue))reason=problems[d.issue];
  else if(d.workerCode==='missing_config')reason=causes.config;
  else if(d.workerCode==='invalid_input')reason=problems.invalid;
  else if(Object.hasOwn(problems,code))reason=problems[code];
  else if(Object.hasOwn(causes,code)&&code!=='unknown')reason=causes[code];
  else if(messages.has(error?.message))reason=messages.get(error.message);
  else if(kind==='CalledProcessError')reason='O programa de mídia encerrou com erro. Confira o formato e o código de saída.';
  else reason='Falha em '+stage+(kind?' ('+kind+')':'')+(where?' em '+where:'')+'. Não foi possível confirmar a causa. Use a referência da sessão para investigar.';
  const technical=[kind,where,file,rc!==null?'saída '+rc:'',errno!==null?'errno '+errno:'',status?'HTTP '+status:'',storage,
    ['ENOTFOUND','ECONNREFUSED','ECONNRESET','EAI_AGAIN','ETIMEDOUT','ENOENT','EACCES','ENOSPC','EROFS'].includes(net)?net:''].filter(Boolean).join(' · ');
  return {at,stage,reason,technical};
}
