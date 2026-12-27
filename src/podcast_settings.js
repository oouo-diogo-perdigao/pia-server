// Configurações do podcast: formatos, áudio, dados do feed, duração mínima, armazenamento e Tav.gg.
// Até a primeira gravação pela web, valem os dados do perfil enviado pelo desktop.
import { parseTavernsDestination, runtime } from './connectors.js';

export async function migrateSettings(db) {
  await db.query(`CREATE TABLE IF NOT EXISTS pia_server.podcast_settings (
    account_id bigint PRIMARY KEY REFERENCES pia_server.accounts(id) ON DELETE CASCADE,
    settings jsonb NOT NULL, revision integer NOT NULL DEFAULT 1,
    updated_at timestamptz NOT NULL DEFAULT now()
  )`);
}

export const defaults = {
  outputs: { 'resumo.json': true, srt: true, vtt: true, txt: true },
  publication: { brand: 'PIA', website: '', copyright: '', genre: 'Podcast', comment: '', language: 'pt-BR', ownerEmail: '' },
  minimumSeconds: 1800,
  audio: { remove_silence: true, silence_threshold_db: -40, minimum_silence_seconds: 1.5, keep_silence_seconds: 0.6,
    fade_seconds: 0.005, compressor_threshold_db: -18, compressor_ratio: 4, compressor_attack_ms: 20,
    compressor_release_ms: 200, loudness_lufs: -16, loudness_range: 11, true_peak_db: -1.5 },
  storage: { account: '', bucket: '' },
  taverns: { notify: false, channels: [] },
};

const object = value => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
const pick = (base, value) => Object.fromEntries(Object.entries(base).map(([key, fallback]) =>
  [key, typeof value?.[key] === typeof fallback ? value[key] : fallback]));

export function settingsFromConfig(config) {
  const integrations = object(config?.integrations);
  const minimum = config?.processing?.minimum_session_seconds;
  return {
    outputs: pick(defaults.outputs, config?.outputs),
    publication: pick(defaults.publication, config?.publication),
    minimumSeconds: Number.isInteger(minimum) ? minimum : defaults.minimumSeconds,
    audio: pick(defaults.audio, config?.audio),
    storage: { account: integrations.storage_account || '', bucket: integrations.storage_bucket || '' },
    taverns: { notify: integrations.taverns_notify === true,
      channels: Array.isArray(integrations.taverns_channels) ? integrations.taverns_channels : [] },
  };
}

export function applySettings(config, settings) {
  const { ownerEmail, ...publication } = settings.publication;
  return { ...config,
    outputs: { ...settings.outputs, mp3: true },
    publication: { unpublished_prefix: 'unpublish', ...config.publication, ...publication },
    processing: { ...config.processing, minimum_session_seconds: settings.minimumSeconds },
    audio: { ...config.audio, ...settings.audio },
    integrations: { ...config.integrations, storage_account: settings.storage.account, storage_bucket: settings.storage.bucket,
      taverns_notify: settings.taverns.notify, taverns_channels: settings.taverns.channels },
    options: { ...config.options, OWNER_EMAIL: ownerEmail },
  };
}

// Limites aceitos pelos filtros silencedetect, acompressor e loudnorm do FFmpeg.
const ranges = {
  silence_threshold_db: [-90, 0, 'Limiar de silêncio'], minimum_silence_seconds: [0.1, 60, 'Silêncio mínimo'],
  keep_silence_seconds: [0, 60, 'Silêncio mantido'], fade_seconds: [0, 1, 'Fade nos cortes'],
  compressor_threshold_db: [-60, 0, 'Limiar do compressor'], compressor_ratio: [1, 20, 'Razão do compressor'],
  compressor_attack_ms: [0.01, 2000, 'Ataque do compressor'], compressor_release_ms: [0.01, 9000, 'Liberação do compressor'],
  loudness_lufs: [-70, -5, 'Volume alvo'], loudness_range: [1, 50, 'Faixa de volume'], true_peak_db: [-9, 0, 'Pico máximo'],
};

