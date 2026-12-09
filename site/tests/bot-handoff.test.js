'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');
const { cleanUsername, createBotHandoffService } = require('../bot-handoff');

const ONLINE_BOT = '00000000-0000-4000-8000-000000000001';
const OFFLINE_BOT = '00000000-0000-4000-8000-000000000002';

function fakeResponse() {
  return { statusCode: null, body: null };
}

async function run() {
  const db = new PGlite();
  try {
    await db.exec(`CREATE TABLE bot_accounts (
      id UUID PRIMARY KEY, username TEXT NOT NULL, display_name TEXT, enabled BOOLEAN NOT NULL,
      role TEXT, is_default BOOLEAN NOT NULL DEFAULT FALSE, sort_order INTEGER NOT NULL DEFAULT 0,
      deleted_at TIMESTAMPTZ
    )`);
    await db.exec(`CREATE TABLE bot_commands (id BIGSERIAL PRIMARY KEY, account_id UUID, command_type TEXT, status TEXT NOT NULL DEFAULT 'pending')`);
    await db.exec(fs.readFileSync(path.join(__dirname, '../migrations/099_bot_account_handoffs.sql'), 'utf8'));
    await db.exec(fs.readFileSync(path.join(__dirname, '../migrations/100_bot_account_handoff_stop_command.sql'), 'utf8'));
    await db.query(`INSERT INTO bot_accounts (id, username, display_name, enabled, is_default) VALUES
      ($1, 'WheatMagnate', 'Wheat', TRUE, TRUE), ($2, 'SpareBot', 'Spare', FALSE, FALSE)`, [ONLINE_BOT, OFFLINE_BOT]);

    const pool = { query: (sql, values) => db.query(sql, values) };
    const commands = [];
    const setEnabled = async (id, enabled) => db.query('UPDATE bot_accounts SET enabled=$2 WHERE id=$1', [id, enabled]);
    let body = {};
    const service = createBotHandoffService({
      pool,
      authenticate: async req => (req.headers.authorization === 'Bearer good' ? { id: 7, name: 'PC' } : null),
      readJsonBody: async () => body,
      sendJson: (res, statusCode, payload) => Object.assign(res, { statusCode, body: payload }),
      sendError: (res, statusCode, message) => Object.assign(res, { statusCode, body: { error: message } }),
      enforceRateLimit: () => true,
      setAccountEnabled: setEnabled,
      queueAccountCommand: async (id, type) => {
        commands.push([id, type]);
        const { rows } = await db.query('INSERT INTO bot_commands (account_id, command_type) VALUES ($1, $2) RETURNING id', [id, type]);
        return { command: { id: String(rows[0].id) } };
      },
      timeoutMs: 1_000
    });
    const call = async (payload, authorization = 'Bearer good') => {
      body = payload;
      const res = fakeResponse();
      await service.handleRequest({ method: 'POST', headers: { authorization } }, res);
      return res;
    };
    const enabled = async id => (await db.query('SELECT enabled FROM bot_accounts WHERE id=$1', [id])).rows[0].enabled;

    assert.equal((await call({ action: 'begin', username: 'WheatMagnate' }, 'Bearer bad')).statusCode, 401);
    assert.equal((await call({ action: 'begin', username: '../x' })).statusCode, 400);
    assert.deepEqual((await call({ action: 'begin', username: 'SomePlayer' })).body, { account: null });

    // An online bot steps out, and a second begin (a reconnect) doesn't stop it again
    let res = await call({ action: 'begin', username: 'wheatmagnate', server: 'example.org' });
    assert.deepEqual(res.body, { account: 'Wheat', wasOnline: true, started: true, ready: false });
    // Not ready until the bot has carried out the stop
    assert.deepEqual((await call({ action: 'status', username: 'WheatMagnate' })).body, { account: 'Wheat', ready: false });
    await db.exec("UPDATE bot_commands SET status = 'done' WHERE command_type = 'account_stop'");
    assert.equal((await call({ action: 'status', username: 'WheatMagnate' })).body.ready, true);
    assert.equal(await enabled(ONLINE_BOT), false);
    res = await call({ action: 'heartbeat', username: 'WheatMagnate' });
    assert.equal(res.body.started, false);
    assert.deepEqual(commands, [[ONLINE_BOT, 'account_stop']]);

    // Leaving brings it back
    res = await call({ action: 'end', username: 'WheatMagnate' });
    assert.equal(res.body.restarted, true);
    assert.equal(await enabled(ONLINE_BOT), true);
    assert.deepEqual(commands.at(-1), [ONLINE_BOT, 'account_start']);
    assert.equal((await call({ action: 'end', username: 'WheatMagnate' })).body.released, false);

    // An offline bot stays offline
    commands.length = 0;
    res = await call({ action: 'begin', username: 'SpareBot' });
    assert.equal(res.body.wasOnline, false);
    assert.equal(res.body.ready, true);
    res = await call({ action: 'end', username: 'SpareBot' });
    assert.equal(res.body.restarted, false);
    assert.equal(await enabled(OFFLINE_BOT), false);
    assert.deepEqual(commands, []);

    // A player who stops checking in gives the bot back after the timeout
    await call({ action: 'begin', username: 'WheatMagnate' });
    assert.deepEqual(await service.expireStale(), []);
    await db.query(`UPDATE bot_account_handoffs SET last_seen_at = NOW() - INTERVAL '5 seconds'`);
    const expired = await service.expireStale();
    assert.equal(expired.length, 1);
    assert.equal(expired[0].restarted, true);
    assert.equal(await enabled(ONLINE_BOT), true);

    // A Start or Stop by hand meanwhile wins: nothing is given back
    await call({ action: 'begin', username: 'WheatMagnate' });
    await service.forget(ONLINE_BOT);
    assert.equal((await call({ action: 'end', username: 'WheatMagnate' })).body.restarted, false);
    assert.equal(await enabled(ONLINE_BOT), false);
  } finally {
    await db.close();
  }

  assert.equal(cleanUsername(' Steve_1 '), 'Steve_1');
  assert.equal(cleanUsername('way_too_long_username'), '');
  console.log('bot-handoff tests passed');
}

run().catch(error => {
  console.error(error);
  process.exit(1);
});
