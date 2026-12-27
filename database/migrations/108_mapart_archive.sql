-- Every picture the Mapartists built: a copy of its schematic, and the number
-- and time of each finished map. A run is one time a schematic is built
CREATE TABLE IF NOT EXISTS mapart_archive (
  id BIGSERIAL PRIMARY KEY,
  account_id UUID NOT NULL REFERENCES bot_accounts(id) ON DELETE CASCADE,
  run BIGINT NOT NULL,
  name VARCHAR(120) NOT NULL,
  tiles_x INTEGER NOT NULL,
  tiles_z INTEGER NOT NULL,
  tiles JSONB NOT NULL,
  -- tile number -> { "id": map number, "at": time }
  maps JSONB NOT NULL DEFAULT '{}'::jsonb,
  started_at TIMESTAMPTZ NOT NULL,
  finished_at TIMESTAMPTZ,
  UNIQUE (account_id, run)
);
