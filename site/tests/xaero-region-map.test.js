'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Readable } = require('node:stream');
const sharp = require('sharp');
const { PGlite } = require('@electric-sql/pglite');
const { createXaeroRegionMapService, chunkMaskFromPixels, countExploredChunks, parentOf, parentTileFromChildren, tileInRange, MAX_DISTANCE, MAX_LEVEL, REGION_PX } = require('../xaero-region-map');

const migrationSql = ['069_area_explorer_region_map.sql', '080_area_explorer_region_chunk_mask.sql', '085_xaero_tiles_autovacuum.sql']
  .map(name => fs.readFileSync(path.join(__dirname, '..', 'migrations', name), 'utf8')).join('\n');
const serverSource = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
const appSource = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
const indexSource = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');

const DRAWN = Date.UTC(2026, 9, 5, 12, 0, 0);

function poolFor(db) {
  const query = async (sql, params) => db.query(sql, params);
  return { query, connect: async () => ({ query, release() {} }) };
}

function recordingResponse() {
  return {
    statusCode: 0, headers: {}, body: null, headersSent: false,
    writeHead(statusCode, headers = {}) { this.statusCode = statusCode; this.headers = headers; this.headersSent = true; },
    end(body) { this.body = body ?? null; }
  };
}

function request(method, body = null, headers = {}) {
  const stream = Readable.from(body ? [body] : []);
  return Object.assign(stream, { method, headers: { ...headers, ...(body ? { 'content-length': String(body.length) } : {}) } });
}

/** A region PNG: a green square in the top-left quarter, the rest undrawn. */
async function regionPng({ fill = true } = {}) {
  const pixels = Buffer.alloc(REGION_PX * REGION_PX * 4);
  if (fill) {
    for (let y = 0; y < REGION_PX / 2; y++) {
      for (let x = 0; x < REGION_PX / 2; x++) pixels.set([40, 140, 60, 255], (y * REGION_PX + x) * 4);
    }
  }
  return sharp(pixels, { raw: { width: REGION_PX, height: REGION_PX, channels: 4 } }).png().toBuffer();
}

function testHelpers() {
  assert.deepEqual(parentOf(0, 5, -3), { level: 1, x: 2, z: -2 }, 'negative regions round down, like Xaero');
  assert.deepEqual(parentOf(3, -1, 0), { level: 4, x: -1, z: 0 });
}

function testExploredCounts() {
  // One pixel drawn in chunk (3, 1) of the region, one in chunk (31, 31)
  const pixels = Buffer.alloc(REGION_PX * REGION_PX * 4);
  pixels[((1 * 16 + 5) * REGION_PX + 3 * 16 + 7) * 4 + 3] = 255;
  pixels[((REGION_PX - 1) * REGION_PX + REGION_PX - 1) * 4 + 3] = 255;
  const mask = chunkMaskFromPixels(pixels);
  assert.equal(mask.length, 128, '1024 chunks, a bit each');
  const bit = index => (mask[index >> 3] >> (index & 7)) & 1;
  assert.equal(bit(1 * 32 + 3), 1, 'a chunk with anything drawn counts');
  assert.equal(bit(1023), 1);
  assert.equal(bit(0), 0);

  const full = Buffer.alloc(128, 0xff);
  // ±30k is chunks -1875 to 1874: region 58 (chunks 1856 to 1887) has 19 columns inside, region 59 none
  assert.deepEqual(countExploredChunks([{ x: 58, z: 0, mask: full }]), { 30000: 19 * 32, 50000: 1024, 100000: 1024, 150000: 1024, 200000: 1024, 250000: 1024 });
  assert.deepEqual(countExploredChunks([{ x: 59, z: 0, mask: full }]), { 30000: 0, 50000: 1024, 100000: 1024, 150000: 1024, 200000: 1024, 250000: 1024 });
  assert.deepEqual(countExploredChunks([{ x: -59, z: -59, mask: full }]), { 30000: 19 * 19, 50000: 1024, 100000: 1024, 150000: 1024, 200000: 1024, 250000: 1024 }, 'the negative edges too');
  assert.deepEqual(countExploredChunks([{ x: 0, z: 0, mask }, { x: 1, z: 0, mask: null }]), { 30000: 2, 50000: 2, 100000: 2, 150000: 2, 200000: 2, 250000: 2 }, 'a region not worked out yet adds nothing');
}

