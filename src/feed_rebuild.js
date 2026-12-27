import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { applyCampaigns, locked } from './campaigns.js';

function python({ command, cwd, env }, job) {
  return new Promise((resolve, reject) => {
    const failure = () => reject(new Error('Falha ao reconstruir o feed.'));
    const child = execFile(command, [fileURLToPath(new URL('./feed_rebuild.py', import.meta.url))],
      { cwd, env, timeout: 15 * 60000, maxBuffer: 8_000_000, windowsHide: true }, (error, out) => {
        if (error) return failure();
        try { resolve(JSON.parse(out)); } catch { failure(); }
      });
    child.stdin.on('error', failure);
    child.stdin.end(JSON.stringify(job));
  });
}

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

// Uma campanha por vez, em segundo plano. O estado fica em memória e serve só para acompanhar na tela.
export function createFeedRebuilder({ pool, resolveConfig, publishing, worker, run = job => python(worker, job), retryMs = 5000 }) {
  const jobs = new Map();

  async function rebuild(account, table, config) {
    for (let attempt = 1; ; attempt++) {
      try {
        return await locked(pool, account, resolveConfig, async (db, source, storage) => {
          const { changed } = await run({ config, storage, folder: table.rss_key.slice(0, -'/rss.xml'.length) });
          await applyCampaigns(db, account.id, storage);
          return changed;
        });
      } catch (error) {
        if (attempt >= 12 || !/em andamento/.test(error.message)) throw error;
        await pause(retryMs);
      }
    }
  }

  return {
    status: id => jobs.get(String(id)) || null,
    async start(account) {
      const id = String(account.id);
      if (jobs.get(id)?.running) throw new Error('Os feeds já estão sendo reconstruídos.');
      if (publishing(account)) throw new Error('Há um episódio sendo publicado. Aguarde e tente novamente.');
      const job = { running: true, done: 0, total: 0, changed: 0, failed: [] };
      jobs.set(id, job);
      let config, tables;
      try {
        const result = await resolveConfig(account);
        if (result.missing.length) throw new Error('Falta configurar: ' + result.missing.join(', ') + '.');
        config = result.value.config;
        tables = Object.values(config.campaign_details);
        job.total = tables.length;
      } catch (error) {
        jobs.delete(id);
        throw error;
      }
      job.finished = (async () => {
        for (const table of tables) {
          try { if (await rebuild(account, table, config)) job.changed++; }
          catch { job.failed.push(table.Campanha); }
          job.done++;
        }
        job.running = false;
      })();
      return job;
    },
  };
}
