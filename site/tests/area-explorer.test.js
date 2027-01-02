'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');
const { splitStatements } = require('../migrations');
const {
  bearerToken,
  cleanFindName,
  createAreaExplorerService,
  dedupeKey,
  DEFAULT_HIGHLIGHTS,
  highlightIndex,
  normalizeHighlights,
  normalizeCoverage,
  normalizeEvent,
  normalizeFind,
  normalizeSectors,
  normalizeStatus,
  publicStatus
} = require('../area-explorer');

const migrationSql = fs.readFileSync(path.join(__dirname, '..', 'migrations', '067_area_explorer.sql'), 'utf8');
const botTokensSql = `CREATE TABLE bot_accounts (id UUID PRIMARY KEY);
  ${fs.readFileSync(path.join(__dirname, '..', 'migrations', '111_area_explorer_bot_tokens.sql'), 'utf8')}
  ALTER TABLE area_explorer_tokens ADD COLUMN IF NOT EXISTS private_map BOOLEAN NOT NULL DEFAULT FALSE;`;
const markersMigrationSql = fs.readFileSync(path.join(__dirname, '..', 'migrations', '070_area_explorer_markers.sql'), 'utf8');
const statusYMigrationSql = fs.readFileSync(path.join(__dirname, '..', 'migrations', '071_area_explorer_status_y.sql'), 'utf8');
const samePetMigrationSql = fs.readFileSync(path.join(__dirname, '..', 'migrations', '078_area_explorer_same_pet.sql'), 'utf8');
const pickedUpMigrationSql =fs.readFileSync(path.join(__dirname, '..', 'migrations', '072_area_explorer_picked_up.sql'), 'utf8');
const indexSource = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
const appSource = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
const serverSource = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');

const NOW = Date.UTC(2026, 9, 5, 12, 0, 0);

function hashToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

/** PGlite behind the slice of pg's Pool the service uses. */
function poolFor(db) {
  const query = async (sql, params) => db.query(sql, params);
  return { query, connect: async () => ({ query, release() {} }) };
}

function testNormalization() {
  const sign = normalizeFind({ kind: 'sign', x: 10, y: 64, z: -20, foundAt: NOW, name: ' Oak Sign ', details: 'Hello\r\nworld\u0007' }, NOW);
  assert.equal(sign.kind, 'SIGN');
  assert.equal(sign.name, 'Oak Sign');
  assert.equal(sign.details, 'Hello\nworld', 'sign text keeps its lines, loses control characters');
  assert.equal(sign.count, 0);
  const igloo = { kind: 'SIGN', x: 1, y: 50, z: 1, foundAt: NOW, name: 'Oak Sign' };
  assert.equal(normalizeFind({ ...igloo, details: '<----\n---->' }, NOW), null, "an igloo's basement sign isn't kept");
  assert.equal(normalizeFind({ ...igloo, label: ' <---- \r\n\n---->' }, NOW), null, 'on its back either');
  assert.ok(normalizeFind({ ...igloo, details: '<----\n---->', label: 'Steve' }, NOW), 'a player wrote on the other side');
  assert.ok(normalizeFind({ ...igloo, details: '<----\nhome\n---->' }, NOW), 'a player changed it');
  const banner = { kind: 'MARKER', x: 1, y: 70, z: 1, foundAt: NOW, name: 'Banner' };
  assert.equal(normalizeFind({ ...banner, details: 'White Banner: plain' }, NOW), null, "a plain banner isn't kept");
  assert.ok(normalizeFind({ ...banner, details: 'White Banner: orange flower' }, NOW), 'one with a pattern is');

  const item = normalizeFind({ kind: 'ITEM', x: 1, y: 2, z: 3, foundAt: '2026-10-05T10:00:00Z', name: 'Elytra', count: 0 }, NOW);
  assert.equal(item.count, 1, 'an item counts at least one');
  assert.equal(dedupeKey(item), 'ITEM:1:2:3:Elytra:1:');
  const cat = normalizeFind({ kind: 'MARKER', x: 5, y: 64, z: 6, foundAt: NOW, name: 'Named Cat', label: 'Whiskers', details: 'tamed, sitting' }, NOW);
  assert.equal(cat.label, 'Whiskers', "a named pet keeps its name");
  assert.equal(dedupeKey(cat), 'MARKER:5:64:6:Named Cat:Whiskers', 'two pets at one block are two finds');
  assert.equal(dedupeKey({ ...cat, label: '' }), 'MARKER:5:64:6:Named Cat', 'other markers keep their keys');

  assert.equal(normalizeFind({ kind: 'CHEST', x: 1, y: 2, z: 3, foundAt: NOW, name: 'x' }, NOW), null);
  assert.equal(normalizeFind({ kind: 'SIGN', x: 1.5, y: 2, z: 3, foundAt: NOW, name: 'x' }, NOW), null, 'coordinates are whole blocks');
  assert.equal(normalizeFind({ kind: 'SIGN', x: 40_000_000, y: 2, z: 3, foundAt: NOW, name: 'x' }, NOW), null);
  assert.equal(normalizeFind({ kind: 'SIGN', x: 1, y: 2, z: 3, foundAt: NOW + 3 * 86_400_000, name: 'x' }, NOW), null, 'no finds from the future');
  assert.equal(normalizeFind({ kind: 'SIGN', x: 1, y: 2, z: 3, foundAt: NOW, name: '' }, NOW), null);

  const status = normalizeStatus({ phase: 'sweep', percent: 140, etaSeconds: -5, x: 5, z: 6, paused: 'yes', area: { minX: 1, minZ: 2, maxX: 3 } });
  assert.equal(status.phase, 'SWEEP');
  assert.equal(status.percent, 100);
  assert.equal(status.etaSeconds, null);
  assert.equal(status.paused, false, 'only a real true pauses');
  assert.equal(normalizeStatus({ yaw: -450 }).yaw, 270);
  assert.equal(normalizeStatus({ yaw: null }).yaw, null);
  assert.equal(normalizeStatus({ yaw: 'invalid' }).yaw, null);
  assert.equal(status.area, null, 'an area needs all four sides');

  const sectorStatus = normalizeStatus({ area: { minX: 0, minZ: 0, maxX: 959, maxZ: 479, sectors: {
    size: 30, cols: 2, rows: 1, originX: 0, originZ: 0, done: 1, count: 2, deferred: 9, skipped: 0, reach: 4, cells: 'ca'
  } } });
  assert.deepEqual(sectorStatus.area.sectors, { size: 30, cols: 2, rows: 1, count: 2, originX: 0, originZ: 0, done: 1, deferred: 2, skipped: 0, reach: 4, cells: 'ca' },
    'a sector grid rides along in the area, counts kept within the sector count');
  assert.equal(normalizeSectors({ size: 30, cols: 2, rows: 1, count: 2, cells: 'cx' }).cells, null, 'unknown cell letters drop the cells, not the counts');
  assert.equal(normalizeSectors({ size: 30, cols: 2, rows: 2, count: 4, cells: 'ca' }).cells, null, 'cells must fill the grid');
  assert.equal(normalizeSectors({ size: 30, cols: 100, rows: 100, count: 10_000, cells: 'o'.repeat(10_000) }).cells, null, 'large grids keep their counts only');
  assert.equal(normalizeSectors({ size: 0, cols: 1, rows: 1, count: 1 }), null);
  assert.equal(normalizeStatus({ area: { minX: 0, minZ: 0, maxX: 1, maxZ: 1, sectors: 'bad' } }).area.sectors, undefined, 'Area runs carry no grid');

  assert.equal(bearerToken({ headers: { authorization: 'Bearer aex_0123456789abcdef' } }), 'aex_0123456789abcdef');
  assert.equal(bearerToken({ headers: { authorization: 'Basic abc' } }), '');
}

function testLootValue() {
  const rank = name => highlightIndex(DEFAULT_HIGHLIGHTS, name);
  assert.ok(rank('Elytra') < rank('Netherite Chestplate'), 'the built-in list puts Elytra first');
  assert.ok(rank('Netherite Chestplate') < rank('Diamond Chestplate'));
  assert.equal(rank('Red Shulker Box'), rank('Shulker Box'), 'every colour of shulker box alike');
  assert.ok(rank('Written Book') >= 0 && rank('Map') >= 0 && rank('Enchanted Book') >= 0);
  assert.equal(rank('Cobblestone'), -1, 'not worth listing');
  assert.equal(rank('elytra'), rank('Elytra'), 'any case');
  // A list from the site: trimmed, no two alike, the order kept, anything else refused
  assert.deepEqual(normalizeHighlights([' Elytra ', { name: 'Shulker Box', match: 'contains' }, { name: 'elytra' }, { name: '' }, { name: 'Map', match: 'weird' }]),
    [{ name: 'Elytra', match: 'exact' }, { name: 'Shulker Box', match: 'contains' }, { name: 'Map', match: 'exact' }]);
  assert.throws(() => normalizeHighlights('Elytra'), /must be a list/);
  assert.throws(() => normalizeHighlights(Array.from({ length: 301 }, (_, i) => `Item ${i}`)), /At most/);
}

function testStatusOnline() {
  const row = { token_id: 1, phase: 'SWEEP', updated_at: new Date(NOW - 30_000), percent: '42.5' };
  assert.equal(publicStatus(row, NOW).online, true);
  assert.equal(publicStatus(row, NOW).percent, 42.5);
  assert.equal(publicStatus({ ...row, updated_at: new Date(NOW - 120_000) }, NOW).online, false, 'silent for long: offline');
  assert.equal(publicStatus({ ...row, phase: 'IDLE' }, NOW).online, false, 'a stopped run is not online');
  assert.equal(publicStatus({ ...row, phase: 'MENU' }, NOW).online, false, 'a game in its main menu runs nothing');
}

/** An empty database, with the bots' accounts the tokens belong to. */
async function database() {
  const db = new PGlite();
  const exec = db.exec.bind(db);
  // The bots' tokens came with migration 111: every test here reads them
  db.exec = async sql => {
    const result = await exec(sql);
    if (sql === migrationSql) await exec(botTokensSql);
    return result;
  };
  return db;
}

function testElytra() {
  const area = { minX: 0, minZ: 0, maxX: 15, maxZ: 15 };
  const { normalizeStatus } = require('../area-explorer');
  assert.deepEqual(normalizeStatus({ phase: 'SWEEP', area: { ...area, elytra: { worn: 12, left: 900, spares: 2, other: 1 } } }).area.elytra, { worn: 12, left: 900, spares: 2 });
  assert.equal(normalizeStatus({ phase: 'SWEEP', area }).area.elytra, undefined, 'a mod does not tell');
}

