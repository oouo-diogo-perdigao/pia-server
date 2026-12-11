import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { workspaceHtml } from '../src/workspace_ui.js';

const template = readFileSync(new URL('../web/index.html', import.meta.url), 'utf8');
const html = workspaceHtml(template);
const css = readFileSync(new URL('../web/style.css', import.meta.url), 'utf8');
const js = readFileSync(new URL('../web/ui.js', import.meta.url), 'utf8');
const guildId = '100000000000000001';
const channelId = '100000000000000002';
const noticeChannelId = '100000000000000003';
const roleId = '100000000000000004';

class Element {
  constructor(tag, focusState) {
    this.tag = tag;
    this.focusState = focusState;
  }
  #disabled = false;
  attributes = new Map();
  listeners = new Map();
  children = [];
  dataset = {};
  value = '';
  classList = { toggle() {} };
  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this.children = children; }
  set textContent(text) { this.children = [text]; }
  get textContent() { return this.children.map((node) => node.textContent ?? node).join(''); }
  setAttribute(key, value) { this.attributes.set(key, value); }
  getAttribute(key) { return this.attributes.get(key); }
  removeAttribute(key) { this.attributes.delete(key); }
  addEventListener(event, listener) { this.listeners.set(event, listener); }
  get disabled() { return this.#disabled; }
  set disabled(value) {
    this.#disabled = value;
    if (value && this.focusState.active === this) this.focusState.active = null;
  }
  focus() {
    if (!this.disabled) this.focusState.active = this;
  }
  showModal() { this.open = true; }
  close(value = '') { this.open = false; this.returnValue = value; this.onclose?.(); }
  click() {
    if (!this.disabled) return this.onclick?.({ currentTarget: this });
  }
  change(value) { this.value = value; this.listeners.get('input')?.(); }
}

function simulate(handler, status = {}) {
  const focus = { active: null };
  const makeElement = (tag) => new Element(tag, focus);
  const body = makeElement('body');
  const nodes = new Map(Array.from(html.matchAll(/<(\w+)[^>]*?\bid="([^"]+)"[^>]*>/g), ([markup, tag, id]) => {
    const node = makeElement(tag);
    node.type = markup.match(/\btype="([^"]+)"/)?.[1] || '';
    return [id, node];
  }));
  const element = (id) => {
    assert.ok(nodes.has(id), 'Controle desconhecido: ' + id);
    return nodes.get(id);
  };
  element('icon-eye-template').content = { cloneNode: () => makeElement('svg') };
  const connectors = ['google', 'discord', 'taverns'].map((connector) => Object.assign(makeElement('button'), { dataset: { connector } }));
  const links = ['recordings', 'connectors'].map((page) => Object.assign(makeElement('a'), { hash: '#' + page }));
  const location = { hash: '#connectors' };
  const requests = [];
  const state = { email: 'qa@example.test', recordings: [], ...status };
  const connectorState = { google: [], microsoft: [], objectStorage: [], taverns: { configured: true }, discord: { configured: true } };
  const api = async (url, options = {}) => {
    const path = url.replace('/api/', '');
    const data = options.body && JSON.parse(options.body);
    requests.push({ path, data });
    const custom = await handler(path, data);
    const body = custom ?? ({ status: state, connectors: connectorState, devices: [] }[path] || { ok: true });
    return { ok: !body.error, status: body.error ? 400 : 200, json: async () => structuredClone(body) };
  };
  const ui = runInNewContext(js.replace(/\bexport\s*\{[^}]+\};/, '') + '\n({ refresh, refreshConnectors, navigate })', {
    fetch: api, location, URLSearchParams, Option: class { constructor(text, value) { this.text = text; this.value = value; } },
    window: { addEventListener() {}, confirm: () => true },
    document: {
      body, get activeElement() { return focus.active ?? body; },
      getElementById: element, createElement: makeElement, addEventListener() {}, querySelector: () => null,
      querySelectorAll: (selector) => selector === '[data-connector]' ? connectors : selector.startsWith('aside ') ? links : [],
    },
    globalThis: { __PIA_UI_TEST__: true },
  });
  return { ui, element, location, select: (name) => connectors.find((node) => node.dataset.connector === name).click(), requests, state, connectorState, focus };
}

