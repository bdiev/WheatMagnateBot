-- Map arts the Mapartist builds one after another once the current one is done.
-- The first of them moves to mapartist_schematics when the bot begins it
CREATE SEQUENCE IF NOT EXISTS mapartist_queue_position_seq;
CREATE TABLE IF NOT EXISTS mapartist_queue (
  id BIGSERIAL PRIMARY KEY,
  account_id UUID NOT NULL REFERENCES bot_accounts(id) ON DELETE CASCADE,
  position BIGINT NOT NULL DEFAULT nextval('mapartist_queue_position_seq'),
  name VARCHAR(120) NOT NULL,
  tiles_x INTEGER NOT NULL,
  tiles_z INTEGER NOT NULL,
  tiles JSONB NOT NULL,
  counts JSONB NOT NULL,
  added_by VARCHAR(64),
  added_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS mapartist_queue_order_idx ON mapartist_queue(account_id, position);
