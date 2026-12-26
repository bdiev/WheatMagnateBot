'use strict';

const sharp = require('sharp');

// The container may have no fonts at all, so the few characters the pictures need are drawn here
const GLYPHS = {
  0: '111101101101111', 1: '010110010010111', 2: '111001111100111', 3: '111001111001111', 4: '101101111001001',
  5: '111100111001111', 6: '111100111101111', 7: '111001010010010', 8: '111101111101111', 9: '111101111001111',
  '-': '000000111000000', h: '100100111101101', n: '000000110101101', o: '000000111101111', w: '000000101111111'
};

/** A picture made of plain rectangles. Colours are [r, g, b] or [r, g, b, a]. */
function createCanvas(width, height, background) {
  const data = Buffer.alloc(width * height * 4);
  const canvas = {
    width,
    height,
    rect(x, y, w, h, [r, g, b, a = 255]) {
      for (let py = Math.max(0, Math.round(y)); py < Math.min(height, Math.round(y + h)); py += 1) {
        for (let px = Math.max(0, Math.round(x)); px < Math.min(width, Math.round(x + w)); px += 1) {
          const at = (py * width + px) * 4;
          const under = data[at + 3] ? 1 - a / 255 : 0;
          data[at] = Math.round(r * (1 - under) + data[at] * under);
          data[at + 1] = Math.round(g * (1 - under) + data[at + 1] * under);
          data[at + 2] = Math.round(b * (1 - under) + data[at + 2] * under);
          data[at + 3] = Math.max(a, data[at + 3]);
        }
      }
    },
    /** align: where x is, at the left (0), the middle (0.5) or the right (1) of the text. */
    text(value, x, y, color, { scale = 3, align = 0 } = {}) {
      const left = Math.round(x - align * (value.length * 4 - 1) * scale);
      [...value].forEach((char, index) => [...(GLYPHS[char] || '')].forEach((bit, cell) => {
        if (bit === '1') canvas.rect(left + (index * 4 + cell % 3) * scale, y + Math.floor(cell / 3) * scale, scale, scale, color);
      }));
    },
    png: () => sharp(data, { raw: { width, height, channels: 4 } }).png().toBuffer()
  };
  if (background) canvas.rect(0, 0, width, height, background);
  return canvas;
}

module.exports = { createCanvas };