function find(node, predicate) {
  if (predicate(node)) return node;
  for (const child of node.children ?? []) {
    const match = find(child, predicate);
    if (match) return match;
  }
}
const button = (node, label) => find(node, (candidate) => candidate.tag === 'button' && candidate.textContent === label);
const tokenInput = (node) => find(node, (candidate) => candidate.tag === 'input' && candidate.autocomplete === 'new-password');
const eye = (node) => find(node, (candidate) => candidate.attributes?.has('aria-pressed'));
const selectFolder = (node) => button(node, 'Escolher pasta de gravações').click();
const deferred = () => {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
};
const bot = (slot, name, extras = {}) => ({ slot, name, connected: true, guilds: [], ...extras });
const guild = (name, extras = {}) => ({ id: guildId, name, ownLink: true, present: true, rules: [], ...extras });

test('a aba Gravações mantém o processamento e o único seletor Drive fica em Conectores Discord', () => {
  const recording = html.slice(html.indexOf('id="recordings-processing"'), html.indexOf('data-page="mcp"'));
  assert.match(recording, /id="recordings-processing"/);
  assert.match(recording, /id="processed-sessions"/);
  assert.doesNotMatch(recording, /id="(?:drive-picker|recording-destination|drive|connections|folder|rules|example|save-rules|discord-bot-rules|recordings)"/);
  assert.equal(Array.from(html.matchAll(/id="drive-picker"/g)).length, 1);
  const discord = html.slice(html.indexOf('data-connector-panel="discord"'), html.indexOf('data-connector-panel="taverns"'));
  assert.match(discord, /id="drive-picker"/);
  assert.doesNotMatch(discord, /id="(?:discord|discord-channel|discord-link|save-discord|discord-test|discord-remove)"/);
  assert.match(css, /\.discord-bot-columns\s*\{[^}]*grid-template-columns: repeat\(2,/);
  assert.match(css, /@media \(max-width: 760px\)\s*\{\s*\.discord-bot-columns \{ grid-template-columns: minmax\(0, 1fr\)/);
});

test('a PIA originalmente vinculada vê o aviso mesmo sem um card do bot compartilhado', async () => {
  const page = simulate(() => undefined, { discordBots: [], sharedDiscordLinkInReview: true });
  page.select('discord');
  await page.ui.refresh();
  assert.equal(page.element('discord-shared-review').hidden, false);
  assert.equal(find(page.element('discord-bots'), (node) => node.tag === 'fieldset'), undefined);
  page.state.sharedDiscordLinkInReview = false;
  await page.ui.refresh();
  assert.equal(page.element('discord-shared-review').hidden, true);
});

test('aviso de revisão descreve apenas o card sinalizado e acompanha o bot após atualização', async () => {
  const legacySlot = 'e2d3171b-c22b-4d30-aed7-ed24778c7f8d';
  const main = bot('primary', 'Bot A', { guilds: [guild('Servidor A')], reviewPending: false });
  const legacy = bot(legacySlot, 'Bot B', { guilds: [guild('Servidor B')], reviewPending: true });
  const page = simulate(() => undefined, { discordBots: [main, legacy] });
  const noticeIn = (card) => find(card, (node) => node.getAttribute?.('role') === 'note');
  const cards = () => page.element('discord-bots').children;
  page.select('discord');
  await page.ui.refresh();

  const [cardA, cardB] = cards();
  assert.equal(noticeIn(cardA), undefined);
  assert.equal(cardA.getAttribute('aria-describedby'), undefined);
  const notice = noticeIn(cardB);
  assert.ok(notice);
  assert.equal(cardB.getAttribute('aria-describedby'), notice.id);
  assert.equal(notice.getAttribute('tabindex'), undefined);
  assert.equal(notice.onclick, undefined);
  assert.match(notice.textContent, /Vínculo antigo inativo, aguardando revisão\./);
  assert.match(notice.textContent, /recuperar o canal, os cargos e as regras/);
  assert.match(notice.textContent, /novo \/bless no mesmo servidor com o bot escolhido/);
  assert.match(notice.textContent, /confirme na conta PIA originalmente vinculada/);
  assert.doesNotMatch(notice.textContent, /Servidor A|Servidor B|Bot A|Bot B|[\w.+-]+@[\w.-]+/);
  assert.equal(button(cardB, 'Salvar bot').getAttribute('tabindex'), undefined);

  const serverA = find(cardA, (node) => node.tag === 'details');
  serverA.open = true;
  page.state.discordBots = [{ ...legacy, reviewPending: false }, { ...main, reviewPending: true }];
  await page.element('refresh-discord-bots').click();
  const [updatedB, updatedA] = cards();
  assert.equal(noticeIn(updatedB), undefined);
  assert.equal(updatedB.getAttribute('aria-describedby'), undefined);
  assert.equal(updatedA.getAttribute('aria-describedby'), noticeIn(updatedA).id);
  assert.notEqual(noticeIn(updatedA).id, notice.id);
  assert.equal(find(updatedA, (node) => node.tag === 'details').open, true);
  assert.equal(find(updatedB, (node) => node.tag === 'details').open, false);

  page.state.discordBots = [{ ...main, reviewPending: 'true' }, bot(legacySlot, 'Bot B')];
  await page.ui.refresh();
  for (const card of cards()) {
    assert.equal(noticeIn(card), undefined);
    assert.equal(card.getAttribute('aria-describedby'), undefined);
  }
});

test('revela tokens por slot e pelo Taverns; preserva digitação e não reenvia credencial apenas revelada', async () => {
  const page = simulate((path, data) => path === 'connectors/bot-credential' ? {
    token: 'credencial-fictícia-' + (data.slot || data.provider),
  } : undefined, { discordBots: [bot('primary', 'Bot A'), bot('dark', 'Bot B')] });
  page.select('discord');
  await page.ui.refresh();
  await page.ui.refreshConnectors();
  let [first, second] = page.element('discord-bots').children;
  assert.equal(tokenInput(first).placeholder, '********');
  assert.equal(tokenInput(first).value, '');
  assert.equal(tokenInput(first).type, 'password');
  assert.deepEqual(page.requests.filter(({ path }) => path === 'connectors/bot-credential'), []);
  await eye(first).click();
  assert.equal(tokenInput(first).value, 'credencial-fictícia-primary');
  assert.equal(tokenInput(second).value, '');
  assert.equal(eye(first).getAttribute('aria-pressed'), 'true');
  await button(first, 'Salvar bot').click();
  assert.deepEqual(page.requests.find(({ path }) => path === 'discord').data, { slot: 'primary', name: 'Bot A', token: '' });
  [first, second] = page.element('discord-bots').children;
  await eye(first).click();
  await eye(first).click();
  assert.equal(tokenInput(first).value, '');
  await eye(second).click();
  tokenInput(second).change('credencial-editada-fictícia');
  await eye(second).click();
  assert.equal(tokenInput(second).type, 'password');
  assert.equal(tokenInput(second).value, 'credencial-editada-fictícia');
  await button(second, 'Salvar bot').click();
  assert.deepEqual(page.requests.filter(({ path }) => path === 'discord').at(-1).data,
    { slot: 'dark', name: 'Bot B', token: 'credencial-editada-fictícia' });

  page.element('discord-new-token').change('novo-token-fictício');
  await page.element('discord-new-token-reveal').click();
  assert.equal(page.element('discord-new-token').type, 'text');
  page.select('taverns');
  assert.equal(page.element('discord-new-token').type, 'password');
  const tavernsEye = page.element('taverns-reveal');
  const tavernsToken = page.element('taverns-token');
  assert.equal(tavernsEye.hidden, false);
  await tavernsEye.click();
  assert.equal(tavernsToken.value, 'credencial-fictícia-taverns');
  assert.deepEqual(page.requests.at(-1).data, { provider: 'taverns' });
  await tavernsEye.click();
  assert.equal(tavernsToken.value, '');
  page.connectorState.taverns.configured = false;
  await page.ui.refreshConnectors();
  assert.equal(tavernsEye.hidden, true);
  tavernsToken.change('digitado');
  assert.equal(tavernsEye.hidden, false);
  const requestsBefore = page.requests.length;
  await tavernsEye.click();
  assert.equal(tavernsToken.type, 'text');
  assert.equal(page.requests.length, requestsBefore);
});

test('revelação assíncrona no Discord mantém foco e bloqueia uma segunda consulta', async () => {
  const response = deferred();
  const page = simulate((path) => {
    if (path === 'connectors/bot-credential') return response.promise;
  }, { discordBots: [bot('primary', 'Bot A'), bot('dark', 'Bot B')] });
  page.select('discord');
  await page.ui.refresh();
  const [first, second] = page.element('discord-bots').children;
  const toggle = eye(first);
  toggle.focus();

  const revealing = toggle.click();
  assert.equal(page.focus.active, toggle);
  assert.equal(toggle.disabled, false);
  assert.equal(toggle.getAttribute('aria-disabled'), 'true');
  assert.equal(tokenInput(first).type, 'password');
  await toggle.click();
  assert.equal(page.requests.filter(({ path }) => path === 'connectors/bot-credential').length, 1);

  response.resolve({ token: 'fictício-bot-a' });
  await revealing;
  assert.equal(page.focus.active, toggle);
  assert.equal(toggle.getAttribute('aria-disabled'), undefined);
  assert.equal(toggle.getAttribute('aria-pressed'), 'true');
  assert.equal(tokenInput(first).value, 'fictício-bot-a');
  assert.equal(tokenInput(second).value, '');

  await toggle.click();
  assert.equal(page.focus.active, toggle);
  assert.equal(tokenInput(first).type, 'password');
  assert.equal(tokenInput(first).value, '');
});

test('erro assíncrono no Taverns mantém mascaramento, foco e possibilidade de tentar de novo', async () => {
  let response = deferred();
  const page = simulate((path) => {
    if (path === 'connectors/bot-credential') return response.promise;
  });
  page.select('taverns');
  await page.ui.refreshConnectors();
  const toggle = page.element('taverns-reveal');
  const token = page.element('taverns-token');
  const status = page.element('taverns-token-status');
  toggle.focus();
  const failing = toggle.click();
  assert.equal(page.focus.active, toggle);
  assert.match(status.textContent, /Carregando token/);
  response.resolve({ error: 'resposta fictícia indisponível' });
  await failing;
  assert.equal(page.focus.active, toggle);
  assert.equal(toggle.getAttribute('aria-disabled'), undefined);
  assert.equal(toggle.getAttribute('aria-pressed'), 'false');
  assert.equal(token.type, 'password');
  assert.equal(token.value, '');
  assert.match(status.textContent, /Não foi possível mostrar o token/);

  response = deferred();
  const retry = toggle.click();
  const save = page.element('taverns-save');
  save.focus();
  response.resolve({ token: 'fictício-taverns' });
  await retry;
  assert.equal(page.focus.active, save);
  assert.equal(toggle.getAttribute('aria-pressed'), 'true');
  assert.equal(token.value, 'fictício-taverns');
  assert.equal(status.textContent, '');
});

test('editar o campo durante a consulta cancela a revelação anterior sem limpar o estado da nova consulta', async () => {
  let response = deferred();
  const page = simulate((path) => {
    if (path === 'connectors/bot-credential') return response.promise;
  }, { discordBots: [bot('primary', 'Bot A')] });
  page.select('discord');
  await page.ui.refresh();
  const [card] = page.element('discord-bots').children;
  const toggle = eye(card);
  const token = tokenInput(card);
  const firstResponse = response;
  const firstReveal = toggle.click();
  token.change('fictício-editado');
  assert.equal(toggle.getAttribute('aria-disabled'), undefined);
  assert.equal(token.type, 'password');
  assert.equal(token.value, 'fictício-editado');

  token.change('');
  response = deferred();
  const secondReveal = toggle.click();
  firstResponse.resolve({ token: 'fictício-desatualizado' });
  await firstReveal;
  assert.equal(toggle.getAttribute('aria-disabled'), 'true');
  assert.equal(token.value, '');
  assert.equal(token.type, 'password');
  response.resolve({ token: 'fictício-atual' });
  await secondReveal;
  assert.equal(toggle.getAttribute('aria-disabled'), undefined);
  assert.equal(token.value, 'fictício-atual');
});

test('resposta pendente do Discord não afeta foco nem token quando o card é removido', async () => {
  const response = deferred();
  const page = simulate((path, data) => {
    if (path === 'connectors/bot-credential') return response.promise;
    if (path === 'discord' && data.remove) page.state.discordBots.shift();
  }, { discordBots: [bot('primary', 'Bot A'), bot('dark', 'Bot B')] });
  page.select('discord');
  await page.ui.refresh();
  const [first] = page.element('discord-bots').children;
  const oldToggle = eye(first);
  oldToggle.focus();
  const revealing = oldToggle.click();
  const remove = button(first, 'Remover bot');
  remove.focus();
  const cancelled = remove.click();
  page.element('discord-confirm').close('cancel');
  await cancelled;
  assert.equal(page.focus.active, remove);
  const removing = remove.click();
  page.element('discord-confirm').close('confirm');
  await removing;
  assert.equal(page.focus.active, page.element('refresh-discord-bots'));
  const [remaining] = page.element('discord-bots').children;
  const remainingToggle = eye(remaining);
  remainingToggle.focus();
  assert.match(remaining.textContent, /Bot B/);

  response.resolve({ token: 'fictício-bot-removido' });
  await revealing;
  assert.equal(page.focus.active, remainingToggle);
  assert.equal(oldToggle.getAttribute('aria-disabled'), undefined);
  assert.equal(oldToggle.getAttribute('aria-pressed'), 'false');
  assert.equal(tokenInput(first).value, '');
  assert.equal(tokenInput(remaining).value, '');
  assert.equal(tokenInput(remaining).type, 'password');
});

test('remover o último bot move o foco para Adicionar bot', async () => {
  const page = simulate((path, data) => {
    if (path === 'discord' && data.remove) page.state.discordBots = [];
  }, { discordBots: [bot('primary', 'Único')] });
  page.select('discord');
  await page.ui.refresh();
  const remove = button(page.element('discord-bots'), 'Remover bot');
  remove.focus();
  const removing = remove.click();
  page.element('discord-confirm').close('confirm');
  await removing;
  assert.equal(page.focus.active, page.element('add-discord-bot'));
});

test('respostas atrasadas de tokens são descartadas ao trocar de conector, navegar ou atualizar os cards', async () => {
  const pending = [];
  const page = simulate((path) => {
    if (path === 'connectors/bot-credential') return pending.at(-1).promise;
  }, { discordBots: [bot('primary', 'Bot A'), bot('dark', 'Bot B')] });
  page.select('discord');
  await page.ui.refresh();
  await page.ui.refreshConnectors();
  let [first, second] = page.element('discord-bots').children;
  pending.push(deferred());
  eye(first).focus();
  const revealFirst = eye(first).click();
  assert.equal(eye(first).getAttribute('aria-disabled'), 'true');
  page.select('taverns');
  page.element('taverns-reveal').focus();
  pending[0].resolve({ token: 'atrasado-discord' });
  await revealFirst;
  assert.equal(tokenInput(first).value, '');
  assert.equal(tokenInput(first).type, 'password');
  assert.equal(page.focus.active, page.element('taverns-reveal'));

  pending.push(deferred());
  const revealTaverns = page.element('taverns-reveal').click();
  page.location.hash = '#recordings';
  page.ui.navigate();
  pending[1].resolve({ token: 'atrasado-taverns' });
  await revealTaverns;
  assert.equal(page.element('taverns-token').value, '');

  page.location.hash = '#connectors';
  page.select('discord');
  pending.push(deferred());
  const revealSecond = eye(second).click();
  await page.ui.refresh();
  const [, refreshedSecond] = page.element('discord-bots').children;
  pending[2].resolve({ token: 'atrasado-bot-b' });
  await revealSecond;
  assert.equal(tokenInput(second).value, '');
  assert.equal(tokenInput(refreshedSecond).value, '');
});

test('isola gravações, regras e remoção de todos os bots, inclusive do slot migrado', async () => {
  let savedRules;
  const page = simulate((path, data) => {
    if (path === 'discord/guild' && data.rules) {
      savedRules = data.rules;
      return { ok: true };
    }
    if (path === 'discord' && data.remove) page.state.discordBots = page.state.discordBots.filter(({ slot }) => slot !== data.slot);
  }, {
    discordBots: [
      bot('primary', 'Bot A', { guilds: [guild('Servidor A', { defaultChannelId: noticeChannelId })] }),
      bot('dark', 'Bot B', { guilds: [guild('Servidor B'), guild('Servidor externo', { id: 'externo', linked: true, ownLink: false })] }),
    ],
    recordings: [
      { state: 'recording', channelId, name: 'Sessão A' },
      { botSlot: 'dark', state: 'queued', name: 'Sessão B', lastError: 'Envio interrompido' },
      { botSlot: 'dark', state: 'queued', name: 'Publicada', publication: { status: 'published' } },
    ],
  });
  page.select('discord');
  await page.ui.refresh();
  let [first, second] = page.element('discord-bots').children;
  assert.match(first.textContent, /Sessão A/);
  assert.doesNotMatch(first.textContent, /Sessão B/);
  assert.match(second.textContent, /Sessão B.*Falha no envio ou processamento.*Envio interrompido/s);
  assert.doesNotMatch(second.textContent, /Sessão A|Publicada/);
  assert.equal(button(second, 'Encerrar gravação'), undefined);
  await button(first, 'Encerrar gravação').click();
  assert.deepEqual(page.requests.find(({ path }) => path === 'recordings/stop').data, { channelId });

  [first, second] = page.element('discord-bots').children;
  const details = find(first, ({ tag }) => tag === 'details');
  details.open = true;
  const editor = find(details, ({ tag }) => tag === 'textarea');
  await button(details, 'Inserir exemplo').click();
  const [example] = JSON.parse(editor.value);
  assert.deepEqual(example.triggerRoles, []);
  editor.change(JSON.stringify([{ ...example, channelId, triggerRoles: [roleId, roleId] }]));
  await button(details, 'Salvar regras').click();
  assert.equal(editor.getAttribute('aria-invalid'), 'true');
  assert.equal(savedRules, undefined);
  const keepDraft = button(details, 'Inserir exemplo').click();
  page.element('discord-confirm').close('cancel');
  await keepDraft;
  assert.deepEqual(JSON.parse(editor.value)[0].triggerRoles, [roleId, roleId]);
  editor.change(JSON.stringify([{ ...example, channelId, triggerRoles: [roleId] }]));
  await button(details, 'Salvar regras').click();
  assert.deepEqual(savedRules[0].triggerRoles, [roleId]);
  assert.deepEqual(page.requests.find(({ path }) => path === 'discord/guild').data, { slot: 'primary', guildId, rules: savedRules });
  [first, second] = page.element('discord-bots').children;
  assert.equal(find(first, ({ tag }) => tag === 'details').open, true);
  assert.equal(find(second, ({ tag }) => tag === 'details').open, false);
  const external = find(second, (node) => node.tag === 'details' && node.textContent.includes('Servidor externo'));
  assert.equal(find(external, ({ tag }) => tag === 'textarea'), undefined);
  const remove = button(first, 'Remover bot').click();
  assert.equal(page.element('discord-confirm-title').textContent, 'Remover Bot A?');
  page.element('discord-confirm').close('confirm');
  await remove;
  assert.deepEqual(page.requests.find(({ path }) => path === 'discord').data, { slot: 'primary', remove: true });
  assert.doesNotMatch(page.element('discord-bots').textContent, /Bot A/);
});

test('o seletor usa conta e pasta do bot ativo e ignora consultas e salvamentos de outro contexto', async () => {
  const listA = deferred();
  const enteredA = deferred();
  const saveB = deferred();
  let waitForA = true;
  let failForA = false;
  const page = simulate((path, data) => {
    if (path.startsWith('recording-folder?')) return { id: 'inexistente', path: ['Resposta desatualizada'] };
    if (path === 'recording-folders') {
      if (data.identity === 'conta-a' && waitForA) {
        enteredA.resolve();
        return listA.promise;
      }
      return { current: { id: data.identity + '-pasta', writable: true }, folders: [{ id: data.identity, name: data.identity }], cursor: null };
    }
    if (path === 'recording-folder') {
      if (data.slot === 'dark') return saveB.promise;
      if (failForA) return { error: 'Falha simulada' };
      return { id: 'nova-a', name: data.name, slot: 'primary', driveAccount: 'conta-a' };
    }
  }, { discordBots: [
    bot('primary', 'Bot A', { folderId: 'antiga-a', folderName: 'Pasta A', recordingDriveAccount: 'conta-a' }),
    bot('dark', 'Bot B', { folderId: 'antiga-b', folderName: 'Pasta B', recordingDriveAccount: 'conta-b' }),
  ] });
  page.connectorState.google = [{ id: 'conta-a', email: 'a@example.test' }, { id: 'conta-b', email: 'b@example.test' }];
  page.select('discord');
  await page.ui.refresh();
  await page.ui.refreshConnectors();
  const [first, second] = page.element('discord-bots').children;
  assert.match(first.textContent, /a@example.test.*Pasta A/s);
  assert.match(second.textContent, /b@example.test.*Pasta B/s);
  const waiting = selectFolder(first);
  await enteredA.promise;
  page.element('drive-close').click();
  await selectFolder(second);
  assert.equal(page.element('drive-account').value, 'conta-b');
  assert.equal(page.element('drive-folders').textContent, 'conta-b');
  listA.resolve({ current: { id: 'pasta-obsoleta', writable: true }, folders: [{ name: 'Pasta de outro bot' }] });
  await waiting;
  assert.equal(page.element('drive-folders').textContent, 'conta-b');
  const saving = page.element('drive-select').click();
  page.element('drive-close').click();
  waitForA = false;
  await selectFolder(first);
  assert.equal(page.element('drive-account').value, 'conta-a');
  saveB.resolve({ id: 'nova-b', name: 'Pasta Nova B', slot: 'dark', driveAccount: 'conta-b' });
  await saving;
  assert.equal(page.element('drive-picker').open, true);
  assert.match(page.element('drive-picker-title').textContent, /Bot A/);
  assert.match(first.textContent, /Pasta A/);
  assert.match(second.textContent, /Pasta Nova B/);
  failForA = true;
  page.element('drive-new-folder').value = 'Pasta Nova A';
  await page.element('drive-create').click();
  assert.equal(page.element('drive-picker').open, true);
  assert.match(first.textContent, /Pasta A/);
  assert.match(page.element('drive-picker-feedback').textContent, /Não foi possível salvar/);
  failForA = false;
  await page.element('drive-create').click();
  assert.equal(page.element('drive-picker').open, false);
  assert.match(first.textContent, /Pasta Nova A/);
  assert.match(second.textContent, /Pasta Nova B/);
  const destinations = page.requests.filter(({ path }) => path === 'recording-folder');
  assert.deepEqual(destinations[0].data, { slot: 'dark', identity: 'conta-b', folder: 'conta-b-pasta' });
  assert.deepEqual(destinations.at(-1).data, { slot: 'primary', identity: 'conta-a', folder: 'conta-a-pasta', name: 'Pasta Nova A' });
});

test('preserva os cards quando a atualização falha e invalida caminhos do Drive ao sair da aba', async () => {
  const oldPath = deferred();
  let fail = false;
  let folderReads = 0;
  const page = simulate((path) => {
    if (path === 'status' && fail) return { error: 'Falha simulada' };
    if (path === 'recording-folder?slot=primary') {
      folderReads++;
      return folderReads === 1 ? oldPath.promise : { id: 'pasta-a', path: ['Caminho novo'] };
    }
  }, { discordBots: [bot('primary', 'Bot A', { folderId: 'pasta-a', folderName: 'Pasta A' })] });
  page.select('discord');
  await page.ui.refresh();
  const [first] = page.element('discord-bots').children;
  fail = true;
  await page.element('refresh-discord-bots').click();
  assert.equal(page.element('discord-bots').children[0], first);
  assert.match(page.element('discord-bots-status').textContent, /Exibindo os últimos dados carregados/);

  page.location.hash = '#recordings';
  page.ui.navigate();
  oldPath.resolve({ id: 'pasta-a', path: ['Caminho antigo'] });
  await new Promise(setImmediate);
  assert.doesNotMatch(first.textContent, /Caminho antigo/);
  page.location.hash = '#connectors';
  page.select('discord');
  await new Promise(setImmediate);
  assert.match(first.textContent, /Caminho novo/);
});
