'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const zlib = require('node:zlib');
const { parseMapartSchematic, COLORS } = require('../mapart-schematic');

const site = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(site, file), 'utf8').replace(/\r\n/g, '\n');
const app = read('public/app.js');
const html = read('public/index.html');
const server = read('server.js');

// ---------- A small NBT writer for the schematic files
const text = value => { const body = Buffer.from(value); const size = Buffer.alloc(2); size.writeUInt16BE(body.length); return Buffer.concat([size, body]); };
const int32 = value => { const out = Buffer.alloc(4); out.writeInt32BE(value); return out; };
const int16 = value => { const out = Buffer.alloc(2); out.writeInt16BE(value); return out; };
const tag = (type, body) => ({ type, body });
const int = value => tag(3, int32(value));
const short = value => tag(2, int16(value));
const string = value => tag(8, text(value));
const bytes = value => tag(7, Buffer.concat([int32(value.length), value]));
const compound = entries => tag(10, Buffer.concat([
  ...Object.entries(entries).map(([name, value]) => Buffer.concat([Buffer.from([value.type]), text(name), value.body])), Buffer.from([0])
]));
const list = (type, items) => tag(9, Buffer.concat([Buffer.from([items.length ? type : 0]), int32(items.length), ...items.map(item => item.body)]));
const longs = values => tag(12, Buffer.concat([int32(values.length), ...values.map(value => { const out = Buffer.alloc(8); out.writeBigUInt64BE(value); return out; })]));
const pack = root => zlib.gzipSync(Buffer.concat([Buffer.from([10]), text(''), root.body]));
const vector = (x, y, z) => compound({ x: int(x), y: int(y), z: int(z) });

// Two maps side by side with a shading row north of them; every colour used
const width = 256;
const length = 129;
const colorAt = (x, z) => (x * 7 + z * 3) % 16;
const palette = ['minecraft:air', ...COLORS.map(color => `minecraft:${color}_carpet`), 'minecraft:stone'];
const stateAt = (x, z) => (z === 0 ? 17 : x === 5 && z === 9 ? 0 : 1 + colorAt(x, z));

function check(file, label) {
  const { tilesX, tilesZ, tiles, counts } = parseMapartSchematic(file);
  assert.deepEqual([tilesX, tilesZ, tiles.length], [2, 1, 2], label);
  for (let z = 1; z < length; z += 1) {
    for (let x = 0; x < width; x += 1) {
      const cell = tiles[x >> 7][(z - 1) * 128 + (x & 127)];
      const expected = x === 5 && z === 9 ? '.' : colorAt(x, z).toString(16);
      if (cell !== expected) assert.fail(`${label}: ${x} ${z} is ${cell}, not ${expected}`);
    }
  }
  assert.equal(counts.reduce((sum, count) => sum + count, 0), 256 * 128 - 1, `${label} counts`);
}

// Litematica: 5 bits a block, packed across the borders of the longs, and a
// size that runs backwards on one axis
{
  const values = new Array(Math.ceil(width * length * 5 / 64)).fill(0n);
  for (let index = 0; index < width * length; index += 1) {
    const state = BigInt(stateAt(index % width, Math.floor(index / width)));
    const bit = index * 5;
    const word = Math.floor(bit / 64);
    values[word] = BigInt.asUintN(64, values[word] | state << BigInt(bit % 64));
    if (bit % 64 > 59) values[word + 1] |= state >> BigInt(64 - bit % 64);
  }
  check(pack(compound({
    Regions: compound({
      map: compound({
        Position: vector(255, 0, 0), Size: vector(-width, 1, length),
        BlockStatePalette: list(10, palette.map(name => compound({ Name: string(name) }))), BlockStates: longs(values)
      })
    })
  })), 'litematic');
}
// Sponge .schem
{
  const data = Buffer.from(Array.from({ length: width * length }, (_, index) => stateAt(index % width, Math.floor(index / width))));
  check(pack(compound({
    Version: int(2), Width: short(width), Height: short(1), Length: short(length),
    Palette: compound(Object.fromEntries(palette.map((name, index) => [name, int(index)]))), BlockData: bytes(data)
  })), 'schem');
}
// Structure block .nbt, as map art generators save it
const structure = blocks => pack(compound({
  size: list(3, [int(width), int(2), int(length)]),
  palette: list(10, palette.map(name => compound({ Name: string(name) }))),
  blocks: list(10, blocks.map(([x, y, z, state]) => compound({ pos: list(3, [int(x), int(y), int(z)]), state: int(state) })))
}));
const blocks = [];
for (let z = 0; z < length; z += 1) for (let x = 0; x < width; x += 1) blocks.push([x, 0, z, stateAt(x, z)]);
check(structure(blocks), 'structure');
assert.throws(() => parseMapartSchematic(structure([[0, 0, 0, 1], [1, 1, 0, 1]])), /flat map arts/);
assert.throws(() => parseMapartSchematic(structure([[0, 0, 0, 1]])), /128x128/);
assert.throws(() => parseMapartSchematic(structure([[0, 0, 0, 17]])), /no carpets/);
assert.throws(() => parseMapartSchematic(Buffer.from('not a schematic')));
assert.throws(() => parseMapartSchematic(Buffer.alloc(0)), /empty/);

