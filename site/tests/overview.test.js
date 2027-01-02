'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { PGlite } = require('../../node_modules/@electric-sql/pglite');
const { compareWithYesterday, foldEvents, lastHourAmount, loadOverview, lossEvents, moduleStatus, supplyForecast, tpsDrops } = require('../overview');
const { compactFarmState, normalizeSupplySnapshot } = require('../server');

const site = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(site, file), 'utf8').replace(/\r\n/g, '\n');
const app = read('public/app.js');
const html = read('public/index.html');
const server = read('server.js');
const HOUR = 3_600_000;
const MINUTE = 60_000;
const PRIMARY = '00000000-0000-4000-8000-000000000001';
const FARMER = '00000000-0000-4000-8000-000000000002';
const LOADER = '00000000-0000-4000-8000-000000000003';

function testNumbers() {
  const now = Date.UTC(2026, 0, 2, 10, 30);
  const days = { todayStart: Date.UTC(2026, 0, 2), yesterdayStart: Date.UTC(2026, 0, 1) };
  const rows = [
    { bucket: new Date(Date.UTC(2026, 0, 1, 9)), amount: 100 },
    { bucket: new Date(Date.UTC(2026, 0, 1, 10)), amount: 60 }, // half of this hour had passed by now
    { bucket: new Date(Date.UTC(2026, 0, 1, 15)), amount: 900 }, // later than now, not compared
    { bucket: new Date(Date.UTC(2026, 0, 2, 9)), amount: 100 },
    { bucket: new Date(Date.UTC(2026, 0, 2, 10)), amount: 56 }
  ];
  assert.deepEqual(compareWithYesterday(rows, days, now), { today: 156, yesterday: 130, change: 20 });
  assert.equal(compareWithYesterday(rows.slice(3), days, now).change, null, 'no share of nothing');
  assert.equal(lastHourAmount(rows, now), 106, 'the running half hour and half of the hour before');
  assert.equal(moduleStatus({ statusPayload: { obsidian: { enabled: true } } }, 'obsidianFarm').enabled, true, 'the primary bot keeps modules at the top');
  assert.equal(moduleStatus({ statusPayload: { modules: { trader: { enabled: true } } } }, 'trader').enabled, true);
}

function testSupplies() {
  const now = Date.now();
  const place = (pickaxes, foodCount) => ({ foodCount, items: [{ name: 'netherite_pickaxe', count: pickaxes }, { name: 'diamond_pickaxe', count: 1, usable: false }] });
  const input = {
    supplies: { hasSnapshot: true, observedAt: new Date(now), inventory: place(1, 7), barrel: place(1, 14) },
    farm: { sessionPerHour: 1000, sessionSeconds: 3600, blocksPerPickaxe: 6000 }, rows: [], running: true
  };
  const forecast = supplyForecast(input, now);
  assert.equal(forecast.pickaxes, 2, 'a worn pickaxe does not count');
  assert.equal(forecast.pickaxeDays, 0.5);
  assert.equal(forecast.foodDays, 3);
  assert.equal(supplyForecast({ ...input, farm: {} }, now).pickaxeDays, null, 'without a rate the time is unknown');
  assert.equal(supplyForecast({ ...input, supplies: { ...input.supplies, observedAt: new Date(now - HOUR) } }, now).reason, 'stale');
  assert.equal(supplyForecast({ ...input, supplies: { hasSnapshot: false } }, now).reason, 'barrel');
}

function testEvents() {
  const at = minutes => new Date(Date.UTC(2026, 0, 1) + minutes * MINUTE);
  assert.deepEqual(tpsDrops([
    { sampled_at: at(0), tps: '12.00' }, { sampled_at: at(3), tps: '9.40' }, { sampled_at: at(6), tps: '14.00' },
    { sampled_at: at(60), tps: '13.00' } // a single low sample is noise
  ]), [{ at: at(0), text: 'TPS fell to 9.4 for 6 min' }]);
  const lost = lossEvents([
    { name: 'A', at: at(0) }, { name: 'B', at: at(1) }, { name: 'C', at: at(2) },
    { name: 'A', at: at(50), kicked: true }, { name: 'A', at: at(50) }
  ]);
  assert.deepEqual(lost.map(event => event.text), ['3 bots lost connection', 'A was kicked'], 'the end after a kick stays a kick');
  const folded = foldEvents([{ at: at(1), text: 'x' }, { at: at(3), text: 'x' }, { at: at(2), text: 'x' }, { at: at(0), text: 'y' }]);
  assert.deepEqual(folded.map(event => [event.text, event.count]), [['x', 3], ['y', 1]]);
}

