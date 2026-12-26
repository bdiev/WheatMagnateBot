'use strict';

const sharp = require('sharp');
const { createCanvas } = require('./pixel-canvas');

const TEXTURE_TIMEOUT_MS = 5_000;
const MAX_TEXTURE_BYTES = 256 * 1024;
const MAX_CACHED = 200;
const SCALE = 6;
const COLUMNS = 4;
const CELL = Object.freeze({ width: 16 * SCALE + 36, skin: 32 * SCALE + 52, cape: 16 * SCALE + 52 });
const COLORS = Object.freeze({ background: [30, 31, 34], cell: [49, 51, 56], label: [181, 186, 193], missing: [78, 80, 88] });

const cache = new Map();

/** The picture behind a stored texture address as raw pixels. loadCape(hash) returns the PNG of a NameMC cape. */
async function loadTexture({ hash, url, source }, { fetchImpl = fetch, loadCape } = {}) {
  const key = `${source || 'mojang'}:${hash}`;
  if (cache.has(key)) return cache.get(key);
  let body;
  if (source === 'namemc') {
    body = await loadCape(hash);
  } else {
    const address = new URL(url);
    if (address.protocol !== 'https:' || address.hostname !== 'textures.minecraft.net') throw new Error('Unexpected texture address.');
    const response = await fetchImpl(address, { signal: AbortSignal.timeout(TEXTURE_TIMEOUT_MS), headers: { Accept: 'image/png' } });
    if (!response.ok) throw new Error(`Texture request failed: HTTP ${response.status}`);
    body = Buffer.from(await response.arrayBuffer());
  }
  if (body.length > MAX_TEXTURE_BYTES) throw new Error('The texture is too large.');
  const { data, info } = await sharp(body, { limitInputPixels: 2048 * 2048 }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const texture = { data, width: info.width, height: info.height };
  cache.set(key, texture);
  if (cache.size > MAX_CACHED) cache.delete(cache.keys().next().value);
  return texture;
}

/** Copies a part of the texture; x, y, w, h are in the pixels of a classic 64-wide one. */
function draw(canvas, texture, [x, y, w, h], left, top, { mirror = false, opaque = false } = {}) {
  const unit = Math.max(1, Math.floor(texture.width / 64));
  for (let row = 0; row < h; row += 1) {
    for (let column = 0; column < w; column += 1) {
      const at = ((y + row) * unit * texture.width + (x + (mirror ? w - 1 - column : column)) * unit) * 4;
      if (at + 3 >= texture.data.length) continue;
      const alpha = opaque ? 255 : texture.data[at + 3];
      if (alpha) canvas.rect(left + column * SCALE, top + row * SCALE, SCALE, SCALE, [texture.data[at], texture.data[at + 1], texture.data[at + 2], alpha]);
    }
  }
}

function hasClearPixel(texture, [x, y, w, h]) {
  const unit = Math.max(1, Math.floor(texture.width / 64));
  for (let row = y * unit; row < (y + h) * unit; row += 1) {
    for (let column = x * unit; column < (x + w) * unit; column += 1) {
      if (texture.data[(row * texture.width + column) * 4 + 3] < 255) return true;
    }
  }
  return false;
}

/** The player from the front, 16 by 32 pixels, with the outer layer on. */
function drawSkin(canvas, texture, model, left, top) {
  const legacy = texture.height * 2 === texture.width;
  const arm = model === 'slim' ? 3 : 4;
  const place = (part, x, y, options) => draw(canvas, texture, part, left + x * SCALE, top + y * SCALE, options);
  const base = { opaque: true };
  place([8, 8, 8, 8], 4, 0, base);
  place([20, 20, 8, 12], 4, 8, base);
  place([44, 20, arm, 12], 4 - arm, 8, base);
  place([4, 20, 4, 12], 4, 20, base);
  // Skins from before 1.8 have one arm and one leg, used for both sides, and no layer but the hat
  place(legacy ? [44, 20, arm, 12] : [36, 52, arm, 12], 12, 8, { opaque: true, mirror: legacy });
  place(legacy ? [4, 20, 4, 12] : [20, 52, 4, 12], 8, 20, { opaque: true, mirror: legacy });
  // An old hat painted over completely is a leftover the game does not show
  if (!legacy || hasClearPixel(texture, [32, 0, 32, 16])) place([40, 8, 8, 8], 4, 0);
  if (legacy) return;
  place([20, 36, 8, 12], 4, 8);
  place([44, 36, arm, 12], 4 - arm, 8);
  place([52, 52, arm, 12], 12, 8);
  place([4, 36, 4, 12], 4, 20);
  place([4, 52, 4, 12], 8, 20);
}

/**
 * All skins, then all capes, numbered as in the text of the card. A texture that
 * could not be loaded keeps its number over an empty shape.
 */
async function renderSkinSheet({ skins, capes }, { load = loadTexture, warn = message => console.warn(message) } = {}) {
  const [skinTextures, capeTextures] = await Promise.all([skins, capes].map(items =>
    Promise.all(items.map(item => load(item).catch(error => {
      warn(`[Skins] Could not load the ${items === skins ? 'skin' : 'cape'} ${item.hash}: ${error.message}`);
      return null;
    })))));
  const rows = count => Math.ceil(count / COLUMNS);
  const columns = Math.min(COLUMNS, Math.max(skins.length, capes.length, 1));
  const gap = 8;
  const width = columns * (CELL.width + gap) + gap;
  const capesTop = gap + rows(skins.length) * (CELL.skin + gap);
  const canvas = createCanvas(width, capesTop + rows(capes.length) * (CELL.cape + gap), COLORS.background);
  const cell = (index, top, height) => {
    const x = gap + (index % COLUMNS) * (CELL.width + gap);
    const y = top + Math.floor(index / COLUMNS) * (height + gap);
    canvas.rect(x, y, CELL.width, height, COLORS.cell);
    canvas.text(String(index + 1), x + CELL.width / 2, y + height - 26, COLORS.label, { align: 0.5 });
    return { x, y: y + 14 };
  };
  skinTextures.forEach((texture, index) => {
    const { x, y } = cell(index, gap, CELL.skin);
    const left = x + (CELL.width - 16 * SCALE) / 2;
    if (texture) drawSkin(canvas, texture, skins[index].model, left, y);
    else canvas.rect(left + 4 * SCALE, y, 8 * SCALE, 32 * SCALE, COLORS.missing);
  });
  capeTextures.forEach((texture, index) => {
    const { x, y } = cell(index, capesTop, CELL.cape);
    const left = x + (CELL.width - 10 * SCALE) / 2;
    if (texture) draw(canvas, texture, [1, 1, 10, 16], left, y, { opaque: true });
    else canvas.rect(left, y, 10 * SCALE, 16 * SCALE, COLORS.missing);
  });
  return canvas.png();
}

module.exports = { loadTexture, renderSkinSheet };
