import { changeCampaign, createCampaign, saveCover, listCampaigns, overlay, reconcileCampaigns } from './campaigns.js';
import { refreshVideos } from './session_youtube.js';
import { partsRequest } from './audio_parts.js';
import { appendUpload } from './craig_upload.js';
import { createLegacySessions } from './legacy_sessions.js';
import { retagEpisodes } from './episode_files.js';
import { sessionRemoval } from './session_removal.js';
import { steps, enqueueRecording, exclusive, prepareServerArchive } from './session_actions.js';
import { manageZip } from './recording_zip.js';
import { catalog, migrateCatalog, recordingRows, refreshStorage, saveRows } from './session_catalog.js';
import { mantineCss, workspaceHtml } from './workspace_ui.js';
import { recordingFolder } from './recording_format.js';
import { approveDeviceLogin, beginDeviceLogin, deviceLoginDetails, pollDeviceLogin } from './device_login.js';
import { issueMcpToken } from './mcp_tokens.js';
import { botRecordingDestination, confirmGuildLink, guildLinkRequest } from './discord_guild_links.js';
import { discordBots, hasSharedLinkInReview, saveDiscordBot, saveDiscordGuild, testDiscordGuild, validateBotSlot } from './discord_bots.js';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { delimiter, resolve } from 'node:path';
import { Routes } from 'discord.js';
import { createPodcastWorker } from './podcast_worker.js';
import { profilePodcastConfig, resolvePodcastConfig } from './podcast_config.js';
import { listSettings, saveSettings, storageAccounts } from './podcast_settings.js';
import { createFeedRebuilder, createPages } from './feed_rebuild.js';
import { deliverAnnouncement, sendTaverns, tavernsChannels } from './taverns.js';
import { listPeople, savePeople } from './podcast_people.js';
import { createServerRecordingRunner, isServerRecording, listProcessedSessions,
  podcastSessionsForDevice } from './server_recording.js';
import { isPollOpen } from './recording_poll.js';
import { accountProfile, begin, cookie, finish, oauthReady, origin } from './auth.js';
import { identify, migrate, pool, unseal } from './db.js';
import { DiscordRecorder } from './recorder.js';
import { createFolder, recordingDestination, recordingFolderPath, recordingFolders } from './drive.js';
import { patchRecording, cleanupRecordingLocalFiles, findRecording, needsLocalArchive, needsSidecar,
  processRecording, processRecordingSidecar, recordingDriveTarget, recordings, recover } from './queue.js';
import { hash, validateRules } from './state.js';
import { authenticateDevice, complete, devices, enqueue, jobStatus, pair, poll, revoke } from './devices.js';
import { acknowledge, configure, pendingNotices, preferences } from './secretary.js';
import { receiveMedia } from './media.js';
import { accessToken, botCredential, hasGoogleDriveAccess, isConnectorCallback, isSecondaryGoogle, migrateConnectorRows, oauthFinish, oauthStart, publicConnectors, registry, removeConnector, runtime, saveConnector, splitProfile, storageCredential, testConnector } from './connectors.js';
import { renderOAuthCallback } from './oauth_callback.js';
import { authorizationPage } from './auth_page.js';
import { handleTravelrpgAuthorize } from './travelrpg_web.js';
import { helpFiles } from './help_pages.js';
import { legalFiles } from './legal.js';
import { publicResponse, sendPublic } from './public_files.js';
import { sunoCapabilities, sunoRoute } from './suno_auth.js';
import { publicError } from './suno_errors.js';
import { musicGenerationsRoute } from './music_generations.js';
import { sunoAdminRoute } from './suno_client.js';
import { recoverSunoJobs, sunoJobsRoute } from './suno_jobs.js';
import { sunoAudioRoute } from './suno_audio.js';
import { cleanupOrphanTemp } from './cleanup_tmp.js';
import { approve, createTravelRpgService, deny, getIntegrationStatus, isTravelRpgWorkerReady, linkRequest, setIntegrationEnabled, unlinkIntegration } from './travelrpg.js';
import {
  ADMIN_VPN_ERROR,
  accountStatusFlags,
  authorizeAdminAccount,
  isAdminRequestAuthorized,
  listAdminAccounts,
  setAccountPro,
  setProcessingMode,
} from './admin_routes.js';

const runtimes = new Map();
const runtimeKey = (id, slot = 'primary') => id + ':' + slot;
const recovered = new Set();
let tick, closing = false;
const publicFiles = new Map([
  ['/', ['text/html; charset=utf-8', workspaceHtml(readFileSync(new URL('../web/index.html', import.meta.url), 'utf8'))]],
  ['/catalog.js', ['text/javascript; charset=utf-8', readFileSync(new URL('../web/catalog.js', import.meta.url))]],
  ['/ui.js', ['text/javascript; charset=utf-8', readFileSync(new URL('../web/ui.js', import.meta.url))]],
  ['/oauth-callback.js', ['text/javascript; charset=utf-8', readFileSync(new URL('../web/oauth-callback.js', import.meta.url))]],
  ['/auth-form.js', ['text/javascript; charset=utf-8', readFileSync(new URL('../web/auth-form.js', import.meta.url))]],
  ['/pia.svg', ['image/svg+xml', readFileSync(new URL('../web/pia.svg', import.meta.url))]],
  ['/secretary.svg', ['image/svg+xml', readFileSync(new URL('../web/secretary.svg', import.meta.url))]],
  ['/login.css', ['text/css; charset=utf-8', readFileSync(new URL('../web/login.css', import.meta.url))]],
  ['/legal.css', ['text/css; charset=utf-8', readFileSync(new URL('../web/legal.css', import.meta.url))]],
  ['/google-signin.png', ['image/png', readFileSync(new URL('../web/google-signin.png', import.meta.url))]],
  ['/mantine.css', ['text/css; charset=utf-8', mantineCss]],
  ['/style.css', ['text/css; charset=utf-8', readFileSync(new URL('../web/style.css', import.meta.url))]],
  ...legalFiles(origin),
  ...helpFiles(),
]);

