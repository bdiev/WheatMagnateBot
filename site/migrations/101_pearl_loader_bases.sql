-- Several Pearl Loaders, one per base. Each loader has the word players
-- whisper to call it, and each player can have a chamber at every base.
ALTER TABLE bot_accounts ADD COLUMN IF NOT EXISTS pearl_keyword VARCHAR(32);

DROP INDEX IF EXISTS bot_accounts_one_pearl_loader_idx;

CREATE UNIQUE INDEX IF NOT EXISTS bot_accounts_pearl_keyword_idx
  ON bot_accounts (LOWER(pearl_keyword))
  WHERE role = 'pearl_loader' AND deleted_at IS NULL AND pearl_keyword IS NOT NULL;

-- { "<loader account id>": { "x": 1, "y": 64, "z": -20 } }
ALTER TABLE player_activity
  ADD COLUMN IF NOT EXISTS pearl_hatches JSONB NOT NULL DEFAULT '{}'::jsonb;

-- The chambers saved so far belong to the loader there was. Without one they
-- stay in pearl_hatch_x/y/z, which count for the loader while it is the only one.
WITH loader AS (
  SELECT id FROM bot_accounts
  WHERE role = 'pearl_loader' AND deleted_at IS NULL
  ORDER BY created_at, id
  LIMIT 1
)
UPDATE player_activity pa
SET pearl_hatches = jsonb_build_object(loader.id::text,
      jsonb_build_object('x', pa.pearl_hatch_x, 'y', pa.pearl_hatch_y, 'z', pa.pearl_hatch_z)),
    pearl_hatch_x = NULL,
    pearl_hatch_y = NULL,
    pearl_hatch_z = NULL
FROM loader
WHERE pa.pearl_hatch_x IS NOT NULL AND pa.pearl_hatch_y IS NOT NULL AND pa.pearl_hatch_z IS NOT NULL
  AND pa.pearl_hatches = '{}'::jsonb;
