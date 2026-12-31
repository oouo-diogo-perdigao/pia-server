import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { handleTravelrpgAuthorize } from '../src/travelrpg_web.js';
import { workspaceHtml } from '../src/workspace_ui.js';

const template = readFileSync(new URL('../web/index.html', import.meta.url), 'utf8');
const html = workspaceHtml(template);
const js = readFileSync(new URL('../web/ui.js', import.meta.url), 'utf8');

function mockRes() {
  return {
    statusCode: null,
    headers: {},
    body: '',
    writeHead(status, headers = {}) {
      this.statusCode = status;
      this.headers = headers;
    },
    end(chunk = '') {
      this.body += chunk;
    },
  };
}

function mockReq(method, { origin = 'https://pia.travelrpg.com', body = '' } = {}) {
  const req = Readable.from(body ? [Buffer.from(body)] : []);
  req.method = method;
  req.headers = { origin, cookie: '__Host-pia_session=abc' };
  return req;
}

const rawBody = async (req) => {
  const parts = [];
  for await (const chunk of req) parts.push(chunk);
  return Buffer.concat(parts);
};

test('autorização TravelRPG: login, renderização, escape, sem Pro, expirado, aprovar, cancelar e Origin inválido', async () => {
  const token = 'A'.repeat(43);
  const origin = 'https://pia.travelrpg.com';
  const baseDeps = {
    token,
    login: undefined,
    origin,
    begin: (_req, res, dest) => {
      res.writeHead(302, { Location: '/oauth?dest=' + dest });
      res.end();
    },
    identify: async () => ({ id: '1', email: 'narrador@example.test', pro: true, server_processing: true }),
    cookie: () => 'session-token',
    rawBody,
    linkRequest: async () => ({ travelUserHint: 'Mestre <script>alert(1)</script>', state: 'st1' }),
    approve: async () => 'https://fe-dev.travelrpg.com/integrations/pia?code=c1&state=st1',
    deny: async () => 'https://fe-dev.travelrpg.com/integrations/pia?error=access_denied&state=st1',
  };

  // GET /login redireciona para Google OAuth com retorno para a autorização
  {
    const res = mockRes();
    await handleTravelrpgAuthorize(mockReq('GET'), res, { ...baseDeps, login: '/login' });
    assert.equal(res.statusCode, 302);
    assert.equal(res.headers.Location, '/oauth?dest=/integrations/travelrpg/authorize/' + token);
  }

  // GET sem sessão mostra tela padrão de login Google
  {
    const res = mockRes();
    await handleTravelrpgAuthorize(mockReq('GET'), res, { ...baseDeps, identify: async () => null });
    assert.equal(res.statusCode, 200);
    assert.match(res.body, /Entrar na PIA Server/);
    assert.match(res.body, /Continuar com Google/);
    assert.match(res.body, new RegExp(`/integrations/travelrpg/authorize/${token}/login`));
  }

  // GET com sessão Pro escapa texto externo e não mostra aviso de Plano Padrão
  {
    const res = mockRes();
    await handleTravelrpgAuthorize(mockReq('GET'), res, baseDeps);
    assert.equal(res.statusCode, 200);
    assert.match(res.body, /Vincular conta ao TravelRPG/);
    assert.match(res.body, /narrador@example\.test/);
    assert.doesNotMatch(res.body, /<script>alert\(1\)<\/script>/);
    assert.match(res.body, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
    assert.match(res.body, /Autorizar vínculo/);
    assert.match(res.body, /Cancelar/);
    assert.doesNotMatch(res.body, /Plano Padrão/);
  }

  // GET sem Pro também não mostra aviso de Plano Padrão
  {
    const res = mockRes();
    await handleTravelrpgAuthorize(mockReq('GET'), res, {
      ...baseDeps,
      identify: async () => ({ id: '1', email: 'padrao@example.test', pro: false, server_processing: false }),
    });
    assert.equal(res.statusCode, 200);
    assert.doesNotMatch(res.body, /class="status-warning"/);
    assert.doesNotMatch(res.body, /Plano Padrão/);
  }

  // GET com token expirado/inválido mostra mensagem de erro
  {
    const res = mockRes();
    await handleTravelrpgAuthorize(mockReq('GET'), res, {
      ...baseDeps,
      linkRequest: async () => { throw new Error('expirado'); },
    });
    assert.equal(res.statusCode, 200);
    assert.match(res.body, /O pedido expirou ou é inválido/);
  }

  // POST autorizar redireciona 303 para URL devolvida por approve
  {
    const res = mockRes();
    let called = false;
    await handleTravelrpgAuthorize(mockReq('POST', { body: 'decision=approve' }), res, {
      ...baseDeps,
      approve: async (t, acc) => {
        called = true;
        assert.equal(t, token);
        assert.equal(acc.id, '1');
        return 'https://fe-dev.travelrpg.com/integrations/pia?code=ok&state=st1';
      },
    });
    assert.equal(called, true);
    assert.equal(res.statusCode, 303);
    assert.equal(res.headers.Location, 'https://fe-dev.travelrpg.com/integrations/pia?code=ok&state=st1');
  }

  // POST cancelar redireciona 303 para URL devolvida por deny
  {
    const res = mockRes();
    let called = false;
    await handleTravelrpgAuthorize(mockReq('POST', { body: 'decision=deny' }), res, {
      ...baseDeps,
      deny: async (t) => {
        called = true;
        assert.equal(t, token);
        return 'https://fe-dev.travelrpg.com/integrations/pia?error=access_denied&state=st1';
      },
    });
    assert.equal(called, true);
    assert.equal(res.statusCode, 303);
    assert.equal(res.headers.Location, 'https://fe-dev.travelrpg.com/integrations/pia?error=access_denied&state=st1');
  }

  // POST com Origin errado retorna 403 e não chama approve/deny
  {
    const res = mockRes();
    let called = false;
    await handleTravelrpgAuthorize(mockReq('POST', { origin: 'https://evil.example', body: 'decision=approve' }), res, {
      ...baseDeps,
      approve: async () => { called = true; return 'https://example.test'; },
      deny: async () => { called = true; return 'https://example.test'; },
    });
    assert.equal(called, false);
    assert.equal(res.statusCode, 403);
  }

  // POST com decisão ausente ou desconhecida retorna 400 e não chama approve/deny
  for (const body of ['', 'decision=other']) {
    const res = mockRes();
    let called = false;
    await handleTravelrpgAuthorize(mockReq('POST', { body }), res, {
      ...baseDeps,
      approve: async () => { called = true; return 'https://example.test'; },
      deny: async () => { called = true; return 'https://example.test'; },
    });
    assert.equal(called, false);
    assert.equal(res.statusCode, 400);
  }

  // Link de volta no erro (GET e POST) usa origem de PIA_TRAVELRPG_CALLBACK_URL e omite quando ausente/inválida
  {
    const previous = process.env.PIA_TRAVELRPG_CALLBACK_URL;
    try {
      process.env.PIA_TRAVELRPG_CALLBACK_URL = 'https://fe-dev.travelrpg.com/integrations/pia';
      const getRes = mockRes();
      await handleTravelrpgAuthorize(mockReq('GET'), getRes, {
        ...baseDeps,
        linkRequest: async () => { throw new Error('expirado'); },
      });
      assert.match(getRes.body, /<a href="https:\/\/fe-dev\.travelrpg\.com">Voltar ao TravelRPG<\/a>/);

      const postRes = mockRes();
      await handleTravelrpgAuthorize(mockReq('POST', { body: 'decision=approve' }), postRes, {
        ...baseDeps,
        approve: async () => { throw new Error('expirado'); },
      });
      assert.match(postRes.body, /<a href="https:\/\/fe-dev\.travelrpg\.com">Voltar ao TravelRPG<\/a>/);

      process.env.PIA_TRAVELRPG_CALLBACK_URL = 'not-a-url';
      const invalidEnvRes = mockRes();
      await handleTravelrpgAuthorize(mockReq('GET'), invalidEnvRes, {
        ...baseDeps,
        linkRequest: async () => { throw new Error('expirado'); },
      });
      assert.doesNotMatch(invalidEnvRes.body, /Voltar ao TravelRPG/);

      delete process.env.PIA_TRAVELRPG_CALLBACK_URL;
      const noEnvRes = mockRes();
      await handleTravelrpgAuthorize(mockReq('POST', { body: 'decision=deny' }), noEnvRes, {
        ...baseDeps,
        deny: async () => { throw new Error('expirado'); },
      });
      assert.doesNotMatch(noEnvRes.body, /Voltar ao TravelRPG/);
    } finally {
      if (previous === undefined) delete process.env.PIA_TRAVELRPG_CALLBACK_URL;
      else process.env.PIA_TRAVELRPG_CALLBACK_URL = previous;
    }
  }
});

test('web/auth-form.js bloqueia envio duplo e desabilita botões com "Autorizando…" após submit', async () => {
  const authFormJs = readFileSync(new URL('../web/auth-form.js', import.meta.url), 'utf8');
  const approveBtn = { value: 'approve', textContent: 'Autorizar vínculo', disabled: false };
  const denyBtn = { value: 'deny', textContent: 'Cancelar', disabled: false };
  let submitHandler = null;
  const form = {
    addEventListener(event, handler) {
      if (event === 'submit') submitHandler = handler;
    },
    querySelectorAll(selector) {
      return selector === 'button' ? [approveBtn, denyBtn] : [];
    },
  };
  runInNewContext(authFormJs, {
    setTimeout,
    document: {
      querySelectorAll: (selector) => (selector === 'form.pia-auth-actions' ? [form] : []),
    },
  });

  assert.ok(submitHandler, 'Listener de submit não registrado');

  let firstPrevented = false;
  submitHandler({ submitter: approveBtn, preventDefault() { firstPrevented = true; } });
  assert.equal(firstPrevented, false);
  // Botões ainda habilitados síncronamente para o navegador enviar decision
  assert.equal(approveBtn.disabled, false);

  let secondPrevented = false;
  submitHandler({ submitter: approveBtn, preventDefault() { secondPrevented = true; } });
  assert.equal(secondPrevented, true);

  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(approveBtn.disabled, true);
  assert.equal(denyBtn.disabled, true);
  assert.equal(approveBtn.textContent, 'Autorizando…');
  assert.equal(denyBtn.textContent, 'Cancelar');
});

class Element {
  constructor(tag) {
    this.tag = tag;
  }
  disabled = false;
  hidden = false;
  checked = false;
  attributes = new Map();
  children = [];
  dataset = {};
  value = '';
  classList = { toggle() {} };
  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this.children = children; }
  set textContent(text) { this.children = [text]; }
  get textContent() { return this.children.map((n) => n.textContent ?? n).join(''); }
  setAttribute(k, v) { this.attributes.set(k, v); }
  getAttribute(k) { return this.attributes.get(k); }
  removeAttribute(k) { this.attributes.delete(k); }
  addEventListener() {}
  focus() {}
  showModal() { this.open = true; }
  close(value = '') { this.open = false; this.returnValue = value; this.onclose?.(); }
  click() { if (!this.disabled) return this.onclick?.({ currentTarget: this }); }
}