function json(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

function googleSignIn(path) {
  return '<a href="' + path + '" class="google-signin"><img src="/google-signin.png" alt=""> Continuar com Google</a>';
}

async function rawBody(req, limit) {
  let size = 0;
  const parts = [];
  for await (const part of req) {
    size += part.length;
    if (size > limit) throw new Error('Arquivo acima do limite.');
    parts.push(part);
  }
  return Buffer.concat(parts);
}

async function body(req, limit = 65536) {
  if (!req.headers['content-type']?.startsWith('application/json')) throw new Error('Envie JSON.');
  let size = 0;
  const parts = [];
  for await (const part of req) {
    size += part.length;
    if (size > limit) throw new Error('Corpo acima do limite da rota.');
    parts.push(part);
  }
  const data = JSON.parse(Buffer.concat(parts));
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Objeto JSON obrigatório.');
  return data;
}

async function status(account, req) {
  const bots = await discordBots(account, (slot) => runtimes.get(runtimeKey(account.id, slot))?.runtime);
  const items = recordings(account);
  return {
    ...accountProfile(account), ...accountStatusFlags(account, req), discordConfigured: bots.length > 0,
    discordConnected: bots.some((bot) => bot.connected), discordError: bots.find((bot) => bot.error)?.error || '',
    discordBots: bots, sharedDiscordLinkInReview: await hasSharedLinkInReview(account.id),
    driveConnected: Boolean(account.drive_refresh), folderId: recordingFolder(account), folderName: account.recording_folder_name,
    recordingDriveAccount: account.recording_drive_account, rules: account.rules,
    recordings: items.map(({ meta }) => ({
      id: meta.id, channelId: meta.channelId, guildId: meta.guildId ?? null, botSlot: meta.botSlot || 'primary',
      folderId: meta.folderId || null, driveAccount: meta.driveAccount || null, name: meta.name, state: meta.state,
      startedAt: meta.startedAt, endedAt: meta.endedAt ?? null, note: meta.note ?? null, error: meta.lastError ?? null, failure: meta.failures?.at(-1),
      processingMode: meta.processingMode || 'local', processing: meta.processing ?? null, publication: meta.publication ?? null,
    })).sort((a, b) => String(b.startedAt || '').localeCompare(String(a.startedAt || '')))
      .filter((item, index) => index < 50 || item.publication?.status !== 'published'),
    processedSessions: listProcessedSessions(items),
  };
}

const mcpTools = [
  { name: 'pia_server_status', description: 'Veja o estado do gravador e os uploads da sua conta.',
    inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true } },
  { name: 'pia_devices', description: 'Liste seus computadores pareados e as ações locais autorizadas.',
    inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true } },
  { name: 'pia_device_capture', description: 'Somente quando solicitado, capture câmera ou tela no computador escolhido e salve no Drive privado.',
    inputSchema: { type: 'object', properties: { device: { type: 'string' },
      action: { type: 'string', enum: ['camera', 'screenshot'] } }, required: ['device','action'] } },
  { name: 'pia_device_job', description: 'Consulte o resultado de uma ação local, inclusive o link privado no Drive.',
    inputSchema: { type: 'object', properties: { job: { type: 'string' } }, required: ['job'] },
    annotations: { readOnlyHint: true } },
];

async function mcp(data, account, res) {
  if (data.jsonrpc !== '2.0') return json(res, 400, { error: 'JSON-RPC inválido.' });
  if (data.id === undefined && data.method?.startsWith('notifications/')) { res.writeHead(202); return res.end(); }
  const base = { jsonrpc: '2.0', id: data.id ?? null };
  let result;
  if (data.method === 'initialize') result = { protocolVersion: '2025-06-18',
    capabilities: { tools: {} }, serverInfo: { name: 'pia-server', version: '0.1.0' } };
  else if (data.method === 'ping') result = {};
  else if (data.method === 'tools/list') result = { tools: mcpTools };
  else if (data.method === 'tools/call') {
    const args = data.params?.arguments || {};
    const tool = data.params?.name;
    try {
      let value;
      if (tool === 'pia_server_status') value = await status(account);
      else if (tool === 'pia_devices') value = await devices(account);
      else if (tool === 'pia_device_capture') value = await enqueue(account, args.device, args.action);
      else if (tool === 'pia_device_job') value = await jobStatus(account, args.job);
      else throw new Error('Ferramenta indisponível.');
      result = { content: [{ type: 'text', text: JSON.stringify(value) }] };
    } catch (error) {
      result = { isError: true, content: [{ type: 'text', text: error.code ? 'Operação indisponível.' : error.message }] };
    }
  }
  else return json(res, 200, { ...base, error: { code: -32601, message: 'Método ou ferramenta indisponível.' } });
  return json(res, 200, { ...base, result });
}

