const element = (id) => document.getElementById(id);
const say = (text) => { element('feedback').textContent = text; };
let savedRules = null;
let savingRules = false;
let selectedDriveAccount = '';
const rulesDirty = () => savedRules !== null && element('rules').value !== savedRules;
function updateRulesButton() { element('save-rules').disabled = savingRules || !rulesDirty(); }

async function api(path, data) {
  const response = await fetch('/api/' + path, data === undefined ? {} : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
  });
  const value = await response.json();
  if (!response.ok) throw new Error(value.error || 'Falha na solicitação.');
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

let destinationRequest = 0;
let currentRecordingFolder;
let destinationLabel;
async function showRecordingPath() {
  const id = currentRecordingFolder;
  const request = ++destinationRequest;
  if (!id) return;
  const label = element('recording-destination');
  try {
    const result = await api('recording-folder');
    if (request === destinationRequest && result.id === id && result.path.length)
      label.textContent = result.path.join(' / ');
  } catch {
    if (request === destinationRequest) label.textContent = destinationLabel + ' · caminho indisponível';
  }
}

async function refresh() {
  const state = await api('status');
  element('panel').hidden = false;
  element('login').hidden = true;
  element('admin').hidden = !state.admin;
  element('admin-link').hidden = !state.admin;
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
  element('connections').textContent = 'Discord: ' + (state.discordConnected ? 'conectado' :
    state.discordError || (state.discordConfigured ? 'conectando' : 'aguardando token')) +
    ' · Google Drive: ' + (state.driveConnected ? 'autorizado' : 'aguardando autorização');
  renderDiscordBots(state.discordBots);
  element('folder').hidden = !state.folderId;
  if (state.folderId) element('folder').href = 'https://drive.google.com/drive/folders/' + encodeURIComponent(state.folderId);
  selectedDriveAccount = state.recordingDriveAccount || 'server-google-primary';
  currentRecordingFolder = state.folderId;
  destinationRequest++;
  destinationLabel = state.folderId ?
    (state.folderName || 'Pasta de gravações já configurada') : 'Nenhuma pasta selecionada.';
  element('recording-destination').textContent = destinationLabel;
  if (!location.hash || location.hash === '#recordings') void showRecordingPath();
  if (!rulesDirty() && !savingRules) {
    savedRules = JSON.stringify(state.rules, null, 2);
    element('rules').value = savedRules;
  }
  updateRulesButton();
  element('recordings').replaceChildren(...state.recordings.map((item) => {
    const li = document.createElement('li');
    li.textContent = item.name + ' · ' + item.state + (item.error ? ' · ' + item.error : '') +
      (item.note ? ' · ' + item.note : '');
    if (item.state === 'recording') {
      const stop = document.createElement('button');
      stop.textContent = 'Encerrar gravação';
      stop.onclick = async () => {
        stop.disabled = true;
        try { await api('recordings/stop', { channelId: item.channelId }); await refresh(); }
        catch (error) { say(error.message); stop.disabled = false; }
      };
      li.append(' ', stop);
    }
    return li;
  }));
  const list = await api('devices');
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

element('rules').oninput = updateRulesButton;
on('example', () => {
  element('rules').value = JSON.stringify([{
    guildId: '', channelId: '', noticeChannelId: '', minPeople: 2, triggerUsers: [], emptySeconds: 30,
  }], null, 2);
  updateRulesButton();
});
on('save-discord', async () => {
  const token = botSecrets.discord.edited();
  if (!token) throw new Error('Informe um novo token do Discord.');
  await api('discord', { token });
  element('discord').value = '';
  await refreshConnectors();
  say('Bot salvo.');
  await refresh();
});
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

function discordButton(label, action, update = true) {
  const button = discordElement('button', label);
  button.type = 'button';
  button.onclick = async () => {
    button.disabled = true;
    say('');
    try {
      const result = await action();
      if (!result) return;
      if (update) await refresh();
      say(update ? 'Configuração salva.' : 'O Discord confirmou o envio da mensagem.');
    } catch (error) { say(error.message); }
    finally { button.disabled = false; }
  };
  return button;
}

function renderDiscordBots(bots) {
  const ruleEditors = [];
  const cards = bots.map((bot) => {
    const card = discordElement('fieldset');
    card.append(discordElement('legend', bot.name));
    card.append(discordElement('p', bot.connected ? 'Conectado ao Discord' : 'Aguardando conexão com o Discord'));
    if (bot.error) card.append(discordElement('p', bot.error));
    if (bot.inviteUrl) {
      const invite = discordElement('a', 'Adicionar a um servidor no Discord');
      invite.href = bot.inviteUrl;
      invite.target = '_blank';
      invite.rel = 'noopener';
      card.append(invite);
    }

    const name = discordElement('input');
    name.maxLength = 80;
    name.value = bot.name;
    const token = discordElement('input');
    token.type = 'password';
    token.autocomplete = 'new-password';
    card.append(discordField('Nome', name), discordField('Novo token', token),
      discordButton('Salvar bot', () => api('discord', { slot: bot.slot, name: name.value, token: token.value })));
    if (bot.slot !== 'primary') card.append(discordButton('Remover bot', () => {
      if (window.confirm('Remover ' + bot.name + ' e seus vínculos na PIA Server?'))
        return api('discord', { slot: bot.slot, remove: true });
    }));

    if (bot.connected && !bot.guilds.some((guild) => guild.present)) card.append(discordElement('p', 'Este bot ainda não está em nenhum servidor.'));
    for (const guild of bot.guilds) {
      const group = discordElement('fieldset');
      group.append(discordElement('legend', guild.name + ' · ' + guild.id));
      const status = guild.ownLink ? 'Vinculado a esta conta PIA' :
        guild.linked ? 'Vinculado a outra conta PIA' : 'Execute /bless usando este bot para vincular o servidor.';
      group.append(discordElement('p', status));
      if (!guild.present) group.append(discordElement('p', bot.connected ?
        'O bot não aparece neste servidor no Discord.' : 'Aguardando conexão para verificar este servidor.'));
      if (guild.ownLink) {
        const channel = discordElement('input');
        channel.inputMode = 'numeric';
        channel.value = guild.defaultChannelId || '';
        const config = { slot: bot.slot, guildId: guild.id };
        channel.readOnly = !guild.present;
        group.append(discordField('ID do canal padrão', channel));
        if (guild.present) group.append(discordButton('Salvar canal',
          () => api('discord/guild', { ...config, defaultChannelId: channel.value.trim() })));
        if (guild.present && guild.defaultChannelId) group.append(discordButton('Enviar mensagem de teste', () => {
          if (window.confirm('Enviar uma mensagem de teste pelo bot ' + bot.name + '?'))
            return api('discord/guild/test', config);
        }, false));
        if (guild.rules) {
          const editor = discordElement('fieldset');
          editor.append(discordElement('legend', bot.name + ' · ' + guild.name));
          const rules = discordElement('textarea');
          rules.rows = 8;
          rules.spellcheck = false;
          rules.value = JSON.stringify(guild.rules, null, 2);
          rules.readOnly = !guild.present;
          editor.append(discordField('Regras de gravação em JSON', rules));
          if (guild.present) editor.append(discordButton('Inserir exemplo', () => {
              rules.value = JSON.stringify([{
                guildId: guild.id, channelId: '', noticeChannelId: guild.defaultChannelId || '',
                minPeople: 2, triggerUsers: [], emptySeconds: 30,
              }], null, 2);
            }),
            discordButton('Salvar regras', () => api('discord/guild', { ...config, rules: JSON.parse(rules.value) })));
          ruleEditors.push(editor);
        }
      }
      card.append(group);
    }
    return card;
  });
  element('discord-bots').replaceChildren(...cards);
  element('discord-bot-rules').replaceChildren(...ruleEditors);
}

on('refresh-discord-bots', refresh);
on('add-discord-bot', async () => {
  await api('discord', { slot: 'new', name: input('discord-new-name'), token: input('discord-new-token') });
  element('discord-new-name').value = '';
  element('discord-new-token').value = '';
  await refresh();
  say('Bot salvo.');
});
let drivePath = [];
let drivePage = null;
let driveRequest = 0;
const drivePicker = element('drive-picker');
const rootFolder = { id: 'root', name: 'Meu Drive' };

async function showDriveFolders(path, cursor) {
  const version = ++driveRequest;
  const feedback = element('drive-picker-feedback');
  const list = element('drive-folders');
  const identity = element('drive-account').value;
  drivePath = path;
  drivePage = null;
  element('drive-select').disabled = true;
  element('drive-create').disabled = true;
  element('drive-more').hidden = true;
  if (!cursor) list.replaceChildren();
  element('drive-path').replaceChildren(...path.map((folder, index) => {
    const button = document.createElement('button');
    button.textContent = folder.name;
    button.onclick = () => showDriveFolders(path.slice(0, index + 1));
    return button;
  }));
  feedback.textContent = 'Carregando pastas…';
  try {
    const result = await api('recording-folders', { identity, folder: path.at(-1).id, cursor });
    if (version !== driveRequest || !drivePicker.open) return;
    drivePage = result;
    for (const folder of result.folders) {
      const item = document.createElement('li');
      const button = document.createElement('button');
      button.textContent = folder.name;
      button.onclick = () => showDriveFolders([...path, folder]);
      item.append(button);
      list.append(item);
    }
    element('drive-select').disabled = !result.current.writable;
    element('drive-create').disabled = !(result.current.writable || result.current.canCreate);
    element('drive-more').hidden = !result.cursor;
    feedback.textContent = !list.children.length ? 'Nenhuma subpasta disponível nesta conta.' : '';
  } catch (error) {
    if (version === driveRequest) feedback.textContent = error.message;
  }
}

on('drive', async () => {
  const state = await api('connectors');
  const accounts = [...(state.primaryGoogle ? [state.primaryGoogle] : []), ...state.google];
  if (!accounts.length) throw new Error('Autorize uma conta em Conectores / Google.');
  const select = element('drive-account');
  select.replaceChildren(...accounts.map((account) =>
    new Option(account.email || account.label || account.id, account.id)));
  if (accounts.some((account) => account.id === selectedDriveAccount)) select.value = selectedDriveAccount;
  element('drive-new-folder').value = '';
  drivePicker.showModal();
  await showDriveFolders([rootFolder]);
});
element('drive-account').onchange = () => showDriveFolders([rootFolder]);
element('drive-close').onclick = () => drivePicker.close();
element('drive-google-settings').onclick = () => drivePicker.close();
element('drive-more').onclick = () => showDriveFolders(drivePath, drivePage?.cursor);
async function saveDriveFolder(name) {
  const current = drivePage?.current;
  if (!(current?.writable || (name && current?.canCreate))) return;
  element('drive-select').disabled = true;
  element('drive-create').disabled = true;
  try {
    await api('recording-folder', { identity: element('drive-account').value, folder: current.id, name });
    drivePicker.close();
    await refresh();
    say('Pasta das novas gravações salva.');
  } catch (error) {
    element('drive-picker-feedback').textContent = error.message;
  } finally {
    element('drive-select').disabled = !drivePage?.current.writable;
    element('drive-create').disabled = !(drivePage?.current.writable || drivePage?.current.canCreate);
  }
}
element('drive-select').onclick = () => saveDriveFolder();
element('drive-create').onclick = () => {
  const name = element('drive-new-folder').value.trim();
  if (!name) {
    element('drive-picker-feedback').textContent = 'Informe o nome da nova pasta.';
    return;
  }
  void saveDriveFolder(name);
};

element('save-rules').onclick = async () => {
  if (savingRules || !rulesDirty()) return;
  savingRules = true;
  const draft = element('rules').value;
  updateRulesButton();
  try {
    const result = await api('rules', { rules: JSON.parse(draft) });
    savedRules = JSON.stringify(result.rules, null, 2);
    if (element('rules').value === draft) element('rules').value = savedRules;
    say('Regras salvas.');
  } catch (error) { say(error.message); }
  finally { savingRules = false; updateRulesButton(); }
};
on('prepare-device-drive', async () => {
  await api('drive/folder', {});
  say('Pasta para arquivos dos computadores preparada.');
});
on('refresh', refresh);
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
on('add-account', async () => {
  await api('admin/accounts', { email: element('email').value });
  element('email').value = '';
  say('Conta autorizada.');
});
refresh().then(navigate).catch(async () => {
  element('login').hidden = false;
  const health = await fetch('/health').then((r) => r.json()).catch(() => null);
  if (!health?.googleLogin) say('O login Google aguarda a configuração do servidor.');
});
api('secretary').then((settings) => {
  element('gmail-watch').checked = settings.mail;
  element('calendar-watch').checked = settings.calendar;
  element('calendar-lead').value = settings.lead_minutes;
  element('secretary-error').textContent = settings.last_error || '';
}).catch(() => {});
on('secretary-save', async () => {
  await api('secretary', { mail: element('gmail-watch').checked,
    calendar: element('calendar-watch').checked, lead_minutes: Number(element('calendar-lead').value) });
  element('secretary-error').textContent = '';
  say('Secretária salva.');
});
let connectorState;
const input = (id) => element(id).value;

let storageVersion = 0;

function secretField(fieldId, toggleId, label, load) {
  const field = element(fieldId);
  const toggle = element(toggleId);
  let revealed = '';
  let version = 0;

  function visibility(visible) {
    const title = (visible ? 'Ocultar ' : 'Mostrar ') + label;
    toggle.setAttribute('aria-pressed', String(visible));
    toggle.setAttribute('aria-label', title);
    toggle.title = title;
    field.type = visible ? 'text' : 'password';
  }

  function hide() {
    version++;
    if (field.value === revealed) field.value = '';
    revealed = '';
    visibility(false);
  }

  function configured(hasSecret) {
    field.placeholder = hasSecret ? '********' : '';
    toggle.hidden = !hasSecret;
  }

  on(toggleId, async () => {
    if (field.type === 'text') return hide();
    if (!field.value) {
      const request = version;
      const secret = await load();
      if (request !== version || field.value || !secret) return;
      field.value = revealed = secret;
    }
    visibility(true);
  });

  return {
    hide, configured,
    reset() { hide(); field.value = ''; configured(false); },
    edited() { return field.value === revealed ? '' : field.value; },
  };
}

const storageSecret = secretField('storage-secret', 'storage-reveal', 'Secret Key', async () =>
  (await api('connectors/storage-credential', { id: input('storage-account'), reveal: true })).secretKey);
const botSecrets = Object.fromEntries([['discord', 'discord'], ['taverns', 'taverns-token']].map(([provider, field]) =>
  [provider, secretField(field, provider + '-reveal', 'token do bot', async () =>
    (await api('connectors/bot-credential', { provider })).token)]));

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
  for (const [provider, control] of Object.entries(botSecrets)) {
    control.hide();
    control.configured(connectorState[provider].configured);
  }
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
  element('discord-channel').value = connectorState.discord.channel;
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

async function removeAccount(provider, id, confirmMessage = 'Remover este conector da sua conta?', successMessage = 'Conector removido.') {
  if (!window.confirm(confirmMessage)) return;
  await api('connectors/remove', { provider, id });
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
on('discord-save-channel', () => saveConnector('discord', { channel: input('discord-channel') }));
on('discord-link', async () => {
  await api('connectors/discord-link', {});
  say('Comando /link habilitado para administradores.');
});
on('discord-remove', async () => { await removeAccount('discord'); await refresh(); });
on('taverns-save', async () => {
  const token = botSecrets.taverns.edited();
  if (!token) throw new Error('Informe um novo token do Taverns.');
  await saveConnector('taverns', { token });
  element('taverns-token').value = '';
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
for (const [provider, field] of [['discord', 'discord-channel'], ['taverns', 'taverns-destination']]) {
  on(provider + '-test', async () => {
    await api('connectors/test', { provider, destination: input(field).trim() });
    say('Mensagem de teste enviada.');
  });
}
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
  for (const [provider, control] of Object.entries(botSecrets))
    if (id !== provider) control.hide();
  if (id !== 'storage') storageSecret.hide();
  for (const control of document.querySelectorAll('[data-connector]'))
    control.setAttribute('aria-pressed', String(control.dataset.connector === id));
  for (const panel of document.querySelectorAll('[data-connector-panel]'))
    panel.hidden = panel.dataset.connectorPanel !== id;
}

for (const control of document.querySelectorAll('[data-connector]'))
  control.onclick = () => selectConnector(control.dataset.connector);
selectConnector('google');

function navigate(event) {
  const links = Array.from(document.querySelectorAll('aside a.rail-icon:not([hidden])'));
  const [section, connector] = location.hash.split('/');
  const current = links.find((link) => link.hash === section) || links[0];
  const page = current.hash.slice(1);
  element('page-title').textContent = current.getAttribute('aria-label');
  for (const link of links) {
    if (link === current) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  for (const section of document.querySelectorAll('[data-page]')) {
    section.classList.toggle('page-hidden', section.dataset.page !== page);
  }
  if (page === 'recordings' && event) void showRecordingPath();
  if (page === 'connectors') {
    const id = connector === 'object_storage' ? 'storage' : connector;
    if (id && Array.from(document.querySelectorAll('[data-connector]')).some((control) => control.dataset.connector === id)) {
      selectConnector(id);
    }
    refreshConnectors().catch((error) => say(error.message));
  }
  else {
    storageVersion++;
    storageSecret.reset();
    for (const control of Object.values(botSecrets)) control.reset();
    element('storage-access').value = '';
  }
}
window.addEventListener('hashchange', navigate);
