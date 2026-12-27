import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { workspaceHtml } from '../src/workspace_ui.js';

const html = workspaceHtml(readFileSync(new URL('../web/index.html', import.meta.url), 'utf8'));
const account = { email: 'mestre@example.test', pro: true, server_processing: true };
const older = { title: 'A primeira jornada', publishedAt: '2026-11-26T12:00:00Z' };
const recent = {
  title: 'O Despertar do Dragão', campaign: 'Campanha Exemplo', season: 1, episode: 5,
  publishedAt: '2026-11-29T17:30:00Z', destination: 'bucket-exemplo/podcast/',
  links: {
    MP3: 'https://media.example.test/sessao.mp3',
    'Transcrição TXT': 'https://media.example.test/sessao.txt',
    Resumo: 'https://media.example.test/resumo.txt',
    RSS: 'http://media.example.test/podcast.xml',
    'Transcrições gerais': 'https://media.example.test/transcripts.html',
  },
};

let importId = 0;
async function openWorkspace(testContext, getStatus, initialHash = '#recordings') {
  const nodes = new Map();
  const calls = [];
  const rail = [];
  const pages = [];
  const connectorControls = [];
  const connectorPanels = [];
  const location = { hash: initialHash };
  const document = {
    activeElement: null,
    getElementById: (id) => nodes.get(id) ?? null,
    createElement,
    addEventListener() {},
    querySelector: () => null,
    querySelectorAll(selector) {
      return {
        'aside a.rail-icon:not([hidden])': rail.filter((link) => !link.hidden),
        '[data-page]': pages,
        '[data-connector]': connectorControls,
        '[data-connector-panel]': connectorPanels,
      }[selector] ?? [];
    },
  };
  function createElement(tag) {
    const attrs = new Map();
    return {
      tagName: tag.toUpperCase(), hidden: false, children: [], dataset: {}, value: '',
      classList: { toggle() {} },
      setAttribute(name, value) { attrs.set(name, String(value)); },
      getAttribute(name) { return attrs.get(name) ?? null; },
      removeAttribute(name) { attrs.delete(name); },
      addEventListener() {},
      focus() { document.activeElement = this; },
      showModal() { this.open = true; },
      close() { this.open = false; },
      append(...items) { this.children.push(...items); },
      replaceChildren(...items) { this.children = items; },
      get textContent() { return this.children.map((item) => item.textContent ?? item).join(''); },
      set textContent(value) { this.children = [String(value)]; },
    };
  }
  for (const [markup, tag, attributes] of html.matchAll(/<(\w+)\b([^<>]*)>/g)) {
    const attr = (name) => attributes.match(new RegExp('(?:^|\\s)' + name + '="([^"]*)"'))?.[1];
    const id = attr('id');
    const page = attr('data-page');
    const connector = attr('data-connector');
    const panel = attr('data-connector-panel');
    const isRailLink = tag === 'a' && attr('class')?.includes('rail-icon');
    if (!id && !page && !connector && !panel && !isRailLink) continue;
    const node = createElement(tag);
    node.hidden = /\shidden(?:\s|>)/.test(markup);
    if (id) nodes.set(id, node);
    if (page) { node.dataset.page = page; pages.push(node); }
    if (connector) { node.dataset.connector = connector; connectorControls.push(node); }
    if (panel) { node.dataset.connectorPanel = panel; connectorPanels.push(node); }
    if (isRailLink) {
      node.hash = attr('href');
      node.setAttribute('aria-label', attr('aria-label'));
      rail.push(node);
    }
  }
  nodes.get('icon-eye-template').content = { cloneNode: () => createElement('svg') };

  testContext.mock.method(globalThis, 'fetch', async (url, init) => {
    const body = init?.body ? JSON.parse(init.body) : undefined;
    calls.push([url, body]);
    const response = await ({
      '/api/status': getStatus,
      '/api/devices': () => ({ body: [] }),
      '/api/secretary': () => ({ body: {} }),
      '/api/connectors': () => ({ body: {
        google: [{ id: 'fixture-google-a' }, { id: 'fixture-google-b' }], microsoft: [], objectStorage: [],
      } }),
      '/api/recording-folders': () => ({
        body: { folders: [{ id: 'fixture-folder', name: 'Gravações' }], current: { id: body.folder, writable: true } },
      }),
      '/api/recording-folder': () => ({ body: { id: body.folder, name: 'Gravações', driveAccount: body.identity } }),
      '/health': () => ({ body: { googleLogin: true } }),
    }[url]?.() ?? { status: 404, body: { error: 'Rota fora da fixture.' } });
    const status = response.status ?? 200;
    return { ok: status >= 200 && status < 300, status, json: async () => response.body ?? {} };
  });
  const globals = {
    __PIA_UI_TEST__: true, document, location, window: { addEventListener() {} },
    Option: class { constructor(text, value) { Object.assign(this, { text, value }); } },
  };
  Object.assign(globalThis, globals);
  testContext.after(() => {
    for (const key of Object.keys(globals)) delete globalThis[key];
  });
  const ui = await import('../web/ui.js?history=' + ++importId);
  return { ui, nodes, location, document, connectorPanels, calls };
}