async function route(req, res) {
  const url = new URL(req.url, origin);
  const path = url.pathname;
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  if (path.startsWith('/device/') || path === '/mcp' || path === '/health') {
    res.setHeader('X-PIA-Protocol', '1');
  }
  res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' https://*.googleusercontent.com https://rpgsv2.travelrpg.com; media-src data:; frame-ancestors 'none'; base-uri 'none'");
  if (req.method === 'GET' && path === '/health') return json(res, 200, { ok: true, googleLogin: oauthReady() });
  const publicPage = publicResponse(req.method, path, publicFiles);
  if (publicPage) return sendPublic(res, publicPage);
  const blessing = /^\/discord\/bless\/([A-Za-z0-9_-]{43})(\/login)?$/.exec(path);
  if (blessing) {
    const [, token, login] = blessing;
    const target = '/discord/bless/' + token;
    const request = await guildLinkRequest(token);
    if (req.method === 'GET' && login) return begin(req, res, target);
    const account = await identify(cookie(req, '__Host-pia_session'), 'web');
    const escape = (value) => value.replace(/[&<>]/g, (character) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[character]);
    const guild = '<strong>' + escape(request.guild_name) + '</strong>';
    let content;
    if (req.method === 'GET') {
      content = '<p>Servidor Discord: ' + guild + '</p>' + (account ?
        '<p>As novas gravações irão para a conta <strong>' + escape(account.email) + '</strong>.</p>' +
        '<form method="post" action="' + target + '"><button>Confirmar vínculo</button></form>' +
        '<a href="' + target + '/login">Usar outra conta Google</a>' :
        '<p>Entre com a conta PIA que receberá as gravações.</p>' + googleSignIn(target + '/login'));
    } else if (req.method === 'POST' && !login && account && req.headers.origin === origin) {
      await confirmGuildLink(token, account.id);
      content = '<p>Servidor ' + guild + ' abençoado e vinculado à sua conta PIA.</p>' +
        '<a href="/#recordings">Abrir gravações</a>';
    } else return json(res, 403, { error: 'Entre na sua conta PIA e abra o link enviado pelo Discord.' });
    // Formulário (GET) leva a frase de aceite do RF05; o resultado (POST) só os links.
    return authorizationPage(res, 'Vincular Discord à PIA', content, req.method === 'GET' ? 'aceite' : 'links');
  }
  const travelrpgAuth = /^\/integrations\/travelrpg\/authorize\/([A-Za-z0-9_-]{16,128})(\/login)?$/.exec(path);
  if (travelrpgAuth) {
    const [, token, login] = travelrpgAuth;
    return handleTravelrpgAuthorize(req, res, {
      token,
      login,
      origin,
      begin,
      identify,
      cookie,
      rawBody,
      linkRequest,
      approve,
      deny,
    });
  }
  if (req.method === 'POST' && path === '/device/login/start') {
    const result = beginDeviceLogin(await body(req, 2048));
    return json(res, 200, { ...result, url: origin + '/auth/device/' + result.id });
  }
  if (req.method === 'POST' && path === '/device/login/poll')
    return json(res, 200, await pollDeviceLogin(await body(req, 2048)));
  const deviceLogin = /^\/auth\/device\/([A-Za-z0-9_-]{43})(\/login)?$/.exec(path);
  if (deviceLogin) {
    const [, id, login] = deviceLogin;
    const attempt = deviceLoginDetails(id);
    const target = '/auth/device/' + id;
    if (req.method === 'GET' && login) return begin(req, res, target);
    const account = await identify(cookie(req, '__Host-pia_session'), 'web');
    const escape = (value) => value.replace(/[&<>]/g, (character) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[character]);
    let content;
    if (req.method === 'GET' && !login) {
      const signIn = googleSignIn(target + '/login');
      content = '<p>Confira se o código <strong>' + attempt.code + '</strong> aparece em <strong>' +
        escape(attempt.name) + '</strong> antes de autorizar.</p>' + (account ?
        '<p>Conta: ' + escape(account.email) + '</p><form method="post" action="' + target +
        '"><button>Autorizar computador</button></form>' + signIn : signIn);
    } else if (req.method === 'POST' && !login) {
      if (!account) return json(res, 403, { error: 'Entre com Google antes de autorizar o computador.' });
      if (req.headers.origin !== origin) return json(res, 403, {
        error: 'Origem do formulário inválida. Reabra o link na PIA local e tente novamente.',
      });
      approveDeviceLogin(id, account);
      content = '<p>Computador autorizado. Você pode fechar esta aba e voltar à PIA.</p>';
    } else return json(res, 405, { error: 'Método indisponível.' });
    // Formulário (GET) leva a frase de aceite do RF05; o resultado (POST) só os links.
    return authorizationPage(res, 'Entrar na PIA', content, req.method === 'GET' ? 'aceite' : 'links');
  }
  if (req.method === 'GET' && path === '/auth/google') return begin(req, res);
  const connectorCallback = path === '/auth/connectors/microsoft' ? 'microsoft' :
    path === '/auth/google/callback' && isConnectorCallback(url.searchParams.get('state')) ? 'google' : '';
  if (req.method === 'GET' && connectorCallback) {
    const account = await identify(cookie(req, '__Host-pia_session'), 'web');
    if (!account) return json(res, 401, { error: 'Entre com Google primeiro.' });
    await oauthFinish(account, connectorCallback, url.searchParams);
    res.writeHead(303, { Location: '/#connectors' });
    return res.end();
  }
  if (req.method === 'GET' && path === '/auth/google/callback') return finish(req, res, url);
  if (req.method === 'GET' && path === '/oauth/callback') {
    const result = renderOAuthCallback(url);
    res.writeHead(result.status, result.headers);
    return res.end(result.body);
  }
  if (path === '/auth/connectors/suno' || path.startsWith('/device/suno/')) {
    if (path.startsWith('/device/suno/jobs') && await sunoJobsRoute(req, res, url, { authenticateDevice, readBody: body })) return;
    if (await sunoRoute(req, res, url, { authenticateDevice, readBody: body })) return;
  }
  if (req.method === 'POST' && path === '/device/logout') {
    const account = await authenticateDevice(req.headers.authorization);
    if (!account) return json(res, 401, { error: 'Sessão do computador inválida.' });
    return json(res, 200, await revoke(account, account.device_id));
  }
  if (req.method === 'GET' && path === '/device/account') {
    const account = await authenticateDevice(req.headers.authorization);
    if (!account) return json(res, 401, { error: 'Pareamento inválido.' });
    return json(res, 200, { ...accountProfile(account), capabilities: [...sunoCapabilities] });
  }
  if (req.method === 'GET' && path === '/device/podcast/sessions') {
    const response = await podcastSessionsForDevice(req.headers.authorization, authenticateDevice);
    return json(res, response.status, response.body);
  }
  if (req.method === 'POST' && path === '/device/media') {
    const account = await authenticateDevice(req.headers.authorization);
    if (!account) return json(res, 401, { error: 'Pareamento inválido.' });
    return json(res, 200, await receiveMedia(account, req));
  }
  if (path.startsWith('/device/music/generations/') && path.endsWith('/audio') &&
    await sunoAudioRoute(req, res, url, { authenticateDevice })) return;
  if (path.startsWith('/device/music/generations') && await musicGenerationsRoute(req, res, url, authenticateDevice)) return;
  if (req.method === 'POST' && ['/device/poll', '/device/complete', '/device/notices/ack',
    '/device/profile/read', '/device/profile/write', '/device/connectors/runtime', '/device/connectors/access'].includes(path)) {
    const account = await authenticateDevice(req.headers.authorization);
    if (!account) return json(res, 401, { error: 'Pareamento inválido.' });
    const large = ['/device/complete', '/device/profile/write'].includes(path);
    const input = await body(req, large ? 32 * 1024 * 1024 : undefined);
    if (path === '/device/connectors/runtime') return json(res, 200, await runtime(account, input.provider, input.id));
    if (path === '/device/connectors/access') return json(res, 200, await accessToken(account, input.provider, input.id));
    if (path === '/device/notices/ack') return json(res, 200, await acknowledge(account, input.ids));
    if (path === '/device/poll') return json(res, 200, {
      ...await poll(account, input.capabilities), notices: await pendingNotices(account),
    });
    if (path === '/device/complete') return json(res, 200, await complete(account, input));
    if (path === '/device/profile/read') {
      const { rows: [profile] } = await pool.query('SELECT revision,ciphertext FROM pia_server.profiles WHERE account_id=$1', [account.id]);
      if (!input.metadata && profile) await registry(account);
      return json(res, 200, profile ? { revision: profile.revision,
        ...(input.metadata ? {} : { snapshot: splitProfile(JSON.parse(unseal(profile.ciphertext))).snapshot }),
      } : { revision: '0' });
    }
    if (typeof input.revision !== 'string' || !/^\d{1,18}$/.test(input.revision) ||
        !input.snapshot || input.snapshot.version !== 1 || typeof input.snapshot.backup !== 'string' ||
        !input.snapshot.chats || typeof input.snapshot.chats !== 'object') throw new Error('Perfil inválido.');
    const profile = splitProfile(input.snapshot);
    await registry(account, profile.state);
    const ciphertext = seal(JSON.stringify(profile.snapshot));
    const result = input.revision === '0' ?
      await pool.query('INSERT INTO pia_server.profiles(account_id,ciphertext) VALUES($1,$2) ON CONFLICT DO NOTHING RETURNING revision',
        [account.id, ciphertext]) :
      await pool.query(`UPDATE pia_server.profiles SET ciphertext=$2,revision=revision+1,updated=now()
        WHERE account_id=$1 AND revision=$3 RETURNING revision`, [account.id, ciphertext, input.revision]);
    return result.rowCount ? json(res, 200, result.rows[0]) :
      json(res, 409, { error: 'O perfil do servidor mudou. Confira a versão antes de sincronizar.' });
  }
  if (path === '/mcp') {
    if (req.headers.origin && req.headers.origin !== origin) return json(res, 403, { error: 'Origem inválida.' });
    const token = /^Bearer (.+)$/.exec(req.headers.authorization || '')?.[1];
    const account = await identify(token, 'mcp');
    if (!account) {
      res.setHeader('WWW-Authenticate', 'Bearer realm="PIA Server"');
      return json(res, 401, { error: 'Emita um token MCP no painel após o login Google.' });
    }
    if (req.method !== 'POST') return json(res, 405, { error: 'Use POST.' });
    return mcp(await body(req), account, res);
  }
  if (path.startsWith('/s2s/travelrpg') && await travelRpg.handleS2s(req, res, url, { origin })) return;
  if (!path.startsWith('/api/')) return json(res, 404, { error: 'Rota não encontrada.' });
  const session = cookie(req, '__Host-pia_session');
  const account = await identify(session, 'web');
  if (!account) return json(res, 401, { error: 'Entre com Google.' });
  if ((path === '/api/admin' || path.startsWith('/api/admin/')) && !isAdminRequestAuthorized(req, account)) {
    return json(res, 403, { error: ADMIN_VPN_ERROR });
  }
  if (req.method==='GET' && path==='/api/sessions/steps') {
    const item=findRecording(account,url.searchParams.get('id'));
    res.setHeader('Cache-Control','no-store');
    return item ? json(res,200,steps(account,item.meta)) : json(res,404,{error:'Gravação indisponível.'});
  }
  if (req.method === 'GET' && path === '/api/sessions') {
    const data = await catalog(pool, account.id);
    const tag = '"' + hash(JSON.stringify(data)) + '"';
    res.setHeader('ETag', tag);
    if (req.headers['if-none-match'] === tag) {
      res.writeHead(304);
      return res.end();
    }
    return json(res, 200, data);
  }
  if (req.method === 'GET' && path === '/api/status') {
    const snapshot = await status(account, req);
    if (snapshot.pro) {
      try {
        const { missing } = await podcastConfig(account);
        snapshot.missingPrerequisites = missing;
        snapshot.serverProcessingEligible = missing.length === 0;
      } catch {
        snapshot.serverProcessingEligible = false;
        snapshot.missingPrerequisites = ['configuração de Podcast Automation'];
      }
    }
    return json(res, 200, snapshot);
  }
  if (req.method === 'GET' && path === '/api/admin/accounts') return json(res, 200, await listAdminAccounts(pool));
  if (req.method === 'GET' && path === '/api/recording-folder') {
    const slot = url.searchParams.get('slot');
    if (slot !== null) {
      validateBotSlot(slot);
      const { rows: [bot] } = await pool.query(`SELECT recording_folder_id,recording_drive_account
        FROM pia_server.discord_bots WHERE account_id=$1 AND slot=$2`, [account.id, slot]);
      if (!bot) throw new Error('Bot Discord não encontrado.');
      const id = bot.recording_folder_id || null;
      const folders = id ? await recordingFolderPath(account, bot.recording_drive_account, id) : [];
      return json(res, 200, { slot, id, path: folders });
    }
    const id = recordingFolder(account);
    const folders = id ? await recordingFolderPath(account, account.recording_drive_account, id) : [];
    return json(res, 200, { id, path: folders });
  }
  if (req.method === 'GET' && path === '/api/podcast/people')
    return json(res, 200, await listPeople(pool, account.id, () => profilePodcastConfig(account)));
  if (req.method === 'GET' && path === '/api/podcast/settings')
    return json(res, 200, { ...await listSettings(pool, account.id, () => profilePodcastConfig(account)),
      accounts: await storageAccounts(account) });
  if (req.method === 'GET' && path === '/api/podcast/taverns') return json(res, 200, await tavernsChannels(account));
  if (req.method === 'GET' && path === '/api/podcast/voices')
    return json(res, 200, await legacySessions.detail(account, url.searchParams.get('id')));
  if (req.method === 'GET' && path === '/api/podcast/feeds') return json(res, 200, feedState(account));
  if (req.method === 'GET' && path === '/api/devices') return json(res, 200, await devices(account));
  if (req.method === 'GET' && path === '/api/secretary') return json(res, 200, await preferences(account));
  if (req.method === 'GET' && path === '/api/connectors') return json(res, 200, await publicConnectors(account));
  if (req.method === 'GET' && path === '/api/integrations/travelrpg') {
    return json(res, 200, await getIntegrationStatus(account, {
      workerReady: isTravelRpgWorkerReady({ baseReady: podcastWorkerReady }),
    }));
  }
  if (req.method !== 'POST') return json(res, 405, { error: 'Método indisponível.' });
  if (req.headers.origin !== origin) return json(res, 403, { error: 'Origem inválida.' });
  if (path === '/api/sessions/upload') {
    if (req.headers['content-type'] !== 'application/octet-stream') throw new Error('Envie o arquivo em partes.');
    return json(res, 200, await appendUpload(account.id, url.searchParams.get('id'), Number(url.searchParams.get('offset')), req));
  }
  if (path === '/api/campaigns/cover') {
    if (req.headers['content-type'] !== 'image/jpeg') throw new Error('Envie a capa em JPEG.');
    const saved = await saveCover(pool, account, podcastConfig, url.searchParams.get('key'), await rawBody(req, 5_000_000));
    void runCampaignSync();
    return json(res, 200, saved);
  }
  const data = await body(req);
  if (path === '/api/campaigns') {
    const saved=await (data.action==='create' ? createCampaign(pool,account,podcastConfig,data) :
      changeCampaign(pool,account,podcastConfig,data,catalog));
    if (saved.pending) void runCampaignSync();
    return json(res,200,saved);
  }
  if (path === '/api/podcast/people') return json(res, 200, await savePeople(pool, account.id, data));
  if (path === '/api/podcast/settings') return json(res, 200, await saveSettings(pool, account, data));
  if (path === '/api/podcast/voices') return json(res, 200, await legacySessions.change(account, data));
  if (path === '/api/podcast/feeds') {
    await feedRebuilder.start(account);
    return json(res, 200, feedState(account));
  }
  if (path === '/api/sessions/parts') {
    return json(res,200,await partsRequest(pool,account,data,()=>saveRows(pool,account.id,'recording',recordingRows(account,recordings(account)))));
  }
  if (path === '/api/sessions/start') {
    await enqueueRecording(account,data.id,async item=>{
      if (serverRecording.running(item.dir) || uploads.has(account.id)) throw new Error('Aguarde a operação em andamento.');
      if (!panelRuntime(item.meta,account)?.panels) throw new Error('O bot do Discord desta gravação está indisponível.');
      if (data.resume==='announcement') return;
      const config=await podcastConfig(account);
      if (config.missing.length) throw new Error('Confira a configuração do processamento do servidor.');
      const campaigns=await listCampaigns(pool,account.id);
      if (campaigns.length && !campaigns.some(c=>!c.closed && c.narrator)) throw new Error('Não há campanhas ativas com narrador.');
    },{resume:data.resume,at:data.at,announce:serverRecording.retryAnnouncement,
      async ensurePanel(item) {
        const m=item.meta;
        if ((!m.craig&&!m.parts)||m.panelMessageId) return;
        const runtime=panelRuntime(m,account);
        const channel=await runtime?.client.channels.fetch(m.noticeChannelId);
        if(!channel?.isSendable()||channel.guildId!==m.guildId)throw Error('Canal de votação indisponível.');
        const message=await channel.send({content:'Preparando gravação para votação.',allowedMentions:{parse:[]}});
        patchRecording(item.dir,{panelMessageId:message.id});
      } });
    await saveRows(pool,account.id,'recording',recordingRows(account,[findRecording(account,data.id)]));
    return json(res,202,{ok:true});
  }
  if (path === '/api/sessions/remove') {
    const result=await sessionRemoval(pool,account,podcastConfig,data,item=>!serverRecording.running(item.dir) && !uploads.has(account.id));
    return json(res,200,result);
  }
  if (path === '/api/sessions/zip') {
    const result = await exclusive(account,data.id,()=>manageZip(account, data));
    if (data.action === 'inspect') return json(res, 200, result);
    await saveRows(pool, account.id, 'recording', recordingRows(account, [findRecording(account,data.id)]));
    return json(res, 200, {ok:true});
  }
  if (path === '/api/connectors/save') return json(res, 200, await saveConnector(account, data));
  if (path === '/api/connectors/storage-credential') return json(res, 200, await storageCredential(account, data));
  if (path === '/api/connectors/bot-credential') return json(res, 200, await botCredential(account, data));
  if (path === '/api/connectors/remove') return json(res, 200, await removeConnector(account, data));
  if (path === '/api/connectors/oauth') return json(res, 200, await oauthStart(account, data.provider));
  if (path === '/api/connectors/test') return json(res, 200, await testConnector(account, data));
  if (path === '/api/secretary') return json(res, 200, await configure(account, data));
  if (path === '/api/devices/pair') return json(res, 200, await pair(account, data.name));
  if (path === '/api/devices/revoke') return json(res, 200, await revoke(account, data.id));
  if (path === '/api/rules') {
    const rules = validateRules(data.rules);
    await pool.query('UPDATE pia_server.accounts SET rules=$2 WHERE id=$1', [account.id, JSON.stringify(rules)]);
    return json(res, 200, { ok: true, rules });
  }
  if (path === '/api/discord') return json(res, 200, await saveDiscordBot(account, data));
  if (path === '/api/discord/guild' || path === '/api/discord/guild/test') {
    if (typeof data.slot !== 'string') throw new Error('Selecione o bot Discord.');
    const runtime = runtimes.get(runtimeKey(account.id, data.slot))?.runtime;
    const result = path.endsWith('/test')
      ? await testDiscordGuild(account, runtime, data.guildId)
      : await saveDiscordGuild(account, runtime, data);
    return json(res, 200, result);
  }
  if (path === '/api/recording-folders') return json(res, 200, await recordingFolders(account, data));
  if (path === '/api/recording-folder') {
    const slot = validateBotSlot(data.slot);
    const { rowCount } = await pool.query('SELECT 1 FROM pia_server.discord_bots WHERE account_id=$1 AND slot=$2', [account.id, slot]);
    if (!rowCount) throw new Error('Bot Discord não encontrado.');
    const folder = await recordingDestination(account, data);
    const saved = await pool.query(`UPDATE pia_server.discord_bots SET recording_folder_id=$3,
      recording_folder_name=$4, recording_drive_account=$5 WHERE account_id=$1 AND slot=$2`,
    [account.id, slot, folder.id, folder.name, data.identity || null]);
    if (!saved.rowCount) throw new Error('Bot Discord não encontrado.');
    return json(res, 200, { ...folder, slot, driveAccount: data.identity || null });
  }
  if (path === '/api/drive/folder') {
    if (account.folder_id) return json(res, 200, { id: account.folder_id });
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const { rows: [locked] } = await client.query('SELECT * FROM pia_server.accounts WHERE id=$1 FOR UPDATE', [account.id]);
      const folder = locked.folder_id ? { id: locked.folder_id } : await createFolder(locked);
      await client.query('UPDATE pia_server.accounts SET folder_id=$2 WHERE id=$1', [account.id, folder.id]);
      await client.query('COMMIT');
      return json(res, 200, folder);
    } catch (error) { await client.query('ROLLBACK'); throw error; }
    finally { client.release(); }
  }
  if (path === '/api/recordings/processing-mode') {
    const result = await setProcessingMode(pool, account, data);
    return json(res, result.status, result.body);
  }
  if (path === '/api/recordings/stop') {
    const stopped = [...runtimes.values()].some(({ runtime }) => runtime.stop(data.channelId, account.id, { label: 'Painel PIA Server' }));
    return json(res, stopped ? 200 : 404, stopped ? { ok: true } : { error: 'Gravação ativa não encontrada.' });
  }
  if (path === '/api/mcp/token') return json(res, 200, await issueMcpToken(account.id, data.expiresInDays));
  if (path === '/api/mcp/revoke') {
    await pool.query("DELETE FROM pia_server.sessions WHERE account_id=$1 AND purpose='mcp'", [account.id]);
    return json(res, 200, { ok: true });
  }
  if (path === '/api/logout') {
    await pool.query('DELETE FROM pia_server.sessions WHERE digest=$1', [hash(session)]);
    res.setHeader('Set-Cookie', '__Host-pia_session=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0');
    return json(res, 200, { ok: true });
  }
  if (path === '/api/admin/accounts') {
    return json(res, 200, await authorizeAdminAccount(pool, data));
  }
  if (path === '/api/admin/accounts/pro') {
    const result = await setAccountPro(pool, data);
    return json(res, result.status, result.body);
  }
  // Spike T10: tools/list de uma conta Suno conectada (só admin; sem tokens).
  if (path === '/api/admin/suno/spike') return json(res, 200, await sunoAdminRoute(account, path, data));
  if (path === '/api/integrations/travelrpg') {
    return json(res, 200, await setIntegrationEnabled(account, data.enabled, {
      workerReady: isTravelRpgWorkerReady({ baseReady: podcastWorkerReady }),
    }));
  }
  if (path === '/api/integrations/travelrpg/unlink') {
    return json(res, 200, await unlinkIntegration(account));
  }
  return json(res, 404, { error: 'Rota não encontrada.' });
}

