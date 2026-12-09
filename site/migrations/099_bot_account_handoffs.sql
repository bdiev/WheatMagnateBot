-- A person playing as one of the bots from the OnFocus mod: the bot is taken offline meanwhile, and
-- whether it was enabled is kept so it comes back after the person leaves only if it was.
CREATE TABLE IF NOT EXISTS bot_account_handoffs (
  account_id UUID PRIMARY KEY REFERENCES bot_accounts(id) ON DELETE CASCADE,
  was_enabled BOOLEAN NOT NULL,
  player_uuid VARCHAR(36),
  server VARCHAR(128),
  token_id BIGINT,
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS bot_account_handoffs_last_seen_idx ON bot_account_handoffs(last_seen_at);
