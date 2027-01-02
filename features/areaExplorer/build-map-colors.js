'use strict';

/**
 * Makes map-colors.json, the colours the explorer draws its map with, from what
 * Xaero's World Map itself says in the game, with the resource packs in use:
 * node features/areaExplorer/build-map-colors.js <colors.tsv> <biomes.tsv>
 *
 * colors.tsv, a line for each block state in the game's own order:
 *   name, Xaero's texture colour (hex ARGB), the game's tint of it (hex; 10101 stands for the
 *   biome's grass, 20202 its leaves, 30303 its water), 1 if it gives light, 1 if it is a low block
 * biomes.tsv: name, grass, leaves, water.
 *
 * blocks: name -> [argb, tint, flags] or, if its states differ, a list of [how many states, argb, tint, flags];
 * tint 0 none, 1 grass, 2 leaves, 3 water; flags 1 glows, 2 low. biomes: name -> [grass, leaves, water].
 */

const fs = require('node:fs');
const path = require('node:path');

const TINTS = { '10101': 1, '20202': 2, '30303': 3, ffffffff: 0 };
// Grass tints their stems only, not the petals one sees from above
const PLAIN = new Set(['pink_petals', 'wildflowers']);
const lines = file => fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(line => line && !line.startsWith('#')).map(line => line.split('\t'));

const runs = {};
for (const [name, hex, tintHex, glows, low] of lines(process.argv[2])) {
  let argb = Number.parseInt(hex, 16);
  let tint = PLAIN.has(name) ? 0 : TINTS[tintHex];
  if (tint === undefined) {
    // A tint of its own, the same everywhere
    const fixed = Number.parseInt(tintHex, 16);
    const mixed = [16, 8, 0].map(shift => Math.trunc(Math.fround(((fixed >>> shift) & 255) * Math.fround(((argb >>> shift) & 255) / 255))));
    argb = ((argb >>> 24) * 2 ** 24) + mixed[0] * 65536 + mixed[1] * 256 + mixed[2];
    tint = 0;
  }
  const entry = [argb, tint, Number(glows) | Number(low) << 1];
  const list = runs[name] ||= [];
  const last = list.at(-1);
  if (last && last.slice(1).join() === entry.join()) last[0] += 1;
  else list.push([1, ...entry]);
}
const blocks = Object.fromEntries(Object.entries(runs).map(([name, list]) => [name, list.length === 1 ? list[0].slice(1) : list]));
const biomes = Object.fromEntries(lines(process.argv[3]).map(([name, ...tints]) => [name, tints.map(Number)]));
fs.writeFileSync(path.join(__dirname, 'map-colors.json'), `${JSON.stringify({ blocks, biomes })}\n`);
console.log(Object.keys(blocks).length, 'blocks', Object.keys(biomes).length, 'biomes');
