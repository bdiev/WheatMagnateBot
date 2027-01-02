'use strict';

// Vandora's private scans, and the bots' map on its way to a PC's Xaero

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const zlib = require('node:zlib');
const { EventEmitter } = require('node:events');
const { PGlite } = require('@electric-sql/pglite');
const { Vec3 } = require('vec3');
const registry = require('prismarine-registry')('1.21.4');
const Chunk = require('prismarine-chunk')(registry);
const { createXaeroWriter, createXaeroMap } = require('../features/areaExplorer/xaero');
const { createAreaExplorer } = require('../features/areaExplorer');
const { createExplorerLink } = require('../features/areaExplorer/link');
const { CoveragePlanner } = require('../features/areaExplorer/planner');
const { createXaeroFilesService, mergeRecords, packRecords, readRecord, regionFile, regionZip, serverKey, unpackRecords } = require('../site/xaero-files');
const { createVandoraService, MAX_RADIUS } = require('../site/vandora');

const ID = '00000000-0000-4000-8000-000000000001';
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const state = name => registry.blocksByName[name].defaultState;

function chunkWith(blocks = []) {
  const chunk = new Chunk({ minY: -64, worldHeight: 384 });
  for (let x = 0; x < 16; x += 1) for (let z = 0; z < 16; z += 1) chunk.setBlockStateId(new Vec3(x, 63, z), state('grass_block'));
  for (const [x, y, z, name] of blocks) chunk.setBlockStateId(new Vec3(x, y, z), state(name));
  return chunk;
}

function pixelsOf(record) {
  const pixels = [];
  readRecord(record, pixel => pixels.push(pixel));
  return pixels;
}

function testRecords() {
  const writer = createXaeroWriter({ registry });
  const record = writer.encodeChunk(-1, 33, chunkWith([[0, 64, 0, 'stone'], [1, 64, 0, 'water'], [1, 65, 0, 'water'], [2, 64, 0, 'torch']]));
  assert.deepEqual([record[0], record[1]], [31, 1], 'where in its region');
  const pixels = pixelsOf(record);
  assert.equal(pixels.length, 256);
  assert.match(pixels[0].state.toString('latin1'), /minecraft:stone/);
  assert.equal(pixels[0].height, 64);
  const wet = pixels[16];
  assert.deepEqual([wet.state.length, wet.height, wet.top, wet.overlays.length], [0, 63, 65, 1], 'grass under one layer of water');
  assert.equal(wet.overlays[0].state, null);
  assert.deepEqual([pixels[32].height, pixels[32].overlays.length], [63, 0], 'a torch is looked through');
  assert.equal(writer.encodeChunk(0, 0, new Chunk({ minY: -64, worldHeight: 384 })), null, 'nothing of an empty chunk');

  const older = packRecords([writer.encodeChunk(0, 0, chunkWith()), writer.encodeChunk(1, 0, chunkWith())]);
  const newer = packRecords([writer.encodeChunk(1, 0, chunkWith([[0, 70, 0, 'stone']])), writer.encodeChunk(2, 0, chunkWith())]);
  const merged = unpackRecords(mergeRecords(older, newer));
  assert.deepEqual([...merged.keys()].sort((a, b) => a - b), [0, 32, 64]);
  assert.equal(pixelsOf(merged.get(32))[0].height, 70, 'the newer of the two');

  const file = regionFile(older);
  assert.deepEqual([file[0], file.readInt32BE(1), file[5]], [255, 6 << 16 | 8, 0], "Xaero's format, then the tiles of the first four by four");
  const zip = regionZip(older);
  assert.equal(zip.readUInt32LE(0), 0x04034b50);
  const start = 30 + zip.readUInt16LE(26) + zip.readUInt16LE(28);
  assert.deepEqual(zlib.inflateRawSync(zip.subarray(start, start + zip.readUInt32LE(18))), file);
}

async function testUnsentRegion() {
  const map = createXaeroMap({ registry });
  map.drawChunk(0, 0, chunkWith());
  await assert.rejects(map.flush(async () => { throw new Error('database away'); }, { force: true }));
  map.drawChunk(1, 0, chunkWith());
  const sent = [];
  await map.flush(async (x, z, packed) => { sent.push([x, z, unpackRecords(packed).size]); }, { force: true });
  assert.deepEqual(sent, [[0, 0, 2]], 'what could not be sent goes with the next');
}

