'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { PGlite } = require('@electric-sql/pglite');
const { Vec3 } = require('vec3');
const registry = require('prismarine-registry')('1.21.4');
const Chunk = require('prismarine-chunk')(registry);
const { createElytraFlight } = require('../features/elytraFlight');
const { CoveragePlanner, MAX_TRIES } = require('../features/areaExplorer/planner');
const { createFinds, bannerDesign, textOf, ITEMS } = require('../features/areaExplorer/finds');
const { createMap } = require('../features/areaExplorer/map');
const { createBiomeBorders, seedOf } = require('../features/areaExplorer/biome-borders');
const { createExplorerLink } = require('../features/areaExplorer/link');
const { createAreaExplorer } = require('../features/areaExplorer');
const { createModulesForBot } = require('../site/accounts/module-registry');
const { createAreaExplorerService } = require('../site/area-explorer');

const state = name => registry.blocksByName[name].defaultState;
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

// ---------- Flight: against the server's own rules for the elytra

/** A flat world with its ground at y 64, a wall where asked, and a server that counts the wear. */
function flightRig({ wallX = null, loaded = () => true, lag = false } = {}) {
  const column = cx => ({
    getBlockStateId: ({ x, y }) => (y < 64 || (wallX !== null && cx * 16 + x === wallX && y < 200) ? state('stone') : 0)
  });
  const bot = new EventEmitter();
  const server = { gliding: false, ticks: 0, damage: 0, hardest: 0, queue: [], y: 64 };
  const elytra = { name: 'elytra', maxDurability: 432, get durabilityUsed() { return server.damage; } };
  Object.assign(bot, {
    registry, game: { minY: -64, height: 384 }, player: { ping: 0 }, entities: {},
    world: { getColumn: (cx, cz) => (loaded(cx, cz) ? column(cx) : null) },
    inventory: { slots: { 6: elytra }, items: () => [] }, getEquipmentDestSlot: () => 6,
    entity: { id: 1, position: new Vec3(0.5, 64, 0.5), velocity: new Vec3(0, 0, 0), onGround: true, yaw: 0, pitch: 0, effects: {} },
    setControlState: (name, on) => { if (name === 'jump' && on && bot.entity.onGround) { bot.entity.onGround = false; bot.entity.velocity.y = 0.42; } }
  });
  bot._client = new EventEmitter();
  bot._client.write = name => { if (name === 'entity_action') server.queue.push('toggle'); };
  let n = 0;
  const tell = () => bot._client.emit('entity_metadata', { entityId: 1, metadata: [{ key: 0, value: server.gliding ? 0x80 : 0 }] });
  function step() {
    n += 1;
    const { entity } = bot;
    if (!server.gliding && !entity.onGround) {
      entity.position.y = Math.max(64, entity.position.y + entity.velocity.y);
      entity.velocity.y -= 0.08;
      if (entity.position.y === 64) entity.onGround = true;
    }
    bot.emit('physicsTick');
    // A lagging server takes the packets of three ticks at once
    if (lag && n % 3) return;
    const was = server.gliding;
    for (; server.queue.length; server.queue.shift()) server.gliding = !server.gliding && !entity.onGround;
    if (entity.onGround) { server.hardest = Math.max(server.hardest, server.y - entity.position.y); server.gliding = false; }
    server.y = entity.position.y;
    for (let i = 0; i < (lag ? 3 : 1); i += 1) {
      server.ticks = server.gliding ? server.ticks + 1 : 0;
      if (server.ticks && server.ticks % 20 === 0) server.damage += 1;
    }
    if (was !== server.gliding) tell();
  }
  return { bot, server, step };
}

