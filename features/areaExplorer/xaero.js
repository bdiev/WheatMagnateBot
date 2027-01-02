'use strict';

/**
 * Reads the chunks a bot sees the way Xaero's World Map does on a player's PC:
 * the same block on top, the same water, ice and glass over it, its light and
 * biome. site/xaero-files.js keeps them and makes them into Xaero's own files,
 * which OnFocus merges into the player's map.
 */

// How Xaero takes a block: [1] looks through it, [2, opacity] lays it over what is under it; the rest are seen
const KINDS = require('./xaero-blocks.json');
const { packRecords } = require('../../site/xaero-files');
const { createBiomeBorders } = require('./biome-borders');

const INVISIBLE = 1;
const OVERLAY = 2;
// A region is sent once it has been left alone this long, or has waited this long
const QUIET_MS = 20_000;
const WAIT_MS = 120_000;

const utf = text => {
  const body = Buffer.from(text, 'utf8');
  const out = Buffer.alloc(2 + body.length);
  out.writeUInt16BE(body.length, 0);
  body.copy(out, 2);
  return out;
};
const stringTag = (name, value) => Buffer.concat([Buffer.from([8]), utf(name), utf(value)]);

/** A block state as the game's NbtHelper writes it: its name, and its properties if it has any. */
function stateNbt(name, properties = {}) {
  const parts = [Buffer.from([10]), utf(''), stringTag('Name', `minecraft:${name}`)];
  const entries = Object.entries(properties);
  if (entries.length) {
    parts.push(Buffer.from([10]), utf('Properties'));
    for (const [key, value] of entries) parts.push(stringTag(key, String(value)));
    parts.push(Buffer.from([0]));
  }
  parts.push(Buffer.from([0]));
  return Buffer.concat(parts);
}

/**
 * Reads chunks as Xaero does, for the blocks of one version of the game. seed, the hash of the world's
 * (biome-borders.js), and columnAt(cx, cz), the chunks round one, give biomes their borders.
 */
function createXaeroReader({ registry, seed = null, columnAt = () => null }) {
  const Block = require('prismarine-block')(registry);
  const kinds = new Map();
  const at = { x: 0, y: 0, z: 0 };
  const biomeAt = seed === null ? null : createBiomeBorders(seed);
  const water = registry.blocksByName.water;

  /** What Xaero makes of a state: null (looked through), or { state, nbt, overlay, opacity, water, wet }. */
  function kindOf(state) {
    let kind = kinds.get(state);
    if (kind !== undefined) return kind;
    const block = registry.blocksByStateId[state];
    // Still or flowing, water is one layer
    if (block === water && state !== water.defaultState) {
      kinds.set(state, kind = kindOf(water.defaultState));
      return kind;
    }
    const [what = 0, opacity = 0] = KINDS[block?.name] || [];
    const properties = block && state ? Block.fromStateId(state, 0).getProperties() : {};
    // The water a plant, a slab or a fence stands in is seen first
    const wet = block && block.name !== 'water' && (properties.waterlogged === true || /^(seagrass|tall_seagrass|kelp|kelp_plant|bubble_column)$/.test(block.name));
    kind = !block || block.name.endsWith('air') ? null : {
      state, solid: what === 0, overlay: what === OVERLAY, opacity, water: block.name === 'water', grass: block.name === 'grass_block', wet,
      // Water and lava are kept as they are still, however they flow
      nbt: what === INVISIBLE ? null : stateNbt(block.name, block.name === 'water' ? { level: '0' } : properties)
    };
    if (kind && what === INVISIBLE && !wet) kind = null;
    kinds.set(state, kind);
    return kind;
  }
  const waterKind = () => kindOf(water.defaultState);

  /** The biomes a chunk and the ones next to it keep, as stored(qx, qy, qz): its own in place of a chunk not there. */
  function biomesRound(cx, cz, column) {
    const near = new Map([[`${cx},${cz}`, column]]);
    const low = (column.minY || 0) >> 2;
    const high = low + (column.sections?.length || 1) * 4 - 1;
    const place = { x: 0, y: 0, z: 0 };
    return (qx, qy, qz) => {
      const key = `${qx >> 2},${qz >> 2}`;
      let from = near.get(key);
      if (from === undefined) near.set(key, from = columnAt(qx >> 2, qz >> 2) || null);
      const inside = (q, c) => (from ? q & 3 : Math.max(0, Math.min(3, q - c * 4))) * 4;
      place.x = inside(qx, cx); place.z = inside(qz, cz);
      place.y = Math.max(low, Math.min(high, qy)) * 4;
      return (from || column).getBiome(place);
    };
  }

  /**
   * Gives visit(x, z, pixel) each of a chunk's columns, x by x: pixel.solid, the block seen (null: none),
   * y, top: its height and that of the highest block over it, light, biome (its id), overlays: [{ kind, light, opacity }].
   * False for an empty chunk.
   */
  function eachPixel(cx, cz, column, visit) {
    const sections = column.sections || [];
    let highest = sections.length - 1;
    while (highest >= 0 && !sections[highest]?.solidBlockCount) highest -= 1;
    if (highest < 0) return false;
    const minY = column.minY || 0;
    const stored = biomeAt && biomesRound(cx, cz, column);
    for (let x = 0; x < 16; x += 1) {
      for (let z = 0; z < 16; z += 1) {
        at.x = x; at.z = z;
        const overlays = [];
        let top = minY;
        let solid = null;
        let y = minY + highest * 16 + 15;
        const over = (kind, height) => {
          const last = overlays[overlays.length - 1];
          if (last?.kind === kind) { last.opacity = Math.min(15, last.opacity + kind.opacity); return; }
          if (!overlays.length || height > top) top = Math.max(top, height);
          // Xaero keeps ten at most
          if (overlays.length < 10) { at.y = height + 1; overlays.push({ kind, light: column.getBlockLight(at) & 15, opacity: Math.min(15, kind.opacity) }); }
        };
        for (; y >= minY; y -= 1) {
          const section = sections[(y - minY) >> 4];
          if (!section?.solidBlockCount) { y -= (y - minY) & 15; continue; }
          const kind = kindOf(section.data.get((((y - minY) & 15) << 8) | (z << 4) | x));
          if (!kind) continue;
          if (kind.wet) over(waterKind(), y);
          if (kind.overlay) over(kind, y);
          else if (kind.solid) { solid = kind; break; }
        }
        if (y < minY) y = minY;
        top = Math.max(top, y);
        at.y = y + 1;
        const light = solid ? column.getBlockLight(at) & 15 : 0;
        at.y = top;
        visit(x, z, { solid, y, top, light, biome: stored ? biomeAt(cx * 16 + x, top, cz * 16 + z, stored) : column.getBiome(at), overlays });
      }
    }
    return true;
  }

  return { eachPixel };
}

