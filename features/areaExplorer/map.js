'use strict';

/**
 * Draws the chunks the bot sees as the site's map has them, and as Xaero's World
 * Map draws them on a player's PC with its settings as they come: the same
 * blocks (xaero.js), their colours (map-colors.json), the bottom of the water
 * seen through it, the slopes and the light. Regions of 512 x 512 blocks, a
 * pixel a block; the overworld by night too (the block light in the dark). The
 * site puts a region's new pixels over its old ones, so a region can be sent
 * part by part.
 *
 * The arithmetic is Xaero's (MapPixel, MapBlock, BiomeColorCalculator), cut to
 * whole numbers where it does: a pixel should come out as it does there.
 */

const COLORS = require('./map-colors.json');
const { swampGrass } = require('./swamp-noise');
const { createXaeroReader } = require('./xaero');

const SIZE = 512;
const NIGHT = '@night';
const NIGHT_LIGHT = 0.375;
const DEFAULT_COLOR = [0xff707070, 0, 0];
// Where there is no ground at all
const VOID_COLOR = [0xff0a0017, 0, 0];
const GLOWS = 1;
const LOW = 2;
const GRASS = 1;
// The light of the shade, by dimension
const SHADOWS = { overworld: [0.518, 0.678, 1], the_nether: [1, 0, 0] };
const NO_STATE = 0xffff;
const UNKNOWN = 32767;
const { fround } = Math;
const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
/** How bright a block is in the light it gets, its own or the sun's. */
const brightnessOf = light => fround((9 + light) / 24);

/** The light that falls on a slope: how much higher a pixel is than its north and its north-west one. */
function directLight(vertical, diagonal, most) {
  if (vertical < 0) return 0;
  if (vertical === 1 && diagonal === 1) return most;
  const cos = (1 + vertical) / Math.sqrt((vertical - diagonal) ** 2 + 1 + vertical ** 2) / Math.SQRT2;
  return Math.ceil(fround(fround(cos) * 10)) / 10 * most * 0.88388;
}