function testFlight() {
  const realNow = Date.now;
  let clock = realNow();
  Date.now = () => clock;
  const fly = (rig, ticks, until = () => false) => {
    let i = 0;
    for (; i < ticks && !until(); i += 1) { clock += 50; if (i % 20 === 0) rig.bot._client.emit('update_time', {}); rig.step(); }
    return i;
  };
  try {
    const rig = flightRig();
    const flight = createElytraFlight(rig.bot);
    const at = rig.bot.entity.position;
    let wish = { climb: 1 };
    flight.start(() => wish);
    assert.ok(fly(rig, 2000, () => at.y >= 322) < 400, 'takes off by itself and climbs over the build limit');
    wish = { x: 1, z: 0, climb: 0 };
    const from = at.x;
    fly(rig, 20 * 60 * 5);
    assert.ok((at.x - from) / 300 > 70, `five minutes at full speed, was ${(at.x - from) / 300}`);
    assert.equal(rig.server.damage, 0, 'the elytra does not wear at all');
    assert.ok(Math.abs(at.y - 322) < 2, 'level flight keeps its height');
    wish = { climb: -1 };
    fly(rig, 2000, () => !flight.isFlying());
    assert.equal(at.y, 64, 'lands on the ground');
    assert.ok(rig.server.hardest <= 0.5, `and softly: the last tick went down ${rig.server.hardest}`);
    assert.ok(rig.server.damage <= 2);
    fly(rig, 60);
    assert.equal(flight.isFlying(), false, 'and stays there');
    flight.dispose();

    const wall = flightRig({ wallX: 300 });
    const second = createElytraFlight(wall.bot);
    wish = { climb: 1 };
    second.start(() => wish);
    fly(wall, 400, () => wall.bot.entity.position.y > 120);
    wish = { x: 1, z: 0, climb: 0 };
    fly(wall, 600);
    assert.ok(wall.bot.entity.position.x < 299 && wall.bot.entity.position.x > 290, `stops in front of a wall, was ${wall.bot.entity.position.x}`);
    second.dispose();

    const edge = flightRig({ loaded: cx => cx < 30 });
    const third = createElytraFlight(edge.bot);
    wish = { climb: 1 };
    third.start(() => wish);
    fly(edge, 2000, () => edge.bot.entity.position.y >= 322);
    wish = { x: 1, z: 0, climb: 0 };
    fly(edge, 600);
    assert.ok(edge.bot.entity.position.x < 480, 'never flies into a chunk it does not have');
    third.dispose();

    const lagging = flightRig({ lag: true });
    const fourth = createElytraFlight(lagging.bot);
    wish = { climb: 1 };
    fourth.start(() => wish);
    fly(lagging, 2000, () => lagging.bot.entity.position.y >= 322);
    wish = { x: 1, z: 0, climb: 0 };
    fly(lagging, 20 * 60);
    const worn = lagging.server.damage;
    fly(lagging, 20 * 60 * 2);
    assert.ok(lagging.server.damage - worn <= 30, `a lagging server wears it far slower than a plain glide (120), was ${lagging.server.damage - worn}`);
    fourth.dispose();

    const pulled = flightRig();
    const notes = [];
    const fifth = createElytraFlight(pulled.bot, { onSetback: info => notes.push(info) });
    wish = { climb: 1 };
    fifth.start(() => wish);
    fly(pulled, 2000, () => pulled.bot.entity.position.y >= 322);
    wish = { x: 1, z: 0, climb: 0 };
    fly(pulled, 100);
    pulled.bot.entity.position.x -= 30;
    const back = pulled.bot.entity.position.x;
    pulled.bot.emit('forcedMove');
    fly(pulled, 5);
    assert.equal(pulled.bot.entity.position.x, back, 'pulled back, it holds still for a moment');
    assert.equal(notes.length, 1);
    fly(pulled, 100);
    assert.ok(pulled.bot.entity.position.x > back + 100 && fifth.getStats().speedLimit < 78.3, 'then goes on, a little slower');
    fifth.dispose();
  } finally { Date.now = realNow; }
}

// ---------- Planner

