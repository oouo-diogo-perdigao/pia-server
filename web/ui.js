const element = (id) => document.getElementById(id);
const say = (text) => { element('feedback').textContent = text; };
let currentState = null;
let statusRequest = 0;
const savedDriveFolders = new Map();
let savedPro = null;
let savedServerProcessing = false;
let draftServerProcessing = null;
let savingProcessingMode = false;
let planChangedNotice = '';
let adminAccounts = [];
let adminAccountsLoaded = false;
let loadingAdminAccounts = false;
const adminBusyIds = new Set();

const isProcessingDirty = () => savedPro === true && draftServerProcessing !== null && draftServerProcessing !== savedServerProcessing;
const isValidEmail = (value) => typeof value === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) && value.length <= 254;

function resolveAdminAccess(state) {
  const effectiveAdmin = state?.admin === true;
  const vpnAllowed = state?.adminVpnAllowed === true;
  const isAdminAccount = state?.isAdminAccount === true;
  return {
    effectiveAdmin: effectiveAdmin && isAdminAccount && vpnAllowed,
    isAdminAccount,
    vpnAllowed,
  };
}

async function api(path, data) {
  const response = await fetch('/api/' + path, data === undefined ? {} : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
  });
  const value = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(value.error || 'Falha na solicitação.');
    error.status = response.status;
    error.data = value;
    throw error;
  }
  return value;
}

function on(id, action, remainsDisabled = () => false) {
  element(id).onclick = async () => {
    const button = element(id);
    button.disabled = true;
    say('');
    try { await action(); }
    catch (error) { say(error.message); }
    finally { button.disabled = remainsDisabled(); }
  };
}

function currentPage() {
  const [section] = (location.hash || '').split('/');
  return section ? section.slice(1) : 'recordings';
}

function applyStatusToProcessing(state) {
  const wasPro = savedPro === true;
  const nextPro = Boolean(state?.pro);
  const nextServerProcessing = nextPro ? Boolean(state?.server_processing) : false;
  if (wasPro && !nextPro) {
    planChangedNotice = 'Seu plano mudou. Novas gravações serão processadas somente localmente.';
    draftServerProcessing = false;
  } else if (nextPro && !wasPro && savedPro !== null) {
    planChangedNotice = '';
  }
  const hadDraft = isProcessingDirty();
  savedPro = nextPro;
  savedServerProcessing = nextServerProcessing;
  if (!hadDraft || !nextPro || draftServerProcessing === null) {
    draftServerProcessing = nextServerProcessing;
  }
}

function computeMissingPrerequisites(state) {
  if (Array.isArray(state?.missingPrerequisites)) {
    return state.missingPrerequisites.map((item) => {
      const entry = typeof item === 'string' ? { label: item } : item;
      const lower = entry.label?.toLowerCase() || '';
      if (lower.includes('campanha') || lower.includes('regra')) {
        return { ...entry, href: '#connectors/discord', linkText: 'Conectores / Discord' };
      }
      if (typeof item === 'string' && (lower.includes('bucket') || lower.includes('storage'))) {
        return { ...entry, href: '#connectors/storage', linkText: 'Conectores / Object Storage' };
      }
      return entry;
    });
  }
  const missing = [];
  const hasStorage = state?.hasObjectStorage !== undefined
    ? Boolean(state.hasObjectStorage)
    : (connectorState ? Boolean(connectorState.objectStorage?.length) : true);
  if (!hasStorage) {
    missing.push({ label: 'bucket/Object Storage', href: '#connectors/storage', linkText: 'Conectores / Object Storage' });
  }
  const hasCampaign = state?.hasCampaign !== undefined
    ? Boolean(state.hasCampaign)
    : (Array.isArray(state?.discordBots)
        ? state.discordBots.some((bot) => bot.guilds?.some((guild) => guild.ownLink && guild.rules?.length))
        : (Array.isArray(state?.rules) ? state.rules.length > 0 : true));
  if (!hasCampaign) {
    missing.push({ label: 'campanha/regras de gravação', href: '#connectors/discord', linkText: 'Conectores / Discord' });
  }
  return missing;
}

function renderProcessingSection() {
  const loading = element('processing-loading');
  const notice = element('processing-plan-notice');
  const standard = element('processing-standard');
  const pro = element('processing-pro');
  if (savedPro === null) {
    loading.hidden = false;
    standard.hidden = true;
    pro.hidden = true;
    notice.hidden = true;
    return;
  }
  loading.hidden = true;
  if (planChangedNotice) {
    notice.textContent = planChangedNotice;
    notice.hidden = false;
  } else {
    notice.textContent = '';
    notice.hidden = true;
  }
  if (!savedPro) {
    standard.hidden = false;
    pro.hidden = true;
    return;
  }
  standard.hidden = true;
  pro.hidden = false;
  const localRadio = element('processing-mode-local');
  const serverRadio = element('processing-mode-server');
  const saveBtn = element('save-processing-mode');
  localRadio.checked = draftServerProcessing === false;
  serverRadio.checked = draftServerProcessing === true;
  localRadio.disabled = savingProcessingMode;
  serverRadio.disabled = savingProcessingMode;
  saveBtn.disabled = savingProcessingMode || !isProcessingDirty();

  const missing = computeMissingPrerequisites(currentState);
  const ineligible = currentState?.serverProcessingEligible === false || missing.length > 0;
  const savedLabel = savedServerProcessing ? 'Processar no servidor (Pro)' : 'Processar somente local';
  const savedModeEl = element('processing-saved-mode');
  if (savedServerProcessing && ineligible) {
    savedModeEl.textContent = 'Modo salvo: ' + savedLabel + ' · Estado efetivo: bloqueado até configurar os pré-requisitos.';
  } else {
    savedModeEl.textContent = 'Modo salvo: ' + savedLabel + '.';
  }

  const prereqEl = element('processing-prerequisites');
  if ((draftServerProcessing || savedServerProcessing) && missing.length > 0) {
    const names = missing.map((item) => item.label).join(' e ');
    prereqEl.replaceChildren('Para processar no servidor, configure ' + names + '. ');
    const links = missing.filter((item) => item.href);
    links.forEach((item, index) => {
      const a = document.createElement('a');
      a.href = item.href;
      a.textContent = item.linkText || item.label;
      if (index > 0) prereqEl.append(' · ');
      prereqEl.append(a);
    });
    prereqEl.hidden = false;
  } else {
    prereqEl.replaceChildren();
    prereqEl.hidden = true;
  }
}

function renderAdminView() {
  const access = resolveAdminAccess(currentState);
  const denied = element('admin-denied');
  const blocked = element('admin-vpn-blocked');
  const content = element('admin-content');
  if (access.effectiveAdmin) {
    denied.hidden = true;
    blocked.hidden = true;
    content.hidden = false;
  } else if (access.isAdminAccount) {
    denied.hidden = true;
    blocked.hidden = false;
    content.hidden = true;
  } else {
    denied.hidden = false;
    blocked.hidden = true;
    content.hidden = true;
  }
}

function clearAdminData() {
  adminAccounts = [];
  adminAccountsLoaded = false;
  loadingAdminAccounts = false;
  adminBusyIds.clear();
  element('admin-accounts').replaceChildren();
  element('admin-accounts-status').textContent = '';
  element('admin-feedback').textContent = '';
}

function handleAdminForbidden(message) {
  clearAdminData();
  if (currentState) {
    currentState = { ...currentState, admin: false, adminVpnAllowed: false };
  }
  element('admin-link').hidden = true;
  renderAdminView();
  const access = resolveAdminAccess(currentState);
  const text = message || (access.isAdminAccount
    ? 'Acesso administrativo indisponível fora da VPN autorizada.'
    : 'Acesso negado.');
  element('admin-blocked-feedback').textContent = access.isAdminAccount ? text : '';
  say(text);
}

function setAdminControlsDisabled(disabled) {
  element('email').disabled = disabled;
  element('add-account').disabled = disabled;
  element('admin-refresh').disabled = disabled;
}

