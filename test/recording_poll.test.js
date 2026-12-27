import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { ComponentType, PermissionFlagsBits, Routes } from 'discord.js';
import {
  addRecordingPollOption,
  closeRecordingPoll,
  getPersistedPollWinner,
  openRecordingPoll,
  optionVoteCount,
  recordingMetaPath,
  restoreRecordingPoll,
  selectPollWinner,
  toggleRecordingSeasonEnd,
  voteRecordingPoll,
} from '../src/recording_poll.js';
import {
  RecordingPanels,
  canParticipateInPoll,
  formatPollButtonLabel,
  recordingPanel,
} from '../src/recording_panel.js';
import { read, save } from '../src/state.js';

const RECORDING_ID = '11111111-2222-3333-4444-555555555555';
const GUILD_ID = '100000000000000001';
const VOICE_CHANNEL_ID = '100000000000000002';
const NOTICE_CHANNEL_ID = '100000000000000003';
const PANEL_MESSAGE_ID = '100000000000000004';
const AUTHOR_ID = '200000000000000001';
const USER_B = '200000000000000002';
const USER_C = '200000000000000003';

const sandbox = mkdtempSync(join(import.meta.dirname, '.pia-poll-tmp-'));
after(() => rmSync(sandbox, { recursive: true, force: true }));