function simulateConnectorsUi(handler) {
  const makeElement = (tag) => new Element(tag);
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
  const connectors = ['google', 'microsoft', 'storage', 'discord', 'taverns', 'travelrpg']
    .map((connector) => Object.assign(makeElement('button'), { dataset: { connector } }));
  const panels = ['google', 'microsoft', 'storage', 'discord', 'taverns', 'travelrpg']
    .map((connectorPanel) => Object.assign(makeElement('div'), { dataset: { connectorPanel } }));
  const links = ['recordings', 'connectors'].map((page) => Object.assign(makeElement('a'), { hash: '#' + page }));
  const location = { hash: '#connectors/travelrpg' };
  const connectorState = { google: [], microsoft: [], objectStorage: [], taverns: { configured: false }, discord: { configured: false } };

  const fetchMock = async (url, options = {}) => {
    const path = url.replace('/api/', '');
    const data = options.body && JSON.parse(options.body);
    const custom = await handler(path, data);
    if (custom?.__status && custom.__status >= 400) {
      return { ok: false, status: custom.__status, json: async () => ({ error: custom.error || 'Erro' }) };
    }
    const body = custom ?? ({ connectors: connectorState, devices: [] }[path] || { ok: true });
    return { ok: true, status: 200, json: async () => structuredClone(body) };
  };

  const ui = runInNewContext(js.replace(/\bexport\s*\{[^}]+\};/, '') + '\n({ navigate, refreshConnectors })', {
    fetch: fetchMock,
    location,
    URLSearchParams,
    Option: class { constructor(text, value) { this.text = text; this.value = value; } },
    window: { addEventListener() {}, confirm: () => true },
    document: {
      body: makeElement('body'),
      getElementById: element,
      createElement: makeElement,
      addEventListener() {},
      querySelector: () => null,
      querySelectorAll: (selector) => {
        if (selector === '[data-connector]') return connectors;
        if (selector === '[data-connector-panel]') return panels;
        if (selector.startsWith('aside ')) return links;
        return [];
      },
    },
    globalThis: { __PIA_UI_TEST__: true },
  });

  return { ui, element, panels };
}