async function database() {
  const db = new PGlite();
  const folder = path.join(__dirname, '..', 'site', 'migrations');
  await db.exec(`CREATE TABLE bot_accounts (id UUID PRIMARY KEY, role TEXT);
    CREATE TABLE site_users (id BIGSERIAL PRIMARY KEY, role TEXT, username TEXT);
    INSERT INTO bot_accounts VALUES ('${ID}', 'general');`);
  for (const file of fs.readdirSync(folder).filter(name => /area_explorer|vandora/.test(name)).sort()) {
    await db.exec(fs.readFileSync(path.join(folder, file), 'utf8').replace(/CONCURRENTLY/g, ''));
  }
  let turn = Promise.resolve();
  const locked = work => { const mine = turn.then(work); turn = mine.catch(() => {}); return mine; };
  const query = async (sql, params) => { const result = await db.query(sql, params); return { ...result, rowCount: result.affectedRows || result.rows.length }; };
  return {
    query: (sql, params) => locked(() => query(sql, params)),
    connect: () => new Promise(resolve => { void locked(() => new Promise(release => { resolve({ query, release }); })); }),
    end: () => db.close()
  };
}

async function testFilesForPcs(pool) {
  const answers = [];
  const files = createXaeroFilesService({
    pool, authenticate: async req => ({ good: { id: 1, private_map: false }, allowed: { id: 2, private_map: true } }[req.token] || null), enforceRateLimit: () => true,
    sendJson: (res, status, body) => answers.push([status, body]), sendError: (res, status) => answers.push([status])
  });
  const writer = createXaeroWriter({ registry });
  await files.putChunks('oldfag.org', 'overworld', 0, -1, packRecords([writer.encodeChunk(0, -1, chunkWith())]));
  await files.putChunks('play.oldfag.org:25565', 'overworld', 0, -1, packRecords([writer.encodeChunk(1, -1, chunkWith())]));
  const ask = async (pathname, { token = 'good', method = 'GET' } = {}) => {
    const res = { writeHead: (status, headers) => answers.push([status, headers]), end: body => answers.at(-1).push(body) };
    assert.equal(await files.handleModRequest({ method, token }, res, new URL(`http://site${pathname}`)), true);
    return answers.at(-1);
  };
  const regions = '/api/area-explorer/mod/share/regions';
  assert.equal((await ask(`${regions}?server=oldfrog.org`, { token: 'bad' }))[0], 401);
  const [, list] = await ask(`${regions}?server=oldfrog.org`);
  assert.deepEqual(list.regions.map(row => row.slice(0, 3)), [['overworld', 0, -1]], 'one server, by whichever name the PC joins it');
  assert.deepEqual((await ask(`${regions}?server=other.org`))[1].regions, []);
  const [status, headers, zip] = await ask(`${regions}/overworld/0/-1?server=oldfrog.org`);
  assert.deepEqual([status, headers['Content-Type'], zip.readUInt32LE(0)], [200, 'application/zip', 0x04034b50]);
  // Vandora's own go only to a PC that was picked for them
  const privately = { table: 'vandora_xaero_regions' };
  await files.putChunks('oldfag.org', 'overworld', 0, -1, packRecords([writer.encodeChunk(2, -1, chunkWith())]), privately);
  await files.putChunks('oldfag.org', 'overworld', 50, 60, packRecords([writer.encodeChunk(1600, 1920, chunkWith())]), privately);
  assert.deepEqual((await ask(`${regions}?server=oldfrog.org`))[1], list, 'nothing of it for the others');
  assert.equal((await ask(`${regions}/overworld/50/60?server=oldfrog.org`))[0], 404);
  const both = (await ask(`${regions}?server=oldfrog.org`, { token: 'allowed' }))[1].regions;
  assert.deepEqual(both.map(row => row.slice(1, 3).join()).sort(), ['0,-1', '50,60']);
  assert.ok(both.find(row => row[1] === 0)[3] > list.regions[0][3], 'a region of both is newer than what a PC has of the one');
  assert.equal((await ask(`${regions}/overworld/50/60?server=oldfrog.org`, { token: 'allowed' }))[0], 200);
  assert.ok((await ask(`${regions}/overworld/0/-1?server=oldfrog.org`, { token: 'allowed' }))[2].length > zip.length, 'the chunks of both in one file');
  assert.equal((await ask(`${regions}/overworld/9/9?server=oldfrog.org`))[0], 404);
  assert.equal((await ask(`${regions}?server=oldfrog.org`, { method: 'POST' }))[0], 405);
  assert.equal(await files.handleModRequest({}, {}, new URL('http://site/api/area-explorer/mod/commands')), false);
  await files.prune({ now: Date.now() + 40 * 86_400_000 });
  assert.deepEqual(await files.listRegions('oldfag.org'), []);
  assert.deepEqual([serverKey('Play.OldFrog.org:25565'), serverKey('127.0.0.1:25599'), serverKey('a.b.net:7')], ['oldfag.org', '127.0.0.1:25599', 'b.net:7']);
}