function renderAdminAccounts(focusAccountId = null) {
  const list = element('admin-accounts');
  const statusEl = element('admin-accounts-status');
  if (loadingAdminAccounts) {
    statusEl.textContent = 'Carregando contas…';
    setAdminControlsDisabled(true);
    return;
  }
  setAdminControlsDisabled(false);
  if (!adminAccountsLoaded) {
    list.replaceChildren();
    return;
  }
  if (!adminAccounts.length) {
    statusEl.textContent = 'Nenhuma conta cadastrada.';
    list.replaceChildren();
    return;
  }
  statusEl.textContent = '';
  let buttonToFocus = null;
  list.replaceChildren(...adminAccounts.map((acc) => {
    const li = document.createElement('li');
    li.className = 'admin-account-item';
    const info = document.createElement('div');
    info.className = 'admin-account-info';
    const emailEl = document.createElement('span');
    emailEl.className = 'admin-account-email';
    emailEl.textContent = acc.email;
    const meta = document.createElement('div');
    meta.className = 'admin-account-meta';

    const idBadge = document.createElement('span');
    idBadge.className = 'account-badge';
    idBadge.textContent = 'ID ' + acc.id;
    meta.append(idBadge);

    if (acc.admin) {
      const adminBadge = document.createElement('span');
      adminBadge.className = 'account-badge account-badge--admin';
      adminBadge.textContent = 'Administrador';
      meta.append(adminBadge);
    }

    const proBadge = document.createElement('span');
    proBadge.className = 'account-badge' + (acc.pro ? ' account-badge--pro' : '');
    proBadge.textContent = acc.pro ? 'Pro habilitado' : 'Pro desabilitado';
    meta.append(proBadge);

    const modeBadge = document.createElement('span');
    modeBadge.className = 'account-badge';
    modeBadge.textContent = (acc.pro && acc.server_processing) ? 'Modo: Servidor' : 'Modo: Somente local';
    meta.append(modeBadge);

    info.append(emailEl, meta);

    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'switch-pro';
    toggle.setAttribute('role', 'switch');
    toggle.setAttribute('aria-checked', String(Boolean(acc.pro)));
    toggle.setAttribute('aria-label', 'Plano Pro de ' + acc.email);
    toggle.textContent = acc.pro ? 'Habilitado' : 'Desabilitado';
    toggle.disabled = adminBusyIds.has(acc.id);
    toggle.onclick = () => toggleAccountPro(acc, toggle);

    if (focusAccountId !== null && acc.id === focusAccountId) {
      buttonToFocus = toggle;
    }
    li.append(info, toggle);
    return li;
  }));
  if (buttonToFocus && typeof buttonToFocus.focus === 'function') buttonToFocus.focus();
}

async function loadAdminAccounts() {
  const access = resolveAdminAccess(currentState);
  if (!access.effectiveAdmin) return;
  loadingAdminAccounts = true;
  renderAdminAccounts();
  try {
    const data = await api('admin/accounts');
    adminAccounts = Array.isArray(data?.accounts) ? data.accounts : [];
    adminAccountsLoaded = true;
    loadingAdminAccounts = false;
    renderAdminAccounts();
  } catch (error) {
    loadingAdminAccounts = false;
    setAdminControlsDisabled(false);
    if (error.status === 403) {
      handleAdminForbidden(error.message);
      return;
    }
    element('admin-accounts-status').textContent = 'Não foi possível carregar as contas. Tente novamente.';
    say(error.message || 'Não foi possível carregar as contas.');
  }
}

async function toggleAccountPro(account, button) {
  const nextPro = !account.pro;
  adminBusyIds.add(account.id);
  button.disabled = true;
  element('admin-feedback').textContent = '';
  say('');
  try {
    const result = await api('admin/accounts/pro', { id: account.id, pro: nextPro });
    const updated = result?.account || (result?.id !== undefined ? { ...account, ...result } : { ...account, pro: nextPro });
    adminAccounts = adminAccounts.map((item) => (item.id === account.id ? { ...item, ...updated } : item));
    adminBusyIds.delete(account.id);
    renderAdminAccounts(account.id);
    const msg = updated.pro
      ? 'Plano Pro habilitado.'
      : 'Plano Pro desabilitado. Novas gravações dessa conta passam ao modo local.';
    element('admin-feedback').textContent = msg;
    say(msg);
    if (currentState && (currentState.id === account.id || currentState.email === account.email)) {
      await refresh().catch(() => {});
    }
  } catch (error) {
    adminBusyIds.delete(account.id);
    if (error.status === 403) {
      handleAdminForbidden(error.message);
      return;
    }
    button.disabled = false;
    if (typeof button.focus === 'function') button.focus();
    const msg = error.message || 'Não foi possível atualizar o plano Pro.';
    element('admin-feedback').textContent = msg;
    say(msg);
  }
}

const publicationDate = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
const publicationLinks = [
  ['MP3'],
  ['Transcrição', 'Transcrição TXT'],
  ['Resumo'],
  ['RSS'],
  ['Transcrições gerais'],
];

function renderProcessedSessions(state) {
  const recordings = Array.isArray(state.recordings) ? state.recordings : [];
  const published = Array.isArray(state.processedSessions)
    ? state.processedSessions.filter((item) => item && (!item.status || item.status === 'published'))
    : recordings.filter((item) => item?.publication?.status === 'published');
  const sessions = published.map((item) => {
    const session = item.publication ?? item;
    const timestamp = Date.parse(session.publishedAt);
    return { session, name: item.name, timestamp: Number.isFinite(timestamp) ? timestamp : -Infinity };
  }).sort((a, b) => b.timestamp - a.timestamp);

  const cards = sessions.map(({ session, name, timestamp }) => {
    const card = document.createElement('li');
    card.className = 'processed-session';
    const title = document.createElement('h3');
    title.textContent = session.title || session.winnerTitle || name || 'Sessão sem título';
    card.append(title);

    const meta = document.createElement('div');
    meta.className = 'processed-session-meta';
    if (session.campaign) {
      const campaign = document.createElement('span');
      campaign.className = 'processed-session-campaign';
      campaign.textContent = session.campaign;
      meta.append(campaign);
    }
    if (session.season != null && session.episode != null) {
      const code = document.createElement('span');
      code.textContent = 'S' + String(session.season).padStart(2, '0') + 'E' + String(session.episode).padStart(2, '0');
      meta.append(code);
    }
    if (Number.isFinite(timestamp)) {
      const date = document.createElement('time');
      date.dateTime = new Date(timestamp).toISOString();
      date.textContent = publicationDate.format(timestamp);
      meta.append(date);
    }
    if (meta.children.length) card.append(meta);

    const destination = document.createElement('p');
    destination.className = 'processed-session-destination';
    destination.textContent = session.destination ? 'Destino: ' + session.destination : 'Destino não informado';
    card.append(destination);

    const links = document.createElement('ul');
    links.className = 'processed-session-links';
    links.setAttribute('role', 'list');
    for (const [label, key = label] of publicationLinks) {
      const row = document.createElement('li');
      const url = session.links?.[key] ?? session.links?.[label];
      if (typeof url === 'string' && /^https?:\/\//i.test(url) && URL.canParse(url)) {
        const link = document.createElement('a');
        link.textContent = label;
        link.href = url;
        link.target = '_blank';
        link.rel = 'noopener';
        link.setAttribute('aria-label', label + ' (abre em nova aba)');
        row.append(link);
      } else {
        row.textContent = label + ' · Não disponível';
      }
      links.append(row);
    }
    card.append(links);
    return card;
  });
  element('processed-sessions-list').replaceChildren(...cards);
  element('processed-sessions-empty').hidden = cards.length > 0;
}

async function refreshStatus() {
  const request = ++statusRequest;
  const feedback = element('discord-bots-status');
  feedback.textContent = currentState ? 'Atualizando conexões…' : 'Carregando bots do Discord…';
  let state;
  try {
    state = await api('status');
  } catch (error) {
    if (request === statusRequest) {
      feedback.textContent = currentState
        ? 'Não foi possível atualizar as conexões. Exibindo os últimos dados carregados.'
        : 'Não foi possível carregar os bots do Discord.';
      element('refresh-discord-bots').textContent = 'Tentar novamente';
    }
    throw error;
  }
  if (request !== statusRequest) return;
  feedback.textContent = '';
  element('refresh-discord-bots').textContent = 'Atualizar conexões';
  for (const bot of state.discordBots ?? []) {
    const saved = savedDriveFolders.get(bot.slot);
    if (saved && request <= saved.lastPendingStatus) Object.assign(bot, saved.destination);
  }
  for (const [slot, saved] of savedDriveFolders) {
    if (request > saved.lastPendingStatus) savedDriveFolders.delete(slot);
  }
  currentState = state;
  const adminAccess = resolveAdminAccess(state);
  element('admin-link').hidden = !adminAccess.effectiveAdmin;
  if (!adminAccess.effectiveAdmin) clearAdminData();
  renderAdminView();
  applyStatusToProcessing(state);
  renderProcessingSection();
  if (adminAccess.effectiveAdmin && currentPage() === 'admin' && !adminAccountsLoaded && !loadingAdminAccounts) {
    void loadAdminAccounts();
  }
  element('account').title = state.email;
  element('account-email').textContent = state.email;
  element('account-initial').textContent = state.email[0]?.toUpperCase() || '';
  const picture = element('account-picture');
  if (state.picture) {
    if (picture.getAttribute('src') !== state.picture) picture.src = state.picture;
  } else {
    picture.removeAttribute('src');
    picture.hidden = true;
    element('account-initial').hidden = false;
  }
  element('discord-shared-review').hidden = state.sharedDiscordLinkInReview !== true;
  renderDiscordBots(state.discordBots ?? []);
  renderProcessedSessions(state);
  element('panel').hidden = false;
  element('login').hidden = true;
  return request;
}

