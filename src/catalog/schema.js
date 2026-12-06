// Postgres schema for the live coin catalog (v2). Idempotent: safe to run on every boot.
// Market values are NUMERIC (exact decimals) and nullable: a missing value is "unknown", never 0.
// Every table here is bounded by prune() in catalog.js; the comment on each says how.
export const SCHEMA = `
CREATE TABLE IF NOT EXISTS schema_info (key TEXT PRIMARY KEY, value TEXT NOT NULL);
INSERT INTO schema_info (key, value) VALUES ('version', '2') ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value;

-- One row per coin we have heard of. Pruned once outside the 72 h window plus a day (sooner for dead or unproven coins).
CREATE TABLE IF NOT EXISTS tokens (
  chain            TEXT NOT NULL DEFAULT 'solana',
  mint             TEXT NOT NULL,
  name             TEXT,
  symbol           TEXT,
  name_blocked     BOOLEAN NOT NULL DEFAULT false, -- name filter, computed when identity is set
  metadata_uri     TEXT,
  creator          TEXT,
  supply           NUMERIC,                    -- whole tokens: minted in the create tx, or read from the mint account
  origin           TEXT,                       -- 'pump' once proven
  origin_status    TEXT NOT NULL DEFAULT 'pending', -- pending | verified | rejected (proven not Pump) | unavailable (tx never readable)
  origin_signature TEXT,
  origin_slot      BIGINT,
  origin_checked_at TIMESTAMPTZ,
  origin_next_at   TIMESTAMPTZ,                -- earliest next lookup (backoff while a new tx is not readable yet)
  origin_attempts  INT NOT NULL DEFAULT 0,
  origin_error     TEXT,
  launched_at      TIMESTAMPTZ,                -- block time of the verified create tx
  phase            TEXT NOT NULL DEFAULT 'bonding', -- bonding | graduated
  migrated_at      TIMESTAMPTZ,
  migration_signature TEXT,
  migration_status TEXT,                       -- null | pending | verified | rejected | unavailable
  quote_checked_at TIMESTAMPTZ,                -- last time the quote provider was asked (round-robin for the hot set)
  detected_at      TIMESTAMPTZ NOT NULL,
  detected_via     TEXT NOT NULL,              -- pumpportal | chain | fixture
  updated_at       TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (chain, mint)
);
CREATE INDEX IF NOT EXISTS tokens_launch_idx ON tokens (launched_at DESC);
CREATE INDEX IF NOT EXISTS tokens_migrated_idx ON tokens (migrated_at DESC) WHERE migrated_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS tokens_pending_idx ON tokens (origin_next_at) WHERE origin_status = 'pending' OR migration_status = 'pending';

-- Every upstream event, deduplicated by transaction signature. Pruned with its token.
CREATE TABLE IF NOT EXISTS token_events (
  signature   TEXT PRIMARY KEY,
  chain       TEXT NOT NULL DEFAULT 'solana',
  mint        TEXT NOT NULL,
  kind        TEXT NOT NULL,                   -- create | migrate
  source      TEXT NOT NULL,                   -- pumpportal | chain | fixture
  received_at TIMESTAMPTZ NOT NULL,
  payload     JSONB
);
CREATE INDEX IF NOT EXISTS token_events_mint_idx ON token_events (mint);
CREATE INDEX IF NOT EXISTS token_events_received_idx ON token_events (received_at);

-- Durable chain index: every signature seen on Pump's create index (mint authority) or migration
-- index (migration account). A signature is only marked done once its transaction was read and judged,
-- so a crash, an RPC error or a tx that is not readable yet never loses it. Resolved rows pruned after a day.
CREATE TABLE IF NOT EXISTS chain_sigs (
  signature   TEXT PRIMARY KEY,
  index_name  TEXT NOT NULL,                   -- creates | migrations
  slot        BIGINT,
  block_time  TIMESTAMPTZ,
  status      TEXT NOT NULL,                   -- pending | event | known | not_event | failed_tx | unavailable | expired
  mint        TEXT,
  attempts    INT NOT NULL DEFAULT 0,
  next_at     TIMESTAMPTZ NOT NULL,
  error       TEXT,
  discovered_at TIMESTAMPTZ NOT NULL,
  resolved_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS chain_sigs_pending_idx ON chain_sigs (index_name, next_at) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS chain_sigs_time_idx ON chain_sigs (index_name, block_time);
CREATE INDEX IF NOT EXISTS chain_sigs_resolved_idx ON chain_sigs (resolved_at) WHERE status <> 'pending';
-- Older stretches still to enumerate (a pass that hit its page cap leaves the rest here, never skipped).
CREATE TABLE IF NOT EXISTS chain_ranges (
  id          BIGSERIAL PRIMARY KEY,
  index_name  TEXT NOT NULL,
  before_sig  TEXT NOT NULL,                   -- continue with signatures older than this
  until_sig   TEXT,                            -- stop at this one (exclusive); null = stop at stop_before
  stop_before TIMESTAMPTZ,                     -- for the first run: do not go back further than this
  pages       INT NOT NULL DEFAULT 0,
  created_at  TIMESTAMPTZ NOT NULL
);

-- Latest observation per coin, overwritten each refresh (one row per mint). Pruned with its token.
CREATE TABLE IF NOT EXISTS quote_latest (
  chain           TEXT NOT NULL DEFAULT 'solana',
  mint            TEXT NOT NULL,
  source          TEXT NOT NULL,
  source_url      TEXT,
  pair_address    TEXT NOT NULL,               -- the pinned pool: kept across refreshes unless it is replaced on purpose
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
  image_url       TEXT,
  candidates      INT,                         -- exact-mint pools seen in this response
  pool_switches   INT NOT NULL DEFAULT 0,
  switched_from   TEXT,                        -- the pool we left, and why, on the last switch
  switch_reason   TEXT,
  observed_at     TIMESTAMPTZ NOT NULL,        -- when these values were read upstream
  PRIMARY KEY (chain, mint)
);
CREATE INDEX IF NOT EXISTS quote_latest_observed_idx ON quote_latest (observed_at);

-- Sampled quote history: first quote, every pool switch, and then at most one row per sample interval.
-- Pruned after QUOTE_HISTORY_H. Rooms never point here: a room keeps its own frozen copy.
CREATE TABLE IF NOT EXISTS quotes (
  id              BIGSERIAL PRIMARY KEY,
  chain           TEXT NOT NULL DEFAULT 'solana',
  mint            TEXT NOT NULL,
  pair_address    TEXT NOT NULL,
  dex_id          TEXT,
  price_usd       NUMERIC,
  market_cap_usd  NUMERIC,
  fdv_usd         NUMERIC,
  liquidity_usd   NUMERIC,
  volume_h24_usd  NUMERIC,
  consistency     TEXT NOT NULL,
  reason          TEXT NOT NULL,               -- first | sample | pool_switch
  observed_at     TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS quotes_mint_idx ON quotes (mint, observed_at DESC);
CREATE INDEX IF NOT EXISTS quotes_observed_idx ON quotes (observed_at);

-- Art acquisition state per coin (only board candidates are fetched). Pruned with its token.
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
CREATE INDEX IF NOT EXISTS art_sha_idx ON art (sha256);
-- Content-addressed image bytes. Collected when no coin and no live room snapshot refers to them.
CREATE TABLE IF NOT EXISTS art_blobs (
  sha256       TEXT PRIMARY KEY,
  content_type TEXT NOT NULL,
  data         BYTEA NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL
);

-- Cursors (one row per feed / chain index head).
CREATE TABLE IF NOT EXISTS feed_checkpoints (
  feed           TEXT PRIMARY KEY,
  last_signature TEXT,
  last_event_at  TIMESTAMPTZ,
  connected_at   TIMESTAMPTZ,
  updated_at     TIMESTAMPTZ NOT NULL
);
-- Stretches we may not have covered. Pruned after 7 days.
CREATE TABLE IF NOT EXISTS feed_gaps (
  id          BIGSERIAL PRIMARY KEY,
  feed        TEXT NOT NULL,
  from_at     TIMESTAMPTZ NOT NULL,
  to_at       TIMESTAMPTZ NOT NULL,
  replayed    INT NOT NULL DEFAULT 0,
  status      TEXT NOT NULL,                   -- covered | partial | open
  note        TEXT,
  created_at  TIMESTAMPTZ NOT NULL
);

-- One row per job: last success, last failure and counters (not a row per run).
CREATE TABLE IF NOT EXISTS job_state (
  job          TEXT PRIMARY KEY,
  runs         BIGINT NOT NULL DEFAULT 0,
  failures     BIGINT NOT NULL DEFAULT 0,
  last_ok_at   TIMESTAMPTZ,
  last_fail_at TIMESTAMPTZ,
  last_error   TEXT,
  last_detail  JSONB,
  last_ms      INT,
  updated_at   TIMESTAMPTZ NOT NULL
);

-- RPC metering per hour, process and method. Pruned after 35 days.
CREATE TABLE IF NOT EXISTS rpc_usage (
  hour     TIMESTAMPTZ NOT NULL,
  process  TEXT NOT NULL,
  method   TEXT NOT NULL,
  calls    BIGINT NOT NULL DEFAULT 0,          -- first attempts
  retries  BIGINT NOT NULL DEFAULT 0,          -- repeat attempts after 429 / 5xx / timeouts
  errors   BIGINT NOT NULL DEFAULT 0,          -- calls that finally failed
  limited  BIGINT NOT NULL DEFAULT 0,          -- responses that were rate limits
  credits  BIGINT NOT NULL DEFAULT 0,          -- every request sent, at the provider's weight
  PRIMARY KEY (hour, process, method)
);

-- Live rooms (the game state), so a restart or deploy keeps them. Deleted after they expire.
CREATE TABLE IF NOT EXISTS rooms (
  room_id     TEXT PRIMARY KEY,
  state       JSONB NOT NULL,
  expires_at  TIMESTAMPTZ NOT NULL,
  updated_at  TIMESTAMPTZ NOT NULL
);

-- A room's frozen pool, written in one transaction before the room is published. Never updated;
-- deleted SNAPSHOT_KEEP_H after the room expires.
CREATE TABLE IF NOT EXISTS room_snapshots (
  room_id     TEXT PRIMARY KEY,
  mode        TEXT NOT NULL,                   -- live | sample
  created_at  TIMESTAMPTZ NOT NULL,
  expires_at  TIMESTAMPTZ NOT NULL,
  note        TEXT
);
CREATE TABLE IF NOT EXISTS room_snapshot_cards (
  room_id      TEXT NOT NULL REFERENCES room_snapshots(room_id) ON DELETE CASCADE,
  edition      TEXT NOT NULL,
  chain        TEXT NOT NULL DEFAULT 'solana',
  mint         TEXT NOT NULL,
  pair_address TEXT,                           -- the exact pool the frozen price came from
  quote_observed_at TIMESTAMPTZ,
  art_sha256   TEXT,
  frozen       JSONB NOT NULL,                 -- exactly what players saw
  PRIMARY KEY (room_id, edition)
);
CREATE INDEX IF NOT EXISTS room_snapshot_cards_art_idx ON room_snapshot_cards (art_sha256);
`;
