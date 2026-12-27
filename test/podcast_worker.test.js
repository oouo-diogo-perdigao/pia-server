import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createPodcastWorker } from '../src/podcast_worker.js';

test('passes the recording request over stdin and consumes only structured worker stdout', async () => {
  const worker = createPodcastWorker({ command: process.execPath, args: ['-e', `
    let source = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => { source += chunk; });
    process.stdin.on('end', () => {
      const data = JSON.parse(source);
      process.stderr.write('private fixture text');
      console.log(JSON.stringify({ event: 'stage', stage: 'Transcrever' }));
      console.log(JSON.stringify({ event: 'checkpoint' }));
      console.log(JSON.stringify({ event: 'result', result: { action: data.action, recordingId: data.recordingId } }));
    });
  `] });
  const stages = [];
  const result = await worker.prepare({ recordingId: 'fixture-1' }, (stage) => stages.push(stage));
  assert.deepEqual(result, { action: 'prepare', recordingId: 'fixture-1' });
  assert.deepEqual(stages, ['Transcrever']);
});

test('forwards indexed stages and progress through both callback forms and accepts verbose worker output', async () => {
  const worker = createPodcastWorker({ command: process.execPath, args: ['-e', `
    process.stdin.resume();
    process.stdin.on('end', () => {
      console.log(JSON.stringify({ event: 'checkpoint', padding: 'x'.repeat(300 * 1024) }));
      console.log(JSON.stringify({ event: 'stage', stage: 'Transcrever', index: 4 }));
      console.log(JSON.stringify({ event: 'progress', stageIndex: 4, completed: 1, total: 3, participant: 'Ana' }));
      console.log(JSON.stringify({ event: 'result', result: { statePath: 'state.json' } }));
    });
  `] });
  const events = [];
  const onStage = (stage, index) => events.push([stage, index]);
  const onProgress = ({ stageIndex, completed, total, participant }) => events.push([stageIndex, completed, total, participant]);
  assert.deepEqual(await worker.prepare({ recordingId: 'a' }, { onStage, onProgress }), { statePath: 'state.json' });
  assert.deepEqual(await worker.prepare({ recordingId: 'b' }, onStage, onProgress), { statePath: 'state.json' });
  assert.deepEqual(events, [['Transcrever', 4], [4, 1, 3, 'Ana'], ['Transcrever', 4], [4, 1, 3, 'Ana']]);
});

test('transmits structured diagnostics without exposing raw provider data',async()=>{
  const {describe}=await import('../src/podcast_diagnostics.js');
  const event={event:'error',message:'secret',diagnostic:{exception:'CalledProcessError',returncode:1,
    signals:['secret','option not found'],frames:[['audioManager.py',497,'secret']]}};
  const worker=createPodcastWorker({command:process.execPath,args:['-e',
    'process.stdin.resume();process.stdin.on("end",()=>console.log(JSON.stringify('+JSON.stringify(event)+')))']});
  await assert.rejects(worker.prepare({}),err=>{
    const log=describe(err,'Editar','2026-12-20');
    assert.match(log.reason,/FFmpeg/);
    assert.match(log.technical,/audioManager.py:497/);
    assert.doesNotMatch(JSON.stringify(log),/secret/);
    return true;
  });
});
