'use strict';

// Reads an uploaded schematic (.litematic, .schem, .schematic, .nbt) and keeps
// only what the Mapartist needs: which carpet lies on which cell, split into
// maps of 128x128. The text format of a tile is the one of
// features/mapartist/plan.js: a character per cell, west to east, then south.

const zlib = require('node:zlib');

const MAP_SIZE = 128;
const MAX_UNPACKED_BYTES = 128 * 1024 * 1024;
const MAX_BLOCKS = 64 * 1024 * 1024;
// As MAPART_MAX_MAPS and MAPART_MAX_SIDE in public/app.js
const MAX_TILES = 400;
const MAX_SIDE = 100;
const COLORS = Object.freeze([
  'white', 'orange', 'magenta', 'light_blue', 'yellow', 'lime', 'pink', 'gray',
  'light_gray', 'cyan', 'purple', 'blue', 'brown', 'green', 'red', 'black'
]);

// The colours carpets have on a map, as MAPARTIST_COLORS in public/app.js
const RGB = Object.freeze([
  0xdcdcdc, 0xba6d2c, 0x9941ba, 0x5884ba, 0xc5c52c, 0x6db015, 0xd06d8e, 0x414141,
  0x848484, 0x416d84, 0x6d3699, 0x2c4199, 0x58412c, 0x586d2c, 0x842c2c, 0x151515
]);

const invalid = message => Object.assign(new Error(message), { statusCode: 400 });

/** NBT as plain values; long arrays stay buffers, since they are bit fields. */
function readNbt(buffer) {
  let at = 0;
  const take = size => {
    if (size < 0 || at + size > buffer.length) throw invalid('The schematic file is cut short.');
    at += size;
    return at - size;
  };
  const text = () => {
    const size = buffer.readUInt16BE(take(2));
    const start = take(size);
    return buffer.toString('utf8', start, start + size);
  };
  const length = () => buffer.readInt32BE(take(4));
  const value = (type, depth) => {
    if (depth > 64) throw invalid('The schematic file is nested too deep.');
    switch (type) {
      case 1: return buffer.readInt8(take(1));
      case 2: return buffer.readInt16BE(take(2));
      case 3: return buffer.readInt32BE(take(4));
      case 4: return Number(buffer.readBigInt64BE(take(8)));
      case 5: return buffer.readFloatBE(take(4));
      case 6: return buffer.readDoubleBE(take(8));
      case 7: { const size = length(); const start = take(size); return buffer.subarray(start, start + size); }
      case 8: return text();
      case 9: {
        const inner = buffer.readUInt8(take(1));
        const size = length();
        if (size > 0 && inner === 0) throw invalid('The schematic file is damaged.');
        const list = [];
        for (let index = 0; index < size; index += 1) list.push(value(inner, depth + 1));
        return list;
      }
      case 10: {
        const compound = Object.create(null);
        for (let inner = buffer.readUInt8(take(1)); inner; inner = buffer.readUInt8(take(1))) {
          const name = text();
          compound[name] = value(inner, depth + 1);
        }
        return compound;
      }
      case 11: { const size = length(); const start = take(size * 4); return Array.from({ length: size }, (_, index) => buffer.readInt32BE(start + index * 4)); }
      case 12: { const size = length(); const start = take(size * 8); return buffer.subarray(start, start + size * 8); }
      default: throw invalid('This is not a schematic file.');
    }
  };
  if (buffer.readUInt8(take(1)) !== 10) throw invalid('This is not a schematic file.');
  text();
  return value(10, 0);
}

function checkSize(...sizes) {
  if (!sizes.every(size => Number.isInteger(size) && size > 0) || sizes.reduce((a, b) => a * b, 1) > MAX_BLOCKS) {
    throw invalid('The schematic is empty or too large.');
  }
}

const position = pos => ({ x: Number(pos?.x) || 0, y: Number(pos?.y) || 0, z: Number(pos?.z) || 0 });