function createFixtureDir(overrides = {}) {
  const dir = mkdtempSync(join(sandbox, 'case-'));
  const startedAt = '2026-11-19T12:00:00.000Z';
  const meta = {
    id: RECORDING_ID,
    name: 'Guild20261119120000000-voz.aup.zip',
    guildId: GUILD_ID,
    channelId: VOICE_CHANNEL_ID,
    noticeChannelId: NOTICE_CHANNEL_ID,
    panelMessageId: PANEL_MESSAGE_ID,
    startedAt,
    endedAt: '2026-11-19T13:00:00.000Z',
    durationMs: 3600000,
    requester: AUTHOR_ID,
    stoppedBy: { user: AUTHOR_ID },
    state: 'queued',
    tracks: [AUTHOR_ID, USER_B],
    members: {
      [AUTHOR_ID]: { joinedAt: startedAt },
      [USER_B]: { joinedAt: startedAt },
    },
    notes: [{ text: 'Momento épico na ponte', user: AUTHOR_ID, offsetMs: 120000 }],
    ...overrides,
  };
  save(recordingMetaPath(dir), meta);
  return { dir, meta, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

function createFakeClient() {
  const patches = [];
  return {
    patches,
    rest: {
      async patch(route, payload) {
        patches.push({ route, body: payload.body });
        return payload.body;
      },
    },
  };
}

function createInteraction({
  customId,
  userId = USER_B,
  bot = false,
  guildId = GUILD_ID,
  channelId = NOTICE_CHANNEL_ID,
  hasMember = true,
  canView = true,
  modal = false,
  modalLabel = '',
}) {
  const replies = [];
  const modals = [];
  const interaction = {
    customId,
    guildId,
    channelId,
    user: { id: userId, bot },
    member: hasMember ? { id: userId, roles: [] } : null,
    channel: {
      permissionsFor(member) {
        if (!member) return null;
        return {
          has(flag) {
            return flag === PermissionFlagsBits.ViewChannel ? canView : false;
          },
        };
      },
    },
    replied: false,
    isButton: () => !modal,
    isModalSubmit: () => modal,
    fields: {
      getTextInputValue(name) {
        if (name === 'label') return modalLabel;
        return '';
      },
    },
    async reply(payload) {
      this.replied = true;
      replies.push(payload);
    },
    async showModal(modalBuilder) {
      modals.push(typeof modalBuilder.toJSON === 'function' ? modalBuilder.toJSON() : modalBuilder);
    },
  };
  return { interaction, replies, modals };
}


test('new polls persist three distinct suggestions with no deadline or prior title', async (t) => {
  const { dir, cleanup } = createFixtureDir({ sessionTitle: 'Título antigo', sessionTitleBy: AUTHOR_ID });
  t.after(cleanup);
  const opened = await openRecordingPoll(dir, { suggestions: ['A', ' a ', null, 'B', 'C', 'D'] });
  assert.equal(opened.poll.endsAt, null);
  assert.deepEqual(opened.poll.options.map(({ label, kind, voters }) => [label, kind, voters]), [
    ['A', 'suggested', []], ['B', 'suggested', []], ['C', 'suggested', []],
  ]);

  const later = () => Date.parse(opened.poll.openedAt) + 86400000;
  const restored = await restoreRecordingPoll(dir, { now: later });
  assert.equal(restored.status, 'open');
  assert.equal(restored.remainingMs, null);
  assert.equal((await closeRecordingPoll(dir, { now: later })).pending, true);
  assert.deepEqual((await openRecordingPoll(dir, { suggestions: ['Outro'] })).poll, opened.poll);
});

test('fills missing suggestions with distinct, deterministic campaign and episode labels', async (t) => {
  const first = createFixtureDir();
  const second = createFixtureDir();
  t.after(first.cleanup);
  t.after(second.cleanup);
  const input = { suggestions: ['Nome', 'nome'], campaign: 'Dragões', season: 2, episode: 4 };
  const labels = async ({ dir }) => (await openRecordingPoll(dir, input)).poll.options.map(({ label }) => label);
  const result = await labels(first);
  assert.equal(new Set(result).size, 3);
  assert.match(result[1], /Dragões · Temporada 2 · Episódio 4/);
  assert.deepEqual(await labels(second), result);
});

test('first valid vote or custom submission wins under concurrent writes', async (t) => {
  for (const firstAction of ['vote', 'custom']) {
    const { dir, cleanup } = createFixtureDir();
    t.after(cleanup);
    const opened = await openRecordingPoll(dir, { suggestions: ['A', 'B', 'C'] });
    assert.equal((await voteRecordingPoll(dir, { optionId: 'unknown', userId: USER_B })).code, 'not_found');
    const vote = () => voteRecordingPoll(dir, { optionId: opened.poll.options[0].id, userId: USER_B });
    const custom = () => addRecordingPollOption(dir, { label: 'Personalizado', userId: USER_C });
    const [winner, loser] = await Promise.all(firstAction === 'vote' ? [vote(), custom()] : [custom(), vote()]);
    assert.equal(winner.closedNow, true);
    assert.equal(loser.code, 'closed');
    const expected = firstAction === 'vote' ?
      { label: 'A', kind: 'suggested', by: USER_B, reason: 'first_vote' } :
      { label: 'Personalizado', kind: 'custom', by: USER_C, reason: 'custom_submission' };
    const stored = getPersistedPollWinner(dir);
    assert.equal(stored.label, expected.label);
    assert.equal(stored.kind, expected.kind);
    assert.equal(stored.chosenBy, expected.by);
    assert.equal(stored.tieBreakReason, expected.reason);
    assert.equal(stored.votes, 1);
    assert.equal((await restoreRecordingPoll(dir)).closedNow, false);
  }
});

test('validates custom title length and accepts a name that matches a suggestion', async (t) => {
  for (const label of ['A', 'x'.repeat(100)]) {
    const { dir, cleanup } = createFixtureDir();
    t.after(cleanup);
    await openRecordingPoll(dir, { suggestions: ['A', 'B', 'C'] });
    for (const [invalid, code] of [['   ', 'empty'], ['x'.repeat(101), 'too_long']]) {
      assert.equal((await addRecordingPollOption(dir, { label: invalid, userId: USER_B })).code, code);
    }
    const selected = await addRecordingPollOption(dir, { label, userId: USER_B });
    assert.equal(selected.poll.options.length, 4);
    assert.equal(selected.winner.kind, 'custom');
    assert.equal(selected.winner.label, label);
  }
});

test('serializes season toggles with the first title decision and freezes the final value', async (t) => {
  const { dir, cleanup } = createFixtureDir();
  t.after(cleanup);
  const opened = await openRecordingPoll(dir, { suggestions: ['A', 'B', 'C'] });
  const first = toggleRecordingSeasonEnd(dir);
  const vote = voteRecordingPoll(dir, { optionId: opened.poll.options[0].id, userId: USER_B });
  const late = assert.rejects(toggleRecordingSeasonEnd(dir), /prazo/);
  assert.equal((await first).seasonEnd, true);
  assert.equal((await vote).meta.seasonEnd, true);
  await late;
  assert.equal(read(recordingMetaPath(dir), null).metadataEdited, true);
});

test('selectPollWinner enforces all 4 deterministic tie-break rules including zero-vote ties', () => {
  // 1. Vitória simples
  const w1 = selectPollWinner({
    options: [
      { id: 'opt-1', label: 'A', kind: 'custom', createdOrder: 0, voters: ['u1'] },
      { id: 'opt-2', label: 'B', kind: 'suggested', createdOrder: 1, voters: ['u1', 'u2'] },
    ],
  });
  assert.equal(w1.optionId, 'opt-2');
  assert.equal(w1.tieBreakReason, 'highest');

  // 2. Empate entre sugerida (3) e personalizada (3) -> personalizada vence
  const w2 = selectPollWinner({
    options: [
      { id: 'opt-1', label: 'Sugerida', kind: 'suggested', createdOrder: 0, voters: ['u1', 'u2', 'u3'] },
      { id: 'opt-2', label: 'Personalizada', kind: 'custom', createdOrder: 1, voters: ['u1', 'u2', 'u3'] },
    ],
  });
  assert.equal(w2.optionId, 'opt-2');
  assert.equal(w2.tieBreakReason, 'custom_priority');

  // 3. Empate entre personalizadas (3 cada) -> criada primeiro vence
  const w3 = selectPollWinner({
    options: [
      { id: 'opt-1', label: 'Custom Tardia', kind: 'custom', createdOrder: 2, createdAt: '2026-11-19T14:10:00.000Z', voters: ['u1', 'u2', 'u3'] },
      { id: 'opt-2', label: 'Custom Inicial', kind: 'custom', createdOrder: 0, createdAt: '2026-11-19T14:00:00.000Z', voters: ['u1', 'u2', 'u3'] },
      { id: 'opt-3', label: 'Sugerida', kind: 'suggested', createdOrder: 1, voters: ['u1', 'u2', 'u3'] },
    ],
  });
  assert.equal(w3.optionId, 'opt-2');
  assert.equal(w3.tieBreakReason, 'earliest_custom');

  // 4. Empate apenas entre sugeridas (2 votos) -> aleatória somente entre as empatadas
  let seenMax = null;
  const w4 = selectPollWinner({
    options: [
      { id: 'opt-1', label: 'Menos votada', kind: 'suggested', createdOrder: 0, voters: ['u1'] },
      { id: 'opt-2', label: 'Sugerida A', kind: 'suggested', createdOrder: 1, voters: ['u1', 'u2'] },
      { id: 'opt-3', label: 'Sugerida B', kind: 'suggested', createdOrder: 2, voters: ['u2', 'u3'] },
    ],
  }, (max) => {
    seenMax = max;
    return 1;
  });
  assert.equal(seenMax, 2);
  assert.equal(w4.optionId, 'opt-3');
  assert.equal(w4.tieBreakReason, 'random_suggested');

  // 5. Empate em zero apenas entre sugeridas -> aleatória entre elas
  const w5 = selectPollWinner({
    options: [
      { id: 'opt-1', label: 'Zero A', kind: 'suggested', createdOrder: 0, voters: [] },
      { id: 'opt-2', label: 'Zero B', kind: 'suggested', createdOrder: 1, voters: [] },
    ],
  }, () => 0);
  assert.equal(w5.optionId, 'opt-1');
  assert.equal(w5.votes, 0);
  assert.equal(w5.tieBreakReason, 'random_suggested');
});


test('restores a timed legacy poll and keeps the original deadline and winner', async (t) => {
  const { dir, meta, cleanup } = createFixtureDir();
  t.after(cleanup);
  const openedMs = Date.parse('2026-11-19T14:00:00.000Z');
  const endsMs = openedMs + 60 * 60 * 1000;
  save(recordingMetaPath(dir), { ...meta, poll: {
    status: 'open', openedAt: new Date(openedMs).toISOString(), endsAt: new Date(endsMs).toISOString(),
    options: [
      { id: 'opt-1', label: 'Nome antigo', kind: 'custom', initialSystemVote: true },
      { id: 'opt-2', label: 'Portão de Ferro', kind: 'suggested', voters: [USER_B] },
    ],
  } });
  const middle = await restoreRecordingPoll(dir, { now: () => openedMs + 20 * 60 * 1000 });
  assert.equal(middle.status, 'open');
  assert.equal(middle.remainingMs, 40 * 60 * 1000);
  assert.equal(optionVoteCount(middle.poll.options[1]), 1);

  const client = createFakeClient();
  const events = [];
  const panels = new RecordingPanels(client, { now: () => endsMs, onPollClosed: (event) => events.push(event) });
  t.after(() => panels.close());
  const restored = await panels.restorePoll(dir);
  assert.equal(restored.closedNow, true);
  assert.equal(restored.winner.label, 'Nome antigo');
  assert.equal(restored.winner.tieBreakReason, 'custom_priority');
  assert.equal(events[0].dir, dir);
  assert.equal(client.patches[0].route, Routes.channelMessage(NOTICE_CHANNEL_ID, PANEL_MESSAGE_ID));
  assert.equal((await closeRecordingPoll(dir, { now: () => endsMs + 60000 })).alreadyClosed, true);
  assert.equal(getPersistedPollWinner(dir).optionId, restored.winner.optionId);
});

test('Discord renders two rows, disambiguates long titles and freezes season when publishing', async (t) => {
  const { dir, cleanup } = createFixtureDir({ seasonEnd: true });
  t.after(cleanup);
  const suggestions = [1, 2, 3].map((i) => '😀'.repeat(47) + ' ' + i);
  const opened = await openRecordingPoll(dir, { suggestions });
  const panel = recordingPanel(opened.meta);
  assert.equal(panel.embeds[0].title, 'Escolha o nome da sessão · `' + RECORDING_ID + '`');
  assert.match(panel.embeds[0].description, /inicia imediatamente a publicação/);
  assert.deepEqual(panel.allowed_mentions, { parse: [] });
  assert.equal(panel.components.length, 2);
  assert.deepEqual(panel.components[1].components.map(({ label }) => label),
    ['4. Nome personalizado', 'Manter temporada']);
  const buttons = panel.components[0].components;
  assert.equal(new Set(buttons.map(({ label }) => label)).size, 3);
  for (const [index, button] of buttons.entries()) {
    assert.equal(button.type, ComponentType.Button);
    assert.match(button.label, new RegExp('^' + (index + 1) + '[.] '));
    assert.ok(button.label.length <= 80 && button.label.isWellFormed());
  }
  for (const field of panel.embeds[0].fields) assert.ok(field.value.length <= 1024);
  assert.ok(formatPollButtonLabel(12, 'x'.repeat(100)).length <= 80);
  const closed = await voteRecordingPoll(dir, { optionId: opened.poll.options[0].id, userId: USER_C });
  const publishing = recordingPanel(closed.meta);
  assert.equal(publishing.embeds[0].title, 'Publicando sessão… · `' + RECORDING_ID + '`');
  assert.equal(publishing.components.length, 0);
  assert.equal(publishing.embeds[0].fields.find(({ name }) => name === 'Temporada').value, 'Encerrada após esta gravação');

  const failed = recordingPanel({ ...closed.meta, publication: { status: 'failed' } });
  assert.match(failed.embeds[0].fields.find(({ name }) => name === 'Publicação').value, /O nome escolhido foi preservado/);
  const published = recordingPanel({ ...closed.meta, publication: { status: 'published', announced: false,
    links: { MP3: 'https://example.com/episode.mp3', Inválido: 'javascript:alert(1)' } } });
  assert.equal(published.embeds[0].title, 'Sessão publicada · `' + RECORDING_ID + '`');
  assert.match(published.embeds[0].fields.find(({ name }) => name === 'Anúncio').value, /não foi possível enviar o anúncio/);
  assert.match(published.embeds[0].fields.find(({ name }) => name === 'Links').value, /episode[.]mp3/);
  assert.doesNotMatch(JSON.stringify(published), /javascript:/);
});

test('checks Discord permissions and discards a modal that loses to a vote', async (t) => {
  const { dir, cleanup } = createFixtureDir();
  t.after(cleanup);
  const client = createFakeClient();
  const events = [];
  const panels = new RecordingPanels(client, { onPollClosed: (event) => events.push(event) });
  t.after(() => panels.close());
  const runtime = { sessions: new Map(), account: { id: 1 } };
  const opened = await panels.openPoll(dir, { suggestions: ['Caminho do Norte'] });
  assert.equal(panels.polls.get(RECORDING_ID).timer, null);
  const voteId = 'pia-poll:vote:' + RECORDING_ID + ':' + opened.poll.options[0].id;
  const denied = createInteraction({ customId: voteId, canView: false });
  assert.equal(canParticipateInPoll(denied.interaction, opened.meta), false);
  await panels.handle(runtime, denied.interaction);
  assert.match(denied.replies[0].content, /não tem permissão/);

  const customId = 'pia-poll:add:' + RECORDING_ID;
  const add = createInteraction({ customId, userId: USER_C });
  await panels.handle(runtime, add.interaction);
  assert.equal(add.modals[0].title, 'Nome personalizado');
  const input = add.modals[0].components[0].components[0];
  assert.equal(input.min_length, 1);
  assert.equal(input.max_length, 100);

  const invalid = createInteraction({ customId, userId: USER_C, modal: true, modalLabel: ' ' });
  await panels.handle(runtime, invalid.interaction);
  assert.equal(invalid.replies[0].content, 'Digite um nome com 1 a 100 caracteres.');
  const vote = createInteraction({ customId: voteId });
  await panels.handle(runtime, vote.interaction);
  const late = createInteraction({ customId, userId: USER_C, modal: true, modalLabel: 'Tardia' });
  await panels.handle(runtime, late.interaction);
  assert.match(late.replies[0].content, /Esta enquete já foi encerrada/);
  assert.equal(vote.replies[0].flags, 64);
  assert.equal(late.replies[0].flags, 64);
  assert.equal(events.length, 1);
  assert.equal(events[0].winner.label, 'Caminho do Norte');
  assert.equal(client.patches.length, 2);
  assert.equal(client.patches[1].route, Routes.channelMessage(NOTICE_CHANNEL_ID, PANEL_MESSAGE_ID));
});

test('publishes a custom title even if the ephemeral Discord response fails', async (t) => {
  const { dir, cleanup } = createFixtureDir();
  t.after(cleanup);
  const events = [];
  const panels = new RecordingPanels(createFakeClient(), { onPollClosed: (event) => events.push(event) });
  t.after(() => panels.close());
  await panels.openPoll(dir, { suggestions: ['A', 'B', 'C'] });

  const { interaction } = createInteraction({
    customId: 'pia-poll:add:' + RECORDING_ID, modal: true, modalLabel: 'Meu nome',
  });
  interaction.reply = async () => { throw new Error('falha simulada no Discord'); };
  await panels.handle({ sessions: new Map() }, interaction);
  assert.equal(events.length, 1);
  assert.equal(events[0].winner.label, 'Meu nome');
  assert.equal(getPersistedPollWinner(dir).kind, 'custom');
});

test('toggles the season on a restored panel and reports a write failure without changing the display', async (t) => {
  const { dir, meta, cleanup } = createFixtureDir({ processing: { status: 'waiting' } });
  t.after(cleanup);
  const runtime = { sessions: new Map(), account: { id: 1 } };
  const client = createFakeClient();
  const panels = new RecordingPanels(client, { resolveRecording: () => ({ dir, meta }) });
  t.after(() => panels.close());
  const customId = 'pia-rec:season:' + RECORDING_ID;

  const unauthorized = createInteraction({ customId, bot: true });
  await panels.handle(runtime, unauthorized.interaction);
  assert.match(unauthorized.replies[0].content, /não tem permissão/);
  assert.equal(client.patches.length, 0);

  const valid = createInteraction({ customId });
  await panels.handle(runtime, valid.interaction);
  assert.equal(read(recordingMetaPath(dir), null).seasonEnd, true);
  assert.equal(client.patches[0].body.components[0].components[0].label, 'Manter temporada');
  assert.equal(valid.replies[0].content, 'Nova temporada marcada: esta gravação encerra a temporada atual.');

  mkdirSync(recordingMetaPath(dir) + '.tmp');
  const failed = createInteraction({ customId });
  await panels.handle(runtime, failed.interaction);
  assert.equal(failed.replies[0].content, 'Não foi possível atualizar a temporada. Tente novamente.');
  assert.equal(client.patches.length, 1);
  assert.equal(read(recordingMetaPath(dir), null).seasonEnd, true);
});

test('the table buttons register the first valid choice and refuse outsiders', async (t) => {
  const campaigns = ['a/rss.xml', 'b/rss.xml'].map((key, index) => ({ key, name: 'Mesa *' + index }));
  const { dir, meta, cleanup } = createFixtureDir({ processing: { status: 'campaign', narrator: 'Fulano', campaigns } });
  t.after(cleanup);
  const client = createFakeClient();
  const panels = new RecordingPanels(client, { resolveRecording: () => ({ dir, meta: read(recordingMetaPath(dir), null) }) });
  const panel = recordingPanel(meta);
  assert.match(panel.embeds[0].title, /Escolha a mesa/);
  const buttons = panel.components[0].components;
  assert.deepEqual(buttons.map(({ label }) => label), ['1. Mesa *0', '2. Mesa *1']);
  assert.ok(buttons.every(({ custom_id }) => custom_id.length <= 100));

  const denied = createInteraction({ customId: buttons[1].custom_id, canView: false });
  await panels.handle({}, denied.interaction);
  assert.match(denied.replies[0].content, /permissão/);
  assert.equal(read(recordingMetaPath(dir), null).campaignKey, undefined);

  const accepted = createInteraction({ customId: buttons[1].custom_id });
  await panels.handle({}, accepted.interaction);
  assert.match(accepted.replies[0].content, /Mesa \*1/);
  const saved = read(recordingMetaPath(dir), null);
  assert.deepEqual([saved.campaignKey, saved.processing.status, saved.processing.waitingReason], ['b/rss.xml', 'waiting', 'campaign_chosen']);
  assert.match(recordingPanel(saved).embeds[0].description, /Mesa escolhida/);

  const late = createInteraction({ customId: buttons[0].custom_id });
  await panels.handle({}, late.interaction);
  assert.match(late.replies[0].content, /já foi escolhida/);
  assert.equal(read(recordingMetaPath(dir), null).campaignKey, 'b/rss.xml');
});