const uploads = new Set();
let recordingAccounts = [];
const podcastRoot = process.env.PIA_PODCAST_ROOT;
const podcastPython = process.env.PIA_PODCAST_PYTHON;
const podcastAppContext = process.env.PIA_PODCAST_APP_CONTEXT;
function podcastContextConfigured(raw) {
  try {
    const { url, token, model, max_upload_bytes: maxUploadBytes } = JSON.parse(raw);
    const endpoint = new URL(url);
    return ['https:', 'http:'].includes(endpoint.protocol) &&
      !endpoint.username && !endpoint.password && !endpoint.search && !endpoint.hash &&
      typeof token === 'string' && Boolean(token.trim()) &&
      typeof model === 'string' && Boolean(model.trim()) &&
      Number.isSafeInteger(maxUploadBytes) && maxUploadBytes > 0;
  } catch {
    return false;
  }
}
const podcastWorkerReady = Boolean(podcastRoot && podcastPython && podcastContextConfigured(podcastAppContext));
const podcastEnv = podcastRoot ? {
  ...Object.fromEntries(['PATH', 'Path', 'HOME', 'USERPROFILE', 'SystemRoot', 'TEMP', 'TMP', 'TMPDIR']
    .filter((key) => process.env[key] !== undefined).map((key) => [key, process.env[key]])),
  PYTHONPATH: [resolve(podcastRoot, 'Plugins/Apps/podcast_automation/src'), resolve(podcastRoot)].join(delimiter),
  PYTHONIOENCODING: 'utf-8',
  PYTHONDONTWRITEBYTECODE: '1',
} : undefined;
const podcastWorker = createPodcastWorker({
  command: podcastPython,
  args: ['-m', 'podcast_automation.server_worker'],
  cwd: podcastRoot,
  env: podcastEnv && { ...podcastEnv, ...(podcastWorkerReady ? { PIA_APP_CONTEXT: podcastAppContext } : {}) },
});
const podcastConfig = (account) => resolvePodcastConfig(account, { workerReady: podcastWorkerReady });
// Mesas ativas, como o worker recebe: o que está no catálogo prevalece sobre o perfil do desktop.
const processingConfig = async account => {
  const result = await podcastConfig(account);
  if (result.value) {
    const campaigns = await listCampaigns(pool, account.id);
    if (campaigns.length) result.value.config = overlay(result.value.config, campaigns);
    if (!Object.keys(result.value.config.campaign_details).length && !result.missing.includes('campanha')) result.missing.push('campanha ativa');
  }
  return result;
};
const feedWorker = { command: 'python3', cwd: podcastRoot, env: podcastEnv };
const campaignPages = podcastRoot ? createPages({ resolveConfig: processingConfig, worker: feedWorker }) : undefined;
const feedRebuilder = createFeedRebuilder({ pool, resolveConfig: processingConfig, worker: feedWorker,
  // PIA_PODCAST_PYTHON pode ser o cliente do worker remoto. Os feeds são refeitos aqui, com o Python da imagem.
  publishing: account => recordings(account).some(({ meta }) => meta.publication?.status === 'publishing') });
