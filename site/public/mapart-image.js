'use strict';

// Turns a picture into a flat carpet map art, and a map art into a .litematic
// file. Loaded only when somebody converts a picture.

(() => {
  const MAP = 128;
  const linear = Float32Array.from({ length: 256 }, (_, value) => {
    const share = value / 255;
    return share <= 0.04045 ? share / 12.92 : ((share + 0.055) / 1.055) ** 2.4;
  });

  /** OKLab: distances in it are close to how different two colours look. */
  function lab(r, g, b) {
    const [lr, lg, lb] = [linear[r], linear[g], linear[b]];
    const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
    const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
    const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
    return [
      0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
      1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
      0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s
    ];
  }

  /** The nearest allowed colour to any colour, looked up once for every 32768th of them. */
  function matcher(palette, allowed) {
    const labs = palette.map(color => lab(...color));
    const known = new Int8Array(32768).fill(-1);
    return (r, g, b) => {
      const slot = (r >> 3) << 10 | (g >> 3) << 5 | b >> 3;
      if (known[slot] >= 0) return known[slot];
      const [l, a, c] = lab((r & 248) | r >> 5, (g & 248) | g >> 5, (b & 248) | b >> 5);
      let best = allowed[0];
      let least = Infinity;
      for (const color of allowed) {
        const other = labs[color];
        const far = (l - other[0]) ** 2 + (a - other[1]) ** 2 + (c - other[2]) ** 2;
        if (far < least) [best, least] = [color, far];
      }
      known[slot] = best;
      return best;
    };
  }

  const BAYER = [0, 32, 8, 40, 2, 34, 10, 42, 48, 16, 56, 24, 50, 18, 58, 26, 12, 44, 4, 36, 14, 46, 6, 38, 60, 28, 52, 20, 62, 30, 54, 22,
    3, 35, 11, 43, 1, 33, 9, 41, 51, 19, 59, 27, 49, 17, 57, 25, 15, 47, 7, 39, 13, 45, 5, 37, 63, 31, 55, 23, 61, 29, 53, 21];
  const byte = value => value < 0 ? 0 : value > 255 ? 255 : Math.round(value);

  /**
   * The colour number of every cell.
   *   pixels      RGBA, width by height, without transparency
   *   palette     [r, g, b] of every colour; allowed: the numbers that may be used
   *   dither      'none', 'smooth' (Floyd-Steinberg) or 'pattern' (Bayer)
   *   brightness, contrast, saturation   -100 to 100
   */
  function matchCarpets(pixels, width, height, { palette, allowed, dither = 'smooth', brightness = 0, contrast = 0, saturation = 0 }) {
    if (!allowed.length) throw new Error('Choose at least one carpet colour.');
    const nearest = matcher(palette, allowed);
    const values = new Float32Array(width * height * 3);
    const gain = contrast >= 0 ? 1 + contrast / 50 : 1 + contrast / 100;
    const vivid = saturation >= 0 ? 1 + saturation / 50 : 1 + saturation / 100;
    for (let index = 0; index < width * height; index += 1) {
      const [r, g, b] = [pixels[index * 4], pixels[index * 4 + 1], pixels[index * 4 + 2]];
      const grey = 0.299 * r + 0.587 * g + 0.114 * b;
      const tune = value => byte((grey + (value - grey) * vivid - 128) * gain + 128 + brightness * 1.28);
      values[index * 3] = tune(r);
      values[index * 3 + 1] = tune(g);
      values[index * 3 + 2] = tune(b);
    }
    const cells = new Uint8Array(width * height);
    const spread = (index, r, g, b, share) => {
      values[index * 3] += r * share;
      values[index * 3 + 1] += g * share;
      values[index * 3 + 2] += b * share;
    };
    for (let y = 0; y < height; y += 1) {
      // Every other row runs backwards, so that the pattern does not lean
      const back = dither === 'smooth' && y % 2 === 1;
      const step = back ? -1 : 1;
      for (let count = 0; count < width; count += 1) {
        const x = back ? width - 1 - count : count;
        const index = y * width + x;
        const shift = dither === 'pattern' ? (BAYER[(y & 7) * 8 + (x & 7)] / 63 - 0.5) * 56 : 0;
        const [r, g, b] = [byte(values[index * 3] + shift), byte(values[index * 3 + 1] + shift), byte(values[index * 3 + 2] + shift)];
        const chosen = nearest(r, g, b);
        cells[index] = chosen;
        if (dither !== 'smooth') continue;
        const own = palette[chosen];
        const [er, eg, eb] = [r - own[0], g - own[1], b - own[2]];
        const ahead = x + step >= 0 && x + step < width;
        const behind = x - step >= 0 && x - step < width;
        if (ahead) spread(index + step, er, eg, eb, 7 / 16);
        if (y + 1 < height) {
          if (behind) spread(index + width - step, er, eg, eb, 3 / 16);
          spread(index + width, er, eg, eb, 5 / 16);
          if (ahead) spread(index + width + step, er, eg, eb, 1 / 16);
        }
      }
    }
    return cells;
  }

  /** Draws the picture at the size of the map art: each carpet is one pixel. */
  function samplePicture(picture, width, height, { fit = 'crop', background = '#ffffff', zoom = 1, moveX = 0, moveY = 0 } = {}) {
    const own = { width: picture.naturalWidth || picture.width, height: picture.naturalHeight || picture.height };
    if (!own.width || !own.height) throw new Error('The picture has no size.');
    let across = width / own.width;
    let down = height / own.height;
    if (fit !== 'stretch') across = down = fit === 'crop' ? Math.max(across, down) * zoom : Math.min(across, down);
    const [wide, high] = [own.width * across, own.height * down];
    const left = (width - wide) / 2 + moveX * Math.max(0, wide - width) / 2;
    const top = (height - high) / 2 + moveY * Math.max(0, high - height) / 2;
    // Halved step by step: a single big reduction skips pixels in some browsers
    let source = picture;
    let size = own;
    while (size.width > wide * 2 && size.height > high * 2) {
      const half = document.createElement('canvas');
      half.width = Math.max(1, Math.ceil(size.width / 2));
      half.height = Math.max(1, Math.ceil(size.height / 2));
      const context = half.getContext('2d');
      context.imageSmoothingQuality = 'high';
      context.drawImage(source, 0, 0, half.width, half.height);
      source = half;
      size = { width: half.width, height: half.height };
    }
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    context.fillStyle = background;
    context.fillRect(0, 0, width, height);
    // Pixel art enlarged by a whole number stays sharp
    context.imageSmoothingEnabled = !(across >= 1 && Number.isInteger(across) && Number.isInteger(down));
    context.imageSmoothingQuality = 'high';
    context.drawImage(source, left, top, wide, high);
    return context.getImageData(0, 0, width, height).data;
  }

  // ---------- .litematic

  const text = new TextEncoder();
  const joined = parts => {
    const result = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
    let at = 0;
    for (const part of parts) {
      result.set(part, at);
      at += part.length;
    }
    return result;
  };
  const number = (size, write) => {
    const view = new DataView(new ArrayBuffer(size));
    write(view);
    return new Uint8Array(view.buffer);
  };
  const short = value => number(2, view => view.setUint16(0, value));
  const integer = value => number(4, view => view.setInt32(0, value));
  const words = value => {
    const bytes = text.encode(value);
    return joined([short(bytes.length), bytes]);
  };
  const nbt = {
    int: value => [3, integer(value)],
    long: value => [4, number(8, view => view.setBigInt64(0, BigInt(value)))],
    string: value => [8, words(value)],
    list: (type, items) => [9, joined([Uint8Array.of(items.length ? type : 0), integer(items.length), ...items.map(item => item[1])])],
    compound: fields => [10, joined([...Object.entries(fields).flatMap(([name, [type, body]]) => [Uint8Array.of(type), words(name), body]), Uint8Array.of(0)])]
  };

  /**
   * The bytes of an uncompressed Litematica schematic: one layer of carpets.
   *   cells   colour numbers, west to east, then south
   *   names   block names without "minecraft:", by colour number
   */
  function buildLitematic(cells, width, height, names, title) {
    const used = [...new Set(cells)].sort((a, b) => a - b);
    const palette = ['air', ...used.map(color => names[color])];
    const place = new Map(used.map((color, index) => [color, index + 1]));
    const bits = Math.max(2, Math.ceil(Math.log2(palette.length)));
    // Packed without gaps, so an entry may run over into the next long. Written
    // in halves of 32 bits, as numbers hold no 64
    const longs = Math.ceil(cells.length * bits / 64);
    const halves = new Uint32Array(longs * 2);
    for (let index = 0; index < cells.length; index += 1) {
      const state = place.get(cells[index]);
      const bit = index * bits;
      const half = Math.floor(bit / 32);
      const offset = bit % 32;
      halves[half] |= state << offset;
      if (offset + bits > 32) halves[half + 1] |= state >>> (32 - offset);
    }
    const states = new DataView(new ArrayBuffer(4 + longs * 8));
    states.setInt32(0, longs);
    for (let index = 0; index < longs; index += 1) {
      states.setUint32(4 + index * 8, halves[index * 2 + 1]);
      states.setUint32(8 + index * 8, halves[index * 2]);
    }
    const vector = (x, y, z) => nbt.compound({ x: nbt.int(x), y: nbt.int(y), z: nbt.int(z) });
    const now = Date.now();
    const root = nbt.compound({
      MinecraftDataVersion: nbt.int(4189),
      Version: nbt.int(6),
      Metadata: nbt.compound({
        Name: nbt.string(title), Author: nbt.string('Mapartist'), Description: nbt.string(''),
        RegionCount: nbt.int(1), TotalBlocks: nbt.int(cells.length), TotalVolume: nbt.int(cells.length),
        TimeCreated: nbt.long(now), TimeModified: nbt.long(now), EnclosingSize: vector(width, 1, height)
      }),
      Regions: nbt.compound({
        [title]: nbt.compound({
          Position: vector(0, 0, 0), Size: vector(width, 1, height),
          BlockStatePalette: nbt.list(10, palette.map(name => nbt.compound({ Name: nbt.string(`minecraft:${name}`) }))),
          BlockStates: [12, new Uint8Array(states.buffer)],
          Entities: nbt.list(10, []), TileEntities: nbt.list(10, []),
          PendingBlockTicks: nbt.list(10, []), PendingFluidTicks: nbt.list(10, [])
        })
      })
    });
    return joined([Uint8Array.of(10), words(''), root[1]]);
  }

  async function litematicFile(...input) {
    const packed = new Blob([buildLitematic(...input)]).stream().pipeThrough(new CompressionStream('gzip'));
    return new Response(packed).blob();
  }

  globalThis.mapartImage = { MAP, buildLitematic, litematicFile, matchCarpets, samplePicture };
})();