async function refresh() {
  const request = await refreshStatus();
  if (request !== undefined) await refreshDevices(request);
}

async function refreshDevices(request) {
  const list = await api('devices');
  if (request !== statusRequest) return;
  element('devices').replaceChildren(...list.map((device) => {
    const li = document.createElement('li');
    li.textContent = device.name + (device.online ? ' · online' : ' · offline');
    const button = document.createElement('button');
    button.textContent = 'Revogar';
    button.onclick = async () => {
      button.disabled = true;
      try { await api('devices/revoke', { id: device.id }); await refresh(); }
      catch (error) { say(error.message); button.disabled = false; }
    };
    li.append(' ', button);
    return li;
  }));
}

function discordElement(tag, text) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  return node;
}

function discordField(label, field) {
  const wrapper = discordElement('label', label + ' ');
  wrapper.append(field);
  return wrapper;
}

function wireDiscordAction(button, action, { pending, success, failure, reload = true, confirm }) {
  let running = false;
  button.onclick = async () => {
    if (running || button.disabled) return;
    running = true;
    try {
      if (confirm && !await confirm()) return;
      button.disabled = true;
      say(pending);
      if (!await action()) {
        say('');
        return;
      }
      say(success);
      if (reload) await refresh().catch(() => {});
    } catch {
      say(failure);
    } finally {
      running = false;
      button.disabled = false;
      if (confirm && discordIsActive() && !element('panel').hidden && document.activeElement === document.body) {
        const listControl = discordCards.size ? 'refresh-discord-bots' : 'add-discord-bot';
        (button.isConnected ? button : element(listControl)).focus();
      }
    }
  };
}

function discordButton(label, action, options) {
  const button = discordElement('button', label);
  button.type = 'button';
  wireDiscordAction(button, action, options);
  return button;
}

function confirmDiscordAction(title, text, action) {
  const dialog = element('discord-confirm');
  dialog.returnValue = '';
  element('discord-confirm-title').textContent = title;
  element('discord-confirm-text').textContent = text;
  element('discord-confirm-action').textContent = action;
  return new Promise((resolve) => {
    dialog.onclose = () => resolve(dialog.returnValue === 'confirm');
    dialog.showModal();
  });
}

let discordViewVersion = 0;
let activeConnector = 'google';
let discordCards = new Map();
const discordIsActive = () => currentPage() === 'connectors' && activeConnector === 'discord';

function googleAccounts(state) {
  return [...(state?.primaryGoogle ? [state.primaryGoogle] : []), ...(state?.google || [])];
}

function updateDriveAccount(bot, label) {
  const identity = bot.recordingDriveAccount || (bot.folderId ? 'server-google-primary' : '');
  const account = googleAccounts(connectorState).find((item) => item.id === identity);
  label.textContent = 'Conta Google: ' + (account?.email || account?.label || identity || 'Nenhuma conta selecionada.');
}

function updateDriveLink(link, id) {
  link.hidden = !id;
  if (id) link.href = 'https://drive.google.com/drive/folders/' + encodeURIComponent(id);
  else link.removeAttribute('href');
}

function showDiscordFolderPaths() {
  discordViewVersion++;
  for (const card of discordCards.values()) void showDiscordFolderPath(card);
}

async function showDiscordFolderPath(card) {
  const { bot, folder } = card;
  if (!bot.folderId || !discordIsActive()) return;
  const version = discordViewVersion;
  const request = ++card.folderRequest;
  const fallback = 'Pasta: ' + (bot.folderName || bot.folderId);
  const isCurrent = () => version === discordViewVersion && request === card.folderRequest && discordIsActive();
  folder.textContent = fallback;
  try {
    const result = await api('recording-folder?' + new URLSearchParams({ slot: bot.slot }));
    if (isCurrent() && result.id === bot.folderId && result.path?.length) {
      folder.textContent = 'Pasta: ' + result.path.join(' / ');
    }
  } catch {
    if (isCurrent()) folder.textContent = fallback + ' · caminho indisponível';
  }
}

function recordingStatus(item) {
  if (item.state === 'recording') return 'Gravação em andamento';
  if (item.lastError || item.error || item.processing?.status === 'failed' || item.publication?.status === 'failed') {
    return item.failure?.reason || 'Falha no envio ou processamento';
  }
  if (item.processing?.status === 'processing' || item.publication?.status === 'publishing') return 'Processando';
  if (item.processing?.status === 'campaign') return 'Aguardando a escolha da mesa no Discord';
  if (item.state === 'empty' || item.processing?.status === 'skipped') return 'Sem áudio para processar';
  return item.state === 'queued' && item.processingMode !== 'server' ? 'Aguardando envio' : 'Aguardando processamento';
}

function renderBotRecordings(bot, list) {
  list.append(discordElement('h4', 'Gravações não processadas'));
  const pending = (currentState.recordings ?? []).filter((item) =>
    (item.botSlot || 'primary') === bot.slot && item.publication?.status !== 'published');
  if (!pending.length) {
    list.append(discordElement('p', 'Nenhuma gravação pendente para este bot.'));
    return;
  }
  const recordings = discordElement('ul');
  for (const item of pending) {
    const row = discordElement('li');
    row.append(discordElement('strong', item.name || item.id || 'Gravação'), discordElement('p', recordingStatus(item)));
    if (item.channelId) row.append(discordElement('p', 'Canal: ' + (item.channelName || item.channelId)));
    if (item.startedAt && Number.isFinite(Date.parse(item.startedAt))) {
      const time = discordElement('time', new Date(item.startedAt).toLocaleString('pt-BR'));
      time.dateTime = item.startedAt;
      const started = discordElement('p', 'Início: ');
      started.append(time);
      row.append(started);
    }
    const error = item.lastError || item.error || item.processing?.error;
    if (error) row.append(discordElement('p', 'Falha: ' + error));
    if (item.note) row.append(discordElement('p', item.note));
    if (item.state === 'recording') row.append(discordButton('Encerrar gravação',
      () => api('recordings/stop', { channelId: item.channelId }), {
        pending: 'Encerrando gravação…', success: 'Gravação encerrada.',
        failure: 'Não foi possível encerrar a gravação. Tente novamente.',
      }));
    recordings.append(row);
  }
  list.append(recordings);
}