async function testDatabase() {
  const db = new PGlite();
  await db.exec(`
    CREATE TABLE bot_accounts(id UUID PRIMARY KEY,is_default BOOLEAN);
    CREATE TABLE bot_tps_samples(tps NUMERIC(5,2),sampled_at TIMESTAMPTZ);
    CREATE TABLE obsidian_farm_hourly(bucket TIMESTAMPTZ,mined BIGINT);
    CREATE TABLE obsidian_account_farm_hourly(account_id UUID,bucket TIMESTAMPTZ,mined BIGINT);
    CREATE TABLE stone_miner_hourly_blocks(account_id UUID,bucket TIMESTAMPTZ,blocks BIGINT);
    CREATE TABLE kill_aura_hourly_kills(account_id UUID,mob_name TEXT,bucket TIMESTAMPTZ,kills BIGINT);
    CREATE TABLE obsidian_farm_annotations(event_type TEXT,details JSONB,occurred_at TIMESTAMPTZ);
    CREATE TABLE site_system_logs(account_id UUID,category TEXT,details JSONB,created_at TIMESTAMPTZ);
    CREATE TABLE obsidian_farm_state(id INT,session_mined BIGINT,total_mined BIGINT,desired_enabled BOOLEAN,session_started_at TIMESTAMPTZ,retired_pickaxes BIGINT,retired_pickaxe_blocks BIGINT);
    CREATE TABLE obsidian_account_farm_state(account_id UUID,session_mined BIGINT,total_mined BIGINT,desired_enabled BOOLEAN,session_started_at TIMESTAMPTZ,retired_pickaxes BIGINT,retired_pickaxe_blocks BIGINT);
    CREATE TABLE obsidian_farm_supply_snapshot(id INT,supplies JSONB,observed_at TIMESTAMPTZ);
    CREATE TABLE obsidian_account_farm_supply_snapshot(account_id UUID,supplies JSONB,observed_at TIMESTAMPTZ);
    CREATE TABLE nearby_player_sightings(username TEXT,distance INT,last_seen TIMESTAMPTZ);
    CREATE TABLE player_activity(username TEXT,player_uuid UUID,last_seen TIMESTAMPTZ,registration_at TIMESTAMPTZ);
    CREATE TABLE whitelist(username TEXT,player_uuid UUID);
    CREATE TABLE pearl_loader_requests(username TEXT,outcome TEXT,finished_at TIMESTAMPTZ);
    CREATE TABLE notifications(id SERIAL,event_type TEXT,severity TEXT,status TEXT,title TEXT,message TEXT,metadata JSONB,last_triggered_at TIMESTAMPTZ);
    INSERT INTO bot_accounts VALUES('${PRIMARY}',TRUE),('${FARMER}',FALSE),('${LOADER}',FALSE);
    INSERT INTO bot_tps_samples VALUES(19.8,NOW());
    INSERT INTO obsidian_farm_hourly VALUES(date_trunc('hour',NOW()),10);
    INSERT INTO obsidian_account_farm_hourly VALUES('${FARMER}',date_trunc('hour',NOW()),500);
    INSERT INTO kill_aura_hourly_kills VALUES('${PRIMARY}','zombie',date_trunc('hour',NOW()),7),('${PRIMARY}','creeper',date_trunc('hour',NOW()),5);
    INSERT INTO site_system_logs VALUES
      ('${FARMER}','minecraft_runtime','{"status":"connected","error":null}',NOW()-INTERVAL '3 hours'),
      ('${FARMER}','minecraft_runtime','{"status":"connecting","error":"Disconnected: You were kicked"}',NOW()-INTERVAL '14 minutes');
    INSERT INTO obsidian_farm_state VALUES(1,0,0,FALSE,NULL,0,0);
    INSERT INTO obsidian_account_farm_state VALUES('${FARMER}',500,500,TRUE,NOW()-INTERVAL '1 hour',2,3000);
    INSERT INTO obsidian_account_farm_supply_snapshot VALUES('${FARMER}','{"inventory":{"allItems":[],"foodCount":2},"barrel":{"allItems":[{"name":"diamond_pickaxe","count":1}],"foodCount":5}}',NOW());
    INSERT INTO nearby_player_sightings VALUES('Old_One',96,NOW()-INTERVAL '3 minutes'),('Gone',5,NOW()-INTERVAL '2 hours'),('BotOne',5,NOW());
    INSERT INTO player_activity VALUES('Friend','00000000-0000-4000-8000-0000000000aa',NOW(),'2020-01-01'),('Fresh',NULL,NOW(),NOW()-INTERVAL '1 minute');
    INSERT INTO whitelist VALUES('FormerName','00000000-0000-4000-8000-0000000000aa');
    INSERT INTO pearl_loader_requests VALUES('Friend','completed',NOW()-INTERVAL '1 second'),('Friend','no_pearl',NOW());
    INSERT INTO notifications(event_type,severity,status,title,message,metadata,last_triggered_at) VALUES('low_tps','warning','active','Low server TPS','x','{}',NOW());
  `);
  const accounts = [
    { id: PRIMARY, isDefault: true, enabled: true, role: 'general', displayName: 'One', username: 'BotOne', status: 'connected', statusPayload: { connected: true, nearbyPlayers: [{ username: 'Friend', distance: 41.7 }] } },
    { id: FARMER, enabled: true, role: 'general', displayName: 'Farmer', username: 'BotTwo', status: 'connecting', statusPayload: { connected: false } },
    { id: LOADER, enabled: false, role: 'pearl_loader', displayName: 'Loader', username: 'BotThree', status: 'stopped', lastConnectedAt: new Date(Date.now() - HOUR) }
  ];
  const errors = [];
  const originalError = console.error;
  console.error = (...args) => errors.push(args.join(' '));
  const options = { timezone: 'UTC', primaryId: PRIMARY, compactFarmState, normalizeSupplySnapshot, ownUsernames: ['BotOne', 'BotTwo', 'BotThree'] };
  const admin = await loadOverview(db, { ...options, accounts, role: 'admin' });
  const operator = await loadOverview(db, { ...options, accounts, role: 'operator' });
  const user = await loadOverview(db, { ...options, accounts: accounts.slice(0, 1), role: 'user' });
  assert.deepEqual(errors, [], 'every query runs on a real database');

  assert.equal(admin.tps.latest, 19.8);
  assert.equal(admin.obsidian.today, 510);
  assert.equal(admin.bots[PRIMARY].killsToday, 12);
  assert.equal(admin.bots[FARMER].loss.kicked, true);
  assert.equal(admin.bots[FARMER].loss.reason, 'You were kicked');
  assert.ok(Math.abs(Date.now() - new Date(admin.bots[FARMER].lastSeen).getTime() - 14 * MINUTE) < MINUTE);
  assert.ok(admin.bots[LOADER].lastSeen, 'a loader was last seen on its last visit');
  assert.equal(admin.supplies.length, 1, 'only a farm that runs or is meant to');
  assert.equal(admin.supplies[0].pickaxes, 1);
  assert.equal(admin.supplies[0].foodDays, 1);
  assert.deepEqual(admin.nearby.map(player => [player.username, player.distance, player.live, player.whitelisted]),
    [['Friend', 42, true, true], ['Old_One', 96, false, false]], 'the whitelist follows a renamed player; own bots and old sightings stay out');
  assert.equal(admin.pearls.last.username, 'Friend');
  assert.equal(admin.newPlayers.last.username, 'Fresh');
  assert.equal(admin.alerts.length, 1);
  assert.deepEqual(new Set(admin.events.map(event => `${event.text}${event.player ? ` ${event.player}` : ''}`)),
    new Set(['Farmer was kicked', 'New player: Fresh', 'Pearl loaded for Friend']));

  assert.equal(operator.pearls, null, 'pearls are for administrators');
  assert.deepEqual(operator.alerts, []);
  assert.equal(operator.events.some(event => /Pearl/.test(event.text)), false);
  assert.equal(user.obsidian.today, 10, 'a user reads the primary bot only');
  assert.deepEqual(Object.keys(user.bots), [PRIMARY]);
  assert.doesNotMatch(JSON.stringify(user), /Farmer|kicked|Pearl/);

  await db.exec('DROP TABLE stone_miner_hourly_blocks');
  const partial = await loadOverview(db, { ...options, accounts, role: 'admin' });
  console.error = originalError;
  assert.equal(partial.stone, null, 'an unreadable part is empty, not zero');
  assert.equal(partial.obsidian.today, 510);
  assert.equal(errors.length, 1);
  await db.close();
}

