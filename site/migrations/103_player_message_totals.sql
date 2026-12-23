-- Messages per player, kept up to date by the chat table itself, so lists that
-- show or sort by the total do not add up the whole chat archive each time.
-- Chat stored without a UUID is counted under 'name:<lower-case name>'.
CREATE TABLE IF NOT EXISTS player_message_totals (
  identity_key TEXT PRIMARY KEY,
  total_messages BIGINT NOT NULL DEFAULT 0
);

CREATE OR REPLACE FUNCTION track_player_message_totals() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO player_message_totals (identity_key, total_messages)
    SELECT COALESCE(player_uuid::text, 'name:' || LOWER(username)) AS identity_key, SUM(message_count)
    FROM new_rows GROUP BY 1 HAVING SUM(message_count) <> 0 ORDER BY 1
    ON CONFLICT (identity_key) DO UPDATE
    SET total_messages = player_message_totals.total_messages + EXCLUDED.total_messages;
  ELSIF TG_OP = 'DELETE' THEN
    INSERT INTO player_message_totals (identity_key, total_messages)
    SELECT COALESCE(player_uuid::text, 'name:' || LOWER(username)) AS identity_key, -SUM(message_count)
    FROM old_rows GROUP BY 1 HAVING SUM(message_count) <> 0 ORDER BY 1
    ON CONFLICT (identity_key) DO UPDATE
    SET total_messages = player_message_totals.total_messages + EXCLUDED.total_messages;
  ELSE
    -- A player's UUID becoming known moves their earlier messages to it
    INSERT INTO player_message_totals (identity_key, total_messages)
    SELECT identity_key, SUM(message_count)
    FROM (
      SELECT COALESCE(player_uuid::text, 'name:' || LOWER(username)) AS identity_key, message_count FROM new_rows
      UNION ALL
      SELECT COALESCE(player_uuid::text, 'name:' || LOWER(username)), -message_count FROM old_rows
    ) changed
    GROUP BY 1 HAVING SUM(message_count) <> 0 ORDER BY 1
    ON CONFLICT (identity_key) DO UPDATE
    SET total_messages = player_message_totals.total_messages + EXCLUDED.total_messages;
  END IF;
  RETURN NULL;
END
$$;

-- The triggers come first: creating them blocks chat writes until this
-- migration commits, so no message is missed or counted twice below.
DROP TRIGGER IF EXISTS game_chat_messages_totals_insert ON game_chat_messages;
CREATE TRIGGER game_chat_messages_totals_insert AFTER INSERT ON game_chat_messages
  REFERENCING NEW TABLE AS new_rows
  FOR EACH STATEMENT EXECUTE FUNCTION track_player_message_totals();

DROP TRIGGER IF EXISTS game_chat_messages_totals_update ON game_chat_messages;
CREATE TRIGGER game_chat_messages_totals_update AFTER UPDATE ON game_chat_messages
  REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows
  FOR EACH STATEMENT EXECUTE FUNCTION track_player_message_totals();

DROP TRIGGER IF EXISTS game_chat_messages_totals_delete ON game_chat_messages;
CREATE TRIGGER game_chat_messages_totals_delete AFTER DELETE ON game_chat_messages
  REFERENCING OLD TABLE AS old_rows
  FOR EACH STATEMENT EXECUTE FUNCTION track_player_message_totals();

DELETE FROM player_message_totals;
INSERT INTO player_message_totals (identity_key, total_messages)
SELECT COALESCE(player_uuid::text, 'name:' || LOWER(username)), SUM(message_count)
FROM game_chat_messages GROUP BY 1;