async function testParentShrinks() {
  const child = await sharp({ create: { width: REGION_PX, height: REGION_PX, channels: 4, background: { r: 200, g: 10, b: 10, alpha: 1 } } }).webp({ lossless: true }).toBuffer();
  const tile = await parentTileFromChildren([{ dx: 1, dz: 0, data: child }]);
  const { data, info } = await sharp(tile).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  assert.equal(info.width, REGION_PX);
  const at = (x, y) => [...data.subarray((y * REGION_PX + x) * 4, (y * REGION_PX + x) * 4 + 4)];
  assert.equal(at(10, 10)[3], 0, 'the quarter without a child stays clear');
  assert.ok(at(400, 100)[0] > 180 && at(400, 100)[3] === 255, 'the child lands in its quarter, half size');
  assert.equal(at(400, 400)[3], 0);
  assert.equal(await parentTileFromChildren([]), null);
}

async function testService() {
  const db = new PGlite();
  try {
    await db.exec(migrationSql);
    const published = [];
    let limited = false;
    const sendJson = (res, statusCode, payload) => { res.writeHead(statusCode, {}); res.end(JSON.stringify(payload)); };
    const service = createXaeroRegionMapService({
      pool: poolFor(db),
      authenticate: async req => (req.headers.authorization === 'Bearer good' ? { id: 7, name: 'PC' } : null),
      enforceRateLimit: () => !limited,
      sendJson,
      sendError: (res, statusCode, message) => sendJson(res, statusCode, { error: message }),
      publish: (type, payload) => published.push({ type, payload })
    });
    const modUrl = (x, z, modified = DRAWN) => new URL(`http://localhost/api/area-explorer/mod/map/regions/${x}/${z}?server=Oldfrog.org&dimension=overworld&modified=${modified}`);
    const auth = { authorization: 'Bearer good' };
    const png = await regionPng();

    let res = recordingResponse();
    assert.equal(await service.handleModRequest(request('PUT', png), res, modUrl(-3, 2)), true);
    assert.equal(res.statusCode, 401, 'the mod needs its token');

    res = recordingResponse();
    await service.handleModRequest(request('PUT', png, auth), res, modUrl(-3, 2));
    assert.equal(res.statusCode, 200);
    assert.deepEqual(JSON.parse(res.body), { stored: true });

    res = recordingResponse();
    await service.handleModRequest(request('PUT', png, auth), res, modUrl(-3, 2, DRAWN - 1000));
    assert.deepEqual(JSON.parse(res.body), { stored: false, reason: 'up to date' }, 'an older drawing does not replace a newer one');

    res = recordingResponse();
    await service.handleModRequest(request('GET', null, auth), res, new URL('http://localhost/api/area-explorer/mod/map/regions?server=oldfrog.org&dimension=overworld'));
    assert.deepEqual(JSON.parse(res.body), { regions: [[-3, 2, DRAWN]] }, 'the mod learns what the site has');

    await assert.rejects(service.handleModRequest(request('PUT', Buffer.from('nope'), auth), recordingResponse(), modUrl(0, 0)), /PNG/);
    const small = await sharp({ create: { width: 64, height: 64, channels: 4, background: '#000' } }).png().toBuffer();
    await assert.rejects(service.handleModRequest(request('PUT', small, auth), recordingResponse(), modUrl(0, 0)), /512 x 512/);
    await assert.rejects(service.handleModRequest(request('PUT', png, auth), recordingResponse(), modUrl(0, 0, 5)), /modified/);
    // Only ±250k around 0, 0: region 488 reaches into it (to X 249,856), 489 doesn't
    await assert.rejects(service.handleModRequest(request('PUT', png, auth), recordingResponse(), modUrl(489, 0)), /within 250000 blocks/);
    await assert.rejects(service.handleModRequest(request('PUT', png, auth), recordingResponse(), modUrl(0, -490)), /within 250000 blocks/);
    assert.equal(tileInRange(0, 488), true);
    assert.equal(tileInRange(0, -489), true);
    assert.equal(tileInRange(0, -490), false);
    assert.equal(tileInRange(MAX_LEVEL, -1), true, 'the top level is four tiles');
    assert.equal(tileInRange(MAX_LEVEL, 1), false);

    // The whole pyramid above the region, a level at a time
    while (await service.processDirty({ settleMs: 0 }) || (await db.query('SELECT 1 FROM area_explorer_region_dirty')).rows.length) { /* keep going */ }
    const levels = (await db.query('SELECT level, x, z FROM area_explorer_region_tiles ORDER BY level')).rows;
    assert.equal(levels.length, MAX_LEVEL + 1, 'a tile on every level up to the top');
    assert.deepEqual(levels.slice(0, 3).map(row => [row.level, row.x, row.z]), [[0, -3, 2], [1, -2, 1], [2, -1, 0]]);

    // Saved again by Xaero with nothing new drawn: the date moves on, nothing is rewritten or rebuilt
    const before = (await db.query('SELECT level, updated_at FROM area_explorer_region_tiles ORDER BY level')).rows;
    res = recordingResponse();
    await service.handleModRequest(request('PUT', png, auth), res, modUrl(-3, 2, DRAWN + 500));
    assert.deepEqual(JSON.parse(res.body), { stored: false, reason: 'unchanged' });
    assert.equal((await db.query('SELECT COUNT(*)::int AS count FROM area_explorer_region_dirty')).rows[0].count, 0, 'nothing above it is dirtied');
    assert.deepEqual((await service.regionIndex({ server: 'oldfrog.org', dimension: 'overworld' })).regions, [[-3, 2, DRAWN + 500]], 'the mod is told the site has the new drawing');
    // A tile rebuilt to the same picture isn't written, and doesn't pass the rebuild up
    await db.query(`INSERT INTO area_explorer_region_dirty (server, dimension, level, x, z) VALUES ('oldfrog.org', 'overworld', 1, -2, 1)`);
    await service.processDirty({ settleMs: 0 });
    assert.equal((await db.query('SELECT COUNT(*)::int AS count FROM area_explorer_region_dirty')).rows[0].count, 0);
    assert.deepEqual((await db.query('SELECT level, updated_at FROM area_explorer_region_tiles ORDER BY level')).rows, before, 'no tile rewritten');
    // A maintenance pass can change encoded bytes while keeping every pixel.
    await db.query('UPDATE area_explorer_region_tiles SET data = $1 WHERE level = 0', [png]);
    res = recordingResponse();
    await service.handleModRequest(request('PUT', png, auth), res, modUrl(-3, 2, DRAWN + 750));
    assert.deepEqual(JSON.parse(res.body), { stored: false, reason: 'unchanged' });
    assert.equal((await db.query('SELECT COUNT(*)::int AS count FROM area_explorer_region_dirty')).rows[0].count, 0);
    assert.deepEqual(Buffer.from((await db.query('SELECT data FROM area_explorer_region_tiles WHERE level = 0')).rows[0].data), png, 'keep pixel-identical stored encoding');
    await db.query(`UPDATE area_explorer_region_tiles SET source_modified_at = to_timestamp(${DRAWN} / 1000.0) WHERE level = 0`);
    // Zoomed-out levels wait longer than the first: 5 s dirty is enough for level 1, not for level 5
    await db.query(`INSERT INTO area_explorer_region_dirty (server, dimension, level, x, z, dirty_at) VALUES
      ('oldfrog.org', 'overworld', 1, -2, 1, NOW() - INTERVAL '5 seconds'), ('oldfrog.org', 'overworld', 5, -1, 0, NOW() - INTERVAL '5 seconds')`);
    await service.processDirty();
    assert.deepEqual((await db.query('SELECT level FROM area_explorer_region_dirty')).rows, [{ level: 5 }]);
    await db.query('DELETE FROM area_explorer_region_dirty');

    // Explored: the top-left quarter drawn is 16 x 16 chunks, well inside ±30k
    const scope = { server: 'oldfrog.org', dimension: 'overworld' };
    res = recordingResponse();
    assert.equal(await service.handleRequest(request('GET'), res, new URL('http://localhost/api/area-explorer/map/explored?server=oldfrog.org&dimension=overworld')), true);
    assert.deepEqual(JSON.parse(res.body), {
      chunks: { 30000: 256, 50000: 256, 100000: 256, 150000: 256, 200000: 256, 250000: 256 },
      totals: { 30000: 3750 ** 2, 50000: 6250 ** 2, 100000: 12500 ** 2, 150000: 18750 ** 2, 200000: 25000 ** 2, 250000: 31250 ** 2 },
      pending: 0
    });
    // A region stored before masks were kept: left out, then worked out in the background
    await db.query('UPDATE area_explorer_region_tiles SET chunk_mask = NULL WHERE level = 0');
    const fresh = createXaeroRegionMapService({ pool: poolFor(db), authenticate: async () => null, enforceRateLimit: () => true, sendJson, sendError() {} });
    assert.deepEqual(await fresh.exploredChunks(scope), { chunks: { 30000: 0, 50000: 0, 100000: 0, 150000: 0, 200000: 0, 250000: 0 }, totals: { 30000: 3750 ** 2, 50000: 6250 ** 2, 100000: 12500 ** 2, 150000: 18750 ** 2, 200000: 25000 ** 2, 250000: 31250 ** 2 }, pending: 1 });
    assert.equal(await fresh.fillChunkMasks(), false, 'all done in one batch');
    assert.equal((await fresh.exploredChunks(scope)).chunks[30000], 256, 'the same chunks as from the upload');
    fresh.stop();

    const { regions, maxLevel } = await service.mapIndex({ server: 'oldfrog.org', dimension: 'overworld' });
    assert.deepEqual(regions, [-3, 2]);
    assert.equal(maxLevel, MAX_LEVEL);
    assert.deepEqual((await service.mapScopes()).scopes.map(scope => [scope.server, scope.dimension, scope.regions]), [['oldfrog.org', 'overworld', 1]]);
    assert.equal((await service.mapScopes()).scopes[0].night, false);

    // The night view: kept as a dimension of its own, listed as the overworld's night
    await service.putRegion({ server: 'oldfrog.org', dimension: 'overworld@night' }, -3, 2, DRAWN, await regionPng());
    const withNight = (await service.mapScopes()).scopes;
    assert.deepEqual(withNight.map(scope => [scope.dimension, scope.night]), [['overworld', true]], 'not a dimension of its own in the list');
    assert.deepEqual((await service.mapIndex({ server: 'oldfrog.org', dimension: 'overworld@night' })).regions, [-3, 2]);
    await db.query(`DELETE FROM area_explorer_region_tiles WHERE dimension = 'overworld@night'`);
    await db.query(`DELETE FROM area_explorer_region_dirty WHERE dimension = 'overworld@night'`);

    const tileUrl = new URL('http://localhost/api/area-explorer/map/tiles/1/-2/1.webp?server=oldfrog.org&dimension=overworld');
    res = recordingResponse();
    assert.equal(await service.handleRequest(request('GET'), res, tileUrl), true);
    assert.equal(res.statusCode, 200);
    assert.equal(res.headers['Content-Type'], 'image/webp');
    assert.match(res.headers['Cache-Control'], /no-cache/, 'the browser checks back: tiles change as the map is drawn');
    const etag = res.headers.ETag;
    res = recordingResponse();
    await service.handleRequest(request('GET', null, { 'if-none-match': etag }), res, tileUrl);
    assert.equal(res.statusCode, 304);
    res = recordingResponse();
    await service.handleRequest(request('GET'), res, new URL('http://localhost/api/area-explorer/map/tiles/0/50/50.webp?server=oldfrog.org&dimension=overworld'));
    assert.equal(res.statusCode, 404);
    res = recordingResponse();
    await service.handleRequest(request('GET'), res, new URL('http://localhost/api/area-explorer/map/tiles/2/130/0.webp?server=oldfrog.org&dimension=overworld'));
    assert.equal(res.statusCode, 404, 'a tile past the square is not even looked up');
    assert.match(res.headers['Cache-Control'], /max-age=86400/);

    service.flushPublish();
    const mapEvent = published.find(event => event.payload.mapTiles);
    assert.equal(mapEvent.type, 'area_explorer_updated');
    assert.deepEqual(mapEvent.payload.mapTiles.tiles[0], [0, -3, 2], 'open dashboards hear which tiles changed');

    // A fresh Xaero profile may send a blank region or draw only a few pixels of an existing one.
    res = recordingResponse();
    await service.handleModRequest(request('PUT', await regionPng({ fill: false }), auth), res, modUrl(-3, 2, DRAWN + 1000));
    assert.deepEqual(JSON.parse(res.body), { stored: false });
    assert.equal((await db.query('SELECT COUNT(*)::int AS count FROM area_explorer_region_dirty')).rows[0].count, 0);
    assert.equal((await db.query(`SELECT COUNT(*)::int AS count FROM area_explorer_region_tiles WHERE dimension = 'overworld'`)).rows[0].count, MAX_LEVEL + 1);
    assert.deepEqual((await service.regionIndex(scope)).regions, [[-3, 2, DRAWN]], 'a blank upload does not advance the drawing timestamp');

    const partial = Buffer.alloc(REGION_PX * REGION_PX * 4);
    const newColor = [180, 90, 30, 255];
    const newAreaOffset = 400 * 4;
    partial.set(newColor, 0);
    partial.set(newColor, newAreaOffset);
    const partialPng = await sharp(partial, { raw: { width: REGION_PX, height: REGION_PX, channels: 4 } }).png().toBuffer();
    res = recordingResponse();
    await service.handleModRequest(request('PUT', partialPng, auth), res, modUrl(-3, 2, DRAWN + 2000));
    assert.deepEqual(JSON.parse(res.body), { stored: true });
    const merged = (await db.query('SELECT data FROM area_explorer_region_tiles WHERE level = 0')).rows[0].data;
    const pixels = await sharp(Buffer.from(merged)).ensureAlpha().raw().toBuffer();
    assert.deepEqual([...pixels.subarray(0, 4)], newColor, 'newly drawn terrain updates overlapping pixels');
    assert.deepEqual([...pixels.subarray(4, 8)], [40, 140, 60, 255], 'prior terrain survives even within the same chunk');
    assert.deepEqual([...pixels.subarray(newAreaOffset, newAreaOffset + 4)], newColor, 'terrain from a newly explored chunk is added');
    assert.equal((await service.exploredChunks(scope)).chunks[30000], 257);
    while (await service.processDirty({ settleMs: 0 }) || (await db.query('SELECT 1 FROM area_explorer_region_dirty')).rows.length) { /* keep going */ }
    res = recordingResponse();
    await service.handleRequest(request('GET'), res, tileUrl);
    assert.notEqual(res.headers.ETag, etag, 'the zoomed-out tiles reflect the merged map');
    assert.deepEqual(await service.putRegion(scope, -3, 2, DRAWN + 3000, partialPng), { stored: false, reason: 'unchanged' });
    assert.equal((await db.query('SELECT COUNT(*)::int AS count FROM area_explorer_region_dirty')).rows[0].count, 0);

    service.stop();
  } finally {
    await db.close();
  }
}