/** A bot that is only there to be looked at: its elytra opens at once. */
function botAt(position, { onGround }) {
  const bot = new EventEmitter();
  const elytra = { name: 'elytra', maxDurability: 432, durabilityUsed: 0 };
  Object.assign(bot, {
    registry, health: 20, food: 20, players: {}, entities: {}, player: { ping: 0 }, game: { minY: -64, height: 384, dimension: 'overworld', serverViewDistance: 8 },
    world: { getColumn: () => null, getColumns: () => [] }, blockAt: () => null, waitForChunksToLoad: async () => {}, setSettings() {},
    inventory: { slots: { 6: elytra }, items: () => [] }, getEquipmentDestSlot: () => 6, setControlState() {}, clearControlStates() {},
    entity: { id: 1, position, velocity: new Vec3(0, 0, 0), onGround, yaw: 0, pitch: 0, effects: {} }
  });
  bot._client = Object.assign(new EventEmitter(), { write() {} });
  return bot;
}

async function testPrivateScan(pool) {
  const logs = [];
  const vandora = createVandoraService({
    pool, accounts: async () => [{ id: ID, username: 'Scout', isDefault: true, host: 'oldfag.org', port: 25565 }],
    readBody: async req => req.body, sendJson: (res, status, body) => { res.body = body; }, sendJsonCompressed: (req, res, status, body) => { res.body = body; },
    recordSystemLog: async entry => { logs.push(JSON.stringify(entry)); }
  });
  const look = () => vandora.getState(new URL('http://site/api/vandora'));
  const admin = { username: 'admin' };
  for (const body of [{ x: 1, z: 1, radius: 5 }, { x: 1, z: 1, radius: MAX_RADIUS + 1 }, { x: null, z: 1, radius: 50 }, { x: 1.5, z: 1, radius: 50 }, { x: 3e7, z: 1, radius: 50 }]) {
    await assert.rejects(vandora.startScan(admin, body), { statusCode: 400 });
  }
  await assert.rejects(vandora.startScan(admin, { accountId: 'x', x: 1, z: 1, radius: 50 }), { statusCode: 404 });
  // A rectangle marked on the map, to the chunk
  const marked = { minCX: -10, minCZ: 4, maxCX: 9, maxCZ: 4 };
  await vandora.startScan(admin, { area: marked });
  const asked = (await look()).scan;
  assert.deepEqual([asked.area, asked.marked, asked.x, asked.z, asked.radius], [marked, true, 0, 72, 160]);
  assert.deepEqual((await createExplorerLink({ pool, accountId: ID }).vandora.scanRequest()).area, marked);
  for (const area of [{ ...marked, maxCX: -11 }, { ...marked, maxCX: 1300 }, { ...marked, minCZ: null }, { ...marked, maxCZ: 2e7 }]) {
    await assert.rejects(vandora.startScan(admin, { area }), { statusCode: 400 });
  }

  await vandora.startScan(admin, { x: 777_000, z: -777_000, radius: 64 });
  assert.deepEqual([(await look()).scan.marked, (await look()).scan.area.minCX], [false, 48558]);
  assert.deepEqual(await vandora.cancelScan(null), { cancelled: true });
  assert.equal((await look()).scan.state, 'stopped');

  await vandora.startScan(admin, { x: 777_000, z: -777_000, radius: 64 });
  const link = createExplorerLink({ pool, accountId: ID, name: () => 'Scout', onError: error => { throw error; } });
  let entered = 0;
  const explorer = createAreaExplorer({
    account: () => ({ username: 'Scout', host: 'oldfag.org', port: 25565 }), link,
    log: message => logs.push(message), isEnabled: () => true, enterGame: async () => { entered += 1; }
  });
  await explorer.ready;
  await explorer._scan({ force: false });
  await wait(20);
  assert.equal(entered, 1, 'it joins the server for the scan');
  const status = explorer.getStatus();
  assert.deepEqual([status.phase, status.private, status.area, status.percent], ['PRIVATE', true, null, null]);
  await explorer._scan({ force: true });
  await explorer._report({ force: true });
  assert.equal((await look()).scan.state, 'running');
  assert.equal((await vandora.cancelScan(null)).cancelled, false, 'one under way is stopped by the bot');
  const shown = (await pool.query('SELECT phase, area, x, z, percent FROM area_explorer_status')).rows[0];
  assert.deepEqual([shown.area, shown.x, shown.z, shown.percent], [null, null, null, null], 'to members the bot is idle');
  assert.ok(['IDLE', 'MENU'].includes(shown.phase));
  for (const table of ['area_explorer_finds', 'area_explorer_events', 'area_explorer_relay']) {
    assert.ok(!JSON.stringify((await pool.query(`SELECT * FROM ${table}`)).rows).includes('77'), `nothing of it in ${table}`);
  }

  explorer.stop();
  await wait(50);
  await explorer._scan({ force: true });
  assert.equal((await look()).scan.state, 'stopped');
  explorer.dispose();

  await link.vandora.putFinds('oldfag.org', 'overworld', [{ kind: 'SIGN', x: 777_001, y: 70, z: -777_001, name: 'Oak Sign', details: 'Secret', foundAt: new Date().toISOString() }]);
  const state = await look();
  assert.deepEqual(state.finds.map(find => [find.kind, find.details]), [['SIGN', 'Secret']]);
  assert.equal((await pool.query('SELECT COUNT(*)::int AS n FROM area_explorer_finds')).rows[0].n, 0);
  assert.ok(!logs.join('\n').includes('777'), 'no log names the place');
  // Which PCs get it into their Xaero
  await pool.query("INSERT INTO area_explorer_tokens (name, token_hash, token_hint) VALUES ('My PC', 'h', 'x')");
  const [pc, ...others] = (await look()).pcs;
  assert.deepEqual([pc.name, pc.on, others.length], ['My PC', false, 0], 'off until picked, and no bots among them');
  await vandora.setPc(admin, { id: pc.id, on: true });
  assert.equal((await look()).pcs[0].on, true);
  await assert.rejects(vandora.setPc(admin, { id: '999', on: true }), { statusCode: 404 });
  await assert.rejects(vandora.setPc(admin, { id: pc.id, on: 'yes' }), { statusCode: 400 });
  const writer = createXaeroWriter({ registry });
  await link.vandora.putXaero('oldfag.org', 'overworld', 3, 3, packRecords([writer.encodeChunk(96, 96, chunkWith())]));
  const kept = async table => (await pool.query(`SELECT COUNT(*)::int AS n FROM ${table}`)).rows[0].n;
  assert.deepEqual([await kept('vandora_xaero_regions'), await kept('area_explorer_xaero_regions')], [3, 0], 'with the two from before, and apart from the public ones');
  await vandora.erase(admin, ID);
  assert.equal(await kept('vandora_xaero_regions'), 0);
  assert.deepEqual((await look()).finds, []);
  vandora.map.stop();
}

