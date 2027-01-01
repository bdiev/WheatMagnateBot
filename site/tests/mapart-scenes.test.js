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
assert.deepEqual(offered.splice(0, 2).map(([key]) => key), ['own', 'new'], 'first the places made up for the map art');
assert.deepEqual(offered, Object.entries(scenes).map(([key, scene]) => [key, scene.name]));

// The picture of the textures has a place for each: 16 in a row, below the clouds
const atlas = fs.readFileSync(path.join(publicDir, 'mapart-blocks.png'));
assert.deepEqual([atlas.readUInt32BE(16), atlas.readUInt32BE(20)], [256, 256 + Math.ceil(TEXTURES.length / 16) * 16]);
assert.ok(BLOCKS.length <= 256, 'a block fits in a byte');

// Every scene says only what the shader knows, and builds a world with its wall and lamps
const render = fs.readFileSync(path.join(publicDir, 'mapart-render.js'), 'utf8');
const known = render.slice(render.indexOf('const SKY = {'), render.indexOf('const uniformsOf'));
const view = { tilesX: 2, tilesZ: 3, margin: 1, camera: [0.13, 2.77, 5.45], lookout: 0.83 };
// So does every place made up from a number, and the same number is the same place
require(path.join(publicDir, 'mapart-places.js'));
const { makePlace } = globalThis.mapartScenes;
const places = Array.from({ length: 24 }, (_, number) => makePlace(number + 1));
assert.ok(new Set(places.map(place => place.title)).size > 20, 'the places differ');
assert.equal(makePlace(7).title, places[6].title);
const sum = scene => buildScene(scene, view).world.reduce((all, cell) => (Math.imul(all, 31) + cell) | 0, 0);
assert.equal(sum(makePlace(7)), sum(places[6]));
assert.notEqual(sum(makePlace(8)), sum(places[6]));
for (const [key, scene] of [...Object.entries(scenes), ...places.map(place => [place.title, place])]) {
  for (const name of Object.keys(scene.sky)) assert.match(known, new RegExp(`\\b${name}:`), `${key}: the shader knows ${name}`);
  const { world, light } = buildScene(scene, view);
  assert.equal(world.length, WORLD * WORLD * TALL);
  const at = (x, y, z) => ((y + 22) * WORLD + z + WORLD / 2) * WORLD + x + WORLD / 2;
  for (let x = -1; x <= 2; x += 1) for (let y = 0; y <= 4; y += 1) assert.ok(world[at(x, y, -1)] < 32768, `${key}: the wall is whole`);
  for (const x of [-2, 3]) assert.ok(light[at(x, 3, -1)] & 15, `${key}: the lamps shine`);
  for (let y = 1; y <= 3; y += 1) for (let x = 0; x < 2; x += 1) assert.ok(world[at(x, y, 0)] >= 32768, `${key}: nothing stands before the picture`);
}

// Each picture is taken from another side: the map art is always whole, large and seen from the front
require(path.join(publicDir, 'mapart-render.js'));
const { placeCamera, seesPicture } = globalThis.mapartScenes;
let last = 7;
const random = () => { last = (last * 48271) % 2147483647; return last / 2147483647; };
for (const [tilesX, tilesZ] of [[1, 1], [2, 3], [3, 2], [8, 1], [1, 8], [8, 8], [12, 20], [20, 12], [20, 20]]) {
  const shots = Array.from({ length: 200 }, () => placeCamera(tilesX, tilesZ, 16 / 9, random));
  for (const { camera, project } of shots) {
    const corners = [[0, 0], [tilesX, 0], [0, tilesZ], [tilesX, tilesZ]].map(([x, y]) => project([x, 1 + y, 0]));
    assert.ok(corners.every(([x, y]) => Math.abs(x) <= 0.95 && Math.abs(y) <= 0.95), 'the whole picture is in sight');
    const size = axis => (Math.max(...corners.map(corner => corner[axis])) - Math.min(...corners.map(corner => corner[axis]))) / 2;
    assert.ok(Math.max(size(0) / 0.36, size(1) / 0.42) >= 1, `${tilesX}x${tilesZ}: large enough, not ${size(0)} by ${size(1)}`);
    assert.ok(camera[2] / Math.hypot(camera[0] - tilesX / 2, camera[2]) > 0.8, 'never from the side');
    assert.ok(camera[1] >= 1.4);
  }
  assert.ok(new Set(shots.map(({ side }) => side)).size === 2);
}
{
  const { world } = buildScene(places[0], view);
  assert.equal(seesPicture(world, view.camera, 2, 3, 1), true);
  world[((2 + 22) * WORLD + 2 + WORLD / 2) * WORLD + WORLD / 2] = 1;
  assert.equal(seesPicture(world, view.camera, 2, 3, 1), false, 'a block in front of the picture');
}

console.log('Mapart scene tests passed');