function testPlanner() {
  for (const [cols, rows, withheld] of [[50, 30, 0], [7, 90, 0], [1, 1, 0], [64, 64, 0.1]]) {
    const planner = new CoveragePlanner({ minCX: -20, minCZ: 5, maxCX: -21 + cols, maxCZ: 4 + rows });
    const dead = new Set();
    let seed = 7;
    const random = () => (seed = seed * 16807 % 2147483647) / 2147483647;
    if (withheld) { dead.add('0,10'); dead.add('3,40'); }
    let at = { cx: 0, cz: 0 };
    let legs = 0;
    for (let leg; (leg = planner.next(at.cx, at.cz, 5)); legs += 1) {
      assert.ok(legs < 200, 'the plan comes to an end');
      const steps = Math.max(Math.abs(leg.end.cx - leg.start.cx), Math.abs(leg.end.cz - leg.start.cz));
      for (let i = 0; i <= steps; i += 1) {
        const cx = leg.start.cx + Math.sign(leg.end.cx - leg.start.cx) * i;
        const cz = leg.start.cz + Math.sign(leg.end.cz - leg.start.cz) * i;
        for (let dx = -5; dx <= 5; dx += 1) for (let dz = -5; dz <= 5; dz += 1) {
          if (!dead.has(`${cx + dx},${cz + dz}`) && (planner.pass > 0 || random() >= withheld / 5)) planner.mark(cx + dx, cz + dz);
        }
      }
      planner.finish(leg);
      at = leg.end;
    }
    assert.equal(planner.finished, true);
    assert.equal(planner.skipped, dead.size, 'only chunks that never load are given up on');
    assert.equal(planner.done, cols * rows - dead.size);
  }

  // Sections: each is finished before the one beside it
  const big = new CoveragePlanner({ minCX: 10, minCZ: 10, maxCX: 209, maxCZ: 149 });
  const plan = big.split(300, 0, 7);
  assert.deepEqual([plan.size, big.across, big.down], [15, 14, 10], 'a section is as wide as a strip');
  const huge = new CoveragePlanner({ minCX: 0, minCZ: 0, maxCX: 1999, maxCZ: 99 });
  huge.split(0, 0, 7);
  assert.ok(huge.across <= 45 && huge.across >= 30, 'a huge area gets bigger ones, not ever more');
  // One laid out before sections had the width of a strip goes on as it was
  big.useSections({ size: 60, flipX: true, flipZ: false, current: -1 });
  const visited = [];
  let bot = { cx: 300, cz: 0 };
  let restarted = null;
  const never = (cx, cz) => cx === 190 && cz === 20;
  for (let plannerNow = big, leg; (leg = plannerNow.next(bot.cx, bot.cz, 7));) {
    const { current } = plannerNow.sections;
    if (visited.at(-1) !== current) visited.push(current);
    if (visited.length === 3 && !restarted) {
      restarted = plannerNow = new CoveragePlanner(big, big.cells);
      plannerNow.useSections(JSON.parse(JSON.stringify(big.sections)));
      assert.equal(plannerNow.sectionState().cells[current], 'a', 'a restart goes on in the same section');
    }
    const steps = Math.max(Math.abs(leg.end.cx - leg.start.cx), Math.abs(leg.end.cz - leg.start.cz));
    for (let i = 0; i <= steps; i += 1) {
      const cx = leg.start.cx + Math.sign(leg.end.cx - leg.start.cx) * i;
      const cz = leg.start.cz + Math.sign(leg.end.cz - leg.start.cz) * i;
      // As the server sends them: round, one wider than the sides of a strip
      for (let dx = -8; dx <= 8; dx += 1) for (let dz = -8; dz <= 8; dz += 1) {
        if (Math.hypot(Math.max(0, Math.abs(dx) - 1), Math.max(0, Math.abs(dz) - 1)) < 8 && !never(cx + dx, cz + dz)) plannerNow.mark(cx + dx, cz + dz);
      }
    }
    plannerNow.finish(leg);
    bot = leg.end;
  }
  assert.deepEqual(visited, [2, 5, 4, 1, 0, 3, 2], 'from the corner it comes to, always on to a neighbour; what would not load is tried again at the end');
  assert.deepEqual([restarted.finished, restarted.skipped], [true, 1]);
  // A server that holds some back: no section is left before all of it is there
  const slow = new CoveragePlanner({ minCX: 0, minCZ: 0, maxCX: 89, maxCZ: 89 });
  slow.split(0, 0, 7);
  const held = new Map();
  let here = { cx: 0, cz: 0 };
  let before = -1;
  for (let leg; (leg = slow.next(here.cx, here.cz, 7));) {
    const { current } = slow.sections;
    if (before >= 0 && current !== before) assert.equal(slow.sectionState().cells[before], 'c', 'done before the next is begun');
    before = current;
    for (let cx = Math.min(leg.start.cx, leg.end.cx); cx <= Math.max(leg.start.cx, leg.end.cx); cx += 1) {
      for (let cz = Math.min(leg.start.cz, leg.end.cz); cz <= Math.max(leg.start.cz, leg.end.cz); cz += 1) {
        for (let dx = -7; dx <= 7; dx += 1) for (let dz = -7; dz <= 7; dz += 1) {
          const x = cx + dx;
          const z = cz + dz;
          // Every seventh comes only on the fourth flight past
          if ((x * 31 + z * 17) % 7 || leg.retry >= 3) slow.mark(x, z); else held.set(`${x},${z}`, true);
        }
      }
    }
    slow.finish(leg);
    here = leg.end;
  }
  assert.ok(held.size > 500);
  assert.deepEqual([slow.finished, slow.skipped], [true, 0]);

  // The way: not much longer than the chunks take at the least, the way home included
  for (const [side, most] of [[125, 1.45], [300, 1.25]]) {
    const wide = new CoveragePlanner({ minCX: 0, minCZ: 0, maxCX: side - 1, maxCZ: side - 1 });
    wide.split(0, 0, 9);
    let place = { cx: 0, cz: 0 };
    let flown = 0;
    const go = to => {
      const length = Math.hypot(to.cx - place.cx, to.cz - place.cz);
      for (let i = 0; i <= length; i += 1) {
        const cx = Math.round(place.cx + (to.cx - place.cx) * i / (length || 1));
        const cz = Math.round(place.cz + (to.cz - place.cz) * i / (length || 1));
        for (let dx = -9; dx <= 9; dx += 1) for (let dz = -9; dz <= 9; dz += 1) {
          if (Math.hypot(Math.max(0, Math.abs(dx) - 2), Math.max(0, Math.abs(dz) - 2)) < 8) wide.mark(cx + dx, cz + dz);
        }
      }
      flown += length;
      place = to;
    };
    for (let leg; (leg = wide.next(place.cx, place.cz, 9));) { go(leg.start); go(leg.end); wide.finish(leg); }
    go({ cx: 0, cz: 0 });
    assert.deepEqual([wide.finished, wide.skipped], [true, 0]);
    assert.ok(flown < side * side / 19 * most, `${side} chunks wide: ${Math.round(flown)} flown, ${Math.round(side * side / 19)} at the least`);
  }

  assert.equal(new CoveragePlanner({ minCX: 0, minCZ: 0, maxCX: 40, maxCZ: 40 }).sectionCount, 1, 'a small area is one');

  // Sections picked on the site
  const picked = new CoveragePlanner({ minCX: 0, minCZ: 0, maxCX: 119, maxCZ: 119 });
  picked.useSections({ size: 60, flipX: false, flipZ: false, current: -1 });
  picked.next(0, 0, 7);
  picked.flyTo(3);
  assert.ok(picked.next(0, 0, 7).start.cx >= 60, 'on to the one picked');
  picked.passOver(1);
  assert.equal(picked.sectionState().cells, 'osna');
  assert.equal(picked.percent, 25, 'nothing is left to do in one passed over');
  picked.flyTo(1);
  assert.equal(picked.sectionState().cells[1], 'a', 'and it can be taken up after all');
  for (let cx = 0; cx < 60; cx += 1) for (let cz = 0; cz < 60; cz += 1) picked.mark(cx, cz);
  assert.equal(picked.sectionState().cells[0], 'c');
  picked.flyTo(0);
  assert.deepEqual([picked.sectionState().cells[0], picked.done], ['a', 0], 'a finished one is flown anew');

  const planner = new CoveragePlanner({ minCX: 0, minCZ: 0, maxCX: 99, maxCZ: 9 });
  for (let cx = 0; cx < 60; cx += 1) for (let cz = 0; cz < 10; cz += 1) planner.markKnown(cx, cz);
  assert.equal(planner.percent, 0, 'what the map had is not counted as flown');
  const leg = planner.next(0, 0, 4);
  assert.ok(leg.start.cx >= 60, 'and is not flown over');
  assert.equal(MAX_TRIES, 5);

  const grid = planner.coverage();
  assert.equal(Buffer.from(grid.bits, 'base64').length, Math.ceil(grid.cols * grid.rows / 8));
  assert.equal(Buffer.from(grid.bits, 'base64')[0], 0xff);
  const again = new CoveragePlanner({ minCX: 0, minCZ: 0, maxCX: 99, maxCZ: 9 }, planner.cells);
  assert.equal(again.done, 600, 'a saved run goes on from where it was');
}

