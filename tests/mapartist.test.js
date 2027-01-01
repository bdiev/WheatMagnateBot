'use strict';

const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Vec3 } = require('vec3');
const { createMapartist, mapIdOf, nameOf } = require('../features/mapartist');
const { createMapartistStorage, loadMapartistStates } = require('../features/mapartist/storage');
const plan = require('../features/mapartist/plan');
const { aimAtWater, readPlatform } = require('../features/mapartist/platform');

const registry = require('minecraft-data')('1.21.4');
const stateFile = path.join(os.tmpdir(), `mapartist-test-${process.pid}.json`);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// ---------- Plan
{
  const seen = new Set(plan.PATCHES.flatMap(patch => patch.cells));
  assert.equal(seen.size, plan.CELLS, 'the patches cover every cell once');
  assert.equal(plan.PATCHES.reduce((sum, patch) => sum + patch.cells.length, 0), plan.CELLS);
  assert.deepEqual(plan.mapArea({ x: 63, y: 70, z: -65 }, { x: -64, y: 70, z: -192 }), { minX: -64, minZ: -192, y: 70 });
  assert.throws(() => plan.mapArea({ x: 0, y: 70, z: 0 }, { x: 127, y: 70, z: 127 }), /exactly one map/, 'an area off the map grid is refused');
  assert.throws(() => plan.mapArea({ x: -64, y: 70, z: -64 }, { x: 63, y: 71, z: 63 }), /same height/);
  assert.deepEqual([...plan.planCarpets([0, 0, 1], 1)], [[0, 2]], 'a colour without a free slot ends the trip');
  assert.equal(plan.planCarpets(new Array(200).fill(3), 2).get(3), 128);
  assert.equal(plan.planCarpets(new Array(200).fill(3), 2, new Map([[3, { count: 10, stacks: 1 }]])).get(3), 74, 'carried stacks take slots too');
}

// ---------- Time left
{
  const times = [{ build: 90, rest: 50_000 }, { build: 110, rest: 70_000 }];
  assert.equal(plan.timeLeft([], [100]), null, 'nobody knows before the first map');
  assert.equal(plan.timeLeft(times, [1000, 1000]), 2 * (100_000 + 60_000));
  assert.equal(plan.timeLeft(times, [1000, 500], { placed: 0.5 }), 50_000 + 60_000 + 50_000 + 60_000);
  assert.equal(plan.timeLeft(times, [1000], { placed: 1, rested: 20_000 }), 40_000);
  assert.equal(plan.timeLeft(times, [1000], { placed: 1, rested: 90_000 }), 0);
}

// ---------- Names
{
  assert.equal(plan.mapName('Daniel in the Lions’ Den', 1, 20), 'Daniel in the Lions’ Den #1');
  const long = 'The Coronation of the Emperor Napoleon and the Empress Josephine';
  const names = [1, 20, 240].map(number => plan.mapName(long, number, 240));
  assert.deepEqual(names, ['#1', '#20', '#240'].map(number => `The Coronation of the Emperor Napoleon and th ${number}`));
  assert.ok(names.every(name => name.length <= 50));
  assert.equal(plan.mapName(`${'a'.repeat(46)}😀`, 3, 9), `${'a'.repeat(46)} #3`, 'no half of an emoji');
  assert.equal(plan.mapName(' §aRed\n', 2, 3), 'aRed #2');
  const named = data => ({ componentMap: new Map([['custom_name', { data }]]) });
  for (const data of ['"Den #1"', '{"text":"Den","extra":[" #1"]}', { type: 'string', value: 'Den #1' },
    { type: 'compound', value: { text: { type: 'string', value: 'Den #1' } } }]) assert.equal(nameOf(named(data)), 'Den #1');
  assert.equal(nameOf({ componentMap: new Map() }), null);
}

// ---------- A server with one platform
const MIN = { x: -64, z: -64 };
const Y = 70;
const POINTS = {
  dropPoint: { x: -78, y: 71, z: 40 },
  carpetsA: { x: -70, y: 71, z: 0 }, carpetsB: { x: -70, y: 71, z: 4 }, mapChest: { x: -70, y: 71, z: 8 },
  paneChest: { x: -70, y: 71, z: 12 }, table: { x: -70, y: 71, z: 16 }, outputChest: { x: -70, y: 71, z: 20 }, anvil: { x: -70, y: 71, z: -20 }
};
const key = pos => `${pos.x},${pos.y},${pos.z}`;
const block = name => registry.blocksByName[name];
const stack = (name, count, extra = {}) => ({ name, count, type: registry.itemsByName[name].id, ...extra });
const mapItem = id => stack('filled_map', 1, { componentMap: new Map([['map_id', { type: 'map_id', data: id }]]) });

function createServer() {
  const cells = new Int32Array(plan.CELLS).fill(block('air').defaultState);
  const containers = new Map(Object.entries(POINTS).filter(([name]) => name !== 'dropPoint').map(([, pos]) => [key(pos), new Array(54).fill(null)]));
  const server = {
    cells, containers, labels: new Map(), entities: {}, thrown: [], lapsAfterOpening: [], inventory: new Array(46).fill(null), water: false, waterWorks: true, opens: 0,
    anvil: 'anvil', level: 0, renames: 0, nextMap: 100, placed: 0, dispenserMenus: 0, refuse: 0, washLeaves: 0, lag: 3
  };
  server.isDispenser = index => index % 128 % 14 === 0 && Math.floor(index / 128) % 16 === 0;
  server.toggleWater = () => {
    server.opens += 1;
    if (!server.waterWorks) return;
    server.water = !server.water;
    const on = server.water;
    setTimeout(() => {
      for (let index = 0; index < plan.CELLS; index += 1) {
        if (on && index < server.washLeaves) continue;
        if (on) cells[index] = block('water').defaultState;
        else if (cells[index] === block('water').defaultState) cells[index] = block('air').defaultState;
      }
    }, 10);
  };
  return server;
}

