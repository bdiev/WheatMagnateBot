-- A scan of a rectangle marked on the map, in chunks; x, z and radius alone: a square round a place
ALTER TABLE vandora_scans
  ADD COLUMN IF NOT EXISTS min_cx INTEGER,
  ADD COLUMN IF NOT EXISTS min_cz INTEGER,
  ADD COLUMN IF NOT EXISTS max_cx INTEGER,
  ADD COLUMN IF NOT EXISTS max_cz INTEGER;
