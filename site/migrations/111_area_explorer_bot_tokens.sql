-- An Area Explorer bot reports under a token of its own, which nobody has to
-- make or copy: its account tells it from the mods
ALTER TABLE area_explorer_tokens ADD COLUMN IF NOT EXISTS account_id UUID REFERENCES bot_accounts(id) ON DELETE CASCADE;
CREATE UNIQUE INDEX IF NOT EXISTS area_explorer_tokens_account_idx ON area_explorer_tokens(account_id) WHERE account_id IS NOT NULL AND revoked_at IS NULL;