function renderGuild(bot, guild, previousDetails) {
  const group = discordElement('details');
  group.className = 'discord-guild';
  const title = guild.name === guild.id ? guild.id : guild.name + ' · ' + guild.id;
  group.open = previousDetails?.open ?? false;
  const savedRules = guild.rules ?? [];
  const summary = discordElement('summary', title);
  if (guild.ownLink) summary.append(discordElement('span', savedRules.length === 1 ? '1 regra' : savedRules.length + ' regras'));
  group.append(summary);
  if (!guild.ownLink) {
    group.append(discordElement('p', guild.linked
      ? 'Vinculado a outra conta PIA. Este servidor não pode ser editado por esta conta.'
      : 'Execute /bless usando este bot para vincular o servidor.'));
    return group;
  }

  if (!guild.present) group.append(discordElement('p', bot.connected
    ? 'O bot não aparece neste servidor no Discord.' : 'Aguardando conexão para verificar este servidor.'));
  const channel = discordElement('input');
  channel.inputMode = 'numeric';
  channel.value = guild.defaultChannelId || '';
  channel.readOnly = !guild.present;
  const config = { slot: bot.slot, guildId: guild.id };
  group.append(discordField('ID do canal padrão', channel), discordElement('p', 'Informe o ID do canal de texto deste servidor.'));
  if (guild.present) group.append(discordButton('Salvar canal',
    () => api('discord/guild', { ...config, defaultChannelId: channel.value.trim() }), {
      pending: 'Salvando canal…', success: 'Canal salvo.',
      failure: 'Não foi possível salvar o canal. Confira o ID e tente novamente.',
    }));
  if (guild.present && guild.defaultChannelId) group.append(discordButton('Enviar mensagem de teste', () => {
    if (window.confirm('Enviar uma mensagem de teste pelo bot ' + bot.name + '?')) return api('discord/guild/test', config);
  }, {
    pending: 'Enviando mensagem de teste…', success: 'Mensagem de teste enviada.',
    failure: 'Não foi possível enviar a mensagem de teste. Confira o canal e as permissões do bot.',
    reload: false,
  }));

  group.append(discordElement('h5', 'Regras de gravação'));
  if (savedRules.length) {
    const ruleList = discordElement('ul');
    for (const rule of savedRules) {
      const start = 'Mínimo de participantes humanos: ' + rule.minPeople;
      const users = rule.triggerUsers?.length ? ' · Usuários: ' + rule.triggerUsers.join(', ') : '';
      const roles = rule.triggerRoles?.length ? ' · Cargos: ' + rule.triggerRoles.join(', ') : '';
      const end = 'Sala vazia por ' + (rule.emptySeconds ?? 30) + ' s, só um participante por 2 min ou 10 min de silêncio.';
      const item = discordElement('li', 'Sala ' + rule.channelId + ' · Avisos no canal ' + rule.noticeChannelId);
      item.append(discordElement('p', start + users + roles), discordElement('p', end));
      ruleList.append(item);
    }
    group.append(ruleList);
  } else group.append(discordElement('p', 'Nenhuma regra de gravação configurada para este servidor.'));

  const rules = discordElement('textarea');
  rules.rows = 8;
  rules.spellcheck = false;
  const savedJson = JSON.stringify(savedRules, null, 2);
  rules.value = savedJson;
  rules.readOnly = !guild.present;
  const error = discordElement('p');
  error.className = 'field-error';
  error.id = 'discord-rules-error-' + bot.slot + '-' + guild.id;
  error.setAttribute('role', 'status');
  rules.setAttribute('aria-describedby', error.id);
  const showError = (message) => {
    error.textContent = message;
    rules.setAttribute('aria-invalid', String(Boolean(message)));
  };
  rules.addEventListener('input', () => showError(''));
  group.append(discordElement('p', 'A gravação começa ao atingir o mínimo de pessoas. Se houver usuários ou cargos gatilho, pelo menos uma pessoa humana correspondente também precisa estar na sala. Bots não são contados.'),
    discordField('Regras de gravação em JSON', rules), error);
  if (guild.present) {
    const example = discordElement('button', 'Inserir exemplo');
    example.type = 'button';
    example.onclick = async () => {
      if (rules.value !== savedJson && !await confirmDiscordAction('Substituir conteúdo?',
        'O exemplo substituirá o conteúdo editado.', 'Substituir conteúdo')) return;
      rules.value = JSON.stringify([{
        guildId: guild.id, channelId: '', noticeChannelId: channel.value.trim(),
        minPeople: 2, triggerUsers: [], triggerRoles: [], emptySeconds: 30,
      }], null, 2);
      showError('');
      say('Exemplo inserido. Preencha o JSON com IDs válidos antes de salvar.');
      rules.focus();
    };
    group.append(example, discordButton('Salvar regras', async () => {
      showError('');
      try {
        const values = parseGuildRules(rules.value, guild.id);
        return await api('discord/guild', { ...config, rules: values });
      } catch (failure) {
        if (failure.status && failure.status !== 400) throw failure;
        showError(failure.status ? 'Não foi possível salvar as regras. Confira os campos e tente novamente.' : failure.message);
        rules.focus();
        return null;
      }
    }, {
      pending: 'Salvando regras de gravação…', success: 'Regras de gravação salvas.',
      failure: 'Não foi possível salvar as regras. Confira os campos e tente novamente.',
    }));
  }
  return group;
}

function parseGuildRules(value, guildId) {
  let rules;
  try { rules = JSON.parse(value); }
  catch { throw new Error('Corrija o JSON das regras de gravação.'); }
  if (!Array.isArray(rules) || rules.length > 40) throw new Error('Informe até 40 regras em uma lista JSON.');
  const snowflake = (id) => typeof id === 'string' && /^[0-9]{17,20}$/.test(id);
  const channels = new Set();
  for (const rule of rules) {
    if (rule?.guildId !== guildId || !snowflake(rule.channelId) || !snowflake(rule.noticeChannelId)) {
      throw new Error('Informe IDs válidos e sem duplicatas.');
    }
    for (const ids of [rule.triggerUsers ?? [], rule.triggerRoles ?? []]) {
      if (!Array.isArray(ids) || ids.length > 99 || !ids.every(snowflake) || new Set(ids).size !== ids.length) {
        throw new Error('Informe IDs válidos e sem duplicatas.');
      }
    }
    if (!Number.isInteger(rule.minPeople) || rule.minPeople < 1 || rule.minPeople > 99) {
      throw new Error('O mínimo deve ser de 1 a 99 pessoas.');
    }
    const emptySeconds = rule.emptySeconds ?? 30;
    if (!Number.isInteger(emptySeconds) || emptySeconds < 5 || emptySeconds > 1800) {
      throw new Error('O tempo de sala vazia deve ser de 5 a 1800 segundos.');
    }
    if (channels.has(rule.channelId)) throw new Error('Configure apenas uma regra por sala.');
    channels.add(rule.channelId);
  }
  return rules.map((rule) => ({ ...rule, triggerUsers: rule.triggerUsers ?? [], triggerRoles: rule.triggerRoles ?? [], emptySeconds: rule.emptySeconds ?? 30 }));
}

function renderDiscordBots(bots) {
  const previous = discordCards;
  for (const { secret } of previous.values()) secret.hide();
  discordCards = new Map();
  const cards = bots.map((bot) => {
    const card = discordElement('fieldset');
    card.className = 'discord-bot';
    const columns = discordElement('div');
    columns.className = 'discord-bot-columns';
    const settings = discordElement('div');
    const servers = discordElement('div');
    card.append(discordElement('legend', bot.name), columns);
    columns.append(settings, servers);
    const status = bot.error ? 'Erro de conexão' : bot.connected ? 'Conectado ao Discord' : 'Aguardando conexão com o Discord';
    settings.append(discordElement('p', status));
    if (bot.error) settings.append(discordElement('p', bot.error), discordRefreshButton());
    if (bot.inviteUrl) {
      const invite = discordElement('a', 'Adicionar a um servidor no Discord');
      invite.href = bot.inviteUrl;
      invite.target = '_blank';
      invite.rel = 'noopener';
      settings.append(invite);
    }

    const name = discordElement('input');
    name.maxLength = 80;
    name.value = bot.name;
    const token = discordElement('input');
    token.type = 'password';
    token.autocomplete = 'new-password';
    const toggle = discordElement('button');
    toggle.type = 'button';
    toggle.append(element('icon-eye-template').content.cloneNode(true));
    const tokenStatus = discordElement('p');
    tokenStatus.className = 'secret-feedback';
    tokenStatus.setAttribute('role', 'status');
    const secret = secretField(token, toggle, 'token do bot', async () =>
      (await api('connectors/bot-credential', { provider: 'discord', slot: bot.slot })).token,
    { isActive: discordIsActive, status: tokenStatus });
    secret.configured(true);
    const tokenField = discordElement('div');
    tokenField.className = 'secret-field';
    tokenField.append(discordField('Token do bot', token), toggle);
    settings.append(discordField('Nome', name), tokenField, tokenStatus,
      discordButton('Salvar bot', async () => {
        const result = await api('discord', { slot: bot.slot, name: name.value.trim(), token: secret.edited().trim() });
        secret.reset();
        secret.configured(true);
        return result;
      }, {
        pending: 'Salvando bot…', success: 'Bot salvo.',
        failure: 'Não foi possível salvar o bot. Confira os dados e tente novamente.',
      }),
      discordButton('Remover bot', () => api('discord', { slot: bot.slot, remove: true }), {
        pending: 'Removendo bot…', success: 'Bot removido.',
        failure: 'Não foi possível remover o bot. Tente novamente.',
        confirm: () => confirmDiscordAction('Remover ' + bot.name + '?', 'As configurações deste bot serão removidas.', 'Remover bot'),
      }));
    settings.append(discordElement('p', 'Para vincular um servidor a este bot, use /bless no Discord.'));

    const account = discordElement('p');
    updateDriveAccount(bot, account);
    const folder = discordElement('p', bot.folderId ? 'Pasta: ' + (bot.folderName || bot.folderId) : 'Nenhuma pasta selecionada.');
    const chooseFolder = discordElement('button', 'Escolher pasta de gravações');
    chooseFolder.type = 'button';
    chooseFolder.onclick = () => openDrivePicker(bot);
    const link = discordElement('a', 'Abrir pasta de gravações');
    link.target = '_blank';
    link.rel = 'noopener';
    updateDriveLink(link, bot.folderId);
    settings.append(discordElement('h4', 'Pasta de gravações'), account, folder, chooseFolder, link);
    renderBotRecordings(bot, settings);

    servers.append(discordElement('h4', 'Servidores vinculados'));
    if (bot.reviewPending === true) {
      const review = discordElement('p');
      review.id = 'discord-link-review-' + bot.slot;
      review.className = 'status-warning';
      review.setAttribute('role', 'note');
      review.append(discordElement('strong', 'Vínculo antigo inativo, aguardando revisão.'),
        ' Para recuperar o canal, os cargos e as regras, execute um novo ', discordElement('code', '/bless'),
        ' no mesmo servidor com o bot escolhido e confirme na conta PIA originalmente vinculada.');
      card.setAttribute('aria-describedby', review.id);
      servers.append(review);
    }
    const guilds = new Map();
    if (!bot.guilds?.length) servers.append(discordElement('p', 'Nenhum servidor vinculado a este bot. Use /bless no servidor do Discord.'));
    for (const guild of bot.guilds ?? []) {
      const group = renderGuild(bot, guild, previous.get(bot.slot)?.guilds.get(guild.id));
      guilds.set(guild.id, group);
      servers.append(group);
    }
    discordCards.set(bot.slot, { bot, account, folder, link, guilds, secret, folderRequest: 0 });
    return card;
  });
  element('discord-bots').replaceChildren(...(cards.length ? cards : [discordElement('p', 'Nenhum bot cadastrado. Adicione um bot para começar.')]));
  if (discordIsActive()) showDiscordFolderPaths();
}

