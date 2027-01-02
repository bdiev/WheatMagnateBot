-- The bots' map as Xaero's World Map keeps it, for OnFocus to merge into the
-- player's own: the chunks of each region, packed (see xaero-files.js)
CREATE TABLE IF NOT EXISTS area_explorer_xaero_regions (
  server TEXT NOT NULL,
  dimension TEXT NOT NULL,
  x INTEGER NOT NULL,
  z INTEGER NOT NULL,
  data BYTEA NOT NULL,
  modified_ms BIGINT NOT NULL,
  PRIMARY KEY (server, dimension, x, z)
);
-- Deflated already
ALTER TABLE area_explorer_xaero_regions ALTER COLUMN data SET STORAGE EXTERNAL;
CREATE INDEX IF NOT EXISTS area_explorer_xaero_regions_modified_idx ON area_explorer_xaero_regions (modified_ms);
