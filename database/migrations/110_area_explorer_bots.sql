-- A bot with this role is an Area Explorer of its own: it flies over the area
-- picked on the site's map, with no game or computer needed
ALTER TABLE bot_accounts DROP CONSTRAINT IF EXISTS bot_accounts_role_check;
ALTER TABLE bot_accounts
  ADD CONSTRAINT bot_accounts_role_check
  CHECK (role IN ('general', 'pearl_loader', 'mapartist', 'area_explorer'));

-- The bot's run, next to nothing on its disk: a redeploy replaces the container
CREATE TABLE IF NOT EXISTS area_explorer_bot_runs (
  account_id UUID PRIMARY KEY REFERENCES bot_accounts(id) ON DELETE CASCADE,
  state JSONB NOT NULL,
  saved_at BIGINT NOT NULL
);

-- The bot process writes what it reports to the database itself. What open
-- dashboards should hear of waits here for the site process to pass on
CREATE TABLE IF NOT EXISTS area_explorer_relay (
  id BIGSERIAL PRIMARY KEY,
  payload JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