// ---------- The tab
for (const id of app.match(/#mapartist[A-Z]\w+/g)) assert.ok(html.includes(`id="${id.slice(1)}"`), `the Mapartist tab has ${id}`);
for (const command of ['mapartist_toggle', 'mapartist_configure', 'mapartist_reset']) {
  assert.ok(html.includes(`data-bot-command="${command}"`), `${command} has a button`);
  assert.equal(server.split(`'${command}'`).length >= 3, true, `the server accepts ${command}`);
}
assert.ok(!/'mapartist_schematic',\n/.test(server), 'the schematic command only follows an upload');
assert.match(html, /<option value="mapartist">Mapartist<\/option>/);
assert.match(server, /async function getMapartistState\(currentUser, url\) \{\s*assertDatabase\(\);\s*assertBotOperator\(currentUser\);/);
assert.match(server, /'\/api\/mapartist\/schematic' && req\.method === 'POST'\) \{\s*assertBotOperator\(currentUser\);/);
assert.match(server, /account\.isDefault && changes\.role === 'mapartist'/);

// ---------- The archive
{
  const { RGB, drawMapart } = require('../mapart-schematic');
  const shown = [...app.slice(app.indexOf('const MAPARTIST_COLORS'), app.indexOf('const MAPARTIST_PLACES')).matchAll(/'#([0-9a-f]{6})'/g)].map(match => parseInt(match[1], 16));
  assert.deepEqual([...RGB], shown, 'archived pictures have the colours of the preview');
  const empty = '.'.repeat(128 * 128);
  const picture = drawMapart({ tilesX: 2, tilesZ: 1, tiles: [empty, `e${empty.slice(1)}`] });
  assert.deepEqual([picture.width, picture.height], [256, 128]);
  assert.equal(picture.data.readUInt32BE(128 * 4), 0x842c2cff);
  assert.equal(picture.data.readUInt32BE(0), 0, 'a cell without a carpet is clear');
  assert.match(server, /async function getMapartArchive\(currentUser, url\) \{\s*assertDatabase\(\);\s*assertBotOperator\(currentUser\);/);
  assert.match(server, /async function sendMapartPicture\(res, currentUser, id\) \{\s*assertDatabase\(\);\s*assertBotOperator\(currentUser\);/);
  for (const id of app.match(/#mapart(?:Dialog|Archive)\w*/g)) assert.ok(html.includes(`id="${id.slice(1)}"`), `the page has ${id}`);
  const scripts = [...app.matchAll(/loadMapartScript\('(\/[\w-]+\.js)\?v=\d+'\)/g)].map(match => match[1]);
  assert.deepEqual(scripts.sort(), ['/mapart-image.js', '/mapart-render.js', '/mapart-scenes.js']);
  for (const script of scripts) assert.ok(fs.existsSync(path.join(__dirname, '..', 'public', script)), `${script} is served`);
}

// ---------- A picture becomes a schematic the server reads back
{
  const page = { TextEncoder };
  vm.createContext(page);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'public', 'mapart-image.js'), 'utf8'), page);
  const { buildLitematic, matchCarpets } = page.mapartImage;
  const { RGB } = require('../mapart-schematic');
  const palette = RGB.map(color => [color >> 16, color >> 8 & 255, color & 255]);
  const all = palette.map((_, color) => color);
  // The colours of the carpets stay what they are, with any dithering
  const [wide, high] = [256, 128];
  const drawn = Uint8Array.from({ length: wide * high }, (_, index) => ((index % wide >> 4) + (Math.floor(index / wide) >> 4)) % 16);
  const pixels = new Uint8ClampedArray(wide * high * 4);
  drawn.forEach((color, index) => pixels.set([...palette[color], 255], index * 4));
  for (const dither of ['none', 'smooth']) assert.deepEqual([...matchCarpets(pixels, wide, high, { palette, allowed: all, dither })], [...drawn], dither);
  // Only allowed colours are used, and dithering keeps the average
  const grey = new Uint8ClampedArray(128 * 128 * 4).fill(120);
  for (const dither of ['none', 'smooth', 'pattern']) assert.ok(matchCarpets(grey, 128, 128, { palette, allowed: [0, 15], dither }).every(color => color === 0 || color === 15));
  const cells = matchCarpets(grey, 128, 128, { palette, allowed: [0, 15], dither: 'smooth' });
  // What hides in the shadows of a dark picture is still there in carpets
  const night = new Uint8ClampedArray(128 * 128 * 4);
  for (let index = 0; index < 128 * 128; index += 1) {
    const x = index % 128;
    night.set(x < 8 ? [250, 240, 220, 255] : (x >> 3) % 2 ? [44, 30, 14, 255] : [6, 8, 8, 255], index * 4);
  }
  const brown = fit => matchCarpets(night, 128, 128, { palette, allowed: all, fit }).filter(color => color === 12).length;
  assert.ok(brown(true) > 4000 && brown(true) > brown(false) * 1.5, `dark wood becomes brown carpets: ${brown(true)}, ${brown(false)} without fitting`);
  // A picture in the colours of the carpets is left alone
  assert.deepEqual([...matchCarpets(pixels, wide, high, { palette, allowed: all, fit: true })], [...drawn]);
  const average = cells.reduce((sum, color) => sum + palette[color][0], 0) / cells.length;
  assert.ok(Math.abs(average - 120) < 3, `dithered to ${average}`);
  assert.throws(() => matchCarpets(grey, 128, 128, { palette, allowed: [] }), /at least one/);
  const names = COLORS.map(color => `${color}_carpet`);
  for (const [picture, width] of [[drawn, wide], [cells, 128]]) {
    const { tilesX, tiles, counts } = parseMapartSchematic(zlib.gzipSync(buildLitematic(picture, width, 128, names, 'Закат')));
    assert.equal(tilesX, width / 128);
    assert.equal(counts.reduce((sum, count) => sum + count, 0), picture.length);
    picture.forEach((color, index) => {
      const x = index % width;
      if (tiles[x >> 7][Math.floor(index / width) * 128 + (x & 127)] !== color.toString(16)) assert.fail(`cell ${index}`);
    });
  }
  // The site's security policy lets pictures come from itself and data: only
  assert.ok(!/\.src = (?:url|URL\.createObjectURL)/.test(app.slice(app.indexOf('const MAPARTIST_COLORS'), app.indexOf('async function loadTrader'))), 'no picture is opened behind a blob: link');
  for (const id of app.match(/#mapartImage[A-Z]\w*/g)) assert.ok(html.includes(`id="${id.slice(1)}"`), `the converter has ${id}`);
}

// ---------- What the setup form sends
const start = app.indexOf('const MAPARTIST_COLORS');
const context = { state: { mapartistData: { config: {} }, mapartistDraft: null } };
vm.createContext(context);
vm.runInContext(app.slice(start, app.indexOf('function mapartistPlaceRow')) + '\nglobalThis.form = { mapartistConfigurePayload, mapartistAreaNote, mapartistFoundPlace };', context);
const plain = value => JSON.parse(JSON.stringify(value));
const corner = (x, y, z) => ({ x, y, z });
context.state.mapartistDraft = { start: corner('-64', '70', '-64'), end: corner('', '', ''), carpetChests: [corner('1', '2', '3'), corner('', '', '')], blocksPerSecond: '12' };
assert.deepEqual(plain(context.form.mapartistConfigurePayload()), {
  start: corner(-64, 70, -64), end: null, dropPoint: null, mapChest: null, paneChest: null, table: null, outputChest: null,
  carpetChests: [corner(1, 2, 3)], blocksPerSecond: 12
});
context.state.mapartistDraft.table = corner('1', '', '3');
assert.throws(() => context.form.mapartistConfigurePayload(), /Cartography table: give X, Y and Z/);
assert.match(context.form.mapartistAreaNote({ start: corner(10, 70, -100) }).text, /from -64 -192 to 63 -65/);
assert.equal(context.form.mapartistAreaNote({ start: corner(63, 70, 63), end: corner(-64, 70, -64) }).bad, undefined);
assert.equal(context.form.mapartistAreaNote({ start: corner(0, 70, 0), end: corner(127, 70, 127) }).bad, true);
// An empty row shows the place the bot found by itself
context.state.mapartistData.found = { table: corner(1, 2, 3) };
assert.deepEqual(plain(context.form.mapartistFoundPlace('table', {})), corner(1, 2, 3));
assert.equal(context.form.mapartistFoundPlace('mapChest', {}), null);
assert.equal(context.form.mapartistFoundPlace('dropPoint', {}), undefined);
assert.deepEqual(plain(context.form.mapartistFoundPlace('end', { start: corner(10, 70, -100) })), corner(63, 70, -65));
console.log('Mapartist site tests passed.');
