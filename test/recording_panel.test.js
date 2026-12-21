import assert from 'node:assert/strict';
import test from 'node:test';
import { editableRecording, privacyUrl, recordingPanel } from '../src/recording_panel.js';

import { silenceAction } from '../src/recorder.js';
import { hasRecordingRole } from '../src/discord_guild_links.js';

test('silence warns at five minutes and stops at ten minutes', () => {
  assert.equal(silenceAction(299999), 'wait');
  assert.equal(silenceAction(300000), 'warn');
  assert.equal(silenceAction(599999), 'warn');
  assert.equal(silenceAction(600000), 'stop');
});

test('recording roles support both gateway member representations', () => {
  assert.equal(hasRecordingRole({ member: { roles: ['role'] } }, ['role']), true);
  assert.equal(hasRecordingRole({ member: { roles: { cache: new Set(['role']) } } }, ['role']), true);
  assert.equal(hasRecordingRole({ member: { roles: ['unrelated'] } }, ['role']), false);
});

const startedAt = '2026-11-08T22:00:00.000Z';
const editUntil = '2026-11-08T23:30:00.000Z';
const meta = {
  id: 'a'.repeat(36), channelId: '100000000000000001', startedAt, requester: '100000000000000002',
  members: { '100000000000000002': { joinedAt: startedAt } },
};
test('live panel identifies the starter, participants and measured voice latency', () => {
  const result = recordingPanel({ ...meta, state: 'recording' }, { udp: 24, ws: 18 });
  assert.match(result.embeds[0].fields.find(field => field.name === 'Latência').value, /Voz: 24 ms/);
  assert.match(result.embeds[0].fields.find(field => field.name.startsWith('Participantes')).value, /entrou <t:/);
  assert.equal(result.components[0].components[0].label, 'Parar gravação');
});
test('closing panel expires at the exact deadline while keeping the duration and stopper', () => {
  const done = { ...meta, state: 'queued', editUntil, durationMs: 3600000, stoppedBy: { label: 'Autorecord' } };
  const end = Date.parse(editUntil);
  assert.equal(editableRecording(done, end - 1), true);
  const expired = recordingPanel(done, null, end);
  assert.equal(expired.embeds[0].fields.find(field => field.name === 'Duração total').value, '01:00:00');
  assert.equal(expired.embeds[0].fields.find(field => field.name === 'Encerrada por').value, 'Autorecord');
  assert.deepEqual(expired.components, []);
  assert.equal(recordingPanel(done, null, end - 1).components[0].components[0].label, 'Nova temporada');
});

test('panel title carries the recording id on the right, even without a session name', () => {
  const live = recordingPanel({ ...meta, state: 'recording' }, null, Date.now());
  assert.equal(live.embeds[0].title, 'Gravação em andamento · `' + meta.id + '`');
  assert.equal(recordingPanel({ ...meta, state: 'queued', editUntil, durationMs: 1000 }, null, Date.parse(editUntil)).embeds[0].title,
    'Gravação encerrada · `' + meta.id + '`');
  assert.equal(recordingPanel({ ...meta, id: undefined, state: 'recording' }, null, Date.now()).embeds[0].title, 'Gravação em andamento');
});

test('panel has no id, privacy or reason fields; the privacy policy link is the footer only', () => {
  const names = (result) => result.embeds[0].fields.map(({ name }) => name);
  const live = recordingPanel({ ...meta, state: 'recording' }, null, Date.now(), 'https://pia.travelrpg.com/qualquer');
  assert.deepEqual(names(live).filter((name) => /ID|Privacidade/.test(name)), []);
  assert.equal(live.embeds[0].footer.text, 'https://pia.travelrpg.com/privacidade');
  assert.equal(privacyUrl('https://outro.example/algum/caminho'), 'https://outro.example/privacidade');
  const done = recordingPanel({ ...meta, state: 'queued', editUntil, durationMs: 1000, note: 'Motivo interno' }, null, Date.parse(editUntil));
  assert.equal(done.embeds[0].footer.text, 'https://pia.travelrpg.com/privacidade');
  assert.doesNotMatch(JSON.stringify(done), /Motivo interno|Privacidade|Política de Privacidade/);
  assert.equal(done.embeds[0].fields.find(({ name }) => name === 'Motivo'), undefined);
});

test('panel lays out the stopper beside the starter and the total duration beside the start', () => {
  const done = recordingPanel({ ...meta, state: 'queued', editUntil, durationMs: 3600000, stoppedBy: { user: meta.requester } },
    null, Date.parse(editUntil));
  const fields = done.embeds[0].fields;
  assert.deepEqual(fields.slice(0, 5).map(({ name, inline }) => [name, inline]), [
    ['Canal', true], ['Iniciada por', true], ['Encerrada por', true], ['Início', true], ['Duração total', true],
  ]);
  const live = recordingPanel({ ...meta, state: 'recording' }, null, Date.now());
  assert.deepEqual(live.embeds[0].fields.slice(0, 3).map(({ name }) => name), ['Canal', 'Iniciada por', 'Início']);
});

test('season button and state describe the action, not the state', () => {
  const base = { ...meta, state: 'uploaded', processing: { status: 'waiting' } };
  const before = recordingPanel(base);
  assert.equal(before.components[0].components[0].label, 'Nova temporada');
  assert.equal(before.embeds[0].fields.find(({ name }) => name === 'Temporada').value, 'Em andamento');
  const after = recordingPanel({ ...base, seasonEnd: true });
  assert.equal(after.components[0].components[0].label, 'Manter temporada');
  assert.equal(after.embeds[0].fields.find(({ name }) => name === 'Temporada').value, 'Encerrada após esta gravação');
});

test('waiting and transcription show session context and progress only when reported', () => {
  const base = { ...meta, state: 'uploaded', durationMs: 3600000, seasonEnd: true,
    stoppedBy: { user: meta.requester }, note: 'Fim', notes: [{ text: 'Nota registrada', offsetMs: 2000 }] };
  const waiting = recordingPanel({ ...base, processing: { status: 'waiting', waitingReason: 'active_recording' } });
  assert.equal(waiting.embeds[0].title, 'Aguardando processamento · `' + meta.id + '`');
  assert.match(waiting.embeds[0].description, /outras gravações ativas/);
  assert.equal(waiting.components[0].components[0].label, 'Manter temporada');

  const panel = recordingPanel({ ...base, processing: {
    status: 'processing', stage: 'Transcrever', phase: 'transcribe',
    stages: { extract: 'completed', mix: 'completed', compile: 'completed', transcribe: 'current' },
    progress: { completed: 2, total: 4, participantsCompleted: 1, participantsTotal: 2, participant: 'Ana' },
  } });
  const fields = Object.fromEntries(panel.embeds[0].fields.map(({ name, value }) => [name, value]));
  assert.equal(fields['Duração total'], '01:00:00');
  assert.equal(fields['Temporada'], 'Encerrada após esta gravação');
  assert.equal(fields['Motivo'], undefined, 'o motivo continua salvo, mas não aparece no painel');
  assert.match(fields['Notas · 1'], /Nota registrada/);
  const progress = fields['Progresso do processamento'];
  assert.match(progress, /✅ Concluída · \*\*Junção dos áudios/);
  assert.match(progress, /🔄 Em andamento .*2\/4 faixas .*1\/2 participantes .*Ana/);
  assert.match(progress, /⏳ Aguardando · \*\*Resumos e sugestões de nome/);
  assert.doesNotMatch(progress, /%/);
  assert.doesNotMatch(JSON.stringify(panel.components), /pia-rec:title/);
});