async function refreshDiscordConnections(event) {
  const button = event.currentTarget;
  button.disabled = true;
  try { await refresh(); }
  catch { /* O estado da lista é exibido por refresh. */ }
  finally { button.disabled = false; }
}

function discordRefreshButton() {
  const button = discordElement('button', 'Atualizar conexões');
  button.type = 'button';
  button.onclick = refreshDiscordConnections;
  return button;
}

element('refresh-discord-bots').onclick = refreshDiscordConnections;
wireDiscordAction(element('add-discord-bot'), async () => {
  await api('discord', { slot: 'new', name: input('discord-new-name'), token: input('discord-new-token') });
  element('discord-new-name').value = '';
  newDiscordSecret.reset();
  return true;
}, {
  pending: 'Adicionando bot…', success: 'Bot adicionado.',
  failure: 'Não foi possível adicionar o bot. Confira os dados e tente novamente.',
});
let activeDriveBot = null;
let drivePath = [];
let drivePage = null;
let driveRequest = 0;
const savingDriveSlots = new Set();
const drivePicker = element('drive-picker');
const rootFolder = { id: 'root', name: 'Meu Drive' };

function setDriveFolderActions(page) {
  element('drive-select').disabled = !page?.current.writable;
  element('drive-create').disabled = !(page?.current.writable || page?.current.canCreate);
  element('drive-more').hidden = !page?.cursor;
}

function closeDrivePicker() {
  activeDriveBot = null;
  driveRequest++;
  drivePage = null;
  if (drivePicker.open) drivePicker.close();
}

function driveRequestIsCurrent(version) {
  return version === driveRequest && activeDriveBot && drivePicker.open && discordIsActive();
}

async function showDriveFolders(path, cursor) {
  if (!activeDriveBot || !drivePicker.open || savingDriveSlots.has(activeDriveBot.slot) || !discordIsActive()) return;
  const version = ++driveRequest;
  const feedback = element('drive-picker-feedback');
  const list = element('drive-folders');
  const identity = element('drive-account').value;
  const previousPage = drivePage;
  drivePath = path;
  drivePage = null;
  setDriveFolderActions(null);
  if (!cursor) list.replaceChildren();
  element('drive-path').replaceChildren(...path.map((folder, index) => {
    const button = document.createElement('button');
    button.textContent = folder.name;
    button.onclick = () => showDriveFolders(path.slice(0, index + 1));
    return button;
  }));
  feedback.textContent = 'Carregando contas e pastas…';
  try {
    const result = await api('recording-folders', { identity, folder: path.at(-1).id, cursor });
    if (!driveRequestIsCurrent(version)) return;
    drivePage = result;
    for (const folder of result.folders) {
      const item = document.createElement('li');
      const button = document.createElement('button');
      button.textContent = folder.name;
      button.onclick = () => showDriveFolders([...path, folder]);
      item.append(button);
      list.append(item);
    }
    setDriveFolderActions(result);
    feedback.textContent = !list.children.length ? 'Nenhuma pasta encontrada.' : '';
  } catch {
    if (!driveRequestIsCurrent(version)) return;
    if (cursor) drivePage = previousPage;
    setDriveFolderActions(drivePage);
    feedback.textContent = 'Não foi possível carregar as pastas. Tente novamente.';
  }
}

async function openDrivePicker(bot) {
  if (!discordIsActive()) return;
  if (savingDriveSlots.has(bot.slot)) {
    say('Salvando pasta de gravações…');
    return;
  }
  activeDriveBot = bot;
  const version = ++driveRequest;
  const select = element('drive-account');
  const feedback = element('drive-picker-feedback');
  drivePage = null;
  setDriveFolderActions(null);
  element('drive-picker-title').textContent = 'Escolher pasta de gravações — ' + bot.name;
  element('drive-path').replaceChildren();
  element('drive-folders').replaceChildren();
  element('drive-new-folder').value = '';
  select.replaceChildren();
  select.disabled = true;
  feedback.textContent = 'Carregando contas e pastas…';
  if (!drivePicker.open) drivePicker.showModal();
  let accounts;
  try {
    accounts = googleAccounts(await api('connectors'));
  } catch {
    if (driveRequestIsCurrent(version)) feedback.textContent = 'Não foi possível carregar as pastas. Tente novamente.';
    return;
  }
  if (!driveRequestIsCurrent(version)) return;
  if (!accounts.length) {
    feedback.textContent = 'Nenhuma conta Google autorizada. Conecte uma conta em Conectores / Google.';
    return;
  }
  select.replaceChildren(...accounts.map((account) =>
    new Option(account.email || account.label || account.id, account.id)));
  const preferred = bot.recordingDriveAccount || 'server-google-primary';
  select.value = accounts.some((account) => account.id === preferred) ? preferred : accounts[0].id;
  select.disabled = false;
  await showDriveFolders([rootFolder]);
}
element('drive-account').onchange = () => showDriveFolders([rootFolder]);
element('drive-close').onclick = closeDrivePicker;
element('drive-google-settings').onclick = () => {
  closeDrivePicker();
  selectConnector('google');
};
drivePicker.oncancel = (event) => {
  event.preventDefault();
  closeDrivePicker();
};
element('drive-more').onclick = () => {
  if (drivePage?.cursor) return showDriveFolders(drivePath, drivePage.cursor);
};
async function saveDriveFolder(name) {
  if (!activeDriveBot || !drivePicker.open || savingDriveSlots.has(activeDriveBot.slot) || !discordIsActive()) return;
  const current = drivePage?.current;
  if (!(current?.writable || (name && current?.canCreate))) return;
  const version = driveRequest;
  const slot = activeDriveBot.slot;
  const select = element('drive-account');
  const identity = select.value;
  const feedback = element('drive-picker-feedback');
  savingDriveSlots.add(slot);
  select.disabled = true;
  setDriveFolderActions(null);
  feedback.textContent = 'Salvando pasta de gravações…';
  let result;
  try {
    result = await api('recording-folder', { slot, identity, folder: current.id, name });
  } catch {
    if (driveRequestIsCurrent(version)) {
      select.disabled = false;
      setDriveFolderActions(drivePage);
      feedback.textContent = 'Não foi possível salvar a pasta de gravações. Tente novamente.';
    }
    return;
  } finally {
    savingDriveSlots.delete(slot);
  }
  const destination = { folderId: result.id, folderName: result.name, recordingDriveAccount: result.driveAccount || identity };
  savedDriveFolders.set(slot, { lastPendingStatus: statusRequest, destination });
  const card = discordCards.get(slot);
  if (card) {
    Object.assign(card.bot, destination);
    updateDriveAccount(card.bot, card.account);
    updateDriveLink(card.link, result.id);
    card.folder.textContent = 'Pasta: ' + (result.name || result.id);
    void showDiscordFolderPath(card);
  }
  if (driveRequestIsCurrent(version)) {
    closeDrivePicker();
    say('Pasta de gravações atualizada.');
  }
}
element('drive-select').onclick = () => saveDriveFolder();
element('drive-create').onclick = () => {
  const name = element('drive-new-folder').value.trim();
  if (!name) {
    element('drive-picker-feedback').textContent = 'Informe o nome da nova pasta.';
    return;
  }
  return saveDriveFolder(name);
};

