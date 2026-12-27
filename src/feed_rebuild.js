import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { applyCampaigns, listCampaigns, listMoves, locked } from './campaigns.js';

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

const table = c => ({ Campanha: c.name, title: c.title, description: c.description, author: c.author, link: c.link,
  players: c.players, explicit: c.explicit, closed: c.closed, rss_key: c.rss_key });
const savePage = (db, id, key, page) =>
  db.query('UPDATE pia_server.campaigns SET page=$3 WHERE account_id=$1 AND rss_key=$2', [id, key, page]);

// Feed vazio e página das campanhas ativas, e das finalizadas que têm episódio movido.
export function createPages({ resolveConfig, worker, run = job => python(worker, job) }) {
  return async (account, db, id, storage, moves) => {
    const config = (await resolveConfig(account)).value?.config;
    if (!config?.publication?.brand) return;
    const involved = new Set(moves.flatMap(m => [m.target, ...m.origins]));
    const { rows } = await db.query('SELECT rss_key,page FROM pia_server.campaigns WHERE account_id=$1', [id]);
    const versions = new Map(rows.map(row => [row.rss_key, row.page]));
    const items = (await listCampaigns(db, id)).filter(c => involved.has(c.rss_key) || versions.get(c.rss_key) === '' ||
      (!c.closed && !versions.get(c.rss_key)))
      .map(c => ({ table: table(c), page: versions.get(c.rss_key) }));
    if (!items.length) return;
    const { pages } = await run({ action: 'pages', config, storage, items, moves });
    for (const [key, page] of Object.entries(pages)) if (page !== versions.get(key)) await savePage(db, id, key, page);
  };
}

// Uma campanha por vez, em segundo plano. O estado fica em memória e serve só para acompanhar na tela.
export function createFeedRebuilder({ pool, resolveConfig, publishing, worker, run = job => python(worker, job), retryMs = 5000 }) {
  const jobs = new Map();

  async function rebuild(account, table, config) {
    for (let attempt = 1; ; attempt++) {
      try {
        return await locked(pool, account, resolveConfig, async (db, source, storage) => {
          const { changed, page } = await run({ action: 'rebuild', config, storage, moves: await listMoves(db, account.id),
            folder: table.rss_key.slice(0, -'/rss.xml'.length) });
          await savePage(db, account.id, table.rss_key, page);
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
    // Sem folder, refaz todas as campanhas ativas.
    async start(account, folder) {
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
        tables = Object.values(config.campaign_details).filter(t => !folder || t.rss_key === folder + '/rss.xml');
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
