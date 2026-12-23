'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { Pool } = require('pg');

// Every query is answered here: the test never needs a database
const queries = [];
let answer = () => [];
Pool.prototype.query = async (sql, params) => {
  const text = typeof sql === 'string' ? sql : sql.text;
  queries.push({ text, params });
  const rows = answer(text, params) || [];
  return { rows, rowCount: rows.length };
};

const site = require('../server');
const { SseHub } = require('../sse');
const read = file => fs.readFileSync(path.resolve(__dirname, '..', 'public', file), 'utf8').replace(/\r\n/g, '\n');
const app = read('app.js');
const html = read('index.html');
const extract = (start, end) => {
  const from = app.indexOf(start);
  const to = app.indexOf(end, from);
  assert.ok(from >= 0 && to > from, `${start} must exist`);
  return app.slice(from, to);
};
const admin = { id: 1, username: 'boss', role: 'admin' };
const operator = { id: 2, username: 'helper', role: 'operator' };
const member = { id: 3, username: 'guest', role: 'user' };

async function testOperatorRole() {
  assert.doesNotThrow(() => site.assertBotOperator(operator));
  assert.doesNotThrow(() => site.assertBotOperator(admin));
  assert.throws(() => site.assertBotOperator(member), { statusCode: 403 });
  assert.throws(() => site.assertAdminUser(operator), { statusCode: 403 }, 'an operator is no administrator');

  for (const commandType of ['whitelist_add', 'ignore_chat', 'log_toggle', 'child_toggle', 'drop_item', 'follow']) {
    await assert.rejects(site.queueAdminBotCommand(operator, { commandType, payload: {} }), { statusCode: 403 }, `${commandType} stays with administrators`);
  }
  await assert.rejects(site.queueAdminBotCommand(member, { commandType: 'pause' }), { statusCode: 403 });

  const account = { id: 'a', statusPayload: { connected: false, deviceCode: 'SECRET', verificationUri: 'x' } };
  assert.equal(site.accountForUser(account, admin).statusPayload.deviceCode, 'SECRET');
  assert.equal('deviceCode' in site.accountForUser(account, operator).statusPayload, false, 'a sign-in code is for administrators');

  const hub = new SseHub();
  assert.equal(hub.canReceive(operator, 'admin_control_updated'), true);
  assert.equal(hub.canReceive(member, 'admin_control_updated'), false);
  assert.equal(hub.canReceive(operator, 'notification_created'), false);
}

function testBotPresence() {
  const row = username => ({ username, isOnline: false });
  const stats = { playtimeLeaderboards: { global: [row('WheatMagnate'), row('Steve')], whitelisted: [row('WheatMagnate')] } };
  const connected = { username: 'wheatmagnate', status: 'connected', statusPayload: { connected: true } };
  const marked = site.withBotPresence(stats, [connected]);
  assert.deepEqual(marked.playtimeLeaderboards.global.map(item => item.isOnline), [true, false]);
  assert.equal(marked.playtimeLeaderboard[0].isOnline, true);
  assert.equal(stats.playtimeLeaderboards.global[0].isOnline, false, 'the cached answer is not changed');
  assert.equal(site.withBotPresence(stats, [{ ...connected, status: 'stopped' }]), stats);
}

async function testStaleNotifications() {
  queries.length = 0;
  answer = () => [{ id: 1 }, { id: 2 }];
  assert.equal(await site.resolveStaleNotifications({ query: Pool.prototype.query }), 2);
  assert.match(queries[0].text, /status='active' AND last_triggered_at < NOW\(\)/);
  assert.deepEqual(queries[0].params, [7]);
}

async function testPlayerPreview() {
  const database = rows => ({ query: async () => ({ rows }) });
  const tags = await site.playerPreviewTags('steve', database([{ username: 'Steve', registration_at: '2020-05-04T00:00:00Z', total_seconds: '7200' }]));
  assert.match(tags, /property="og:title" content="Steve"/);
  assert.match(tags, /content="Playtime: 2h[^"]* · Joined: May 4, 2020"/);
  assert.match(tags, /property="og:image" content="https?:\/\/[^"]+\/api\/minecraft-avatar\?username=Steve/);
  const unknown = await site.playerPreviewTags('nobody', { query: async () => { throw new Error('down'); } });
  assert.match(unknown, /og:title" content="nobody"/, 'a database failure still leaves a preview');
}