// Litematica: every region has a palette and indexes packed across longs
function* litematicBlocks(root) {
  for (const region of Object.values(root.Regions || {})) {
    const size = position(region.Size);
    const origin = position(region.Position);
    const [width, height, long] = [Math.abs(size.x), Math.abs(size.y), Math.abs(size.z)];
    checkSize(width, height, long);
    const corner = axis => origin[axis] + (size[axis] < 0 ? size[axis] + 1 : 0);
    const [left, bottom, north] = [corner('x'), corner('y'), corner('z')];
    const palette = (region.BlockStatePalette || []).map(entry => entry?.Name);
    const data = region.BlockStates;
    const bits = Math.max(2, Math.ceil(Math.log2(palette.length || 1)));
    const count = width * height * long;
    if (!Buffer.isBuffer(data) || data.length * 8 < count * bits) throw invalid('The schematic file is damaged.');
    const words = data.length / 8;
    // 32-bit halves of the big-endian longs, in the order the bits run
    const half = index => {
      const word = index >> 1;
      return word < words ? data.readUInt32BE(word * 8 + (index & 1 ? 0 : 4)) : 0;
    };
    const mask = 2 ** bits - 1;
    for (let index = 0; index < count; index += 1) {
      const bit = index * bits;
      const word = Math.floor(bit / 32);
      const shift = bit % 32;
      const state = (half(word) >>> shift | (shift ? half(word + 1) << 32 - shift : 0)) & mask;
      const x = index % width;
      const z = Math.floor(index / width) % long;
      const y = Math.floor(index / (width * long));
      yield [left + x, bottom + y, north + z, palette[state]];
    }
  }
}

// WorldEdit (Sponge): indexes as varints
function* spongeBlocks(root) {
  const blocks = root.Blocks || root;
  const data = blocks.Data || root.BlockData;
  const [width, height, long] = [root.Width & 0xffff, root.Height & 0xffff, root.Length & 0xffff];
  checkSize(width, height, long);
  const palette = [];
  for (const [name, id] of Object.entries(blocks.Palette || {})) palette[id] = name;
  let at = 0;
  for (let index = 0; index < width * height * long; index += 1) {
    let id = 0;
    let shift = 0;
    let byte;
    do {
      if (at >= data.length || shift > 28) throw invalid('The schematic file is damaged.');
      byte = data[at++];
      id |= (byte & 127) << shift;
      shift += 7;
    } while (byte & 128);
    yield [index % width, Math.floor(index / (width * long)), Math.floor(index / width) % long, palette[id]];
  }
}

// MCEdit: numeric ids from before 1.13, where every carpet is block 171
function* legacyBlocks(root) {
  const [width, height, long] = [root.Width & 0xffff, root.Height & 0xffff, root.Length & 0xffff];
  checkSize(width, height, long);
  if (root.Blocks.length < width * height * long) throw invalid('The schematic file is damaged.');
  for (let index = 0; index < width * height * long; index += 1) {
    const name = root.Blocks[index] === 171 ? `${COLORS[(root.Data?.[index] || 0) & 15]}_carpet` : null;
    yield [index % width, Math.floor(index / (width * long)), Math.floor(index / width) % long, name];
  }
}

// Structure blocks and mapartcraft
function* structureBlocks(root) {
  const palette = root.palette.map(entry => entry?.Name);
  checkSize(...root.size);
  for (const block of root.blocks) yield [...block.pos, palette[block.state]];
}

function readBlocks(root) {
  if (root.Regions) return litematicBlocks(root);
  const schematic = root.Schematic || root;
  if (Buffer.isBuffer(schematic.Blocks)) return legacyBlocks(schematic);
  if (schematic.Palette || schematic.Blocks?.Palette) return spongeBlocks(schematic);
  if (Array.isArray(root.blocks) && Array.isArray(root.palette) && Array.isArray(root.size)) return structureBlocks(root);
  throw invalid('Unknown schematic format. Upload .litematic, .schem, .schematic or .nbt.');
}

function openSchematic(file) {
  let data = file;
  if (file[0] === 0x1f && file[1] === 0x8b) {
    try {
      data = zlib.gunzipSync(file, { maxOutputLength: MAX_UNPACKED_BYTES });
    } catch {
      throw invalid('The schematic file cannot be unpacked.');
    }
  }
  return readNbt(data);
}