// ---------- Finds and map

function chunkWith(blocks, entities = {}) {
  const chunk = new Chunk({ minY: -64, worldHeight: 384 });
  for (let x = 0; x < 16; x += 1) for (let z = 0; z < 16; z += 1) chunk.setBlockStateId(new Vec3(x, 63, z), state('grass_block'));
  for (const [x, y, z, name] of blocks) chunk.setBlockStateId(new Vec3(x, y, z), state(name));
  for (const [key, tag] of Object.entries(entities)) chunk.blockEntities[key] = tag;
  return chunk;
}
const nbt = value => (Array.isArray(value) ? { type: 'list', value: { type: 'string', value } }
  : typeof value === 'object' ? { type: 'compound', value: Object.fromEntries(Object.entries(value).map(([k, v]) => [k, nbt(v)])) } : { type: 'string', value });

async function testFinds() {
  const found = [];
  let clock = 1_000_000;
  const bot = { registry, entities: {}, players: {}, entity: {}, blockAt: () => ({ name: 'air' }) };
  const finds = createFinds({ bot, dimension: 'overworld', emit: find => found.push(find), baseInfo: async () => ({ highest: 41, near: false }), now: () => clock });
  finds.scanChunk(2, -1, chunkWith([[1, 64, 1, 'oak_sign'], [3, 64, 3, 'ender_chest'], [4, 64, 3, 'white_shulker_box'], [9, 64, 9, 'oak_sign']], {
    '1,64,1': nbt({ front_text: { messages: ['"Hello"', '{"text":"wor","extra":["ld"]}', '""', '""'] }, back_text: { messages: ['""', '""', '""', '""'] } }),
    '9,64,9': nbt({ front_text: { messages: ['"<----"', '"---->"', '""', '""'] } })
  }));
  const sign = found.find(find => find.kind === 'SIGN');
  assert.deepEqual([sign.name, sign.details, sign.x, sign.y, sign.z], ['Oak Sign', 'Hello\nworld', 33, 64, -15]);
  assert.equal(found.filter(find => find.kind === 'SIGN').length, 1, "an igloo's sign is not a find");
  assert.equal(found.find(find => find.kind === 'MARKER').name, 'Placed Shulker Box');
  await finds.confirmBases();
  assert.ok(!found.some(find => find.kind === 'BASE'), 'a base has to hold up for a while');
  clock += 11_000;
  await finds.confirmBases();
  const base = found.find(find => find.kind === 'BASE');
  assert.equal(base.name, 'Base #42');
  assert.match(base.details, /^score 18: ender chest, shulker box$/);

  const item = (name, components = []) => ({ id: 5, uuid: name, name: 'item', position: new Vec3(40, 70, 2), getDroppedItem: () => ({ type: registry.itemsByName[name].id, name, displayName: registry.itemsByName[name].displayName, count: 1, components }) });
  bot.entities = {
    1: item('dirt'),
    2: item('diamond_sword', [{ type: 'enchantments', data: { enchantments: [{ id: registry.enchantmentsByName.sharpness.id, level: 5 }] } }, { type: 'custom_name', data: { type: 'string', value: 'Bob' } }, { type: 'damage', data: 100 }]),
    3: item('chest', [{ type: 'container', data: { contents: [{ itemCount: 2, itemId: registry.itemsByName.elytra.id }] } }])
  };
  finds.scanEntities();
  finds.scanEntities();
  const items = found.filter(find => find.kind === 'ITEM');
  assert.deepEqual(items.map(find => [find.name, find.label, find.details]), [['Diamond Sword', 'Bob', 'Sharpness V, 94%'], ['Chest', '', 'Elytra ×2']]);
  assert.ok(ITEMS.test('netherite_ingot') && !ITEMS.test('diamond_ore'));

  const wolf = { name: 'wolf', uuid: 'w', position: new Vec3(1, 70, 1), metadata: [] };
  const keys = registry.entitiesByName.wolf.metadataKeys;
  wolf.metadata[keys.indexOf('custom_name')] = nbt('Rex');
  wolf.metadata[keys.indexOf('flags')] = 5;
  bot.entities = { 1: wolf };
  finds.scanEntities();
  const pet = found.at(-1);
  assert.deepEqual([pet.name, pet.label, pet.details], ['Named Dog', 'Rex', 'tamed, owner unknown, sitting']);

  assert.equal(bannerDesign('magenta_wall_banner', { patterns: [{ pattern: 'minecraft:triangle_top', color: 'black' }, { pattern: 'minecraft:triangle_bottom', color: 'black' }] }), null, "an End City's");
  assert.equal(bannerDesign('red_banner', { patterns: [{ pattern: 'minecraft:creeper', color: 'black' }] }), 'Red Banner: black creeper');
  assert.equal(textOf('{"text":"§aHi"}'), 'Hi');
}