test('CA-09: mantém Pro e histórico em Gravações e preserva um único diálogo completo em Discord', () => {
  const pages = [...html.matchAll(/<section\b[^>]*\bdata-page="recordings"[^>]*>/g)];
  assert.deepEqual(pages.map(([tag]) => tag.match(/\bid="([^"]+)"/)?.[1]), [
    'catalog', 'recordings-processing', 'processed-sessions',
  ]);
  assert.match(html, /<button id="refresh" type="button">Atualizar<\/button>/);
  assert.match(html, /id="processed-sessions-empty"[^>]*hidden>Nenhuma sessão processada até o momento\./);
  for (const id of ['recording-destination', 'drive', 'connections', 'folder', 'rules', 'save-rules', 'example', 'recordings', 'discord-bot-rules']) {
    assert.ok(!html.includes('id="' + id + '"'), 'Controle legado presente: ' + id);
  }
  const discordStart = html.indexOf('data-connector-panel="discord"');
  const tavernsStart = html.indexOf('data-connector-panel="taverns"');
  const dialog = html.slice(discordStart, tavernsStart).match(/<dialog id="drive-picker"[\s\S]*?<\/dialog>/)?.[0];
  assert.ok(dialog);
  assert.equal([...html.matchAll(/id="drive-picker"/g)].length, 1);
  for (const id of [
    'drive-picker-title', 'drive-google-settings', 'drive-account', 'drive-path', 'drive-folders',
    'drive-more', 'drive-picker-feedback', 'drive-new-folder', 'drive-create', 'drive-select', 'drive-close',
  ]) assert.ok(dialog.includes('id="' + id + '"'), 'Controle ausente no diálogo: ' + id);
});

