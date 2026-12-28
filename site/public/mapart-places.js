'use strict';

// Makes up a place of its own for every map art (mapart-scenes.js holds those
// built by hand): a number decides on the biome, the lie of the land, the time of
// day, the buildings and what they are made of. The same number is always the
// same place.

(() => {
  const {
    SHAPES, FLOOR, TOP, HALF, scenes, END_SKY, STONE, GRASS, SAND, ROCK, FLOWERS,
    block, slab, stairs, hash, noise, fractal, smooth, clamp, tone, trees, scatter, sow, meadow,
    hipRoof, gableRoof, cone, mixed, brickWall, pool, roofOver, endLand, growChorus
  } = globalThis.mapartScenes.kit;

  /** Chances drawn one after another from a number. */
  function dice(seed) {
    let state = Math.imul(seed ^ 0x9e3779b9, 0x85ebca6b) >>> 0;
    const next = () => {
      state = (state + 0x6d2b79f5) >>> 0;
      let value = Math.imul(state ^ state >>> 15, state | 1);
      value ^= value + Math.imul(value ^ value >>> 7, value | 61);
      return ((value ^ value >>> 14) >>> 0) / 4294967296;
    };
    return {
      next,
      chance: share => next() < share,
      between: (low, high) => low + (high - low) * next(),
      whole: (low, high) => low + Math.floor(next() * (high - low + 1)),
      pick: list => list[Math.floor(next() * list.length)]
    };
  }

  // ---------- The time of day

  const DAY = {
    horizon: tone([0.66, 0.78, 0.90]), horizonSun: tone([0.92, 0.88, 0.82]), middle: tone([0.26, 0.50, 0.86]), middleSun: tone([0.48, 0.64, 0.86]), zenith: tone([0.05, 0.20, 0.62]),
    glowWide: [0.10, 0.09, 0.06], cloudBody: [0.70, 0.74, 0.82], cloudBodySun: [0.85, 0.84, 0.82], cloudEdge: [1.25, 1.25, 1.25], cloudEdgeSun: [1.4, 1.35, 1.25], stars: 0,
    sunlight: [2.35, 2.05, 1.60], ambient: [0.40, 0.46, 0.58], bounce: [0.12, 0.12, 0.09], flare: [0.2, 0.18, 0.12], lamps: 0.6, waterTint: [0.03, 0.17, 0.27], fogRange: 270, exposure: 0.76
  };
  const DUSK = {
    horizon: tone([0.42, 0.24, 0.46]), horizonSun: tone([1.10, 0.42, 0.42]), middle: tone([0.16, 0.13, 0.40]), middleSun: tone([0.50, 0.22, 0.46]), zenith: tone([0.025, 0.035, 0.18]),
    glowWide: [0.30, 0.09, 0.12], glowNear: [1.2, 0.5, 0.35], cloudBody: [0.10, 0.06, 0.17], cloudBodySun: [0.42, 0.13, 0.22], cloudEdge: [0.42, 0.22, 0.42], cloudEdgeSun: [1.5, 0.55, 0.50], stars: 1.3,
    disc: [6.0, 3.6, 2.4], sunlight: [2.3, 0.95, 0.75], ambient: [0.27, 0.22, 0.42], bounce: [0.18, 0.08, 0.10], flare: [0.8, 0.3, 0.25], lamps: 1.4, waterTint: [0.05, 0.08, 0.20], exposure: 0.92
  };
  const MIST = {
    horizon: tone([0.56, 0.63, 0.66]), horizonSun: tone([0.72, 0.72, 0.68]), middle: tone([0.42, 0.50, 0.56]), middleSun: tone([0.55, 0.58, 0.58]), zenith: tone([0.26, 0.34, 0.42]),
    glowWide: [0.08, 0.07, 0.05], glowNear: [0.3, 0.27, 0.2], cloudBody: [0.36, 0.41, 0.46], cloudBodySun: [0.5, 0.5, 0.5], cloudEdge: [0.6, 0.65, 0.68], cloudEdgeSun: [0.8, 0.8, 0.76], stars: 0,
    disc: [1.5, 1.4, 1.2], sunlight: [1.05, 1.0, 0.86], ambient: [0.46, 0.52, 0.56], bounce: [0.06, 0.07, 0.06], flare: [0.1, 0.1, 0.08], lamps: 1.2, waterTint: [0.04, 0.12, 0.14], fogRange: 135, exposure: 0.84
  };
  // The turn of the sun from the best view, its height, and what it looks like
  const TIMES = {
    dawn: { name: 'at dawn', sky: scenes.pagoda.sky, sun: die => [die.pick([-1, 1]) * die.between(100, 130), die.between(0.34, 0.5)] },
    day: { name: 'by day', sky: DAY, sun: die => [die.pick([-1, 1]) * die.between(75, 125), die.between(0.6, 1.0)] },
    sunset: { name: 'at sunset', sky: {}, sun: die => [die.between(-9, 9), die.between(0.075, 0.12)] },
    dusk: { name: 'at dusk', sky: DUSK, sun: die => [die.between(-14, 14), die.between(0.05, 0.10)] },
    mist: { name: 'in the mist', sky: MIST, sun: die => [die.pick([-1, 1]) * die.between(60, 110), die.between(0.5, 0.8)] },
    night: { name: 'at night', sky: scenes.castle.sky, sun: die => [die.between(-11, 11), die.between(0.24, 0.36)] },
    aurora: { name: 'under northern lights', sky: scenes.winter.sky, sun: () => [-140, 0.55] }
  };
  const LIGHT = ['dawn', 'day', 'day', 'sunset', 'sunset', 'dusk', 'mist', 'night'];

  // ---------- What is built of what

  const MATERIALS = {
    oak: { walls: [['oak_planks', 1]], frame: 'oak_log', base: [['cobblestone', 0.7], ['mossy_cobblestone', 0.3]], roof: 'dark_oak_planks', fence: 'oak_planks' },
    birch: { walls: [['white_terracotta', 1]], frame: 'birch_log', base: [['stone_bricks', 1]], roof: 'spruce_planks', fence: 'birch_planks' },
    timber: { walls: [['white_concrete', 1]], frame: 'dark_oak_log', base: STONE, roof: 'mangrove_planks', fence: 'dark_oak_planks' },
    spruce: { walls: [['stripped_spruce_log', 0.6], ['spruce_planks', 0.4]], frame: 'spruce_log', base: [['cobblestone', 0.7], ['stone', 0.3]], roof: 'dark_oak_planks', fence: 'spruce_planks' },
    cherry: { walls: [['cherry_planks', 1]], frame: 'cherry_log', base: [['polished_andesite', 1]], roof: 'deepslate_tiles', fence: 'cherry_planks' },
    stone: { walls: STONE, frame: 'stripped_oak_log', base: [['cobblestone', 1]], roof: 'deepslate_tiles', fence: 'spruce_planks' },
    sand: { walls: [['smooth_sandstone', 0.6], ['cut_sandstone', 0.25], ['sandstone', 0.15]], frame: 'chiseled_sandstone', base: [['cut_sandstone', 1]], roof: 'smooth_sandstone', fence: 'sandstone' },
    prism: { walls: [['calcite', 0.8], ['white_concrete', 0.2]], frame: 'stripped_oak_log', base: [['polished_andesite', 1]], roof: 'dark_prismarine', fence: 'oak_planks' }
  };
  const lampOn = block('lantern', SHAPES.lantern);
  const lampUnder = block('lantern', SHAPES.hanging);

  // ---------- Buildings, each on level ground around x and z. m is what of, die the dice

  function house(w, x, z, m, die, { wide = die.whole(5, 7), deep = die.whole(4, 6), tall = die.whole(4, 5), snow = false } = {}) {
    const y = w.ground(x, z);
    const across = die.chance(0.5);
    const [a, b, c, d] = [x - wide, z - deep, x + wide, z + deep];
    const walls = mixed(m.walls);
    w.box(a, y - 5, b, c, y - 1, d, mixed(m.base));
    w.box(a, y, b, c, y + tall, d, 0);
    w.sides(a, y, b, c, y, d, mixed(m.base));
    w.sides(a, y + 1, b, c, y + tall, d, walls);
    for (const px of [a, c]) for (const pz of [b, d]) w.box(px, y, pz, px, y + tall, pz, block(m.frame));
    for (const along of [-3, 3]) for (const up of [2, 3]) {
      w.box(x + along, y + up, d, x + along + 1, y + up, d, block('window'));
      for (const side of [a, c]) w.box(side, y + up, z + along - 1, side, y + up, z + along, block('window'));
    }
    w.box(x, y, d, x, y + 1, d, block('dark_oak_planks'));
    w.set(x, y + 3, d + 1, lampUnder);
    w.set(x, y + 4, d + 1, slab(m.roof));
    const roof = gableRoof(w, a - 1, b - 1, c + 1, d + 1, y + tall, m.roof, { across, gable: walls(x, y, z), snow });
    if (across) w.box(x - 1, y + tall + 1, d, x + 1, y + tall + 2, d, block('window'));
    const [hx, hz] = [x + (across ? 4 : wide - 2), z - (across ? deep - 2 : 3)];
    w.box(hx, y, hz, hx, roof + 3, hz, block('cobblestone'));
  }

  function windmill(w, x, z, m, die) {
    const y = w.ground(x, z);
    const tall = die.whole(17, 23);
    const [walls, base] = [mixed(m.walls), mixed(m.base)];
    for (let up = -5; up <= tall; up += 1) w.round(x, z, 5.2 - Math.max(0, up) / tall * 1.8, y + up, y + up, up < 5 ? base : walls);
    w.box(x - 1, y, z + 4, x + 1, y + 2, z + 6, 0);
    w.box(x, y, z + 4, x, y + 1, z + 4, block('dark_oak_planks'));
    for (const up of [7, 8, 12, 13]) w.box(x, y + up, z + 2, x, y + up, z + 5, block('window'));
    cone(w, x, z, 5, y + tall + 1, block(m.roof), 0.75);
    // The sails, seen from the wall
    const [hub, front] = [y + tall - 1, z + 6];
    w.box(x, hub, z, x, hub, front, block(m.frame, SHAPES.logZ));
    const turned = die.chance(0.5);
    for (let far = 1; far <= 13; far += 1) for (const [sx, sy] of turned ? [[1, 1], [-1, 1], [1, -1], [-1, -1]] : [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const reach = turned ? far * 0.72 : far;
      const [px, py] = [Math.round(sx * reach), Math.round(sy * reach)];
      w.set(x + px, hub + py, front, block(m.frame));
      if (far > 3) for (let side = 1; side <= 3; side += 1) {
        const [ox, oy] = turned ? [sx > 0 ? 0 : 0, sy * sx * side] : [-sy * side, sx * side];
        w.set(x + px + ox, hub + py + oy, front, block('white_wool'));
      }
    }
  }

  function lighthouse(w, x, z, m, die) {
    const y = w.ground(x, z);
    const tall = die.whole(22, 30);
    const [one, two] = die.pick([['white_concrete', 'red_concrete'], ['white_concrete', 'blue_concrete'], ['calcite', 'deepslate_tiles'], ['white_concrete', 'orange_terracotta']]);
    const band = die.whole(4, 6);
    w.round(x, z, 6, y - 6, y, mixed(STONE));
    for (let up = 1; up <= tall; up += 1) w.round(x, z, 4 - up / tall * 1.3, y + up, y + up, block(Math.floor(up / band) % 2 ? two : one));
    for (let up = 6; up < tall - 2; up += 6) w.box(x, y + up, z, x, y + up + 1, z + 4, block('window'));
    w.round(x, z, 4, y + tall + 1, y + tall + 1, block('polished_andesite'));
    for (const [dx, dz] of [[-4, 0], [4, 0], [0, 4], [0, -4], [3, 3], [-3, 3], [3, -3], [-3, -3]]) w.link(x + dx, y + tall + 2, z + dz, 'dark_oak_planks');
    w.round(x, z, 2, y + tall + 2, y + tall + 4, block('glowstone'));
    for (const [dx, dz] of [[-2, -1], [-2, 1], [2, -1], [2, 1]]) w.box(x + dx, y + tall + 2, z + dz, x + dx, y + tall + 4, z + dz, block('polished_andesite'));
    cone(w, x, z, 3, y + tall + 5, block(two), 0.8);
  }

  function castle(w, x, z, m, die) {
    const y = w.ground(x, z);
    const stone = mixed(die.pick([STONE, [['deepslate_bricks', 0.8], ['deepslate_tiles', 0.2]], [['stone_bricks', 0.6], ['andesite', 0.4]], [['calcite', 0.7], ['white_concrete', 0.3]]]));
    const roof = block(die.pick(['deepslate_tiles', 'dark_prismarine', 'red_nether_bricks', 'spruce_planks']));
    const flag = block(die.pick(['red_wool', 'white_wool', 'blue_concrete']), SHAPES.sheetX);
    const tower = (tx, tz, radius, tall) => {
      w.round(tx, tz, radius, y - 6, y + tall, stone);
      w.round(tx, tz, radius + 1, y + tall - 1, y + tall, stone);
      for (let up = 5; up < tall - 3; up += 5) for (const [dx, dz] of [[0, 1], [-1, 0], [1, 0]]) w.box(tx + dx * Math.round(radius), y + up, tz + dz * Math.round(radius), tx + dx * Math.round(radius), y + up + 1, tz + dz * Math.round(radius), block('window'));
      const top = cone(w, tx, tz, radius + 1, y + tall + 1, roof, 0.5);
      w.link(tx, top, tz, 'spruce_planks');
      w.box(tx + 1, top, tz, tx + 2, top, tz, flag);
    };
    const reach = die.whole(12, 17);
    w.sides(x - reach, y - 6, z - reach, x + reach, y + 7, z + reach, stone);
    w.sides(x - reach, y + 8, z - reach, x + reach, y + 8, z + reach, (bx, by, bz) => (bx + bz) % 2 ? 0 : stone(bx, by, bz));
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) tower(x + sx * reach, z + sz * reach, die.pick([3, 4]), die.whole(11, 16));
    w.box(x - 2, y, z + reach, x + 2, y + 4, z + reach, 0);
    for (const side of [-3, 3]) w.set(x + side, y + 4, z + reach + 1, lampUnder);
    const [wide, tall] = [die.whole(6, 8), die.whole(12, 17)];
    w.box(x - wide, y, z - wide, x + wide, y + tall, z + wide, stone);
    for (let up = 4; up < tall - 3; up += 6) for (let along = 2 - wide; along <= wide - 2; along += 3) {
      w.box(x + along, y + up, z + wide, x + along, y + up + 2, z + wide, block('window'));
      w.box(x - wide, y + up, z + along, x - wide, y + up + 2, z + along, block('window'));
    }
    hipRoof(w, x - wide - 1, z - wide - 1, x + wide + 1, z + wide + 1, y + tall + 1, 'deepslate_tiles');
    tower(x + die.pick([-1, 1]) * wide, z + die.pick([-1, 1]) * wide, 3, tall + die.whole(6, 11));
  }

  function pagoda(w, x, z, m, die) {
    let y = w.ground(x, z);
    const floors = die.whole(3, 5);
    const roof = die.pick(['deepslate_tiles', 'dark_prismarine', 'red_nether_bricks']);
    const [post, wall] = die.pick([['stripped_mangrove_log', 'white_concrete'], ['dark_oak_log', 'white_terracotta'], ['stripped_spruce_log', 'cherry_planks']]);
    w.box(x - floors - 6, y - 5, z - floors - 6, x + floors + 6, y, z + floors + 6, mixed(STONE));
    y += 1;
    for (let floor = 0; floor < floors; floor += 1) {
      const wide = floors + 2 - floor;
      const tall = floor ? 3 : 4;
      w.sides(x - wide, y, z - wide, x + wide, y + tall - 1, z + wide, (bx, by, bz) => {
        const along = Math.abs(bx - x) === wide ? bz - z : bx - x;
        if (Math.abs(along) === wide || Math.abs(along) === 2) return block(post);
        return by === y || by === y + tall - 1 ? block('mangrove_planks') : block(Math.abs(along) < 2 ? 'window' : wall);
      });
      const out = wide + 3;
      for (let side = -out; side <= out; side += 1) for (const [dx, dz] of [[side, -out], [side, out], [-out, side], [out, side]]) w.set(x + dx, y + tall, z + dz, slab(roof));
      for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
        w.set(x + sx * out, y + tall, z + sz * out, block(roof));
        w.set(x + sx * out, y + tall + 1, z + sz * out, slab(roof));
        w.set(x + sx * out, y + tall - 1, z + sz * out, lampUnder);
      }
      const last = floor === floors - 1;
      const top = hipRoof(w, x - out + 1, z - out + 1, x + out - 1, z + out - 1, y + tall, roof, last ? 99 : 3);
      w.box(x - wide + 1, y + tall, z - wide + 1, x + wide - 1, y + tall + 1, z + wide - 1, block('spruce_planks'));
      if (last) w.box(x, top - 1, z, x, top + 2, z, block('gold_block'));
      y += tall + 3;
    }
  }

  function pyramid(w, x, z, m, die) {
    const y = w.ground(x, z) - 1;
    const [walls, step] = die.pick([
      [[['smooth_sandstone', 0.55], ['cut_sandstone', 0.25], ['sandstone', 0.20]], 1],
      [[['mossy_stone_bricks', 0.45], ['stone_bricks', 0.35], ['mossy_cobblestone', 0.20]], 3],
      [[['stone_bricks', 0.5], ['andesite', 0.3], ['mossy_stone_bricks', 0.2]], 2]
    ]);
    const stone = mixed(walls);
    const wide = die.whole(17, 23);
    let up = 0;
    w.box(x - wide, y - 7, z - wide, x + wide, y - 1, z + wide, stone);
    for (let reach = wide; reach >= (step > 1 ? 5 : 0); reach -= step) for (let part = 0; part < step; part += 1, up += 1) w.box(x - reach, y + up, z - reach, x + reach, y + up, z + reach, stone);
    if (step > 1) {
      // A temple on top, and the stairs to it
      w.box(x - 4, y + up, z - 4, x + 4, y + up + 5, z + 4, stone);
      w.box(x - 1, y + up, z + 3, x + 1, y + up + 3, z + 4, block('window'));
      w.box(x - 5, y + up + 6, z - 5, x + 5, y + up + 6, z + 5, slab('stone_bricks'));
      for (let level = 0; level < up; level += 1) w.box(x - 2, y + level, z + 4, x + 2, y + level, z + wide + 2 - level, stone);
      for (const side of [-3, 3]) for (let level = 0; level < up; level += step) w.set(x + side, y + level + 1, z + wide + 1 - level, lampOn);
    } else {
      w.box(x, y + up - 3, z, x, y + up, z, block('gold_block'));
      w.box(x - 3, y, z + wide - 6, x + 3, y + 7, z + wide, stone);
      w.box(x - 1, y + 1, z + wide, x + 1, y + 5, z + wide, block('obsidian'));
      for (const side of [-2, 2]) w.set(x + side, y + 5, z + wide + 1, lampUnder);
    }
  }

  function ruins(w, x, z, m, die) {
    const y = w.ground(x, z);
    const stone = mixed(die.pick([[['mossy_stone_bricks', 0.4], ['cracked_stone_bricks', 0.3], ['stone_bricks', 0.3]], [['calcite', 0.7], ['polished_andesite', 0.3]], [['cut_sandstone', 0.6], ['smooth_sandstone', 0.4]]]));
    const [reach, tall] = [die.whole(9, 13), die.whole(10, 15)];
    w.round(x, z, reach + 3, y - 4, y - 1, stone);
    const count = die.whole(8, 12);
    const tops = [];
    for (let number = 0; number < count; number += 1) {
      const angle = number / count * 2 * Math.PI;
      const [px, pz] = [Math.round(x + Math.cos(angle) * reach), Math.round(z + Math.sin(angle) * reach)];
      const whole = die.chance(0.6);
      const high = whole ? tall : die.whole(3, tall - 2);
      w.box(px - 1, y, pz - 1, px + 1, y + 1, pz + 1, stone);
      w.box(px, y + 2, pz, px + 1, y + high, pz + 1, stone);
      if (whole) w.box(px - 1, y + high, pz - 1, px + 2, y + high, pz + 2, stone);
      tops.push([px, pz, whole]);
    }
    tops.forEach(([px, pz, whole], number) => {
      const [nx, nz, next] = tops[(number + 1) % count];
      if (!whole || !next) return;
      const steps = Math.max(Math.abs(nx - px), Math.abs(nz - pz));
      for (let step = 0; step <= steps; step += 1) {
        const [bx, bz] = [Math.round(px + (nx - px) * step / steps), Math.round(pz + (nz - pz) * step / steps)];
        w.box(bx, y + tall + 1, bz, bx + 1, y + tall + 2, bz + 1, stone);
      }
    });
    // What is left of an altar
    w.box(x - 2, y, z - 2, x + 2, y, z + 2, stone);
    w.set(x, y + 1, z, block(die.pick(['gold_block', 'crying_obsidian', 'glowstone', 'amethyst_block'])));
    for (const side of [-2, 2]) w.set(x + side, y + 1, z + 2, lampOn);
  }

  function greatTree(w, x, z, m, die, { leaves = 'oak_leaves', log = 'oak_log' } = {}) {
    const y = w.ground(x, z);
    const tall = die.whole(18, 25);
    const cloud = (cx, cy, cz, wide, high) => {
      for (let dy = -high; dy <= high; dy += 1) for (let dz = -wide; dz <= wide; dz += 1) for (let dx = -wide; dx <= wide; dx += 1) {
        if (Math.hypot(dx / wide, dy / high, dz / wide) + (hash(cx + dx, cz + dz, cy + dy) - 0.5) * 0.35 < 0.95) w.put(cx + dx, cy + dy, cz + dz, block(leaves));
      }
    };
    for (let number = 0; number < 9; number += 1) {
      const angle = number / 9 * 2 * Math.PI + die.between(-0.3, 0.3);
      const reach = die.between(6, 11);
      const [ex, ey, ez] = [x + Math.cos(angle) * reach, y + tall + die.between(-6, 3), z + Math.sin(angle) * reach];
      for (let step = 0; step <= 14; step += 1) w.set(Math.round(x + (ex - x) * step / 14), Math.round(y + tall - 9 + (ey - y - tall + 9) * step / 14), Math.round(z + (ez - z) * step / 14), block(log));
      cloud(Math.round(ex), Math.round(ey + 1), Math.round(ez), die.whole(5, 7), 3);
      if (number % 3 === 0) w.set(Math.round(ex), Math.round(ey - 3), Math.round(ez), lampUnder);
    }
    cloud(x, y + tall + 4, z, 8, 4);
    for (let up = -4; up <= tall; up += 1) w.round(x, z, up < 2 ? 3.2 : 2.2 - up / tall, y + up, y + up, block(log));
  }

  function torii(w, x, z) {
    const red = block('stripped_mangrove_log');
    const y = w.ground(x, z);
    for (const side of [-4, 4]) {
      w.box(x + side, y - 4, z, x + side, y + 8, z, red);
      w.set(x + side, y, z, block('deepslate_tiles'));
      w.set(x + side, y + 5, z + 1, lampUnder);
    }
    w.box(x - 5, y + 6, z, x + 5, y + 6, z, block('mangrove_planks'));
    w.box(x - 5, y + 8, z, x + 5, y + 8, z, block('stripped_mangrove_log', SHAPES.logX));
    w.box(x - 7, y + 9, z, x + 7, y + 9, z, slab('deepslate_tiles'));
  }

  function ship(w, x, z, m, die, level) {
    const hull = die.pick(['dark_oak_planks', 'spruce_planks', 'mangrove_planks']);
    const sail = block(die.pick(['white_wool', 'white_wool', 'red_wool']));
    for (let along = -11; along <= 13; along += 1) {
      const width = along < 6 ? 4 : Math.round(4 - (along - 6) * 0.55);
      for (let up = -2; up <= 3; up += 1) {
        const reach = Math.max(0, width - (up < 0 ? -up : 0));
        for (let side = -reach; side <= reach; side += 1) if (Math.abs(side) === reach || up === 1 || along === -11) w.set(x + along, level + up, z + side, block(up === 2 ? 'stripped_oak_log' : hull, up === 2 ? SHAPES.logX : 0));
      }
    }
    w.box(x - 11, level + 4, z - 4, x - 6, level + 6, z + 4, block(hull));
    w.box(x - 11, level + 5, z + 4, x - 7, level + 5, z + 4, block('window'));
    w.set(x - 11, level + 7, z, lampOn);
    for (const [mast, tall] of [[-3, 19], [6, 15]]) {
      w.box(x + mast, level + 2, z, x + mast, level + tall, z, block('spruce_log'));
      for (let up = 6; up < tall; up += 1) {
        const long = Math.round(5 - (up - 6) / (tall - 6) * 2.5);
        w.box(x + mast - long, level + up, z + 1, x + mast + long - 1, level + up, z + 1, sail);
      }
    }
  }

  function balloon(w, x, z, m, die) {
    const y = Math.min(TOP - 22, w.ground(x, z) + die.whole(24, 32));
    const colors = die.pick([['red_wool', 'white_wool'], ['orange_terracotta', 'white_wool'], ['blue_concrete', 'white_wool'], ['cherry_planks', 'white_wool'], ['gold_block', 'red_wool']]);
    for (let dy = -8; dy <= 7; dy += 1) {
      const wide = 7.4 * Math.sqrt(Math.max(0, 1 - (dy / 8.2) ** 2)) * (dy < 0 ? 1 + dy / 22 : 1);
      w.round(x, z, wide, y + 8 + dy, y + 8 + dy, (bx, by, bz) => block(colors[Math.floor((Math.atan2(bz - z, bx - x) / Math.PI + 1) * 5) % 2]), dy > -7 && dy < 6);
    }
    for (const dx of [-2, 2]) for (const dz of [-2, 2]) for (let up = -4; up <= 1; up += 1) w.link(x + dx, y + up, z + dz, 'spruce_planks');
    w.sides(x - 2, y - 6, z - 2, x + 2, y - 5, z + 2, block('spruce_planks'));
    w.box(x - 2, y - 7, z - 2, x + 2, y - 7, z + 2, block('dark_oak_planks'));
    w.set(x, y - 3, z, block('shroomlight'));
  }

  function obelisk(w, x, z, m, die) {
    const y = w.ground(x, z);
    const stone = mixed(die.pick([[['polished_blackstone_bricks', 0.8], ['gilded_blackstone', 0.2]], [['obsidian', 0.7], ['crying_obsidian', 0.3]], [['cut_sandstone', 1]], [['deepslate_tiles', 0.85], ['deepslate_bricks', 0.15]]]));
    const tall = die.whole(18, 26);
    w.box(x - 6, y - 4, z - 6, x + 6, y, z + 6, stone);
    w.box(x - 4, y + 1, z - 4, x + 4, y + 2, z + 4, stone);
    for (let up = 3; up <= tall; up += 1) { const reach = up < tall * 0.7 ? 2 : 1; w.box(x - reach, y + up, z - reach, x + reach, y + up, z + reach, stone); }
    w.box(x, y + tall + 1, z, x, y + tall + 2, z, block('gold_block'));
    for (const dx of [-5, 5]) for (const dz of [-5, 5]) { w.box(x + dx, y + 1, z + dz, x + dx, y + 4, z + dz, stone); w.set(x + dx, y + 5, z + dz, lampOn); }
  }

  function portal(w, x, z, m, die) {
    const y = w.ground(x, z);
    const black = mixed([['polished_blackstone_bricks', 0.66], ['cracked_polished_blackstone_bricks', 0.20], ['gilded_blackstone', 0.06], ['blackstone', 0.08]]);
    const [wide, tall] = [die.whole(4, 6), die.whole(10, 15)];
    w.box(x - wide - 4, y - 3, z - 4, x + wide + 4, y, z + 4, black);
    w.box(x - wide, y + 1, z, x + wide, y + tall, z, mixed([['obsidian', 0.68], ['crying_obsidian', 0.32]]));
    w.box(x - wide + 1, y + 2, z, x + wide - 1, y + tall - 1, z, block('portal', SHAPES.sheetX));
    for (const side of [-wide - 3, wide + 3]) for (const deep of [-3, 3]) {
      const high = die.whole(5, 9);
      w.box(x + side, y + 1, z + deep, x + side, y + high, z + deep, black);
      w.set(x + side, y + high + 1, z + deep, block('soul_lantern', SHAPES.lantern));
    }
  }

  /** A keep of nether bricks with high windows. */
  function netherKeep(w, x, z, m, die) {
    const y = w.ground(x, z);
    const [name, brick] = die.pick([
      ['nether_bricks', mixed([['nether_bricks', 0.86], ['cracked_nether_bricks', 0.10], ['red_nether_bricks', 0.04]])],
      ['polished_blackstone_bricks', mixed([['polished_blackstone_bricks', 0.75], ['cracked_polished_blackstone_bricks', 0.17], ['gilded_blackstone', 0.08]])],
      ['red_nether_bricks', mixed([['red_nether_bricks', 0.85], ['nether_bricks', 0.15]])]
    ]);
    const [wide, tall] = [die.whole(7, 10), die.whole(12, 18)];
    w.box(x - wide, FLOOR, z - wide, x + wide, y + tall, z + wide, brick);
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      const high = tall + die.whole(2, 8);
      const [tx, tz] = [x + sx * wide, z + sz * wide];
      w.box(tx - 2, FLOOR, tz - 2, tx + 2, y + high, tz + 2, brick);
      hipRoof(w, tx - 3, tz - 3, tx + 3, tz + 3, y + high + 1, name);
      w.box(tx, y + high - 5, tz + 2, tx, y + high - 2, tz + 2, block('window'));
    }
    for (let along = 3 - wide; along <= wide - 3; along += 2) for (const up of [4, 10]) if (up < tall - 3) {
      w.box(x + along, y + up, z + wide, x + along, y + up + 3, z + wide, block('window'));
      w.box(x - wide, y + up, z + along, x - wide, y + up + 3, z + along, block('window'));
    }
    hipRoof(w, x - wide, z - wide, x + wide, z + wide, y + tall + 1, name);
    for (const side of [-3, 3]) w.set(x + side, y + 3, z + wide + 1, lampUnder);
  }

  function endTower(w, x, z, m, die) {
    let y = w.ground(x, z);
    w.box(x - 7, y - 3, z - 7, x + 7, y, z + 7, block('purpur_block'));
    const floors = die.whole(2, 4);
    for (let floor = 0; floor < floors; floor += 1) {
      const wide = Math.max(3, 6 - floor);
      const tall = die.whole(5, 7);
      w.sides(x - wide, y + 1, z - wide, x + wide, y + tall, z + wide, (bx, by, bz) => {
        const along = Math.abs(bx - x) === wide ? bz - z : bx - x;
        if (Math.abs(along) === wide) return block('purpur_pillar');
        return Math.abs(along) < 2 && by > y + 2 && by < y + tall ? block('magenta_stained_glass') : block('end_stone_bricks');
      });
      w.box(x, y + 2, z, x, y + tall - 1, z, block('end_rod', SHAPES.rod));
      w.box(x - wide - 1, y + tall + 1, z - wide - 1, x + wide + 1, y + tall + 1, z + wide + 1, block('purpur_block'));
      for (const dx of [-1, 1]) for (const dz of [-1, 1]) w.set(x + dx * (wide + 1), y + tall + 2, z + dz * (wide + 1), block('end_rod', SHAPES.rod));
      y += tall + 1;
      if (floor < floors - 1 && die.chance(0.6)) {
        w.box(x - 2, y + 1, z - 2, x + 2, y + 5, z + 2, block('purpur_pillar'));
        y += 5;
        w.box(x - wide, y, z - wide, x + wide, y, z + wide, block('purpur_block'));
      }
    }
    hipRoof(w, x - 3, z - 3, x + 3, z + 3, y + 1, 'purpur_block');
  }

  /** Pillars of obsidian that carry crystals. */
  function crystals(w, x, z, m, die) {
    const count = die.whole(4, 6);
    for (let number = 0; number < count; number += 1) {
      const angle = number / count * 2 * Math.PI + 0.4;
      const [px, pz] = [Math.round(x + Math.cos(angle) * 15), Math.round(z + Math.sin(angle) * 15)];
      const [radius, tall, y] = [die.between(1.8, 3.2), die.whole(12, 28), w.ground(px, pz)];
      w.round(px, pz, radius, y - 5, y + tall, mixed([['obsidian', 0.96], ['crying_obsidian', 0.04]]));
      w.set(px, y + tall + 1, pz, block('bedrock'));
      w.set(px, y + tall + 2, pz, block('end_crystal', SHAPES.core));
    }
  }

  // Name, how much level ground around it, and where it can stand
  const SIGHTS = {
    village: { name: 'village', reach: 20, build: null },
    windmill: { name: 'windmill', reach: 9, build: windmill },
    lighthouse: { name: 'lighthouse', reach: 8, build: lighthouse },
    castle: { name: 'castle', reach: 22, build: castle },
    pagoda: { name: 'pagoda', reach: 14, build: pagoda },
    pyramid: { name: 'pyramid', reach: 26, build: pyramid },
    ruins: { name: 'ruins', reach: 17, build: ruins },
    tree: { name: 'great tree', reach: 7, build: greatTree },
    obelisk: { name: 'obelisk', reach: 9, build: obelisk },
    portal: { name: 'portal', reach: 12, build: portal },
    keep: { name: 'keep', reach: 13, build: netherKeep },
    tower: { name: 'tower', reach: 9, build: endTower },
    crystals: { name: 'crystals', reach: 20, build: crystals }
  };

  // ---------- The biomes

  const plain = (wood, height = 4) => (w, x, y, z, extra) => trees.round(w, x, y, z, wood, height + extra);
  const spruce = snowy => (w, x, y, z, extra) => trees.spruce(w, x, y, z, 7 + extra * 3, snowy);
  const cherry = (w, x, y, z, extra) => trees.cherry(w, x, y, z, 5 + extra);
  const SNOWY = [block('snowy_grass'), block('dirt'), block('stone')];
  const DESERT = [block('sand'), block('sand'), block('sandstone')];
  const MOSS = [block('moss_block'), block('dirt'), block('stone')];
  const BANK = [block('gravel'), block('dirt'), block('stone')];
  const EARTH = [block('dirt'), block('dirt'), block('stone')];
  const BANDS = ['orange_terracotta', 'orange_terracotta', 'white_terracotta', 'orange_terracotta', 'sandstone', 'orange_terracotta', 'mangrove_planks'];

  // Snow blown together, higher in the middle
  const drifts = (x, z, chance) => {
    const high = noise(x / 6, z / 6, 19) + (chance - 0.5) * 0.18;
    return high > 0.72 ? slab('snow') : high > 0.56 ? block('snow', SHAPES.layer) : high > 0.46 ? block('snow', SHAPES.carpet) : 0;
  };

  const BIOMES = {
    meadow: { name: 'Meadow', soil: GRASS, trees: [plain('oak'), plain('birch', 5)], woods: 0.45, plants: meadow(1.9), of: ['oak', 'birch', 'timber', 'stone'], sights: ['village', 'windmill', 'castle', 'ruins', 'tree', 'windmill'] },
    birch: { name: 'Birch wood', soil: GRASS, trees: [plain('birch', 5), plain('birch', 6)], woods: 0.9, plants: meadow(1.5, ['oxeye_daisy', 'cornflower', 'allium']), of: ['birch', 'prism', 'timber'], sights: ['village', 'ruins', 'castle', 'tree', 'windmill'] },
    cherry: { name: 'Cherry grove', soil: GRASS, trees: [cherry], woods: 0.8, plants: (x, z, chance) => chance > 0.86 - noise(x / 9, z / 9, 24) * 0.45 && chance < 0.9 ? block('pink_petals', SHAPES.carpet) : meadow(1.3, ['pink_tulip', 'allium'])(x, z, chance), of: ['cherry', 'prism', 'timber'], sights: ['pagoda', 'pagoda', 'village', 'ruins', 'tree'], tree: { leaves: 'cherry_leaves', log: 'cherry_log' } },
    taiga: { name: 'Taiga', soil: GRASS, trees: [spruce(false)], woods: 1, plants: (x, z, chance) => chance < 0.24 * noise(x / 6, z / 6, 23) * 2 ? block(chance < 0.12 ? 'fern' : 'short_grass') : 0, of: ['spruce', 'stone'], sights: ['village', 'castle', 'ruins', 'obelisk', 'lighthouse'], tree: { leaves: 'spruce_leaves', log: 'spruce_log' } },
    snow: { name: 'Snowfield', soil: SNOWY, snow: true, trees: [spruce(true)], woods: 0.7, plants: (x, z, chance) => chance < 0.05 * noise(x / 7, z / 7, 23) * 2 ? block(chance < 0.02 ? 'fern' : 'short_grass') : drifts(x, z, chance), of: ['spruce', 'stone'], sights: ['village', 'village', 'castle', 'ruins', 'lighthouse', 'pagoda'], times: ['aurora', 'aurora', 'dawn', 'day', 'dusk', 'night', 'mist'], tree: { leaves: 'spruce_leaves', log: 'spruce_log' } },
    ice: { name: 'Ice spikes', soil: [block('snow'), block('snow'), block('packed_ice')], snow: true, trees: [], woods: 0, plants: drifts, of: ['spruce', 'prism'], sights: ['castle', 'obelisk', 'ruins', 'village'], times: ['aurora', 'aurora', 'dawn', 'dusk', 'night', 'sunset'], spikes: true },
    desert: { name: 'Desert', soil: DESERT, dry: true, trees: [], woods: 0, plants: (x, z, chance) => chance < 0.03 * noise(x / 9, z / 9, 23) ? block('dead_bush') : 0, cactus: true, of: ['sand'], sights: ['pyramid', 'pyramid', 'village', 'ruins', 'obelisk'], times: ['dawn', 'day', 'day', 'sunset', 'dusk', 'night'] },
    mesa: { name: 'Badlands', soil: null, dry: true, trees: [], woods: 0, plants: (x, z, chance) => chance < 0.02 ? block('dead_bush') : 0, cactus: true, of: ['sand', 'oak'], sights: ['village', 'ruins', 'obelisk', 'pyramid', 'windmill'], times: ['dawn', 'day', 'sunset', 'sunset', 'dusk', 'night'] },
    jungle: { name: 'Jungle', soil: MOSS, trees: [plain('jungle', 7), (w, x, y, z, extra) => trees.palm(w, x, y, z, 7 + extra * 2)], woods: 1, plants: (x, z, chance) => chance < 0.35 * noise(x / 6, z / 6, 23) + 0.05 ? block(chance < 0.05 && Math.hypot(x, z) > 16 ? 'azalea_plant' : chance < 0.14 ? 'fern' : 'short_grass') : 0, of: ['oak', 'stone'], sights: ['pyramid', 'pyramid', 'ruins', 'obelisk', 'tree'], times: ['dawn', 'day', 'sunset', 'mist', 'mist'], tree: { leaves: 'jungle_leaves', log: 'jungle_log' } },
    tropics: { name: 'Tropical isles', soil: GRASS, trees: [(w, x, y, z, extra) => trees.palm(w, x, y, z, 6 + extra * 2)], woods: 0.8, plants: meadow(1.5, ['allium', 'poppy', 'dandelion']), of: ['oak', 'sand', 'prism'], sights: ['lighthouse', 'lighthouse', 'village', 'ruins', 'castle'], lands: ['sea'], times: ['dawn', 'day', 'day', 'sunset', 'sunset', 'dusk'], tree: { leaves: 'jungle_leaves', log: 'jungle_log' } }
  };
  /** Ground between the wall and the building that would hide it is lowered to the level. */
  const inView = (y, level, turn, far, spot) => {
    const within = smooth(clamp((17 - Math.abs(turn - spot[0])) / 7)) * smooth(clamp((spot[1] + 4 - far) / 10));
    return y > level ? y + (level - y) * within : y;
  };
  const LANDS = { lake: 'lake', river: 'river', sea: 'bay', valley: 'valley', heights: 'heights' };

  function overworld(die, number) {
    const kind = die.pick(Object.keys(BIOMES));
    const biome = BIOMES[kind];
    const land = die.pick(biome.lands || ['lake', 'river', 'sea', 'valley', 'heights', 'lake', 'river'].filter(name => !biome.dry || name !== 'sea'));
    const time = TIMES[die.pick(biome.times || LIGHT)];
    const sight = die.pick(biome.sights);
    const water = land === 'sea' ? -6 : -2;
    const wet = land === 'sea' || land === 'lake' || land === 'river';
    // Where the building stands: right of the wall, in sight
    const spot = [die.between(-5, 4), die.between(70, 92) + (SIGHTS[sight].reach > 20 ? 14 : 0)];
    const second = sight !== 'village' && die.chance(0.45);
    const other = [spot[0] > 0 ? die.between(-17, -11) : die.between(11, 16), spot[1] + die.between(6, 26)];
    const [relief, rise, bend] = [die.between(18, 58), die.whole(2, 5), die.between(0, 9)];
    const [flies, sails, gate, turnedLamp] = [die.chance(0.3), wet && die.chance(land === 'sea' ? 0.7 : 0), kind === 'cherry' && die.chance(0.6), die.chance(0.5)];
    const material = MATERIALS[die.pick(biome.of)];
    const farther = die.chance(0.5);
    // Snow and sand dazzle in full light
    const bright = (biome.snow || kind === 'desert' || kind === 'mesa') && (time === TIMES.day || time === TIMES.dawn) ? 0.84 : 1;
    return {
      title: `${biome.name} ${LANDS[land]}, ${SIGHTS[sight].name} ${time.name}`,
      sun: time.sun(die),
      sky: { ...time.sky, sea: wet ? 1 : 0, seaLevel: water, exposure: (time.sky.exposure || 0.8) * bright },
      build(w) {
        const own = dice(number + 77);
        const [px, pz] = w.site(...spot);
        const [ox, oz] = w.site(...other);
        const [lx, lz] = w.site(0, 38);
        const reach = SIGHTS[sight].reach;
        const places = [[px, pz, reach]];
        if (second) places.push([ox, oz, 10]);
        const near = (x, z, more = 0) => places.some(([sx, sz, wide]) => Math.max(Math.abs(x - sx), Math.abs(z - sz)) < wide + more);
        // Hills under the buildings fall off gently, to the sea farther out
        const slope = land === 'sea' ? 24 : 15;
        const rounded = (dx, dz) => Math.pow(Math.pow(Math.abs(dx), 3.2) + Math.pow(Math.abs(dz), 3.2), 1 / 3.2);
        const height = (x, z) => {
          const [turn, far] = w.seen(x, z);
          const rough = fractal(x / 36, z / 36, 12);
          let y = rough * 5 + relief * Math.pow(fractal(x / 60 + 3, z / 60, 32), 1.7) * clamp((Math.hypot(x, z) - 70) / 80);
          if (biome.dry) y += Math.abs(Math.sin(x / 19 + fractal(x / 40, z / 40, 21) * 5 + z / 31)) * 3;
          if (land === 'valley') y += smooth(clamp((Math.abs(turn) - 11) / 26)) * (relief * 0.55 + 10) * clamp((far - 34) / 40);
          if (land === 'heights') y = Math.max(y, Math.floor(fractal(x / 34 + 5, z / 34, 61) * 9) * 5 - 18) * clamp((far - 40) / 26) + y * (1 - clamp((far - 40) / 26));
          if (kind === 'mesa' && far > 46) {
            const butte = fractal(x / 26 + 9, z / 26, 62);
            y += smooth(clamp((butte - 0.52) / 0.06)) * (12 + relief * 0.4);
          }
          if (land === 'sea') {
            // Open water ahead, land on both sides and isles in between
            const aside = clamp((Math.abs(turn) - 13) / 20);
            const isle = clamp((fractal(x / 24 + 2, z / 24, 63) - (kind === 'tropics' ? 0.52 : 0.62)) * 7);
            y = water - 9 + Math.max(aside * (12 + y), isle * 13) + rough * 3;
            y = FLOOR + 2 + (y - FLOOR - 2) * clamp((HALF - Math.max(Math.abs(x), Math.abs(z))) / 24);
          } else if (wet) y = Math.max(y, water + 2);
          if (land !== 'sea') y = inView(y, 1 + rough * 2, turn, far, spot);
          for (const [sx, sz, wide] of places) y += (rise - y) * smooth(clamp((wide + 1 + slope - rounded(x - sx, z - sz) - (rough - 0.5) * 14) / slope));
          y += (0 - y) * smooth(clamp(w.home(x, z) * 1.4));
          if (land === 'lake') y = pool(y, x, z, lx, lz, 15 + bend, 11 + bend / 3, water, 13);
          if (land === 'river') {
            const off = Math.abs(far - 40 - Math.sin(turn / 13 + bend) * 6 - (noise(x / 9, z / 9, 64) - 0.5) * 5);
            const bank = smooth(clamp((17 - off) / 9));
            y += (Math.min(y, water + 1) - y) * bank;
            y += (water - 4 - y) * smooth(clamp((9 - off) / 4));
          }
          return Math.max(FLOOR + 1, Math.min(TOP - 16, y));
        };
        w.land(height, (x, z, y) => {
          if (wet && y <= water + (land === 'sea' ? 2 : 0)) return kind === 'snow' || kind === 'ice' ? [block('gravel'), block('dirt'), block('stone')] : SAND;
          if (kind === 'mesa') {
            const band = block(BANDS[((y + Math.round(noise(x / 30, z / 30, 65) * 3)) % 7 + 7) % 7]);
            return w.steep(x, z) > 3 ? [band, band, block('orange_terracotta')] : y > 14 ? [block('orange_terracotta'), band, band] : DESERT;
          }
          if (w.steep(x, z) > 4 && !biome.dry) return ROCK;
          if (biome.soil === GRASS && y > 34 + hash(x, z, 5) * 4) return SNOWY;
          // Bare and mossy patches, and gravel towards the water
          const patch = noise(x / 8 + 7, z / 8, 81) + (hash(x, z, 82) - 0.5) * 0.22;
          if (biome.soil === GRASS || biome.soil === MOSS) {
            if (wet && y <= water + 1 && patch > 0.42) return BANK;
            if (patch > 0.90) return EARTH;
            if (patch < 0.13) return biome.soil === GRASS ? MOSS : GRASS;
          }
          return biome.soil;
        });
        // The layers of the badlands show where the rock is cut
        if (kind === 'mesa') for (let z = -HALF; z < HALF; z += 1) for (let x = -HALF; x < HALF; x += 1) {
          if (w.steep(x, z) > 3) for (let y = 0; y < w.ground(x, z) - 1; y += 1) w.set(x, y, z, block(BANDS[(y + Math.round(noise(x / 30, z / 30, 65) * 3)) % 7]));
        }
        if (biome.snow && wet) for (let z = -HALF; z < HALF; z += 1) for (let x = -HALF; x < HALF; x += 1) {
          if (w.ground(x, z) < water && w.ground(x, z) > water - 4 + noise(x / 3, z / 3, 18) * 4) w.set(x, water - 1, z, block('packed_ice'));
        }

        const raise = (which, x, z) => {
          if (which !== 'village') {
            SIGHTS[which].build(w, x, z, material, own, which === 'tree' ? biome.tree : undefined);
            return;
          }
          house(w, x, z, material, own, { snow: biome.snow });
          const angle = own.between(0, 1);
          const count = own.whole(3, 5);
          for (let one = 0; one < count; one += 1) {
            const at = (one + angle) / count * 2 * Math.PI;
            house(w, Math.round(x + Math.cos(at) * 21), Math.round(z + Math.sin(at) * 19), material, own, { snow: biome.snow });
          }
          // The square with its lamps
          for (const dx of [-9, 9]) { const y = w.ground(x + dx, z + 9); w.link(x + dx, y, z + 9, material.fence); w.link(x + dx, y + 1, z + 9, material.fence); w.set(x + dx, y + 2, z + 9, lampOn); }
        };
        sow(w, 'grass snowy_grass snow sand moss_block', (x, z, chance) => near(x, z, -1) && sight !== 'village' ? 0 : wet && w.ground(x, z) <= water ? 0 : biome.plants(x, z, chance));
        raise(sight, px, pz);
        if (second) raise(own.pick(biome.sights.filter(name => name !== sight && name !== 'village' && SIGHTS[name].reach < 18).concat('obelisk')), ox, oz);
        if (gate) { const [x, z] = w.site(3, 56); torii(w, x, z); }
        if (sails) { const [x, z] = w.site(spot[0] + (spot[0] > 0 ? -1 : 1) * own.between(9, 13), own.between(46, 56)); if (w.ground(x, z) < water - 2) ship(w, x, z, material, own, water); }
        if (flies) { const [x, z] = w.site(spot[0] + (spot[0] > 0 ? -1 : 1) * own.between(9, 13), own.between(84, 112)); balloon(w, x, z, material, own); }
        if (land === 'river') {
          // A bridge to the building
          const turn = own.between(-3, 5);
          const planks = own.chance(0.5) ? material.roof : 'stone_bricks';
          for (let far = 24; far <= 58; far += 0.5) {
            const [x, z] = w.site(turn + 11 - (far - 24) / 34 * 13, far);
            const y = Math.round(1 + Math.sin(clamp((far - 24) / 34) * Math.PI) * 3);
            if (w.ground(x, z) >= y) continue;
            for (let side = -2; side <= 2; side += 1) { w.set(x + side, y - 1, z, block(planks)); if (Math.floor(far) % 9 === 0) for (let down = 2; down < 12; down += 1) w.put(x + side, y - down, z, block('stone_bricks')); }
            for (const side of [-2, 2]) { w.link(x + side, y, z, material.fence); if (Math.floor(far) % 8 === 4) w.set(x + side, y + 1, z, lampOn); }
          }
        }

        const clear = (x, z) => {
          const [turn, far] = w.seen(x, z);
          return near(x, z, sight === 'village' ? 12 : 4) || Math.abs(turn - spot[0]) < 13 && far < spot[1] || land === 'river' && Math.abs(turn) < 9 && far < 62;
        };
        if (biome.trees.length) scatter(w, biome.woods > 0.75 ? 6 : 7, (x, z) => biome.woods * (0.12 + noise(x / 30, z / 30, 72)), (x, y, z, extra, pick) => {
          if (clear(x, z) || ![block('grass'), block('snowy_grass'), block('moss_block')].includes(w.get(x, y - 1, z)) || y > 40) return;
          biome.trees[Math.floor(noise(x / 40, z / 40, 91) * biome.trees.length * 0.999)](w, x, y, z, extra, pick);
        });
        if (biome.cactus) scatter(w, 7, 0.4, (x, y, z, extra) => {
          if (!clear(x, z) && w.get(x, y - 1, z) === block('sand') && !w.get(x, y, z)) for (let up = 0; up < 2 + extra; up += 1) w.set(x, y + up, z, block('cactus', SHAPES.inset));
        });
        if (biome.spikes) scatter(w, 13, 0.7, (x, y, z, extra, pick) => {
          if (clear(x, z) || wet && y <= water) return;
          const tall = 6 + extra * 5 + Math.floor(pick * 14);
          for (let up = -2; up < tall; up += 1) w.round(x, z, (1 - up / tall) * (1.4 + tall / 9), y + up, y + up, block('packed_ice'));
        });
        // Bushes, stones and fallen trunks between the trees
        const free = (x, y, z) => !near(x, z, 2) && !(wet && y <= water) && Math.abs(w.steep(x, z)) < 3 && y < 40;
        const [leaf, trunk] = biome.tree ? [biome.tree.leaves, biome.tree.log] : kind === 'birch' ? ['birch_leaves', 'birch_log'] : ['oak_leaves', 'oak_log'];
        if (biome.trees.length) scatter(w, 9, 0.5, (x, y, z, extra, pick) => {
          if (!free(x, y, z)) return;
          if (pick < 0.62) {
            const leaves = block(hash(x, z, 83) > 0.7 && !biome.snow ? 'flowering_azalea_leaves' : leaf);
            for (let dz = -1; dz <= 1; dz += 1) for (let dx = -1; dx <= 1; dx += 1) if (!dx && !dz || hash(x + dx, z + dz, 84) > (dx && dz ? 0.75 : 0.35)) {
              const foot = w.ground(x + dx, z + dz);
              w.put(x + dx, foot, z + dz, leaves);
              if (biome.snow) w.put(x + dx, foot + 1, z + dz, block('snow', SHAPES.carpet));
            }
          } else if (pick < 0.82) for (let long = 0; long < 3 + extra; long += 1) {
            const [lx, lz] = extra % 2 ? [x + long, z] : [x, z + long];
            if (w.ground(lx, lz) === y) w.put(lx, y, lz, block(trunk, extra % 2 ? SHAPES.logX : SHAPES.logZ));
          } else {
            w.put(x, y, z, block('mossy_cobblestone'));
            if (extra) w.put(x + 1, w.ground(x + 1, z), z, slab('cobblestone'));
          }
        });
        // Rocks at the feet of the hills
        if (farther) scatter(w, 19, 0.5, (x, y, z, extra) => { if (!clear(x, z) && !(wet && y <= water)) for (let up = -1; up <= extra; up += 1) w.round(x, z, 2 - up * 0.6, y + up, y + up, mixed(biome.dry ? [['sandstone', 1]] : [['mossy_cobblestone', 0.5], ['stone', 0.5]])); });
        const fence = material.fence;
        w.wall({ bricks: brickWall(kind === 'snow' ? material.walls : [...material.base]), fence, shape: fence === 'sandstone' ? SHAPES.wall : SHAPES.fence, lamp: biome.snow && turnedLamp ? block('soul_lantern', SHAPES.lantern) : lampOn });
      }
    };
  }

  // ---------- The nether and the End

  const DEPTHS = {
    crimson: { name: 'Crimson forest', cover: 'crimson_nylium', under: 'netherrack', fog: [0.20, 0.032, 0.014], ambient: [0.46, 0.33, 0.31], fungus: 'crimson', plants: ['crimson_fungus', 'crimson_roots'], wall: [['nether_bricks', 0.85], ['chiseled_nether_bricks', 0.15]], fence: 'nether_bricks' },
    warped: { name: 'Warped forest', cover: 'warped_nylium', under: 'netherrack', fog: [0.030, 0.105, 0.125], ambient: [0.22, 0.32, 0.36], halo: [0.12, 0.55, 0.75], fungus: 'warped', plants: ['warped_fungus', 'warped_roots'], wall: [['polished_blackstone_bricks', 0.8], ['gilded_blackstone', 0.2]], fence: 'blackstone', soul: true },
    soul: { name: 'Soul valley', cover: 'soul_sand', under: 'soul_sand', fog: [0.035, 0.075, 0.100], ambient: [0.26, 0.32, 0.37], halo: [0.12, 0.55, 0.75], bones: true, plants: [], wall: [['polished_blackstone_bricks', 0.8], ['cracked_polished_blackstone_bricks', 0.2]], fence: 'blackstone', soul: true },
    basalt: { name: 'Basalt deltas', cover: 'basalt', under: 'blackstone', fog: [0.095, 0.075, 0.085], ambient: [0.36, 0.32, 0.34], pillars: true, plants: [], wall: [['blackstone', 0.4], ['polished_blackstone_bricks', 0.6]], fence: 'blackstone' }
  };
  function nether(die, number) {
    const depth = DEPTHS[die.pick(Object.keys(DEPTHS))];
    const sight = die.pick(['portal', 'keep', 'keep', 'obelisk']);
    const lava = die.chance(0.7);
    const spot = [die.between(-4, 4), die.between(48, 64)];
    const falls = die.whole(1, 5);
    const thick = die.between(75, 125);
    return {
      title: `${depth.name}, ${SIGHTS[sight].name}${lava ? ' by the lava' : ''}`,
      sun: [0, 0.3],
      sky: {
        mode: 1, fog: depth.fog, fogStart: 22, fogRange: thick, fogPower: 1.4, stars: 0, cloudy: 0, sunlight: [0, 0, 0], ambient: depth.ambient,
        bounce: [0.05, 0.03, 0.03], flare: [0.1, 0.04, 0.03], lamps: 1.7, ...(depth.halo ? { lampHalo: depth.halo } : {}),
        sea: lava ? 2 : 0, seaLevel: -4, seaGlow: [4.2, 1.5, 0.35], exposure: 0.98
      },
      build(w) {
        const own = dice(number + 77);
        const [px, pz] = w.site(...spot);
        const reach = SIGHTS[sight].reach;
        w.land((x, z) => {
          const [turn, far] = w.seen(x, z);
          let y = fractal(x / 24, z / 24, 36) * 13 - 3 + clamp((Math.abs(turn) - 13) / 22) * fractal(x / 26, z / 26, 26) * 22 * clamp((far - 30) / 30);
          if (depth.pillars) y = Math.round(y / 3) * 3 + (hash(Math.floor(x / 3), Math.floor(z / 3), 66) > 0.8 ? 3 : 0);
          if (lava) y -= smooth(clamp((11 - Math.abs(far - 33 - noise(x / 12, z / 12, 67) * 8)) / 7)) * 18;
          y = inView(y, depth.pillars ? 0 : 1, turn, far, spot);
          y += (2 - y) * smooth(clamp((reach + 9 - Math.hypot(x - px, z - pz)) / 8));
          return y + (0 - y) * smooth(clamp(w.home(x, z) * 1.4));
        }, (x, z, y) => {
          const cover = lava && y <= -3 ? 'magma' : w.steep(x, z) > 3 && !depth.pillars ? 'netherrack' : depth.cover;
          return [block(cover), block(depth.under), block(depth.under === 'blackstone' ? 'blackstone' : 'netherrack')];
        });
        roofOver(w, (x, z) => 40 - fractal(x / 22, z / 22, 40) * 20 + w.home(x, z) * 8, depth.under === 'blackstone' ? 'blackstone' : 'netherrack');
        if (depth.plants.length) sow(w, depth.cover, (x, z, chance) => chance < 0.3 * noise(x / 6, z / 6, 31) ? block(depth.plants[chance < 0.025 ? 0 : 1]) : 0);
        SIGHTS[sight].build(w, px, pz, null, own);
        for (let one = 0; one < falls; one += 1) {
          const [x, z] = w.site(own.pick([-1, 1]) * own.between(9, 30), own.between(52, 96));
          w.round(x, z, own.whole(1, 2), FLOOR, TOP - 6, (bx, y, bz) => w.get(bx, y, bz) || block('lava'));
        }
        scatter(w, depth.pillars || depth.bones ? 11 : 7, 0.6, (x, y, z, extra, pick) => {
          const [turn, far] = w.seen(x, z);
          if (y < -2 || Math.hypot(x - px, z - pz) < reach + 6 || Math.abs(turn - spot[0]) < 12 && far < spot[1]) return;
          if (depth.fungus) trees.fungus(w, x, y, z, 7 + extra * 3, depth.fungus);
          else if (depth.pillars) w.round(x, z, 1 + extra * 0.7, y, y + 5 + Math.floor(pick * 22), block('basalt'));
          else {
            // The ribs of something long dead
            for (let rib = 0; rib < 4; rib += 1) for (let step = 0; step <= 9; step += 1) for (const side of [-1, 1]) w.set(x + side * Math.round(Math.sin(step / 9 * Math.PI * 0.8) * 5), y + step, z + rib * 3, block('calcite'));
            w.box(x, y + 9, z - 1, x, y + 9, z + 10, block('calcite'));
          }
        });
        w.wall({ bricks: brickWall(depth.wall), fence: depth.fence, shape: depth.fence === 'blackstone' ? SHAPES.wall : SHAPES.fence, lamp: block(depth.soul ? 'soul_lantern' : 'lantern', SHAPES.lantern) });
      }
    };
  }

  function end(die, number) {
    const sight = die.pick(['tower', 'tower', 'crystals', 'portal', 'obelisk']);
    const spot = [die.between(-5, 4), die.between(66, 92)];
    const isles = Array.from({ length: die.whole(4, 7) }, () => [die.between(-36, 30), die.between(58, 140), die.between(9, 26), die.between(-12, 12)])
      // None before the building
      .filter(([turn, far, wide]) => Math.abs(turn - spot[0]) > 12 + wide / 2 || far > spot[1] + 30);
    const tint = [die.between(0.8, 1.3), die.between(0.7, 1.7), die.between(0.8, 1.3)];
    const towers = die.chance(0.5);
    return {
      title: `End isles, ${SIGHTS[sight].name}`,
      sun: [-100, 0.6],
      sky: { ...END_SKY, ...Object.fromEntries(['horizon', 'horizonSun', 'middle', 'fog'].map(name => [name, END_SKY[name].map((value, axis) => value * tint[axis])])) },
      build(w) {
        const own = dice(number + 77);
        const [px, pz] = w.site(...spot);
        const reach = SIGHTS[sight].reach;
        const lands = isles.map(([turn, far, wide, y]) => [...w.site(turn, far), wide, wide, y]);
        endLand(w, [[w.middle, 2, 30 + w.tilesX, 26, 0], [px, pz, reach + 16, reach + 14, -3], ...lands], 3.5);
        SIGHTS[sight].build(w, px, pz, null, own);
        if (towers) for (const [x, z, wide] of lands) if (wide > 17 && Math.hypot(x - px, z - pz) > 36) { endTower(w, x, z, null, own); break; }
        growChorus(w, 9, (x, z) => Math.hypot(x - px, z - pz) > reach + 5 && (Math.abs(w.seen(x, z)[0] - spot[0]) > 10 || w.seen(x, z)[1] > spot[1]));
        w.wall({ bricks: brickWall([['end_stone_bricks', 0.75], ['purpur_block', 0.25]]), fence: 'purpur_block', shape: SHAPES.wall, lamp: block('end_rod', SHAPES.rod) });
      }
    };
  }

  /** The place of this number: a scene like those of mapart-scenes.js, with a title and its seed. */
  globalThis.mapartScenes.makePlace = number => {
    const die = dice(number);
    const world = die.next();
    const place = (world < 0.8 ? overworld : world < 0.93 ? nether : end)(die, number);
    // Never 0: that is the land of the scenes built by hand
    return { ...place, seed: (number >>> 0) % 1000003 + 1 };
  };
})();
