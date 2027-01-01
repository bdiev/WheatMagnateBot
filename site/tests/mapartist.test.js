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

// A big map art: 12x20 maps are taken, more than 400 are not
{
  const big = (wide, high) => pack(compound({
    Version: int(2), Width: short(wide * 128), Height: short(1), Length: short(high * 128),
    Palette: compound({ 'minecraft:red_carpet': int(0) }), BlockData: bytes(Buffer.alloc(wide * high * 128 * 128))
  }));
  const { tilesX, tilesZ, tiles, counts } = parseMapartSchematic(big(12, 20));
  assert.deepEqual([tilesX, tilesZ, tiles.length, counts[14]], [12, 20, 240, 240 * 128 * 128]);
  assert.throws(() => parseMapartSchematic(big(20, 21)), /At most 400 maps/);
  assert.throws(() => parseMapartSchematic(big(101, 1)), /At most 100 maps in a row/);
  const limit = (source, name) => source.match(new RegExp(`const ${name} = (\\d+);`))[1];
  const parser = read('mapart-schematic.js');
  assert.equal(limit(app, 'MAPART_MAX_MAPS'), limit(parser, 'MAX_TILES'));
  assert.equal(limit(app, 'MAPART_MAX_SIDE'), limit(parser, 'MAX_SIDE'));
}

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
  assert.match(server, /async function sendMapartPicture\(res, currentUser, id, \{ queued = false \} = \{\}\) \{\s*assertDatabase\(\);\s*assertBotOperator\(currentUser\);/);
  for (const id of app.match(/#mapart(?:Dialog|Archive)\w*/g)) assert.ok(html.includes(`id="${id.slice(1)}"`), `the page has ${id}`);
  const scripts = [...app.matchAll(/loadMapartScript\('(\/[\w-]+\.js)\?v=\d+'\)/g)].map(match => match[1]);
  assert.deepEqual(scripts.sort(), ['/mapart-image.js', '/mapart-places.js', '/mapart-render.js', '/mapart-scenes.js']);
  for (const script of scripts) assert.ok(fs.existsSync(path.join(__dirname, '..', 'public', script)), `${script} is served`);
}

// ---------- A picture becomes a schematic the server reads back
{
  // As a function with its own globalThis: in a context of its own this much counting takes 15 times as long
  const converter = vm.compileFunction(fs.readFileSync(path.join(__dirname, '..', 'public', 'mapart-image.js'), 'utf8'), ['globalThis', 'importScripts', 'postMessage', 'document']);
  const page = {};
  converter(page, undefined, undefined, { createElement: () => page.document.createElement() });
  const { buildLitematic, matchCarpets, drawFromAfar, suggestLooks, suggestSizes } = page.mapartImage;
  // Sizes for the shape of the picture, and the smallest good one is the best
  const sizes = (...shape) => suggestSizes(...shape).map(size => `${size.wide}x${size.high}${size.best ? '*' : ''}`);
  assert.equal(sizes(1000, 1000)[0], '1x1*');
  assert.ok(sizes(1500, 1000).includes('3x2*'));
  assert.ok(sizes(1000, 1500).includes('2x3*'));
  for (const shape of [[1920, 1080], [1200, 2000], [4000, 10], [10, 4000], [128, 128]]) {
    const all = suggestSizes(...shape);
    assert.equal(all.filter(size => size.best).length, 1);
    assert.ok(all.every(size => size.wide * size.high <= 400 && Math.max(size.wide, size.high) <= 100 && size.lost >= 0 && size.lost < 1));
  }
  const { RGB } = require('../mapart-schematic');
  const palette = RGB.map(color => [color >> 16, color >> 8 & 255, color & 255]);
  const all = palette.map((_, color) => color);
  // The colours of the carpets stay what they are, with any dithering
  const [wide, high] = [256, 128];
  const drawn = Uint8Array.from({ length: wide * high }, (_, index) => ((index % wide >> 4) + (Math.floor(index / wide) >> 4)) % 16);
  const pixels = new Uint8ClampedArray(wide * high * 4);
  drawn.forEach((color, index) => pixels.set([...palette[color], 255], index * 4));
  for (const dither of ['none', 'smooth', 'best']) assert.deepEqual([...matchCarpets(pixels, wide, high, { palette, allowed: all, dither })], [...drawn], dither);
  // Only allowed colours are used, and dithering keeps the average
  const grey = new Uint8ClampedArray(128 * 128 * 4).fill(120);
  for (const dither of ['none', 'smooth', 'pattern', 'best']) assert.ok(matchCarpets(grey, 128, 128, { palette, allowed: [0, 15], dither }).every(color => color === 0 || color === 15));
  const cells = matchCarpets(grey, 128, 128, { palette, allowed: [0, 15], dither: 'smooth' });
  // Black and white: colours become the grey that looks as bright, and only greys are used
  const greys = [0, 7, 8, 15];
  const flat = color => { const out = new Uint8ClampedArray(64 * 64 * 4); for (let at = 0; at < out.length; at += 4) out.set([...color, 255], at); return out; };
  const shade = (color, dither) => {
    const own = matchCarpets(flat(color), 64, 64, { palette, allowed: greys, dither, grey: true });
    assert.ok(own.every(cell => greys.includes(cell)));
    return own.reduce((sum, cell) => sum + palette[cell][0], 0) / own.length;
  };
  for (const dither of ['none', 'smooth', 'pattern']) assert.ok(shade([255, 255, 0], dither) > shade([255, 0, 0], dither) && shade([255, 0, 0], dither) > shade([0, 0, 90], dither), dither);
  for (const own of [100, 180]) assert.ok(Math.abs(shade([own, own, own], 'smooth') - own) < 3, 'a grey keeps its brightness');
  // The best way adds dots up as light does, and comes closer to the picture than the smooth one
  const light = value => { const share = value / 255; return share <= 0.04045 ? share / 12.92 : ((share + 0.055) / 1.055) ** 2.4; };
  const seen = (color, dither) => {
    const own = matchCarpets(flat(color), 64, 64, { palette, allowed: all, dither });
    return [0, 1, 2].map(part => own.reduce((sum, cell) => sum + light(palette[cell][part]), 0) / own.length);
  };
  for (const color of [[120, 120, 120], [150, 120, 110], [100, 130, 150]]) {
    const off = dither => Math.hypot(...seen(color, dither).map((value, part) => value - light(color[part])));
    assert.ok(off('best') < 0.03 && off('best') < off('smooth'), `${color}: ${off('best')}, smooth ${off('smooth')}`);
  }
  // From afar black and white dots are the grey of half the light, and a big part keeps its colour
  const dots = Uint8Array.from({ length: 128 * 128 }, (_, index) => index % 128 < 64 ? (index + (index >> 7)) % 2 * 15 : 14);
  const afar = drawFromAfar(dots, 128, 128, [[255, 255, 255], ...palette.slice(1, 15), [0, 0, 0]], 26, 26);
  assert.equal(afar.length, 26 * 26 * 4);
  assert.ok(Math.abs(afar[0] - 188) < 12, `half the light is ${afar[0]}`);
  assert.deepEqual([...afar.slice(25 * 4, 26 * 4)], [...palette[14], 255]);
  const blue = matchCarpets(flat([10, 60, 255]), 64, 64, { palette, allowed: all, dither: 'best' });
  assert.ok(blue.every(cell => [3, 11].includes(cell)), 'a blue no carpet has stays blue');
  // As a worker the same file answers with the same carpets
  {
    const answers = [];
    const worker = {};
    converter(worker, () => {}, answer => answers.push(answer));
    worker.onmessage({ data: { pixels: grey, width: 128, height: 128, options: { palette, allowed: [0, 15], dither: 'best' } } });
    assert.deepEqual([...answers[0].cells], [...matchCarpets(grey, 128, 128, { palette, allowed: [0, 15], dither: 'best' })]);
    worker.onmessage({ data: { pixels: grey, width: 128, height: 128, options: { palette, allowed: [] } } });
    assert.match(answers[1].error, /at least one/);
    worker.onmessage({ data: { pixels: grey, width: 128, height: 128, options: { palette, allowed: [0, 7, 8, 15], fit: true }, looks: true } });
    assert.ok(answers[2].looks.length >= 1 && answers[2].looks.every(look => look.cells.length === 128 * 128));
    assert.equal(app.match(/\/mapart-image\.js\?v=\d+/g).filter((address, _, [first]) => address === first).length, 2, 'page and worker use the same version');
  }
  // Looks: a few that differ, the best first and the sliders left alone among them
  {
    const [across, down] = [96, 64];
    const photo = new Uint8ClampedArray(across * down * 4);
    for (let index = 0; index < across * down; index += 1) {
      const [x, y] = [index % across, Math.floor(index / across)];
      photo.set([120 + 80 * Math.sin(x / 9), 90 + y, 200 - x, 255], index * 4);
    }
    const options = { palette, allowed: all, dither: 'smooth', fit: true };
    const looks = suggestLooks(photo, across, down, options);
    assert.ok(looks.length >= 2 && looks.length <= 4, `${looks.length} looks`);
    assert.equal(new Set(looks.map(look => look.name)).size, looks.length);
    assert.equal(looks.filter(look => !look.brightness && !look.contrast && !look.saturation && look.name === 'Unchanged').length, 1);
    for (const { brightness, contrast, saturation, cells } of looks) {
      assert.ok([brightness, contrast, saturation].every(value => value % 5 === 0 && Math.abs(value) <= 100), 'the sliders can show it');
      assert.deepEqual([...cells], [...matchCarpets(photo, across, down, { ...options, brightness, contrast, saturation })]);
    }
    assert.ok(suggestLooks(photo, across, down, { ...options, allowed: [0, 7, 8, 15], grey: true }).every(look => look.saturation === 0));
    assert.equal(suggestLooks(pixels, wide, high, options).map(look => look.name).join(), 'Unchanged', 'carpet colours need no tuning');
    assert.equal(suggestLooks(photo, across, down, { ...options, allowed: [3] }).length, 1);
    assert.throws(() => suggestLooks(photo, across, down, { ...options, allowed: [] }), /at least one/);
  }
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
  // A map art from the archive may have cells without a carpet
  const holes = Int8Array.from(drawn, (color, index) => index % 7 === 0 ? -1 : color);
  const again = parseMapartSchematic(zlib.gzipSync(buildLitematic(holes, wide, high, COLORS.map(color => `${color}_carpet`), 'holes')));
  holes.forEach((color, index) => {
    const x = index % wide;
    if (again.tiles[x >> 7][Math.floor(index / wide) * 128 + (x & 127)] !== (color < 0 ? '.' : color.toString(16))) assert.fail(`cell ${index} with holes`);
  });
  for (const [picture, width] of [[drawn, wide], [cells, 128]]) {
    const { tilesX, tiles, counts } = parseMapartSchematic(zlib.gzipSync(buildLitematic(picture, width, 128, names, 'Закат')));
    assert.equal(tilesX, width / 128);
    assert.equal(counts.reduce((sum, count) => sum + count, 0), picture.length);
    picture.forEach((color, index) => {
      const x = index % width;
      if (tiles[x >> 7][Math.floor(index / width) * 128 + (x & 127)] !== color.toString(16)) assert.fail(`cell ${index}`);
    });
  }
  // Text goes over the carpets in the chosen colour, never wider than the map art and never off it
  {
    let drawn = [];
    const size = () => parseFloat(context.font);
    const context = {
      measureText: line => ({ actualBoundingBoxLeft: line.length * size() / 4, actualBoundingBoxRight: line.length * size() / 4, actualBoundingBoxAscent: size() * 0.7, actualBoundingBoxDescent: size() * 0.2 }),
      clearRect() { drawn = []; },
      fillText(line, x, y) { drawn.push([x - line.length * size() / 4, y - size() * 0.7, x + line.length * size() / 4, y + size() * 0.2]); },
      strokeText(line, x, y) { const edge = context.lineWidth / 2; drawn.push([x - line.length * size() / 4 - edge, y - size() * 0.7 - edge, x + line.length * size() / 4 + edge, y + size() * 0.2 + edge]); },
      getImageData(_x, _y, width, height) {
        const data = new Uint8ClampedArray(width * height * 4);
        for (let at = 0; at < width * height; at += 1) if (drawn.some(([l, t, r, b]) => at % width >= l && at % width < r && Math.floor(at / width) >= t && Math.floor(at / width) < b)) data[at * 4 + 3] = 255;
        return { data };
      }
    };
    page.document = { createElement: () => ({ getContext: () => context }) };
    const under = new Uint8Array(256 * 128).fill(3);
    const write = options => page.mapartImage.writeText(under, 256, 128, { font: 'any', text: 'Magnate', color: 0, ...options });
    const plain = write({});
    assert.deepEqual([...new Set(plain.cells)].sort(), [0, 3]);
    assert.ok(under.every(color => color === 3), 'the picture below is kept');
    assert.deepEqual([...new Set(write({ outline: 15 }).cells)].sort((a, b) => a - b), [0, 3, 15]);
    for (const options of [{ y: 1 }, { x: -3, y: -3 }, { text: 'One\nTwo\nThree', y: 0.9, outline: 15 }, { size: 1, text: 'A very long line of words' }]) {
      const { box } = write(options);
      assert.ok(box.left >= -1 && box.top >= -1 && box.right <= 257 && box.bottom <= 129, JSON.stringify([options, box]));
    }
    assert.equal(write({ text: ' \n ' }).cells, under);
    const missing = new RegExp(/MAPART_TEXT_MISSING = \/(.+)\/gu/.exec(app)[1], 'gu');
    assert.deepEqual('Hello, Café №1 Ґ'.match(missing), ['№', 'Ґ']);
    assert.ok(fs.existsSync(path.join(__dirname, '..', 'public', 'fonts', 'Gloss_And_Bloom.ttf')));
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
  start: corner(-64, 70, -64), end: null, dropPoint: null, mapChest: null, paneChest: null, table: null, anvil: null, outputChest: null,
  duperPlate: null, foodChest: null, carpetChests: [corner(1, 2, 3)], blocksPerSecond: 12, duperMinutes: 3
});
// Copied from the game with decimals: the block the player stands in
context.state.mapartistDraft.dropPoint = corner('-70.5', '72.0', '3.62');
context.state.mapartistDraft.duperPlate = corner('-1.2', '71', '9');
assert.deepEqual(plain(context.form.mapartistConfigurePayload()).dropPoint, corner(-71, 72, 3));
assert.deepEqual(plain(context.form.mapartistConfigurePayload()).duperPlate, corner(-2, 71, 9));
context.state.mapartistDraft.duperMinutes = '0';
assert.throws(() => context.form.mapartistConfigurePayload(), /Minutes on the duper plate/);
context.state.mapartistDraft.duperMinutes = '5';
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
assert.equal(context.form.mapartistFoundPlace('anvil', {}), undefined, 'an anvil is never looked for');
assert.deepEqual(plain(context.form.mapartistFoundPlace('end', { start: corner(10, 70, -100) })), corner(63, 70, -65));

// ---------- The part of a map without carpets, in the order the bot lays them
{
  const { PATCHES } = require('../../features/mapartist/plan');
  const at = app.indexOf('function mapartistLeft');
  const left = vm.runInNewContext(`(${app.slice(at, app.indexOf('\n}\n', at) + 2)})`);
  const cells = Array.from({ length: 128 * 128 }, (_, index) => index % 5 ? '3' : '.').join('');
  const inside = (points, x, y) => points.reduce((odd, [x1, y1], index) => {
    const [x2, y2] = points[(index + 1) % points.length];
    return (y1 > y) !== (y2 > y) && x < (x2 - x1) * (y - y1) / (y2 - y1) + x1 ? !odd : odd;
  }, false);
  for (const patches of [0, 1, 7, 18, 19, 25, 200, 360]) {
    const done = new Set(PATCHES.slice(0, patches).flatMap(patch => patch.cells));
    const shape = left(cells, [...done].filter(index => cells[index] !== '.').length);
    const points = [...shape.matchAll(/([\d.]+)% ([\d.]+)%/g)].map(match => [match[1] * 1.28, match[2] * 1.28]);
    for (let index = 0; index < cells.length; index += 1) {
      if (inside(points, index % 128 + 0.5, (index >> 7) + 0.5) === done.has(index)) assert.fail(`${patches} patches: cell ${index} in ${shape}`);
    }
  }
  assert.equal(left(cells, cells.replaceAll('.', '').length), '');
  assert.match(left(undefined, 0), /^polygon\(0% 0%/);
}

// ---------- The plan of the base
{
  const layout = (config, more) => {
    const page = vm.createContext({ state: { mapartistData: { config, ...more } } });
    const source = app.slice(app.indexOf('const MAPARTIST_COLORS'), app.indexOf('function mapartistPlaceRow'))
      + app.slice(app.indexOf('const MAPARTIST_PLAN_REACH'), app.indexOf('function renderMapartistPlan('));
    vm.runInContext(`${source}\nglobalThis.plan = mapartistPlanLayout;`, page);
    return page.plan(config, more);
  };
  assert.equal(layout({ carpetChests: [] }), null, 'nothing to draw without the start corner');
  const base = {
    start: corner(2645440, 68, -520896), dropPoint: corner(2645434, 69, -520856), duperPlate: corner(2645427, 69, -520833), foodChest: corner(2645433, 69, -520831),
    mapChest: corner(2645433, 69, -520859), paneChest: corner(2645433, 69, -520861), table: corner(2645433, 69, -520860), anvil: corner(2645433, 69, -520863),
    outputChest: corner(2645436, 68, -520894), carpetChests: [corner(2645435, 67, -520813), corner('', '', '')]
  };
  const found = { chests: [{ ...corner(2645435, 67, -520813), color: 3 }, { ...corner(2645435, 67, -520815), color: 4 }] };
  const plan = layout(base, { found, position: corner(2645500.5, 69, -520800.5) });
  assert.deepEqual([plan.points.length, plan.far.length, plan.chests.length], [8, 0, 2], 'a chest listed twice is drawn once');
  assert.equal(plan.chests[0].color, 3);
  const icons = plan.points.map(point => point.icon_at);
  icons.forEach((a, index) => icons.slice(index + 1).forEach(b => assert.ok(Math.hypot(a.left - b.left, a.top - b.top) >= 8.4, 'the icons do not lie on each other')));
  for (const { left, top } of [...icons, ...plan.points.map(point => point.at), plan.bot.at]) assert.ok(left >= 4 && left <= 96 && top >= 4 && top <= 96);
  assert.ok(plan.bot.at.left > plan.area.left && plan.bot.at.left < plan.area.left + plan.area.size);
  assert.ok(plan.points[0].at.left < plan.area.left, 'west is left');
  assert.ok(layout({ start: base.start }, { position: corner(0, 70, 0) }).bot.at.top <= 96, 'a bot far away waits at the edge');
  assert.ok(icons.every(icon => icon.left < plan.area.left), 'the icons stand on the side of their blocks');
  const wrong = layout({ ...base, anvil: corner(264543, 69, -520863) }, { found });
  assert.deepEqual(plain(wrong.far.map(point => point.name)), ['Anvil']);
}

// ---------- Time left
{
  const at = app.indexOf('function mapartistDuration');
  const page = vm.createContext({ formatDate: () => 'Jan 02, 09:00' });
  vm.runInContext(app.slice(at, app.indexOf('\n}\n', app.indexOf('function mapartistTimeNote')) + 2) + '\nglobalThis.note = mapartistTimeNote;', page);
  const on = { tileCount: 20, stage: 'build', enabled: true, running: true, connected: true };
  const minutes = count => ({ ...on, remainingMs: count * 60_000 });
  assert.equal(page.note(minutes(45)), 'about 45 min left, done around Jan 02, 09:00');
  assert.equal(page.note({ ...minutes(125), running: false }), 'about 2 h 5 min left');
  assert.equal(page.note({ ...minutes(14 * 60 + 10), lastErrorMessage: 'no carpets' }), 'about 14 h left');
  assert.match(page.note(minutes(76 * 60)), /^about 3 d 4 h left/);
  assert.match(page.note({ ...on, remainingMs: null }), /known after a whole map/);
  assert.equal(page.note({ ...minutes(5), stage: 'done' }), '');
}

// ---------- Managing the archive
(async () => {
  const from = server.indexOf('const mapartName');
  const calls = [];
  const mine = '11111111-1111-1111-1111-111111111111';
  const record = { run: '77', name: 'Old', tiles_x: 1, tiles_z: 1, tiles: ['0e.' + '.'.repeat(128 * 128 - 3)] };
  let job = { enabled: true, run: '77' };
  let full = false;
  const page = {
    URL, DEFAULT_MINECRAFT_ACCOUNT_ID: 'default', assertDatabase() {},
    assertBotOperator(user) { if (user.role !== 'operator') throw Object.assign(new Error('Operator access required.'), { statusCode: 403 }); },
    assertMapartist(account) { if (account?.role !== 'mapartist') throw Object.assign(new Error('role'), { statusCode: 409 }); },
    scopedAccountRuntime: async url => ({ account: { id: url.searchParams.get('accountId'), role: 'mapartist' } }),
    readJsonBody: async req => req.body,
    queueBotCommand: async (user, type, payload) => ({ command: { id: 'c', type, payload } }),
    pool: { async query(sql, params) {
      calls.push([sql, params]);
      if (/bot_account_runtime_state/.test(sql)) return { rows: [job] };
      if (/INSERT INTO mapartist_queue/.test(sql)) return { rows: full ? [] : [{ id: 6 }] };
      if (/(DELETE FROM|UPDATE) mapartist_queue/.test(sql)) return { rowCount: params[0] === '3' && params[1] === mine ? 1 : 0 };
      if (/INSERT INTO mapartist_schematics/.test(sql)) return { rows: [{ id: 5 }] };
      const own = params[0] === '3' && params[1] === mine;
      return { rows: !own ? [] : /^UPDATE/.test(sql) ? [{ name: params[2] }] : [record] };
    } }
  };
  vm.createContext(page);
  vm.runInContext(server.slice(from, server.indexOf('async function uploadMapartistSchematic', from))
    + server.slice(server.indexOf('async function manageArchivedMapart'), server.indexOf('/** The picture of an archived map art')) + '\nglobalThis.manage = manageArchivedMapart; globalThis.queued = manageQueuedMapart;', page);
  const ask = (method, action, { body, account = mine, role = 'operator' } = {}) =>
    page.manage({ role, username: 'u' }, { method, body }, new URL(`http://x/?accountId=${account}`), '3', action);
  const fails = (promise, statusCode, message) => assert.rejects(promise, error => error.statusCode === statusCode && message.test(error.message));
  const other = '22222222-2222-2222-2222-222222222222';
  await fails(ask('DELETE', undefined, { role: 'viewer' }), 403, /Operator/);
  await fails(ask('DELETE', undefined, { account: other }), 404, /not in the archive/);
  await fails(ask('PATCH', undefined, { account: other, body: { name: 'x' } }), 404, /not in the archive/);
  await fails(ask('PATCH', undefined, { body: { name: ' \n ' } }), 400, /a name/);
  await fails(ask('POST', 'schematic'), 405, /not allowed/);
  await fails(ask('DELETE'), 409, /is building this map art/);
  await fails(ask('POST', 'build'), 409, /Stop the Mapartist/);
  assert.ok(!calls.some(([sql]) => /^DELETE|^INSERT/.test(sql)), 'nothing was changed');
  assert.equal((await ask('PATCH', undefined, { body: { name: `  New\u0000 name${'!'.repeat(200)}` } })).name.length, 120);
  assert.equal((await ask('GET', 'schematic')).tiles[0].length, 128 * 128);
  // Another run is under way: this one may go
  job = { enabled: true, run: '78' };
  assert.equal((await ask('DELETE')).deleted, true);
  assert.deepEqual(plain(calls.at(-1)[1]), ['3', mine]);
  job = { enabled: false, run: '77' };
  const built = await ask('POST', 'build');
  assert.deepEqual([built.id, built.name, built.command.type], ['5', 'Old', 'mapartist_schematic']);
  const counts = JSON.parse(calls.at(-1)[1][5]);
  assert.deepEqual([counts[0], counts[14], counts.reduce((a, b) => a + b)], [1, 1, 2]);
  // The queue takes map arts while the bot is building
  job = { enabled: true, run: '77' };
  assert.deepEqual(plain(await ask('POST', 'queue')), { id: '6', name: 'Old', tilesX: 1, tilesZ: 1 });
  full = true;
  await fails(ask('POST', 'queue'), 409, /at most 50/);
  const line = (method, action, { account = mine, role = 'operator', body = {} } = {}) =>
    page.queued({ role, username: 'u' }, { method, body }, new URL(`http://x/?accountId=${account}`), '3', action);
  await fails(line('DELETE', undefined, { role: 'viewer' }), 403, /Operator/);
  await fails(line('DELETE', undefined, { account: other }), 404, /not in the queue/);
  await fails(line('GET'), 405, /not allowed/);
  assert.deepEqual([(await line('DELETE')).deleted, (await line('POST', 'move')).moved], [true, true]);
  await fails(line('POST', 'move', { account: other }), 409, /has changed/);
  await fails(line('POST', 'move', { body: { before: '1; DROP' } }), 400, /a place/);
  // The same in a real database: any place, and only in the bot's own queue
  {
    const { PGlite } = await import('@electric-sql/pglite');
    const database = new PGlite();
    await database.exec(`CREATE TABLE mapartist_queue (id BIGINT PRIMARY KEY, account_id UUID, position BIGINT);
      INSERT INTO mapartist_queue VALUES (1,'${mine}',10),(2,'${mine}',20),(3,'${mine}',25),(4,'${mine}',40),(9,'${other}',15)`);
    const stub = page.pool;
    page.pool = { query: async (sql, params) => { const { rows, affectedRows } = await database.query(sql, params); return { rows, rowCount: affectedRows }; } };
    const order = async () => (await database.query(`SELECT id FROM mapartist_queue WHERE account_id='${mine}' ORDER BY position`)).rows.map(row => Number(row.id)).join('');
    for (const [before, expected] of [['1', '3124'], [null, '1243'], ['2', '1324'], ['3', '1324'], ['4', '1234']]) {
      await line('POST', 'move', { body: { before } });
      assert.equal(await order(), expected, `3 before ${before}`);
    }
    for (const before of ['9', '77']) await fails(line('POST', 'move', { body: { before } }), 409, /has changed/);
    await fails(line('POST', 'move', { account: other }), 409, /has changed/);
    assert.equal(await order(), '1234');
    assert.equal(Number((await database.query('SELECT position FROM mapartist_queue WHERE id=9')).rows[0].position), 15);
    await database.close();
    page.pool = stub;
  }
  assert.match(server, /'\/api\/mapartist\/queue' && req\.method === 'POST'\) \{\s*assertBotOperator\(currentUser\);/);
  // A bot that tells nothing: the form shows the saved setup instead of an empty one
  const at = server.indexOf('async function getMapartistState');
  const told = {};
  const reading = {
    DEFAULT_MINECRAFT_ACCOUNT_ID: 'default', assertDatabase() {}, assertBotOperator() {},
    scopedAccountRuntime: async () => ({ account: { id: mine, role: 'mapartist' }, bot: { connected: false, modules: told } }),
    pool: { query: async sql => ({ rows: /mapartist_states/.test(sql) ? [{ config: { anvil: corner(1, 2, 3) } }] : [] }) }
  };
  vm.runInNewContext(`${server.slice(at, server.indexOf('\n}\n', at) + 2)}\nglobalThis.read = getMapartistState;`, reading);
  const shown = async () => plain((await reading.read({}, new URL('http://x/'))).state);
  assert.deepEqual([(await shown()).config, (await shown()).loaded], [{ anvil: corner(1, 2, 3) }, false]);
  told.mapartist = { config: { anvil: corner(4, 5, 6) } };
  assert.deepEqual((await shown()).config, { anvil: corner(4, 5, 6) }, 'what the bot tells comes first');
  console.log('Mapartist site tests passed.');
})().catch(error => { console.error(error); process.exit(1); });
