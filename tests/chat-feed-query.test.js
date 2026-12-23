'use strict';

// The chat feed's SQL on a real Postgres (PGlite): real join/leave history,
// counters that match the feed, and the small live answers.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Pool } = require('../site/node_modules/pg');
const { PGlite } = require('@electric-sql/pglite');

const db = new PGlite();
const queries = [];
const query = async (sql, params) => {
  queries.push(typeof sql === 'string' ? sql : sql.text);
  return db.query(sql, params);
};
Pool.prototype.query = query;
process.env.DATABASE_URL ||= 'postgres://test:test@127.0.0.1:1/test';
const { getChat } = require('../site/server');

const migrations = path.join(__dirname, '..', 'site', 'migrations');
const indexSql = fs.readFileSync(path.join(migrations, '102_player_session_events_time_index.sql'), 'utf8');
assert.equal(indexSql, fs.readFileSync(path.join(__dirname, '..', 'database', 'migrations', '102_player_session_events_time_index.sql'), 'utf8'),
  'the bot and the site must install the same index');

const chat = params => getChat(new URL(`http://site/api/chat?${params}`));
const ago = seconds => new Date(Date.now() - seconds * 1000).toISOString();

(async () => {
  await db.exec(`
    CREATE TABLE game_chat_messages (id BIGSERIAL PRIMARY KEY, username VARCHAR(255), player_uuid UUID, message TEXT,
      message_count INT NOT NULL DEFAULT 1, is_visible BOOLEAN NOT NULL DEFAULT TRUE, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW());
    CREATE TABLE player_activity (id SERIAL PRIMARY KEY, username VARCHAR(255), player_uuid UUID, last_seen TIMESTAMP,
      last_online TIMESTAMP, is_online BOOLEAN DEFAULT FALSE, admin_tags TEXT[], registration_at TIMESTAMPTZ);
  `);
  await db.exec(fs.readFileSync(path.join(migrations, '046_remove_incident_timeline.sql'), 'utf8').split('DO $$')[0]);
  await db.exec(indexSql);

  const say = (username, message, seconds, visible = true) => db.query(
    'INSERT INTO game_chat_messages (username, message, created_at, is_visible) VALUES ($1, $2, $3, $4)',
    [username, message, ago(seconds), visible]
  );
  const event = (username, type, seconds) => db.query(
    'INSERT INTO player_session_events (username, event_type, occurred_at) VALUES ($1, $2, $3)', [username, type, ago(seconds)]
  );
  await db.query("INSERT INTO player_activity (username, admin_tags, registration_at) VALUES ('Helper', '{Bot}', '2020-01-01'), ('Rookie', '{}', NOW() - INTERVAL '1 hour')");

  await event('Old', 'player_joined', 900);
  await say('Alpha', 'first', 600);          // 1
  await event('Rookie', 'player_joined', 500);
  await event('Rookie', 'player_left', 450);
  await event('rookie', 'player_joined', 440); // the same player again
  await say('Beta', 'second', 400);          // 2
  await say('Ignored', 'spam', 390, false);  // 3, hidden
  // The bot reconnected: everyone online is written down again
  for (let index = 0; index < 8; index++) await event(`Online_${index}`, 'player_joined', 300 - index * 0.1);
  await event('Helper', 'player_left', 200);
  await say('Alpha', 'third', 100);          // 4

  const full = await chat('limit=2');
  assert.deepEqual(full.messages.map(item => item.message), ['second', 'left the game', 'third'],
    'events reach back to the oldest message, and a reconnect is no crowd of players joining');
  assert.equal(full.messages[1].isBot, true);
  assert.equal(full.nextBeforeId, '2');
  assert.equal(full.latestEventId, '13');
  assert.deepEqual(full.totals, { allTime: 3, last24h: 3, activeChatters24h: 2 }, 'hidden messages are not counted');
  assert.deepEqual(full.topChatters, [{ username: 'Alpha', count: 2 }, { username: 'Beta', count: 1 }]);
  assert.equal(full.hourly.reduce((sum, item) => sum + item.value, 0), 3);
  assert.equal(full.daily.reduce((sum, item) => sum + item.value, 0), 3);
  assert.equal(full.monthly.reduce((sum, item) => sum + item.value, 0), 3);

  const older = await chat('limit=2&before=2');
  assert.deepEqual(older.messages.map(item => `${item.username} ${item.message}`),
    ['Alpha first', 'Rookie joined the game', 'Rookie left the game', 'rookie joined the game'],
    'an older page brings every join and leave of its time, not only the last one of each player');
  assert.equal(older.messages[1].isNewPlayer, true);
  assert.equal(new Set(older.messages.map(item => item.id)).size, 4);

  queries.length = 0;
  const feedOnly = await chat('limit=2&summary=0');
  assert.equal('totals' in feedOnly, false);
  assert.equal(queries.length, 3, 'the feed is loaded without counting the archive');
  const summary = await chat('summary=1');
  assert.deepEqual(Object.keys(summary).sort(), ['daily', 'hourly', 'monthly', 'topChatters', 'totals']);

  await say('Beta', 'news', 5);
  await event('Rookie', 'player_left', 3);
  const live = await chat(`after=4&limit=100&afterEvent=${full.latestEventId}`);
  assert.deepEqual(live.messages.map(item => item.message), ['news', 'left the game']);
  assert.deepEqual([live.latestId, live.latestEventId, live.hasGap], ['5', '14', false]);
  const quiet = await chat(`after=5&limit=100&afterEvent=${live.latestEventId}`);
  assert.deepEqual([quiet.messages.length, quiet.latestId, quiet.latestEventId], [0, '5', '14']);
  for (let index = 0; index < 8; index++) await event(`Online_${index}`, 'player_joined', 1);
  const burst = await chat('after=5&limit=100&afterEvent=14');
  assert.deepEqual([burst.messages.length, burst.latestEventId], [0, '22'], 'a skipped crowd is not asked for again');

  assert.deepEqual((await chat('q=second')).messages.map(item => item.message), ['second'], 'a search has messages only');
  assert.deepEqual((await chat('around=2&limit=10')).messages.map(item => item.message), ['first', 'second', 'third', 'news']);

  await db.close();
  console.log('Chat feed query tests passed.');
  process.exit(0);
})().catch(error => { console.error(error); process.exit(1); });