async function testMap() {
  const map = createMap({ registry, dimension: 'overworld' });
  map.drawChunk(-1, 0, chunkWith([[6, 64, 5, 'stone'], [2, 64, 2, 'torch'], [3, 64, 3, 'red_wool']]));
  const sent = [];
  await map.flush(async (dimension, x, z, png) => { sent.push([dimension, x, z, png.length > 100]); });
  assert.deepEqual(sent, [['overworld', -1, 0, true], ['overworld@night', -1, 0, true]]);
  const region = map.regions.get('-1,0');
  const pixels = map.pixels(region);
  const at = (x, z) => [...pixels.subarray((z * 512 + 496 + x) * 4, (z * 512 + 496 + x) * 4 + 4)];
  assert.ok(at(3, 3)[0] > at(3, 3)[1] * 2, 'red wool is red');
  assert.deepEqual(at(2, 2), at(7, 7), 'a torch is looked through');
  assert.ok(at(1, 8)[1] > at(1, 8)[2], 'grass is green');
  const grove = createMap({ registry, dimension: 'overworld' });
  grove.drawChunk(0, 0, chunkWith([[4, 64, 4, 'pink_petals']]));
  const petal = grove.pixels(grove.regions.get('0,0')).subarray((4 * 512 + 4) * 4);
  assert.ok(petal[0] > petal[2] && petal[2] > petal[1], `cherry petals are pink, were ${[...petal.subarray(0, 3)]}`);
  assert.ok(at(6, 6)[1] < at(9, 9)[1], 'the ground behind a block is in its shade');
  assert.equal(pixels[3], 0, 'the rest is left undrawn');
  // The bottom is seen through water, darker the deeper it is, as in Xaero
  const pool = [];
  for (let x = 2; x < 6; x += 1) for (let z = 2; z < 6; z += 1) pool.push([x, 63, z, x < 4 ? 'sand' : 'black_concrete'], [x, 64, z, 'water']);
  for (let x = 8; x < 12; x += 1) for (let z = 2; z < 6; z += 1) { pool.push([x, 55, z, 'sand']); for (let y = 56; y <= 64; y += 1) pool.push([x, y, z, 'water']); }
  const sea = createMap({ registry, dimension: 'overworld' });
  sea.drawChunk(0, 0, chunkWith(pool));
  const seen = sea.pixels(sea.regions.get('0,0'));
  const red = (x, z) => seen[(z * 512 + x) * 4];
  assert.ok(red(3, 4) > red(5, 4) + 20 && red(3, 4) > red(10, 4) + 10 && red(10, 4) > 30, [red(3, 4), red(5, 4), red(10, 4)].join());
  const night = map.pixels(region, true);
  assert.ok(night[(8 * 512 + 497) * 4 + 1] < at(1, 8)[1] / 2);

  map.drawChunk(-1, 0, chunkWith([]));
  await assert.rejects(map.flush(async () => { throw new Error('database away'); }));
  assert.equal(region.dirty, true, 'what could not be sent is sent later');
}