/** The maps in a schematic: { tilesX, tilesZ, tiles, counts }. */
function parseMapartSchematic(file) {
  if (!Buffer.isBuffer(file) || file.length < 4) throw invalid('The schematic file is empty.');
  const root = openSchematic(file);
  const colors = new Map();
  const colorOf = name => {
    let color = colors.get(name);
    if (color === undefined) {
      const match = /^(?:minecraft:)?(\w+)_carpet(?:\[|$)/.exec(name || '');
      colors.set(name, color = match ? COLORS.indexOf(match[1]) : -1);
    }
    return color;
  };
  // Read twice, for the size and then for the colours: a list of the millions
  // of carpets in a big map art would take hundreds of megabytes
  let carpets = 0;
  let height = null;
  const min = { x: Infinity, z: Infinity };
  const max = { x: -Infinity, z: -Infinity };
  for (const [x, y, z, name] of readBlocks(root)) {
    if (colorOf(name) < 0) continue;
    if (height !== null && y !== height) throw invalid('Only flat map arts are supported: the carpets lie at different heights.');
    height = y;
    carpets += 1;
    min.x = Math.min(min.x, x);
    min.z = Math.min(min.z, z);
    max.x = Math.max(max.x, x);
    max.z = Math.max(max.z, z);
    if (carpets > MAP_SIZE * MAP_SIZE * MAX_TILES + MAP_SIZE * MAX_TILES) throw invalid(`At most ${MAX_TILES} maps in one schematic.`);
  }
  if (!carpets) throw invalid('There are no carpets in this schematic.');
  const width = max.x - min.x + 1;
  let length = max.z - min.z + 1;
  // Map art generators add a row north of the map, which only sets its shading
  if (length % MAP_SIZE === 1 && length > 1) {
    min.z += 1;
    length -= 1;
  }
  if (width % MAP_SIZE || length % MAP_SIZE) {
    throw invalid(`The carpets cover ${width}x${length} blocks, but a map is 128x128 (or several of them side by side).`);
  }
  const [tilesX, tilesZ] = [width / MAP_SIZE, length / MAP_SIZE];
  if (tilesX * tilesZ > MAX_TILES) throw invalid(`At most ${MAX_TILES} maps in one schematic.`);
  if (Math.max(tilesX, tilesZ) > MAX_SIDE) throw invalid(`At most ${MAX_SIDE} maps in a row.`);
  const tiles = Array.from({ length: tilesX * tilesZ }, () => Buffer.alloc(MAP_SIZE * MAP_SIZE, '.'));
  const counts = new Array(16).fill(0);
  for (const [x, , z, name] of readBlocks(root)) {
    const color = colorOf(name);
    if (color < 0) continue;
    const [column, row] = [x - min.x, z - min.z];
    if (row < 0) continue;
    const tile = Math.floor(row / MAP_SIZE) * tilesX + Math.floor(column / MAP_SIZE);
    tiles[tile][(row % MAP_SIZE) * MAP_SIZE + column % MAP_SIZE] = color.toString(16).charCodeAt(0);
    counts[color] += 1;
  }
  return { tilesX, tilesZ, tiles: tiles.map(tile => tile.toString('latin1')), counts };
}

/** The picture of a schematic as raw RGBA, a pixel for each carpet. */
function drawMapart({ tilesX, tilesZ, tiles }) {
  const width = tilesX * MAP_SIZE;
  const height = tilesZ * MAP_SIZE;
  const data = Buffer.alloc(width * height * 4);
  tiles.forEach((tile, number) => {
    const left = (number % tilesX) * MAP_SIZE;
    const top = Math.floor(number / tilesX) * MAP_SIZE;
    for (let index = 0; index < tile.length; index += 1) {
      const color = RGB[parseInt(tile[index], 16)];
      if (color === undefined) continue;
      const at = (top + (index >> 7)) * width + left + (index & 127);
      data.writeUInt32BE(color * 256 + 255, at * 4);
    }
  });
  return { width, height, data };
}

module.exports = { COLORS, RGB, drawMapart, openSchematic, parseMapartSchematic, readBlocks };
