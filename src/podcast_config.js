import { pool, unseal } from './db.js';
import { runtime } from './connectors.js';
import { applyPeople, savedPeople } from './podcast_people.js';
import { applySettings, savedSettings } from './podcast_settings.js';

const BACKUP_PREFIX = 'PIA-BACKUP-PLAIN-1\n';
const CONFIG_DOCUMENT = 'Apps/podcast_automation/campaigns';

export async function profilePodcastConfig(account) {
  const { rows: [profile] } = await pool.query(
    'SELECT ciphertext FROM pia_server.profiles WHERE account_id=$1', [account.id],
  );
  if (profile?.ciphertext) {
    const { backup } = JSON.parse(unseal(profile.ciphertext));
    const source = Buffer.from(backup, 'base64').toString('utf8');
    if (source.startsWith(BACKUP_PREFIX)) {
      const payload = JSON.parse(source.slice(BACKUP_PREFIX.length));
      const entry = payload.documents?.find(([name]) => name === CONFIG_DOCUMENT);
      if (entry) return JSON.parse(entry[1]);
    }
  }
}

export async function resolvePodcastConfig(account, { workerReady = false } = {}) {
  const missing = [];
  if (!workerReady) missing.push('worker de Podcast Automation e contexto da API de IA');

  // O que foi salvo pela web prevalece. O perfil do desktop é opcional.
  let config = await profilePodcastConfig(account) || {};
  const people = await savedPeople(pool, account.id);
  if (people) config = applyPeople(config, people.people);
  const saved = await savedSettings(pool, account.id);
  if (saved) config = applySettings(config, saved.settings);
  // O e-mail do dono no RSS é sempre o da conta, para o publicador e para os feeds refeitos.
  config.options = { ...config.options, OWNER_EMAIL: account.email };
  config.campaign_details ||= {};
  if (!Object.keys(config.campaign_details).length) {
    const { rows } = await pool.query('SELECT 1 FROM pia_server.campaigns WHERE account_id=$1 LIMIT 1', [account.id]);
    if (!rows.length) missing.push('campanha');
  }
  const { storage_account: accountId, storage_bucket: selectedBucket } = config.integrations || {};
  if (!accountId) return { missing: [...missing, 'bucket/Object Storage'] };

  const connector = await runtime(account, 'object_storage', accountId);
  const destination = connector.config.accounts?.find((item) => item.id === accountId);
  const bucket = selectedBucket || destination?.bucket;
  const { access_key: accessKeyId, secret_key: secretAccessKey } = connector.secret || {};
  if (!bucket || !destination?.endpoint || !accessKeyId || !secretAccessKey) {
    return { missing: [...missing, 'bucket/Object Storage'] };
  }
  // O armazenamento é devolvido mesmo com pendências, para a primeira campanha poder ser criada.
  return {
    missing,
    value: {
      id: String(account.id),
      config,
      storage: {
        accountId,
        bucket,
        publicUrl: destination.public_url,
        endpoint: destination.endpoint,
        region: destination.region,
        accessKeyId,
        secretAccessKey,
      },
    },
  };
}
