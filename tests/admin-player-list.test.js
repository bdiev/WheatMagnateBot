'use strict';

// The Admin player list against a real Postgres: message totals kept by the chat
// table, paging from the last listed player, filters, counters and tags.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');
const { getAdminPlayers, tagAdminPlayers } = require('../site/server');

const migrationName = '103_player_message_totals.sql';
const migration = fs.readFileSync(path.join(__dirname, '../database/migrations', migrationName), 'utf8');
const admin = { username: 'SiteAdmin', role: 'admin', status: 'approved' };
const uuid = id => `00000000-0000-4000-8000-${String(id).padStart(12, '0')}`;

async function run() {
  assert.equal(migration, fs.readFileSync(path.join(__dirname, '../site/migrations', migrationName), 'utf8'),
    'the bot and the site must install the same message totals');
  const db = new PGlite();
  const pool = { query: (sql, params) => db.query(sql, params), connect: async () => ({ query: (sql, params) => db.query(sql, params), release() {} }) };
  const list = async (query = '') => getAdminPlayers(admin, new URL(`https://example.test/api/admin/players?${query}`), pool);
  const names = payload => payload.players.map(player => player.username);
  try {
    await db.exec(`
      CREATE TABLE player_activity (
        id SERIAL PRIMARY KEY, username TEXT NOT NULL, player_uuid UUID, last_seen TIMESTAMPTZ, last_online TIMESTAMPTZ,
        registration_at TIMESTAMPTZ, is_online BOOLEAN NOT NULL DEFAULT FALSE, admin_notes TEXT, admin_tags TEXT[] NOT NULL DEFAULT '{}'
      );
      CREATE TABLE player_playtime (username TEXT, player_uuid UUID, total_seconds BIGINT, tracking_since TIMESTAMPTZ);
      CREATE TABLE player_name_history (player_uuid UUID NOT NULL, username TEXT NOT NULL, last_seen TIMESTAMPTZ);
      CREATE TABLE game_chat_messages (id SERIAL, username TEXT NOT NULL, player_uuid UUID, message_count INTEGER NOT NULL DEFAULT 1, is_visible BOOLEAN DEFAULT TRUE);
      INSERT INTO game_chat_messages (username, player_uuid, message_count) VALUES
        ('Alpha', '${uuid(1)}', 1), ('Alpha', '${uuid(1)}', 4), ('legacy', NULL, 2), ('Legacy', NULL, 1);
    `);
    await db.exec(migration);
    const totals = async () => Object.fromEntries((await db.query('SELECT identity_key, total_messages::int AS n FROM player_message_totals WHERE total_messages<>0')).rows.map(row => [row.identity_key, row.n]));
    assert.deepEqual(await totals(), { [uuid(1)]: 5, 'name:legacy': 3 }, 'existing chat is counted once');

    await db.query(`INSERT INTO game_chat_messages (username, player_uuid, message_count) VALUES ('Alpha','${uuid(1)}',1),('LEGACY',NULL,1),('Zero',NULL,0)`);
    assert.deepEqual(await totals(), { [uuid(1)]: 6, 'name:legacy': 4 });
    await db.query('UPDATE game_chat_messages SET is_visible=FALSE');
    assert.deepEqual(await totals(), { [uuid(1)]: 6, 'name:legacy': 4 }, 'hiding a message does not change the total');
    await db.query(`UPDATE game_chat_messages SET player_uuid='${uuid(2)}' WHERE LOWER(username)='legacy'`);
    assert.deepEqual(await totals(), { [uuid(1)]: 6, [uuid(2)]: 4 }, 'a learned UUID takes its messages with it');
    await db.query(`DELETE FROM game_chat_messages WHERE message_count=4`);
    assert.deepEqual(await totals(), { [uuid(1)]: 2, [uuid(2)]: 4 });

    await db.query(`
      INSERT INTO player_activity (username, player_uuid, last_seen, registration_at, is_online, admin_notes, admin_tags) VALUES
        ('Alpha', '${uuid(1)}', NOW()-INTERVAL '3 days', NOW()-INTERVAL '90 days', TRUE, 'Watch', '{Builder}'),
        ('Legacy', '${uuid(2)}', NOW()-INTERVAL '1 hour', NOW()-INTERVAL '2 days', FALSE, NULL, '{bot,builder}'),
        ('under_score', NULL, NULL, NULL, FALSE, '', '{}'),
        ('underXscore', '${uuid(4)}', NOW()-INTERVAL '2 days', NOW()-INTERVAL '40 days', FALSE, NULL, '{}')`);
    await db.query(`INSERT INTO player_playtime VALUES ('Alpha','${uuid(1)}',500,NULL),('Legacy','${uuid(2)}',500,NULL),('under_score',NULL,900,NULL)`);
    await db.query(`INSERT INTO player_name_history VALUES ('${uuid(4)}','FormerName',NOW())`);

    const first = await list();
    assert.deepEqual(names(first), ['under_score', 'Alpha', 'Legacy', 'underXscore'], 'most playtime first by default');
    assert.equal(first.total, 4);
    assert.deepEqual(first.summary.counts, { all: 4, online: 1, new: 1, bots: 1, notes: 1, nouuid: 1 });
    assert.deepEqual(first.summary.tags.map(item => [item.tag.toLowerCase(), item.players]), [['builder', 2], ['bot', 1]]);
    assert.equal(first.players[2].totalMessages, 4);
    assert.equal(first.players[2].isNew, true);
    assert.equal('pearlHatches' in first.players[0], false, 'pearl chambers are loaded with the profile, not the list');

    assert.deepEqual(names(await list('sort=seen&direction=desc')), ['Alpha', 'Legacy', 'underXscore', 'under_score'], 'online now, then the most recent, never seen last');
    assert.deepEqual(names(await list('sort=seen&direction=asc')), ['under_score', 'underXscore', 'Legacy', 'Alpha']);
    assert.deepEqual(names(await list('sort=joindate&direction=desc')), ['Legacy', 'underXscore', 'Alpha', 'under_score']);
    assert.deepEqual(names(await list('sort=messages&direction=desc')), ['Legacy', 'Alpha', 'under_score', 'underXscore']);
    assert.deepEqual(names(await list('sort=nickname&direction=asc')), ['Alpha', 'Legacy', ...names(await list('sort=nickname&direction=asc')).slice(2)]);

    assert.deepEqual(names(await list('query=r_s')), ['under_score'], 'an underscore is a letter, not a wildcard');
    assert.deepEqual(names(await list('query=formern')), ['underXscore'], 'old names are searched too');
    assert.deepEqual(names(await list('filter=bots')), ['Legacy']);
    assert.deepEqual(names(await list('filter=notes')), ['Alpha']);
    assert.deepEqual(names(await list('filter=nouuid')), ['under_score']);
    assert.deepEqual(names(await list('tag=BUILDER')), ['Alpha', 'Legacy']);
    assert.deepEqual((await list('filter=online&query=nobody')).players, []);
    assert.deepEqual(Object.keys(await list('summary=only')), ['summary']);

    // Every order pages through all players exactly once, equal values included
    await db.query(`INSERT INTO player_activity (username, player_uuid, last_seen, registration_at)
      SELECT 'Player'||n, NULL, CASE WHEN n%3=0 THEN NULL ELSE NOW()-(n%4)*INTERVAL '1.000123 days' END, CASE WHEN n%2=0 THEN '2026-01-01T00:00:00.123456Z'::timestamptz END
      FROM GENERATE_SERIES(1,30) n`);
    for (const sort of ['playtime', 'messages', 'nickname', 'uuid', 'joindate', 'seen']) {
      for (const direction of ['asc', 'desc']) {
        const whole = names(await list(`sort=${sort}&direction=${direction}&limit=200`));
        const paged = [];
        let cursor = null;
        do {
          const page = await list(`sort=${sort}&direction=${direction}&limit=7${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
          assert.equal(page.total, 34);
          assert.equal('summary' in page, !cursor, 'counters come with the first page only');
          paged.push(...names(page));
          cursor = page.nextCursor;
        } while (cursor);
        assert.equal(whole.length, 34);
        assert.deepEqual(paged, whole, `${sort} ${direction}`);
      }
    }
    for (const cursor of ['x', '["1"]', '["a","b","1"]', '["1","b","1;"]']) {
      await assert.rejects(list(`cursor=${encodeURIComponent(cursor)}`), error => error.statusCode === 400);
    }

    const audits = [];
    const tag = body => tagAdminPlayers(admin, body, pool, entry => audits.push(entry));
    const added = await tag({ players: [uuid(1), uuid(2), '3'], add: ['Bot'] });
    assert.equal(added.changed, 2, 'a player who has the tag in another case is left alone');
    assert.deepEqual(added.players.map(player => player.tags), [['Builder', 'Bot'], ['bot', 'builder'], ['Bot']]);
    assert.deepEqual(audits[0].details.players, ['Alpha', 'under_score']);
    const removed = await tag({ players: [uuid(1), uuid(2)], remove: ['BUILDER'] });
    assert.deepEqual(removed.players.map(player => player.tags), [['Bot'], ['bot']], 'other tags stay');
    await tag({ players: [uuid(1)], add: ['bot'] });
    assert.equal(audits.length, 2, 'nothing changed, nothing is logged');
    await assert.rejects(tag({ players: [uuid(1)] }), /Enter a tag/);
    await assert.rejects(tag({ players: [], add: ['x'] }), /Choose from 1/);
    await assert.rejects(tag({ players: [uuid(1)], add: ['bad/tag'] }), /Each tag must be/);
    await assert.rejects(tag({ players: [uuid(99)], add: ['x'] }), error => error.statusCode === 404);
    await db.query(`UPDATE player_activity SET admin_tags=ARRAY(SELECT 't'||n FROM GENERATE_SERIES(1,20) n) WHERE username='Alpha'`);
    await assert.rejects(tag({ players: [uuid(2), uuid(1)], add: ['one-more'] }), error => error.statusCode === 409);
    assert.deepEqual((await list('query=Legacy')).players[0].tags, ['bot'], 'a refused change changes nobody');
    await assert.rejects(tagAdminPlayers({ username: 'x', role: 'user', status: 'approved' }, {}, pool), error => error.statusCode === 403);
  } finally {
    await db.close();
  }
}

run().then(() => { console.log('Admin player list tests passed.'); process.exit(0); }, error => { console.error(error); process.exit(1); });