async function testEndpoint() {
  const calls = [];
  let released = 0;
  let fail = false;
  const context = vm.createContext({
    Date, Map, Promise, OVERVIEW_CACHE_MS: 10_000, OVERVIEW_LAST_SEEN_MS: 60_000, overviewCache: new Map(), overviewLastSeen: new Map(), overviewLastSeenAt: 0,
    DEFAULT_MINECRAFT_ACCOUNT_ID: PRIMARY, compactFarmState, normalizeSupplySnapshot, assertDatabase() {},
    canOperateBots: user => user.role !== 'user', getAccountTimezone: async id => id === 9 ? 'Asia/Tokyo' : 'UTC',
    accountPayloads: async () => [{ id: PRIMARY, isDefault: true, username: 'BotOne', status: 'connected', statusPayload: { connected: true } }, { id: FARMER, username: 'BotTwo' }],
    pool: { query: async () => ({ rows: [{ status: { connected: false, playerCount: 35 } }] }), connect: async () => ({ release() { released += 1; } }) },
    loadOverview: async (client, options) => { calls.push(options); if (fail) throw new Error('down'); return { n: calls.length }; }
  });
  vm.runInContext(server.slice(server.indexOf('async function overviewAccounts('), server.indexOf('async function queueSiteWhisperClaim(')), context);
  const [first, second] = await Promise.all([context.getOverview({ id: 1, role: 'admin' }), context.getOverview({ id: 2, role: 'admin' })]);
  assert.equal(first, second);
  assert.equal(calls.length, 1, 'viewers alike share one reading');
  assert.deepEqual({ ...calls[0].accounts[0].statusPayload }, { connected: true, playerCount: 35 });
  await context.getOverview({ id: 3, role: 'operator' });
  await context.getOverview({ id: 4, role: 'user' });
  await context.getOverview({ id: 9, role: 'admin' });
  assert.deepEqual(calls.map(call => [call.role, call.timezone, call.accounts.length]),
    [['admin', 'UTC', 2], ['operator', 'UTC', 2], ['user', 'UTC', 1], ['admin', 'Asia/Tokyo', 2]], 'roles never share an answer');
  assert.deepEqual([...calls[2].ownUsernames], ['BotOne', 'BotTwo'], 'own bots are known, so none is shown as a stranger');
  context.overviewCache.clear();
  fail = true;
  await assert.rejects(context.getOverview({ id: 1, role: 'admin' }));
  fail = false;
  assert.ok((await context.getOverview({ id: 1, role: 'admin' })).n, 'a failure is not kept');
  assert.equal(released, calls.length, 'every connection is given back');
}

