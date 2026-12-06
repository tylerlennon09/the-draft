// Postgres schema for the live coin catalog. Idempotent: safe to run on every boot.
// Market values are NUMERIC (exact decimals) and nullable: a missing value is "unknown", never 0.
export const SCHEMA = `
CREATE TABLE IF NOT EXISTS tokens (
  chain            TEXT NOT NULL DEFAULT 'solana',
  mint             TEXT NOT NULL,
  name             TEXT,
  symbol           TEXT,
  metadata_uri     TEXT,
  creator          TEXT,
  -- origin proof: the Pump program's own create instruction, read from the chain
  origin           TEXT,                       -- 'pump' once proven
  origin_status    TEXT NOT NULL DEFAULT 'pending', -- pending | verified | rejected | error
  origin_signature TEXT,
  origin_slot      BIGINT,
  origin_checked_at TIMESTAMPTZ,
  origin_attempts  INT NOT NULL DEFAULT 0,
  origin_error     TEXT,
  launched_at      TIMESTAMPTZ,                -- block time of the verified create tx
  phase            TEXT NOT NULL DEFAULT 'bonding', -- bonding | graduated
  migrated_at      TIMESTAMPTZ,
  migration_signature TEXT,
  migration_status TEXT,                       -- null | pending | verified | rejected
  detected_at      TIMESTAMPTZ NOT NULL,
  detected_via     TEXT NOT NULL,              -- pumpportal | replay | fixture
  updated_at       TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (chain, mint)
);
-- Supply minted in the verified create tx, in whole tokens. Usually 1B; Pump's mayhem mode mints 2B.
ALTER TABLE tokens ADD COLUMN IF NOT EXISTS supply NUMERIC;
CREATE INDEX IF NOT EXISTS tokens_launch_idx ON tokens (launched_at DESC);
CREATE INDEX IF NOT EXISTS tokens_origin_idx ON tokens (origin_status, detected_at);

-- Every upstream event we saw, deduplicated by transaction signature.
CREATE TABLE IF NOT EXISTS token_events (
  signature   TEXT PRIMARY KEY,
  chain       TEXT NOT NULL DEFAULT 'solana',
  mint        TEXT NOT NULL,
  kind        TEXT NOT NULL,                   -- create | migrate
  source      TEXT NOT NULL,                   -- pumpportal | replay | fixture
  received_at TIMESTAMPTZ NOT NULL,
  payload     JSONB
);
CREATE INDEX IF NOT EXISTS token_events_mint_idx ON token_events (mint);

-- Append-only quote observations. One row per refresh that returned an exact-mint pair.
CREATE TABLE IF NOT EXISTS quotes (
  id              BIGSERIAL PRIMARY KEY,
  chain           TEXT NOT NULL DEFAULT 'solana',
  mint            TEXT NOT NULL,
  source          TEXT NOT NULL,               -- dexscreener | fixture
  source_url      TEXT,
  pair_address    TEXT NOT NULL,
  dex_id          TEXT,
  quote_symbol    TEXT,
  price_usd       NUMERIC,
  market_cap_usd  NUMERIC,
  fdv_usd         NUMERIC,
  liquidity_usd   NUMERIC,
  volume_h1_usd   NUMERIC,
  volume_h24_usd  NUMERIC,
  change_h1_pct   NUMERIC,
  change_h24_pct  NUMERIC,
  pair_created_at TIMESTAMPTZ,
  consistency     TEXT NOT NULL,               -- ok | mismatch | partial
  consistency_note TEXT,
  name            TEXT,
  symbol          TEXT,
  image_url       TEXT,
  observed_at     TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS quotes_mint_idx ON quotes (chain, mint, observed_at DESC);
-- "latest quote for this mint" lookups (status, hot set, art) filter on mint alone.
CREATE INDEX IF NOT EXISTS quotes_latest_idx ON quotes (mint, observed_at DESC, id DESC);

-- Cached original-source art, content-addressed. A room points at the sha, so later art changes never touch it.
CREATE TABLE IF NOT EXISTS art (
  chain        TEXT NOT NULL DEFAULT 'solana',
  mint         TEXT NOT NULL,
  origin_kind  TEXT,                           -- dex | metadata
  origin_url   TEXT,
  status       TEXT NOT NULL,                  -- cached | missing | rejected | error
  sha256       TEXT,
  content_type TEXT,
  bytes        INT,
  error        TEXT,
  attempts     INT NOT NULL DEFAULT 0,
  fetched_at   TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (chain, mint)
);
CREATE TABLE IF NOT EXISTS art_blobs (
  sha256       TEXT PRIMARY KEY,
  content_type TEXT NOT NULL,
  data         BYTEA NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL
);

-- Stream cursor and gaps. A gap is a stretch where we may have missed events and could not fully replay.
CREATE TABLE IF NOT EXISTS feed_checkpoints (
  feed           TEXT PRIMARY KEY,
  last_signature TEXT,
  last_event_at  TIMESTAMPTZ,
  connected_at   TIMESTAMPTZ,
  updated_at     TIMESTAMPTZ NOT NULL
);
CREATE TABLE IF NOT EXISTS feed_gaps (
  id          BIGSERIAL PRIMARY KEY,
  feed        TEXT NOT NULL,
  from_at     TIMESTAMPTZ NOT NULL,
  to_at       TIMESTAMPTZ NOT NULL,
  replayed    INT NOT NULL DEFAULT 0,
  status      TEXT NOT NULL,                   -- replayed | partial | unreplayed
  note        TEXT,
  created_at  TIMESTAMPTZ NOT NULL
);

-- Job runs, for health and freshness reporting.
CREATE TABLE IF NOT EXISTS ingest_runs (
  id          BIGSERIAL PRIMARY KEY,
  job         TEXT NOT NULL,                   -- quotes | verify | art | replay | prune
  started_at  TIMESTAMPTZ NOT NULL,
  finished_at TIMESTAMPTZ,
  ok          BOOLEAN,
  detail      JSONB
);
CREATE INDEX IF NOT EXISTS ingest_runs_job_idx ON ingest_runs (job, id DESC);

-- A room's frozen pool. Written in one transaction at draft kickoff; never updated.
CREATE TABLE IF NOT EXISTS room_snapshots (
  room_id     TEXT PRIMARY KEY,
  mode        TEXT NOT NULL,                   -- live | sample
  created_at  TIMESTAMPTZ NOT NULL,
  note        TEXT
);
CREATE TABLE IF NOT EXISTS room_snapshot_cards (
  room_id     TEXT NOT NULL REFERENCES room_snapshots(room_id),
  edition     TEXT NOT NULL,
  chain       TEXT NOT NULL DEFAULT 'solana',
  mint        TEXT NOT NULL,
  quote_id    BIGINT REFERENCES quotes(id),
  art_sha256  TEXT,
  frozen      JSONB NOT NULL,                  -- exactly what players saw
  PRIMARY KEY (room_id, edition)
);
`;