const feedState = account => {
  const { finished, ...state } = feedRebuilder.status(account.id) || {};
  return state;
};
const panelRuntime = (meta, account) => {
  const runtime = runtimes.get(runtimeKey(meta.botAccountId ?? account.id, meta.botSlot))?.runtime;
  return runtime?.client.isReady() ? runtime : null;
};
function hasActiveRecording() {
  for (const { runtime } of runtimes.values()) {
    if ([...runtime.sessions.values()].some((session) => !session.closed)) return true;
  }
  return recordingAccounts.some((account) => recordings(account).some(({ meta }) => meta.state === 'recording'));
}

function connectRecordingPanels(runtime) {
  function resolveRecording(id, guildId) {
    const destination = runtime.destinations.get(guildId);
    for (const account of destination && destination.id !== runtime.account.id ?
      [destination, runtime.account] : [runtime.account]) {
      const item = findRecording(account, id);
      if (item?.meta.id === id && item.meta.guildId === guildId &&
          (item.meta.botAccountId ?? account.id) === runtime.account.id &&
          (item.meta.botSlot || 'primary') === runtime.slot) return { ...item, account };
    }
    return null;
  }

  runtime.panels.resolveRecording = resolveRecording;
  runtime.panels.onPollClosed = async ({ dir, meta }) => {
    const item = resolveRecording(meta.id, meta.guildId);
    if (!closing && item?.dir === dir) await serverRecording.run(item.account, item);
  };
}