function testBiomeBorders() {
  assert.equal(seedOf({ worldState: { hashedSeed: [68390500, -1] } }), (68390500n << 32n) | 0xffffffffn);
  assert.equal(seedOf({ hashedSeed: -5n }), -5n);
  assert.equal(seedOf({}), null);
  const biomeAt = createBiomeBorders(293737985876514017n);
  assert.equal(biomeAt(9, 64, 9, () => 7), 7);
  const row = z => Array.from({ length: 16 }, (_, x) => biomeAt(x, 64, z, qx => (qx < 2 ? 0 : 1))).join('');
  const rows = Array.from({ length: 64 }, (_, z) => row(z));
  assert.ok(rows.every(line => /^0{5,}1{3,}$/.test(line)), 'a border stays near its place');
  assert.ok(new Set(rows).size > 1, 'and is uneven');
}

// ---------- The link and a command, on a real database

async function database() {
  const db = new PGlite();
  const folder = path.join(__dirname, '..', 'site', 'migrations');
  await db.exec(`CREATE TABLE bot_accounts (id UUID PRIMARY KEY, role TEXT);
    CREATE TABLE site_users (id BIGSERIAL PRIMARY KEY, role TEXT, username TEXT);
    INSERT INTO bot_accounts VALUES ('00000000-0000-4000-8000-000000000001', 'general');`);
  const files = fs.readdirSync(folder).filter(file => /area_explorer/.test(file)).sort();
  for (const file of files) await db.exec(fs.readFileSync(path.join(folder, file), 'utf8').replace(/CONCURRENTLY/g, ''));
  let turn = Promise.resolve();
  const locked = work => { const mine = turn.then(work); turn = mine.catch(() => {}); return mine; };
  const query = async (sql, params) => { const result = await db.query(sql, params); return { ...result, rowCount: result.affectedRows || result.rows.length }; };
  return {
    query: (sql, params) => locked(() => query(sql, params)),
    connect: () => new Promise(resolve => { void locked(() => new Promise(release => { resolve({ query, release }); })); }),
    end: () => db.close()
  };
}

