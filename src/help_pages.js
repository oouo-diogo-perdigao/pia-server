/**
 * Páginas públicas e seção autenticada de Changelog e Guias de Uso da PIA Server (Demanda 0009).
 *
 * Rotas públicas servidas via publicFiles:
 *  - /changelog : novidades de cada versão explicadas para quem usa a PIA.
 *  - /ajuda     : guias de uso do MCP, do PIA Bot (incluindo /bless e /autorecord) e da PIA Desktop,
 *                 com endereço oficial de instalação do PIA Bot no Discord (https://pia.travelrpg.com/discord-pia-bot).
 */

const HTML = 'text/html; charset=utf-8';
const HEADERS_PUBLIC = Object.freeze({ 'Cache-Control': 'public, max-age=3600' });

export const DISCORD_BOT_INSTALL_URL = 'https://pia.travelrpg.com/discord-pia-bot';

function publicLayout({ title, description, current, content }) {
  const navItems = [
    ['changelog', '/changelog', 'Novidades (Changelog)'],
    ['ajuda', '/ajuda', 'Guias e Ajuda'],
    ['privacidade', '/privacidade', 'Política de Privacidade'],
    ['termos', '/termos', 'Termos de Serviço'],
    ['voltar', '/', 'Voltar à PIA'],
  ];
  const topLinks = navItems.map(([key, href, label]) =>
    '<li><a href="' + href + '"' + (key === current ? ' aria-current="page"' : '') + '>' + label + '</a></li>'
  ).join('');
  const footerLinks = navItems.map(([, href, label]) => '<a href="' + href + '">' + label + '</a>').join(' · ');

  return '<!doctype html><html lang="pt-BR"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">' +
    '<title>' + title + ' · PIA</title>' +
    '<meta name="description" content="' + description + '">' +
    '<link rel="icon" href="/pia.svg"><link rel="stylesheet" href="/legal.css"></head><body>' +
    '<a class="skip-link" href="#conteudo">Pular para o conteúdo</a>' +
    '<header class="legal-header"><div class="legal-topbar">' +
    '<p class="legal-brand"><img src="/pia.svg" alt="" width="28" height="28"> PIA <small>Server</small></p>' +
    '<nav class="legal-topnav" aria-label="Navegação de ajuda e novidades"><ul>' + topLinks + '</ul></nav>' +
    '</div></header>' +
    content +
    '<footer class="legal-rodape"><p>' + footerLinks + '</p></footer></body></html>';
}

