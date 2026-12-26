-- Cape pictures from NameMC. A cape never changes, so each is asked for once
-- and stays available while NameMC refuses requests.
CREATE TABLE IF NOT EXISTS namemc_cape_textures (
  cape_hash VARCHAR(16) PRIMARY KEY,
  body BYTEA NOT NULL,
  fetched_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