test('prioriza processedSessions, ordena publicação e mostra metadados e links seguros com nome acessível', async (t) => {
  const { ui, nodes } = await openWorkspace(t, () => ({
    body: {
      ...account,
      processedSessions: [
        { title: 'Data desconhecida', publishedAt: 'inválida' },
        { ...older, links: { MP3: 'javascript:invalid()', RSS: '//media.example.test/feed.xml', Resumo: 'https://' } },
        recent,
        { title: 'Em processamento', status: 'publishing' },
      ],
      recordings: [{ publication: { status: 'published', title: 'Ignorar quando houver lista dedicada' } }],
    },
  }));
  await ui.refresh();
  const cards = nodes.get('processed-sessions-list').children;
  assert.deepEqual(cards.map((card) => card.children[0].textContent), [recent.title, older.title, 'Data desconhecida']);
  const [title, meta, destination, files] = cards[0].children;
  assert.equal(title.tagName, 'H3');
  assert.equal(meta.children[0].textContent, recent.campaign);
  assert.equal(meta.children[0].className, 'processed-session-campaign');
  assert.equal(meta.children[1].textContent, 'S01E05');
  assert.equal(meta.children[2].tagName, 'TIME');
  assert.equal(meta.children[2].dateTime, '2026-11-29T17:30:00.000Z');
  assert.equal(meta.children[2].textContent, new Intl.DateTimeFormat('pt-BR', {
    dateStyle: 'short', timeStyle: 'short',
  }).format(new Date(recent.publishedAt)));
  assert.equal(destination.textContent, 'Destino: bucket-exemplo/podcast/');
  const labels = ['MP3', 'Transcrição', 'Resumo', 'RSS', 'Transcrições gerais'];
  files.children.forEach((item, index) => {
    const [link] = item.children;
    assert.equal(link.tagName, 'A');
    assert.equal(link.textContent, labels[index]);
    assert.equal(link.href, Object.values(recent.links)[index]);
    assert.equal(link.target, '_blank');
    assert.equal(link.rel, 'noopener');
    assert.equal(link.getAttribute('aria-label'), labels[index] + ' (abre em nova aba)');
  });
  assert.match(cards[1].textContent, /Destino não informado/);
  assert.deepEqual(cards[1].children.at(-1).children.map((item) => item.textContent),
    labels.map((label) => label + ' · Não disponível'));
  assert.ok(!cards[2].children.some((child) => child.className === 'processed-session-meta'));
  assert.equal(nodes.get('processed-sessions-empty').hidden, true);
});