export function renderChangelogPage() {
  const content =
    '<main class="legal" id="conteudo" tabindex="-1">' +
    '<div class="legal-cabecalho">' +
    '<p class="legal-eyebrow">PIA · Novidades e versões</p>' +
    '<h1>Novidades da PIA (Changelog)</h1>' +
    '<p class="legal-datas">Acompanhe o que mudou em cada versão da PIA Server, do PIA Bot e da PIA Desktop em linguagem simples.</p>' +
    '<p class="legal-outro">Precisa de instruções passo a passo? Consulte os <a href="/ajuda">Guias de uso (MCP, PIA Bot e PIA Desktop)</a>.</p>' +
    '</div>' +
    '<section class="legal-resumo" aria-labelledby="em-resumo"><h2 id="em-resumo">Destaques recentes</h2><ul>' +
    '<li><strong>Instaladores e atualização automática (0008):</strong> pacotes oficiais para Windows (<code>.exe</code>) e Ubuntu (<code>.deb</code>) com atualização silenciosa em segundo plano e retorno automático à versão anterior em caso de falha.</li>' +
    '<li><strong>Processamento pós-sessão, enquete e histórico (0007):</strong> acompanhe as etapas de áudio, transcrição e resumo no Discord, vote no título do episódio e consulte o histórico de sessões publicadas na web e no Desktop.</li>' +
    '<li><strong>Múltiplos bots Discord e comando /bless (0006):</strong> vincule seu servidor Discord à conta PIA com <code>/bless</code>, escolha pasta do Google Drive por bot e configure regras de gravação automática com <code>/autorecord</code>.</li>' +
    '<li><strong>Plano Pro, Taverns.gg e Suno (0001–0005):</strong> processamento em nuvem no servidor, canal padrão do Taverns.gg, geração de músicas com Suno e integração com 7 provedores de IA.</li>' +
    '</ul></section>' +
    '<nav class="legal-sumario" id="sumario" aria-labelledby="sumario-t"><h2 id="sumario-t">Versões</h2><ol>' +
    '<li><a href="#v-0009">Guias de uso e Changelog no site (0009)</a></li>' +
    '<li><a href="#v-0008">Instaladores Windows/Ubuntu e atualização automática (0008)</a></li>' +
    '<li><a href="#v-0007">Processamento pós-sessão, enquete e histórico do podcast (0007)</a></li>' +
    '<li><a href="#v-0006">Bots Discord, pastas do Drive por bot e /bless (0006)</a></li>' +
    '<li><a href="#v-0003-0005">Plano Pro no servidor e canal padrão Taverns.gg (0003 e 0005)</a></li>' +
    '<li><a href="#v-0001-0004">Geração de músicas Suno, modelos de IA e páginas legais (0001, 0002 e 0004)</a></li>' +
    '</ol></nav>' +
    '<article class="legal-corpo">' +
    '<h2 id="v-0009">Guias de uso e Changelog no site (0009)</h2>' +
    '<ul>' +
    '<li><strong>Changelog público e no painel:</strong> página dedicada com o histórico de novidades explicadas para quem usa a PIA, acessível antes e depois do login.</li>' +
    '<li><strong>Central de Ajuda e Guias:</strong> instruções completas para emitir e usar tokens MCP, instalar o PIA Bot (<a href="' + DISCORD_BOT_INSTALL_URL + '">' + DISCORD_BOT_INSTALL_URL + '</a>), vincular servidores com <code>/bless</code> e parear a PIA Desktop.</li>' +
    '</ul>' +
    '<h2 id="v-0008">Instaladores Windows/Ubuntu e atualização automática (0008)</h2>' +
    '<ul>' +
    '<li><strong>Instaladores oficiais:</strong> instalador <code>.exe</code> para Windows (com lançador gráfico sem janela de terminal e ferramentas de áudio integradas) e pacote <code>.deb</code> para Ubuntu 22.04/24.04 (com ícone no menu de aplicativos, comando <code>pia</code> e motor de voz offline <code>sherpa-onnx-core</code>).</li>' +
    '<li><strong>Atualização silenciosa com rollback:</strong> a PIA verifica e prepara atualizações do GitHub Releases em segundo plano com checagem SHA-256, ativa a nova versão apenas na próxima abertura e restaura automaticamente a versão anterior se houver qualquer falha na partida.</li>' +
    '<li><strong>Inicialização no login:</strong> opção unificada para iniciar a PIA ao entrar na sessão do Windows ou Ubuntu.</li>' +
    '</ul>' +
    '<h2 id="v-0007">Processamento pós-sessão, enquete e histórico do podcast (0007)</h2>' +
    '<ul>' +
    '<li><strong>Progresso detalhado no Discord:</strong> ao encerrar uma sessão no modo servidor (Pro), o cartão mostra o andamento de preparação do áudio, transcrição por faixa e geração do resumo antes de abrir a enquete.</li>' +
    '<li><strong>Enquete de título e temporada:</strong> escolha entre três sugestões geradas pela IA ou defina um nome personalizado no Discord; a numeração do episódio no feed RSS é fixada na publicação.</li>' +
    '<li><strong>Histórico unificado:</strong> consulte todas as sessões processadas com campanha, data, destino e links para áudio, resumo e transcrição tanto na aba <em>Gravações</em> da PIA Server quanto na aba <em>Principal</em> do Podcast Automation na PIA Desktop.</li>' +
    '</ul>' +
    '<h2 id="v-0006">Bots Discord, pastas do Drive por bot e /bless (0006)</h2>' +
    '<ul>' +
    '<li><strong>Vínculo de servidor por <code>/bless</code>:</strong> digite <code>/bless</code> no canal do Discord e confirme no link aberto no navegador para associar o servidor à sua conta PIA.</li>' +
    '<li><strong>Múltiplos bots e destinos independentes:</strong> cadastre vários bots em <em>Conectores → Discord</em> e escolha qual conta Google e pasta do Google Drive recebem as gravações de cada bot.</li>' +
    '<li><strong>Regras de gravação automática:</strong> configure gatilhos por usuário ou cargo com <code>/autorecord on</code> (contando apenas participantes humanos) e consulte as regras ativas com <code>/autorecord view</code>.</li>' +
    '</ul>' +
    '<h2 id="v-0003-0005">Plano Pro no servidor e canal padrão Taverns.gg (0003 e 0005)</h2>' +
    '<ul>' +
    '<li><strong>Modo de processamento (Local ou Servidor Pro):</strong> contas com Plano Pro ativo podem optar em <em>Gravações</em> por processar áudio, transcrição e enquete diretamente no servidor da PIA.</li>' +
    '<li><strong>Conector Taverns.gg:</strong> salve o destino padrão no formato <code>ID da taverna/ID do canal</code> e envie mensagem de teste sem precisar redigitar o token do bot.</li>' +
    '</ul>' +
    '<h2 id="v-0001-0004">Geração de músicas Suno, modelos de IA e páginas legais (0001, 0002 e 0004)</h2>' +
    '<ul>' +
    '<li><strong>Suno no app de Música:</strong> conecte contas Suno via PIA Server, gere faixas com acompanhamento em tempo real e acesse o histórico sincronizado entre seus computadores pareados.</li>' +
    '<li><strong>Provedores de IA e configurações do Podcast:</strong> suporte unificado a Codex, Antigravity, OpenRouter, Gemini, Groq, Cloudflare e Ollama local, com gerenciamento centralizado de campanhas e capturas na PIA Desktop.</li>' +
    '<li><strong>Transparência legal:</strong> Política de Privacidade e Termos de Serviço v1.1 publicados em <a href="/privacidade">/privacidade</a> e <a href="/termos">/termos</a>.</li>' +
    '</ul>' +
    '</article></main>';

  return publicLayout({
    title: 'Novidades (Changelog)',
    description: 'Novidades e histórico de versões da PIA Server, do PIA Bot e da PIA Desktop explicadas para quem usa a PIA.',
    current: 'changelog',
    content,
  });
}