function testPage() {
  const start = app.indexOf('const OVERVIEW_REFRESH_MS');
  const context = vm.createContext({
    Date, Intl, Map, Set, console,
    state: { accounts: [], overview: null, overviewPending: new Map(), currentUser: { role: 'admin' }, accountTimezone: 'UTC' },
    canOperateBots: () => ['admin', 'operator'].includes(context.state.currentUser.role),
    formatNumber: value => new Intl.NumberFormat('en-US').format(value), formatPing: value => `${value} ms`, formatDate: String,
    accountHeadUrl: () => '/head.png', escapeHtml: value => String(value ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;')
  });
  vm.runInContext(app.slice(start, app.indexOf('function renderOverview()', start)), context);
  const ago = minutes => new Date(Date.now() - minutes * MINUTE).toISOString();
  const bot = (id, extra) => ({ id, displayName: id, username: id, enabled: true, role: 'general', status: 'connected', task: 'idle', statusPayload: { connected: true }, ...extra });
  const set = (accounts, overview = {}) => { context.state.accounts = accounts; context.state.overview = overview; };

  set([bot('calm'), bot('off', { enabled: false, status: 'stopped', statusPayload: null }), bot('pearls', { role: 'pearl_loader', enabled: false, status: 'stopped', statusPayload: null })]);
  assert.equal(context.overviewProblems().length, 0, 'a bot stopped on purpose and a waiting loader are no problem');
  assert.doesNotMatch(context.overviewBotRow(context.state.accounts[2]), /data-overview-action="start"/, 'the server refuses to start a loader by hand');
  assert.match(context.overviewBotRow(context.state.accounts[1]), /data-overview-action="start"/);

  set([bot('pearls', { role: 'pearl_loader', enabled: false, status: 'authorizing', statusPayload: { authState: 'waiting' } })]);
  assert.equal(context.overviewProblems()[0].title, 'pearls needs a Microsoft sign-in', 'a new loader waiting for its code is shown');
  assert.equal(context.overviewProblems()[0].action, 'bot');

  set([bot('kick', { status: 'connecting', statusPayload: { connected: false } })], { bots: { kick: { loss: { at: ago(14), kicked: true, reason: 'Server <restart>' }, lastSeen: ago(14) } } });
  let [problem] = context.overviewProblems();
  assert.equal(problem.title, 'kick was kicked and has not returned');
  assert.equal(problem.detail, 'Server <restart>, 14 min ago');
  assert.equal(problem.action, 'start');
  assert.match(context.overviewProblemRow(problem), /Server &lt;restart>/);
  assert.match(context.overviewBotRow(context.state.accounts[0]), /data-overview-action="start"/, 'a kicked bot is started from its row too');
  context.state.currentUser.role = 'user';
  assert.equal(context.overviewProblems()[0].action, 'bot', 'a user cannot start bots');
  assert.doesNotMatch(context.overviewBotRow(context.state.accounts[0]), /data-overview-action="(start|stop)"/);
  context.state.currentUser.role = 'admin';

  set([bot('blip', { status: 'connecting', statusPayload: { connected: false } })], { bots: { blip: { loss: { at: ago(1), kicked: false }, lastSeen: ago(1) } } });
  assert.equal(context.overviewProblems().length, 0, 'a normal reconnect gets two minutes');

  set([bot('farm', { task: 'obsidian', statusPayload: { connected: true, obsidian: { enabled: true, lastErrorMessage: 'No pickaxes' } } }),
    bot('miner', { statusPayload: { connected: true, stoneMiner: { enabled: true, hopperFull: true } } })], {
    bots: {}, supplies: [{ accountId: 'farm', name: 'farm', reason: null, pickaxes: 4, food: 42, pickaxeDays: 0.39, foodDays: 6 }],
    alerts: [{ eventType: 'farm_stalled', severity: 'critical', accountId: 'farm', title: 'Farm stalled' }, { eventType: 'bot_kicked', severity: 'critical', title: 'Bot was kicked' }]
  });
  const titles = context.overviewProblems().map(item => item.title);
  assert.deepEqual([...titles], ['farm: Obsidian Farm has a problem', 'miner: the hopper is full', 'farm runs out of pickaxes in 9 hours'], 'the worst first, nothing twice');
  assert.equal(context.overviewCondition(context.state.accounts[1]).word, 'Mining', 'the primary bot reports its miner without a task');

  // Every module the page knows has words of its own for its row
  const modules = vm.runInContext('OVERVIEW_MODULES', context);
  for (const module of modules) {
    set([bot('one', { statusPayload: { connected: true, modules: { [module.key]: { enabled: true, percent: 41.7 } } } })]);
    const words = context.overviewTask(context.state.accounts[0], { group: 'on' });
    assert.equal(words[0], module.label);
    assert.ok(words[1] && words[1] !== 'working' || ['obsidian', 'stone_miner'].includes(module.task), module.task);
    if (module.key === 'areaExplorer') assert.equal(words[1], '41% explored');
  }
  set([bot('one', { statusPayload: { connected: true, areaExplorer: { enabled: true, percent: null } } })]);
  assert.equal(context.overviewTask(context.state.accounts[0], { group: 'on' })[1], 'exploring', 'a private run tells no more');
}

function testWiring() {
  for (const id of ['overviewProblems', 'overviewTiles', 'overviewBots', 'overviewNearby', 'overviewSupplies', 'overviewEvents']) {
    assert.match(html, new RegExp(`id="${id}"`));
  }
  assert.match(server, /url\.pathname === '\/api\/overview' && req\.method === 'GET'[\s\S]{0,80}getOverview\(currentUser\)/);
  for (const [, icon] of app.matchAll(/overviewIcon\('(\w+)'|icon: '(\w+)'/g)) if (icon) assert.ok(fs.existsSync(path.join(site, 'items', `${icon}.png`)), `${icon}.png`);
}

(async () => {
  testNumbers();
  testSupplies();
  testEvents();
  await testDatabase();
  await testEndpoint();
  testPage();
  testWiring();
  console.log('Overview: all checks passed');
})().catch(error => { console.error(error); process.exitCode = 1; });