async function testLinkAndCommands() {
  const pool = await database();
  const ID = '00000000-0000-4000-8000-000000000001';
  await pool.query(`UPDATE bot_accounts SET role = 'area_explorer'`);
  const link = createExplorerLink({ pool, accountId: ID, name: () => 'Scout', onError: error => { throw error; } });
  const entered = [];
  const logs = [];
  const explorer = createAreaExplorer({
    account: () => ({ username: 'Scout', host: 'oldfrog.org', port: 25565 }), link,
    log: message => logs.push(message), isEnabled: () => false, enterGame: async () => { entered.push(1); }
  });
  await explorer._report();
  await explorer._report();
  const tokens = (await pool.query('SELECT id, name, account_id FROM area_explorer_tokens')).rows;
  assert.equal(tokens.length, 1, 'the bot makes itself one token, and keeps it');
  assert.equal(tokens[0].name, 'Scout');
  const status = (await pool.query('SELECT phase, server, percent, eta_seconds FROM area_explorer_status')).rows[0];
  assert.deepEqual([status.phase, status.server, status.percent, status.eta_seconds], ['MENU', 'oldfrog.org', null, null], 'out of the game it is ready for a command');

  const published = [];
  const site = createAreaExplorerService({ pool, publish: (type, payload) => published.push(payload) });
  const start = await site.relayBotUpdates(null);
  const send = (kind, server = 'oldfrog.org') => site.createCommand({ username: 'admin' }, { kind, tokenId: String(tokens[0].id), server, dimension: 'overworld', minX: 0, minZ: 0, maxX: 319, maxZ: 159 });
  await send('EXPLORE', 'otherserver.net');
  await explorer._report();
  await explorer._report();
  let command = (await pool.query('SELECT state, state_reason FROM area_explorer_commands ORDER BY id DESC LIMIT 1')).rows[0];
  assert.equal(command.state, 'rejected');
  assert.match(command.state_reason, /plays on oldfrog\.org/);

  await send('EXPLORE');
  await explorer._report();
  await explorer._report();
  command = (await pool.query('SELECT state FROM area_explorer_commands ORDER BY id DESC LIMIT 1')).rows[0];
  assert.equal(command.state, 'accepted');
  assert.equal(entered.length, 1, 'a command brings the bot into the game');
  assert.equal(explorer.getStatus().enabled, true);
  await wait(20);
  const last = await site.relayBotUpdates(start);
  assert.ok(Number(last) > Number(start) && published.some(payload => payload.events?.some(event => event.type === 'start')), 'open dashboards hear of it');

  await link.flush();
  const later = createExplorerLink({ pool, accountId: ID });
  assert.deepEqual((await later.loadRun()).area, { minCX: 0, minCZ: 0, maxCX: 19, maxCZ: 9 }, 'a redeploy finds the run');

  explorer.stop();
  await wait(50);
  await link.flush();
  assert.equal(explorer.getStatus().enabled, false);
  assert.equal((await later.loadRun()).area, undefined);
  explorer.dispose();

  const map = createMap({ registry, dimension: 'the_end' });
  map.drawChunk(3, 2, chunkWith([]));
  await map.flush((dimension, x, z, png) => link.putRegion('oldfrog.org', dimension, x, z, png));
  const known = [];
  await link.knownChunks('oldfrog.org', 'the_end', { minCX: 0, minCZ: 0, maxCX: 40, maxCZ: 40 }, (cx, cz) => known.push([cx, cz]));
  assert.deepEqual(known, [[3, 2]], 'chunks on the map are skipped');
  assert.deepEqual(await link.baseInfo('oldfrog.org', 'overworld', 0, 0, 100), { highest: 0, near: false });
  await pool.end();
}

