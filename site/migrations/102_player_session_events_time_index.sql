-- The game chat reads joins and leaves by time: those between two messages.
CREATE INDEX IF NOT EXISTS player_session_events_time_idx
  ON player_session_events (occurred_at DESC, id DESC);
