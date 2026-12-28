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
const THROW_DISTANCE = 6;
const THROW_DEPTH = 12;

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

const isWater = name => ['water', 'bubble_column', 'kelp', 'kelp_plant', 'seagrass', 'tall_seagrass'].includes(name);

/**
 * Where to look so that a thrown item falls into water, from where the eye is.
 * The flight is worked out as the game does it, through the blocks around, so
 * water in a niche or under a roof counts and water behind a chest does not.
 * Water of the map area is left out. Returns { x, y, z } of the point to look
 * at, or null when no water can be hit.
 */
function aimAtWater(current, area, eye) {
  const known = new Map();
  const cursor = new Vec3(0, 0, 0);
  const cellAt = (x, y, z) => {
    const cell = `${x} ${y} ${z}`;
    let found = known.get(cell);
    if (!found) {
      cursor.x = x; cursor.y = y; cursor.z = z;
      const name = current.registry.blocksByStateId[current.world.getBlockStateId(cursor)]?.name || 'air';
      const water = isWater(name);
      const block = water ? null : current.blockAt(cursor.clone());
      found = { water, shapes: !block || block.boundingBox === 'empty' ? [] : block.shapes || [[0, 0, 0, 1, 1, 1]] };
      known.set(cell, found);
    }
    return found;
  };
  // An item is a quarter of a block wide and high
  const hits = (x, y, z) => {
    for (const dx of [-0.125, 0.125]) {
      for (const dz of [-0.125, 0.125]) {
        for (const dy of [0, 0.25]) {
          const [px, py, pz] = [x + dx, y + dy, z + dz];
          const [bx, by, bz] = [px, py, pz].map(Math.floor);
          // Fences reach into the block above, which hardly matters here
          if (cellAt(bx, by, bz).shapes.some(([x1, y1, z1, x2, y2, z2]) =>
            px - bx > x1 && px - bx < x2 && py - by >= y1 && py - by < y2 && pz - bz > z1 && pz - bz < z2)) return true;
        }
      }
    }
    return false;
  };
  const inArea = (x, z) => x >= area.minX && x < area.minX + MAP_SIZE && z >= area.minZ && z < area.minZ + MAP_SIZE;
  const lands = (dir, [sx, sy, sz]) => {
    let [x, y, z] = [eye.x, eye.y - 0.3, eye.z];
    let [vx, vy, vz] = [dir.x * 0.3 + sx, dir.y * 0.3 + 0.1 + sy, dir.z * 0.3 + sz];
    for (let tick = 0; tick < 80 && y > eye.y - THROW_DEPTH - 2; tick += 1) {
      vy -= 0.04;
      let onGround = false;
      // Small steps, so that it does not pass through a slab or a corner
      const steps = Math.max(1, Math.ceil(Math.max(Math.abs(vx), Math.abs(vy), Math.abs(vz)) / 0.2));
      for (let step = 0; step < steps; step += 1) {
        if (hits(x, y + vy / steps, z)) {
          onGround = vy < 0;
          vy = 0;
        } else y += vy / steps;
        if (hits(x + vx / steps, y, z)) vx = 0;
        else x += vx / steps;
        if (hits(x, y, z + vz / steps)) vz = 0;
        else z += vz / steps;
      }
      const [bx, bz] = [Math.floor(x), Math.floor(z)];
      if (cellAt(bx, Math.floor(y), bz).water && y - Math.floor(y) < 0.8) return !inArea(bx, bz);
      const drag = onGround ? 0.588 : 0.98;
      vx *= drag;
      vz *= drag;
      vy *= 0.98;
      if (onGround && Math.hypot(vx, vz) < 0.003) return false;
    }
    return false;
  };
  const [ex, ey, ez] = [eye.x, eye.y, eye.z].map(Math.floor);
  const waters = new Map();
  for (let x = ex - THROW_DISTANCE; x <= ex + THROW_DISTANCE; x += 1) {
    for (let z = ez - THROW_DISTANCE; z <= ez + THROW_DISTANCE; z += 1) {
      if (inArea(x, z)) continue;
      for (let y = ey + 1; y >= ey - THROW_DEPTH; y -= 1) {
        // One surface in a column is enough: they are thrown at from above
        if (!cellAt(x, y, z).water || cellAt(x, y + 1, z).water || cellAt(x, y + 1, z).shapes.length) continue;
        waters.set(`${x} ${z}`, { x: x + 0.5, z: z + 0.5, far: Math.hypot(x + 0.5 - eye.x, z + 0.5 - eye.z) });
      }
    }
  }
  // The game scatters throws a little
  const scatter = [[0, 0, 0], [0, 0.06, 0], [0, -0.06, 0], [0.015, 0, 0.015], [-0.015, 0, -0.015], [0.015, 0, -0.015], [-0.015, 0, 0.015]];
  let best = null;
  for (const { x, z, far } of [...waters.values()].sort((a, b) => a.far - b.far).slice(0, 40)) {
    const [ux, uz] = far > 0.01 ? [(x - eye.x) / far, (z - eye.z) / far] : [1, 0];
    for (const pitch of [0, -0.2, -0.4, -0.6, -0.8, -1, -1.2, -1.4, 0.2, 0.4]) {
      const dir = { x: ux * Math.cos(pitch), y: Math.sin(pitch), z: uz * Math.cos(pitch) };
      if (!lands(dir, scatter[0])) continue;
      const score = scatter.filter(shift => lands(dir, shift)).length;
      if (score > (best?.score || 0)) best = { score, x: eye.x + dir.x * 3, y: eye.y + dir.y * 3, z: eye.z + dir.z * 3 };
      if (score === scatter.length) return best;
    }
  }
  return best && best.score > scatter.length / 2 ? best : null;
}

module.exports = { aimAtWater, readPlatform };
