'use strict';

// Reads the platform around the map area from the world: which chest holds
// which colour (a carpet lies on top of it), the cartography table, the trapped
// chest that switches the water and the plain chests around the table.

const { Vec3 } = require('vec3');
const { MAP_SIZE, carpetColor } = require('./plan');

// How far from the area, and how far below and above its carpets, things are looked for
const BAND = 16;
const BELOW = 3;
const ABOVE = 4;
const SUPPLY_DISTANCE = 40;
const MAX_SUPPLY_CHESTS = 12;
const WATER_DISTANCE = 16;

const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const same = (a, b) => a.x === b.x && a.y === b.y && a.z === b.z;
const isStorage = name => name === 'chest' || name === 'barrel';
// What may lie on a chest that still opens; the carpets are labels
const OPENS_UNDER = /(^|_)(air|hopper|chest|barrel|glass|slab|stairs|sign|torch|rail)$/;

// Around a chest: north, east, south, west, so the next one is clockwise
const SIDES = { north: [0, -1], east: [1, 0], south: [0, 1], west: [-1, 0] };
const CLOCKWISE = ['north', 'east', 'south', 'west'];

/**
 * columns remembers what each column held when it was last loaded, so chests
 * seen on the way around the area are not forgotten: pass the same Map again.
 */
function readPlatform(current, area, columns = new Map()) {
  const cursor = new Vec3(0, 0, 0);
  const nameAt = (x, y, z) => {
    cursor.x = x; cursor.y = y; cursor.z = z;
    return current.registry.blocksByStateId[current.world.getBlockStateId(cursor)]?.name || 'air';
  };
  // The label covers the top of its chest, and a click from above would hit
  // the carpet. The other half of a double chest opens the same inventory
  const otherHalf = chest => {
    const { type, facing } = current.blockAt(new Vec3(chest.x, chest.y, chest.z))?.getProperties?.() || {};
    if (!SIDES[facing] || !['left', 'right'].includes(type)) return null;
    const [dx, dz] = SIDES[CLOCKWISE[(CLOCKWISE.indexOf(facing) + (type === 'left' ? 1 : 3)) % 4]];
    return { x: chest.x + dx, y: chest.y, z: chest.z + dz };
  };
  let unseen = 0;
  for (let x = area.minX - BAND; x < area.minX + MAP_SIZE + BAND; x += 1) {
    for (let z = area.minZ - BAND; z < area.minZ + MAP_SIZE + BAND; z += 1) {
      // The map area itself holds no chests
      if (x >= area.minX && x < area.minX + MAP_SIZE && z >= area.minZ && z < area.minZ + MAP_SIZE) {
        z = area.minZ + MAP_SIZE - 1;
        continue;
      }
      const column = `${x} ${z}`;
      if (!current.world.getColumnAt(new Vec3(x, 0, z))) {
        if (!columns.has(column)) unseen += 1;
        continue;
      }
      const things = [];
      for (let y = area.y - BELOW; y <= area.y + ABOVE; y += 1) {
        const name = nameAt(x, y, z);
        if (name === 'cartography_table') things.push({ kind: 'table', x, y, z });
        else if (name === 'trapped_chest') things.push({ kind: 'trapped', x, y, z });
        else if (isStorage(name)) {
          const above = nameAt(x, y + 1, z);
          const color = carpetColor(above);
          const half = otherHalf({ x, y, z });
          if (color >= 0) things.push({ kind: 'labelled', x, y, z, color, half });
          else if (OPENS_UNDER.test(above)) things.push({ kind: 'plain', x, y, z, half, supply: above === 'air' || isStorage(above) });
        }
      }
      columns.set(column, things);
    }
  }
  const all = [...columns.values()].flat();
  const placesOf = kind => all.filter(thing => thing.kind === kind).map(({ x, y, z }) => ({ x, y, z }));
  const labelled = all.filter(thing => thing.kind === 'labelled');
  const unlabelled = all.filter(thing => thing.kind === 'plain');
  const plain = unlabelled.filter(chest => chest.supply).map(({ x, y, z }) => ({ x, y, z }));
  const tables = placesOf('table');
  const trapped = placesOf('trapped');

  const taken = [];
  const carpetChests = labelled.map(chest => {
    const { half } = chest;
    taken.push(chest);
    if (half) taken.push(half);
    const open = half && plain.some(other => same(other, half)) ? half : chest;
    return { x: open.x, y: open.y, z: open.z, color: chest.color };
  });

  const middle = { x: area.minX + MAP_SIZE / 2, y: area.y, z: area.minZ + MAP_SIZE / 2 };
  const nearest = (list, to) => [...list].sort((a, b) => distance(a, to) - distance(b, to))[0] || null;
  const table = nearest(tables, middle);
  const supplyChests = table ? plain
    .filter(chest => !taken.some(other => same(chest, other)) && distance(chest, table) <= SUPPLY_DISTANCE)
    .sort((a, b) => distance(a, table) - distance(b, table)).slice(0, MAX_SUPPLY_CHESTS) : [];
  // Chests without a carpet on top, one half of each double one
  const looseChests = [];
  for (const { x, y, z, half } of unlabelled) {
    if (taken.some(other => same(other, { x, y, z }))) continue;
    looseChests.push({ x, y, z });
    if (half) taken.push(half);
  }
  return { carpetChests, table, outputChest: nearest(trapped, middle), trappedChests: trapped, supplyChests, looseChests, unseen };
}

/** The nearest water around a spot that is not on the map area; null without any. */
function nearestWater(current, area, spot) {
  let best = null;
  for (let dx = -WATER_DISTANCE; dx <= WATER_DISTANCE; dx += 1) {
    for (let dz = -WATER_DISTANCE; dz <= WATER_DISTANCE; dz += 1) {
      const [x, z] = [spot.x + dx, spot.z + dz];
      if (x >= area.minX && x < area.minX + MAP_SIZE && z >= area.minZ && z < area.minZ + MAP_SIZE) continue;
      // From above, so that water under a floor or a roof does not count
      for (let y = spot.y + ABOVE; y >= spot.y - WATER_DISTANCE; y -= 1) {
        const name = current.registry.blocksByStateId[current.world.getBlockStateId(new Vec3(x, y, z))]?.name || 'air';
        if (name === 'air' || name.endsWith('_air') || name.endsWith('torch')) continue;
        if (['water', 'bubble_column', 'kelp', 'kelp_plant', 'seagrass'].includes(name)) {
          const water = { x, y, z };
          const far = Math.hypot(dx, dz) + (spot.y - y) * 0.1;
          if (!best || far < best.far) best = { ...water, far };
        }
        break;
      }
    }
  }
  return best && { x: best.x, y: best.y, z: best.z };
}

module.exports = { nearestWater, readPlatform };