function connect(server) {
  const bot = new EventEmitter();
  const position = new Vec3(-68.5, 71, 0.5);
  const items = () => server.inventory.slice(9, 45).filter(Boolean);
  const put = item => {
    // The game fills up what is there first
    for (const own of items()) {
      if (plan.carpetColor(item.name) < 0 || own.name !== item.name) continue;
      const moved = Math.min(64 - own.count, item.count);
      own.count += moved;
      item.count -= moved;
      if (!item.count) return;
    }
    const slot = [...Array(9).keys()].map(i => i + 36).concat([...Array(27).keys()].map(i => i + 9)).find(i => !server.inventory[i]);
    server.inventory[slot] = Object.assign(item, { slot });
  };
  const indexOf = pos => {
    const [x, z] = [pos.x - MIN.x, pos.z - MIN.z];
    return x >= 0 && x < 128 && z >= 0 && z < 128 ? z * 128 + x : -1;
  };
  const stateAt = pos => {
    if (pos.y === Y && indexOf(pos) >= 0) return server.cells[indexOf(pos)];
    const here = key(pos);
    let name = 'air';
    if (here === key(POINTS.table)) name = 'cartography_table';
    else if (here === key(POINTS.anvil)) name = server.anvil;
    else if (here === key(POINTS.outputChest)) name = 'trapped_chest';
    else if (server.containers.has(here)) name = 'chest';
    else if (server.labels.has(here)) name = server.labels.get(here);
    else if ([-80, -81].includes(pos.x) && pos.y === 69) name = 'water';
    return block(name).defaultState;
  };
  // The server's own idea of it: a 1.21.4 one goes by entity_action only
  let sneaking = false;
  const controls = { sneak: false };
  let look = null;
  const stale = new Map();
  let before = [];
  Object.assign(bot, {
    registry, entities: server.entities, experience: { get level() { return server.level; } },
    async tossStack(item) {
      assert.equal(key(position.floored()), key(POINTS.dropPoint), 'leftovers are thrown from the drop point');
      server.thrown.push(item.name);
      server.inventory[item.slot] = null;
    },
    entity: { position, eyeHeight: 1.62 }, quickBarSlot: 0, usingHeldItem: false, currentWindow: null,
    inventory: {
      slots: server.inventory, inventoryStart: 9, emptySlotCount: () => 36 - items().length,
      items: () => items().map(item => (stale.get(item.slot)?.now === item ? stale.get(item.slot).shown : item)),
      updateSlot(slot, item) {
        assert.equal(mapIdOf(item), mapIdOf(server.inventory[slot]));
        stale.delete(slot);
      }
    },
    supportFeature: name => registry.supportFeature(name),
    getControlState: name => name === 'sneak' && controls.sneak,
    world: { getColumnAt: pos => Math.max(Math.abs(pos.x - position.x), Math.abs(pos.z - position.z)) <= (server.view || Infinity) ? {} : null, getBlockStateId: stateAt },
    blockAt(pos) {
      let name = 'air';
      if (key(pos) === key(POINTS.table)) name = 'cartography_table';
      else if (key(pos) === key(POINTS.anvil)) name = server.anvil;
      else if (key(pos) === key(POINTS.outputChest)) name = 'trapped_chest';
      else if (server.containers.has(key(pos))) name = 'chest';
      else if (server.plate === key(pos)) name = 'stone_pressure_plate';
      else if (pos.y === Y - 1) name = indexOf(pos) >= 0 && server.isDispenser(indexOf(pos)) ? 'dispenser' : 'obsidian';
      else if (pos.y === Y && indexOf(pos) >= 0) name = registry.blocksByStateId[stateAt(pos)].name;
      return { name, position: pos, boundingBox: name === 'air' ? 'empty' : 'block' };
    },
    async lookAt(point) { look = point.minus(position.offset(0, 1.62, 0)).unit(); },
    waitForTicks: ticks => new Promise(resolve => (ticks > 0 ? setImmediate(resolve) : resolve())),
    setControlState(name, value) { controls[name] = value; },
    clearControlStates() {},
    swingArm() {},
    setQuickBarSlot(slot) { bot.quickBarSlot = slot; },
    async equip(item) {
      const target = 36 + bot.quickBarSlot;
      const other = server.inventory[target];
      const from = item.slot;
      server.inventory[target] = Object.assign(item, { slot: target });
      if (from !== target) server.inventory[from] = other && Object.assign(other, { slot: from });
    },
    async dig(target) {
      server.broken = (server.broken || 0) + 1;
      server.cells[indexOf(target.position)] = block('air').defaultState;
    },
    activateItem() {
      bot.usingHeldItem = true;
      const held = bot.heldItem;
      assert.equal(held.name, 'map');
      assert.ok(indexOf(new Vec3(Math.floor(position.x), Y, Math.floor(position.z))) >= 0, 'an empty map is used inside the area');
      if (--held.count === 0) server.inventory[held.slot] = null;
      const id = server.nextMap++;
      setTimeout(() => put(mapItem(id)), 5);
    },
    closeWindow() {
      bot.currentWindow = null;
      server.closeWindow?.();
      server.closeWindow = null;
      // Mineflayer does not tell two maps apart: a slot with another map than
      // before the window keeps showing the old one
      server.inventory.forEach((item, slot) => {
        const old = before[slot];
        if (item && old && item !== old && mapIdOf(item) !== null && mapIdOf(old) !== null && mapIdOf(old) !== mapIdOf(item)) stale.set(slot, { now: item, shown: old });
      });
    },
    async clickWindow(slot, button, mode) {
      if (mode === 2) {
        const target = 36 + button;
        const [a, b] = [server.inventory[slot], server.inventory[target]];
        server.inventory[slot] = b && Object.assign(b, { slot });
        server.inventory[target] = a && Object.assign(a, { slot: target });
        return;
      }
      assert.equal(mode, 1);
      server.shift(slot);
    }
  });
  Object.defineProperty(bot, 'heldItem', { get: () => server.inventory[36 + bot.quickBarSlot] });

  function open(pos) {
    const here = key(pos);
    const isAnvil = here === key(POINTS.anvil);
    const isTable = here === key(POINTS.table) || isAnvil;
    const store = isTable ? [null, null, null] : server.containers.get(here);
    const size = store.length;
    if (here === key(POINTS.outputChest)) {
      server.toggleWater();
      server.lapsAfterOpening.push(new Set());
    }
    const window = { inventoryStart: size, inventoryEnd: size + 36, slots: [] };
    const sync = () => {
      window.slots = [...store, ...server.inventory.slice(9, 45)];
      window.slots.forEach((item, slot) => { if (item) window.slots[slot] = Object.assign(Object.create(Object.getPrototypeOf(item)), item, { slot }); });
    };
    server.shift = slot => {
      const own = slot >= size;
      const item = own ? server.inventory[slot - size + 9] : store[slot];
      if (!item) return;
      if (own) {
        const target = isTable ? (item.name === 'filled_map' ? 0 : 1) : store.findIndex(other => !other);
        if (target < 0 || store[target]) return;
        store[target] = item;
        server.inventory[slot - size + 9] = null;
      } else {
        if (items().length >= 36) return;
        if (isAnvil && slot === 2) {
          if (server.level < 1) return;
          server.level -= 1;
          server.renames += 1;
          store[0] = store[2] = null;
          put(item);
          sync();
          return;
        }
        store[slot] = null;
        put(isTable && slot === 2 ? mapItem(server.nextMap++) : item);
        if (isTable && slot === 2) { store[0] = null; if (--store[1].count === 0) store[1] = null; }
      }
      if (isAnvil) store[2] = null;
      else if (isTable) store[2] = store[0] && store[1] ? { ...store[0] } : null;
      sync();
    };
    server.rename = name => {
      assert.ok(isAnvil && store[0] && name.length <= 50);
      if (nameOf(store[0]) === name) return;
      const id = mapIdOf(store[0]);
      store[2] = mapItem(id);
      store[2].componentMap.set('custom_name', { type: 'custom_name', data: JSON.stringify(name) });
      setTimeout(sync, 2);
    };
    server.closeWindow = () => { if (isTable) for (const item of store.slice(0, 2)) if (item) put(item); };
    sync();
    before = [...server.inventory];
    bot.currentWindow = window;
    bot.emit('windowOpen', window);
  }

  server.pickUp = put;
  bot._client = new EventEmitter();
  bot._client.write = (name, packet) => {
    if (name === 'entity_action') { sneaking = packet.actionId === 'start_sneaking'; return; }
    if (name === 'name_item') { server.rename(packet.name); return; }
    assert.equal(name, 'block_place');
    const pos = packet.location;
    if (server.containers.has(key(pos))) { setTimeout(() => open(pos), 2); return; }
    // A click counts only where the player really looks
    const eye = position.offset(0, sneaking ? 1.27 : 1.62, 0);
    const aim = pos.offset(packet.cursorX, packet.cursorY, packet.cursorZ).minus(eye).unit();
    assert.ok(aim.distanceTo(look) < 0.001, `the bot looks at what it clicks at ${key(pos)}`);
    let index = indexOf(pos);
    const onSide = pos.y === Y;
    if (onSide) {
      assert.ok(plan.carpetColor(registry.blocksByStateId[server.cells[index]].name) >= 0, 'a side click needs a carpet');
      index += { 2: -128, 3: 128, 4: -1, 5: 1 }[packet.direction];
      server.sideClicks = (server.sideClicks || 0) + 1;
    } else assert.ok(index >= 0 && pos.y === Y - 1 && packet.direction === 1, `a click on the floor of the area, not ${key(pos)}`);
    if (!onSide && index === server.stubborn) return;
    if (!onSide && server.isDispenser(index) && !sneaking) { server.dispenserMenus += 1; return; }
    const held = bot.heldItem;
    const color = plan.carpetColor(held?.name);
    setTimeout(() => {
      if (color < 0 || index === server.refusedCell || server.refuse-- > 0 || server.cells[index] !== block('air').defaultState || held.count < 1) return;
      assert.ok(Math.hypot(pos.x + 0.5 - position.x, pos.z + 0.5 - position.z) < 5, 'only cells in reach are clicked');
      assert.ok(Math.abs(pos.x + 0.5 - position.x) >= 0.8 || Math.abs(pos.z + 0.5 - position.z) >= 0.8, 'never under the bot itself');
      server.cells[index] = block(held.name).defaultState;
      if (--held.count === 0) server.inventory[held.slot] = null;
      server.placed += 1;
      server.onPlaced?.();
    }, server.lag);
  };
  // The map in hand shows what lies around, as the game draws it
  server.sendMap = () => {
    const id = bot.heldItem?.componentMap?.get('map_id')?.data;
    if (id === undefined) return;
    const data = Buffer.alloc(plan.CELLS);
    for (let index = 0; index < plan.CELLS; index += 1) {
      const color = plan.carpetColor(registry.blocksByStateId[server.cells[index]].name);
      data[index] = (color < 0 ? 29 : plan.MAP_BASE_COLORS[color]) * 4 + 1;
    }
    bot._client.emit('map', { itemDamage: id, columns: 128, rows: 128, x: 0, y: 0, data });
  };
  return bot;
}

