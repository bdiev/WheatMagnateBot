'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { PGlite } = require('../../node_modules/@electric-sql/pglite');
const { loadHeaderStatus } = require('../server');

const source = fs.readFileSync(path.join(__dirname, '../public/app.js'), 'utf8').replace(/\r\n/g, '\n');
const slice = (from, to) => source.slice(source.indexOf(from), source.indexOf(to, source.indexOf(from)));

function testFarmEntries() {
  const bot = (id, status, modules, extra = {}) => ({ id, displayName: id, status, task: 'idle', statusPayload: { connected: status === 'connected', modules }, ...extra });
  const context = vm.createContext({ Date, Number, String, Boolean, Math, state: {
    activeAccountId: 'b', headerStatus: { obsidianPerHour: { a: 1200, b: 900 } },
    accounts: [bot('a', 'connected', { obsidianFarm: { enabled: true } }), bot('b', 'connected', { obsidianFarm: { enabled: true } }), bot('c', 'connected', { stoneMiner: { enabled: false } })]
  } });
  vm.runInContext(slice('function accountStatusClass(', 'function accountStatusLabel(').replace(/\/\*\*[^/]*$/, '') + slice('function headerFarmEntries(', 'function headerChipHtml('), context);
  const read = () => JSON.parse(JSON.stringify(vm.runInContext('headerFarmEntries().map(e => [e.account.id, e.rate, e.problem])', context)));
  assert.deepEqual(read(), [['b', 900, ''], ['a', 1200, '']], 'the chosen bot comes first, idle modules are left out');
  context.state.accounts[0].statusPayload.modules.obsidianFarm.lastErrorMessage = 'No pickaxes';
  assert.deepEqual(read()[0], ['a', 1200, 'No pickaxes'], 'a module in trouble goes before the chosen bot');
  context.state.accounts[2] = bot('c', 'connected', { stoneMiner: { enabled: true, sessionMined: 3000, sessionStartedAt: new Date(Date.now() - 2 * 3_600_000).toISOString() } });
  assert.equal(read()[2][1], 1500, 'a Stone Miner rate comes from its session');
}

async function testHeaderStatus() {
  const db = new PGlite();
  await db.exec(`CREATE TABLE bot_tps_samples(tps NUMERIC,sampled_at TIMESTAMPTZ);
    CREATE TABLE obsidian_farm_state(id INT,session_mined BIGINT,session_started_at TIMESTAMPTZ,desired_enabled BOOLEAN);
    CREATE TABLE obsidian_account_farm_state(account_id UUID,session_mined BIGINT,session_started_at TIMESTAMPTZ,desired_enabled BOOLEAN);
    CREATE TABLE bot_accounts(id UUID,is_default BOOLEAN,deleted_at TIMESTAMPTZ);
    INSERT INTO bot_tps_samples VALUES(12,NOW()-INTERVAL '1 hour');
    INSERT INTO obsidian_farm_state VALUES(1,2400,NOW()-INTERVAL '2 hours',TRUE);
    INSERT INTO bot_accounts VALUES('22222222-2222-4222-8222-222222222222',FALSE,NULL),('33333333-3333-4333-8333-333333333333',FALSE,NULL);
    INSERT INTO obsidian_account_farm_state VALUES('22222222-2222-4222-8222-222222222222',500,NOW()-INTERVAL '1 hour',TRUE),
      ('33333333-3333-4333-8333-333333333333',500,NOW()-INTERVAL '1 hour',FALSE);`);
  const database = { query: (text, values) => db.query(text, values) };
  const first = await loadHeaderStatus(database);
  assert.equal(first.tps, null, 'an old TPS sample is not shown as current');
  assert.deepEqual(Object.values(first.obsidianPerHour).map(value => Math.round(value / 10) * 10), [1200, 500], 'only enabled farms report a rate');
  await db.exec('INSERT INTO bot_tps_samples VALUES(19.82,NOW())');
  assert.equal((await loadHeaderStatus(database)).tps, 19.82);
  // The pins column: absent pins keep the saved ones
  await db.exec('CREATE TABLE site_navigation_preferences(user_id INT)');
  await db.exec(fs.readFileSync(path.join(__dirname, '../migrations/104_navigation_pins.sql'), 'utf8'));
  await db.query('SELECT pinned FROM site_navigation_preferences');
  await db.close();
}

testFarmEntries();
testHeaderStatus().then(() => { console.log('Header UI tests passed.'); process.exit(0); }, error => { console.error(error); process.exit(1); });