async function testIngestAndQueries() {
  const db = await database();
  try {
    await db.exec(migrationSql);
    await db.exec(statusYMigrationSql);
    await db.exec(pickedUpMigrationSql);
    await db.exec(fs.readFileSync(path.join(__dirname, '../migrations/072_area_explorer_yaw.sql'), 'utf8'));
    await db.exec(fs.readFileSync(path.join(__dirname, '../migrations/074_area_explorer_coverage.sql'), 'utf8'));
    await db.exec(fs.readFileSync(path.join(__dirname, '../migrations/076_area_explorer_commands.sql'), 'utf8'));
    await db.exec(fs.readFileSync(path.join(__dirname, '../migrations/083_area_explorer_command_states.sql'), 'utf8'));
    await db.exec(fs.readFileSync(path.join(__dirname, '../migrations/087_area_explorer_waypoints.sql'), 'utf8'));
    await db.exec(fs.readFileSync(path.join(__dirname, '../migrations/088_area_explorer_unmark.sql'), 'utf8'));
    await db.exec(fs.readFileSync(path.join(__dirname, '../migrations/089_area_explorer_marker_color.sql'), 'utf8'));
    await db.exec(fs.readFileSync(path.join(__dirname, '../migrations/073_area_explorer_events.sql'), 'utf8'));
    await db.exec(fs.readFileSync(path.join(__dirname, '../migrations/084_area_explorer_favorites.sql'), 'utf8'));
    const published = [];
    const logs = [];
    const service = createAreaExplorerService({
      pool: poolFor(db),
      hashToken,
      readJsonBody: async () => ({}),
      sendJson() {},
      sendError() {},
      enforceRateLimit: () => true,
      publish: (type, payload) => published.push({ type, payload }),
      recordSystemLog: async entry => logs.push(entry)
    });
    const admin = { username: 'admin', role: 'admin' };

    const created = await service.createToken(admin, { name: 'Gaming PC' });
    assert.match(created.token, /^aex_[A-Za-z0-9_-]{40,}$/);
    assert.equal(created.record.hint, created.token.slice(-4));
    const stored = await db.query('SELECT token_hash FROM area_explorer_tokens');
    assert.equal(stored.rows[0].token_hash, hashToken(created.token), 'only the hash is stored');
    assert.equal(logs.length, 1);

    const token = await service.authenticate({ headers: { authorization: `Bearer ${created.token}` } });
    assert.equal(token.name, 'Gaming PC');
    assert.equal(await service.authenticate({ headers: { authorization: 'Bearer aex_wrongwrongwrong' } }), null);

    const batch = {
      server: 'OldFrog.org',
      dimension: 'overworld',
      finds: [
        { kind: 'SIGN', x: 1, y: 64, z: 1, foundAt: NOW - 1000, name: 'Oak Sign', details: 'Welcome\nto spawn' },
        { kind: 'SIGN', x: 1, y: 64, z: 1, foundAt: NOW, name: 'Oak Sign', details: 'Welcome\nto spawn' },
        { kind: 'ITEM', x: 5, y: 70, z: 5, foundAt: NOW, name: 'Elytra', count: 1, label: 'Wings' },
        { kind: 'BASE', x: 1000, y: 40, z: 1000, foundAt: NOW, name: 'Base #1', details: 'score 30: ender chest' },
        { kind: 'BASE', x: 1030, y: 40, z: 1040, foundAt: NOW, name: 'Base #2', details: 'score 20' },
        { kind: 'BASE', x: 1100, y: 40, z: 1000, foundAt: NOW, name: 'Base #3', details: 'score 25' },
        { kind: 'NOPE', x: 0, y: 0, z: 0, foundAt: NOW, name: 'x' }
      ],
      status: { player: 'Steve', phase: 'SWEEP', mode: 'Area', percent: 12.5, etaSeconds: 3600, x: 10, y: -40, z: 20, yaw: -90, runFinds: { bases: 2, signs: 1, items: 1 } }
    };
    const first = await service.ingest(token, batch, NOW);
    assert.deepEqual(first, { received: 7, accepted: 6, added: 4, duplicates: 2 },
      'the second sign is the same block; Base #2 is within 64 blocks of Base #1');

    const again = await service.ingest(token, { ...batch, status: undefined }, NOW);
    assert.equal(again.added, 0, 'sending the same finds again adds nothing');

    await service.ingest(token, { server: 'oldfrog.org', dimension: 'the_nether', finds: [batch.finds[0]] }, NOW);

    const summary = await service.getSummary();
    const overworld = summary.scopes.find(scope => scope.dimension === 'overworld');
    assert.equal(overworld.server, 'oldfrog.org', 'server names are kept lower-case');
    assert.deepEqual([overworld.bases, overworld.signs, overworld.items], [2, 1, 1]);
    assert.equal(summary.scopes.length, 2);
    assert.equal(summary.statuses.length, 1);
    assert.equal(summary.statuses[0].player, 'Steve');
    assert.equal(summary.statuses[0].yaw, 270);
    assert.equal(published[0].payload.liveStatus.yaw, 270);
    assert.equal(published[0].payload.liveStatus.x, 10);
    const liveResponse = await service.handleApi({ method: 'GET' }, admin, new URL('http://x/api/area-explorer/live'), {});
    assert.equal(liveResponse.statusCode, 200);
    assert.equal(liveResponse.payload.statuses[0].yaw, 270);
    assert.equal(liveResponse.payload.scopes, undefined, 'live polling does not count or reload finds');
    assert.match(liveResponse.payload.versions.finds, /^\d+$/, 'but it says how far the finds have got, for pages without the live stream');
    assert.ok(Number(liveResponse.payload.versions.finds) > 0);
    assert.equal(summary.statuses[0].tokenName, 'Gaming PC');
    assert.equal(summary.statuses[0].runFinds.bases, 2);
    assert.deepEqual([summary.statuses[0].x, summary.statuses[0].y, summary.statuses[0].z], [10, -40, 20], 'the explorer\'s height comes with its position');

    const url = query => new URL(`http://x/api/area-explorer/finds?${query}`);
    const searched = await service.getFinds(url('server=oldfrog.org&dimension=overworld&q=SPAWN'));
    assert.equal(searched.total, 1);
    assert.equal(searched.finds[0].details, 'Welcome\nto spawn');
    const wildcard = await service.getFinds(url('q=%25'));
    assert.equal(wildcard.total, 0, 'a % in the search is a literal %');
    const bases = await service.getFinds(url('kind=base&dimension=overworld'));
    assert.deepEqual(bases.finds.map(find => find.name).sort(), ['Base #1', 'Base #3']);
    const paged = await service.getFinds(url('limit=1&offset=1&dimension=overworld'));
    assert.equal(paged.finds.length, 1);
    assert.equal(paged.total, 4);

    const map = await service.getMapPoints(new URL('http://x/api/area-explorer/map?dimension=overworld'));
    assert.equal(map.points.length, 4);
    assert.equal(map.points.every(point => point.length === 4), true, 'a point is just [id, kind, x, z]');
    const inView = await service.getMapPoints(new URL('http://x/api/area-explorer/map?dimension=overworld&minX=-10&minZ=-10&maxX=10&maxZ=10'));
    assert.deepEqual(inView.points.map(point => [point[2], point[3]]).sort(), [[1, 1], [5, 5]], 'only the part of the map in view');

    // Sorting: by name, and nearest a spot
    const byName = await service.getFinds(url('dimension=overworld&sort=name'));
    assert.deepEqual(byName.finds.map(find => find.name), ['Base #1', 'Base #3', 'Elytra', 'Oak Sign']);
    const nearest = await service.getFinds(url('dimension=overworld&sort=nearest&nearX=1090&nearZ=1000'));
    assert.equal(nearest.finds[0].name, 'Base #3', 'the closest to the spot first');
    assert.equal(nearest.finds.at(-1).name, 'Oak Sign');
    const farthest = await service.getFinds(url('dimension=overworld&sort=farthest'));
    const spawnDistance = find => find.x * find.x + find.z * find.z;
    assert.deepEqual(farthest.finds.map(spawnDistance), [...farthest.finds.map(spawnDistance)].sort((a, b) => b - a), 'the farthest from spawn first');
    const byScore = await service.getFinds(url('dimension=overworld&sort=score'));
    assert.deepEqual(byScore.finds.slice(0, 2).map(find => find.name), ['Base #1', 'Base #3'], 'the highest scoring base first, the finds without a score after');
    const basesByScore = await service.getFinds(url('kind=base&dimension=overworld&sort=score'));
    assert.deepEqual(basesByScore.finds.map(find => find.name), ['Base #1', 'Base #3']);
    const summaryScope = (await service.getSummary()).scopes.find(scope => scope.dimension === 'overworld');
    assert.deepEqual(summaryScope.valuableItems, [{ name: 'Elytra', match: 'exact', count: 1, items: 1, rank: 2 }], 'the most valuable loot');
    assert.ok(summaryScope.latest?.name, 'and the latest find');

    // Loot picked up in game comes off the site, and the mod sending it again doesn't bring it back
    const elytra = byName.finds.find(find => find.name === 'Elytra');
    const sign = byName.finds.find(find => find.name === 'Oak Sign');
    const asAdmin = { assertAdmin() {}, readBody: async () => ({}) };
    await assert.rejects(service.handleApi({ method: 'DELETE' }, { username: 'viewer', role: 'user' },
      new URL(`http://x/api/area-explorer/finds/${elytra.id}`),
      { assertAdmin() { throw Object.assign(new Error('Admin access required.'), { statusCode: 403 }); }, readBody: async () => ({}) }),
    /Admin access required/, 'only administrators take loot off');
    const removed = await service.handleApi({ method: 'DELETE' }, admin, new URL(`http://x/api/area-explorer/finds/${elytra.id}`), asAdmin);
    assert.equal(removed.payload.removed.name, 'Elytra');
    assert.ok(published.some(event => event.payload.removed === elytra.id), 'open pages hear of it');
    assert.equal((await service.getFinds(url('dimension=overworld'))).total, 3);
    assert.equal((await service.getMapPoints(new URL('http://x/api/area-explorer/map?dimension=overworld'))).points.length, 3);
    await assert.rejects(service.getFind(elytra.id), /not found/);
    const afterPickup = (await service.getSummary()).scopes.find(scope => scope.dimension === 'overworld');
    assert.equal(afterPickup.items, 0);
    assert.deepEqual(afterPickup.valuableItems, []);
    // Shulker boxes of every colour are one kind of loot, as many as a click on it lists
    const box = (name, x) => ({ kind: 'ITEM', x, y: 64, z: 900, foundAt: NOW, name, count: 1 });
    await service.ingest(token, { server: 'oldfrog.org', dimension: 'the_end', finds: [box('Shulker Box', 1), box('Pink Shulker Box', 2), box('White Shulker Box', 3)] }, NOW);
    const end = (await service.getSummary()).scopes.find(scope => scope.dimension === 'the_end');
    assert.deepEqual(end.valuableItems, [{ name: 'Shulker Box', match: 'contains', count: 3, items: 3, rank: 17 }]);
    assert.equal((await service.getFinds(url('dimension=the_end&kind=ITEM&q=Shulker%20Box'))).total, 3);
    const sentAgain = await service.ingest(token, { server: 'oldfrog.org', dimension: 'overworld', finds: [batch.finds[2]] }, NOW);
    assert.equal(sentAgain.added, 0, 'the mod sending it again does not bring it back');
    await assert.rejects(service.removeFind(admin, elytra.id), /removed already/);
    // A sign comes off too, and the mod sending it again doesn't bring it back
    const signRemoved = await service.removeFind(admin, sign.id);
    assert.equal(signRemoved.removed.kind, 'SIGN');
    assert.equal((await service.getFinds(url('dimension=overworld&kind=SIGN'))).total, 0);
    await assert.rejects(service.removeFind(admin, sign.id), /removed already/);

    const routed = await service.handleApi({ method: 'GET' }, { username: 'viewer', role: 'user' },
      new URL('http://x/api/area-explorer/summary'), { assertAdmin() { throw new Error('not for viewers'); }, readBody: async () => ({}) });
    assert.equal(routed.statusCode, 200, 'any signed-in user reads the summary');
    await assert.rejects(service.handleApi({ method: 'GET' }, { username: 'viewer', role: 'user' },
      new URL('http://x/api/admin/area-explorer/tokens'), {
        assertAdmin(user) { if (user.role !== 'admin') throw Object.assign(new Error('Admin access required.'), { statusCode: 403 }); },
        readBody: async () => ({})
      }), /Admin access required/, 'tokens are for administrators');

    await service.revokeToken(admin, created.record.id);
    assert.equal(await service.authenticate({ headers: { authorization: `Bearer ${created.token}` } }), null, 'a revoked token stops working');
    assert.equal((await service.getSummary()).statuses.length, 0, 'a revoked token\'s status is hidden');
    assert.ok(published.some(event => event.type === 'area_explorer_updated' && event.payload.added === 4));
  } finally {
    await db.close();
  }
}

