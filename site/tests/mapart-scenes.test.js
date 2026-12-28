'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const publicDir = path.join(__dirname, '..', 'public');
require(path.join(publicDir, 'mapart-scenes.js'));
const { BLOCKS, TEXTURES, WORLD, TALL, scenes, buildScene } = globalThis.mapartScenes;

// The page offers every scene by its name
const html = fs.readFileSync(path.join(publicDir, 'index.html'), 'utf8');
const picker = html.slice(html.indexOf('id="mapartDialogScene"'), html.indexOf('</select>', html.indexOf('id="mapartDialogScene"')));
const offered = [...picker.matchAll(/<option value="(\w+)">([^<]+)<\/option>/g)].map(match => [match[1], match[2]]);
assert.deepEqual(offered, Object.entries(scenes).map(([key, scene]) => [key, scene.name]));

// The picture of the textures has a place for each: 16 in a row, below the clouds
const atlas = fs.readFileSync(path.join(publicDir, 'mapart-blocks.png'));
assert.deepEqual([atlas.readUInt32BE(16), atlas.readUInt32BE(20)], [256, 256 + Math.ceil(TEXTURES.length / 16) * 16]);
assert.ok(BLOCKS.length <= 256, 'a block fits in a byte');

// Every scene says only what the shader knows, and builds a world with its wall and lamps
const render = fs.readFileSync(path.join(publicDir, 'mapart-render.js'), 'utf8');
const known = render.slice(render.indexOf('const SKY = {'), render.indexOf('const uniformsOf'));
const view = { tilesX: 2, tilesZ: 3, margin: 1, camera: [0.13, 2.77, 5.45], lookout: 0.83 };
for (const [key, scene] of Object.entries(scenes)) {
  for (const name of Object.keys(scene.sky)) assert.match(known, new RegExp(`\\b${name}:`), `${key}: the shader knows ${name}`);
  const { world, light } = buildScene(key, view);
  assert.equal(world.length, WORLD * WORLD * TALL);
  const at = (x, y, z) => ((y + 22) * WORLD + z + WORLD / 2) * WORLD + x + WORLD / 2;
  for (let x = -1; x <= 2; x += 1) for (let y = 0; y <= 4; y += 1) assert.ok(world[at(x, y, -1)] < 32768, `${key}: the wall is whole`);
  for (const x of [-2, 3]) assert.ok(light[at(x, 3, -1)] & 15, `${key}: the lamps shine`);
  for (let y = 1; y <= 3; y += 1) for (let x = 0; x < 2; x += 1) assert.ok(world[at(x, y, 0)] >= 32768, `${key}: nothing stands before the picture`);
}

console.log('Mapart scene tests passed');
