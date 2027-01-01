'use strict';

// The Mapartist's arithmetic: where the map lies, in what order its cells are
// carpeted, how many carpets one trip takes and whether a drawn map is right.
// Nothing here touches the game.

const MAP_SIZE = 128;
const CELLS = MAP_SIZE * MAP_SIZE;
// From the middle of a patch every cell of it is within reach
const PATCHES_PER_SIDE = 19;
const STACK = 64;

// A cell of a schematic is one character: the index of its colour here in
// base 16, or EMPTY for a cell without a carpet
const COLORS = Object.freeze([
  'white', 'orange', 'magenta', 'light_blue', 'yellow', 'lime', 'pink', 'gray',
  'light_gray', 'cyan', 'purple', 'blue', 'brown', 'green', 'red', 'black'
]);
const EMPTY = '.';
// The base colour each carpet has on a map, in the order of COLORS
const MAP_BASE_COLORS = Object.freeze([8, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29]);

function carpetName(color) {
  return `${COLORS[color]}_carpet`;
}

function carpetColor(name) {
  const match = /^(?:minecraft:)?(.+)_carpet$/.exec(String(name || ''));
  return match ? COLORS.indexOf(match[1]) : -1;
}

/** One tile of a schematic as colour numbers, -1 for an empty cell. */
function decodeTile(text) {
  if (typeof text !== 'string' || text.length !== CELLS || !/^[0-9a-f.]+$/.test(text)) {
    throw new Error('The schematic is damaged: upload it again.');
  }
  return Int8Array.from(text, cell => cell === EMPTY ? -1 : parseInt(cell, 16));
}

const isPosition = pos => Boolean(pos) && [pos.x, pos.y, pos.z].every(Number.isInteger);

/** The nearest corner a map can start at, along one axis. */
function nearestMapStart(value) {
  return Math.round((value + 64) / MAP_SIZE) * MAP_SIZE - 64;
}

/** The area between two opposite corners; it has to be exactly what one map shows. */
function mapArea(start, end) {
  if (!isPosition(start) || !isPosition(end)) throw new Error('Set both corners of the map area.');
  if (start.y !== end.y) throw new Error('Both corners must be at the same height.');
  const area = { minX: Math.min(start.x, end.x), minZ: Math.min(start.z, end.z), y: start.y };
  const width = Math.abs(start.x - end.x) + 1;
  const length = Math.abs(start.z - end.z) + 1;
  const x = nearestMapStart(area.minX);
  const z = nearestMapStart(area.minZ);
  if (width !== MAP_SIZE || length !== MAP_SIZE || x !== area.minX || z !== area.minZ) {
    throw new Error(`The corners must cover exactly one map (128x128 on the map grid). The nearest one runs from ${x} ${z} to ${x + 127} ${z + 127}; yours is ${width}x${length} from ${area.minX} ${area.minZ}.`);
  }
  return area;
}

/** The map a block belongs to, with its carpets at the height of that block. */
function mapAround({ x, y, z }) {
  const first = value => Math.floor((value + 64) / MAP_SIZE) * MAP_SIZE - 64;
  return { minX: first(x), minZ: first(z), y };
}

/** The area split into patches of 6-7 cells a side, walked like a snake. */
function buildPatches() {
  const edge = index => Math.floor(index * MAP_SIZE / PATCHES_PER_SIDE);
  const patches = [];
  for (let column = 0; column < PATCHES_PER_SIDE; column += 1) {
    for (let step = 0; step < PATCHES_PER_SIDE; step += 1) {
      const row = column % 2 ? PATCHES_PER_SIDE - 1 - step : step;
      const [x1, x2, z1, z2] = [edge(column), edge(column + 1), edge(row), edge(row + 1)];
      const cells = [];
      for (let z = z1; z < z2; z += 1) for (let x = x1; x < x2; x += 1) cells.push(z * MAP_SIZE + x);
      patches.push({ centerX: Math.floor((x1 + x2 - 1) / 2), centerZ: Math.floor((z1 + z2 - 1) / 2), cells });
    }
  }
  return patches;
}
const PATCHES = Object.freeze(buildPatches());

/**
 * What to carry for the next stretch of the walk: colours are added cell by
 * cell in walking order until the slots are used up.
 *   cells    colours still to be placed, in walking order
 *   slots    inventory slots carpets may take
 *   carried  Map colour -> { count, stacks } already in the inventory
 * Returns Map colour -> carpets to have in the inventory.
 */
function planCarpets(cells, slots, carried = new Map()) {
  const wanted = new Map();
  const slotsOf = color => {
    const count = wanted.get(color) || 0;
    const have = carried.get(color) || { count: 0, stacks: 0 };
    return have.stacks + Math.ceil(Math.max(0, count - have.count) / STACK);
  };
  let used = 0;
  for (const color of cells) {
    const before = wanted.has(color) ? slotsOf(color) : 0;
    wanted.set(color, (wanted.get(color) || 0) + 1);
    const after = slotsOf(color);
    if (used + after - before > slots) {
      if (wanted.get(color) === 1) wanted.delete(color);
      else wanted.set(color, wanted.get(color) - 1);
      break;
    }
    used += after - before;
  }
  return wanted;
}

/** How many cells of a drawn map do not show the carpet they should. */
function countMapErrors(tile, pixels) {
  let errors = 0;
  for (let index = 0; index < CELLS; index += 1) {
    if (tile[index] >= 0 && pixels[index] >> 2 !== MAP_BASE_COLORS[tile[index]]) errors += 1;
  }
  return errors;
}

// The longest name an anvil gives
const NAME_LENGTH = 50;

/**
 * The name of one map: that of the map art and its number. What does not fit is
 * cut off the name, never the number, and at the same place for all its maps.
 */
function mapName(name, number, count) {
  // The server drops these characters, and with them the name would not be what was asked for
  const clean = String(name || '').replace(/[\u0000-\u001f\u007f§]/g, '').trim();
  const room = NAME_LENGTH - ` #${count}`.length;
  // Not in the middle of an emoji
  const short = clean.slice(0, room).replace(/[\ud800-\udbff]$/, '').trim();
  return `${short} #${number}`.trim();
}

/**
 * Milliseconds of work until the last map is done, by the maps made before; null
 * while none has been.
 *   times    { build, rest } of finished maps: ms for each carpet, and for all
 *            that comes after the last carpet
 *   carpets  how many carpets each map has that is left, the current one first
 *   placed   share of the current map's carpets that lie, 1 once all do
 *   rested   ms spent on the current map since then
 */
function timeLeft(times, carpets, { placed = 0, rested = 0 } = {}) {
  if (!times.length || !carpets.length) return null;
  const mean = name => times.reduce((sum, time) => sum + time[name], 0) / times.length;
  const [build, rest] = [mean('build'), mean('rest')];
  const [current, ...later] = carpets;
  return Math.round(current * (1 - placed) * build + Math.max(0, rest - rested)
    + later.reduce((sum, count) => sum + count * build + rest, 0));
}

module.exports = {
  CELLS, COLORS, EMPTY, MAP_BASE_COLORS, MAP_SIZE, PATCHES,
  carpetColor, carpetName, countMapErrors, decodeTile, isPosition, mapArea, mapAround, mapName, planCarpets, timeLeft
};