export function renderGuidesPage() {
  const content =
    '<main class="legal" id="conteudo" tabindex="-1">' +
    '<div class="legal-cabecalho">' +
    '<p class="legal-eyebrow">PIA · Central de Ajuda</p>' +
    '<h1>Guias de Uso: MCP, PIA Bot e PIA Desktop</h1>' +
    '<p class="legal-datas">Instruções rápidas para conectar assistentes via MCP, instalar e usar o PIA Bot no Discord (incluindo <code>/bless</code>) e parear a PIA Desktop.</p>' +
    '<p class="legal-outro">Quer ver o que mudou recentemente? Acesse as <a href="/changelog">Novidades (Changelog)</a>.</p>' +
    '</div>' +
    '<section class="legal-resumo" aria-labelledby="em-resumo"><h2 id="em-resumo">Acesso rápido</h2><ul>' +
    '<li><strong>Instalar o PIA Bot no Discord:</strong> acesse <a href="' + DISCORD_BOT_INSTALL_URL + '">' + DISCORD_BOT_INSTALL_URL + '</a> para adicionar o bot ao seu servidor.</li>' +
    '<li><strong>Vincular servidor Discord:</strong> execute <code>/bless</code> em um canal do servidor e confirme o vínculo na sua conta PIA.</li>' +
    '<li><strong>Conectar via MCP:</strong> emita um token na aba <em>MCP</em> do painel e aponte seu cliente para o endpoint <code>/mcp</code> deste servidor.</li>' +
    '<li><strong>Parear a PIA Desktop:</strong> entre com Google no aplicativo desktop e confirme o código de 6 caracteres exibido na tela.</li>' +
    '</ul></section>' +
    '<nav class="legal-sumario" id="sumario" aria-labelledby="sumario-t"><h2 id="sumario-t">Neste guia</h2><ol>' +
    '<li><a href="#guia-pia-bot">Como instalar e usar o PIA Bot no Discord (/bless e gravações)</a></li>' +
    '<li><a href="#guia-mcp">Como configurar e usar o servidor MCP da PIA</a></li>' +
    '<li><a href="#guia-pia-desktop">Como instalar, parear e usar a PIA Desktop</a></li>' +
    '</ol></nav>' +
    '<article class="legal-corpo">' +
    '<h2 id="guia-pia-bot">Como instalar e usar o PIA Bot no Discord (/bless e gravações)</h2>' +
    '<h3>1. Endereço de instalação do PIA Bot</h3>' +
    '<p>Para adicionar o bot oficial de gravação da PIA ao seu servidor do Discord, abra o endereço abaixo e autorize a entrada no servidor desejado:</p>' +
    '<p><a href="' + DISCORD_BOT_INSTALL_URL + '"><strong>' + DISCORD_BOT_INSTALL_URL + '</strong></a></p>' +
    '<p>Se você utiliza bots adicionais próprios, também pode cadastrá-los na aba <strong>Conectores → Discord</strong> dentro do painel da PIA Server.</p>' +
    '<h3>2. Vincular o servidor com o comando /bless</h3>' +
    '<ol>' +
    '<li>Com o PIA Bot presente no servidor do Discord, digite o comando <code>/bless</code> em qualquer canal de texto.</li>' +
    '<li>O bot responderá com um link exclusivo de confirmação (válido por alguns minutos).</li>' +
    '<li>Abra o link no navegador, entre na sua conta Google da PIA Server e clique em <strong>Confirmar vínculo</strong>.</li>' +
    '<li>Pronto! Em <strong>Conectores → Discord</strong> você poderá escolher a conta Google e a pasta do Google Drive onde as gravações serão salvas.</li>' +
    '</ol>' +
    '<h3>3. Gravações manuais, regras automáticas e enquete</h3>' +
    '<ul>' +
    '<li><strong>Gravação manual:</strong> entre em um canal de voz e use os comandos de gravação do bot (como <code>/record</code> e <code>/stop</code>) ou os controles do painel de gravação enviado no canal.</li>' +
    '<li><strong>Gravação automática (<code>/autorecord</code>):</strong> use <code>/autorecord on</code> para iniciar gravações automaticamente quando determinados usuários ou cargos humanos entrarem no canal de voz, <code>/autorecord view</code> para listar as regras configuradas e <code>/autorecord off</code> para desativar.</li>' +
    '<li><strong>Processamento e enquete (Plano Pro):</strong> ao encerrar a sessão com o processamento no servidor ativado (aba <em>Gravações</em>), o bot processa o áudio, transcreve as falas, resume a sessão e abre uma enquete no Discord com 3 sugestões de título antes de publicar o episódio no feed do podcast.</li>' +
    '</ul>' +
    '<h2 id="guia-mcp">Como configurar e usar o servidor MCP da PIA</h2>' +
    '<p>O protocolo <strong>MCP (Model Context Protocol)</strong> permite que assistentes de IA compatíveis consultem o estado das suas gravações e acionem seus computadores pareados com segurança.</p>' +
    '<h3>1. Emitir um token de acesso</h3>' +
    '<ol>' +
    '<li>Faça login na PIA Server e abra a aba <strong>MCP</strong> no menu lateral.</li>' +
    '<li>Escolha o prazo de validade desejado (7 dias, 30 dias, 90 dias, personalizado ou sem expiração).</li>' +
    '<li>Clique em <strong>Emitir token MCP</strong> e copie o token exibido (guarde-o em local seguro).</li>' +
    '<li>Se precisar invalidar os acessos anteriores a qualquer momento, clique em <strong>Revogar tokens MCP</strong>.</li>' +
    '</ol>' +
    '<h3>2. Configurar no seu cliente MCP</h3>' +
    '<ul>' +
    '<li><strong>URL do servidor MCP:</strong> <code>/mcp</code> neste mesmo domínio (por exemplo, <code>https://pia.travelrpg.com/mcp</code>).</li>' +
    '<li><strong>Autenticação:</strong> envie o cabeçalho HTTP <code>Authorization: Bearer SEU_TOKEN_MCP</code>.</li>' +
    '<li><strong>Ferramentas disponíveis:</strong>' +
    '<ul>' +
    '<li><code>pia_server_status</code>: consulta o estado dos bots gravadores, regras e sessões da sua conta.</li>' +
    '<li><code>pia_devices</code>: lista os computadores pareados à sua conta e as ações locais permitidas.</li>' +
    '<li><code>pia_device_capture</code> e <code>pia_device_job</code>: solicita captura de tela ou câmera em um computador pareado autorizado e consulta o link privado gerado no Google Drive.</li>' +
    '</ul></li>' +
    '</ul>' +
    '<h2 id="guia-pia-desktop">Como instalar, parear e usar a PIA Desktop</h2>' +
    '<h3>1. Instalação e atualização</h3>' +
    '<ul>' +
    '<li><strong>Windows:</strong> execute o instalador <code>PIA-Setup.exe</code>; a PIA criará os atalhos no Menu Iniciar e na Área de Trabalho e abrirá sem janela de console.</li>' +
    '<li><strong>Ubuntu (22.04 e 24.04):</strong> instale o pacote <code>pia_amd64.deb</code> (via APT ou dpkg) e abra a PIA pelo menu de aplicativos ou pelo comando <code>pia</code>.</li>' +
    '<li><strong>Atualizações automáticas:</strong> a PIA Desktop baixa novas versões em segundo plano, confere o hash SHA-256 e aplica a atualização na próxima abertura, mantendo seu perfil e voltando automaticamente à versão anterior se houver erro na inicialização.</li>' +
    '</ul>' +
    '<h3>2. Pareamento com a PIA Server</h3>' +
    '<ol>' +
    '<li>Na PIA Desktop, clique em entrar com sua conta PIA Server.</li>' +
    '<li>Uma aba do navegador será aberta exibindo um código de confirmação.</li>' +
    '<li>Verifique se o código coincide com o exibido na PIA Desktop e clique em <strong>Autorizar computador</strong>.</li>' +
    '<li>Na aba <strong>Computadores</strong> da PIA Server você pode preparar a pasta do Google Drive para arquivos dos computadores e gerenciar os dispositivos conectados.</li>' +
    '</ol>' +
    '<h3>3. Recursos sincronizados no Desktop</h3>' +
    '<ul>' +
    '<li><strong>Podcast Automation e Craig:</strong> na aba <em>Principal</em> você acompanha o histórico unificado de episódios publicados (locais e do servidor), controla gravações Craig e gerencia campanhas, participantes e modelos de IA.</li>' +
    '<li><strong>Conectores e Música (Suno):</strong> as contas Google, Microsoft, Object Storage, Discord, Taverns.gg e Suno configuradas na PIA Server ficam disponíveis automaticamente nos computadores pareados.</li>' +
    '</ul>' +
    '</article></main>';

  return publicLayout({
    title: 'Guias e Ajuda',
    description: 'Guias de uso do MCP, do PIA Bot (incluindo /bless) e da PIA Desktop.',
    current: 'ajuda',
    content,
  });
}

