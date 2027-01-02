'use strict';

/**
 * The biome of a block as the game has it on a player's screen (BiomeAccess):
 * a chunk keeps one biome for each 4 x 4 x 4 blocks, and the borders between
 * them are drawn uneven, by a hash of the world's seed the server gives
 * everyone who joins.
 */

const wrap = value => BigInt.asIntN(64, value);
const next = (seed, salt) => wrap(seed * (seed * 6364136223846793005n + 1442695040888963407n) + salt);
const shift = seed => (Number(((seed >> 24n) % 1024n + 1024n) % 1024n) / 1024 - 0.5) * 0.9;

/** The seed's hash out of a login or respawn packet; null if it has none. */
function seedOf(packet) {
  const seed = packet?.worldState?.hashedSeed ?? packet?.hashedSeed;
  if (seed === undefined || seed === null) return null;
  return BigInt.asIntN(64, Array.isArray(seed) ? (BigInt(seed[0]) << 32n) | BigInt.asUintN(32, BigInt(seed[1])) : BigInt(seed));
}

/** biomeAt(x, y, z, stored), stored(qx, qy, qz) being the biome kept for 4 x 4 x 4 blocks. */
function createBiomeBorders(seed) {
  const shifts = new Map();

  function shiftOf(qx, qy, qz) {
    const key = `${qx},${qy},${qz}`;
    let found = shifts.get(key);
    if (!found) {
      const [x, y, z] = [BigInt(qx), BigInt(qy), BigInt(qz)];
      let hash = seed;
      for (const salt of [x, y, z, x, y, z]) hash = next(hash, salt);
      const dx = shift(hash);
      hash = next(hash, seed);
      const dy = shift(hash);
      found = [dx, dy, shift(next(hash, seed))];
      if (shifts.size > 20_000) shifts.clear();
      shifts.set(key, found);
    }
    return found;
  }

  return function biomeAt(x, y, z, stored) {
    const [qx, qy, qz] = [(x - 2) >> 2, (y - 2) >> 2, (z - 2) >> 2];
    const around = [];
    let same = true;
    for (let i = 0; i < 8; i += 1) {
      around.push(stored(qx + (i >> 2), qy + (i >> 1 & 1), qz + (i & 1)));
      same &&= around[i] === around[0];
    }
    if (same) return around[0];
    const [fx, fy, fz] = [((x - 2) & 3) / 4, ((y - 2) & 3) / 4, ((z - 2) & 3) / 4];
    let nearest = Infinity;
    let biome = around[0];
    for (let i = 0; i < 8; i += 1) {
      const [ox, oy, oz] = [i >> 2, i >> 1 & 1, i & 1];
      const [dx, dy, dz] = shiftOf(qx + ox, qy + oy, qz + oz);
      const distance = (fx - ox + dx) ** 2 + (fy - oy + dy) ** 2 + (fz - oz + dz) ** 2;
      if (distance < nearest) { nearest = distance; biome = around[i]; }
    }
    return biome;
  };
}

module.exports = { createBiomeBorders, seedOf };