/** Writes chunks down as records, the way the site keeps them. */
function createXaeroWriter(world) {
  const { registry } = world;
  const reader = createXaeroReader(world);

  /**
   * A chunk's record: [u8 x, u8 z][u8 states][their NBT, u16 length each][u8 biomes][their names]
   * then 256 pixels, x by x: [u8 state, i16 height, i16 top, u8 light, u8 biome, u8 overlays]
   * and for each overlay [u8 state or 255 for water, u8 light, u8 opacity]. null for an empty one.
   */
  function encodeChunk(cx, cz, column) {
    const states = new Map();
    const biomes = new Map();
    const indexOf = (map, key) => {
      let index = map.get(key);
      if (index === undefined) map.set(key, index = map.size);
      return index;
    };
    const out = [];
    const any = reader.eachPixel(cx, cz, column, (x, z, { solid, y, top, light, biome: id, overlays }) => {
      const biome = registry.biomes[id]?.name || 'plains';
      const pixel = Buffer.alloc(8 + overlays.length * 3);
      pixel[0] = indexOf(states, solid || 'air');
      pixel.writeInt16BE(y, 1);
      pixel.writeInt16BE(top, 3);
      pixel[5] = light;
      pixel[6] = indexOf(biomes, biome.includes(':') ? biome : `minecraft:${biome}`);
      pixel[7] = overlays.length;
      overlays.forEach(({ kind, light: glow, opacity }, i) => {
        pixel[8 + i * 3] = kind.water ? 255 : indexOf(states, kind);
        pixel[9 + i * 3] = glow;
        pixel[10 + i * 3] = opacity;
      });
      out.push(pixel);
    });
    // 255 is water's: a chunk with more kinds of blocks on its top than that does not exist
    if (!any || states.size > 254 || biomes.size > 255) return null;
    const head = [Buffer.from([cx & 31, cz & 31, states.size])];
    for (const kind of states.keys()) {
      const nbt = kind === 'air' ? stateNbt('air') : kind.grass ? Buffer.alloc(0) : kind.nbt;
      const length = Buffer.alloc(2);
      length.writeUInt16BE(nbt.length);
      head.push(length, nbt);
    }
    head.push(Buffer.from([biomes.size]), ...[...biomes.keys()].map(utf));
    return Buffer.concat([...head, ...out]);
  }

  return { encodeChunk };
}

/** The regions of one flight, sent part by part as they are drawn: the site puts the parts together. */
function createXaeroMap(world) {
  const writer = createXaeroWriter(world);
  const regions = new Map();

  function drawChunk(cx, cz, column, now = Date.now()) {
    const record = writer.encodeChunk(cx, cz, column);
    if (!record) return false;
    const x = cx >> 5;
    const z = cz >> 5;
    const key = `${x},${z}`;
    let region = regions.get(key);
    if (!region) regions.set(key, region = { x, z, records: new Map(), since: now, touched: now });
    region.records.set((cx & 31) << 5 | cz & 31, record);
    region.touched = now;
    return true;
  }

  /** put(x, z, packed) for each region due; one that could not be sent stays. */
  async function flush(put, { now = Date.now(), force = false } = {}) {
    for (const [key, region] of [...regions]) {
      if (!force && now - region.touched < QUIET_MS && now - region.since < WAIT_MS) continue;
      regions.delete(key);
      try {
        await put(region.x, region.z, packRecords(region.records.values()));
      } catch (error) {
        const since = regions.get(key);
        if (since) for (const [at, record] of since.records) region.records.set(at, record);
        regions.set(key, region);
        throw error;
      }
    }
  }

  return { drawChunk, flush, size: () => regions.size };
}

module.exports = { createXaeroMap, createXaeroReader, createXaeroWriter, stateNbt };