async function testNoStorageLimit() {
  const db = new PGlite();
  const previousLimit = process.env.XAERO_MAP_MAX_BYTES;
  let service;
  try {
    await db.exec(migrationSql);
    // A legacy deployment setting must no longer restrict map growth.
    process.env.XAERO_MAP_MAX_BYTES = '1';
    const query = (sql, params) => {
      assert.doesNotMatch(sql, /SUM\s*\(octet_length/i, 'uploads must not scan total map storage');
      return db.query(sql, params);
    };
    service = createXaeroRegionMapService({ pool: poolFor({ query }) });
    service.stop(); // Rebuild explicitly instead of using the background timer.
    const scope = { server: 'unlimited', dimension: 'overworld' };
    const png = await regionPng();
    for (let x = 0; x < 6; x++) {
      assert.equal((await service.putRegion(scope, x, 0, DRAWN, png)).stored, true,
        'new regions are accepted regardless of accumulated map size');
    }
    while ((await db.query('SELECT 1 FROM area_explorer_region_dirty LIMIT 1')).rows.length) {
      await service.processDirty({ settleMs: 0 });
    }
    assert.equal((await service.putRegion(scope, 6, 0, DRAWN, png)).stored, true,
      'the rebuilt pyramid does not block new regions either');
    assert.equal((await service.regionIndex(scope)).regions.length, 7);
  } finally {
    if (previousLimit === undefined) delete process.env.XAERO_MAP_MAX_BYTES;
    else process.env.XAERO_MAP_MAX_BYTES = previousLimit;
    service?.stop();
    await db.close();
  }
}

async function testMapPropagationDeadline() {
  const db = new PGlite();
  let service;
  try {
    await db.exec(migrationSql);
    service = createXaeroRegionMapService({ pool: poolFor(db) });
    service.stop();
    const scope = { server: 'live', dimension: 'overworld' };
    const png = await regionPng();
    await service.putRegion(scope, 0, 0, DRAWN, png);
    await db.query("UPDATE area_explorer_region_dirty SET dirty_at = NOW() - INTERVAL '31 seconds'");
    const original = (await db.query('SELECT dirty_at FROM area_explorer_region_dirty')).rows[0].dirty_at;
    await service.putRegion(scope, 1, 0, DRAWN, png);
    assert.deepEqual((await db.query('SELECT dirty_at FROM area_explorer_region_dirty')).rows[0].dirty_at, original,
      'continuous uploads must not postpone the oldest pending change');
    // Another child has already queued the parent with a newer deadline.
    await db.query("INSERT INTO area_explorer_region_dirty (server, dimension, level, x, z) VALUES ('live', 'overworld', 2, 0, 0)");
    await service.processDirty();
    const parent = (await db.query('SELECT level, dirty_at FROM area_explorer_region_dirty')).rows;
    assert.deepEqual(parent, [{ level: 2, dirty_at: original }],
      'the parent inherits the earliest original change instead of restarting its wait');
    for (let i = 0; i < MAX_LEVEL; i++) await service.processDirty();
    assert.equal((await db.query('SELECT COUNT(*)::int AS count FROM area_explorer_region_dirty')).rows[0].count, 0,
      'a change older than 30 seconds is eligible at every zoom level without further settling delays');
    assert.equal((await db.query('SELECT COUNT(DISTINCT level)::int AS count FROM area_explorer_region_tiles')).rows[0].count, MAX_LEVEL + 1,
      'the fresh terrain reaches the whole-map overview');
  } finally {
    service?.stop();
    await db.close();
  }
}

function testWiring() {
  assert.match(serverSource, /url\.pathname\.startsWith\('\/api\/area-explorer\/mod\/'\)/, 'the mod routes skip the browser checks, like ingest');
  assert.ok(
    serverSource.indexOf("url.pathname.startsWith('/api/area-explorer/mod/')") < serverSource.indexOf('const origin = validateOrigin('),
    'before the origin and CSRF checks'
  );
  assert.match(serverSource, /getXaeroRegionMapService\(\)\.handleRequest\(req, res, url\)/);
  assert.match(serverSource, /if \(pool\) getXaeroRegionMapService\(\)\.start\(\);/);
  assert.match(appSource, /\/api\/area-explorer\/map\/tiles\/\$\{level\}\/\$\{x\}\/\$\{z\}\.webp/);
  assert.match(appSource, /drawXaeroRegionMap\(ctx, canvas, view, ratio\);/);
  assert.match(indexSource, /<span id="areaExplorerGrid"><\/span>\s+<span id="areaExplorerExplored"/, 'the explored share sits by the grid');
  assert.match(appSource, /\/api\/area-explorer\/map\/explored\?/);
  // The territory: ±30k up to ±250k around 0, 0 - from -30,000 to 30,000 each way - and no more,
  // stepped through with + and -, ±100k to begin with
  assert.match(appSource, /const AREA_EXPLORER_RADII = Object\.freeze\(\[30_000, 50_000, 100_000, 150_000, 200_000, 250_000\]\);/);
  assert.match(appSource, /const AREA_EXPLORER_DEFAULT_RADIUS = 100_000;/);
  assert.match(indexSource, /id="areaExplorerExtentIn"[^>]*>\+<\/button>\s+<span id="areaExplorerExtentLabel"[^>]*>±100k/);
  assert.match(indexSource, /id="areaExplorerExtentOut"[^>]*>&minus;<\/button>/);
  assert.match(appSource, /ae\.extent = 2 \* radius;/, 'the square is twice the radius a side');
  assert.equal(MAX_DISTANCE, 250_000, 'the site keeps no more than the largest territory');
  assert.match(appSource, /const half = areaExplorerState\(\)\.extent \/ 2;\s+const left = Math\.max\(-half/, 'tiles are only asked for inside the territory');
}

(async () => {
  testHelpers();
  testExploredCounts();
  await testParentShrinks();
  await testService();
  await testNoStorageLimit();
  await testMapPropagationDeadline();
  testWiring();
  console.log('xaero-region-map tests passed');
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
