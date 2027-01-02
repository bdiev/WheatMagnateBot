'use strict';

/**
 * Makes map-colors.json, the colours the explorer draws its map with, from an
 * unpacked client jar: node features/areaExplorer/build-map-colors.js <folder with assets/ and data/>
 *
 * blocks: name -> [r, g, b, tint] of the face seen from above; tint 0 none, 1 grass, 2 leaves, 3 water.
 * biomes: name -> [grass, leaves, water] as 0xRRGGBB.
 */

const fs = require('node:fs');
const path = require('node:path');
const sharp = require('sharp');

const root = process.argv[2];
const assets = path.join(root, 'assets', 'minecraft');
const json = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const local = id => String(id).replace(/^minecraft:/, '');
const FACES = ['up', 'top', 'end', 'all', 'platform', 'pane', 'wool', 'texture', 'cross', 'plant', 'side', 'particle'];
const GRASS = /^(grass_block|short_grass|tall_grass|fern|large_fern|sugar_cane|potted_fern)$/;
const LEAVES = /^(oak|jungle|acacia|dark_oak|mangrove)_leaves$|^vine$/;
const FIXED = { birch_leaves: 0x80a755, spruce_leaves: 0x619961, lily_pad: 0x208030 };
// Drawn by code, not by a model
const ENTITY = {
  water: 'water_still', lava: 'lava_still', chest: 'oak_planks', trapped_chest: 'oak_planks', ender_chest: 'obsidian',
  end_portal: 'black_concrete', end_gateway: 'black_concrete', conduit: 'prismarine', decorated_pot: 'terracotta', bubble_column: 'water_still'
};

function texturesOf(model, found = {}) {
  const data = json(path.join(assets, 'models', `${local(model)}.json`));
  for (const [key, value] of Object.entries(data.textures || {})) found[key] ??= value;
  return data.parent && !data.parent.includes('builtin') ? texturesOf(data.parent, found) : found;
}

function textureOf(name) {
  if (ENTITY[name]) return `block/${ENTITY[name]}`;
  const colour = name.match(/^(.+)_(bed|shulker_box|banner|wall_banner)$/);
  if (colour) return `block/${colour[2] === 'shulker_box' ? name : `${colour[1]}_wool`}`;
  const state = json(path.join(assets, 'blockstates', `${name}.json`));
  const first = value => (Array.isArray(value) ? value[0] : value);
  const model = state.variants ? first(Object.values(state.variants)[0]).model : first(state.multipart[0].apply).model;
  const textures = texturesOf(model);
  let texture = FACES.map(face => textures[face]).find(Boolean) || Object.values(textures)[0];
  while (texture?.startsWith('#')) texture = textures[texture.slice(1)];
  return texture && local(texture);
}

async function average(texture) {
  const { data } = await sharp(path.join(assets, 'textures', `${texture}.png`)).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const sum = [0, 0, 0, 0];
  for (let i = 0; i < data.length; i += 4) {
    const a = data[i + 3];
    sum[0] += data[i] * a; sum[1] += data[i + 1] * a; sum[2] += data[i + 2] * a; sum[3] += a;
  }
  return sum[3] ? sum.slice(0, 3).map(value => Math.round(value / sum[3])) : null;
}

async function main() {
  const blocks = {};
  for (const file of fs.readdirSync(path.join(assets, 'blockstates'))) {
    const name = file.slice(0, -5);
    try {
      let rgb = await average(textureOf(name));
      if (!rgb) continue;
      const fixed = FIXED[name];
      if (fixed) rgb = rgb.map((value, i) => Math.round(value * ((fixed >> (16 - 8 * i)) & 255) / 255));
      const tint = GRASS.test(name) ? 1 : LEAVES.test(name) ? 2 : name === 'water' || name === 'bubble_column' ? 3 : 0;
      blocks[name] = tint ? [...rgb, tint] : rgb;
    } catch (error) { console.error(name, error.message); }
  }

  const biomes = {};
  const maps = {};
  for (const kind of ['grass', 'foliage']) {
    maps[kind] = await sharp(path.join(assets, 'textures', 'colormap', `${kind}.png`)).removeAlpha().raw().toBuffer();
  }
  const folder = path.join(root, 'data', 'minecraft', 'worldgen', 'biome');
  for (const file of fs.readdirSync(folder)) {
    const { temperature, downfall, effects } = json(path.join(folder, file));
    const t = Math.min(1, Math.max(0, temperature));
    const d = Math.min(1, Math.max(0, downfall)) * t;
    const at = (Math.floor((1 - d) * 255) * 256 + Math.floor((1 - t) * 255)) * 3;
    const mapped = kind => maps[kind].readUIntBE(at, 3);
    let grass = effects.grass_color ?? mapped('grass');
    if (effects.grass_color_modifier === 'dark_forest') grass = ((grass & 0xfefefe) + 0x28340a) >> 1;
    if (effects.grass_color_modifier === 'swamp') grass = 0x6a7039;
    biomes[file.slice(0, -5)] = [grass, effects.foliage_color ?? mapped('foliage'), effects.water_color];
  }
  fs.writeFileSync(path.join(__dirname, 'map-colors.json'), JSON.stringify({ blocks, biomes }));
  console.log(Object.keys(blocks).length, 'blocks', Object.keys(biomes).length, 'biomes');
}

main();
