'use strict';

/**
 * Draws the chunks the bot sees as the site's map has them: regions of 512 x
 * 512 blocks, a pixel a block, seen from above, hills shaded; the overworld by
 * night too (the block light in the dark). The site puts a region's new pixels
 * over its old ones, so a region can be sent part by part.
 */

const COLORS = require('./map-colors.json');

const SIZE = 512;
const NIGHT = '@night';
const NIGHT_LIGHT = 0.375;
const DEFAULT_COLOR = [112, 112, 112];
const DEFAULT_TINT = [0x91bd59, 0x77ab2f, 0x3f76e4];
// Not drawn: what is under them is
const UNSEEN = /^(.*_)?air$|^(barrier|light|structure_void|short_grass|tall_grass|fern|large_fern|glass|tripwire|.*_(torch|button|pressure_plate|tulip|sapling)|torch|lever|ladder|.*rail|redstone_wire|dandelion|poppy|azure_bluet|oxeye_daisy|cornflower|allium|blue_orchid|lily_of_the_valley|dead_bush|seagrass|tall_seagrass|kelp|kelp_plant|glass_pane)$/;
const DARK = [0.72, 1, 1.14];

function createMap({ registry, dimension }) {
  const overworld = dimension === 'overworld';
  const regions = new Map();
  const kinds = new Map();
  const tints = new Map();
  const at = { x: 0, y: 0, z: 0 };

  // null: looked through; otherwise { rgb, tint, water }
  function kindOf(state) {
    let kind = kinds.get(state);
    if (kind === undefined) {
      const name = registry.blocksByStateId[state]?.name || 'air';
      const color = COLORS.blocks[name];
      kind = UNSEEN.test(name) ? null : { rgb: color || DEFAULT_COLOR, tint: color?.[3] || 0, water: name === 'water' || name === 'bubble_column' };
      // Plants in the water show as the water around them
      if (/^(seagrass|tall_seagrass|kelp|kelp_plant)$/.test(name)) kind = kindOf(registry.blocksByName.water.defaultState);
      kinds.set(state, kind);
    }
    return kind;
  }

  function tintOf(biome, tint) {
    let list = tints.get(biome);
    if (!list) {
      list = COLORS.biomes[String(registry.biomes[biome]?.name || '').replace(/^minecraft:/, '')] || DEFAULT_TINT;
      tints.set(biome, list);
    }
    return list[tint - 1];
  }

  function regionAt(x, z) {
    const key = `${x},${z}`;
    let region = regions.get(key);
    if (!region) {
      region = {
        x, z, rgb: new Uint8Array(SIZE * SIZE * 3), heights: new Int16Array(SIZE * SIZE),
        light: overworld ? new Uint8Array(SIZE * SIZE) : null, drawn: new Uint8Array(SIZE * SIZE), dirty: false, touchedAt: 0
      };
      regions.set(key, region);
    }
    return region;
  }

  function drawChunk(cx, cz, column, now = Date.now()) {
    const sections = column.sections || [];
    let top = sections.length - 1;
    while (top >= 0 && !sections[top]?.solidBlockCount) top -= 1;
    if (top < 0) return false;
    const minY = column.minY || 0;
    const topY = minY + top * 16 + 15;
    const region = regionAt(Math.floor(cx / 32), Math.floor(cz / 32));
    const left = (cx & 31) * 16;
    const upper = (cz & 31) * 16;
    for (let z = 0; z < 16; z += 1) {
      for (let x = 0; x < 16; x += 1) {
        at.x = x; at.z = z;
        let kind = null;
        let y = topY;
        for (; y >= minY; y -= 1) {
          const section = sections[(y - minY) >> 4];
          if (!section.solidBlockCount) { y -= (y - minY) & 15; continue; }
          kind = kindOf(section.data.get((((y - minY) & 15) << 8) | (z << 4) | x));
          if (kind) break;
        }
        if (!kind) continue;
        at.y = y;
        const pixel = (upper + z) * SIZE + left + x;
        let [r, g, b] = kind.rgb;
        if (kind.tint) {
          const tint = tintOf(column.getBiome(at), kind.tint);
          r = r * ((tint >> 16) & 255) / 255; g = g * ((tint >> 8) & 255) / 255; b = b * (tint & 255) / 255;
        }
        if (kind.water) {
          // The bottom shows through shallow water
          let depth = 0;
          let floor = kind;
          for (let deep = y - 1; deep >= minY && depth < 12; deep -= 1, depth += 1) {
            floor = kindOf(sections[(deep - minY) >> 4].data.get((((deep - minY) & 15) << 8) | (z << 4) | x));
            if (floor && !floor.water) break;
          }
          if (floor && !floor.water) {
            const share = Math.max(0, 0.4 - depth * 0.035);
            r += (floor.rgb[0] * 0.7 - r) * share; g += (floor.rgb[1] * 0.7 - g) * share; b += (floor.rgb[2] * 0.7 - b) * share;
          }
        }
        region.rgb[pixel * 3] = r; region.rgb[pixel * 3 + 1] = g; region.rgb[pixel * 3 + 2] = b;
        // Water is flat whatever its bottom is
        region.heights[pixel] = y;
        region.drawn[pixel] = 1;
        if (region.light) {
          at.y = y + 1;
          region.light[pixel] = column.getBlockLight(at);
        }
      }
    }
    region.dirty = true;
    region.touchedAt = now;
    return true;
  }

  /** A region's pixels (RGBA), a hill's north side darker and its south side lighter. */
  function pixels(region, night = false) {
    const out = Buffer.alloc(SIZE * SIZE * 4);
    const north = regions.get(`${region.x},${region.z - 1}`);
    for (let i = 0; i < SIZE * SIZE; i += 1) {
      if (!region.drawn[i]) continue;
      const above = i >= SIZE ? region : north;
      const j = i >= SIZE ? i - SIZE : i + SIZE * (SIZE - 1);
      const slope = above?.drawn[j] ? Math.sign(region.heights[i] - above.heights[j]) : 0;
      const shade = DARK[slope + 1] * (night ? Math.max(region.light[i] / 15, NIGHT_LIGHT) : 1);
      for (let c = 0; c < 3; c += 1) out[i * 4 + c] = Math.min(255, Math.round(region.rgb[i * 3 + c] * shade));
      out[i * 4 + 3] = 255;
    }
    return out;
  }

  /**
   * Sends what has been drawn since: put(dimension, x, z, png). A region that
   * cannot be sent stays to be sent; ones sent and left behind are let go.
   */
  async function flush(put, { now = Date.now(), keepMs = 60_000 } = {}) {
    const sharp = require('sharp');
    for (const region of [...regions.values()]) {
      if (!region.dirty) {
        if (now - region.touchedAt > keepMs) regions.delete(`${region.x},${region.z}`);
        continue;
      }
      region.dirty = false;
      try {
        for (const night of region.light ? [false, true] : [false]) {
          const png = await sharp(pixels(region, night), { raw: { width: SIZE, height: SIZE, channels: 4 } }).png({ compressionLevel: 3 }).toBuffer();
          await put(night ? dimension + NIGHT : dimension, region.x, region.z, png);
        }
      } catch (error) {
        region.dirty = true;
        throw error;
      }
    }
  }

  return { drawChunk, flush, pixels, regions, size: () => regions.size };
}

module.exports = { createMap, SIZE };