const walks = [];
function navigatorOf(server) {
  const move = (bot, x, y, z) => {
    bot.entity.position.x = x + 0.5;
    bot.entity.position.y = y;
    bot.entity.position.z = z + 0.5;
    walks.push([x, z]);
    server.onMove?.(x, z);
    server.sendMap();
    if ([-66, 65].includes(x) && [-66, 65].includes(z)) server.lapsAfterOpening.at(-1)?.add(`${x} ${z}`);
    for (const [id, entity] of Object.entries(server.entities)) {
      if (Math.hypot(entity.position.x - x, entity.position.z - z) > 2) continue;
      delete server.entities[id];
      server.pickUp(entity.getDroppedItem());
    }
  };
  return {
    async near(bot, pos) { move(bot, pos.x, pos.y, pos.z); },
    async nearXZ(bot, pos) { move(bot, pos.x, Y + 1, pos.z); },
    async toBlock(bot, pos) { move(bot, pos.x + 2, Y + 1, pos.z); }
  };
}

const schematicOf = (...tiles) => ({ name: 'test', tilesX: tiles.length, tilesZ: 1, tiles });
const tileText = colorAt => Array.from({ length: plan.CELLS }, (_, index) => colorAt(index % 128, Math.floor(index / 128))).join('');
const CONFIG = {
  start: { x: -64, y: Y, z: -64 }, end: { x: 63, y: Y, z: 63 }, blocksPerSecond: 20,
  carpetChests: [POINTS.outputChest, POINTS.carpetsA, POINTS.carpetsB], mapChest: POINTS.mapChest, paneChest: POINTS.paneChest,
  table: POINTS.table, outputChest: POINTS.outputChest
};

function fillChest(server, pos, name, stacks) {
  const store = server.containers.get(key(pos));
  for (let left = stacks; left > 0; left -= 1) store[store.findIndex(item => !item)] = stack(name, 64);
}

function make(server, logs, extra = {}) {
  return createMapartist({
    stateFile, navigator: navigatorOf(server), log: message => logs.push(message),
    retryMs: 20, supplyRetryMs: 40, stallMs: 80, pollMs: 5, settleMs: 1, containerTimeoutMs: 300, drawTimeoutMs: 100, ...extra
  });
}

async function until(check, what, logs, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`Timed out: ${what}\n${logs.slice(-15).join('\n')}`);
    await sleep(5);
  }
}