on('prepare-device-drive', async () => {
  await api('drive/folder', {});
  say('Pasta para arquivos dos computadores preparada.');
});
element('refresh').onclick = async () => {
  const button = element('refresh');
  if (button.getAttribute('aria-disabled') === 'true') return;
  button.setAttribute('aria-disabled', 'true');
  const status = element('processed-sessions-status');
  button.textContent = 'Atualizar';
  status.textContent = 'Carregando sessões processadas…';
  try {
    await refreshStatus();
    status.textContent = '';
  } catch (error) {
    if (error.status === 401) {
      location.reload();
      return;
    }
    status.textContent = 'Não foi possível atualizar. Exibindo os últimos dados carregados.';
    button.textContent = 'Tentar novamente';
  } finally {
    button.removeAttribute('aria-disabled');
  }
};
element('mcp-expiration').onchange = (event) => {
  element('mcp-custom-expiration').hidden = event.target.value !== 'custom';
};
on('mcp', async () => {
  const duration = element('mcp-expiration').value;
  const custom = element('mcp-days');
  if (duration === 'custom' && !custom.reportValidity()) return;
  const expiresInDays = duration === 'never' ? null : Number(duration === 'custom' ? custom.value : duration);
  const issued = await api('mcp/token', { expiresInDays });
  element('token').textContent = issued.token;
  element('mcp-issued-expiration').textContent = issued.expiresAt ?
    'Válido até ' + new Date(issued.expiresAt).toLocaleString() : 'Sem expiração.';
});
on('mcp-revoke', async () => {
  await api('mcp/revoke', {});
  element('token').textContent = '';
  element('mcp-issued-expiration').textContent = '';
  say('Tokens MCP revogados.');
});
on('logout', async () => { await api('logout', {}); location.reload(); });
function setEmailFieldError(message) {
  const emailInput = element('email');
  const errorEl = element('admin-email-error');
  if (message) {
    emailInput.setAttribute('aria-invalid', 'true');
    errorEl.textContent = message;
    errorEl.hidden = false;
    if (typeof emailInput.focus === 'function') emailInput.focus();
  } else {
    emailInput.setAttribute('aria-invalid', 'false');
    errorEl.textContent = '';
    errorEl.hidden = true;
  }
}

async function submitAddAccount(event) {
  if (event) event.preventDefault();
  const emailInput = element('email');
  const addBtn = element('add-account');
  const raw = emailInput.value.trim();
  element('admin-feedback').textContent = '';
  say('');
  if (!isValidEmail(raw)) {
    setEmailFieldError('Informe um e-mail válido.');
    return;
  }
  setEmailFieldError('');
  addBtn.disabled = true;
  try {
    await api('admin/accounts', { email: raw });
    emailInput.value = '';
    element('admin-feedback').textContent = 'Conta autorizada.';
    say('Conta autorizada.');
    await loadAdminAccounts();
  } catch (error) {
    if (error.status === 403) {
      handleAdminForbidden(error.message);
      return;
    }
    setEmailFieldError(error.message || 'Não foi possível autorizar a conta.');
    element('admin-feedback').textContent = error.message || 'Não foi possível autorizar a conta.';
    say(error.message || 'Não foi possível autorizar a conta.');
  } finally {
    if (resolveAdminAccess(currentState).effectiveAdmin && !loadingAdminAccounts) {
      addBtn.disabled = false;
    }
  }
}

async function saveProcessingMode() {
  if (savingProcessingMode || !isProcessingDirty()) return;
  const desired = Boolean(draftServerProcessing);
  savingProcessingMode = true;
  element('processing-feedback').textContent = '';
  say('');
  renderProcessingSection();
  try {
    const result = await api('recordings/processing-mode', { server_processing: desired });
    const resultPro = result?.pro === undefined ? true : Boolean(result.pro);
    if (!resultPro) {
      savedPro = false;
      savedServerProcessing = false;
      draftServerProcessing = false;
      planChangedNotice = 'Seu plano mudou. Novas gravações serão processadas somente localmente.';
      if (currentState) currentState = { ...currentState, pro: false, server_processing: false };
      say(planChangedNotice);
    } else {
      savedPro = true;
      savedServerProcessing = result?.server_processing === undefined ? desired : Boolean(result.server_processing);
      draftServerProcessing = savedServerProcessing;
      planChangedNotice = '';
      if (currentState) {
        currentState = {
          ...currentState,
          pro: true,
          server_processing: savedServerProcessing,
          ...(result?.missingPrerequisites !== undefined ? { missingPrerequisites: result.missingPrerequisites } : {}),
          ...(result?.serverProcessingEligible !== undefined ? { serverProcessingEligible: result.serverProcessingEligible } : {}),
        };
      }
      element('processing-feedback').textContent = 'Modo de processamento salvo.';
      say('Modo de processamento salvo.');
    }
  } catch (error) {
    if (error.status === 403) {
      savedPro = false;
      savedServerProcessing = false;
      draftServerProcessing = false;
      planChangedNotice = 'Seu plano mudou. Novas gravações serão processadas somente localmente.';
      if (currentState) currentState = { ...currentState, pro: false, server_processing: false };
      element('processing-feedback').textContent = '';
      say(planChangedNotice);
    } else {
      const msg = error.message || 'Não foi possível salvar o modo.';
      element('processing-feedback').textContent = msg;
      say(msg);
      const saveBtn = element('save-processing-mode');
      if (typeof saveBtn.focus === 'function') saveBtn.focus();
    }
  } finally {
    savingProcessingMode = false;
    renderProcessingSection();
  }
}

element('admin-add-form').onsubmit = submitAddAccount;
element('admin-refresh').onclick = () => { void loadAdminAccounts(); };
element('admin-retry').onclick = async () => {
  const retryBtn = element('admin-retry');
  retryBtn.disabled = true;
  element('admin-blocked-feedback').textContent = '';
  try {
    await refresh();
    const access = resolveAdminAccess(currentState);
    if (access.effectiveAdmin) {
      await loadAdminAccounts();
    } else if (access.isAdminAccount) {
      element('admin-blocked-feedback').textContent = 'Acesso ainda indisponível fora da VPN autorizada.';
    }
  } catch (error) {
    element('admin-blocked-feedback').textContent = error.message || 'Não foi possível verificar o acesso.';
  } finally {
    retryBtn.disabled = false;
  }
};
element('processing-mode-local').onchange = () => {
  if (!element('processing-mode-local').checked) return;
  draftServerProcessing = false;
  element('processing-feedback').textContent = '';
  renderProcessingSection();
};
element('processing-mode-server').onchange = () => {
  if (!element('processing-mode-server').checked) return;
  draftServerProcessing = true;
  element('processing-feedback').textContent = '';
  renderProcessingSection();
};
element('save-processing-mode').onclick = () => { void saveProcessingMode(); };

async function initUi() {
  const startup = element('recordings-startup');
  const retry = element('recordings-startup-retry');
  const status = element('recordings-startup-status');
  const showRecordingsStartup = currentPage() === 'recordings';
  if (showRecordingsStartup) {
    startup.hidden = false;
    status.textContent = 'Carregando sessões processadas…';
  }
  let request;
  try {
    request = await refreshStatus();
  } catch (error) {
    if (showRecordingsStartup && error.status !== 401) {
      status.textContent = 'Não foi possível carregar as sessões processadas.';
      retry.hidden = false;
      return;
    }
    startup.hidden = true;
    if (error.status !== 401 && location.hash === '#connectors/discord') {
      element('panel').hidden = false;
      element('login').hidden = true;
      navigate();
      return;
    }
    element('login').hidden = false;
    const health = await fetch('/health').then((r) => r.json()).catch(() => null);
    if (!health?.googleLogin) say('O login Google aguarda a configuração do servidor.');
    return;
  }
  const retryFocused = document.activeElement === retry;
  startup.hidden = true;
  navigate();
  if (retryFocused && currentPage() === 'recordings') element('refresh').focus();
  if (request !== undefined) await refreshDevices(request).catch((error) => say(error.message));
}
element('recordings-startup-retry').onclick = async () => {
  const retry = element('recordings-startup-retry');
  if (retry.getAttribute('aria-disabled') === 'true') return;
  retry.setAttribute('aria-disabled', 'true');
  try { await initUi(); }
  finally { retry.removeAttribute('aria-disabled'); }
};
let connectorState;
const input = (id) => element(id).value;

let storageVersion = 0;

function secretField(field, toggle, label, load, { showWhenEditing = false, isActive = () => true, status } = {}) {
  let revealed = '';
  let version = 0;
  let hasSecret = false;
  let loading = false;

  function visibility(visible) {
    const title = (visible ? 'Ocultar ' : 'Mostrar ') + label;
    toggle.setAttribute('aria-pressed', String(visible));
    toggle.setAttribute('aria-label', title);
    toggle.title = title;
    field.type = visible ? 'text' : 'password';
  }

  function setLoading(value) {
    loading = value;
    // O botão permanece focável enquanto novas ativações são bloqueadas.
    if (loading) toggle.setAttribute('aria-disabled', 'true');
    else toggle.removeAttribute('aria-disabled');
  }

  function hide() {
    version++;
    setLoading(false);
    if (status) status.textContent = '';
    if (field.value === revealed) field.value = '';
    revealed = '';
    visibility(false);
  }

  function updateToggle() {
    toggle.hidden = Boolean(load && !hasSecret && !(showWhenEditing && field.value));
  }

  visibility(false);
  updateToggle();

  toggle.onclick = async () => {
    if (!isActive() || loading) return;
    if (field.type === 'text') {
      hide();
      updateToggle();
      return;
    }
    if (field.value || !load) return visibility(true);
    if (!hasSecret) return;
    const request = ++version;
    setLoading(true);
    if (status) status.textContent = 'Carregando token…';
    try {
      const secret = await load();
      if (request !== version || !isActive() || field.value) return;
      if (!secret) {
        if (status) status.textContent = 'Não foi possível mostrar o token. Tente novamente.';
        return;
      }
      field.value = revealed = secret;
      visibility(true);
      if (status) status.textContent = '';
    } catch (error) {
      if (request === version && isActive()) {
        if (status) status.textContent = 'Não foi possível mostrar o token. Tente novamente.';
        else say(error.message);
      }
    } finally {
      if (request === version) setLoading(false);
    }
  };
  field.addEventListener('input', () => {
    if (status) status.textContent = '';
    if (loading) {
      version++;
      setLoading(false);
    }
    if (!hasSecret && showWhenEditing && !field.value) visibility(false);
    updateToggle();
  });

  return {
    hide,
    configured(value) {
      hasSecret = value;
      field.placeholder = value ? '********' : '';
      updateToggle();
    },
    reset() { hide(); field.value = ''; this.configured(false); },
    edited() { return field.value === revealed ? '' : field.value; },
  };
}