export function renderHelpPanelSection() {
  return '<section id="help-guides" data-page="help">' +
    '<h2>Guias de uso e Novidades</h2>' +
    '<p>Consulte abaixo as instruções rápidas de uso da PIA ou abra as páginas completas de <a href="/ajuda">Guias e Ajuda</a> e <a href="/changelog">Novidades (Changelog)</a>.</p>' +
    '<div class="discord-bot">' +
    '<h3>PIA Bot no Discord e comando <code>/bless</code></h3>' +
    '<p><strong>Endereço oficial de instalação do PIA Bot:</strong> <a href="' + DISCORD_BOT_INSTALL_URL + '">' + DISCORD_BOT_INSTALL_URL + '</a></p>' +
    '<ol>' +
    '<li>Abra o link de instalação acima para adicionar o PIA Bot ao seu servidor do Discord.</li>' +
    '<li>No canal do Discord, digite <code>/bless</code> e abra o link enviado pelo bot para vincular o servidor à sua conta PIA.</li>' +
    '<li>Em <a href="#connectors/discord">Conectores / Discord</a>, escolha a pasta do Google Drive e configure regras automáticas com <code>/autorecord on</code> e <code>/autorecord view</code>.</li>' +
    '</ol>' +
    '</div>' +
    '<div class="discord-bot">' +
    '<h3>Como usar o MCP</h3>' +
    '<p>Na aba <a href="#mcp">MCP</a>, escolha a validade e clique em <strong>Emitir token MCP</strong>. Configure seu cliente MCP apontando para <code>/mcp</code> neste domínio com o cabeçalho <code>Authorization: Bearer &lt;token&gt;</code> para usar as ferramentas <code>pia_server_status</code>, <code>pia_devices</code>, <code>pia_device_capture</code> e <code>pia_device_job</code>.</p>' +
    '</div>' +
    '<div class="discord-bot">' +
    '<h3>Como usar a PIA Desktop</h3>' +
    '<p>Instale a PIA Desktop no Windows (<code>.exe</code>) ou Ubuntu (<code>.deb</code>), inicie o login pela conta PIA e confirme o código exibido no navegador para parear o computador. As contas de conectores, o histórico de podcasts e as gerações de música sincronizam automaticamente.</p>' +
    '</div>' +
    '<div class="discord-bot">' +
    '<h3>Novidades recentes (Changelog)</h3>' +
    '<ul>' +
    '<li><strong>0009 — Guias e Changelog:</strong> central de ajuda com instruções de MCP, PIA Bot (<code>/bless</code>), PIA Desktop e histórico de versões em <a href="/changelog">/changelog</a>.</li>' +
    '<li><strong>0008 — Instaladores e autoupdate:</strong> instaladores Windows e Ubuntu com atualização silenciosa em segundo plano e rollback automático.</li>' +
    '<li><strong>0007 — Processamento Pro, enquete e histórico:</strong> acompanhamento por etapas no Discord, enquete de título do episódio e histórico de sessões publicadas na aba <a href="#recordings">Gravações</a> e no Desktop.</li>' +
    '<li><strong>0006 — Múltiplos bots Discord e <code>/bless</code>:</strong> vínculo por <code>/bless</code>, destino do Google Drive por bot e regras <code>/autorecord</code>.</li>' +
    '</ul>' +
    '<p><a href="/changelog">Ver changelog completo</a> · <a href="/ajuda">Abrir página pública de guias</a></p>' +
    '</div>' +
    '</section>';
}

export function helpFiles() {
  return [
    ['/changelog', [HTML, renderChangelogPage(), HEADERS_PUBLIC]],
    ['/ajuda', [HTML, renderGuidesPage(), HEADERS_PUBLIC]],
  ];
}
