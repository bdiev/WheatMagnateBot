-- The command that took the bot offline for a handoff: the mod waits for it to be done before it
-- connects, so the bot is out of the game before the player logs in.
ALTER TABLE bot_account_handoffs ADD COLUMN IF NOT EXISTS stop_command_id BIGINT;
