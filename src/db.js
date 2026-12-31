import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import pg from 'pg';
import { hash } from './state.js';

export const pool = new pg.Pool({ max: 8, connectionTimeoutMillis: 5000 });
// Sem estes ouvintes, uma conexão perdida derruba o processo. O pool descarta a conexão e abre outra na próxima consulta.
const lost = (error) => console.error(`Conexão com o banco perdida (${error.code || error.name}). Nova tentativa na próxima consulta.`);
pool.on('error', lost); // Conexão parada no pool.
pool.on('connect', (client) => client.on('error', () => {})); // Conexão em uso: a consulta seguinte já recebe o erro.
const key = Buffer.from(process.env.PIA_ENCRYPTION_KEY || '', 'hex');

export function seal(value) {
  if (!value) return null;
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64');
}

export function unseal(value) {
  if (!value) return '';
  const raw = Buffer.from(value, 'base64');
  const cipher = createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12));
  cipher.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([cipher.update(raw.subarray(28)), cipher.final()]).toString('utf8');
}

export async function migrate() {
  if (key.length !== 32) throw new Error('PIA_ENCRYPTION_KEY deve ter 64 caracteres hexadecimais.');
  const email = process.env.PIA_ADMIN_EMAIL?.trim().toLowerCase();
  if (!email || !email.includes('@')) throw new Error('Configure PIA_ADMIN_EMAIL.');
  const { rows: [schema] } = await pool.query("SELECT to_regnamespace('pia_server') AS name");
  if (!schema.name) await pool.query('CREATE SCHEMA pia_server');
  await pool.query(`
    CREATE TABLE IF NOT EXISTS pia_server.accounts (
      id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      email text NOT NULL UNIQUE, google_sub text UNIQUE, admin boolean NOT NULL DEFAULT false,
      drive_refresh text, discord_token text, discord_bot_id text UNIQUE,
      folder_id text, rules jsonb NOT NULL DEFAULT '[]'
    );
    ALTER TABLE pia_server.accounts ADD COLUMN IF NOT EXISTS google_picture text;
    ALTER TABLE pia_server.accounts ADD COLUMN IF NOT EXISTS recording_folder_id text;
    ALTER TABLE pia_server.accounts ADD COLUMN IF NOT EXISTS recording_folder_name text;
    ALTER TABLE pia_server.accounts ADD COLUMN IF NOT EXISTS recording_drive_account text;
    ALTER TABLE pia_server.accounts ADD COLUMN IF NOT EXISTS pro boolean NOT NULL DEFAULT false;
    ALTER TABLE pia_server.accounts ADD COLUMN IF NOT EXISTS server_processing boolean NOT NULL DEFAULT false;
    ALTER TABLE pia_server.accounts ADD COLUMN IF NOT EXISTS discord_dark_token text;
    ALTER TABLE pia_server.accounts ADD COLUMN IF NOT EXISTS discord_dark_bot_id text UNIQUE;
    ALTER TABLE pia_server.accounts ADD COLUMN IF NOT EXISTS discord_bot_name text;
    CREATE TABLE IF NOT EXISTS pia_server.discord_bots (
      account_id bigint NOT NULL REFERENCES pia_server.accounts(id) ON DELETE CASCADE,
      slot text NOT NULL, name text NOT NULL, token text NOT NULL, discord_id text NOT NULL UNIQUE,
      PRIMARY KEY (account_id, slot)
    );
    ALTER TABLE pia_server.discord_bots ADD COLUMN IF NOT EXISTS recording_folder_id text;
    ALTER TABLE pia_server.discord_bots ADD COLUMN IF NOT EXISTS recording_folder_name text;
    ALTER TABLE pia_server.discord_bots ADD COLUMN IF NOT EXISTS recording_drive_account text;
    WITH migrated AS (
      INSERT INTO pia_server.discord_bots(account_id, slot, name, token, discord_id)
      SELECT id, 'dark', 'PIA Darth', discord_dark_token, discord_dark_bot_id
      FROM pia_server.accounts WHERE discord_dark_token IS NOT NULL AND discord_dark_bot_id IS NOT NULL
      ON CONFLICT DO NOTHING
      RETURNING account_id
    )
    UPDATE pia_server.accounts SET discord_dark_token=NULL, discord_dark_bot_id=NULL
    WHERE id IN (SELECT account_id FROM migrated);
    CREATE TABLE IF NOT EXISTS pia_server.schema_migrations (name text PRIMARY KEY);
    UPDATE pia_server.discord_bots b SET recording_folder_id=COALESCE(a.recording_folder_id,a.folder_id),
      recording_folder_name=COALESCE(b.recording_folder_name,a.recording_folder_name),
      recording_drive_account=COALESCE(b.recording_drive_account,a.recording_drive_account)
      FROM pia_server.accounts a WHERE a.id=b.account_id AND b.recording_folder_id IS NULL
        AND COALESCE(a.recording_folder_id,a.folder_id) IS NOT NULL
        AND NOT (b.slot='primary' AND a.discord_token IS NOT NULL)
        AND NOT (b.slot='dark' AND a.discord_dark_token IS NOT NULL)
        AND NOT EXISTS (SELECT 1 FROM pia_server.schema_migrations WHERE name='0006-bot-drive-backfill');
    INSERT INTO pia_server.schema_migrations(name) VALUES('0006-bot-drive-backfill') ON CONFLICT DO NOTHING;
    CREATE TABLE IF NOT EXISTS pia_server.discord_guild_links (
      guild_id text NOT NULL, bot_account_id bigint NOT NULL REFERENCES pia_server.accounts(id) ON DELETE CASCADE,
      account_id bigint NOT NULL REFERENCES pia_server.accounts(id) ON DELETE CASCADE,
      linked_by text NOT NULL, bot_slot text NOT NULL DEFAULT 'primary', PRIMARY KEY (guild_id, bot_account_id, bot_slot)
    );
    ALTER TABLE pia_server.discord_guild_links ADD COLUMN IF NOT EXISTS bot_slot text NOT NULL DEFAULT 'primary';
    CREATE INDEX IF NOT EXISTS discord_shared_review_by_account ON pia_server.discord_guild_links(account_id)
      WHERE bot_account_id<>account_id AND bot_slot LIKE 'review-primary:%';
    DO $guild_links$
    BEGIN
      IF EXISTS (SELECT 1 FROM pg_constraint
        WHERE conrelid='pia_server.discord_guild_links'::regclass AND contype='p'
          AND cardinality(conkey)<3) THEN
        ALTER TABLE pia_server.discord_guild_links
          DROP CONSTRAINT discord_guild_links_pkey,
          ADD PRIMARY KEY (guild_id, bot_account_id, bot_slot);
      END IF;
    END $guild_links$;
    ALTER TABLE pia_server.discord_guild_links ADD COLUMN IF NOT EXISTS access_roles text[] NOT NULL DEFAULT ARRAY[]::text[];
    ALTER TABLE pia_server.discord_guild_links ADD COLUMN IF NOT EXISTS guild_name text;
    ALTER TABLE pia_server.discord_guild_links ADD COLUMN IF NOT EXISTS default_channel_id text;
    ALTER TABLE pia_server.discord_guild_links ADD COLUMN IF NOT EXISTS rules jsonb;
    CREATE TABLE IF NOT EXISTS pia_server.discord_link_requests (
      digest text PRIMARY KEY, guild_id text NOT NULL, discord_user text NOT NULL,
      bot_account_id bigint NOT NULL REFERENCES pia_server.accounts(id) ON DELETE CASCADE,
      account_id bigint REFERENCES pia_server.accounts(id) ON DELETE CASCADE,
      confirmation text UNIQUE, expires timestamptz NOT NULL
    );
    ALTER TABLE pia_server.discord_link_requests ADD COLUMN IF NOT EXISTS guild_name text;
    ALTER TABLE pia_server.discord_link_requests ADD COLUMN IF NOT EXISTS bot_slot text NOT NULL DEFAULT 'primary';
    -- Only a fresh /bless can attest a bot identity and select a held link.
    -- Leave existing requests unproven; never infer their ID from a reused slot.
    ALTER TABLE pia_server.discord_link_requests ADD COLUMN IF NOT EXISTS bot_discord_id text;
    ALTER TABLE pia_server.discord_link_requests ADD COLUMN IF NOT EXISTS review_bot_slot text;
    -- The old runtime used the same key for the account credential and a table bot
    -- occupying primary. A link stored only under that key cannot identify either bot.
    DO $primary_slots$
    DECLARE collision record; review_slot text;
    BEGIN
      FOR collision IN
        SELECT a.id, a.discord_bot_id AS legacy_id, b.discord_id AS occupant_id
        FROM pia_server.accounts a JOIN pia_server.discord_bots b ON b.account_id=a.id AND b.slot='primary'
        WHERE a.discord_token IS NOT NULL AND a.discord_bot_id IS NOT NULL
          AND b.discord_id<>a.discord_bot_id
          AND NOT EXISTS (SELECT 1 FROM pia_server.discord_bots registered WHERE registered.discord_id=a.discord_bot_id)
        FOR UPDATE OF a,b
      LOOP
        review_slot := 'review-primary:' || collision.legacy_id || ':' || collision.occupant_id;
        UPDATE pia_server.discord_guild_links SET bot_slot=review_slot
          WHERE bot_account_id=collision.id AND bot_slot='primary';
        UPDATE pia_server.discord_link_requests SET bot_slot=review_slot
          WHERE bot_account_id=collision.id AND bot_slot='primary';
        IF EXISTS (SELECT 1 FROM pia_server.discord_guild_links WHERE bot_account_id=collision.id AND bot_slot=review_slot)
          OR EXISTS (SELECT 1 FROM pia_server.discord_link_requests WHERE bot_account_id=collision.id AND bot_slot=review_slot) THEN
          RAISE WARNING 'Vínculos Discord com origem ambígua foram preservados para revisão.';
        END IF;
        UPDATE pia_server.discord_bots SET slot=gen_random_uuid()::text
          WHERE account_id=collision.id AND slot='primary';
      END LOOP;
    END $primary_slots$;
    WITH migrated AS (
      INSERT INTO pia_server.discord_bots(account_id,slot,name,token,discord_id,
        recording_folder_id,recording_folder_name,recording_drive_account)
      SELECT id,'primary',COALESCE(NULLIF(discord_bot_name,''),'PIA'),discord_token,discord_bot_id,
        COALESCE(recording_folder_id,folder_id),recording_folder_name,recording_drive_account
      FROM pia_server.accounts a WHERE a.discord_token IS NOT NULL AND a.discord_bot_id IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM pia_server.discord_bots other WHERE other.discord_id=a.discord_bot_id
          AND (other.account_id<>a.id OR other.slot<>'primary'))
      ON CONFLICT (account_id,slot) DO UPDATE SET
        token=EXCLUDED.token, name=EXCLUDED.name,
        recording_folder_id=COALESCE(discord_bots.recording_folder_id,EXCLUDED.recording_folder_id),
        recording_folder_name=COALESCE(discord_bots.recording_folder_name,EXCLUDED.recording_folder_name),
        recording_drive_account=COALESCE(discord_bots.recording_drive_account,EXCLUDED.recording_drive_account)
      WHERE discord_bots.discord_id=EXCLUDED.discord_id
      RETURNING account_id
    )
    UPDATE pia_server.accounts SET discord_token=NULL,discord_bot_id=NULL,discord_bot_name=NULL
    WHERE id IN (SELECT account_id FROM migrated);
    DO $bot_conflicts$
    BEGIN
      IF EXISTS (SELECT 1 FROM pia_server.accounts
        WHERE (discord_token IS NOT NULL AND discord_bot_id IS NOT NULL)
          OR (discord_dark_token IS NOT NULL AND discord_dark_bot_id IS NOT NULL)) THEN
        RAISE WARNING 'Conflito na migração de bots Discord; origem e destino preservados para revisão.';
      END IF;
    END $bot_conflicts$;
    UPDATE pia_server.discord_guild_links l SET rules=COALESCE(
      (SELECT jsonb_agg(rule) FROM jsonb_array_elements(a.rules) rule WHERE rule->>'guildId'=l.guild_id), '[]'::jsonb)
      FROM pia_server.accounts a WHERE a.id=l.account_id AND l.bot_slot IN ('primary','dark') AND l.rules IS NULL;
    CREATE TABLE IF NOT EXISTS pia_server.sessions (
      digest text PRIMARY KEY, account_id bigint NOT NULL REFERENCES pia_server.accounts(id) ON DELETE CASCADE,
      purpose text NOT NULL CHECK (purpose IN ('web', 'mcp')),
      expires timestamptz NOT NULL
    );
    ALTER TABLE pia_server.sessions ALTER COLUMN expires DROP NOT NULL;
    DO $sessions$
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='pia_server.sessions'::regclass
        AND conname='pia_sessions_web_expiry_required') THEN
        ALTER TABLE pia_server.sessions ADD CONSTRAINT pia_sessions_web_expiry_required
          CHECK (purpose='mcp' OR expires IS NOT NULL);
      END IF;
    END;
    $sessions$;
    CREATE INDEX IF NOT EXISTS pia_sessions_expiry ON pia_server.sessions(expires);
    CREATE TABLE IF NOT EXISTS pia_server.devices (
      id uuid PRIMARY KEY, account_id bigint NOT NULL REFERENCES pia_server.accounts(id) ON DELETE CASCADE,
      name text NOT NULL, digest text NOT NULL UNIQUE, last_seen timestamptz, capabilities text[] NOT NULL DEFAULT '{}'
    );
    CREATE TABLE IF NOT EXISTS pia_server.device_jobs (
      id uuid PRIMARY KEY, device_id uuid NOT NULL REFERENCES pia_server.devices(id) ON DELETE CASCADE,
      action text NOT NULL, status text NOT NULL DEFAULT 'queued', created timestamptz NOT NULL DEFAULT now(),
      expires timestamptz NOT NULL, result jsonb
    );
    CREATE INDEX IF NOT EXISTS pia_device_jobs_poll ON pia_server.device_jobs(device_id,status,created);
    CREATE TABLE IF NOT EXISTS pia_server.secretary (
      account_id bigint PRIMARY KEY REFERENCES pia_server.accounts(id) ON DELETE CASCADE,
      mail boolean NOT NULL, calendar boolean NOT NULL, lead_minutes integer NOT NULL,
      mail_since timestamptz NOT NULL DEFAULT now(), last_error text
    );
    ALTER TABLE pia_server.secretary ADD COLUMN IF NOT EXISTS calendar_since timestamptz NOT NULL DEFAULT now();
    CREATE TABLE IF NOT EXISTS pia_server.notices (
      id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      account_id bigint NOT NULL REFERENCES pia_server.accounts(id) ON DELETE CASCADE,
      event_key text NOT NULL, title text NOT NULL, text text NOT NULL, url text,
      created timestamptz NOT NULL DEFAULT now(), UNIQUE(account_id,event_key)
    );
    CREATE TABLE IF NOT EXISTS pia_server.notice_delivery (
      device_id uuid NOT NULL REFERENCES pia_server.devices(id) ON DELETE CASCADE,
      notice_id bigint NOT NULL REFERENCES pia_server.notices(id) ON DELETE CASCADE,
      PRIMARY KEY(device_id,notice_id)
    );
    CREATE TABLE IF NOT EXISTS pia_server.profiles (
      account_id bigint PRIMARY KEY REFERENCES pia_server.accounts(id) ON DELETE CASCADE,
      revision bigint NOT NULL DEFAULT 1, ciphertext text NOT NULL, updated timestamptz NOT NULL DEFAULT now()
    );
    ALTER TABLE pia_server.accounts ADD COLUMN IF NOT EXISTS connectors_initialized boolean NOT NULL DEFAULT false;
    CREATE TABLE IF NOT EXISTS pia_server.connectors (
      account_id bigint NOT NULL REFERENCES pia_server.accounts(id) ON DELETE CASCADE,
      type text NOT NULL,
      ciphertext text NOT NULL,
      PRIMARY KEY (account_id,type)
    );
    DO $migration$
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='pia_server'
        AND table_name='connectors' AND column_name='type') THEN
        ALTER TABLE pia_server.connectors ADD COLUMN type text NOT NULL DEFAULT 'legacy';
        ALTER TABLE pia_server.connectors DROP CONSTRAINT connectors_pkey;
        ALTER TABLE pia_server.connectors ADD PRIMARY KEY (account_id,type);
        ALTER TABLE pia_server.connectors ALTER COLUMN type DROP DEFAULT;
      END IF;
    END;
    $migration$;
    CREATE TABLE IF NOT EXISTS pia_server.media (
      account_id bigint NOT NULL REFERENCES pia_server.accounts(id) ON DELETE CASCADE,
      id uuid NOT NULL, mime text NOT NULL, bytes bigint NOT NULL, drive_id text,
      created timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(account_id,id)
    );
    CREATE TABLE IF NOT EXISTS pia_server.suno_oauth_clients (
      redirect_uri text PRIMARY KEY, client_id text NOT NULL, created timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS pia_server.suno_accounts (
      id uuid PRIMARY KEY,
      account_id bigint NOT NULL REFERENCES pia_server.accounts(id) ON DELETE CASCADE,
      suno_subject text NOT NULL CONSTRAINT pia_suno_accounts_subject UNIQUE,
      suno_email text, suno_name text,
      label text NOT NULL CHECK (char_length(label) BETWEEN 1 AND 80),
      client_id text NOT NULL, ciphertext text, expires_at timestamptz, scopes text,
      state text NOT NULL DEFAULT 'connected' CHECK (state IN ('connected', 'refresh_failed')),
      last_error_code text, created timestamptz NOT NULL DEFAULT now(), updated timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT pia_suno_accounts_tokens CHECK (state = 'refresh_failed' OR ciphertext IS NOT NULL)
    );
    CREATE INDEX IF NOT EXISTS pia_suno_accounts_account ON pia_server.suno_accounts(account_id, created);
    CREATE TABLE IF NOT EXISTS pia_server.suno_connect_attempts (
      id uuid PRIMARY KEY,
      account_id bigint NOT NULL REFERENCES pia_server.accounts(id) ON DELETE CASCADE,
      device_id uuid REFERENCES pia_server.devices(id) ON DELETE SET NULL,
      state_digest text NOT NULL CONSTRAINT pia_suno_connect_attempts_state UNIQUE,
      verifier text NOT NULL, client_id text NOT NULL,
      replace_account_id uuid REFERENCES pia_server.suno_accounts(id) ON DELETE SET NULL,
      status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'connected', 'failed')),
      suno_account_id uuid REFERENCES pia_server.suno_accounts(id) ON DELETE SET NULL, code text,
      created timestamptz NOT NULL DEFAULT now(), expires timestamptz NOT NULL
    );
    CREATE INDEX IF NOT EXISTS pia_suno_connect_attempts_expiry ON pia_server.suno_connect_attempts(expires);
    -- Histórico de gerações de música da conta PIA (T5b, RN13/RN14/RN25/CA24). Suno e locais na mesma tabela.
    -- Fica DEPOIS das tabelas suno_* (suno_oauth_clients, suno_accounts, suno_connect_attempts).
    -- suno_account_id: FK para suno_accounts (ON DELETE SET NULL) logo abaixo, idempotente para bases antigas.
    CREATE TABLE IF NOT EXISTS pia_server.music_generations (
      id uuid PRIMARY KEY,
      account_id bigint NOT NULL REFERENCES pia_server.accounts(id) ON DELETE CASCADE,
      client_id uuid NOT NULL,
      source text NOT NULL CONSTRAINT pia_music_generations_source CHECK (source IN ('suno', 'local')),
      provider text NOT NULL CONSTRAINT pia_music_generations_provider CHECK (provider ~ '^[a-z][a-z0-9_]{0,31}$'),
      suno_account_id uuid,
      job_id uuid,
      device_id uuid REFERENCES pia_server.devices(id) ON DELETE SET NULL,
      prompt text NOT NULL, lyrics text, title text,
      count integer NOT NULL DEFAULT 1 CONSTRAINT pia_music_generations_count CHECK (count BETWEEN 1 AND 10),
      duration integer CONSTRAINT pia_music_generations_duration CHECK (duration BETWEEN 1 AND 3600),
      instrumental boolean NOT NULL DEFAULT false,
      state text NOT NULL CONSTRAINT pia_music_generations_state
        CHECK (state IN ('queued', 'running', 'completed', 'failed', 'interrupted', 'cancelled')),
      code text, created timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT pia_music_generations_client UNIQUE (account_id, client_id),
      CONSTRAINT pia_music_generations_local CHECK (source = 'suno' OR (suno_account_id IS NULL AND job_id IS NULL))
    );
    DO $music_suno_fk$
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='pia_server.music_generations'::regclass
        AND conname='pia_music_generations_suno_account') THEN
        ALTER TABLE pia_server.music_generations ADD CONSTRAINT pia_music_generations_suno_account
          FOREIGN KEY (suno_account_id) REFERENCES pia_server.suno_accounts(id) ON DELETE SET NULL;
      END IF;
    END;
    $music_suno_fk$;
    CREATE INDEX IF NOT EXISTS pia_music_generations_history
      ON pia_server.music_generations(account_id, (state IN ('queued', 'running')) DESC, created DESC, id DESC);
    -- Faixas de cada geração. audio_url é o link do Suno: fica só no servidor e nunca vai ao device (RN19);
    -- faixa local nunca tem link (RN14). Hard delete da geração apaga as faixas em cascata.
    CREATE TABLE IF NOT EXISTS pia_server.music_generation_tracks (
      generation_id uuid NOT NULL REFERENCES pia_server.music_generations(id) ON DELETE CASCADE,
      n integer NOT NULL CONSTRAINT pia_music_generation_tracks_n CHECK (n BETWEEN 1 AND 20),
      title text, duration integer CONSTRAINT pia_music_generation_tracks_duration CHECK (duration BETWEEN 0 AND 3600),
      extra boolean NOT NULL DEFAULT false, audio_url text,
      PRIMARY KEY (generation_id, n)
    );
    -- Nome da conta Suno no momento da criação do job: o histórico continua mostrando
    -- a conta mesmo depois que ela é apagada (suno_account_id vira NULL pelo SET NULL).
    ALTER TABLE pia_server.music_generations ADD COLUMN IF NOT EXISTS suno_account_name text;
    CREATE TABLE IF NOT EXISTS pia_server.travelrpg_link_requests (
      digest text PRIMARY KEY,
      travelrpg_user_id text NOT NULL,
      travel_user_hint text NOT NULL,
      state text NOT NULL,
      code_digest text UNIQUE,
      code_expires timestamptz,
      account_id bigint REFERENCES pia_server.accounts(id) ON DELETE CASCADE,
      used_at timestamptz,
      expires timestamptz NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS pia_server.travelrpg_links (
      id uuid PRIMARY KEY,
      account_id bigint NOT NULL REFERENCES pia_server.accounts(id) ON DELETE CASCADE,
      travelrpg_user_id text NOT NULL,
      travel_user_hint text NOT NULL,
      enabled boolean NOT NULL DEFAULT true,
      linked_at timestamptz NOT NULL DEFAULT now(),
      revoked_at timestamptz
    );
    CREATE UNIQUE INDEX IF NOT EXISTS travelrpg_links_active_account
      ON pia_server.travelrpg_links(account_id) WHERE revoked_at IS NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS travelrpg_links_active_user
      ON pia_server.travelrpg_links(travelrpg_user_id) WHERE revoked_at IS NULL;
    CREATE TABLE IF NOT EXISTS pia_server.travelrpg_jobs (
      job_id uuid PRIMARY KEY,
      link_id uuid NOT NULL REFERENCES pia_server.travelrpg_links(id) ON DELETE CASCADE,
      account_id bigint NOT NULL REFERENCES pia_server.accounts(id) ON DELETE CASCADE,
      travelrpg_user_id text NOT NULL,
      status text NOT NULL CHECK (status IN ('queued', 'processing', 'completed', 'skipped', 'failed')),
      request_payload jsonb NOT NULL,
      sealed_urls text,
      callback_url text NOT NULL,
      progress_payload jsonb,
      final_payload jsonb,
      callback_status text NOT NULL DEFAULT 'none' CHECK (callback_status IN ('none', 'pending', 'delivered', 'exhausted')),
      callback_attempts integer NOT NULL DEFAULT 0,
      callback_next_at timestamptz,
      callback_expires_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS travelrpg_jobs_pending_idx
      ON pia_server.travelrpg_jobs(created_at) WHERE status IN ('queued', 'processing');
    CREATE INDEX IF NOT EXISTS travelrpg_jobs_callback_idx
      ON pia_server.travelrpg_jobs(callback_next_at) WHERE callback_status = 'pending';
  `);
  await pool.query('INSERT INTO pia_server.accounts(email,admin) VALUES($1,true) ON CONFLICT(email) DO UPDATE SET admin=true', [email]);
}

export async function accountSession(id, purpose, hours) {
  const token = randomBytes(32).toString('base64url');
  const expiresAt = hours === null ? null : new Date(Date.now() + hours * 3600000);
  await pool.query('DELETE FROM pia_server.sessions WHERE expires <= now()');
  await pool.query('INSERT INTO pia_server.sessions VALUES($1,$2,$3,$4)', [
    hash(token), id, purpose, expiresAt,
  ]);
  return { token, expiresAt };
}

export async function identify(token, purpose) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token || '')) return null;
  const { rows } = await pool.query(`
    SELECT a.* FROM pia_server.sessions s JOIN pia_server.accounts a ON a.id=s.account_id
    WHERE s.digest=$1 AND s.purpose=$2 AND (s.expires IS NULL OR s.expires>now())
  `, [hash(token), purpose]);
  return rows[0] || null;
}