const serverRecording = createServerRecordingRunner({
  worker: podcastWorker,
  prepareArchive: prepareServerArchive,
  resolveConfig: processingConfig,
  panelsFor: (meta, account) => panelRuntime(meta, account)?.panels,
  hasActiveRecording,
  cleanupLocal: cleanupRecordingLocalFiles,
  async announce(meta, announcement, account, savePending) {
    await deliverAnnouncement(announcement, {
      save: savePending,
      async channels() {
        const { settings } = await listSettings(pool, account.id, () => profilePodcastConfig(account));
        return settings.taverns.notify ? settings.taverns.channels : [];
      },
      async discord(content, mentions) {
        const runtime = panelRuntime(meta, account);
        if (!runtime) throw new Error('Bot indisponível');
        const users = Array.isArray(mentions) ? mentions.filter((item) => typeof item === 'string' && /^\d{17,20}$/.test(item)) : [];
        await runtime.client.rest.post(Routes.channelMessages(meta.noticeChannelId), {
          body: { content, allowed_mentions: { parse: [], users } },
        });
      },
      taverns: (destination, content) => sendTaverns(account, destination, content),
    });
  },
});
const legacySessions = createLegacySessions({ pool, readCatalog: catalog, listCampaigns, profileConfig: profilePodcastConfig,
  resolveConfig: processingConfig, exclusive: serverRecording.exclusive, busy: hasActiveRecording,
  // O RSS passa a citar a transcrição e a página da campanha recebe o texto.
  async published(account, audio) {
    try { await feedRebuilder.start(account, audio.slice(0, audio.lastIndexOf('/'))); }
    catch {
      await pool.query('UPDATE pia_server.campaigns SET page=NULL WHERE account_id=$1 AND rss_key=$2',
        [account.id, audio.slice(0, audio.lastIndexOf('/')) + '/rss.xml']);
      await pool.query('UPDATE pia_server.session_sources SET rss_pending=true WHERE account_id=$1', [account.id]);
    }
  } });
