-- How long the loader took from the player's whisper to standing ready at the
-- pearl. duration_ms also counts the player's answer and the new pearl, so it
-- cannot tell the next player how long to wait. Empty when the loader was
-- already in game for the queue or never got ready.
ALTER TABLE pearl_loader_requests ADD COLUMN IF NOT EXISTS ready_ms INTEGER;
