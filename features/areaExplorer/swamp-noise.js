'use strict';

/**
 * The game's own noise behind the two greens of a swamp's grass
 * (Biome.FOLIAGE_NOISE): one layer of simplex noise, always of seed 2345.
 */

const F = 0.5 * (Math.sqrt(3) - 1);
const G = (3 - Math.sqrt(3)) / 6;
const GRADIENTS = [[1, 1], [-1, 1], [1, -1], [-1, -1], [1, 0], [-1, 0], [1, 0], [-1, 0], [0, 1], [0, -1], [0, 1], [0, -1]];

const permutation = (() => {
  let seed = (2345n ^ 0x5DEECE66Dn) & 0xFFFFFFFFFFFFn;
  const next = bits => { seed = (seed * 0x5DEECE66Dn + 0xBn) & 0xFFFFFFFFFFFFn; return Number(seed >> BigInt(48 - bits)); };
  const below = bound => {
    if ((bound & -bound) === bound) return Math.floor(bound * next(31) / 2 ** 31);
    for (;;) {
      const bits = next(31);
      const value = bits % bound;
      if (bits - value + (bound - 1) < 2 ** 31) return value;
    }
  };
  // Its origin, three doubles, is not used here
  for (let i = 0; i < 6; i += 1) next(26 + i % 2);
  const list = Array.from({ length: 256 }, (_, i) => i);
  for (let i = 0; i < 256; i += 1) {
    const j = i + below(256 - i);
    [list[i], list[j]] = [list[j], list[i]];
  }
  return list;
})();
const pick = i => permutation[i & 255];

function corner(gradient, x, y) {
  const left = 0.5 - x * x - y * y;
  return left < 0 ? 0 : left ** 4 * (GRADIENTS[gradient][0] * x + GRADIENTS[gradient][1] * y);
}

function noise(x, y) {
  const skew = (x + y) * F;
  const i = Math.floor(x + skew);
  const j = Math.floor(y + skew);
  const back = (i + j) * G;
  const x0 = x - (i - back);
  const y0 = y - (j - back);
  const [di, dj] = x0 > y0 ? [1, 0] : [0, 1];
  return 70 * (corner(pick(i + pick(j)) % 12, x0, y0)
    + corner(pick(i + di + pick(j + dj)) % 12, x0 - di + G, y0 - dj + G)
    + corner(pick(i + 1 + pick(j + 1)) % 12, x0 - 1 + 2 * G, y0 - 1 + 2 * G));
}

/** The colour of a swamp's grass at a block. */
const swampGrass = (x, z) => (noise(x * 0.0225, z * 0.0225) < -0.1 ? 0x4c763c : 0x6a7039);

module.exports = { swampGrass };