const travelRpg = createTravelRpgService({
  workerReady: () => isTravelRpgWorkerReady({ baseReady: podcastWorkerReady }),
  exclusive: serverRecording.exclusive,
  busy: hasActiveRecording,
});
async function reconcile() {
  const { rows: links } = await pool.query('SELECT * FROM pia_server.discord_guild_links');
  const { rows: bots } = await pool.query('SELECT * FROM pia_server.discord_bots');
  const botByKey = new Map(bots.map((bot) => [runtimeKey(bot.account_id, bot.slot), bot]));
  const configurations = new Map();
  for (const bot of bots) {
    if (!configurations.has(bot.account_id)) configurations.set(bot.account_id, []);
    configurations.get(bot.account_id).push([bot.slot, bot.token]);
  }
  const activeKeys = new Set();
  const { rows } = await pool.query('SELECT * FROM pia_server.accounts');
  recordingAccounts = rows;
  const pendingRecovery = new Set(rows.filter((account) => !recovered.has(account.id)).map((account) => account.id));
  for (const account of rows) {
    if (!pendingRecovery.has(account.id)) continue;
    recover(account);
    recovered.add(account.id);
  }
  const accounts = new Map(rows.map((account) => [account.id, account]));
  const connectorStates = new Map();
  async function googleState(account, identity) {
    if (!isSecondaryGoogle(identity)) return;
    if (!connectorStates.has(account.id)) connectorStates.set(account.id, await registry(account));
    return connectorStates.get(account.id);
  }
  const destinations = new Map();
  for (const link of links) {
    if (!accounts.has(link.account_id)) continue;
    const key = runtimeKey(link.bot_account_id, link.bot_slot);
    if (!botByKey.has(key)) continue;
    if (!destinations.has(key)) destinations.set(key, new Map());
    const owner = accounts.get(link.account_id);
    const bot = link.bot_account_id === link.account_id ? botByKey.get(key) : null;
    const state = await googleState(owner, (bot || owner).recording_drive_account);
    const destination = botRecordingDestination(owner, bot, state);
    destinations.get(key).set(link.guild_id, { ...destination, default_channel_id: link.default_channel_id,
      rules: link.rules ?? [] });
  }
  for (const account of rows) {
    if (closing) return;
    for (const [slot, encrypted] of configurations.get(account.id) ?? []) {
      const key = runtimeKey(account.id, slot);
      const routes = destinations.get(key) || new Map();
      const previous = runtimes.get(key);
      if (encrypted) activeKeys.add(key);
      if (previous?.encrypted !== encrypted) {
        previous?.runtime.close();
        runtimes.delete(key);
        if (encrypted) {
          const runtime = new DiscordRecorder(account, unseal(encrypted), routes, slot);
          connectRecordingPanels(runtime);
          runtimes.set(key, { encrypted, runtime });
        }
      } else if (previous) {
        previous.runtime.account = account;
        previous.runtime.setDestinations(routes);
      }
    }
  }

  for (const [key, { runtime }] of runtimes) {
    if (activeKeys.has(key)) continue;
    runtime.close();
    runtimes.delete(key);
  }

  const serverToRun = [];
  const now = Date.now();
  const chronological = (a, b) => String(a.meta.startedAt || '').localeCompare(String(b.meta.startedAt || ''));
  for (const account of rows) {
    if (closing) return;
    const items = recordings(account).sort(chronological);
    for (const item of items) {
      const { dir, meta } = item;
      if (isServerRecording(account, meta)) {
        if (!needsLocalArchive(meta, true)) {
          if (pendingRecovery.has(account.id)) {
            serverRecording.cleanup(account, dir).catch(() => console.error('Falha na limpeza da gravação.'));
          }
        } else if (isPollOpen(meta.poll, now)) {
          const panels = panelRuntime(meta, account)?.panels;
          if (panels && !panels.polls.has(meta.id)) {
            panels.restorePoll(dir, { autoClose: false, refreshPanel: true })
              .catch(() => console.error('Falha ao restaurar a enquete do podcast.'));
          }
        } else if (meta.processing?.status !== 'failed' && meta.publication?.status !== 'failed') {
          serverToRun.push({ account, item });
        }
      } else if (meta.state !== 'recording' && meta.editUntil) {
        panelRuntime(meta, account)?.panels.finish(meta, dir);
      }
    }
    if (uploads.has(account.id)) continue;
    const candidates = items.map(({ dir, meta }) => ({ dir, meta: recordingDriveTarget(account, meta) }));
    const secondary = candidates.find(({ meta }) => meta.folderId && isSecondaryGoogle(meta.driveAccount) &&
      (needsSidecar(meta, now) || meta.state === 'queued'));
    const state = secondary && await googleState(account, secondary.meta.driveAccount);
    const targeted = candidates.filter(({ meta }) => meta.folderId && hasGoogleDriveAccess(account, meta.driveAccount, state));
    const sidecar = targeted.find(({ meta }) => needsSidecar(meta, now));
    const next = sidecar ? null : targeted.find(({ meta }) =>
      meta.state === 'queued' && (meta.retryAt || 0) <= now);
    if (next || sidecar) {
      uploads.add(account.id);
      const upload = next ? processRecording(account, next, {
        preserveLocal: needsLocalArchive(next.meta, isServerRecording(account, next.meta)),
      }).then(() => serverRecording.cleanup(account, next.dir)) : processRecordingSidecar(account, sidecar);
      upload.catch(() => console.error('Falha na fila de gravação.'))
        .finally(() => uploads.delete(account.id));
    }
  }
  const priority = ({ meta }) => meta.publication?.status === 'publishing' ? 0 : meta.poll ? 1 : 2;
  const queuedAt = ({ meta }) => String(meta.poll?.closedAt || meta.poll?.endsAt || meta.startedAt || '');
  serverToRun.sort((a, b) => priority(a.item) - priority(b.item) || queuedAt(a.item).localeCompare(queuedAt(b.item)));
  for (const { account, item } of serverToRun) {
    serverRecording.run(account, item).catch(() => console.error('Falha na fila de processamento do podcast.'));
  }
}