const storageSecret = secretField(element('storage-secret'), element('storage-reveal'), 'Secret Key', async () =>
  (await api('connectors/storage-credential', { id: input('storage-account'), reveal: true })).secretKey);
const tavernsSecret = secretField(element('taverns-token'), element('taverns-reveal'), 'token do bot', async () =>
  (await api('connectors/bot-credential', { provider: 'taverns' })).token,
{ showWhenEditing: true, status: element('taverns-token-status'),
  isActive: () => currentPage() === 'connectors' && activeConnector === 'taverns' });
const newDiscordSecret = secretField(element('discord-new-token'), element('discord-new-token-reveal'),
  'token do bot', undefined, { isActive: discordIsActive });

async function storageFields() {
  const version = ++storageVersion;
  storageSecret.reset();
  const access = element('storage-access');
  const id = input('storage-account');
  const account = connectorState.objectStorage.find((item) => item.id === id);
  for (const [field, value] of Object.entries({
    name: account?.name, type: account?.provider || 's3', endpoint: account?.endpoint,
    public: account?.public_url, bucket: account?.bucket, region: account?.region,
    color: account?.color || '#9b7aff', access: '',
  })) element('storage-' + field).value = value || '';
  element('storage-default').checked = Boolean(id && id === connectorState.storageDefault);
  element('storage-remove').hidden = !id;
  if (!id) return;
  const data = await api('connectors/storage-credential', { id });
  if (version !== storageVersion) return;
  if (!access.value) access.value = data.accessKey;
  storageSecret.configured(data.hasSecret);
}

const TAVERNS_DESTINATION_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function setTavernsDestinationError(message = '') {
  const inputEl = element('taverns-destination');
  const errorEl = element('taverns-destination-error');
  if (message) {
    errorEl.textContent = message;
    errorEl.hidden = false;
    inputEl.setAttribute('aria-invalid', 'true');
  } else {
    errorEl.textContent = '';
    errorEl.hidden = true;
    inputEl.removeAttribute('aria-invalid');
  }
}

function updateTavernsDirtyState() {
  const dirtyEl = element('taverns-destination-dirty');
  const saved = connectorState?.taverns?.destination || '';
  const current = element('taverns-destination').value.trim();
  if (connectorState?.taverns && current !== saved) {
    dirtyEl.textContent = saved
      ? `Alteração não salva. Destino salvo: ${saved}`
      : 'Alteração não salva. Nenhum destino salvo.';
    dirtyEl.hidden = false;
  } else {
    dirtyEl.textContent = '';
    dirtyEl.hidden = true;
  }
}

async function refreshConnectors(selectedId = input('storage-account')) {
  const tavernsInput = element('taverns-destination');
  const tavernsSaveBtn = element('taverns-save-destination');
  const tavernsTestBtn = element('taverns-test');
  const tavernsHelp = element('taverns-destination-help');
  tavernsInput.disabled = true;
  tavernsSaveBtn.disabled = true;
  tavernsTestBtn.disabled = true;
  tavernsHelp.textContent = 'Carregando configuração do Taverns…';
  setTavernsDestinationError('');
  try {
    connectorState = await api('connectors');
  } catch (error) {
    tavernsInput.value = '';
    tavernsInput.disabled = true;
    tavernsSaveBtn.disabled = true;
    tavernsTestBtn.disabled = true;
    tavernsHelp.textContent = 'Não foi possível carregar os conectores. Recarregue a página para tentar de novo.';
    say('Não foi possível carregar os conectores. Recarregue a página para tentar de novo.');
    throw error;
  }
  tavernsInput.disabled = false;
  tavernsSaveBtn.disabled = false;
  tavernsTestBtn.disabled = false;
  tavernsSecret.configured(connectorState.taverns.configured);
  for (const { bot, account } of discordCards.values()) updateDriveAccount(bot, account);
  for (const provider of ['google', 'microsoft']) {
    const primary = provider === 'google' && connectorState.primaryGoogle;
    const accounts = primary ? [primary, ...connectorState.google] : connectorState[provider];
    element(provider + '-accounts').replaceChildren(...accounts.map((account) => {
      const item = document.createElement('li');
      item.textContent = account.email || account.label || account.id;
      if (account === primary) item.append(' · conta de login');
      else {
        const button = document.createElement('button');
        button.textContent = 'Desconectar';
        button.onclick = () => removeAccount(provider, account.id).catch((error) => say(error.message));
        item.append(' ', button);
      }
      return item;
    }));
  }
  element('microsoft-client').value = connectorState.microsoftClient;
  element('discord-state').textContent = connectorState.discord.configured ? '· configurado' : '';
  element('taverns-state').textContent = connectorState.taverns.configured ? '· configurado' : '';
  const tavernsDestination = connectorState.taverns?.destination || '';
  tavernsInput.value = tavernsDestination;
  tavernsHelp.textContent = !tavernsDestination
    ? 'Nenhum destino padrão salvo. Informe o ID da taverna e o ID do canal no formato ID da taverna/ID do canal.'
    : connectorState.taverns.configured
      ? 'Use o formato ID da taverna/ID do canal. Não é preciso informar o token de novo.'
      : 'Destino salvo. Configure o token do bot para publicar e testar.';
  updateTavernsDirtyState();
  const select = element('storage-account');
  select.replaceChildren(new Option('Nova conta', ''), ...connectorState.objectStorage.map((item) => new Option(item.name, item.id)));
  select.value = connectorState.objectStorage.some((item) => item.id === selectedId) ? selectedId : '';
  await storageFields();
}

function renderTravelrpgState(data) {
  const statusEl = element('travelrpg-status');
  const emptyEl = element('travelrpg-empty');
  const linkedEl = element('travelrpg-linked');
  const stateEl = element('travelrpg-state');
  const summaryEl = element('travelrpg-summary');
  const planEl = element('travelrpg-plan');
  const warningEl = element('travelrpg-plan-warning');
  const enabledEl = element('travelrpg-enabled');
  const feedbackEl = element('travelrpg-feedback');
  const unlinkBtn = element('travelrpg-unlink');

  feedbackEl.textContent = '';
  feedbackEl.hidden = true;
  statusEl.textContent = '';
  statusEl.hidden = true;

  if (!data?.linked) {
    stateEl.textContent = '';
    emptyEl.hidden = false;
    linkedEl.hidden = true;
    enabledEl.checked = false;
    enabledEl.disabled = true;
    unlinkBtn.disabled = true;
    return;
  }

  const enabled = Boolean(data.enabled);
  const proActive = Boolean(data.pro) && Boolean(data.serverProcessing);
  stateEl.textContent = enabled ? '· ativo' : '· pausado';
  emptyEl.hidden = true;
  linkedEl.hidden = false;

  const hint = data.travelUserHint || 'Conta TravelRPG';
  const linkedDate = data.linkedAt ? new Date(data.linkedAt).toLocaleDateString('pt-BR') : '';
  summaryEl.textContent = linkedDate
    ? `Conta vinculada: ${hint} · vinculada em ${linkedDate}`
    : `Conta vinculada: ${hint}`;

  if (proActive) {
    planEl.textContent = 'Plano Pro ativo';
    planEl.hidden = false;
    warningEl.hidden = true;
  } else {
    planEl.textContent = '';
    planEl.hidden = true;
    warningEl.hidden = false;
  }

  enabledEl.checked = enabled;
  enabledEl.disabled = false;
  unlinkBtn.disabled = false;
}

async function refreshTravelrpg() {
  const statusEl = element('travelrpg-status');
  const emptyEl = element('travelrpg-empty');
  const linkedEl = element('travelrpg-linked');
  const enabledEl = element('travelrpg-enabled');
  const unlinkBtn = element('travelrpg-unlink');
  statusEl.textContent = 'Carregando integração com TravelRPG…';
  statusEl.hidden = false;
  emptyEl.hidden = true;
  linkedEl.hidden = true;
  enabledEl.disabled = true;
  unlinkBtn.disabled = true;
  try {
    const data = await api('integrations/travelrpg');
    renderTravelrpgState(data);
  } catch {
    statusEl.textContent = 'Não foi possível carregar a integração com TravelRPG.';
    statusEl.hidden = false;
  }
}