async function testMarkers() {
  const db = await database();
  try {
    await db.exec(migrationSql);
    // A database from before markers: their kind is added to the check
    await assert.rejects(db.query(`INSERT INTO area_explorer_finds (server, dimension, kind, x, y, z, found_at, name, dedupe_key)
      VALUES ('a', 'overworld', 'MARKER', 0, 0, 0, NOW(), 'End Portal', 'k')`), /check/i);
    await db.exec(markersMigrationSql);
    await db.exec(statusYMigrationSql);
    await db.exec(pickedUpMigrationSql);
    await db.exec(fs.readFileSync(path.join(__dirname, '../migrations/084_area_explorer_favorites.sql'), 'utf8'));
    await db.exec(fs.readFileSync(path.join(__dirname, '../migrations/072_area_explorer_yaw.sql'), 'utf8'));
    await db.exec(fs.readFileSync(path.join(__dirname, '../migrations/074_area_explorer_coverage.sql'), 'utf8'));
    await db.exec(fs.readFileSync(path.join(__dirname, '../migrations/076_area_explorer_commands.sql'), 'utf8'));
    await db.exec(fs.readFileSync(path.join(__dirname, '../migrations/083_area_explorer_command_states.sql'), 'utf8'));
    await db.exec(fs.readFileSync(path.join(__dirname, '../migrations/087_area_explorer_waypoints.sql'), 'utf8'));
    await db.exec(fs.readFileSync(path.join(__dirname, '../migrations/088_area_explorer_unmark.sql'), 'utf8'));
    await db.exec(fs.readFileSync(path.join(__dirname, '../migrations/089_area_explorer_marker_color.sql'), 'utf8'));
    const service = createAreaExplorerService({
      pool: poolFor(db), hashToken, readJsonBody: async () => ({}), sendJson() {}, sendError() {}, enforceRateLimit: () => true
    });
    const token = (await db.query(`INSERT INTO area_explorer_tokens (name, token_hash, token_hint) VALUES ('PC', 'h', 'h') RETURNING id, name`)).rows[0];
    const marker = (name, x, z) => ({ kind: 'MARKER', x, y: 30, z, foundAt: NOW, name });
    const result = await service.ingest(token, {
      server: 'oldfrog.org', dimension: 'overworld',
      finds: [marker('End Portal', 100, 200), marker('End Portal', 100, 200), marker('Shulker Box', 5, 5), marker('Placed Shulker Box', 900, 5), marker('Spawner', 0, 0),
        { kind: 'SIGN', x: 1, y: 64, z: 1, foundAt: NOW, name: 'Oak Sign', details: 'hi' }]
    }, NOW);
    assert.deepEqual([result.added, result.duplicates], [5, 1], 'a marker is one per block and name');

    const overworld = (await service.getSummary()).scopes[0];
    assert.equal(overworld.markers, 4);
    assert.deepEqual(overworld.markerNames, [{ name: 'Placed Shulker Box', count: 2 }, { name: 'End Portal', count: 1 }, { name: 'Spawner', count: 1 }],
      'what the markers mark, most first; a "Shulker Box" marker from an older build counts as a placed one');

    const url = query => new URL(`http://x/api/area-explorer/finds?${query}`);
    assert.equal((await service.getFinds(url('kind=MARKER'))).total, 3, 'the Markers tab leaves End Portals to their own');
    const portals = await service.getFinds(url('kind=END_PORTAL'));
    assert.deepEqual(portals.finds.map(find => [find.name, find.x]), [['End Portal', 100]], 'End Portals have a tab of their own');
    assert.equal((await service.getFinds(url('kind=MARKER&name=End%20Portal'))).total, 1, 'and can still be asked for by name');
    const shulkers = await service.getFinds(url('kind=marker&name=Placed%20Shulker%20Box'));
    assert.deepEqual(shulkers.finds.map(find => [find.name, find.x]).sort(), [['Placed Shulker Box', 5], ['Placed Shulker Box', 900]]);
    assert.equal((await service.getFinds(url('name=Shulker%20Box'))).total, 5, 'the name only narrows markers');
    const points = await service.getMapPoints(new URL('http://x/api/area-explorer/map?kind=MARKER&name=End%20Portal'));
    assert.deepEqual(points.points.map(point => point.slice(1)), [['MARKER', 100, 200, 'End Portal']], "a marker's point carries its name");

    // A marker that's wrong or gone comes off the site, and the mod finding it again doesn't bring it back
    const gone = shulkers.finds.find(find => find.x === 5);
    const removed = await service.removeFind({ username: 'admin' }, gone.id);
    assert.equal(removed.removed.kind, 'MARKER');
    const afterRemoval = (await service.getSummary()).scopes[0];
    assert.equal(afterRemoval.markers, 3);
    assert.deepEqual(afterRemoval.markerNames.find(item => item.name === 'Placed Shulker Box'), { name: 'Placed Shulker Box', count: 1 });
    const again = await service.ingest(token, { server: 'oldfrog.org', dimension: 'overworld', finds: [marker('Shulker Box', 5, 5)] }, NOW);
    assert.equal(again.added, 0, 'sent again by the mod: stays off');
    assert.equal((await service.getFinds(url('kind=MARKER&name=Placed%20Shulker%20Box'))).total, 1);
    const portal = (await service.getFinds(url('kind=MARKER&name=End%20Portal'))).finds[0];
    await assert.rejects(service.removeFind({ username: 'admin' }, portal.id), /removable marker/, 'an End Portal stays');

    // A named pet is one find: sent again a little off, or with its name spaced or cased otherwise, it isn't another
    const pet = (label, x, z, name = 'Named Dog') => ({ kind: 'MARKER', x, y: 40, z, foundAt: NOW, name, label, details: 'tamed by DumbBalls, sitting' });
    const pets = await service.ingest(token, {
      server: 'oldfrog.org', dimension: 'overworld',
      finds: [pet('Slave', -25336, -24176), pet('DogBall', -25334, -24175), pet('Slave', -25336, -24176), pet('slave ', -25330, -24170),
        pet('Slave', -25000, -24176), pet('Slave', -25336, -24176, 'Named Cat')]
    }, NOW);
    assert.equal(pets.added, 4, 'two dogs, the same name far away, and a cat of that name');
    const petsAgain = await service.ingest(token, { server: 'oldfrog.org', dimension: 'overworld', finds: [pet('DogBall', -25334, -24175)] }, NOW);
    assert.equal(petsAgain.added, 0, 'sent again in a later batch: still one');
    assert.equal((await service.getFinds(url('kind=MARKER&name=Named%20Dog'))).total, 3);

    // The copies already in go, the first of each kept
    await db.query(`INSERT INTO area_explorer_finds (server, dimension, kind, x, y, z, found_at, name, label, dedupe_key)
      VALUES ('oldfrog.org', 'overworld', 'MARKER', -25336, 40, -24176, NOW(), 'Named Dog', 'Slave​', 'copy')`);
    assert.equal((await service.getFinds(url('kind=MARKER&name=Named%20Dog'))).total, 4);
    await db.exec(samePetMigrationSql);
    assert.equal((await service.getFinds(url('kind=MARKER&name=Named%20Dog'))).total, 3, 'the copy is dropped');
  } finally {
    await db.close();
  }
}