/** Off the server in the air with the last of the area seen: back there, it goes home first. */
async function testFinishedInTheAir() {
  const area = { minCX: 0, minCZ: 0, maxCX: 3, maxCZ: 3 };
  const planner = new CoveragePlanner(area);
  for (let x = 0; x < 4; x += 1) for (let z = 0; z < 4; z += 1) planner.markKnown(x, z);
  const cells = zlib.deflateSync(planner.cells).toString('base64');
  const saved = { commandId: null, kind: 'EXPLORE', server: 'oldfag.org', dimension: 'overworld', area, cells, known: 16, home: { x: 500, y: 64, z: 500 }, leaveAfter: false, ending: null, troubles: 0 };
  const said = [];
  const rig = async (run, options) => {
    const link = { loadRun: async () => run, saveRun: async () => {}, report: async () => ({}), flushMap: async () => {}, knownChunks: async () => {}, baseInfo: async () => ({ highest: 0, near: false }) };
    const explorer = createAreaExplorer({ account: () => ({ username: 'Scout', host: 'oldfag.org', port: 25565 }), link, log: line => said.push(line), ...options });
    await explorer.ready;
    return explorer;
  };
  const flew = await rig({ ...saved, startedFlying: true });
  const bot = botAt(new Vec3(40, 300, 40), { onGround: false });
  flew.attachBot(bot);
  flew.onSpawn(bot);
  await wait(1_900);
  let status = flew.getStatus();
  assert.deepEqual([status.enabled, status.running, status.phase], [true, true, 'HOME'], 'not left to fall');
  flew.control('configure', { maxSpeed: 45, leaveAfter: true });
  assert.throws(() => flew.control('configure', { maxSpeed: 500 }), /speed/);
  assert.throws(() => flew.control('section', { section: 0, action: 'fly' }), /on its way home/);
  assert.throws(() => flew.control('constructor'), /Unsupported/);
  // Cut off by the server: its own words are kept
  bot.emit('kicked', { type: 'compound', value: { translate: { type: 'string', value: 'multiplayer.disconnect.flying' } } });
  bot.emit('end', 'socketClosed');
  flew.detachBot();
  assert.ok(said.some(line => /Connection lost after \d+ s, at \d+ blocks\/s: Flying is not enabled on this server/.test(line)), said.join('\n'));
  flew.attachBot(bot);
  flew.onSpawn(bot);
  await wait(1_900);
  assert.equal(flew._run().drops.count, 1);
  bot.emit('end', 'disconnect.quitting');
  flew.detachBot();
  assert.equal(flew._run().drops.count, 1, 'leaving by itself is not one');
  flew.dispose();

  const fresh = await rig({ ...saved, home: null, startedFlying: false });
  const standing = botAt(new Vec3(40, 64, 40), { onGround: true });
  fresh.attachBot(standing);
  fresh.onSpawn(standing);
  await wait(1_900);
  status = fresh.getStatus();
  assert.deepEqual([status.enabled, status.running], [false, false], 'nothing to fly for: done where it stands');
  fresh.dispose();

  // Stopped while it is off the server: the run waits for it up there
  const off = await rig({ ...saved, startedFlying: true });
  off.stop();
  await wait(20);
  assert.equal(off.getStatus().enabled, true);
  off.dispose();
  const gone = await rig({ ...saved, startedFlying: true }, { isEnabled: () => false });
  gone.stop();
  await wait(20);
  assert.equal(gone.getStatus().enabled, false);
  gone.dispose();
}