test('aba #connectors/travelrpg: vazio, vinculado, sem Pro, erro com reversão no toggle e desvínculo', async () => {
  let integration = {
    linked: false,
    travelUserHint: null,
    linkedAt: null,
    enabled: false,
    pro: true,
    serverProcessing: true,
    workerReady: true,
    eligible: false,
    reason: 'not_linked',
  };
  let failToggle = false;
  let unlinkedCalled = false;

  const { ui, element, panels } = simulateConnectorsUi(async (path, data) => {
    if (path === 'integrations/travelrpg' && !data) return integration;
    if (path === 'integrations/travelrpg' && data) {
      if (failToggle) return { __status: 500, error: 'Falha simulada' };
      integration = { ...integration, enabled: data.enabled };
      return integration;
    }
    if (path === 'integrations/travelrpg/unlink') {
      unlinkedCalled = true;
      integration = { ...integration, linked: false, enabled: false };
      return { ok: true };
    }
    return null;
  });

  // 1. Estado vazio
  ui.navigate();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(panels.find((p) => p.dataset.connectorPanel === 'travelrpg').hidden, false);
  assert.equal(element('travelrpg-empty').hidden, false);
  assert.equal(element('travelrpg-linked').hidden, true);
  assert.equal(element('travelrpg-state').textContent, '');

  // 2. Estado vinculado sem Pro: aparece como ativo, sem aviso
  integration = {
    linked: true,
    travelUserHint: 'Mestre',
    linkedAt: '2026-12-31T02:00:00.000Z',
    enabled: true,
    pro: false,
    serverProcessing: false,
    workerReady: true,
    eligible: true,
    reason: null,
  };
  ui.navigate();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.doesNotMatch(html, /travelrpg-plan-warning/);
  assert.equal(element('travelrpg-empty').hidden, true);
  assert.equal(element('travelrpg-linked').hidden, false);
  assert.equal(element('travelrpg-state').textContent, '· ativo');
  assert.match(element('travelrpg-summary').textContent, /Mestre/);
  assert.equal(element('travelrpg-enabled').checked, true);

  // 3. Toggle desligar com sucesso -> pausado
  element('travelrpg-enabled').checked = false;
  await element('travelrpg-enabled').onchange();
  assert.equal(element('travelrpg-state').textContent, '· pausado');
  assert.equal(element('feedback').textContent, 'Integração com TravelRPG pausada.');

  // 4. Toggle ligar com erro -> reverte checkbox e mostra erro
  failToggle = true;
  element('travelrpg-enabled').checked = true;
  await element('travelrpg-enabled').onchange();
  assert.equal(element('travelrpg-enabled').checked, false);
  assert.equal(element('travelrpg-state').textContent, '· pausado');
  assert.match(element('travelrpg-feedback').textContent, /Não foi possível atualizar a integração com TravelRPG/);

  // 5. Desvincular via diálogo #discord-confirm
  const confirmPromise = element('travelrpg-unlink').click();
  assert.equal(element('discord-confirm').open, true);
  assert.equal(element('discord-confirm-title').textContent, 'Desvincular TravelRPG?');
  assert.equal(element('discord-confirm-action').textContent, 'Desvincular');
  element('discord-confirm').close('confirm');
  await confirmPromise;

  assert.equal(unlinkedCalled, true);
  assert.equal(element('travelrpg-empty').hidden, false);
  assert.equal(element('travelrpg-linked').hidden, true);
  assert.equal(element('travelrpg-state').textContent, '');
  assert.equal(element('feedback').textContent, 'Vínculo com TravelRPG removido.');
});
