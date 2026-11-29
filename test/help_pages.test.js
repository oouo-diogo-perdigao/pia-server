import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { DISCORD_BOT_INSTALL_URL, helpFiles, renderChangelogPage, renderGuidesPage } from '../src/help_pages.js';
import { publicResponse } from '../src/public_files.js';
import { workspaceHtml } from '../src/workspace_ui.js';

const indexHtml = readFileSync(new URL('../web/index.html', import.meta.url), 'utf8');

test('0009: /changelog e /ajuda são servidos publicamente com conteúdo de versões, guias e link do PIA Bot', () => {
  const files = new Map(helpFiles());
  const changelogRes = publicResponse('GET', '/changelog', files);
  assert.equal(changelogRes?.status, 200);
  assert.equal(changelogRes?.headers['Content-Type'], 'text/html; charset=utf-8');
  assert.match(changelogRes.body, /Novidades da PIA \(Changelog\)/);
  assert.match(changelogRes.body, /\/bless/);
  assert.match(changelogRes.body, /https:\/\/pia\.travelrpg\.com\/discord-pia-bot/);

  const helpRes = publicResponse('GET', '/ajuda', files);
  assert.equal(helpRes?.status, 200);
  assert.equal(helpRes?.headers['Content-Type'], 'text/html; charset=utf-8');
  assert.match(helpRes.body, /Guias de Uso: MCP, PIA Bot e PIA Desktop/);
  assert.match(helpRes.body, /\/bless/);
  assert.match(helpRes.body, /Emitir token MCP/);
  assert.match(helpRes.body, /PIA Desktop/);
  assert.ok(helpRes.body.includes(DISCORD_BOT_INSTALL_URL));
});

test('0009: workspaceHtml inclui menu #help, links antes/depois do login e endereço do PIA Bot', () => {
  const rendered = workspaceHtml(indexHtml);
  assert.doesNotMatch(rendered, /\{\{help-section\}\}/);
  assert.match(rendered, /href="#help"/);
  assert.match(rendered, /id="help-guides" data-page="help"/);
  assert.match(rendered, /href="\/changelog"/);
  assert.match(rendered, /href="\/ajuda"/);
  assert.ok(rendered.includes(DISCORD_BOT_INSTALL_URL));
  assert.ok(renderChangelogPage().includes(DISCORD_BOT_INSTALL_URL));
  assert.ok(renderGuidesPage().includes(DISCORD_BOT_INSTALL_URL));
});
