-- A bot with this role builds map arts from an uploaded schematic
ALTER TABLE bot_accounts DROP CONSTRAINT IF EXISTS bot_accounts_role_check;
ALTER TABLE bot_accounts
  ADD CONSTRAINT bot_accounts_role_check
  CHECK (role IN ('general', 'pearl_loader', 'mapartist'));

-- The schematic each Mapartist works on: one string of 128x128 carpet colours
-- per map. Every upload gets a new id, so the bot notices it
CREATE SEQUENCE IF NOT EXISTS mapartist_schematics_id_seq;
CREATE TABLE IF NOT EXISTS mapartist_schematics (
  account_id UUID PRIMARY KEY REFERENCES bot_accounts(id) ON DELETE CASCADE,
  id BIGINT NOT NULL DEFAULT nextval('mapartist_schematics_id_seq'),
  name VARCHAR(120) NOT NULL,
  tiles_x INTEGER NOT NULL,
  tiles_z INTEGER NOT NULL,
  tiles JSONB NOT NULL,
  counts JSONB NOT NULL,
  uploaded_by VARCHAR(64),
  uploaded_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