test('lê o formato antigo, usa winnerTitle ou nome legado e ignora pendentes, falhas e uploads sem publicação', async (t) => {
  let status = {
    ...account, folderId: 'fixture-folder', rules: [{ guildId: 'fixture-guild' }],
    recordings: [
      { name: 'Arquivo original', publication: { ...recent, title: undefined, winnerTitle: recent.title, status: 'published' } },
      { name: 'Nome legado', publication: { status: 'published' } },
      { name: 'Enquete', publication: { status: 'publishing' } },
      { name: 'Falha', publication: { status: 'failed' } },
      { name: 'ZIP enviado', state: 'uploaded' },
    ],
  };
  const { ui, nodes, calls } = await openWorkspace(t, () => ({ body: status }));
  await ui.refresh();
  ui.navigate({});
  const list = nodes.get('processed-sessions-list');
  assert.deepEqual(list.children.map((card) => card.children[0].textContent), [recent.title, 'Nome legado']);
  assert.match(list.children[0].textContent, /bucket-exemplo\/podcast\//);
  assert.equal(calls.some(([url]) => url === '/api/recording-folder'), false);
  status = { ...status, processedSessions: [] };
  await ui.refresh();
  assert.deepEqual(list.children, []);
  assert.equal(nodes.get('processed-sessions-empty').hidden, false);
  status = { ...account, recordings: [{ name: 'ZIP enviado', state: 'uploaded' }] };
  await ui.refresh();
  assert.deepEqual(list.children, []);
  assert.equal(nodes.get('processed-sessions-empty').hidden, false);
});

test('primeira carga, erro inicial e nova tentativa entregam estado vazio e encaminham foco ao botão Atualizar', async (t) => {
  const request = Promise.withResolvers();
  let response = request.promise;
  const { ui, nodes, document } = await openWorkspace(t, () => response);
  const startup = nodes.get('recordings-startup');
  const status = nodes.get('recordings-startup-status');
  const retry = nodes.get('recordings-startup-retry');
  const initialLoad = ui.initUi();
  assert.equal(startup.hidden, false);
  assert.equal(retry.hidden, true);
  assert.equal(nodes.get('panel').hidden, true);
  assert.equal(status.textContent, 'Carregando sessões processadas…');
  request.resolve({ status: 503 });
  await initialLoad;
  assert.equal(status.textContent, 'Não foi possível carregar as sessões processadas.');
  assert.equal(retry.hidden, false);
  assert.equal(nodes.get('panel').hidden, true);
  assert.equal(nodes.get('login').hidden, true);

  response = { body: account };
  retry.focus();
  await retry.onclick();
  assert.equal(startup.hidden, true);
  assert.equal(nodes.get('panel').hidden, false);
  assert.equal(document.activeElement, nodes.get('refresh'));
  assert.equal(nodes.get('processed-sessions-empty').hidden, false);
  assert.deepEqual(nodes.get('processed-sessions-list').children, []);
});

test('primeira carga sem sessão mantém o login Google', async (t) => {
  const { ui, nodes } = await openWorkspace(t, () => ({ status: 401 }));
  await ui.initUi();
  assert.equal(nodes.get('login').hidden, false);
  assert.equal(nodes.get('panel').hidden, true);
  assert.equal(nodes.get('recordings-startup').hidden, true);
});

test('falha inicial do Discord conserva o painel do conector e permite nova tentativa', async (t) => {
  let response = { status: 503 };
  const { ui, nodes, connectorPanels } = await openWorkspace(t, () => response, '#connectors/discord');
  await ui.initUi();
  assert.equal(nodes.get('panel').hidden, false);
  assert.equal(nodes.get('login').hidden, true);
  assert.equal(nodes.get('recordings-startup').hidden, true);
  assert.equal(nodes.get('refresh-discord-bots').textContent, 'Tentar novamente');
  assert.deepEqual(connectorPanels.filter((panel) => !panel.hidden).map((panel) => panel.dataset.connectorPanel), ['discord']);

  response = { body: account };
  const button = nodes.get('refresh-discord-bots');
  await button.onclick({ currentTarget: button });
  assert.equal(button.textContent, 'Atualizar conexões');
});

test('histórico aberto volta ao fluxo de login quando a sessão expira', async (t) => {
  let response = { body: { ...account, processedSessions: [recent] } };
  const { ui, nodes, location } = await openWorkspace(t, () => response);
  location.reload = t.mock.fn();
  await ui.initUi();
  assert.equal(nodes.get('processed-sessions-list').children.length, 1);

  response = { status: 401 };
  await nodes.get('refresh').onclick();
  assert.equal(location.reload.mock.callCount(), 1);
  assert.notEqual(nodes.get('refresh').textContent, 'Tentar novamente');
});

test('atualização mantém a lista e o foco durante carga, erro e nova tentativa bem-sucedida', async (t) => {
  let response = { body: { ...account, processedSessions: [older] } };
  const { ui, nodes, document, calls } = await openWorkspace(t, () => response);
  await ui.refresh();
  const list = nodes.get('processed-sessions-list');
  const status = nodes.get('processed-sessions-status');
  const button = nodes.get('refresh');
  const request = Promise.withResolvers();
  response = request.promise;
  button.focus();
  const pending = button.onclick();
  await button.onclick();
  assert.equal(button.getAttribute('aria-disabled'), 'true');
  assert.equal(button.disabled, undefined);
  assert.equal(document.activeElement, button);
  assert.equal(status.textContent, 'Carregando sessões processadas…');
  assert.equal(list.children[0].children[0].textContent, older.title);
  assert.equal(calls.filter(([url]) => url === '/api/status').length, 2);
  request.resolve({ status: 503 });
  await pending;
  assert.equal(status.textContent, 'Não foi possível atualizar. Exibindo os últimos dados carregados.');
  assert.equal(button.textContent, 'Tentar novamente');
  assert.equal(document.activeElement, button);
  assert.equal(list.children[0].children[0].textContent, older.title);

  response = { body: { ...account, processedSessions: [recent] } };
  await button.onclick();
  assert.equal(status.textContent, '');
  assert.equal(button.textContent, 'Atualizar');
  assert.equal(document.activeElement, button);
  assert.equal(list.children[0].children[0].textContent, recent.title);
});

test('pré-requisitos de campanha e regras levam ao Discord, inclusive o fallback de contas antigas', async (t) => {
  let response = { body: { ...account, missingPrerequisites: [
    'campanha', { label: 'Regras de gravação', href: '#recordings' }, 'bucket',
  ] } };
  const { ui, nodes, location, connectorPanels } = await openWorkspace(t, () => response);
  await ui.refresh();
  const links = () => nodes.get('processing-prerequisites').children.filter((node) => node.tagName === 'A');
  assert.deepEqual(links().map(({ href, textContent }) => [href, textContent]), [
    ['#connectors/discord', 'Conectores / Discord'],
    ['#connectors/discord', 'Conectores / Discord'],
    ['#connectors/storage', 'Conectores / Object Storage'],
  ]);
  location.hash = links()[0].href;
  ui.navigate({});
  assert.deepEqual(connectorPanels.filter((panel) => !panel.hidden).map((panel) => panel.dataset.connectorPanel), ['discord']);
  response = { body: { ...account, rules: [], hasObjectStorage: true } };
  await ui.refresh();
  assert.equal(links()[0].href, '#connectors/discord');
});

test('0006 e 0007: separam pendências por bot, mantêm apenas publicados no histórico e salvam Drive pelo card', async (t) => {
  const state = {
    ...account,
    missingPrerequisites: ['campanha'],
    discordBots: [
      { slot: 'primary', name: 'Bot A', recordingDriveAccount: 'fixture-google-a', connected: true, guilds: [] },
      { slot: 'night', name: 'Bot B', recordingDriveAccount: 'fixture-google-b', connected: true, guilds: [] },
    ],
    recordings: [
      { name: 'Pendente A', state: 'recording' },
      { name: 'Pendente B', botSlot: 'night', state: 'queued' },
      { name: 'Nome bruto', botSlot: 'night', publication: { ...recent, status: 'published' } },
    ],
  };
  const { ui, nodes, calls, location, connectorPanels } = await openWorkspace(t, () => ({ body: state }));
  await ui.refresh();
  const history = nodes.get('processed-sessions-list');
  assert.deepEqual(history.children.map((card) => card.children[0].textContent), [recent.title]);
  const link = nodes.get('processing-prerequisites').children.find((node) => node.tagName === 'A');
  assert.equal(link.href, '#connectors/discord');
  location.hash = link.href;
  ui.navigate();
  assert.deepEqual(connectorPanels.filter((panel) => !panel.hidden).map((panel) => panel.dataset.connectorPanel), ['discord']);

  const [first, second] = nodes.get('discord-bots').children;
  assert.match(first.textContent, /Pendente A/);
  assert.doesNotMatch(first.textContent, /Pendente B|Nome bruto/);
  assert.match(second.textContent, /Pendente B/);
  assert.doesNotMatch(second.textContent, /Pendente A|Nome bruto/);
  const settings = second.children[1].children[0];
  const chooseFolder = settings.children.find((node) => node.tagName === 'BUTTON' && node.textContent === 'Escolher pasta de gravações');
  await chooseFolder.onclick();
  const picker = nodes.get('drive-picker');
  assert.equal(picker.open, true);
  assert.match(nodes.get('drive-picker-title').textContent, /Bot B/);
  assert.equal(nodes.get('drive-account').value, 'fixture-google-b');
  const [folder] = nodes.get('drive-folders').children;
  await folder.children[0].onclick();
  const requests = calls.filter(([url]) => url === '/api/recording-folders').map(([, body]) => body);
  assert.deepEqual(requests, [
    { identity: 'fixture-google-b', folder: 'root' },
    { identity: 'fixture-google-b', folder: 'fixture-folder' },
  ]);
  await nodes.get('drive-select').onclick();
  assert.equal(picker.open, false);
  assert.deepEqual(calls.find(([url, body]) => url === '/api/recording-folder' && body)?.[1], {
    slot: 'night', identity: 'fixture-google-b', folder: 'fixture-folder',
  });
  assert.match(second.textContent, /Pasta: Gravações/);
  assert.doesNotMatch(first.textContent, /Pasta: Gravações/);
  await chooseFolder.onclick();
  nodes.get('drive-google-settings').onclick();
  assert.equal(picker.open, false);
});