/** The page draws itself whatever the scan is at: none yet, sent, flying with and without sections, over. */
function testPage() {
  const nodes = new Map();
  const node = id => {
    if (!nodes.has(id)) nodes.set(id, { dataset: {}, style: {}, innerHTML: '', textContent: '', value: '', hidden: false, setAttribute() {} });
    return nodes.get(id);
  };
  const context = vm.createContext({
    $: node, $$: () => [], document: { activeElement: null }, state: {}, localStorage: {}, requestAnimationFrame: () => 1,
    escapeHtml: String, formatNumber: String, formatDurationMs: String, areaExplorerFoundAgo: () => 'now', areaExplorerFindIcon: () => ({ src: '', fallback: '' })
  });
  for (const file of ['map-mover.js', 'vandora.js']) vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'site', 'public', file), 'utf8'), context);
  context.drawVandoraSoon = () => {};
  const find = { id: '1', kind: 'BASE', name: 'Base', details: '', x: 1, y: 64, z: 1, count: 1, foundAt: new Date().toISOString() };
  const show = scan => {
    context.shown = { accounts: [], accountId: 'a', finds: [find], tiles: [], scan };
    vm.runInContext('vandora.data = shown; renderVandora()', context);
    assert.match(node('#vandoraFinds').innerHTML, /data-vandora-find="1"/, scan ? `${scan.state} ${scan.progress.phase}` : 'no scan');
  };
  const scanOf = (state, progress = {}) => ({ area: { minCX: -7, minCZ: -7, maxCX: 6, maxCZ: 6 }, marked: false, id: '1', state, message: '', x: 0, z: 0, radius: 100, requestedAt: new Date().toISOString(), updatedAt: new Date().toISOString(), progress });
  const flight = { worn: 3, changed: 0, blocks: 900, seconds: 20, speed: 40, health: 20, food: 20, leaveAfter: false, chunks: { done: 1, total: 4, skipped: 0 }, elytra: { on: 400, spares: 0, left: 400 } };
  const sections = { cells: 'an', size: 64, cols: 2, rows: 1, count: 2, done: 0, deferred: 0, skipped: 0, originX: 0, originZ: 0 };
  show(null);
  for (const state of ['requested', 'rejected', 'stopped', 'completed', 'running']) show(scanOf(state));
  show(scanOf('completed', { percent: 100, flight }));
  for (const phase of ['SCAN', 'SWEEP', 'CLEANUP', 'HOME']) for (const split of [null, sections]) show(scanOf('running', { phase, online: true, x: 0, z: 0, percent: 10, flight, sections: split }));
  vm.runInContext('vandora.section = 1', context);
  show(scanOf('running', { phase: 'SWEEP', online: true, x: 0, z: 0, flight, sections }));
  assert.equal(node('#vandoraSection').hidden, false);
  show(scanOf('completed', { flight }));
  assert.equal(node('#vandoraSection').hidden, true, 'a picked section goes with the run');
}

(async () => {
  testRecords();
  testPage();
  await testUnsentRegion();
  const pool = await database();
  await testFilesForPcs(pool);
  await testPrivateScan(pool);
  await pool.end();
  await testFinishedInTheAir();
  console.log('vandora tests passed');
  process.exit(0);
})().catch(error => { console.error(error); process.exit(1); });