function createMap({ registry, dimension, seed, columnAt }) {
  const overworld = dimension === 'overworld';
  const shadow = SHADOWS[dimension] || [1, 1, 1];
  const reader = createXaeroReader({ registry, seed, columnAt });
  const regions = new Map();
  const colors = new Map();
  const mixes = new Map();
  const biomes = new Map();
  // Each way blocks lie over others, once: pixels hold its number, 0 for none
  const overlays = [null];
  const overlayNumbers = new Map();

  /** [argb, tint, flags] of a state. */
  function colorOf(state) {
    let color = colors.get(state);
    if (!color) {
      const block = registry.blocksByStateId[state];
      color = COLORS.blocks[block?.name] || DEFAULT_COLOR;
      if (!block || block.name.endsWith('air')) color = VOID_COLOR;
      else if (Array.isArray(color[0])) {
        let left = state - block.minStateId;
        color = (color.find(([count]) => (left -= count) < 0) || color.at(-1)).slice(1);
      }
      colors.set(state, color);
    }
    return color;
  }

  function biomeOf(id) {
    let biome = biomes.get(id);
    if (!biome) {
      const name = String(registry.biomes[id]?.name || '').replace(/^minecraft:/, '');
      biome = { tints: COLORS.biomes[name] || COLORS.biomes.river, swamp: /^(mangrove_)?swamp$/.test(name) };
      biomes.set(id, biome);
    }
    return biome;
  }

  function regionAt(x, z) {
    const key = `${x},${z}`;
    let region = regions.get(key);
    if (!region) {
      region = {
        x, z, states: new Uint16Array(SIZE * SIZE).fill(NO_STATE), heights: new Int16Array(SIZE * SIZE), lights: new Uint8Array(SIZE * SIZE),
        biomes: new Uint16Array(SIZE * SIZE), overlays: new Uint16Array(SIZE * SIZE),
        // As drawn: red, green, blue, and the light it has at night
        drawn: new Uint8Array(SIZE * SIZE * 4), stale: new Set(), dirty: false, touchedAt: 0
      };
      regions.set(key, region);
    }
    return region;
  }

  function overlayNumber(list) {
    if (!list.length) return 0;
    const key = list.map(({ kind, light, opacity }) => `${kind.state},${light},${opacity}`).join();
    let number = overlayNumbers.get(key);
    if (number === undefined) {
      number = overlays.length;
      // More ways than a number can say do not come up; such a pixel would show what is under it
      if (number > 0xffff) return 0;
      overlays.push(list.map(({ kind, light, opacity }) => ({ state: kind.state, light, opacity })));
      overlayNumbers.set(key, number);
    }
    return number;
  }

  /** A chunk in a region is to be drawn (again): the region is to be sent. */
  function spoil(cx, cz) {
    const region = regions.get(`${cx >> 5},${cz >> 5}`);
    const x = cx & 31;
    const z = cz & 31;
    if (!region || region.states[z * 16 * SIZE + x * 16] === NO_STATE) return;
    region.stale.add(z << 5 | x);
    region.dirty = true;
  }

  function drawChunk(cx, cz, column, now = Date.now()) {
    let region = null;
    const corner = (cz & 31) * 16 * SIZE + (cx & 31) * 16;
    const any = reader.eachPixel(cx, cz, column, (x, z, pixel) => {
      region ||= regionAt(cx >> 5, cz >> 5);
      const i = corner + z * SIZE + x;
      const state = pixel.solid ? pixel.solid.state : 0;
      region.states[i] = state;
      region.heights[i] = pixel.y - (pixel.solid && colorOf(state)[2] & LOW ? 1 : 0);
      region.lights[i] = pixel.light;
      region.biomes[i] = pixel.biome;
      region.overlays[i] = overlayNumber(pixel.overlays);
    });
    if (!any) return false;
    region.touchedAt = now;
    // Its edges show in the chunks round it too: their slopes and the green of their grass
    for (let dz = -1; dz <= 1; dz += 1) for (let dx = -1; dx <= 1; dx += 1) spoil(cx + dx, cz + dz);
    return true;
  }

  /** value(list, i) of the pixel dx, dz off one, in the next region if need be; undefined if it is not known. */
  function beside(region, x, z, list) {
    let from = region;
    if (x < 0 || z < 0 || x >= SIZE || z >= SIZE) from = regions.get(`${region.x + (x >> 9)},${region.z + (z >> 9)}`);
    const i = (z & 511) * SIZE + (x & 511);
    return from && from.states[i] !== NO_STATE ? from[list][i] : undefined;
  }

  function tintAt(biome, tint, x, z) {
    return tint === GRASS && biome.swamp ? swampGrass(x, z) : biome.tints[tint - 1];
  }

  /** A biome's tint at a pixel, blended with the four pixels round it. */
  function tintOf(region, x, z, tint) {
    const wx = region.x * SIZE + x;
    const wz = region.z * SIZE + z;
    const own = region.biomes[z * SIZE + x];
    const west = beside(region, x - 1, z, 'biomes') ?? -1;
    const east = beside(region, x + 1, z, 'biomes') ?? -1;
    const north = beside(region, x, z - 1, 'biomes') ?? -1;
    const south = beside(region, x, z + 1, 'biomes') ?? -1;
    const biome = biomeOf(own);
    const same = id => id === -1 || id === own;
    if (same(west) && same(east) && same(north) && same(south) && !(biome.swamp && tint === GRASS)) return tintAt(biome, tint, wx, wz);
    let red = 0;
    let green = 0;
    let blue = 0;
    let total = 0;
    const add = (id, px, pz) => {
      if (id === -1) return;
      const color = tintAt(biomeOf(id), tint, px, pz);
      red += color & 0xff0000; green += color & 0xff00; blue += color & 0xff; total += 1;
    };
    add(own, wx, wz); add(west, wx - 1, wz); add(east, wx + 1, wz); add(north, wx, wz - 1); add(south, wx, wz + 1);
    return ((red / total) & 0xff0000) | ((green / total) & 0xff00) | Math.trunc(blue / total);
  }

  /** A state's own colour where it stands: [red, green, blue], tinted, brighter if it glows. */
  function mixOf(state, color, region, x, z) {
    const tint = color[1] ? tintOf(region, x, z, color[1]) : 0xffffff;
    const key = state * 0x1000000 + tint;
    let mix = mixes.get(key);
    if (!mix) {
      mix = [16, 8, 0].map(shift => Math.trunc(fround(((tint >>> shift) & 255) * fround(((color[0] >>> shift) & 255) / 255))));
      if (color[2] & GLOWS) {
        const brighter = Math.max(1, fround(407 / (mix[0] + mix[1] + mix[2])));
        mix = mix.map(value => Math.trunc(fround(value * brighter)));
      }
      if (mixes.size > 20_000) mixes.clear();
      mixes.set(key, mix);
    }
    return mix;
  }

  /** How much higher a pixel is than the ones north and north-west of it: [vertical, diagonal], null if not known. */
  function slopeOf(region, px, pz) {
    let x = px;
    let z = pz;
    for (;;) {
      const height = region.heights[z * SIZE + x];
      const north = beside(region, x, z - 1, 'heights') ?? UNKNOWN;
      const corner = beside(region, x - 1, z - 1, 'heights') ?? UNKNOWN;
      if (north !== UNKNOWN && corner !== UNKNOWN) return [clamp(height - north, -128, 127), clamp(height - corner, -128, 127)];
      // At the edge of what is known the next pixel's slope is taken
      const nextX = (x & 15) < 15 ? x + 1 : x;
      const nextZ = (z & 15) < 15 ? z + 1 : z;
      if (nextX === x && nextZ === z) return [0, 0];
      x = nextX; z = nextZ;
    }
  }

  function paint(region, x, z) {
    const i = z * SIZE + x;
    const state = region.states[i];
    const color = colorOf(state);
    const ground = color !== VOID_COLOR;
    const glows = Boolean(color[2] & GLOWS);
    const mix = mixOf(state, color, region, x, z);
    let light = glows ? 15 : region.lights[i];
    let over = null;
    let through = 1;
    let base = 1;
    if (region.overlays[i]) {
      let sun = 15;
      over = [0, 0, 0];
      overlays[region.overlays[i]].forEach((overlay, number) => {
        const its = colorOf(overlay.state);
        const top = mixOf(overlay.state, its, region, x, z);
        if (!number) light = overlay.light;
        const solid = fround((its[0] >>> 24 || 127) / 255);
        const share = fround(fround(brightnessOf(Math.max(sun, overlay.light)) * solid) * through);
        for (let c = 0; c < 3; c += 1) over[c] = Math.trunc(fround(over[c] + fround(top[c] * share)));
        sun = Math.max(0, sun - overlay.opacity);
        through = fround(through * fround(1 - solid));
      });
      // The deeper the water, the darker its bottom
      if (ground && !glows) base = brightnessOf(Math.max(sun, region.lights[i]));
    }
    const out = region.drawn;
    const depth = ground && !glows ? clamp(fround(region.heights[i] / 63), fround(0.9), 1) : 1;
    const slope = ground ? slopeOf(region, x, z) : null;
    const white = slope && fround((glows ? 1 : 0.5) + directLight(slope[0], slope[1], glows ? 0.22222224 : 0.6666667));
    const colored = glows ? 0 : 0.2;
    for (let c = 0; c < 3; c += 1) {
      let bright = base;
      if (slope) bright = fround(bright * fround(fround(shadow[c] * colored) + white));
      bright = fround(bright * depth);
      out[i * 4 + c] = Math.min(255, Math.trunc(fround(fround(fround(mix[c] * bright) * through) + (over ? over[c] : 0))));
    }
    out[i * 4 + 3] = light ? Math.trunc(brightnessOf(light) * 255) : 0;
  }

  function paintChunk(region, number) {
    const left = (number & 31) * 16;
    const upper = (number >> 5) * 16;
    for (let z = upper; z < upper + 16; z += 1) for (let x = left; x < left + 16; x += 1) paint(region, x, z);
  }

  /** Draws what has changed in a region, a few milliseconds at a time: other bots live in this process too. */
  async function repaint(region, budget = 6) {
    let until = performance.now() + budget;
    for (const number of region.stale) {
      region.stale.delete(number);
      paintChunk(region, number);
      if (performance.now() > until) {
        await new Promise(resolve => { setTimeout(resolve, 2); });
        until = performance.now() + budget;
      }
    }
  }

  /** A region's pixels (RGBA), by day or as lit at night. */
  function pixels(region, night = false) {
    for (const number of region.stale) paintChunk(region, number);
    region.stale.clear();
    const out = Buffer.alloc(SIZE * SIZE * 4);
    const from = region.drawn;
    for (let i = 0, at = 0; i < SIZE * SIZE; i += 1, at += 4) {
      if (region.states[i] === NO_STATE) continue;
      const lit = night ? Math.max(from[at + 3] / 255, NIGHT_LIGHT) : 1;
      out[at] = Math.round(from[at] * lit);
      out[at + 1] = Math.round(from[at + 1] * lit);
      out[at + 2] = Math.round(from[at + 2] * lit);
      out[at + 3] = 255;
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
        await repaint(region);
        for (const night of overworld ? [false, true] : [false]) {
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
