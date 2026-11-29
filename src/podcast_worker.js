import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

const MAX_OUTPUT = 2 * 1024 * 1024;
const TIMEOUT_MS = 2 * 60 * 60 * 1000;

export function createPodcastWorker({ command, args, cwd, env }) {
  function invoke(action, input, { onStage, onProgress } = {}) {
    return new Promise((resolve, reject) => {
      if (!command) return reject(new Error('Worker indisponível'));
      const child = spawn(command, args, { cwd, env, shell: false, windowsHide: true,
        stdio: ['pipe', 'pipe', 'ignore'] });
      const output = createInterface({ input: child.stdout, crlfDelay: Infinity });
      let total = 0;
      let result;
      let events = Promise.resolve();
      let failed = false;
      const timeout = setTimeout(() => fail(), TIMEOUT_MS);
      timeout.unref();

      function fail() {
        if (failed) return;
        failed = true;
        clearTimeout(timeout);
        child.kill();
        reject(new Error('Falha no worker de podcast'));
      }

      child.stdout.on('data', (chunk) => {
        total += chunk.byteLength;
        if (total > MAX_OUTPUT) fail();
      });
      output.on('line', (line) => {
        if (failed) return;
        let event;
        try { event = JSON.parse(line); } catch { return fail(); }
        if (event?.event === 'stage' && typeof event.stage === 'string') {
          events = events.then(() => !failed && onStage?.(event.stage.slice(0, 200), event.index));
          events.catch(fail);
        } else if (event?.event === 'progress') {
          events = events.then(() => !failed && onProgress?.(event));
          events.catch(fail);
        } else if (event?.event === 'result' && result === undefined && event.result &&
          typeof event.result === 'object') {
          result = event.result;
        } else if (event?.event !== 'checkpoint') {
          fail();
        }
      });
      child.once('error', fail);
      child.stdin.once('error', fail);
      child.once('close', (code) => {
        clearTimeout(timeout);
        if (code !== 0 || result === undefined) return fail();
        events.then(() => resolve(result), fail);
      });
      child.stdin.end(JSON.stringify({ action, ...input }) + '\n');
    });
  }
  return {
    prepare: (input, callbacks, onProgress) => invoke('prepare', input,
      typeof callbacks === 'function' ? { onStage: callbacks, onProgress } : { onProgress, ...callbacks }),
    publish: (input) => invoke('publish', input),
  };
}
