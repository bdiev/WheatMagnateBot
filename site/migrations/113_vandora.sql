-- Vandora: an administrator's own scans round a place, done by an Area Explorer
-- bot. All of it is kept away from the Area Explorer's tables, which every
-- member sees: the map, the finds, where the place is and how the scan goes
CREATE TABLE IF NOT EXISTS vandora_region_tiles (LIKE area_explorer_region_tiles INCLUDING ALL);
CREATE TABLE IF NOT EXISTS vandora_region_dirty (LIKE area_explorer_region_dirty INCLUDING ALL);

CREATE TABLE IF NOT EXISTS vandora_finds (
  id BIGSERIAL PRIMARY KEY,
  server TEXT NOT NULL,
  dimension TEXT NOT NULL,
  kind TEXT NOT NULL,
  x INTEGER NOT NULL,
  y INTEGER NOT NULL,
  z INTEGER NOT NULL,
  found_at TIMESTAMPTZ NOT NULL,
  name TEXT NOT NULL,
  item_count INTEGER NOT NULL DEFAULT 0,
  label TEXT NOT NULL DEFAULT '',
  details TEXT NOT NULL DEFAULT '',
  dedupe_key TEXT NOT NULL,
  UNIQUE (server, dimension, dedupe_key)
);

CREATE SEQUENCE IF NOT EXISTS vandora_scan_ids;
-- The last scan of each bot: asked for here, and how it goes written back by the bot
CREATE TABLE IF NOT EXISTS vandora_scans (
  account_id UUID PRIMARY KEY REFERENCES bot_accounts(id) ON DELETE CASCADE,
  id BIGINT NOT NULL DEFAULT nextval('vandora_scan_ids'),
  x INTEGER NOT NULL,
  z INTEGER NOT NULL,
  radius INTEGER NOT NULL,
  requested_by TEXT NOT NULL DEFAULT '',
  requested_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  state TEXT NOT NULL DEFAULT 'requested' CHECK (state IN ('requested', 'running', 'completed', 'stopped', 'rejected')),
  message TEXT NOT NULL DEFAULT '',
  progress JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