export function validateSettings(input) {
  const flag = value => {
    if (typeof value !== 'boolean') throw new Error('Opção inválida.');
    return value;
  };
  const text = (value, max, label) => {
    if (typeof value !== 'string' || value.trim().length > max || /[\u0000-\u001f]/.test(value))
      throw new Error('Confira o campo ' + label + '.');
    return value.trim();
  };
  const p = object(input?.publication);
  const publication = { brand: text(p.brand, 120, 'Marca'), website: text(p.website, 2000, 'Site'),
    copyright: text(p.copyright, 300, 'Direitos autorais'), genre: text(p.genre, 120, 'Gênero'),
    comment: text(p.comment, 1000, 'Comentário'), language: text(p.language, 5, 'Idioma'),
    ownerEmail: text(p.ownerEmail, 254, 'E-mail') };
  if (!publication.brand) throw new Error('Informe a marca.');
  if (!/^[a-z]{2}(-[A-Z]{2})?$/.test(publication.language)) throw new Error('Use um código de idioma, como pt-BR.');
  if (publication.website && !(/^https?:\/\//.test(publication.website) && URL.canParse(publication.website)))
    throw new Error('O site precisa começar com https:// ou http://.');
  if (publication.ownerEmail && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(publication.ownerEmail))
    throw new Error('Informe um e-mail válido ou deixe em branco.');
  if (!Number.isInteger(input.minimumSeconds) || input.minimumSeconds < 0 || input.minimumSeconds > 86400)
    throw new Error('A duração mínima deve ficar entre 0 e 1440 minutos.');
  const audio = { remove_silence: flag(input.audio?.remove_silence) };
  for (const [key, [min, max, label]] of Object.entries(ranges)) {
    const value = input.audio[key];
    if (typeof value !== 'number' || !(value >= min && value <= max))
      throw new Error(label + ' deve ficar entre ' + String(min).replace('.', ',') + ' e ' + max + '.');
    audio[key] = value;
  }
  if (audio.keep_silence_seconds > audio.minimum_silence_seconds)
    throw new Error('O silêncio mantido não pode ser maior que o silêncio mínimo.');
  const channels = input.taverns?.channels;
  if (!Array.isArray(channels) || channels.length > 20) throw new Error('Canais da Tav.gg inválidos.');
  const taverns = { notify: flag(input.taverns.notify),
    channels: [...new Set(channels.map(channel => parseTavernsDestination(channel).destination))] };
  if (taverns.notify && !taverns.channels.length) throw new Error('Escolha pelo menos um canal da Tav.gg.');
  return {
    outputs: Object.fromEntries(Object.keys(defaults.outputs).map(key => [key, flag(input.outputs?.[key])])),
    publication, minimumSeconds: input.minimumSeconds, audio, taverns,
    storage: { account: text(input.storage?.account, 80, 'Conta de armazenamento'), bucket: text(input.storage?.bucket, 200, 'Bucket') },
  };
}

export async function savedSettings(db, id) {
  return (await db.query('SELECT settings,revision FROM pia_server.podcast_settings WHERE account_id=$1', [id])).rows[0];
}

export async function listSettings(db, id, profileConfig) {
  return await savedSettings(db, id) || { settings: settingsFromConfig(await profileConfig()), revision: 0 };
}

export async function storageAccounts(account) {
  const { config } = await runtime(account, 'object_storage');
  return (config.accounts || []).map(({ id, name, bucket }) => ({ id, name: name || id, bucket: bucket || '' }));
}

// O catálogo e os feeds pertencem a um bucket cadastrado. Trocar o destino deixaria os episódios publicados para trás.
async function checkStorage(db, account, storage) {
  const { config } = await runtime(account, 'object_storage');
  const chosen = config.accounts?.find(item => item.id === storage.account);
  if (!chosen) throw new Error('Escolha uma conta de armazenamento.');
  const bucket = storage.bucket || chosen.bucket;
  if (!bucket) throw new Error('Informe o bucket.');
  const { rows: [source] } = await db.query('SELECT endpoint,bucket,public_url FROM pia_server.session_sources WHERE account_id=$1', [account.id]);
  if (source && (source.endpoint !== chosen.endpoint || source.bucket !== bucket || source.public_url !== chosen.public_url))
    throw new Error('Seus episódios e feeds estão no bucket ' + source.bucket + '. Para usar outro armazenamento, é preciso migrar os arquivos antes.');
}

export async function saveSettings(db, account, data) {
  const settings = validateSettings(data.settings);
  if (!Number.isInteger(data.revision) || data.revision < 0) throw new Error('Reabra as configurações.');
  await checkStorage(db, account, settings.storage);
  const values = [account.id, JSON.stringify(settings)];
  const { rows: [saved] } = data.revision === 0 ?
    await db.query(`INSERT INTO pia_server.podcast_settings(account_id,settings) VALUES($1,$2)
      ON CONFLICT DO NOTHING RETURNING settings,revision`, values) :
    await db.query(`UPDATE pia_server.podcast_settings SET settings=$2,revision=revision+1,updated_at=now()
      WHERE account_id=$1 AND revision=$3 RETURNING settings,revision`, [...values, data.revision]);
  if (!saved) throw new Error('As configurações mudaram em outra janela. Reabra e tente novamente.');
  return saved;
}