element('travelrpg-enabled').onchange = async () => {
  const checkbox = element('travelrpg-enabled');
  const feedbackEl = element('travelrpg-feedback');
  const nextEnabled = checkbox.checked;
  const previous = !nextEnabled;
  checkbox.disabled = true;
  feedbackEl.textContent = '';
  feedbackEl.hidden = true;
  try {
    await api('integrations/travelrpg', { enabled: nextEnabled });
    element('travelrpg-state').textContent = nextEnabled ? '· ativo' : '· pausado';
    say(nextEnabled ? 'Integração com TravelRPG ativada.' : 'Integração com TravelRPG pausada.');
  } catch {
    checkbox.checked = previous;
    const msg = 'Não foi possível atualizar a integração com TravelRPG. Tente novamente.';
    feedbackEl.textContent = msg;
    feedbackEl.hidden = false;
    say(msg);
  } finally {
    checkbox.disabled = false;
  }
};

on('travelrpg-unlink', async () => {
  const confirmed = await confirmDiscordAction(
    'Desvincular TravelRPG?',
    'O TravelRPG perderá acesso imediato à sua conta PIA para novas gravações. Você poderá vincular novamente pelo TravelRPG quando quiser.',
    'Desvincular',
  );
  if (!confirmed) return;
  const feedbackEl = element('travelrpg-feedback');
  feedbackEl.textContent = '';
  feedbackEl.hidden = true;
  try {
    await api('integrations/travelrpg/unlink', {});
    renderTravelrpgState({ linked: false });
    say('Vínculo com TravelRPG removido.');
  } catch {
    const msg = 'Não foi possível atualizar a integração com TravelRPG. Tente novamente.';
    feedbackEl.textContent = msg;
    feedbackEl.hidden = false;
    say(msg);
  }
});

async function removeAccount(provider, id, confirmMessage = 'Remover este conector da sua conta?', successMessage = 'Conector removido.') {
  if (!window.confirm(confirmMessage)) return;
  await api('connectors/remove', { provider, id });
  if (provider === 'taverns') tavernsSecret.reset();
  await refreshConnectors();
  say(successMessage);
}

async function saveConnector(provider, data) {
  const result = await api('connectors/save', { provider, ...data });
  await refreshConnectors(result.id);
  say('Configuração salva.');
}

for (const provider of ['google', 'microsoft']) {
  on(provider + '-add', async () => { location.assign((await api('connectors/oauth', { provider })).url); });
}
on('microsoft-save', async () => {
  await saveConnector('microsoft', { clientId: input('microsoft-client'), clientSecret: input('microsoft-secret') });
  element('microsoft-secret').value = '';
});
on('taverns-save', async () => {
  const token = tavernsSecret.edited();
  if (!token) throw new Error('Informe um novo token do Taverns.');
  await api('connectors/save', { provider: 'taverns', token });
  tavernsSecret.reset();
  tavernsSecret.configured(true);
  await refreshConnectors();
  say('Configuração salva.');
});
on('taverns-save-destination', async () => {
  const destination = input('taverns-destination').trim();
  if (!TAVERNS_DESTINATION_RE.test(destination)) {
    setTavernsDestinationError('Informe o destino como ID da taverna/ID do canal.');
    element('taverns-destination').focus();
    return;
  }
  setTavernsDestinationError('');
  const panel = document.querySelector('[data-connector-panel="taverns"]');
  if (panel) panel.setAttribute('aria-busy', 'true');
  try {
    await api('connectors/save', { provider: 'taverns', destination });
  } catch (error) {
    const message = error?.message || 'Não foi possível salvar o destino. O destino anterior foi mantido.';
    setTavernsDestinationError(message);
    say(message);
    return;
  } finally {
    if (panel) panel.removeAttribute('aria-busy');
  }
  try {
    await refreshConnectors();
    say('Destino do Taverns salvo.');
  } catch {
    say('Destino do Taverns salvo, mas não foi possível recarregar os conectores.');
  }
}, () => element('taverns-destination').disabled);
element('taverns-destination').addEventListener('input', () => {
  setTavernsDestinationError('');
  updateTavernsDirtyState();
});
on('taverns-remove', () =>
  removeAccount(
    'taverns',
    undefined,
    'Remover o bot do Taverns? O token será removido. O destino padrão continuará salvo e reaparecerá quando você reconectar o bot.',
    'Bot do Taverns removido. O destino padrão continua salvo.',
  ));
on('taverns-test', async () => {
  await api('connectors/test', { provider: 'taverns', destination: input('taverns-destination').trim() });
  say('Mensagem de teste enviada.');
});
element('storage-account').onchange = () => storageFields().catch((error) => say(error.message));
on('storage-save', () => saveConnector('object_storage', {
  id: input('storage-account'), name: input('storage-name'), type: input('storage-type'),
  endpoint: input('storage-endpoint'), publicUrl: input('storage-public'), region: input('storage-region'),
  bucket: input('storage-bucket'), color: input('storage-color'), accessKey: input('storage-access'),
  secretKey: storageSecret.edited(), default: element('storage-default').checked,
}));
on('storage-remove', () => removeAccount('object_storage', input('storage-account')));

const accountMenu = element('account-menu');
document.addEventListener('click', (event) => {
  if (!accountMenu.contains(event.target)) accountMenu.open = false;
});
accountMenu.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape') return;
  accountMenu.open = false;
  element('account').focus();
});

element('account-picture').onload = () => {
  element('account-picture').hidden = false;
  element('account-initial').hidden = true;
};
element('account-picture').onerror = () => {
  element('account-picture').hidden = true;
  element('account-initial').hidden = false;
};

function selectConnector(id) {
  activeConnector = id;
  if (id !== 'taverns') tavernsSecret.hide();
  if (id !== 'discord') leaveDiscordConnector();
  else if (discordIsActive()) showDiscordFolderPaths();
  if (id !== 'storage') storageSecret.hide();
  if (id === 'travelrpg') void refreshTravelrpg();
  for (const control of document.querySelectorAll('[data-connector]'))
    control.setAttribute('aria-pressed', String(control.dataset.connector === id));
  for (const panel of document.querySelectorAll('[data-connector-panel]'))
    panel.hidden = panel.dataset.connectorPanel !== id;
}

function leaveDiscordConnector() {
  discordViewVersion++;
  for (const { secret } of discordCards.values()) secret.hide();
  newDiscordSecret.hide();
  closeDrivePicker();
  const confirmation = element('discord-confirm');
  if (confirmation.open) confirmation.close('cancel');
}

for (const control of document.querySelectorAll('[data-connector]'))
  control.onclick = () => selectConnector(control.dataset.connector);
selectConnector('google');

function navigate() {
  const links = Array.from(document.querySelectorAll('aside a.rail-icon:not([hidden])'));
  const [section, connector] = location.hash.split('/');
  const directAdmin = section === '#admin';
  const current = directAdmin ? null : (links.find((link) => link.hash === section) || links[0]);
  const page = directAdmin ? 'admin' : current.hash.slice(1);
  element('page-title').textContent = directAdmin ? 'Administração' : current.getAttribute('aria-label');
  for (const link of links) {
    if (link === current) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  if (page === 'admin') {
    element('admin').hidden = false;
    renderAdminView();
    if (resolveAdminAccess(currentState).effectiveAdmin && !loadingAdminAccounts) {
      void loadAdminAccounts();
    }
  } else {
    element('admin').hidden = !resolveAdminAccess(currentState).effectiveAdmin;
  }
  for (const sectionEl of document.querySelectorAll('[data-page]')) {
    sectionEl.classList.toggle('page-hidden', sectionEl.dataset.page !== page);
  }
  if (page === 'connectors') {
    const id = connector === 'object_storage' ? 'storage' : connector;
    if (id && Array.from(document.querySelectorAll('[data-connector]')).some((control) => control.dataset.connector === id)) {
      selectConnector(id);
    } else selectConnector(activeConnector);
    refreshConnectors().catch((error) => say(error.message));
  }
  else {
    storageVersion++;
    storageSecret.reset();
    tavernsSecret.reset();
    leaveDiscordConnector();
    newDiscordSecret.reset();
    element('storage-access').value = '';
  }
}
window.addEventListener('hashchange', navigate);
if (!globalThis.__PIA_UI_TEST__) initUi();

export {
  initUi,
  isValidEmail,
  loadAdminAccounts,
  navigate,
  refresh,
  resolveAdminAccess,
  saveProcessingMode,
  submitAddAccount,
};