await migrate();
await migrateCatalog(pool);
await migrateConnectorRows();
// Jobs do Suno que estavam na fila ou rodando viram interrupted; nunca refazem tools/call.
await recoverSunoJobs();
await travelRpg.recover();
// Restos de mídia e de gravações já enviadas; nunca lança nem toca na fila de gravação.
await cleanupOrphanTemp();
const server = createServer((req, res) => {
  route(req, res).catch((error) => {
    if (res.headersSent) { res.end(); return; }
    const known = publicError(error);
    if (known) return json(res, known.status, known.body);
    const message = error.code || error instanceof TypeError ? 'A operação falhou.' : error.message;
    json(res, 400, { error: message });
  });
});
server.listen(Number(process.env.PORT || 8787), '0.0.0.0');
async function loop() {
  try { await reconcile(); }
  catch { console.error('Falha ao atualizar o estado do serviço.'); }
  finally { if (!closing) { void legacySessions.tick(); void travelRpg.tick(); tick = setTimeout(loop, 5000); } }
}
void loop();

let catalogTimer, storageTimer;
async function indexSessions() {
  try {
    for (const account of recordingAccounts) {
      await saveRows(pool, account.id, 'recording', recordingRows(account, recordings(account)));
    }
  } catch { console.error('Falha ao indexar sessões.'); }
  finally { if (!closing) catalogTimer = setTimeout(indexSessions, 10000); }
}
let syncingCampaigns=false;
async function runCampaignSync() {
  if (syncingCampaigns || closing) return;
  syncingCampaigns=true;
  try { await reconcileCampaigns(pool,podcastConfig,campaignPages); }
  catch { console.error('Falha na atualização de campanhas.'); }
  finally { syncingCampaigns=false; }
}
let retagging=false;
async function runRetag() {
  if (retagging || closing) return;
  retagging=true;
  try { if (await retagEpisodes(pool,podcastConfig,{stopped:()=>closing})) void runCampaignSync(); }
  catch { console.error('Falha ao atualizar os dados dos áudios.'); }
  finally { retagging=false; }
}
async function indexStorage() {
  void runCampaignSync().then(runRetag);
  try { await Promise.all([refreshStorage(pool, podcastConfig),refreshVideos(pool)]); }
  catch { console.error('Falha no inventário de sessões.'); }
  finally { if (!closing) storageTimer = setTimeout(indexStorage, 60000); }
}
catalogTimer = setTimeout(indexSessions, 1500);
void indexStorage();

function close() {
  closing = true;
  clearTimeout(tick);
  clearTimeout(catalogTimer);
  clearTimeout(storageTimer);
  for (const { runtime } of runtimes.values()) runtime.close();
  server.close(() => pool.end().finally(() => process.exit()));
}
process.once('SIGTERM', close);
process.once('SIGINT', close);