(async () => {
  try {
    // Two maps in a row, with small islands of carpet so the test stays quick
    const first = tileText((x, z) => x < 40 && z < 40 ? ((x >> 1) + z) % 5 === 0 ? 'e' : '0' : '.');
    const second = tileText((x, z) => x > 100 && z > 100 ? 'b' : '.');
    const server = createServer();
    const logs = [];
    fillChest(server, POINTS.carpetsA, 'white_carpet', 40);
    fillChest(server, POINTS.carpetsB, 'red_carpet', 10);
    fillChest(server, POINTS.carpetsB, 'blue_carpet', 14);
    fillChest(server, POINTS.mapChest, 'map', 1);
    fillChest(server, POINTS.paneChest, 'glass_pane', 1);
    // Wrong carpets lie there already, and the server refuses a few placements
    server.cells[0] = block('black_carpet').defaultState;
    server.cells[128 * 100 + 5] = block('red_carpet').defaultState;
    server.refuse = 2;
    // The bot has something of its own with it, including another map
    server.inventory[20] = Object.assign(mapItem(7), { slot: 20 });

    let mapartist = make(server, logs);
    assert.throws(() => mapartist.start(), /Upload a schematic/);
    mapartist.setSchematic(schematicOf(first, second));
    assert.throws(() => mapartist.start(), /Set the start corner/);
    mapartist.configure({ start: { x: 5, y: Y, z: 5 } });
    assert.equal(mapartist.getStatus().setupProblem, null, 'any block of the area is enough');
    assert.throws(() => mapartist.configure({ start: { x: 0, y: 1, z: 0 }, end: { x: 5, y: 1, z: 5 } }), /exactly one map/);
    mapartist.configure(CONFIG);
    let bot = connect(server);
    mapartist.attachBot(bot);
    mapartist.start();
    assert.throws(() => mapartist.configure({}), /Stop the Mapartist/);

    // The connection drops in the middle of the build; a new process goes on
    await until(() => server.placed > 300, 'the first carpets', logs);
    mapartist.detachBot();
    mapartist.dispose();
    const before = server.placed;
    mapartist = make(server, logs);
    assert.equal(mapartist.getStatus().enabled, true, 'the job survives a restart');
    bot = connect(server);
    mapartist.attachBot(bot);
    bot.emit('spawn');

    // A restart right after the output chest was opened must not open it again
    await until(() => mapartist.getStatus().stage === 'wash', 'the first map in the chest', logs);
    assert.ok(server.placed > before);
    assert.equal(server.opens, 1);
    mapartist.detachBot();
    mapartist = make(server, logs);
    bot = connect(server);
    mapartist.attachBot(bot);
    bot.emit('spawn');

    await until(() => mapartist.getStatus().stage === 'done', 'both maps', logs);
    const status = mapartist.getStatus();
    assert.equal(status.enabled, false);
    assert.equal(status.running, false);
    assert.equal(server.opens, 4, 'the output chest is opened twice per map: water on, water off');
    assert.ok(server.lapsAfterOpening.every(corners => corners.size === 4), 'every opening is followed by a run around the area');
    assert.equal(server.water, false);
    assert.equal(server.dispenserMenus, 0, 'carpets on dispensers are placed sneaking');
    assert.equal(server.broken, 2, 'both wrong carpets were broken');
    assert.ok(server.cells.every(state => state === block('air').defaultState), 'the platform is empty in the end');
    const stored = server.containers.get(key(POINTS.outputChest)).filter(Boolean).map(item => item.componentMap.get('map_id').data);
    assert.equal(stored.length + status.unstoredMaps, 2);
    assert.ok(server.inventory.some(item => item?.componentMap?.get('map_id')?.data === 7), 'the map the bot came with stays with it');
    assert.ok(!stored.includes(7));
    assert.ok(walks.some(([x, z]) => x === -66 && z === -66) && walks.some(([x, z]) => x === 65 && z === 65), 'the lap runs outside the platform');
    assert.ok(logs.some(line => /matches the schematic/.test(line)));

    // A redeploy that loses the file and overlaps with the old process: the
    // new one starts from an older copy and takes the newer stage at login
    {
      const db = { state: null, savedAt: 0, archive: [], archiveDown: 1 };
      const pool = { async query(sql, params = []) {
        const [, state, savedAt] = params;
        await sleep(1);
        if (/^INSERT INTO mapart_archive/.test(sql)) {
          if (db.archiveDown-- > 0) throw new Error('no database');
          db.archive.push(params);
          return { rows: [], rowCount: 1 };
        }
        if (/^WITH next/.test(sql)) return { rows: [] };
        if (/^INSERT/.test(sql)) {
          if (!db.state || db.savedAt <= savedAt) Object.assign(db, { state: JSON.parse(state), savedAt });
          return { rows: [] };
        }
        return { rows: [{ account_id: 'a', state: db.state, id: 9, name: 'test', tiles_x: 1, tiles_z: 1, tiles: [first] }] };
      } };
      const moved = createServer();
      const movedLogs = [];
      fillChest(moved, POINTS.carpetsA, 'white_carpet', 40);
      fillChest(moved, POINTS.carpetsB, 'red_carpet', 10);
      fillChest(moved, POINTS.mapChest, 'map', 1);
      fillChest(moved, POINTS.paneChest, 'glass_pane', 1);
      const old = make(moved, movedLogs, { stateFile: null, storage: createMapartistStorage(pool, 'a') });
      old.configure(CONFIG);
      old.setSchematic({ ...schematicOf(first), id: 9 });
      old.attachBot(connect(moved));
      old.start();
      await until(() => moved.placed > 100, 'the old process building', movedLogs);
      const initial = (await loadMapartistStates(pool)).get('a');
      assert.equal(initial.job.stage, 'build');
      const next = make(moved, movedLogs, { stateFile: null, storage: createMapartistStorage(pool, 'a', { initial }) });
      assert.equal(next.getStatus().enabled, true);
      await until(() => old.getStatus().stage === 'wash' && !old.getStatus().unstoredMaps, 'the old process storing the map', movedLogs);
      old.detachBot();
      assert.equal(moved.opens, 1);
      const nextBot = connect(moved);
      next.attachBot(nextBot);
      nextBot.emit('spawn');
      await until(() => next.getStatus().stage === 'done', 'the new process finishing', movedLogs);
      assert.equal(moved.opens, 2, 'the new process knew that the map was stored');
      assert.equal(next.getStatus().totalMaps, 1);
      assert.equal(next.getStatus().schematicId, '9');
      // The database refused it at first: the next process archived the map
      assert.equal(db.archive.length, 1);
      const [, run, schematicId, tile, map] = db.archive[0];
      assert.deepEqual([run, schematicId, tile], [next.getStatus().run, '9', '0']);
      assert.ok(JSON.parse(map).id >= 100 && JSON.parse(map).at);
      await until(() => db.state.job.enabled === false, 'the finished state in the database', movedLogs);
    }

    // The setup of a bot that has not been in the game since the start is saved without connecting it
    {
      const source = fs.readFileSync(path.join(__dirname, '..', 'bot.js'), 'utf8').replace(/\r\n/g, '\n');
      const from = source.indexOf('async function executeManagedAccountCommand');
      const { BotManager } = require('../site/accounts/bot-manager');
      const { MinecraftBotRuntime } = require('../site/accounts/minecraft-bot-runtime');
      const account = { id: '33333333-3333-3333-3333-333333333333', username: 'Artist', role: 'mapartist', enabled: false, host: 'localhost', port: 25565 };
      const registry = { load: async () => {}, get: () => account, list: () => [account] };
      const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mapartist-offline-'));
      const saved = [];
      const published = [];
      const manager = new BotManager({ registry, runtimeFactory: own => new MinecraftBotRuntime({
        account: own, moduleOptions: { dataRoot, mapartistStorage: { initial: null, save: state => saved.push(state) } },
        botFactory: () => { throw new Error('connected'); }
      }) });
      const page = {
        multiAccountRegistry: registry, multiBotManager: manager, PEARL_LOADER_ROLE: 'pearl_loader', MAPARTIST_ROLE: 'mapartist',
        persistManagedRuntimeStatus: async status => published.push(status)
      };
      require('node:vm').runInNewContext(`${source.slice(from, source.indexOf('\n}\n', from) + 2)}\nglobalThis.run = executeManagedAccountCommand;`, page);
      const send = (command_type, payload) => page.run({ account_id: account.id, command_type, payload });
      await assert.rejects(send('mapartist_toggle', { enabled: true }), /not active/, 'nothing is started offline');
      await send('mapartist_configure', { start: POINTS.table, anvil: POINTS.anvil });
      assert.deepEqual(JSON.parse(JSON.stringify(saved.at(-1).config.anvil)), POINTS.anvil);
      assert.deepEqual(JSON.parse(JSON.stringify(published.at(-1).modules.mapartist.config.anvil)), POINTS.anvil, 'the site shows it');
      assert.equal(published.at(-1).connected, false);
      account.role = 'general';
      await manager.get(account.id).destroy?.();
      manager.runtimes.clear();
      await assert.rejects(send('mapartist_configure', {}), /not active/);
      fs.rmSync(dataRoot, { recursive: true, force: true });
    }

    // Names in the anvil: not a carpet before there are levels for every map
    {
      const den = createServer();
      const denLogs = [];
      den.level = 1;
      fillChest(den, POINTS.carpetsB, 'blue_carpet', 14);
      fillChest(den, POINTS.mapChest, 'map', 1);
      fillChest(den, POINTS.paneChest, 'glass_pane', 1);
      const dot = tileText((x, z) => x < 3 && z < 3 ? 'b' : '.');
      const file = path.join(os.tmpdir(), `mapartist-names-${process.pid}.json`);
      let naming = make(den, denLogs, { stateFile: file });
      naming.configure({ ...CONFIG, anvil: POINTS.anvil });
      naming.setSchematic({ ...schematicOf(dot, dot), name: 'Daniel in the Lions’ Den' });
      naming.attachBot(connect(den));
      naming.start();
      await until(() => /2 maps left take 2 levels to name, but the bot has 1/.test(naming.getStatus().lastErrorMessage || ''), 'the missing level', denLogs);
      await sleep(150);
      assert.equal(den.placed, 0, 'nothing is built without the levels');
      assert.equal(naming.getStatus().enabled, true, 'it waits for them');
      // The anvil is worn out at first
      den.anvil = 'air';
      den.level = 2;
      await until(() => /no anvil at -70 71 -20, but air/.test(naming.getStatus().lastErrorMessage || ''), 'the worn out anvil', denLogs);
      assert.equal(den.opens, 0, 'the map is not put away without its name');
      den.anvil = 'damaged_anvil';
      await until(() => naming.getStatus().stage === 'wash', 'the first named map', denLogs);
      assert.equal(den.level, 1);
      assert.deepEqual([naming.getStatus().remainingMs, naming.getStatus().pace], [null, null], 'no map is done yet');
      await until(() => den.renames === 2, 'the second name', denLogs);
      assert.ok(naming.getStatus().remainingMs >= 0);
      assert.ok(naming.getStatus().pace.build >= 0 && naming.getStatus().pace.rest >= 0);
      // A restart before it was noted: the name is there already, and no level is left
      naming.detachBot();
      const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
      assert.equal(saved.job.stage, 'name');
      const [time, ...others] = saved.job.times;
      assert.equal(others.length, 0);
      // The waits for the level and the anvil are no work
      assert.ok(time.build * 9 < 3_000 && time.rest > 0 && time.rest < 5_000, JSON.stringify(time));
      naming = make(den, denLogs, { stateFile: file });
      const again = connect(den);
      naming.attachBot(again);
      again.emit('spawn');
      await until(() => naming.getStatus().stage === 'done', 'both named maps', denLogs);
      const names = den.containers.get(key(POINTS.outputChest)).filter(Boolean).map(nameOf);
      assert.deepEqual(names, ['Daniel in the Lions’ Den #1', 'Daniel in the Lions’ Den #2']);
      assert.deepEqual([den.renames, den.level], [2, 0]);
      naming.dispose();
      fs.rmSync(file, { force: true });
    }

    // Nothing is saved but the schematic, and the far end of the platform is
    // out of sight: the bot looks around first and goes on with what stands
    {
      const half = createServer();
      const halfLogs = [];
      half.view = 70;
      fillChest(half, POINTS.carpetsB, 'blue_carpet', 14);
      let standing = 0;
      for (let index = 0; index < plan.CELLS && standing < 680; index += 1) {
        if (second[index] !== 'b') continue;
        half.cells[index] = block('blue_carpet').defaultState;
        standing += 1;
      }
      const looking = make(half, halfLogs, { stateFile: null });
      looking.configure(CONFIG);
      looking.setSchematic(schematicOf(first, second));
      looking.attachBot(connect(half));
      looking.start();
      const total = [...second].filter(cell => cell === 'b').length;
      await until(() => half.placed === total - 680, 'the rest of the second map', halfLogs);
      await until(() => looking.getStatus().stage === 'draw', 'the finished second map', halfLogs);
      assert.equal(looking.getStatus().tile, 1);
      assert.equal(half.broken || 0, 0, 'nothing that stands is taken down');
      assert.equal(half.placed, total - 680);
      assert.ok(halfLogs.some(line => line.includes(`680 of ${total} carpets of map 2 are in place, 0 are wrong`)), halfLogs.join('\n'));
      looking.stop();
      // Reset asks for the first map, whatever stands there
      looking.reset();
      looking.start();
      await until(() => halfLogs.some(line => /of map 1 are in place, 729 are wrong/.test(line)), 'the first map after a reset', halfLogs);
      assert.equal(looking.getStatus().tile, 0);
      looking.stop();
      looking.dispose();

      // The version before this one kept its progress in its status only
      const published = { enabled: true, stage: 'build', tile: 1, totalMaps: 3, totalCarpets: 9, schematicId: '9', config: CONFIG };
      const row = { account_id: 'a', state: null, published, id: 9, name: 'test', tiles_x: 2, tiles_z: 1, tiles: [first, second] };
      const initial = (await loadMapartistStates({ query: async () => ({ rows: [row] }) })).get('a');
      const adopted = make(half, halfLogs, { stateFile: null, storage: { initial, load: async () => initial, save() {} } }).getStatus();
      assert.deepEqual([adopted.enabled, adopted.stage, adopted.tile, adopted.totalMaps, adopted.setupProblem], [true, 'build', 1, 3, null]);
    }

    // A chest labelled after the start, and one without any label
    {
      const later = createServer();
      const laterLogs = [];
      later.labels.set('-70,72,0', 'white_carpet');
      fillChest(later, POINTS.carpetsA, 'white_carpet', 1);
      const searching = make(later, laterLogs, { stateFile: null });
      searching.configure({ start: { x: 10, y: Y, z: 10 }, blocksPerSecond: 20 });
      searching.setSchematic(schematicOf(tileText((x, z) => z === 0 && x < 80 ? '0' : z === 1 && x < 10 ? 'e' : '.')));
      searching.attachBot(connect(later));
      later.onPlaced = () => {
        if (later.placed !== 20) return;
        later.labels.set('-70,72,4', 'white_carpet');
        fillChest(later, POINTS.carpetsB, 'white_carpet', 1);
      };
      fillChest(later, POINTS.paneChest, 'red_carpet', 1);
      searching.start();
      await until(() => searching.getStatus().stage === 'draw', 'carpets from the other chests', laterLogs);
      assert.equal(later.placed, 90);
      assert.equal(later.opens, 0, 'the chest that switches the water is never searched');
      assert.ok(laterLogs.some(line => /-70 71 12 has no carpet on top/.test(line)), laterLogs.join('\n'));
      searching.stop();
      searching.dispose();
    }

    // One lap for the map and one after each opening, no matter that the far
    // side is out of sight; after a meal the map goes back into the hand
    {
      const short = createServer();
      const shortLogs = [];
      short.view = 90;
      fillChest(short, POINTS.carpetsB, 'blue_carpet', 14);
      fillChest(short, POINTS.mapChest, 'map', 1);
      fillChest(short, POINTS.paneChest, 'glass_pane', 1);
      const corners = tileText((x, z) => (x < 3 || x > 124) && (z < 3 || z > 124) ? 'b' : '.');
      const running = make(short, shortLogs, { stateFile: null });
      running.configure(CONFIG);
      running.setSchematic(schematicOf(corners, corners));
      const eater = connect(short);
      const moves = { draw: [], wash: [], drain: [], dry: [] };
      const draws = short.sendMap;
      let meals = 0;
      short.sendMap = () => { if (meals && eater.heldItem?.name === 'filled_map') draws(); };
      short.onMove = (x, z) => {
        const { stage } = running.getStatus();
        moves[stage]?.push([x, z]);
        if (stage !== 'draw' || meals || moves.draw.length !== 4) return;
        // The runtime feeds the bot and leaves the food in its hand
        meals += 1;
        short.inventory[44] = Object.assign(stack('bread', 5), { slot: 44 });
        eater.setQuickBarSlot(8);
        eater.usingHeldItem = true;
        setTimeout(() => {
          assert.equal(eater.heldItem.name, 'bread', 'a meal is not interrupted');
          eater.usingHeldItem = false;
        }, 60);
        const showing = setInterval(() => {
          if (eater.heldItem?.name !== 'filled_map') return;
          clearInterval(showing);
          draws();
        }, 5);
      };
      running.attachBot(eater);
      running.start();
      await until(() => running.getStatus().stage === 'done', 'two small maps', shortLogs);
      assert.equal(meals, 1);
      assert.equal(short.opens, 4);
      assert.ok(!moves.draw.some(([x, z]) => x === 0 && z === 0), 'no run to the middle for the map');
      assert.equal(shortLogs.filter(line => /Checked the platform/.test(line)).length, 1, 'the emptied platform is not looked over again');
      for (const stage of ['wash', 'dry']) {
        const starts = moves[stage].filter(([x, z]) => [-66, 0, 65].includes(x) && [-66, 0, 65].includes(z)).length;
        assert.ok(starts >= 18 && starts <= 24, `one lap per map in ${stage}, not ${starts} points`);
      }
      running.dispose();
    }

    // One of 16 colours is nowhere to be had: the others are built without
    // looking into the chests again and again
    {
      const mixed = createServer();
      const mixedLogs = [];
      for (let color = 0; color < 16; color += 1) {
        const chest = { x: -72, y: 71, z: -40 + color * 2 };
        mixed.containers.set(key(chest), new Array(54).fill(null));
        mixed.labels.set(key({ ...chest, y: 72 }), plan.carpetName(color));
        if (color !== 3) fillChest(mixed, chest, plan.carpetName(color), 9);
      }
      const builder = make(mixed, mixedLogs, { stateFile: null, supplyRetryMs: 150 });
      builder.configure({ start: { x: 10, y: Y, z: 10 }, blocksPerSecond: 20 });
      const colors = tileText((x, z) => x < 7 && z < 90 ? ((x * 5 + z * 3) % 16).toString(16) : '.');
      builder.setSchematic(schematicOf(colors));
      const looker = connect(mixed);
      let opened = 0;
      looker.on('windowOpen', () => { opened += 1; });
      builder.attachBot(looker);
      builder.start();
      await until(() => /no more light blue carpet/.test(builder.getStatus().lastErrorMessage || ''), 'all but one colour', mixedLogs);
      assert.equal(mixed.placed, [...colors].filter(cell => cell !== '.' && cell !== '3').length);
      assert.ok(opened <= 30, `${opened} chests opened for one trip`);
      builder.stop();
      builder.dispose();
    }

    // Full chests and a full inventory: spare stacks go into the water, or
    // without a drop point the bot builds what it can and tells why; it never
    // asks the dupers for what is there
    for (const dropPoint of [POINTS.dropPoint, null]) {
      const stuffed = createServer();
      const stuffedLogs = [];
      for (let color = 0; color < 16; color += 1) {
        const chest = { x: -72, y: 71, z: -40 + color * 2 };
        stuffed.containers.set(key(chest), new Array(54).fill(null));
        stuffed.labels.set(key({ ...chest, y: 72 }), plan.carpetName(color));
        fillChest(stuffed, chest, plan.carpetName(color), 54);
      }
      const tools = ['glass_pane', 'stone_pickaxe', 'ender_chest', 'stone_shovel', 'stone_sword', 'map', 'stone_axe', 'candle', 'golden_carrot'].map(name => stack(name, 1));
      const carpets = [0, 1, 5, 15, 0, 4, 0, 7, 0, 0, 0, 0, 12, 0, 0, 0, 8, 8, 8, 8, 7, 9, 7, 15, 0, 0, 8].map(color => stack(plan.carpetName(color), 64));
      [...tools, ...carpets].forEach((item, index) => { stuffed.inventory[9 + index] = Object.assign(item, { slot: 9 + index }); });
      const cramped = make(stuffed, stuffedLogs, { stateFile: null, supplyRetryMs: 100 });
      cramped.configure({ start: { x: 10, y: Y, z: 10 }, blocksPerSecond: 20, dropPoint, duperPlate: { x: -72, y: 71, z: 50 } });
      cramped.setSchematic(schematicOf(tileText((x, z) => x < 7 && z < 60 ? (z < 7 ? (x + z) % 2 ? 'd' : '0' : (x * 5 + z * 3) % 16).toString(16) : '.')));
      cramped.attachBot(connect(stuffed));
      cramped.start();
      await until(() => dropPoint ? cramped.getStatus().stage === 'draw' : /inventory is full: .*Set a drop point/.test(cramped.getStatus().lastErrorMessage || ''), `a full inventory, drop point: ${Boolean(dropPoint)}`, stuffedLogs);
      if (dropPoint) assert.equal(stuffed.placed, 420);
      else assert.ok(stuffed.placed > 200, `${stuffed.placed} placed`);
      assert.ok(!stuffedLogs.some(line => /duper plate/.test(line)), stuffedLogs.join('\n'));
      if (dropPoint) assert.ok(stuffed.thrown.length > 0 && stuffed.thrown.length < 20, `${stuffed.thrown.length} stacks thrown`);
      cramped.stop();
      cramped.dispose();
    }

    // Carpets run out: the bot stands on the plate of the dupers until its time
    // is over, and builds on with what they made
    {
      const duping = createServer();
      const dupingLogs = [];
      duping.plate = key({ x: -72, y: 71, z: 20 });
      fillChest(duping, POINTS.carpetsA, 'white_carpet', 1);
      const farmer = make(duping, dupingLogs, { stateFile: null, minuteMs: 100 });
      // One block too low, as when the block under the plate is noted down
      farmer.configure({ ...CONFIG, duperPlate: { x: -72, y: 70, z: 20 }, duperMinutes: 2 });
      farmer.setSchematic(schematicOf(tileText((x, z) => z === 0 && x < 100 ? '0' : z === 1 && x < 5 ? 'e' : '.')));
      const standing = connect(duping);
      let steps = 0;
      let arrived = 0;
      let stood = 0;
      duping.onMove = (x, z) => {
        if (arrived && !stood) stood = Date.now() - arrived;
        if (x !== -72 || z !== 20) { arrived = 0; return; }
        steps += 1;
        arrived = Date.now();
        stood = 0;
        fillChest(duping, POINTS.carpetsA, 'white_carpet', 1);
      };
      farmer.attachBot(standing);
      farmer.start();
      await until(() => /no more red carpet/.test(farmer.getStatus().lastErrorMessage || ''), 'the white carpets from the dupers', dupingLogs);
      assert.equal(duping.placed, 100, 'everything the dupers could deliver is built');
      assert.equal(steps, 1, 'one visit fills both colours, and a colour that did not come waits for the end');
      assert.ok(stood >= 190, `the bot stays on the plate, not ${stood} ms`);
      assert.equal(duping.opens, 0);
      // The red ones never come: it goes back to the plate again and again
      const visits = steps;
      await until(() => steps > visits, 'another try at the dupers', dupingLogs);
      farmer.stop();
      // Without a plate the rest is built all the same, and the site tells why
      duping.plate = null;
      farmer.start();
      await until(() => /no more red carpet\. The dupers could not be run: There is no pressure plate at -72 70 20/.test(farmer.getStatus().lastErrorMessage || ''), 'the missing plate', dupingLogs);
      farmer.stop();
      farmer.dispose();
    }

    // After the last map: some minutes on the plate, also over a restart, then
    // the bot leaves the game
    {
      const last = createServer();
      const lastLogs = [];
      last.plate = key({ x: -72, y: 71, z: 20 });
      fillChest(last, POINTS.carpetsA, 'white_carpet', 1);
      fillChest(last, POINTS.mapChest, 'map', 2);
      fillChest(last, POINTS.paneChest, 'glass_pane', 2);
      const file = path.join(path.dirname(stateFile), 'resting.json');
      let left = 0;
      const options = { stateFile: file, minuteMs: 60, onFinished: () => { left += 1; } };
      let resting = make(last, lastLogs, options);
      resting.configure({ ...CONFIG, duperPlate: { x: -72, y: 71, z: 20 } });
      resting.setSchematic(schematicOf(tileText((x, z) => z === 0 && x < 9 ? '0' : '.')));
      resting.attachBot(connect(last));
      resting.start();
      await until(() => resting.getStatus().phase === 'resting', 'the plate after the last map', lastLogs);
      const since = Date.now();
      assert.equal(resting.getStatus().enabled, true);
      await until(() => JSON.parse(fs.readFileSync(file, 'utf8')).job.restLeft < 7, 'some minutes', lastLogs);
      resting.dispose();
      assert.equal(left, 0);
      resting = make(last, lastLogs, options);
      const back = connect(last);
      resting.attachBot(back);
      back.emit('spawn');
      await until(() => left, 'leaving the game', lastLogs);
      const took = Date.now() - since;
      assert.ok(took >= 500 && took < 1500, `10 minutes in all, not ${took / 60}`);
      assert.deepEqual([resting.getStatus().stage, resting.getStatus().enabled], ['done', false]);
      // Stopped by hand, the bot stays; a missing plate does not keep it for ever
      for (const byHand of [true, false]) {
        last.plate = byHand ? key({ x: -72, y: 71, z: 20 }) : null;
        left = 0;
        resting.start();
        await until(() => resting.getStatus().phase === 'resting', 'the plate again', lastLogs);
        if (byHand) {
          resting.stop();
          await new Promise(resolve => setTimeout(resolve, 100));
          assert.deepEqual([left, resting.getStatus().stage], [0, 'done']);
        } else {
          await until(() => left, 'leaving without a plate', lastLogs);
          assert.equal(lastLogs.filter(line => /could not be run: There is no pressure plate/.test(line)).length, 1);
        }
        fillChest(last, POINTS.mapChest, 'map', 2);
      }
      resting.dispose();
    }

    // A queue of map arts is built through one after another, also over a
    // restart; food comes from its chest; a map lost to a crash is drawn again
    {
      const night = createServer();
      const nightLogs = [];
      // The server crashes and comes back without the second locked map
      let lost = false;
      nightLogs.push = line => {
        const id = Number(/Locked map #(\d+)/.exec(line)?.[1]);
        if (id && !lost && nightLogs.some(own => /"art 2"/.test(own))) {
          lost = true;
          const slot = night.inventory.findIndex(item => item?.componentMap?.get('map_id')?.data === id);
          night.inventory[slot] = null;
          const back = connect(night);
          queueMicrotask(() => { builder.attachBot(back); back.emit('spawn'); });
        }
        return Array.prototype.push.call(nightLogs, line);
      };
      const food = { x: -70, y: 71, z: 24 };
      night.containers.set(key(food), new Array(54).fill(null));
      fillChest(night, food, 'rotten_flesh', 1);
      fillChest(night, POINTS.carpetsA, 'white_carpet', 2);
      fillChest(night, POINTS.mapChest, 'map', 1);
      fillChest(night, POINTS.paneChest, 'glass_pane', 1);
      const small = number => tileText((x, z) => z === number && x < 6 ? '0' : '.');
      const queue = [1, 2, 3].map(number => ({ id: String(20 + number), name: `art ${number}`, tilesX: 1, tilesZ: 1, tiles: [small(number)] }));
      let saved = null;
      let down = 1;
      const archived = [];
      const storage = () => ({
        initial: saved && JSON.parse(JSON.stringify(saved)), load: async () => null, save() {},
        async archiveMap(entry) { archived.push(entry); return true; },
        async takeQueued(state) {
          await sleep(2);
          if (down-- > 0) throw new Error('no database');
          const taken = queue.shift();
          if (!taken) return null;
          saved = { ...state, schematicId: taken.id, schematic: taken };
          return taken;
        }
      });
      let left = 0;
      const options = { stateFile: null, onFinished: () => { left += 1; }, minuteMs: 5 };
      let builder = make(night, nightLogs, { ...options, storage: storage() });
      builder.configure({ ...CONFIG, foodChest: food });
      await assert.rejects(builder.takeFromQueue(), /no database/);
      assert.equal(await builder.takeFromQueue(), true, 'Start without a schematic takes the first of the queue');
      assert.equal(await builder.takeFromQueue(), false, 'what is not built yet comes first');
      assert.equal(builder.getStatus().schematicName, 'art 1');
      builder.attachBot(connect(night));
      builder.start();
      await until(() => builder.getStatus().foodProblem, 'the empty food chest', nightLogs);
      assert.match(builder.getStatus().foodProblem, /-70 71 24 is empty/, 'what is not safe to eat stays there');
      fillChest(night, food, 'golden_carrot', 2);
      // The process ends right after the second one was taken from the queue
      await until(() => builder.getStatus().schematicName === 'art 2', 'the second map art', nightLogs);
      builder.dispose();
      assert.equal(queue.length, 1);
      builder = make(night, nightLogs, { ...options, storage: storage() });
      assert.deepEqual([builder.getStatus().schematicName, builder.getStatus().enabled, builder.getStatus().stage], ['art 2', true, 'build']);
      const again = connect(night);
      builder.attachBot(again);
      again.emit('spawn');
      await until(() => left, 'the whole queue', nightLogs);
      assert.equal(nightLogs.filter(line => /is gone from the inventory; drawing another/.test(line)).length, 1, nightLogs.join('\n'));
      assert.equal(night.inventory.filter(item => item?.name === 'filled_map').length, 0, 'no copy of a map stays with the bot');
      assert.equal(queue.length, 0);
      assert.equal(night.opens, 6, 'the water runs once for each map art');
      assert.equal(night.placed, 18);
      assert.deepEqual([builder.getStatus().stage, builder.getStatus().enabled], ['done', false]);
      const maps = night.containers.get(key(POINTS.outputChest)).filter(Boolean).map(item => item.componentMap.get('map_id').data);
      assert.equal(maps.length, 3);
      assert.deepEqual([...new Set(archived.map(entry => entry.schematicId))], ['21', '22', '23']);
      assert.equal(new Set(archived.map(entry => entry.run)).size, 3, 'each is a record of its own in the archive');
      assert.equal(night.inventory.filter(item => item?.name === 'golden_carrot').reduce((sum, item) => sum + item.count, 0), 64, 'one stack of food');
      assert.equal(builder.getStatus().foodProblem, null);
      builder.dispose();
    }

    // The water in the platform's niche lies under a roof of slabs, next to
    // chests; more water lies behind a wall
    {
      const wall = [[0, 0, 0, 1, 1, 1]];
      const slab = [[0, 0.5, 0, 1, 1, 1]];
      const world = (water, solid) => {
        const nameAt = ({ x, y, z }) => water.has(`${x} ${y} ${z}`) ? 'water' : solid(x, y, z) ? 'obsidian' : 'air';
        return { registry, world: { getBlockStateId: pos => block(nameAt(pos)).defaultState },
          blockAt: pos => { const shapes = solid(pos.x, pos.y, pos.z); return { boundingBox: shapes ? 'block' : 'empty', shapes: shapes || [] }; } };
      };
      const area = { minX: 100, minZ: 100, y: 7 };
      const eye = new Vec3(17.5, 8.62, 65.9);
      const niche = new Set(['14 6 65', '15 6 65', '14 6 66', '15 6 66']);
      const solid = (x, y, z) => {
        if (x >= 14 && x <= 15 && [65, 66].includes(z)) return y < 6 ? wall : y === 8 ? slab : null;
        if (y <= 6 || x <= 13 || (x <= 15 && y <= 8)) return wall;
        return null;
      };
      const aim = aimAtWater(world(niche, solid), area, eye);
      assert.ok(aim && aim.x < eye.x && aim.y < eye.y && Math.abs(aim.z - eye.z) < 1, `into the niche: ${JSON.stringify(aim)}`);
      // Only the water behind the wall is left
      const behind = new Set(['12 7 65', '12 7 66', '12 7 64']);
      assert.equal(aimAtWater(world(behind, (x, y, z) => (x === 14 || y < 7 ? wall : null)), area, eye), null);
      assert.ok(aimAtWater(world(new Set(['15 6 65', '15 6 66']), (x, y) => (y < 7 ? wall : null)), area, eye), 'open water beside the bot');
      assert.equal(aimAtWater(world(niche, solid), { minX: 0, minZ: 0, y: 6 }, eye), null, 'never onto the map area');
    }

    // What was seen before its chunk was unloaded is remembered
    {
      const seen = new Map();
      const far = connect(createServer());
      const area = { minX: MIN.x, minZ: MIN.z, y: Y };
      assert.ok(readPlatform(far, area, seen).table);
      far.world.getColumnAt = () => null;
      assert.ok(readPlatform(far, area, seen).table);
      assert.equal(readPlatform(far, area).table, null);
      assert.ok(readPlatform(far, area).unseen > 0);
    }

    // Without red carpets the rest is built, and the bot waits instead of stopping
    const poor = createServer();
    const poorLogs = [];
    fillChest(poor, POINTS.carpetsA, 'white_carpet', 3);
    fs.rmSync(stateFile, { force: true });
    const waiting = make(poor, poorLogs);
    // Only the area and the drop point are set: the rest is read from the world
    poor.labels.set('-70,72,0', 'white_carpet');
    poor.labels.set('-70,72,4', 'red_carpet');
    waiting.configure({ start: { x: 10, y: Y, z: 10 }, dropPoint: POINTS.dropPoint, blocksPerSecond: 20 });
    waiting.setSchematic(schematicOf(tileText((x, z) => z === 0 ? (x < 100 ? '0' : 'e') : '.')));
    const poorBot = connect(poor);
    waiting.attachBot(poorBot);
    waiting.start();
    await until(() => /no more red carpet/.test(waiting.getStatus().lastErrorMessage || ''), 'the shortage', poorLogs);
    assert.equal(poor.placed, 100, 'everything else is in place');
    assert.equal(waiting.getStatus().enabled, true);
    fillChest(poor, POINTS.carpetsB, 'red_carpet', 1);
    fillChest(poor, POINTS.mapChest, 'map', 1);
    fillChest(poor, POINTS.paneChest, 'glass_pane', 1);
    // Water that does not come is asked for again; carpets it leaves are broken
    poor.waterWorks = false;
    poor.washLeaves = 3;
    await until(() => poor.opens >= 2, 'the second opening', poorLogs);
    poor.waterWorks = true;
    // Washed carpets lie around: they are not worth a walk
    const lying = (id, name, x, z) => {
      poor.entities[id] = { id, name: 'item', position: new Vec3(x + 0.5, Y, z + 0.5), getDroppedItem: () => stack(name, 5) };
    };
    lying(1, 'white_carpet', 10, 10);
    lying(2, 'blue_carpet', -50, 40);
    await until(() => waiting.getStatus().stage === 'done', 'the map after the shortage', poorLogs);
    assert.equal(poor.broken, 3);
    assert.equal(poor.water, false);
    assert.ok(poor.entities[2], 'what the water left is not picked up');
    assert.ok(!poor.thrown.includes('blue_carpet'));
    assert.ok(!poor.inventory.some(item => item && plan.carpetColor(item.name) >= 0), 'no carpets stay with the bot');
    const places = waiting.getStatus().found;
    assert.deepEqual([places.table, places.outputChest, places.mapChest, places.paneChest], [POINTS.table, POINTS.outputChest, POINTS.mapChest, POINTS.paneChest]);
    assert.deepEqual(places.colors.sort(), ['red_carpet', 'white_carpet']);
    waiting.dispose();

    // Water left on is switched off before the build, with one opening
    const flooded = createServer();
    const floodedLogs = [];
    // One cell the server never accepts: everything else is still built
    flooded.refusedCell = 3;
    // A dispenser that takes no carpet from above gets it from the side
    flooded.stubborn = 14;
    flooded.water = true;
    flooded.cells.fill(block('water').defaultState);
    fillChest(flooded, POINTS.carpetsA, 'white_carpet', 1);
    fs.rmSync(stateFile, { force: true });
    const drained = make(flooded, floodedLogs);
    drained.configure(CONFIG);
    drained.setSchematic(schematicOf(tileText((x, z) => z === 0 && x < 64 ? '0' : '.')));
    drained.attachBot(connect(flooded));
    drained.start();
    await until(() => /does not accept a carpet at -61 70 -64/.test(drained.getStatus().lastErrorMessage || ''), 'the refused cell', floodedLogs);
    assert.equal(flooded.placed, 63, 'all the other cells, also those the bot stood on');
    assert.equal(flooded.dispenserMenus, 0);
    assert.ok(flooded.sideClicks > 0);
    assert.equal(flooded.opens, 1);
    assert.equal(flooded.water, false);
    drained.stop();
    drained.dispose();

    // A block in the area is named, not built around
    const blocked = createServer();
    const blockedLogs = [];
    blocked.cells[5] = block('stone').defaultState;
    blocked.labels.set('-70,72,0', 'white_carpet');
    const stuck = make(blocked, blockedLogs);
    stuck.start();
    stuck.attachBot(connect(blocked));
    stuck.onSpawn();
    await until(() => /stone in the way at -59 70 -64/.test(stuck.getStatus().lastErrorMessage || ''), 'the block in the way', blockedLogs);
    stuck.stop();
    assert.equal(stuck.getStatus().enabled, false);
    stuck.dispose();
    console.log('Mapartist tests passed.');
  } finally {
    fs.rmSync(stateFile, { force: true });
    fs.rmSync(`${stateFile}.tmp`, { force: true });
  }
})().then(() => process.exit(0), error => { console.error(error); process.exit(1); });
