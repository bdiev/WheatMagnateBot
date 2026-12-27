-- What the Mapartist is doing, so that a redeploy without a persistent data/
-- folder goes on from the same place: its setup, the stage and the map numbers.
-- The schematic itself stays in mapartist_schematics
CREATE TABLE IF NOT EXISTS mapartist_states (
  account_id UUID PRIMARY KEY REFERENCES bot_accounts(id) ON DELETE CASCADE,
  state JSONB NOT NULL,
  saved_at BIGINT NOT NULL
);