/** The database is away when the process starts: the run is not lost for it. */
async function testSlowDatabase() {
  let asked = 0;
  const changes = [];
  const area = { minCX: 0, minCZ: 0, maxCX: 9, maxCZ: 9 };
  const explorer = createAreaExplorer({
    account: () => ({ username: 'Scout', host: 'oldfrog.org', port: 25565 }), onChange: status => changes.push(status.enabled),
    link: {
      loadRun: async () => { asked += 1; if (asked < 2) throw new Error('starting up'); return { area, kind: 'RESCAN', server: 'oldfrog.org', dimension: 'overworld', startedFlying: true }; },
      saveRun() {}, report: async () => ({})
    }
  });
  await explorer.ready;
  assert.deepEqual([asked, explorer.getStatus().area, changes], [2, area, [true]]);
  explorer.dispose();
}

function testModules() {
  const context = role => ({ accountId: 'area-explorer-test', username: 'Scout', isPrimary: false, account: { id: 'area-explorer-test', role, enabled: true }, emit() {}, getStatus: () => ({}) });
  const link = { loadRun: async () => null, saveRun() {}, report: async () => ({}) };
  const stub = () => ({ configure() {}, getStatus: () => ({}), attachBot() {}, suspend() {} });
  const options = { dataRoot: path.join(require('node:os').tmpdir(), 'wm-area-explorer'), obsidianFarmFactory: stub, areaExplorerLink: link };
  const modules = createModulesForBot(context('area_explorer'), options);
  assert.equal(typeof modules.areaExplorer?.onSpawn, 'function');
  modules.areaExplorer.dispose();
  assert.equal(createModulesForBot(context('general'), options).areaExplorer, undefined, 'only for the role');
}

(async () => {
  testFlight();
  testPlanner();
  await testFinds();
  await testMap();
  testBiomeBorders();
  testModules();
  await testSlowDatabase();
  await testLinkAndCommands();
  console.log('area explorer bot tests passed');
  process.exit(0);
})().catch(error => { console.error(error); process.exit(1); });