function testWiring() {
  assert.match(serverSource, /url\.pathname === '\/api\/area-explorer\/ingest'/, 'the ingest route is served');
  const ingestAt = serverSource.indexOf("url.pathname === '/api/area-explorer/ingest'");
  const originAt = serverSource.indexOf('const origin = validateOrigin(req');
  assert.ok(ingestAt > 0 && ingestAt < originAt, 'the mod has no browser Origin: ingest is routed before the origin and CSRF checks');
  assert.match(serverSource, /'area-explorer'/, 'the section is a known navigation section on the server');
  assert.match(indexSource, /data-tab="area-explorer"/);
  assert.match(indexSource, /id="tab-area-explorer"/);
  assert.match(appSource, /'area_explorer_updated'/, 'the page listens for live updates');
  assert.match(indexSource, /data-area-kind="MARKER"[^>]*><img src="\/items\/White_Banner\.png"[^>]*><span class="area-explorer-kind-tab-label">Markers<\/span> <span class="area-explorer-kind-tab-count" data-area-count="MARKER">/, 'markers have a filter of their own, with its icon');
  assert.match(indexSource, /data-area-kind="END_PORTAL"[^>]*><img src="\/items\/Ender_Eye\.png"[^>]*><span class="area-explorer-kind-tab-label">End Portals<\/span> <span class="area-explorer-kind-tab-count" data-area-count="END_PORTAL">/, 'End Portals have a tab of their own');
  assert.match(appSource, /item\.name === 'End Portal'\s+\? 'data-area-filter-kind="END_PORTAL"'/, 'the End Portal highlight opens their tab');
  assert.match(appSource, /const names = \(scope\?\.markerNames \|\| \[\]\)\.filter\(item => item\.name !== 'End Portal'\);/, 'the markers picker leaves them out');
  // Each find shows its own item: the book is a book, the shulker a shulker
  assert.match(appSource, /if \(find\.kind === 'ITEM' \|\| find\.kind === 'SIGN'\) \{\s+key = itemIdForName\(find\.name\)/);
  assert.match(appSource, /return state\.itemNameIds\[key\] \|\| key;/, 'names the game shows are turned into item ids: a map is a filled map, a trim its smithing template');
  assert.match(appSource, /'End Portal': 'ender_eye'/, 'a marker shows the item that stands for it');
  assert.match(appSource, /data-fallback="\$\{escapeHtml\(icon\.fallback\)\}"/, 'an icon that fails falls back to its kind');
  assert.match(appSource, /class="area-explorer-find-count"/, 'a stack shows its size on the icon');
  // The map across the whole width; the run, highlights and tokens in one column beside the finds
  const side = indexSource.slice(indexSource.indexOf('<div class="area-explorer-side">'), indexSource.indexOf('<section class="panel area-explorer-finds-panel">'));
  for (const panel of ['area-explorer-status-panel', 'area-explorer-highlights-panel', 'area-explorer-tokens-panel']) {
    assert.ok(side.includes(panel), `${panel} is in the side column`);
  }
  // The most valuable loot in the highlights; loot picked up in game taken off by an administrator
  assert.match(appSource, /Most valuable<\/span>/);
  assert.match(appSource, /ae\.valuableExpanded \? scope\.valuableItems : scope\.valuableItems\.slice\(0, AREA_EXPLORER_TOP_VALUABLE\)/, 'the first few, and all of them on Show all');
  assert.match(appSource, /data-area-valuable-toggle/);
  assert.match(appSource, /const removable = find\.kind === 'ITEM' \|\| find\.kind === 'BASE' \|\| \(find\.kind === 'MARKER' && !AREA_EXPLORER_PERMANENT_MARKERS\.includes\(find\.name\)\);/, 'loot, bases and markers, not signs or lasting structures');
  const { PERMANENT_MARKERS } = require('../area-explorer');
  assert.ok(appSource.includes(`const AREA_EXPLORER_PERMANENT_MARKERS = Object.freeze(${JSON.stringify(PERMANENT_MARKERS).replace(/"/g, "'").replace(/,/g, ', ')});`), 'the page and the site agree on them');
  assert.match(appSource, /const pickup = removable && state\.currentUser\?\.role === 'admin'/, 'only for administrators');
  assert.match(appSource, /await deleteJson\(`\/api\/area-explorer\/finds\/\$\{encodeURIComponent\(id\)\}`\);/);
  assert.match(appSource, /if \(payload\.added \|\| payload\.removed\) ae\.findsDirty = true;/, 'other open pages drop it too');
  // Highlights and the list's order
  for (const id of ['areaExplorerHighlights', 'areaExplorerSort']) {
    assert.ok(indexSource.includes(`id="${id}"`), `${id} is on the page`);
  }
  assert.match(appSource, /data-area-filter-kind="MARKER" data-area-filter-name=/, 'a marker highlight lists that kind of marker');
  assert.match(appSource, /sort: ae\.sort === 'newest' \? '' : ae\.sort, \.\.\.near/, 'the list asks for its order');
  assert.match(indexSource, /id="areaExplorerMarkerName"/, 'and a pick of what they mark');
  assert.match(appSource, /MARKER: 'Marker'/);
  assert.match(appSource, /'Thrown Pearl': 'ender_pearl'/, 'thrown pearls show a pearl');
  assert.match(appSource, /'Named Cat': \{ mob: 'cat', fallback: '\/items\/Cod\.png' \}, 'Named Dog': \{ mob: 'wolf', fallback: '\/items\/Bone\.png' \}/, "named pets show their own faces, or what they're fed");
  assert.match(appSource, /if \(pet\) return \{ src: minecraftIconUrl\('mob', pet\.mob\) \|\| pet\.fallback, fallback: pet\.fallback \};/, 'a pet icon comes from the mob pictures');
  assert.match(appSource, /return find\.kind === 'MARKER' && find\.label \? `\$\{find\.name\} "\$\{find\.label\}"` : find\.name;/, "a pet's name goes in its title");
  assert.match(appSource, /name: areaExplorerMarkerFilter\(\)/, 'the pick narrows the list and the map');
  // The page: no hand-uploaded PNGs any more, the run's height shown, a map that works on a phone
  assert.doesNotMatch(indexSource, /xaeroMap|xaero-map-panel/, 'the Xaero PNG upload is gone');
  assert.doesNotMatch(appSource, /\/api\/area-explorer\/layers|setupXaeroMap/);
  assert.match(appSource, /` · Y \$\{status\.y\}`/, 'the run shows its Y between X and Z');
  for (const id of ['areaExplorerZoomIn', 'areaExplorerZoomOut', 'areaExplorerMapReset', 'areaExplorerFullscreen', 'areaExplorerSelected']) {
    assert.ok(indexSource.includes(`id="${id}"`), `${id} is on the map`);
  }
  assert.match(appSource, /if \(canvas\.width !== backingWidth \|\| canvas\.height !== backingHeight\)/, 'the canvas is only reallocated when its size changes');
  assert.match(appSource, /if \(full \|\| ae\.findsDirty \|\| ae\.pointsScope !== ae\.scope\)/, 'a status update does not reload every map point');
}

function testEventNormalization() {
  const event = normalizeEvent({ id: 'a1b2c3d4-0000', at: NOW, level: 'ERROR', type: 'Disconnect!', message: ' Kicked\u0007 for flying ', player: 'Steve', x: 10, z: -5 }, NOW);
  assert.equal(event.level, 'error', 'levels in lower case');
  assert.equal(normalizeEvent({ id: 'a1b2c3d4-0000', at: NOW, level: 'fatal', message: 'x' }, NOW).level, 'info', 'an unknown level is info');
  assert.equal(normalizeEvent({ id: 'a1b2c3d4-0000', at: NOW, level: 'error', message: 'x' }, NOW).level, 'error');
  assert.equal(event.type, 'disconnect');
  assert.equal(event.message, 'Kicked for flying');
  assert.equal(event.y, null, 'no Y given');
  assert.equal(normalizeEvent({ id: 'short', at: NOW, message: 'x' }, NOW), null, 'the id keeps a resend from being stored twice');
  assert.equal(normalizeEvent({ id: 'a1b2c3d4-0000', at: NOW, message: '' }, NOW), null);
  assert.equal(normalizeEvent({ id: 'a1b2c3d4-0000', at: NOW + 3 * 86_400_000, message: 'x' }, NOW), null);
}

/** However many finds there are, the map gets every one of them as a point. */
async function testMapCrowds() {
  const db = await database();
  try {
    for (const file of ['067_area_explorer.sql', '070_area_explorer_markers.sql', '072_area_explorer_picked_up.sql', '077_area_explorer_finds_xz.sql', '089_area_explorer_marker_color.sql']) {
      await db.exec(fs.readFileSync(path.join(__dirname, '../migrations', file), 'utf8'));
    }
    // 25,000 signs over 100,000 blocks, and a base
    await db.exec(`INSERT INTO area_explorer_finds (server, dimension, kind, x, y, z, found_at, name, dedupe_key)
      SELECT 's', 'overworld', 'SIGN', (i * 4) - 50000, 64, (i % 100) * 7, NOW(), 'Oak Sign', 'SIGN:' || i FROM generate_series(1, 25000) AS i`);
    await db.exec(`INSERT INTO area_explorer_finds (server, dimension, kind, x, y, z, found_at, name, dedupe_key)
      VALUES ('s', 'overworld', 'BASE', 0, 64, 0, NOW(), 'Base #1', 'BASE:0')`);
    const service = createAreaExplorerService({ pool: poolFor(db), hashToken, readJsonBody: async () => ({}), sendJson() {}, sendError() {}, enforceRateLimit: () => true });
    const all = await service.getMapPoints(new URL('http://x/api/area-explorer/map?server=s&dimension=overworld'));
    assert.equal(all.points.length, 25_001, 'every find, no cap');
    assert.ok(all.points.some(point => point[1] === 'BASE'), 'the base too');
  } finally {
    await db.close();
  }
}

async function testCommands() {
  const db = await database();
  try {
    for (const file of ['067_area_explorer.sql', '070_area_explorer_markers.sql', '071_area_explorer_status_y.sql', '072_area_explorer_picked_up.sql',
      '072_area_explorer_yaw.sql', '073_area_explorer_events.sql', '074_area_explorer_coverage.sql', '076_area_explorer_commands.sql',
      '083_area_explorer_command_states.sql', '087_area_explorer_waypoints.sql', '088_area_explorer_unmark.sql', '089_area_explorer_marker_color.sql']) {
      await db.exec(fs.readFileSync(path.join(__dirname, '../migrations', file), 'utf8'));
    }
    const logs = [];
    const published = [];
    const service = createAreaExplorerService({
      pool: poolFor(db), hashToken, readJsonBody: async () => ({}), sendJson() {}, sendError() {},
      enforceRateLimit: () => true, publish: (type, payload) => published.push(payload), recordSystemLog: async entry => logs.push(entry)
    });
    const admin = { username: 'admin', role: 'admin' };
    const created = await service.createToken(admin, { name: 'PC' });
    const token = await service.authenticate({ headers: { authorization: `Bearer ${created.token}` } });
    const area = { kind: 'explore', tokenId: token.id, server: 'OldFrog.org', dimension: 'overworld', minX: 100, minZ: -40, maxX: -20, maxZ: 70 };

    await service.createCommand(admin, area);
    const { command } = await service.createCommand(admin, { ...area, kind: 'RESCAN' });
    assert.equal(command.size, '9x8 chunks', 'blocks out to whole chunks, corners in any order');
    assert.match(logs.at(-1).message, /Sent "PC" to rescan 9x8 chunks/);

    const status = { player: 'Steve', phase: 'IDLE', x: 0, z: 0 };
    const answer = await service.ingest(token, { server: 'oldfrog.org', dimension: 'overworld', status }, NOW);
    assert.equal(answer.commands.length, 1, 'a newer command replaces the one still waiting');
    assert.deepEqual([answer.commands[0].kind, answer.commands[0].minCX, answer.commands[0].maxCX, answer.commands[0].minCZ, answer.commands[0].maxCZ, answer.commands[0].by],
      ['RESCAN', -2, 6, -3, 4, 'admin']);
    const again = await service.ingest(token, { server: 'oldfrog.org', dimension: 'overworld', status }, NOW);
    assert.equal(again.commands, undefined, 'a mod that does not confirm commands gets each once');
    const stateOf = async id => (await db.query('SELECT state, state_reason FROM area_explorer_commands WHERE id = $1', [id])).rows[0];
    assert.equal((await stateOf(command.id)).state, 'delivered');

    // A mod that confirms: each command again until it reports, then never again
    const confirming = { server: 'oldfrog.org', dimension: 'overworld', status, commandProtocol: 2 };
    const { command: explore } = await service.createCommand(admin, area);
    assert.equal(explore.state, 'queued');
    assert.ok(published.some(payload => payload.commands?.some(item => item.id === explore.id && item.state === 'queued')), 'the page hears of it');
    const first = await service.ingest(token, confirming, NOW);
    assert.deepEqual(first.commands.map(item => item.id), [explore.id]);
    assert.equal((await stateOf(explore.id)).state, 'delivered');
    assert.equal((await service.ingest(token, confirming, NOW)).commands, undefined, 'not again within seconds');
    await db.query("UPDATE area_explorer_commands SET delivered_at = NOW() - INTERVAL '10 seconds' WHERE id = $1", [explore.id]);
    const resent = await service.ingest(token, confirming, NOW);
    assert.deepEqual(resent.commands.map(item => item.id), [explore.id], 'the answer may have been lost: sent again by id');

    const accepted = await service.ingest(token, { ...confirming, commandUpdates: [{ id: explore.id, state: 'running', reason: '' }, { id: '999', state: 'running' }] }, NOW);
    assert.deepEqual(accepted.commandAcks, [explore.id], 'only its own, known commands are confirmed back');
    assert.equal(accepted.commands, undefined, 'a confirmed command is not sent again');
    await db.query("UPDATE area_explorer_commands SET delivered_at = NOW() - INTERVAL '10 seconds' WHERE id = $1", [explore.id]);
    assert.equal((await service.ingest(token, confirming, NOW)).commands, undefined);
    const running = (await db.query('SELECT state, accepted_at, started_at, finished_at FROM area_explorer_commands WHERE id = $1', [explore.id])).rows[0];
    assert.equal(running.state, 'running');
    assert.ok(running.accepted_at && running.started_at && !running.finished_at);

    await service.ingest(token, { ...confirming, commandUpdates: [{ id: explore.id, state: 'completed', reason: 'Area fully explored in 5m.' }] }, NOW);
    const late = await service.ingest(token, { ...confirming, commandUpdates: [{ id: explore.id, state: 'stopped', reason: 'old report' }] }, NOW);
    assert.deepEqual(late.commandAcks, [explore.id], 'a stale report is confirmed so the mod stops sending it');
    assert.deepEqual(await stateOf(explore.id), { state: 'completed', state_reason: 'Area fully explored in 5m.' }, 'but a finished command stays finished');

    // Turned down by the mod: why shows on the site and in the system log
    const { command: elsewhere } = await service.createCommand(admin, { ...area, dimension: 'the_nether' });
    await service.ingest(token, confirming, NOW);
    await service.ingest(token, { ...confirming, commandUpdates: [{ id: elsewhere.id, state: 'rejected', reason: 'The player is in Overworld on oldfrog.org, not in Nether on oldfrog.org' }] }, NOW);
    const listed = (await service.handleApi({ method: 'GET' }, admin, new URL('http://x/api/area-explorer/commands'), { assertAdmin() {}, readBody: async () => ({}) })).payload.commands;
    assert.deepEqual([listed[0].id, listed[0].state, listed[0].reason, listed[0].tokenName], [elsewhere.id, 'rejected', 'The player is in Overworld on oldfrog.org, not in Nether on oldfrog.org', 'PC']);
    assert.equal(listed.find(item => item.id === explore.id).state, 'completed');
    assert.match(logs.at(-1).message, /turned down the explore command #\d+: The player is in Overworld/);

    // Never confirmed in time: given up on, not sent any more
    const { command: stale } = await service.createCommand(admin, area);
    await service.ingest(token, confirming, NOW);
    await db.query("UPDATE area_explorer_commands SET created_at = NOW() - INTERVAL '11 minutes', delivered_at = NOW() - INTERVAL '1 minute' WHERE id = $1", [stale.id]);
    assert.equal((await service.ingest(token, confirming, NOW)).commands, undefined);
    assert.deepEqual(await stateOf(stale.id), { state: 'expired', state_reason: 'The mod never confirmed it' });

    const viewer = { username: 'viewer', role: 'user' };
    await assert.rejects(service.handleApi({ method: 'POST' }, viewer, new URL('http://x/api/area-explorer/commands'), {
      assertAdmin(user) { if (user.role !== 'admin') throw Object.assign(new Error('Admin access required.'), { statusCode: 403 }); },
      readBody: async () => area
    }), /Admin access required/, 'only administrators send a mod off');
    await assert.rejects(service.createCommand(admin, { ...area, maxX: 200_000 }), /chunks a side/);
    await assert.rejects(service.createCommand(admin, { ...area, kind: 'DIG' }), /Explore or rescan/);
  } finally {
    await db.close();
  }
}

async function testWaypoints() {
  const db = await database();
  try {
    for (const file of ['067_area_explorer.sql', '070_area_explorer_markers.sql', '071_area_explorer_status_y.sql', '072_area_explorer_picked_up.sql',
      '072_area_explorer_yaw.sql', '073_area_explorer_events.sql', '074_area_explorer_coverage.sql', '076_area_explorer_commands.sql',
      '083_area_explorer_command_states.sql', '084_area_explorer_favorites.sql', '087_area_explorer_waypoints.sql', '088_area_explorer_unmark.sql', '089_area_explorer_marker_color.sql']) {
      await db.exec(fs.readFileSync(path.join(__dirname, '../migrations', file), 'utf8'));
    }
    const logs = [];
    const published = [];
    const service = createAreaExplorerService({
      pool: poolFor(db), hashToken, readJsonBody: async () => ({}), sendJson() {}, sendError() {},
      enforceRateLimit: () => true, publish: (type, payload) => published.push(payload), recordSystemLog: async entry => logs.push(entry)
    });
    const admin = { username: 'admin', role: 'admin' };
    const created = await service.createToken(admin, { name: 'VDS' });
    const token = await service.authenticate({ headers: { authorization: `Bearer ${created.token}` } });
    const status = { player: 'Steve', phase: 'IDLE', x: 0, z: 0 };
    const marker = { tokenId: token.id, server: 'OldFrog.org', dimension: 'overworld', name: '  Stash §cnorth ', x: -33, y: 70, z: 17, color: 0xFFAA00 };

    const { command: explore } = await service.createCommand(admin, { kind: 'EXPLORE', tokenId: token.id, server: 'oldfrog.org', dimension: 'overworld', minX: 0, minZ: 0, maxX: 31, maxZ: 31 });
    const { command, find } = await service.createWaypoint(admin, marker);
    assert.deepEqual([command.kind, command.state, command.minX, command.minZ], ['WAYPOINT', 'queued', -48, 16], 'the marker\'s chunk');
    assert.deepEqual(command.waypoint, { name: 'Stash north', x: -33, y: 70, z: 17, color: 0xFFAA00 });
    assert.deepEqual([find.kind, find.name, find.x, find.y, find.z, find.server], ['MARKER', 'Stash north', -33, 70, 17, 'oldfrog.org'], 'shows on the site\'s map at once');
    assert.match(find.details, /by admin/);
    assert.equal(find.color, 0xFFAA00, 'a site marker keeps its colour: the site shows it as a banner of it');
    assert.equal((await service.getFind(find.id)).find.color, 0xFFAA00);
    // One kind of marker, whatever each is called: not "Stash north" next to the ones the mod finds
    await service.ingest(token, { server: 'oldfrog.org', dimension: 'overworld', finds: [{ kind: 'MARKER', name: 'Stash north', x: 900, y: 64, z: 900, foundAt: NOW }] }, NOW);
    const names = (await service.getSummary()).scopes.find(scope => scope.dimension === 'overworld').markerNames;
    assert.deepEqual(names.map(item => [item.name, item.count]).sort(), [['Site Markers', 1], ['Stash north', 1]]);
    const listOf = async name => (await service.getFinds(new URL(`http://x/?dimension=overworld&kind=MARKER&name=${encodeURIComponent(name)}`))).finds.map(item => item.x);
    assert.deepEqual(await listOf('Site Markers'), [-33], "the site's markers, listed together");
    assert.deepEqual(await listOf('Stash north'), [900], 'a find of the same name is not one of them');
    assert.match(logs.at(-1).message, /Sent "VDS" the marker "Stash north" at -33 70 17/);
    assert.ok(published.some(payload => payload.added === 1 && payload.server === 'oldfrog.org'), 'the maps reload');
    const stateOf = async id => (await db.query('SELECT state FROM area_explorer_commands WHERE id = $1', [id])).rows[0].state;
    assert.equal(await stateOf(explore.id), 'queued', 'a marker does not replace an area waiting for the mod');

    // A mod build that doesn't know markers never gets one: it would fly off to explore its chunk
    const old = await service.ingest(token, { server: 'oldfrog.org', dimension: 'overworld', status, commandProtocol: 2 }, NOW);
    assert.deepEqual(old.commands.map(item => item.kind), ['EXPLORE']);
    const legacy = await service.ingest(token, { server: 'oldfrog.org', dimension: 'overworld', status }, NOW);
    assert.equal(legacy.commands, undefined);
    assert.equal(await stateOf(command.id), 'queued');

    const confirming = { server: 'oldfrog.org', dimension: 'overworld', status, commandProtocol: 3 };
    const taken = await service.ingest(token, confirming, NOW);
    assert.deepEqual(taken.commands.map(item => [item.id, item.kind, item.name, item.x, item.y, item.z, item.color, item.by]),
      [[command.id, 'WAYPOINT', 'Stash north', -33, 70, 17, 0xFFAA00, 'admin']]);

    // Off its server for an hour: still sent, not given up on as an area would be
    await db.query("UPDATE area_explorer_commands SET created_at = NOW() - INTERVAL '1 hour', delivered_at = NOW() - INTERVAL '10 seconds' WHERE id = $1", [command.id]);
    assert.deepEqual((await service.ingest(token, confirming, NOW)).commands?.map(item => item.id), [command.id]);
    const done = await service.ingest(token, { ...confirming, commandUpdates: [{ id: command.id, state: 'completed', reason: 'Added to Xaero' }] }, NOW);
    assert.deepEqual(done.commandAcks, [command.id]);
    assert.equal(await stateOf(command.id), 'completed');

    // Days on, unconfirmed: given up on
    const { command: stale } = await service.createWaypoint(admin, { ...marker, name: 'Old' });
    await db.query("UPDATE area_explorer_commands SET created_at = NOW() - INTERVAL '31 days' WHERE id = $1", [stale.id]);
    await service.ingest(token, confirming, NOW);
    assert.equal(await stateOf(stale.id), 'expired');

    // Taken off the site, made again: the same find, back on
    await service.removeFind(admin, find.id);
    const { find: again } = await service.createWaypoint(admin, marker);
    assert.equal(again.id, find.id);
    assert.equal((await service.getFind(find.id)).find.name, 'Stash north');

    await assert.rejects(service.createWaypoint(admin, { ...marker, name: ' ' }), /name/);
    await assert.rejects(service.createWaypoint(admin, { ...marker, color: 0x123456 }), /16 waypoint colours/);
    await assert.rejects(service.createWaypoint(admin, { ...marker, x: 40_000_000 }), /outside the world/);
    await assert.rejects(service.createWaypoint(admin, { ...marker, tokenId: '999' }), /token is gone/);
    const viewer = { username: 'viewer', role: 'user' };
    await assert.rejects(service.handleApi({ method: 'POST' }, viewer, new URL('http://x/api/area-explorer/waypoints'), {
      assertAdmin(user) { if (user.role !== 'admin') throw Object.assign(new Error('Admin access required.'), { statusCode: 403 }); },
      readBody: async () => marker
    }), /Admin access required/, 'only administrators put markers in a game');
  } finally {
    await db.close();
  }
}

async function testRemovalSync() {
  const db = await database();
  try {
    for (const file of ['067_area_explorer.sql', '070_area_explorer_markers.sql', '071_area_explorer_status_y.sql', '072_area_explorer_picked_up.sql',
      '072_area_explorer_yaw.sql', '073_area_explorer_events.sql', '074_area_explorer_coverage.sql', '076_area_explorer_commands.sql',
      '083_area_explorer_command_states.sql', '084_area_explorer_favorites.sql', '087_area_explorer_waypoints.sql', '088_area_explorer_unmark.sql', '089_area_explorer_marker_color.sql']) {
      await db.exec(fs.readFileSync(path.join(__dirname, '../migrations', file), 'utf8'));
    }
    const logs = [];
    const published = [];
    const service = createAreaExplorerService({
      pool: poolFor(db), hashToken, readJsonBody: async () => ({}), sendJson() {}, sendError() {},
      enforceRateLimit: () => true, publish: (type, payload) => published.push(payload), recordSystemLog: async entry => logs.push(entry)
    });
    const admin = { username: 'admin', role: 'admin' };
    const created = await service.createToken(admin, { name: 'VDS' });
    const token = await service.authenticate({ headers: { authorization: `Bearer ${created.token}` } });
    const scope = { server: 'oldfrog.org', dimension: 'overworld' };
    const find = (kind, name, x, y, z, extra = {}) => ({ kind, name, x, y, z, foundAt: NOW, count: kind === 'ITEM' ? 1 : 0, ...extra });
    await service.ingest(token, { ...scope, finds: [
      find('BASE', 'Base', 100, 64, 100, { details: 'score 40: beds' }),
      find('MARKER', 'Shulker Box', 500, 70, 500),
      find('MARKER', 'End Portal', 900, 30, 900),
      find('ITEM', 'Elytra', 2000, 64, 2000), find('ITEM', 'Totem of Undying', 2010, 64, 2005), find('ITEM', 'Diamond', 2100, 64, 2000),
      find('ITEM', 'Mace', 3000, 64, 3000), find('ITEM', 'Trident', 3005, 64, 3000)
    ] }, NOW);
    const idOf = async name => (await db.query('SELECT id FROM area_explorer_finds WHERE name = $1', [name])).rows[0].id;
    const removedOf = async name => (await db.query('SELECT removed_at, removed_by FROM area_explorer_finds WHERE name = $1', [name])).rows[0];

    // Taken out in game (here, on the other PC): off the site too
    const answer = await service.ingest(token, { ...scope, removedMarkers: [
      { kind: 'BASE', name: 'Base #1', x: 100, y: 64, z: 100 },
      { kind: 'MARKER', name: 'Placed Shulker Box', x: 500, y: 70, z: 500 },
      { kind: 'MARKER', name: 'End Portal', x: 900, y: 30, z: 900 },
      { kind: 'ITEM', name: 'Loot: Elytra, Totem of Undying', x: 2000, y: 64, z: 2000 },
      { kind: 'MARKER', name: 'Nothing', x: 1, y: 1, z: 1 },
      { kind: 'DIG', x: 1, y: 1, z: 1 }
    ] }, NOW);
    assert.equal(answer.removedFinds, 4, 'the base, the shulker box and the pile\'s two items');
    assert.equal((await removedOf('Base')).removed_by, 'VDS (in game)');
    assert.ok((await removedOf('Placed Shulker Box')).removed_at);
    assert.ok((await removedOf('Elytra')).removed_at && (await removedOf('Totem of Undying')).removed_at);
    assert.equal((await removedOf('Diamond')).removed_at, null, 'loot farther than the pile stays');
    assert.equal((await removedOf('End Portal')).removed_at, null, 'a structure stays on the site');
    assert.ok(published.some(payload => Array.isArray(payload.removed) && payload.removed.length === 4), 'open pages hear of it');
    assert.match(logs.at(-1).message, /4 finds taken off the site: their markers were taken out in game/);
    await assert.rejects(service.ingest(token, { ...scope, removedMarkers: 'x' }, NOW), /must be a list/);

    // Taken off the site: out of the game of the mod that found it
    const status = { player: 'Steve', phase: 'IDLE', x: 0, z: 0 };
    await service.ingest(token, { ...scope, finds: [find('BASE', 'Second', 5000, 64, 5000, { details: 'score 30: chests' })] }, NOW);
    await service.removeFind(admin, await idOf('Second'));
    const unmarks = async protocol => (await service.ingest(token, { ...scope, status, commandProtocol: protocol }, NOW)).commands || [];
    assert.deepEqual(await unmarks(3), [], 'a mod build that doesn\'t take them out never gets one');
    const [unmark] = await unmarks(4);
    assert.deepEqual([unmark.kind, unmark.findKind, unmark.name, unmark.x, unmark.y, unmark.z, unmark.by], ['UNMARK', 'BASE', 'Second', 5000, 64, 5000, 'admin']);
    const listed = (await service.listCommands(new URL('http://x/?limit=5'))).commands[0];
    assert.deepEqual([listed.kind, listed.waypoint.findKind, listed.waypoint.name], ['UNMARK', 'BASE', 'Second']);

    // Loot: its pile's marker only goes once no loot is left by it
    const commandCount = async () => (await db.query("SELECT COUNT(*)::int AS n FROM area_explorer_commands WHERE kind = 'UNMARK'")).rows[0].n;
    await service.removeFind(admin, await idOf('Mace'));
    assert.equal(await commandCount(), 1, 'the trident is still lying there');
    await service.removeFind(admin, await idOf('Trident'));
    assert.equal(await commandCount(), 2);

    // A site marker the mod hasn't put in yet: not sent at all
    const { command: waypoint, find: marker } = await service.createWaypoint(admin, { tokenId: token.id, ...scope, name: 'Stash', x: 7, y: 70, z: 7 });
    await service.removeFind(admin, marker.id);
    assert.equal((await db.query('SELECT state, state_reason FROM area_explorer_commands WHERE id = $1', [waypoint.id])).rows[0].state, 'cancelled');
  } finally {
    await db.close();
  }
}

async function testCleanNames() {
  for (const decorated of ['Golden Apple (\uEFF4\uEFF4)', 'Golden Apple [\u{F0001}]',
    'Golden Apple (\u{100001})']) assert.equal(cleanFindName(decorated), 'Golden Apple');
  assert.equal(cleanFindName('Golden Apple (rare)'), 'Golden Apple (rare)', 'readable parenthetical text must remain');
  assert.equal(normalizeFind({ kind: 'ITEM', x: 1, y: 2, z: 3, foundAt: NOW,
    name: 'Golden Apple (\uEFF4\uEFF4)', count: 2 }, NOW).name, 'Golden Apple');
  assert.equal(cleanFindName('Golden Apple §f(§f§f)'), 'Golden Apple');
  assert.equal(cleanFindName('§6Elytra'), 'Elytra');
  assert.equal(cleanFindName('Diamond'), 'Diamond');
  assert.equal(normalizeFind({ kind: 'ITEM', x: 1, y: 2, z: 3, foundAt: NOW, name: 'Golden Apple §f(§f§f)', count: 2 }, NOW).name, 'Golden Apple');

  // Finds stored before: cleaned by the migration, and one that's the same as a clean find dropped
  const db = await database();
  try {
    for (const file of ['067_area_explorer.sql', '070_area_explorer_markers.sql', '072_area_explorer_picked_up.sql', '089_area_explorer_marker_color.sql']) {
      await db.exec(fs.readFileSync(path.join(__dirname, '../migrations', file), 'utf8'));
    }
    const insert = (name, x, key) => db.query(`INSERT INTO area_explorer_finds (server, dimension, kind, x, y, z, found_at, name, item_count, label, dedupe_key)
      VALUES ('s', 'overworld', 'ITEM', $1, 64, 0, NOW(), $2, 1, '', $3)`, [x, name, key]);
    await insert('Golden Apple §f(§f§f)', 1, 'ITEM:1:64:0:Golden Apple §f(§f§f):1:');
    await insert('Golden Apple §f(§f§f)', 2, 'ITEM:2:64:0:Golden Apple §f(§f§f):1:');
    await insert('Golden Apple', 2, 'ITEM:2:64:0:Golden Apple:1:');
    await db.exec(fs.readFileSync(path.join(__dirname, '../migrations/075_area_explorer_clean_names.sql'), 'utf8'));
    const rows = (await db.query('SELECT x, name, dedupe_key FROM area_explorer_finds ORDER BY x')).rows;
    assert.deepEqual(rows.map(row => [row.x, row.name, row.dedupe_key]),
      [[1, 'Golden Apple', 'ITEM:1:64:0:Golden Apple:1:'], [2, 'Golden Apple', 'ITEM:2:64:0:Golden Apple:1:']]);
    await insert('Golden Apple (\uEFF4\uEFF4)', 3, 'ITEM:3:64:0:Golden Apple (\uEFF4\uEFF4):1:');
    await insert('Golden Apple [\uE000]', 3, 'ITEM:3:64:0:Golden Apple [\uE000]:1:');
    await insert('Golden Apple', 3, 'ITEM:3:64:0:Golden Apple:1:');
    await insert('Golden Apple (\u{F0001})', 4, 'ITEM:4:64:0:Golden Apple (\u{F0001}):1:');
    await insert('Golden Apple (\u{100001})', 5, 'ITEM:5:64:0:Golden Apple (\u{100001}):1:');
    await db.exec(fs.readFileSync(path.join(__dirname, '../migrations/079_area_explorer_name_glyphs.sql'), 'utf8'));
    const cleaned = (await db.query('SELECT x, name, dedupe_key FROM area_explorer_finds ORDER BY x')).rows;
    assert.equal(cleaned.length, 5, 'colliding decorated and clean names must preserve exactly one find');
    for (const row of cleaned) {
      assert.equal(row.name, 'Golden Apple');
      assert.equal(row.dedupe_key, `ITEM:${row.x}:64:0:Golden Apple:1:`);
    }
    await db.exec(fs.readFileSync(path.join(__dirname, '../migrations/079_area_explorer_name_glyphs.sql'), 'utf8'));
    assert.equal((await db.query('SELECT count(*)::int AS n FROM area_explorer_finds')).rows[0].n, 5,
      'cleaning existing names must be idempotent');
  } finally {
    await db.close();
  }

  // Placed shulker boxes' markers from before take the new name; one already in under it keeps the old one's removal
  const shulkers = await database();
  try {
    for (const file of ['067_area_explorer.sql', '070_area_explorer_markers.sql', '072_area_explorer_picked_up.sql', '089_area_explorer_marker_color.sql']) {
      await shulkers.exec(fs.readFileSync(path.join(__dirname, '../migrations', file), 'utf8'));
    }
    const marker = (name, x, removed, kind = 'MARKER') => shulkers.query(`INSERT INTO area_explorer_finds
      (server, dimension, kind, x, y, z, found_at, name, item_count, label, dedupe_key, removed_at)
      VALUES ('s', 'overworld', $1, $2, 64, 0, NOW(), $3, 0, '', $4, $5)`,
      [kind, x, name, `${kind}:${x}:64:0:${name}`, removed ? new Date(NOW) : null]);
    await marker('Shulker Box', 1, false);
    await marker('Shulker Box', 2, true);
    await marker('Placed Shulker Box', 2, false);
    await marker('Shulker Box', 3, false, 'ITEM');
    const migration = fs.readFileSync(path.join(__dirname, '../migrations/081_area_explorer_placed_shulker.sql'), 'utf8');
    await shulkers.exec(migration);
    await shulkers.exec(migration);
    const rows = (await shulkers.query('SELECT kind, x, name, dedupe_key, removed_at IS NOT NULL AS removed FROM area_explorer_finds ORDER BY x')).rows;
    assert.deepEqual(rows.map(row => [row.kind, row.x, row.name, row.dedupe_key, row.removed]), [
      ['MARKER', 1, 'Placed Shulker Box', 'MARKER:1:64:0:Placed Shulker Box', false],
      ['MARKER', 2, 'Placed Shulker Box', 'MARKER:2:64:0:Placed Shulker Box', true],
      ['ITEM', 3, 'Shulker Box', 'ITEM:3:64:0:Shulker Box', false]
    ], 'old placed shulker markers renamed once, a removal kept, items left alone');
  } finally {
    await shulkers.close();
  }
}

async function testCoverage() {
  // 10 x 3 cells: 30 bits in 4 bytes
  const grid = { version: 3, cell: 2, minCX: -10, minCZ: 5, cols: 10, rows: 3, bits: Buffer.from([0b00000111, 0, 0, 0]).toString('base64') };
  assert.deepEqual(normalizeCoverage(grid), grid);
  assert.equal(normalizeCoverage(undefined), undefined, 'none sent: keep the last');
  assert.equal(normalizeCoverage({ ...grid, bits: Buffer.from([1]).toString('base64') }), null, 'the bits must fit the grid');
  assert.equal(normalizeCoverage({ ...grid, cols: 5000 }), null);

  const db = await database();
  try {
    for (const file of ['067_area_explorer.sql', '070_area_explorer_markers.sql', '071_area_explorer_status_y.sql', '072_area_explorer_picked_up.sql',
      '072_area_explorer_yaw.sql', '073_area_explorer_events.sql', '074_area_explorer_coverage.sql', '076_area_explorer_commands.sql',
      '083_area_explorer_command_states.sql', '087_area_explorer_waypoints.sql', '088_area_explorer_unmark.sql', '089_area_explorer_marker_color.sql']) {
      await db.exec(fs.readFileSync(path.join(__dirname, '../migrations', file), 'utf8'));
    }
    const published = [];
    const service = createAreaExplorerService({
      pool: poolFor(db), hashToken, readJsonBody: async () => ({}), sendJson() {}, sendError() {},
      enforceRateLimit: () => true, publish: (type, payload) => published.push(payload), recordSystemLog: async () => {}
    });
    const created = await service.createToken({ username: 'admin', role: 'admin' }, { name: 'PC' });
    const token = await service.authenticate({ headers: { authorization: `Bearer ${created.token}` } });
    const area = { minX: -160, minZ: 80, maxX: 159, maxZ: 175 };
    const status = extra => ({ server: 'oldfrog.org', dimension: 'overworld', status: { player: 'Steve', phase: 'SWEEP', x: 0, z: 0, area, ...extra } });
    const coverageUrl = new URL(`http://x/api/area-explorer/coverage?token=${token.id}`);

    await service.ingest(token, status({ coverage: grid }), NOW);
    assert.equal(published.at(-1).liveStatus.coverageVersion, 3, 'the live status says which grid there is');
    assert.equal(published.at(-1).liveStatus.coverage, undefined, 'not the cells: they are fetched on their own');
    assert.deepEqual((await service.getCoverage(coverageUrl)).coverage, grid);

    await service.ingest(token, status({ coverageVersion: 3 }), NOW);
    assert.deepEqual((await service.getCoverage(coverageUrl)).coverage, grid, 'a status without the grid keeps it');

    await service.ingest(token, status({ phase: 'IDLE', area: undefined }), NOW);
    assert.equal((await service.getCoverage(coverageUrl)).coverage, null, 'the run over, the colour goes');
    assert.equal(published.at(-1).liveStatus.coverageVersion, null);
  } finally {
    await db.close();
  }
}

async function testRunLog() {
  const db = await database();
  try {
    await db.exec(migrationSql);
    await db.exec(statusYMigrationSql);
    await db.exec(pickedUpMigrationSql);
    await db.exec(fs.readFileSync(path.join(__dirname, '../migrations/072_area_explorer_yaw.sql'), 'utf8'));
    await db.exec(fs.readFileSync(path.join(__dirname, '../migrations/074_area_explorer_coverage.sql'), 'utf8'));
    await db.exec(fs.readFileSync(path.join(__dirname, '../migrations/076_area_explorer_commands.sql'), 'utf8'));
    await db.exec(fs.readFileSync(path.join(__dirname, '../migrations/083_area_explorer_command_states.sql'), 'utf8'));
    await db.exec(fs.readFileSync(path.join(__dirname, '../migrations/087_area_explorer_waypoints.sql'), 'utf8'));
    await db.exec(fs.readFileSync(path.join(__dirname, '../migrations/088_area_explorer_unmark.sql'), 'utf8'));
    await db.exec(fs.readFileSync(path.join(__dirname, '../migrations/089_area_explorer_marker_color.sql'), 'utf8'));
    await db.exec(fs.readFileSync(path.join(__dirname, '../migrations/073_area_explorer_events.sql'), 'utf8'));
    await db.exec(fs.readFileSync(path.join(__dirname, '../migrations/084_area_explorer_favorites.sql'), 'utf8'));
    const published = [];
    const service = createAreaExplorerService({
      pool: poolFor(db), hashToken, readJsonBody: async () => ({}), sendJson() {}, sendError() {},
      enforceRateLimit: () => true, publish: (type, payload) => published.push({ type, payload }), recordSystemLog: async () => {}
    });
    const created = await service.createToken({ username: 'admin', role: 'admin' }, { name: 'Gaming PC' });
    const token = await service.authenticate({ headers: { authorization: `Bearer ${created.token}` } });
    const events = [
      { id: 'event-0001', at: NOW - 3000, level: 'info', type: 'start', message: 'Started exploring a 10x10 chunk area', player: 'Steve', x: 1, y: 200, z: 2 },
      { id: 'event-0002', at: NOW - 2000, level: 'error', type: 'disconnect', message: 'Disconnected from oldfrog.org: Timed out', player: 'Steve', x: 100, z: 200 },
      { id: 'event-0003', at: NOW - 1000, level: 'success', type: 'rejoin', message: 'Back on the server after 1 reconnect attempt, 15s offline', player: 'Steve' },
      { id: 'event-0004', at: NOW, level: 'warn', type: 'warning', message: "You're not flying", player: 'Steve' }
    ];
    const result = await service.ingest(token, { server: 'OldFrog.org', dimension: 'overworld', finds: [], events }, NOW);
    assert.equal(result.events, 4);
    const update = published.at(-1).payload;
    assert.equal(update.events.length, 4, 'the page gets the events in the live update');
    assert.equal(update.events[0].tokenName, 'Gaming PC');
    assert.equal(update.status, false, 'events alone are not a status update');

    const again = await service.ingest(token, { server: 'oldfrog.org', dimension: 'overworld', events: events.slice(0, 2) }, NOW);
    assert.equal(again.events, 0, 'a batch sent again is not stored twice');
    await service.ingest(token, { server: 'other.net', dimension: 'the_nether', events: [{ id: 'event-0005', at: NOW, level: 'info', type: 'start', message: 'Elsewhere' }] }, NOW);

    const all = await service.getEvents(new URL('http://x/api/area-explorer/events'));
    assert.deepEqual(all.events.map(e => e.message.slice(0, 9)), ['Elsewhere', "You're no", 'Back on t', 'Disconnec', 'Started e'], 'newest first');
    const one = await service.getEvents(new URL('http://x/api/area-explorer/events?server=OldFrog.org'));
    assert.equal(one.events.length, 4, 'one server');
    assert.equal(one.events[3].y, 200);
    const problems = await service.getEvents(new URL('http://x/api/area-explorer/events?filter=problems&server=oldfrog.org'));
    assert.deepEqual(problems.events.map(e => e.level), ['warn', 'error']);
    const connection = await service.getEvents(new URL('http://x/api/area-explorer/events?filter=connection'));
    assert.deepEqual(connection.events.map(e => e.type), ['rejoin', 'disconnect']);

    const page = await service.getEvents(new URL('http://x/api/area-explorer/events?server=oldfrog.org&limit=2'));
    assert.equal(page.hasMore, true);
    const last = page.events[1];
    const older = await service.getEvents(new URL(`http://x/api/area-explorer/events?server=oldfrog.org&limit=2&before=${encodeURIComponent(`${new Date(last.occurredAt).toISOString()}|${last.id}`)}`));
    assert.deepEqual(older.events.map(e => e.type), ['disconnect', 'start'], 'paging back carries on after the last one shown');
    assert.equal(older.hasMore, false);

    await assert.rejects(service.ingest(token, { server: 'a', dimension: 'b', events: Array.from({ length: 201 }, () => ({})) }, NOW), /At most 200 events/);
  } finally {
    await db.close();
  }
}

function testNightWiring() {
  // The night view's tiles are loaded as "<dimension>@night": drawing must take that map, not only the scope's own
  assert.match(appSource, /const nightMap = ae\.regionMaps\.get\(`\$\{server\}\|\$\{dimension\}@night`\);/);
  // Dusk and dawn: the ground darkens first, the lights come on after
  assert.match(appSource, /const darkness = easeInOut\(n \/ 0\.8\);/);
  assert.match(appSource, /const lights = easeInOut\(\(n - 0\.45\) \/ 0\.55\);/);
  assert.match(appSource, /globalCompositeOperation = 'source-atop'/, 'the dark falls on drawn ground only');
  assert.match(indexSource, /class="area-explorer-map-button area-explorer-night"/, 'Night is one of the map buttons');
}

function testRunLogWiring() {
  for (const id of ['areaExplorerLog', 'areaExplorerLogMore']) assert.ok(indexSource.includes(`id="${id}"`), `${id} is on the page`);
  assert.match(indexSource, /data-area-log-filter="problems"/);
  assert.match(appSource, /\/api\/area-explorer\/events\?/, 'the page loads the log');
  assert.match(appSource, /if \(eventPayload\.events\) applyAreaExplorerEvents\(eventPayload\.events\)/, 'live events go straight into the log');
}

async function testPlayerSigns() {
  const db = await database();
  try {
    for (const file of ['067_area_explorer.sql', '070_area_explorer_markers.sql', '072_area_explorer_picked_up.sql', '089_area_explorer_marker_color.sql']) {
      await db.exec(fs.readFileSync(path.join(__dirname, '../migrations', file), 'utf8'));
    }
    const sign = (i, details, label = '', kind = 'SIGN', removed = false) => db.query(
      `INSERT INTO area_explorer_finds (server, dimension, kind, x, y, z, found_at, name, details, label, dedupe_key, removed_at)
       VALUES ('s', 'overworld', $1, $2::int, 64, 0, NOW() - make_interval(mins => $2::int), 'Oak Sign', $3, $4, $1 || $2::int, $5)`,
      [kind, i, details, label, removed ? new Date() : null]
    );
    await sign(1, 'Base of\nSteve');
    await sign(2, 'nothing here', "steve's farm");
    await sign(3, 'Steven was here');
    await sign(4, 'xSteve_ walls');
    await sign(5, 'Steve', '', 'ITEM');
    await sign(6, 'Steve', '', 'SIGN', true);
    await sign(7, '.Steve on bedrock');
    const service = createAreaExplorerService({ pool: poolFor(db), hashToken, readJsonBody: async () => ({}), sendJson() {}, sendError() {}, enforceRateLimit: () => true });
    const result = await service.getPlayerSigns(new URL('http://x/api/area-explorer/signs?player=Steve'));
    assert.deepEqual(result.signs.map(find => find.x), [1, 2, 7], 'the name as a word, any case, either side, newest first');
    assert.equal(result.total, 3);
    assert.deepEqual(await service.getPlayerSigns(new URL('http://x/api/area-explorer/signs?player=steve&count=1')), { total: 3 }, 'just the count, for the profile');
    const bedrock = await service.getPlayerSigns(new URL('http://x/api/area-explorer/signs?player=.Steve'));
    assert.deepEqual(bedrock.signs.map(find => find.x), [7], 'the dot is a dot, not any character');
    await assert.rejects(service.getPlayerSigns(new URL('http://x/api/area-explorer/signs?player=a%27%20OR%201')), /Invalid player name/);
  } finally {
    await db.close();
  }
}

async function testFavorites() {
  const db = await database();
  try {
    for (const file of ['067_area_explorer.sql', '070_area_explorer_markers.sql', '072_area_explorer_picked_up.sql', '084_area_explorer_favorites.sql', '089_area_explorer_marker_color.sql']) {
      await db.exec(fs.readFileSync(path.join(__dirname, '../migrations', file), 'utf8'));
    }
    const find = (i, kind, name, dimension = 'overworld') => db.query(
      `INSERT INTO area_explorer_finds (server, dimension, kind, x, y, z, found_at, name, dedupe_key)
       VALUES ('s', $4, $1, $2::int, 64, 0, NOW() - make_interval(mins => $2::int), $3, $1 || $2::int) RETURNING id`,
      [kind, i, name, dimension]
    ).then(result => String(result.rows[0].id));
    const portal = await find(1, 'MARKER', 'End Portal');
    const base = await find(2, 'BASE', 'Base #1');
    const elytra = await find(3, 'ITEM', 'Elytra');
    const nether = await find(4, 'SIGN', 'Oak Sign', 'the_nether');
    const service = createAreaExplorerService({
      pool: poolFor(db), hashToken, readJsonBody: async () => ({}), sendJson() {}, sendError() {}, enforceRateLimit: () => true,
      publish() {}, recordSystemLog: async () => {}
    });
    const steve = { id: 1, username: 'steve', role: 'user' };
    const alex = { id: 2, username: 'alex', role: 'admin' };
    const url = query => new URL(`http://x/api/area-explorer/finds?${query}`);

    assert.deepEqual(await service.setFavorite(steve, portal, true), { id: portal, favorite: true });
    await service.setFavorite(steve, portal, true);
    await service.setFavorite(steve, elytra, true);
    await service.setFavorite(steve, nether, true);
    await service.setFavorite(alex, base, true);

    const favorites = await service.getFinds(url('server=s&dimension=overworld&kind=FAVORITE'), steve);
    assert.deepEqual(favorites.finds.map(item => item.id), [portal, elytra], "the user's own stars of every kind, starred twice kept once");
    assert.ok(favorites.finds.every(item => item.favorite));
    const all = await service.getFinds(url('server=s&dimension=overworld'), steve);
    assert.deepEqual(all.finds.map(item => [item.id, item.favorite]), [[portal, true], [base, false], [elytra, true]], 'every list says which are starred');
    assert.equal((await service.getFind(base, alex)).find.favorite, true, 'stars are per user');
    assert.equal((await service.getFind(base, steve)).find.favorite, false);
    assert.equal((await service.getFinds(url('kind=FAVORITE'))).total, 0, 'nobody signed in has none');

    const scopes = (await service.getSummary(steve)).scopes;
    assert.equal(scopes.find(scope => scope.dimension === 'overworld').favorites, 2, 'the Favorites tab counts the scope');
    assert.equal(scopes.find(scope => scope.dimension === 'the_nether').favorites, 1);

    await service.setFavorite(steve, portal, false);
    assert.deepEqual((await service.getFinds(url('dimension=overworld&kind=FAVORITE'), steve)).finds.map(item => item.id), [elytra], 'the star comes off');
    await service.removeFind(alex, elytra);
    assert.equal((await service.getFinds(url('dimension=overworld&kind=FAVORITE'), steve)).total, 0, 'loot picked up leaves Favorites too');
    await assert.rejects(service.setFavorite(steve, elytra, true), /not found/);
    await assert.rejects(service.setFavorite(null, base, true), /Sign in/);
    await assert.rejects(service.setFavorite(steve, 'x', true), /Invalid find id/);

    const routed = await service.handleApi({ method: 'PUT' }, steve, new URL(`http://x/api/area-explorer/finds/${base}/favorite`), { assertAdmin() {}, readBody: async () => ({}) });
    assert.deepEqual(routed, { statusCode: 200, payload: { id: base, favorite: true } });
  } finally {
    await db.close();
  }
}

async function testModFavorites() {
  const db = await database();
  try {
    await db.exec(`CREATE TABLE site_users (id BIGINT PRIMARY KEY, role TEXT NOT NULL)`);
    for (const file of ['067_area_explorer.sql', '070_area_explorer_markers.sql', '071_area_explorer_status_y.sql', '072_area_explorer_picked_up.sql',
      '072_area_explorer_yaw.sql', '073_area_explorer_events.sql', '074_area_explorer_coverage.sql', '076_area_explorer_commands.sql',
      '083_area_explorer_command_states.sql', '084_area_explorer_favorites.sql', '087_area_explorer_waypoints.sql', '088_area_explorer_unmark.sql', '089_area_explorer_marker_color.sql']) {
      await db.exec(fs.readFileSync(path.join(__dirname, '../migrations', file), 'utf8'));
    }
    await db.exec(`INSERT INTO site_users (id, role) VALUES (1, 'admin'), (2, 'user')`);
    let answer;
    const service = createAreaExplorerService({
      pool: poolFor(db), hashToken, readJsonBody: async () => ({}),
      sendJson: (res, statusCode, payload) => { answer = { statusCode, payload }; },
      sendError: (res, statusCode, message) => { answer = { statusCode, message }; },
      enforceRateLimit: () => true, publish() {}, recordSystemLog: async () => {}
    });
    const admin = { id: 1, username: 'admin', role: 'admin' };
    const player = { id: 2, username: 'steve', role: 'user' };
    const created = await service.createToken(admin, { name: 'VDS' });
    const token = await service.authenticate({ headers: { authorization: `Bearer ${created.token}` } });
    const scope = { server: 'oldfrog.org', dimension: 'overworld' };
    const find = (kind, name, x, extra = {}) => ({ kind, name, x, y: 64, z: x, foundAt: NOW, count: kind === 'ITEM' ? 1 : 0, ...extra });
    await service.ingest(token, { ...scope, finds: [find('BASE', 'Base', 100, { details: 'score 40: beds' }), find('ITEM', 'Elytra', 2000, { count: 3 }),
      find('MARKER', 'End Portal', 900)] }, NOW);
    await service.ingest(token, { server: 'other.org', dimension: 'the_nether', finds: [find('MARKER', 'Nether Fortress', 50)] }, NOW);
    const idOf = async name => String((await db.query('SELECT id FROM area_explorer_finds WHERE name = $1', [name])).rows[0].id);
    const ask = async (query, authorization = `Bearer ${created.token}`, method = 'GET') => {
      await service.handleFavorites({ method, headers: { authorization } }, {}, new URL(`http://x/api/area-explorer/mod/favorites?${query}`));
      return answer;
    };
    const check = async (version, server = 'oldfrog.org') => (await ask(`server=${server}&version=${version}`)).payload;

    assert.equal((await ask('server=oldfrog.org', 'Bearer aex_wrong')).statusCode, 401, 'only with a token');
    assert.equal((await ask('version=x')).statusCode, 400, 'the server is needed');
    assert.equal((await ask('server=oldfrog.org', undefined, 'POST')).statusCode, 405);
    const empty = await check('');
    assert.deepEqual(empty.markers, [], 'nothing starred: an empty list, so leftovers go');
    assert.deepEqual(await check(empty.version), { version: empty.version, unchanged: true }, 'the same list is not sent again');

    await service.setFavorite(admin, await idOf('Base'), true);
    await service.setFavorite(admin, await idOf('Elytra'), true);
    await service.setFavorite(player, await idOf('End Portal'), true);
    await service.setFavorite(admin, await idOf('Nether Fortress'), true);
    const starred = await check(empty.version);
    assert.deepEqual(starred.markers, [
      { id: await idOf('Base'), dimension: 'overworld', name: 'Base', x: 100, y: 64, z: 100 },
      { id: await idOf('Elytra'), dimension: 'overworld', name: 'Elytra ×3', x: 2000, y: 64, z: 2000 }
    ], "administrators' stars of this server only");
    assert.notEqual(starred.version, empty.version);
    assert.deepEqual((await check('', 'OldFrog.org:25565')).markers, starred.markers, 'the server as any PC names it');

    await service.setFavorite(admin, await idOf('Base'), false);
    await service.removeFind(admin, await idOf('Elytra'));
    assert.deepEqual((await check(starred.version)).markers, [], 'unstarred or taken off the site: out of the list');

    await service.ingest(token, { ...scope, finds: [find('BASE', 'Base #99', 3000), find('BASE', 'Base #1', 4000), find('MARKER', 'Base #901', 5000)] }, NOW);
    await service.ingest(token, { ...scope, server: 'oldfrog.org:25565', finds: [find('BASE', 'Base #120', 6000)] }, NOW);
    await service.ingest(token, { ...scope, dimension: 'the_nether', finds: [find('BASE', 'Base #999', 7000)] }, NOW);
    await service.ingest(token, { ...scope, server: 'other.org', finds: [find('BASE', 'Base #9000', 8000)] }, NOW);
    await service.removeFind(admin, await idOf('Base #120'));
    const askNumber = async (query, authorization = `Bearer ${created.token}`) => {
      await service.handleBaseNumber({ method: 'GET', headers: { authorization } }, {}, new URL(`http://x/api/area-explorer/mod/base-number?${query}`));
      return answer;
    };
    const baseQuery = 'server=OldFrog.org:25565&dimension=overworld';
    assert.equal((await askNumber(baseQuery, 'Bearer aex_wrong')).statusCode, 401);
    assert.equal((await askNumber('server=oldfrog.org')).statusCode, 400);
    assert.deepEqual((await askNumber(baseQuery)).payload, { highestBaseNumber: '120' }, 'continue past prior base numbers, including a removed find');
    assert.deepEqual((await askNumber('server=oldfrog.org&dimension=the_end')).payload, { highestBaseNumber: '0' });
  } finally {
    await db.close();
  }
}

/** A mod that says the player was at a starred find takes its star off, and only administrators'. */
async function testVisitedFavorites() {
  const db = await database();
  try {
    await db.exec('CREATE TABLE site_users (id BIGINT PRIMARY KEY, role TEXT NOT NULL)');
    for (const file of ['067_area_explorer.sql', '070_area_explorer_markers.sql', '071_area_explorer_status_y.sql', '072_area_explorer_picked_up.sql',
      '072_area_explorer_yaw.sql', '073_area_explorer_events.sql', '074_area_explorer_coverage.sql', '076_area_explorer_commands.sql',
      '083_area_explorer_command_states.sql', '084_area_explorer_favorites.sql', '087_area_explorer_waypoints.sql', '088_area_explorer_unmark.sql',
      '089_area_explorer_marker_color.sql']) {
      await db.exec(fs.readFileSync(path.join(__dirname, '../migrations', file), 'utf8'));
    }
    await db.exec("INSERT INTO site_users (id, role) VALUES (1, 'admin'), (2, 'user'), (3, 'admin')");
    let answer;
    let body = {};
    const logs = [];
    const published = [];
    const service = createAreaExplorerService({
      pool: poolFor(db), hashToken, readJsonBody: async () => body,
      sendJson: (res, statusCode, payload) => { answer = { statusCode, payload }; },
      sendError: (res, statusCode, message) => { answer = { statusCode, message }; },
      enforceRateLimit: () => true, publish: (type, payload) => published.push(payload), recordSystemLog: async entry => logs.push(entry)
    });
    const admin = { id: 1, username: 'admin', role: 'admin' };
    const player = { id: 2, username: 'steve', role: 'user' };
    const second = { id: 3, username: 'alex', role: 'admin' };
    const created = await service.createToken(admin, { name: 'PC' });
    const token = await service.authenticate({ headers: { authorization: `Bearer ${created.token}` } });
    const scope = { server: 'oldfrog.org', dimension: 'overworld' };
    const find = (name, x, z) => ({ kind: 'BASE', name, x, y: 64, z, foundAt: NOW, count: 0 });
    await service.ingest(token, { ...scope, finds: [find('Base #1', 100, -300), find('Base #2', 5000, 40), find('Base #3', -900, 9000)] }, NOW);
    await service.ingest(token, { ...scope, dimension: 'the_nether', finds: [find('Base #4', 1, 1)] }, NOW);
    const idOf = async name => String((await db.query('SELECT id FROM area_explorer_finds WHERE name = $1', [name])).rows[0].id);
    const [one, two, three, nether] = await Promise.all(['Base #1', 'Base #2', 'Base #3', 'Base #4'].map(idOf));
    await service.setFavorite(player, three, true);
    await service.setFavorite(admin, one, true);
    await service.setFavorite(admin, two, true);
    await service.setFavorite(second, two, true);
    await service.setFavorite(player, two, true);
    await service.setFavorite(admin, nether, true);

    const visit = async (ids, authorization = `Bearer ${created.token}`, method = 'POST') => {
      body = { ids };
      await service.handleVisitedFavorites({ method, headers: { authorization } }, {});
      return answer;
    };
    assert.equal((await visit([one], 'Bearer aex_wrong')).statusCode, 401, 'only with a token');
    assert.equal((await visit([one], undefined, 'GET')).statusCode, 405);
    assert.equal((await visit('x')).statusCode, 400);
    assert.equal((await visit(Array.from({ length: 201 }, (_, i) => String(i)))).statusCode, 413);
    published.length = 0;
    assert.deepEqual((await visit([two, 'x', '999999'])).payload, { visited: [two, '999999'], unstarred: [two] });
    assert.deepEqual((await service.modFavorites('oldfrog.org', '')).markers.map(item => item.id), [one, nether], "every administrator's star is off");
    const starredBy = async id => (await db.query('SELECT user_id FROM area_explorer_favorites WHERE find_id = $1', [id])).rows.map(row => Number(row.user_id));
    assert.deepEqual(await starredBy(two), [2], "another user's star stays");
    assert.ok((await service.getFind(two, admin)).find, 'the find stays on the site');
    assert.deepEqual(published, [{ ...scope, unstarred: [two] }], 'open pages hear of it');
    assert.match(logs.at(-1).message, /Favorite visited in game, its star is off: Base #2 at 5000 64 40/);
    assert.deepEqual((await visit([two])).payload.unstarred, [], 'told again: nothing changes');
    assert.equal(published.length, 1);

  } finally {
    await db.close();
  }
}

/** Administrators change what Highlights looks for and its order; everyone sees it; reset brings the built-in list back. */
async function testHighlightsEditing() {
  const db = await database();
  try {
    for (const file of ['067_area_explorer.sql', '070_area_explorer_markers.sql', '072_area_explorer_picked_up.sql', '084_area_explorer_favorites.sql',
      '089_area_explorer_marker_color.sql', '095_area_explorer_settings.sql']) {
      await db.exec(fs.readFileSync(path.join(__dirname, '../migrations', file), 'utf8'));
    }
    const published = [];
    const logs = [];
    const service = createAreaExplorerService({
      pool: poolFor(db), hashToken, readJsonBody: async () => ({}), sendJson() {}, sendError() {}, enforceRateLimit: () => true,
      publish: (type, payload) => published.push({ type, payload }), recordSystemLog: async entry => logs.push(entry)
    });
    const token = (await db.query(`INSERT INTO area_explorer_tokens (name, token_hash, token_hint) VALUES ('PC', 'h', 'h') RETURNING id, name`)).rows[0];
    const item = (name, x, count = 1) => ({ kind: 'ITEM', x, y: 64, z: 0, foundAt: NOW, name, count });
    await service.ingest(token, { server: 'oldfrog.org', dimension: 'overworld', finds: [
      item('Elytra', 1), item('Diamond', 2, 5), item('Red Shulker Box', 3), item('Blue Shulker Box', 4), item('Cobblestone', 5, 64)
    ] }, NOW);
    const scope = async () => (await service.getSummary()).scopes.find(item => item.dimension === 'overworld');
    assert.deepEqual((await scope()).valuableItems.map(item => item.name), ['Elytra', 'Shulker Box', 'Diamond'], 'the built-in list first');

    const route = (method, user, body = {}) => service.handleApi({ method }, user, new URL('http://x/api/area-explorer/highlights'), {
      assertAdmin(current) { if (current.role !== 'admin') throw Object.assign(new Error('Admin access required.'), { statusCode: 403 }); },
      readBody: async () => body
    });
    const admin = { username: 'admin', role: 'admin' };
    const viewer = { username: 'viewer', role: 'user' };
    const before = (await route('GET', viewer)).payload;
    assert.equal(before.custom, false);
    assert.equal(before.items.length, DEFAULT_HIGHLIGHTS.length);
    assert.equal(before.foundNames[0].name, 'Blue Shulker Box', 'the loot found so far, for picking new entries');
    await assert.rejects(route('PUT', viewer, { items: ['Cobblestone'] }), /Admin access required/, 'only administrators change it');

    // A new order, Cobblestone looked for, Elytra and the rest left out
    const saved = (await route('PUT', admin, { items: [{ name: 'Cobblestone' }, { name: 'shulker', match: 'contains' }, { name: 'Diamond' }] })).payload;
    assert.equal(saved.custom, true);
    assert.equal(saved.updatedBy, 'admin');
    assert.deepEqual(saved.items.map(item => item.name), ['Cobblestone', 'shulker', 'Diamond']);
    assert.ok(published.some(event => event.payload.highlights), 'open pages hear of it');
    assert.ok(logs.some(entry => /highlights changed: 3 items/.test(entry.message)));
    assert.deepEqual((await scope()).valuableItems.map(item => [item.name, item.count, item.items, item.rank]),
      [['Cobblestone', 1, 64, 1], ['shulker', 2, 2, 2], ['Diamond', 1, 5, 3]], 'in the new order; Elytra off the list');

    // An empty list shows no loot; reset brings the built-in one back
    await route('PUT', admin, { items: [] });
    assert.deepEqual((await scope()).valuableItems, []);
    const reset = (await route('PUT', admin, { reset: true })).payload;
    assert.equal(reset.custom, false);
    assert.equal((await scope()).valuableItems[0].name, 'Elytra');
  } finally {
    await db.close();
  }
}

/** Migration 097 drops the igloo basement signs already stored and keeps every other sign. */
async function testIglooSignMigration() {
  const db = await database();
  try {
    await db.exec(fs.readFileSync(path.join(__dirname, '../migrations/067_area_explorer.sql'), 'utf8'));
    const signs = [['igloo', '', '<----\n---->'], ['back', '<----\n---->', ''], ['written', 'Steve', '<----\n---->'], ['changed', '', '<----\nhome\n---->'], ['other', '', 'Hello']];
    for (const [key, label, details] of signs) {
      await db.query(`INSERT INTO area_explorer_finds (server, dimension, kind, x, y, z, found_at, name, label, details, dedupe_key)
        VALUES ('s', 'overworld', 'SIGN', 0, 0, 0, NOW(), 'Oak Sign', $1, $2, $3)`, [label, details, key]);
    }
    await db.exec(fs.readFileSync(path.join(__dirname, '../migrations/097_area_explorer_drop_igloo_signs.sql'), 'utf8'));
    const { rows } = await db.query('SELECT dedupe_key FROM area_explorer_finds ORDER BY id');
    assert.deepEqual(rows.map(row => row.dedupe_key), ['written', 'changed', 'other']);
  } finally {
    await db.close();
  }
}

/** Migration 098 drops the plain banners already stored and keeps the ones with a pattern. */
async function testPlainBannerMigration() {
  const db = await database();
  try {
    await db.exec(fs.readFileSync(path.join(__dirname, '../migrations/067_area_explorer.sql'), 'utf8'));
    await db.exec(fs.readFileSync(path.join(__dirname, '../migrations/070_area_explorer_markers.sql'), 'utf8'));
    const finds = [['plain', 'Banner', 'White Banner: plain'], ['patterned', 'Banner', 'Green Banner: orange flower'], ['other', 'Spawner', 'plain']];
    for (const [key, name, details] of finds) {
      await db.query(`INSERT INTO area_explorer_finds (server, dimension, kind, x, y, z, found_at, name, label, details, dedupe_key)
        VALUES ('s', 'overworld', 'MARKER', 0, 0, 0, NOW(), $1, '', $2, $3)`, [name, details, key]);
    }
    await db.exec(fs.readFileSync(path.join(__dirname, '../migrations/098_area_explorer_drop_plain_banners.sql'), 'utf8'));
    const { rows } = await db.query('SELECT dedupe_key FROM area_explorer_finds ORDER BY id');
    assert.deepEqual(rows.map(row => row.dedupe_key), ['patterned', 'other']);
  } finally {
    await db.close();
  }
}

/** A run's timeline: its last start, then its events and finds since - one mod's only. */
async function testRunTimeline() {
  const db = await database();
  try {
    for (const file of ['067_area_explorer.sql', '070_area_explorer_markers.sql', '071_area_explorer_status_y.sql', '072_area_explorer_picked_up.sql',
      '073_area_explorer_events.sql', '084_area_explorer_favorites.sql', '089_area_explorer_marker_color.sql', '096_area_explorer_run_timeline.sql']) {
      const sql = fs.readFileSync(path.join(__dirname, '../migrations', file), 'utf8');
      // A no-transaction migration (096 builds its indexes concurrently) runs a statement at a time, as the runner does.
      if (sql.startsWith('-- wheatmagnate:no-transaction')) for (const statement of splitStatements(sql)) await db.exec(statement);
      else await db.exec(sql);
    }
    const service = createAreaExplorerService({
      pool: poolFor(db), hashToken, readJsonBody: async () => ({}), sendJson() {}, sendError() {},
      enforceRateLimit: () => true, publish() {}, recordSystemLog: async () => {}
    });
    const admin = { username: 'admin', role: 'admin' };
    const token = await service.authenticate({ headers: { authorization: `Bearer ${(await service.createToken(admin, { name: 'Gaming PC' })).token}` } });
    const other = await service.authenticate({ headers: { authorization: `Bearer ${(await service.createToken(admin, { name: 'Laptop' })).token}` } });
    const event = (id, minutesAgo, type, message, level = 'info') => ({ id: `run-event-${id}`, at: NOW - minutesAgo * 60_000, level, type, message, player: 'Steve' });
    const item = (name, minutesAgo, x) => ({ kind: 'ITEM', x, y: 64, z: 0, foundAt: NOW - minutesAgo * 60_000, name, count: 1 });
    await service.ingest(token, { server: 'oldfrog.org', dimension: 'overworld', events: [
      event('0001', 300, 'start', 'An older run'), event('0002', 250, 'finish', 'Done', 'success'),
      event('0003', 120, 'start', 'Started a 100x100 chunk area'), event('0004', 90, 'pause', 'Paused at 20%'), event('0005', 85, 'resume', 'Resumed'),
      event('0006', 60, 'disconnect', 'Disconnected from oldfrog.org: Timed out', 'error'), event('0007', 59, 'rejoin', 'Back on the server', 'success'),
      event('0008', 30, 'totem', 'Totem used', 'error'), event('0010', 25, 'start', 'Carrying on exploring a 100x100 chunk area')
    ], finds: [item('Elytra', 200, 1), item('Diamond', 45, 2), item('Golden Apple', 10, 3),
      ...[11, 12, 13].map(x => ({ kind: 'SIGN', x, y: 64, z: 0, foundAt: NOW - 40 * 60_000, name: 'Oak Sign', details: `sign ${x}` }))] }, NOW);
    await service.ingest(other, { server: 'oldfrog.org', dimension: 'overworld', events: [event('0009', 20, 'start', 'Laptop run')], finds: [item('Map', 5, 4)] }, NOW);

    const run = await service.getRun(new URL(`http://x/api/area-explorer/run?token=${token.id}`), NOW);
    assert.equal(new Date(run.startedAt).getTime(), NOW - 120 * 60_000, 'from its last start');
    assert.deepEqual(run.events.map(e => e.type), ['start', 'pause', 'resume', 'disconnect', 'rejoin', 'totem', 'start'], 'oldest first, the older run left out, a carry-on kept in the same run');
    assert.equal(run.events[0].tokenId, String(token.id), 'each event says which mod it is');
    assert.deepEqual(run.finds.map(f => f.name), ['Diamond', 'Golden Apple'], 'its loot since the start, not the other mod\'s, and no signs');
    // What it found, ten minutes at a time: signs counted there
    assert.equal(run.activityMinutes, 10);
    assert.deepEqual(run.activity.map(([, bases, items, signs]) => [bases, items, signs]), [[0, 1, 0], [0, 0, 3], [0, 1, 0]]);
    assert.equal(run.activity.every(([time], i, all) => time % 600_000 === 0 && (!i || time > all[i - 1][0])), true, 'whole stretches, in order');
    const routed = await service.handleApi({ method: 'GET' }, { username: 'viewer', role: 'user' }, new URL(`http://x/api/area-explorer/run?token=${other.id}`), { assertAdmin() {}, readBody: async () => ({}) });
    assert.deepEqual(routed.payload.finds.map(f => f.name), ['Map']);
    await assert.rejects(service.getRun(new URL('http://x/api/area-explorer/run?token=abc')), /Invalid token id/);
  } finally {
    await db.close();
  }
}

(async () => {
  testNormalization();
  testEventNormalization();
  testStatusOnline();
  testLootValue();
  testElytra();
  await testIngestAndQueries();
  await testHighlightsEditing();
  await testMarkers();
  await testRunLog();
  await testRunTimeline();
  await testIglooSignMigration();
  await testPlainBannerMigration();
  await testCoverage();
  await testCleanNames();
  await testCommands();
  await testWaypoints();
  await testRemovalSync();
  await testMapCrowds();
  await testPlayerSigns();
  await testFavorites();
  await testModFavorites();
  await testVisitedFavorites();
  testWiring();
  testRunLogWiring();
  testNightWiring();
  console.log('area-explorer tests passed');
})().catch(error => {
  console.error(error);
  process.exit(1);
});