function testCharts() {
  const context = vm.createContext({ state: { accountTimezone: 'UTC' }, dateTimeFormatters: new Map(), Intl, Date });
  vm.runInContext(extract('function barChartScale(', '// In the middle of what is on screen'), context);
  const plain = value => JSON.parse(JSON.stringify(value));
  assert.deepEqual(plain(context.barChartScale(0)), { max: 1, ticks: [0] });
  assert.deepEqual(plain(context.barChartScale(1)), { max: 1, ticks: [0, 1] });
  assert.deepEqual(plain(context.barChartScale(2.4)), { max: 3, ticks: [0, 1, 2, 3] });
  assert.deepEqual(plain(context.barChartScale(100)).ticks, [0, 25, 50, 75, 100]);

  vm.runInContext(extract('const WEEKDAY_ONLINE_WEEKS', 'function compactLineSeries('), context);
  const now = Date.parse('2026-12-23T12:00:00Z'); // a Wednesday
  const averages = plain(context.weekdayOnlineAverages([
    { bucket: '2026-12-21T10:00:00Z', value: 10 }, { bucket: '2026-12-21T11:00:00Z', value: 30 },
    { bucket: '2026-12-21T12:00:00Z', value: 0 }, // nobody recorded
    { bucket: '2026-12-23T10:00:00Z', value: 500 }, // today
    { bucket: '2026-01-05T10:00:00Z', value: 900 } // older than eight weeks
  ], now));
  assert.deepEqual(averages.map(item => item.label), ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']);
  assert.deepEqual([averages[0].value, averages[0].hours, averages[2].hours], [20, 2, 0]);
  assert.deepEqual(plain(context.weekdayOnlineAverages([], now)), []);
}

function testAdminPagingStopsWhenHidden() {
  const calls = [];
  const scroller = { clientHeight: 0, scrollHeight: 0, scrollTop: 0 };
  const context = vm.createContext({
    state: { activeTab: 'admin', adminPlayersHasMore: true, adminPlayersNextOffset: 12 },
    $: () => scroller, loadAdminPlayers: options => calls.push(options)
  });
  vm.runInContext(extract('function maybeLoadMoreAdminPlayers()', 'async function loadAdminPlayers('), context);
  context.maybeLoadMoreAdminPlayers();
  assert.equal(calls.length, 0, 'a hidden list must not page through every player');
  Object.assign(scroller, { clientHeight: 500, scrollHeight: 600 });
  context.maybeLoadMoreAdminPlayers();
  assert.equal(calls.length, 1);
}

async function testServerStatsAreThrottled() {
  let requests = 0;
  const context = vm.createContext({
    state: { currentUser: admin, activeTab: 'trader', serverStatsRefreshedAt: 0 },
    Date, fetchJson: async () => { requests += 1; return {}; }, renderServerStats() {}, markPanelLoaded() {}
  });
  vm.runInContext(extract('const SERVER_STATS_REFRESH_MS', 'async function refreshPlayersFromEvent('), context);
  await context.refreshServerStats();
  assert.equal(requests, 0, 'other sections do not need it');
  context.state.activeTab = 'server';
  await context.refreshServerStats();
  await context.refreshServerStats();
  assert.equal(requests, 1);
}

function testTabAddresses() {
  const calls = [];
  const location = { hash: '#trader', pathname: '/', search: '?push=x' };
  const context = vm.createContext({
    publicPlayerUsername: '', NAV_DEFAULT_ORDER: ['overview', 'trader'], decodeURIComponent,
    state: { currentUser: admin },
    window: { location },
    history: { pushState: (a, b, url) => calls.push(['push', url]), replaceState: (a, b, url) => calls.push(['replace', url]) }
  });
  vm.runInContext(extract('function tabFromHash()', '// The section asked for by the address'), context);
  assert.equal(context.tabFromHash(), 'trader');
  location.hash = '#%E0%A4%A';
  assert.equal(context.tabFromHash(), null, 'a broken address is ignored');
  context.syncTabAddress('overview', 'push');
  context.syncTabAddress('overview', 'none');
  assert.deepEqual(calls, [['push', '/?push=x#overview']]);
}

function testMarkup() {
  assert.match(html, /data-tab="overview"/);
  assert.match(html, /id="tab-overview"[\s\S]*?id="overviewBots"/);
  assert.match(html, /id="weekdayOnlineChart"[\s\S]*?id="playerComparisonForm"/);
  assert.doesNotMatch(html, /Local Dashboard/);
  assert.match(html, /kind-all active" type="button" data-area-kind="NOT_SIGN"/, 'signs are left out until asked for');
  for (const tab of ['admin', 'notifications', 'child-ai', 'pearl-loader']) {
    assert.doesNotMatch(html, new RegExp(`data-tab="${tab}" data-operator-ok`), `${tab} stays with administrators`);
  }
}

(async () => {
  await testOperatorRole();
  testBotPresence();
  await testStaleNotifications();
  await testPlayerPreview();
  testCharts();
  testAdminPagingStopsWhenHidden();
  await testServerStatsAreThrottled();
  testTabAddresses();
  testMarkup();
  console.log('Dashboard overhaul: all checks passed');
  process.exit(0);
})().catch(error => { console.error(error); process.exit(1); });
