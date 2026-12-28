'use strict';

// The places a finished map art can hang in front of when it is drawn as a
// picture (mapart-render.js): each one builds a small world of the game's blocks
// and says how its sky and light look.

(() => {
  // Blocks: west to east and north to south, and up
  const WORLD = 320;
  const TALL = 80;
  const FLOOR = -22;
  const HALF = WORLD / 2;
  const TOP = FLOOR + TALL;
  const AIR = 32768;

  // How a block fills its cell. The shapes from fence on have 16 forms each, by
  // the sides they reach to: 1 north, 2 east, 4 south, 8 west
  const SHAPES = {
    cube: 0, cross: 1, slab: 2, slabHigh: 3, stairs: 4, lantern: 12, hanging: 13, rod: 14,
    fence: 16, wall: 32, pane: 48,
    carpet: 64, layer: 65, logX: 66, logZ: 67, inset: 70, sheetX: 71, sheetZ: 72, stalk: 73, core: 74
  };
  // The light a block spreads: 0 to 15 of red, green and blue at its brightest
  const HUES = { warm: [15, 9, 4], soul: [4, 12, 15], lava: [15, 7, 2], white: [15, 13, 15], violet: [10, 4, 15], berry: [15, 10, 4] };

  // ---------- The blocks: name, textures (top, sides, bottom), and what is special

  const BLOCKS = [null];
  const TEXTURES = ['water_still', 'lava_still', 'moon'];
  const define = (name, textures = name, more = {}) => {
    const [top, side = top, bottom = side === top ? top : side] = textures.split(' ');
    for (const texture of [top, side, bottom]) if (!TEXTURES.includes(texture)) TEXTURES.push(texture);
    BLOCKS.push({ name, textures: [top, side, bottom], ...more });
  };
  const each = (names, more = {}) => names.split(' ').forEach(name => define(name, name, more));

  define('grass', 'grass_block_top grass_block_side dirt');
  define('snowy_grass', 'snow grass_block_snow dirt');
  each('dirt sand stone snow gravel stone_bricks mossy_stone_bricks cracked_stone_bricks cobblestone mossy_cobblestone andesite calcite tuff clay moss_block');
  each('deepslate deepslate_bricks deepslate_tiles dark_prismarine polished_andesite smooth_stone white_concrete white_terracotta red_concrete blue_concrete white_wool red_wool gold_block');
  each('oak_planks spruce_planks birch_planks dark_oak_planks mangrove_planks cherry_planks');
  for (const wood of ['oak', 'birch', 'spruce', 'cherry', 'jungle', 'dark_oak', 'stripped_spruce', 'stripped_mangrove', 'stripped_oak']) define(`${wood}_log`, `${wood}_log_top ${wood}_log ${wood}_log_top`);
  define('sandstone', 'sandstone_top sandstone sandstone_bottom');
  define('cut_sandstone', 'sandstone_top cut_sandstone sandstone_bottom');
  define('chiseled_sandstone', 'sandstone_top chiseled_sandstone sandstone_bottom');
  define('smooth_sandstone', 'sandstone_top');
  each('orange_terracotta blue_terracotta packed_ice');
  each('netherrack nether_bricks red_nether_bricks cracked_nether_bricks chiseled_nether_bricks nether_wart_block warped_wart_block soul_sand polished_blackstone_bricks cracked_polished_blackstone_bricks gilded_blackstone obsidian bedrock');
  define('crimson_nylium', 'crimson_nylium crimson_nylium_side netherrack');
  define('warped_nylium', 'warped_nylium warped_nylium_side netherrack');
  define('crimson_stem', 'crimson_stem_top crimson_stem crimson_stem_top');
  define('warped_stem', 'warped_stem_top warped_stem warped_stem_top');
  define('basalt', 'basalt_top basalt_side basalt_top');
  define('blackstone', 'blackstone_top blackstone blackstone_top');
  each('end_stone end_stone_bricks purpur_block amethyst_block dripstone_block dragon_egg');
  define('purpur_pillar', 'purpur_pillar_top purpur_pillar purpur_pillar_top');
  each('chorus_plant chorus_flower');
  define('cactus', 'cactus_top cactus_side cactus_top', { holes: true });
  each('oak_leaves birch_leaves spruce_leaves cherry_leaves jungle_leaves azalea_leaves flowering_azalea_leaves', { holes: true, leaves: true });
  each('magenta_stained_glass', { holes: true });
  each('short_grass fern poppy dandelion cornflower allium oxeye_daisy pink_tulip dead_bush azalea_plant crimson_fungus crimson_roots warped_fungus warped_roots nether_sprouts weeping_vines weeping_vines_plant twisting_vines twisting_vines_plant cave_vines cave_vines_plant pointed_dripstone_down_tip pointed_dripstone_down_frustum pointed_dripstone_up_tip pointed_dripstone_up_frustum', { holes: true, plant: true });
  each('pink_petals', { holes: true });
  // Those that shine: shine is how bright they look, light and hue what they give
  define('window', 'yellow_stained_glass_lit', { shine: 1.5, light: 9, hue: 'warm' });
  define('lantern', 'lantern', { holes: true, partly: true, shine: 4, light: 15, hue: 'warm' });
  define('soul_lantern', 'soul_lantern', { holes: true, partly: true, shine: 4, light: 13, hue: 'soul' });
  define('glowstone', 'glowstone', { shine: 1.6, light: 15, hue: 'warm' });
  define('shroomlight', 'shroomlight', { shine: 1.7, light: 15, hue: 'warm' });
  define('magma', 'magma', { partly: true, shine: 2.2, light: 5, hue: 'lava' });
  define('lava', 'lava_still', { shine: 1.25, light: 15, hue: 'lava' });
  define('crying_obsidian', 'crying_obsidian', { partly: true, shine: 2.2, light: 10, hue: 'violet' });
  define('portal', 'nether_portal', { shine: 2.6, light: 13, hue: 'violet' });
  define('end_portal', 'end_portal', { shine: 2.0, light: 15, hue: 'violet' });
  define('end_rod', 'end_rod', { holes: true, shine: 2.2, light: 14, hue: 'white' });
  define('end_crystal', 'end_crystal', { shine: 3.0, light: 15, hue: 'violet' });
  define('amethyst_cluster', 'amethyst_cluster', { holes: true, plant: true, shine: 0.7, light: 6, hue: 'violet' });
  define('cave_vines_lit', 'cave_vines_lit', { holes: true, plant: true, partly: true, shine: 2.6, light: 14, hue: 'berry' });
  define('cave_vines_plant_lit', 'cave_vines_plant_lit', { holes: true, plant: true, partly: true, shine: 2.6, light: 14, hue: 'berry' });

  const numbers = new Map(BLOCKS.map((block, number) => [block?.name, number]));
  /** The value of a cell that holds the block, in the shape. */
  const block = (name, shape = 0) => {
    const number = numbers.get(name);
    if (!number) throw new Error(`There is no block ${name}.`);
    return number | (shape || (BLOCKS[number].plant ? SHAPES.cross : 0)) << 8;
  };
  const slab = name => block(name, SHAPES.slab);
  const slabHigh = name => block(name, SHAPES.slabHigh);
  /** Stairs by the side their high half is on. */
  const stairs = (name, side, turned = false) => block(name, SHAPES.stairs + 'nesw'.indexOf(side) + (turned ? 4 : 0));

  // ---------- Noise

  // Another land for every place of mapart-places.js; 0 for the scenes below
  let landSeed = 0;
  const hash = (x, z, seed = 0) => {
    let value = Math.imul(landSeed, 974634777) + Math.imul(x | 0, 374761393) + Math.imul(z | 0, 668265263) + Math.imul(seed | 0, 1274126177);
    value = Math.imul(value ^ (value >>> 13), 1274126177);
    return ((value ^ (value >>> 16)) >>> 0) / 4294967296;
  };
  const smooth = value => value * value * (3 - 2 * value);
  const clamp = value => Math.max(0, Math.min(1, value));
  function noise(x, z, seed) {
    const [left, top] = [Math.floor(x), Math.floor(z)];
    const [u, v] = [smooth(x - left), smooth(z - top)];
    const mix = (a, b, share) => a + (b - a) * share;
    return mix(mix(hash(left, top, seed), hash(left + 1, top, seed), u), mix(hash(left, top + 1, seed), hash(left + 1, top + 1, seed), u), v);
  }
  const fractal = (x, z, seed) => noise(x, z, seed) * 0.55 + noise(x * 2.1, z * 2.1, seed + 1) * 0.28 + noise(x * 4.3, z * 4.3, seed + 2) * 0.17;
  const degrees = value => value * Math.PI / 180;

  // ---------- The world while it is built

  function createWorld({ tilesX, tilesZ, margin, camera, lookout, side = 1 }) {
    const cells = new Uint16Array(WORLD * WORLD * TALL);
    const tops = new Int16Array(WORLD * WORLD);
    const linked = [];
    const inside = (x, y, z) => x >= -HALF && x < HALF && z >= -HALF && z < HALF && y >= FLOOR && y < TOP;
    const at = (x, y, z) => ((y - FLOOR) * WORLD + z + HALF) * WORLD + x + HALF;
    const middle = tilesX / 2;
    const w = {
      tilesX, tilesZ, margin, middle, cells, at,
      get: (x, y, z) => inside(x, y, z) ? cells[at(x, y, z)] : 0,
      set: (x, y, z, value) => { if (inside(x, y, z)) cells[at(x, y, z)] = value; },
      /** Only into air and in place of plants. */
      put: (x, y, z, value) => {
        if (!inside(x, y, z)) return;
        const index = at(x, y, z);
        if (!cells[index] || BLOCKS[cells[index] & 255].plant) cells[index] = value;
      },
      box(x0, y0, z0, x1, y1, z1, value) {
        for (let y = Math.min(y0, y1); y <= Math.max(y0, y1); y += 1) for (let z = Math.min(z0, z1); z <= Math.max(z0, z1); z += 1) for (let x = Math.min(x0, x1); x <= Math.max(x0, x1); x += 1) {
          w.set(x, y, z, typeof value === 'function' ? value(x, y, z) : value);
        }
      },
      /** The four sides of a box. */
      sides(x0, y0, z0, x1, y1, z1, value) {
        for (let y = y0; y <= y1; y += 1) for (let z = z0; z <= z1; z += 1) for (let x = x0; x <= x1; x += 1) {
          if (x === x0 || x === x1 || z === z0 || z === z1) w.set(x, y, z, typeof value === 'function' ? value(x, y, z) : value);
        }
      },
      round(cx, cz, radius, y0, y1, value, hollow = false) {
        const wide = Math.ceil(radius);
        for (let dz = -wide; dz <= wide; dz += 1) for (let dx = -wide; dx <= wide; dx += 1) {
          const far = Math.hypot(dx, dz);
          if (far > radius + 0.3 || hollow && far < radius - 0.9) continue;
          for (let y = y0; y <= y1; y += 1) w.set(cx + dx, y, cz + dz, typeof value === 'function' ? value(cx + dx, y, cz + dz) : value);
        }
      },
      /** A fence, wall or pane, joined to what stands next to it when the world is done. */
      link(x, y, z, name, shape = SHAPES.fence) {
        if (!inside(x, y, z)) return;
        cells[at(x, y, z)] = block(name, shape);
        linked.push([x, y, z, shape]);
      },
      ground: (x, z) => tops[(Math.max(-HALF, Math.min(HALF - 1, z)) + HALF) * WORLD + Math.max(-HALF, Math.min(HALF - 1, x)) + HALF],
      /** The place seen at an angle (degrees outwards from the best view) and a distance. */
      site(turn, far) {
        const angle = lookout + side * degrees(turn);
        return [Math.round(camera[0] + Math.sin(angle) * far), Math.round(camera[2] - Math.cos(angle) * far)];
      },
      /** The angle and distance of a place from the camera. */
      seen(x, z) {
        let turn = Math.atan2(x - camera[0], camera[2] - z) - lookout;
        if (turn > Math.PI) turn -= 2 * Math.PI;
        if (turn < -Math.PI) turn += 2 * Math.PI;
        return [side * turn * 180 / Math.PI, Math.hypot(x - camera[0], z - camera[2])];
      },
      /** 1 on the lawn around the wall, 0 away from it. */
      home(x, z, rough = 0) {
        return clamp(1 - (Math.hypot((x - middle) / (tilesX / 2 + 11), (z - 4) / 13) - 1) / 1.2 - rough * 0.4);
      },
      byWall: (x, z) => z === -1 && x >= -1 - margin && x <= tilesX + margin,
      /**
       * Fills the ground: height(x, z) is the first cell above it, blocks(x, z, height)
       * its uppermost block, the four under that and the rest; bottom where it ends below.
       */
      land(height, blocks, bottom = null) {
        for (let z = -HALF; z < HALF; z += 1) for (let x = -HALF; x < HALF; x += 1) tops[(z + HALF) * WORLD + x + HALF] = Math.max(FLOOR, Math.min(TOP - 2, Math.round(height(x, z))));
        for (let z = -HALF; z < HALF; z += 1) for (let x = -HALF; x < HALF; x += 1) {
          const top = w.ground(x, z);
          const [cover, under, deep] = blocks(x, z, top);
          const low = bottom ? Math.max(FLOOR, Math.round(bottom(x, z, top))) : FLOOR;
          for (let y = low; y < top; y += 1) cells[at(x, y, z)] = y === top - 1 ? cover : y >= top - 4 ? under : deep;
        }
      },
      steep: (x, z) => Math.max(...[[2, 0], [-2, 0], [0, 2], [0, -2]].map(([dx, dz]) => w.ground(x, z) - w.ground(x + dx, z + dz))),
      /** The wall, the fences on both sides of it and their lamps. */
      wall({ bricks, fence, shape = SHAPES.fence, lamp }) {
        for (let x = -margin; x < tilesX + margin; x += 1) for (let y = 0; y <= tilesZ + 1; y += 1) w.set(x, y, -1, block(bricks(x, y)));
        for (const x of [-margin - 1, tilesX + margin]) {
          for (let y = 0; y < tilesZ; y += 1) w.link(x, y, -1, fence, shape);
          w.set(x, tilesZ, -1, lamp);
        }
      },
      finish() {
        for (const [x, y, z, shape] of linked) {
          const own = w.get(x, y, z);
          if (own >> 12 !== shape >> 4) continue;
          let sides = 0;
          [[0, -1], [1, 0], [0, 1], [-1, 0]].forEach(([dx, dz], side) => {
            const other = w.get(x + dx, y, z + dz);
            const kind = other >> 8;
            if (other && (kind === 0 && !BLOCKS[other & 255].leaves || kind >> 4 === shape >> 4 && kind < 64 || kind >= SHAPES.logX && kind <= SHAPES.logZ)) sides |= 1 << side;
          });
          cells[at(x, y, z)] = own & 255 | (shape + sides) << 8;
        }
        const light = spreadLight(cells);
        measureAir(cells);
        return { world: cells, light };
      }
    };
    return w;
  }

  /** The light of the blocks that shine, a step less with every block, packed as RGBA of 4 bits each. */
  function spreadLight(cells) {
    const levels = new Uint8Array(cells.length);
    const hues = new Uint8Array(cells.length);
    const names = Object.keys(HUES);
    const waiting = Array.from({ length: 16 }, () => []);
    const stops = value => {
      const shape = value >> 8;
      return value !== 0 && (shape === 0 || shape === SHAPES.logX || shape === SHAPES.logZ) && !BLOCKS[value & 255].holes;
    };
    for (let index = 0; index < cells.length; index += 1) {
      const own = cells[index] && BLOCKS[cells[index] & 255];
      if (!own || !own.light) continue;
      levels[index] = own.light;
      hues[index] = names.indexOf(own.hue);
      waiting[own.light].push(index);
    }
    const steps = [1, -1, WORLD, -WORLD, WORLD * WORLD, -WORLD * WORLD];
    for (let level = 15; level > 1; level -= 1) {
      for (const index of waiting[level]) {
        if (levels[index] !== level) continue;
        for (const step of steps) {
          const next = index + step;
          if (next < 0 || next >= cells.length || levels[next] >= level - 1 || stops(cells[next])) continue;
          levels[next] = level - 1;
          hues[next] = hues[index];
          waiting[level - 1].push(next);
        }
      }
    }
    const packed = new Uint16Array(cells.length);
    for (let index = 0; index < cells.length; index += 1) {
      const level = levels[index];
      if (!level) continue;
      const [red, green, blue] = HUES[names[hues[index]]].map(value => Math.round(value * level / 15));
      packed[index] = red << 12 | green << 8 | blue << 4 | level;
    }
    return packed;
  }

  /**
   * Replaces the empty cells by AIR and the distance to the nearest block, diagonals
   * counting as one, so that rays cross open space in few steps.
   */
  function measureAir(cells) {
    const MOST = 60;
    const layer = WORLD * WORLD;
    const near = [];
    for (let dy = -1; dy <= 0; dy += 1) for (let dz = -1; dz <= 1; dz += 1) for (let dx = -1; dx <= 1; dx += 1) {
      const step = dy * layer + dz * WORLD + dx;
      if (step < 0) near.push(step);
    }
    for (let index = 0; index < cells.length; index += 1) if (!cells[index]) cells[index] = AIR + MOST;
    const sweep = (from, to, way) => {
      for (let index = from; index !== to; index += way) {
        let own = cells[index];
        if (own <= AIR + 1) continue;
        for (let item = 0; item < near.length; item += 1) {
          const other = cells[index + near[item] * way];
          if (other === undefined) continue;
          const far = other < AIR ? AIR + 1 : other + 1;
          if (far < own) own = far;
        }
        cells[index] = own;
      }
    };
    sweep(0, cells.length, 1);
    sweep(cells.length - 1, -1, -1);
  }

  // ---------- What grows

  function canopy(w, x, y, z, reach, leaves, corners) {
    for (let dz = -reach; dz <= reach; dz += 1) for (let dx = -reach; dx <= reach; dx += 1) {
      if (Math.abs(dx) === reach && Math.abs(dz) === reach && hash(x + dx, z + dz, y) >= corners) continue;
      w.put(x + dx, y, z + dz, leaves);
    }
  }
  // The game's own tree shapes
  const trees = {
    round(w, x, y, z, wood, height, trunk = wood) {
      for (const [up, reach, corners] of [[-2, 2, 0.6], [-1, 2, 0.4], [0, 1, 0.6], [1, 1, 0]]) canopy(w, x, y + height + up - 1, z, reach, block(`${wood}_leaves`), corners);
      for (let up = 0; up < height; up += 1) w.set(x, y + up, z, block(`${trunk}_log`));
    },
    spruce(w, x, y, z, height, snowy = false) {
      let reach = 0;
      let most = 1;
      for (let up = height; up >= 2; up -= 1) {
        canopy(w, x, y + up, z, reach, block('spruce_leaves'), reach ? 0 : 1);
        if (reach >= most) {
          reach = most > 1 ? 1 : 0;
          most = Math.min(3, most + 1);
        } else reach += 1;
      }
      for (let up = 0; up < height; up += 1) w.set(x, y + up, z, block('spruce_log'));
      if (snowy) for (let dz = -3; dz <= 3; dz += 1) for (let dx = -3; dx <= 3; dx += 1) for (let up = height + 1; up > 1; up -= 1) {
        if ((w.get(x + dx, y + up - 1, z + dz) & 255) !== numbers.get('spruce_leaves')) continue;
        w.put(x + dx, y + up, z + dz, block('snow', hash(x + dx, z + dz, 8) > 0.4 ? SHAPES.layer : SHAPES.carpet));
        break;
      }
    },
    cherry(w, x, y, z, height) {
      const side = hash(x, z, 33) > 0.5 ? 1 : -1;
      const along = hash(x, z, 34) > 0.5;
      const leaves = block('cherry_leaves');
      const log = block('cherry_log');
      for (const way of [side, -side]) {
        const reach = way === side ? 3 : 2;
        const [bx, bz] = along ? [x + way * reach, z] : [x, z + way * reach];
        const rise = y + height + (way === side ? 1 : 0);
        for (const [up, wide, corners] of [[-1, 3, 0.15], [0, 3, 0.55], [1, 3, 0.1], [2, 2, 0.2]]) canopy(w, bx, rise + up, bz, wide, leaves, corners);
        for (let dz = -3; dz <= 3; dz += 1) for (let dx = -3; dx <= 3; dx += 1) if (hash(bx + dx, bz + dz, 35) > 0.72) w.put(bx + dx, rise - 2, bz + dz, leaves);
        for (let step = 1; step <= reach; step += 1) w.set(along ? x + way * step : x, y + height - 2, along ? z : z + way * step, log);
        for (let up = height - 1; y + up < rise; up += 1) w.set(bx, y + up, bz, log);
      }
      for (let up = 0; up < height - 1; up += 1) w.set(x, y + up, z, log);
    },
    palm(w, x, y, z, height) {
      const lean = hash(x, z, 51) > 0.5 ? 1 : -1;
      const along = hash(x, z, 52) > 0.5;
      const bend = up => Math.round(Math.pow(up / height, 2) * 3) * lean;
      for (let up = 0; up <= height; up += 1) w.set(x + (along ? bend(up) : 0), y + up, z + (along ? 0 : bend(up)), block('jungle_log'));
      const [tx, tz] = [x + (along ? bend(height) : 0), z + (along ? 0 : bend(height))];
      const leaves = block('jungle_leaves');
      w.put(tx, y + height + 1, tz, leaves);
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]) {
        const long = dx && dz ? 3 : 5;
        for (let step = 1; step <= long; step += 1) w.put(tx + dx * step, y + height + (step === 1 ? 1 : step < 4 ? 1 - (step > 2 ? 1 : 0) : 3 - step), tz + dz * step, leaves);
      }
    },
    /** A huge fungus of the nether, of its stem and its cap. */
    fungus(w, x, y, z, height, kind) {
      const cap = block(kind === 'crimson' ? 'nether_wart_block' : 'warped_wart_block');
      const wide = height > 9 ? 3 : 2;
      for (let up = 0; up < height; up += 1) w.set(x, y + up, z, block(`${kind}_stem`));
      for (let level = 0; level < wide + 2; level += 1) {
        const reach = level === 0 ? wide : wide + 1 - level;
        for (let dz = -reach; dz <= reach; dz += 1) for (let dx = -reach; dx <= reach; dx += 1) {
          const rim = Math.max(Math.abs(dx), Math.abs(dz)) === reach;
          if (Math.abs(dx) === reach && Math.abs(dz) === reach && reach > 1) continue;
          if (level === 0 && !rim) continue;
          if (level === 0 && hash(x + dx, z + dz, 61) > 0.6) continue;
          w.put(x + dx, y + height - 2 + level, z + dz, hash(x + dx, z + dz, 62 + level) > 0.90 ? block('shroomlight') : cap);
          if (level === 0 && kind === 'crimson' && hash(x + dx, z + dz, 66) > 0.55) {
            const long = 1 + Math.floor(hash(x + dx, z + dz, 67) * 4);
            for (let down = 1; down <= long; down += 1) w.put(x + dx, y + height - 2 - down, z + dz, block(down === long ? 'weeping_vines' : 'weeping_vines_plant'));
          }
        }
      }
    }
  };

  /** Goes over a loose grid of places, for trees and the like: do(x, ground, z, number). */
  function scatter(w, gap, chance, run) {
    const count = Math.floor(HALF / gap) - 1;
    for (let cz = -count; cz < count; cz += 1) for (let cx = -count; cx < count; cx += 1) {
      const x = cx * gap + Math.floor(hash(cx, cz, 1) * (gap - 1));
      const z = cz * gap + Math.floor(hash(cx, cz, 2) * (gap - 1));
      if (Math.hypot(x - w.middle, z) < w.tilesX / 2 + 17) continue;
      if (hash(cx, cz, 3) <= (typeof chance === 'function' ? chance(x, z) : chance)) run(x, w.ground(x, z), z, Math.floor(hash(cx, cz, 6) * 3), hash(cx, cz, 4));
    }
  }
  /** Plants on the blocks they grow on: pick(x, z, chance) gives a value or nothing. */
  function sow(w, on, pick) {
    const soil = new Set(on.split(' ').map(name => numbers.get(name)));
    for (let z = -HALF; z < HALF; z += 1) for (let x = -HALF; x < HALF; x += 1) {
      const y = w.ground(x, z);
      if (!soil.has(w.get(x, y - 1, z)) || w.get(x, y, z) || w.byWall(x, z)) continue;
      const value = pick(x, z, hash(x, z, 21));
      if (value) w.set(x, y, z, value);
    }
  }
  const FLOWERS = ['poppy', 'dandelion', 'cornflower', 'allium', 'oxeye_daisy'];
  const meadow = (thick = 1, flowers = FLOWERS) => (x, z, chance) => {
    const patch = noise(x / 7, z / 7, 23);
    if (chance < (patch * 0.24 - 0.02) * thick) return block(chance < 0.02 ? 'fern' : 'short_grass');
    if (chance > 0.98 - patch * 0.05) return block(flowers[Math.floor(noise(x / 5 + 40, z / 5, 25) * (flowers.length - 0.01))]);
    return 0;
  };

  // ---------- Parts of buildings

  /** A roof that rises from all four sides, of stairs; returns the height above it. */
  function hipRoof(w, x0, z0, x1, z1, y, name, levels = 99) {
    let level = 0;
    for (; level < levels && x0 + level <= x1 - level && z0 + level <= z1 - level; level += 1) {
      const [a, b, c, d] = [x0 + level, z0 + level, x1 - level, z1 - level];
      for (let x = a; x <= c; x += 1) {
        w.set(x, y + level, b, stairs(name, 's'));
        w.set(x, y + level, d, stairs(name, 'n'));
      }
      for (let z = b; z <= d; z += 1) {
        w.set(a, y + level, z, z === b || z === d ? slab(name) : stairs(name, 'e'));
        w.set(c, y + level, z, z === b || z === d ? slab(name) : stairs(name, 'w'));
      }
      if (a === c || b === d) w.box(a, y + level, b, c, y + level, d, slab(name));
    }
    return y + level;
  }

  /** A roof with a ridge from west to east (or north to south), snow on it if asked. */
  function gableRoof(w, x0, z0, x1, z1, y, name, { across = false, gable = null, snow = false } = {}) {
    const [from, to] = across ? [x0, x1] : [z0, z1];
    const [low, high] = across ? [z0, z1] : [x0, x1];
    const set = (along, up, side, value) => across ? w.set(side, up, along, value) : w.set(along, up, side, value);
    for (let level = 0; from + level <= to - level; level += 1) {
      for (let along = low; along <= high; along += 1) {
        const ends = along === low || along === high;
        if (from + level === to - level) set(along, y + level, from + level, slab(name));
        else {
          set(along, y + level, from + level, stairs(name, across ? 'e' : 's'));
          set(along, y + level, to - level, stairs(name, across ? 'w' : 'n'));
          if (snow && !ends) for (const side of [from + level - 1, to - level + 1]) {
            const [sx, sz] = across ? [side, along] : [along, side];
            if (!w.get(sx, y + level, sz)) w.set(sx, y + level, sz, block('snow', hash(sx, sz, y) > 0.35 ? SHAPES.layer : SHAPES.carpet));
          }
        }
        if (gable && (along === low + 1 || along === high - 1)) for (let side = from + level + 1; side < to - level; side += 1) set(along, y + level, side, gable);
      }
    }
    return y + Math.floor((to - from) / 2);
  }

  /** A pointed roof on a round tower. */
  function cone(w, cx, cz, radius, y, value, steep = 0.5) {
    let level = 0;
    for (let wide = radius; wide > 0.2; wide -= steep, level += 1) w.round(cx, cz, wide, y + level, y + level, value);
    return y + level;
  }

  const mixed = (names, seed = 41) => (x, y, z = 0) => {
    let chance = hash(x * 7 + z * 131, y * 13 + z * 17, seed);
    for (const [name, share] of names) {
      if (chance < share) return block(name);
      chance -= share;
    }
    return block(names[0][0]);
  };
  const brickWall = names => (x, y) => BLOCKS[mixed(names)(x, y) & 255].name;
  const STONE = [['stone_bricks', 0.72], ['cracked_stone_bricks', 0.14], ['mossy_stone_bricks', 0.14]];

  /** Colours of the sky as they are to look, turned into what the shader deepens again. */
  const tone = ([red, green, blue]) => [Math.pow(red / 0.92, 1 / 1.55), Math.pow(green / 0.86, 1 / 1.65), Math.pow(blue / 0.90, 1 / 1.6)];

  // ---------- What scenes share

  const GRASS = [block('grass'), block('dirt'), block('stone')];
  const SAND = [block('sand'), block('sand'), block('stone')];
  const ROCK = [block('stone'), block('stone'), block('stone')];
  const SNOW = [block('snowy_grass'), block('dirt'), block('stone')];
  /** 1 inside the world, 0 at its border, where the land sinks into the sea. */
  const shore = (x, z) => clamp((HALF - Math.max(Math.abs(x), Math.abs(z))) / 24);
  /** A height lowered to a pool with gentle banks, its water at the level. */
  function pool(height, x, z, px, pz, wide, deep, level, seed) {
    const far = Math.hypot((x - px) / wide, (z - pz) / deep) + (noise(x / 7, z / 7, seed) - 0.5) * 0.35;
    const banks = height + (Math.min(height, level + 1) - height) * smooth(clamp((2.0 - far) / 0.9));
    return banks + (level - 4 - banks) * smooth(clamp((1.1 - far) / 0.45));
  }

  /** Rock from a height up to the top of the world, with glowstone in the nether. */
  function roofOver(w, height, name, pick = null) {
    for (let z = -HALF; z < HALF; z += 1) for (let x = -HALF; x < HALF; x += 1) {
      const low = Math.max(Math.round(height(x, z)), w.ground(x, z) - 1);
      for (let y = low; y < TOP; y += 1) w.set(x, y, z, pick ? pick(x, y, z) : block(name));
      if (pick) continue;
      const lump = noise(x / 5, z / 5, 81);
      if (lump > 0.88) for (let down = 0; down < (lump - 0.86) * 30; down += 1) w.put(x, low - 1 - down, z, block('glowstone'));
    }
  }

  const END_SKY = {
    mode: 2, horizon: [0.30, 0.16, 0.42], horizonSun: [0.62, 0.20, 0.60], middle: [0.115, 0.050, 0.210], zenith: [0.018, 0.010, 0.045],
    fog: [0.12, 0.06, 0.19], fogStart: 30, fogRange: 300, stars: 1.6, cloudy: 0, disc: [0, 0, 0],
    sunlight: [0.42, 0.33, 0.56], ambient: [0.22, 0.18, 0.31], bounce: [0.05, 0.02, 0.07], flare: [0, 0, 0], lampHalo: [0.55, 0.42, 0.75], lamps: 0.85,
    sea: 0, exposure: 0.95
  };

  /** Islands of end stone in the void: middle, reach to the sides and height. */
  function endLand(w, islands, rough = 5) {
    const best = (x, z) => {
      let most = -1;
      let level = 0;
      for (const [ix, iz, wide, deep, y] of islands) {
        const inner = 1 - Math.hypot((x - ix) / wide, (z - iz) / deep) + (fractal(x / 14, z / 14, 82) - 0.5) * 0.45;
        if (inner > most) [most, level] = [inner, y];
      }
      return [most, level];
    };
    const height = (x, z) => {
      const [inner, level] = best(x, z);
      if (inner <= 0) return FLOOR;
      const own = level + (fractal(x / 16, z / 16, 83) - 0.45) * rough - 2 * clamp(1 - inner * 6);
      return own + (0 - own) * smooth(clamp(w.home(x, z) * 1.4));
    };
    w.land(height, () => [block('end_stone'), block('end_stone'), block('end_stone')], (x, z, top) => {
      const [inner] = best(x, z);
      return inner <= 0 ? top : top - 2 - Math.pow(clamp(inner), 0.7) * 26 * (0.6 + noise(x / 5, z / 5, 84) * 0.8);
    });
  }

  /** Chorus trees on open end stone. */
  function growChorus(w, gap, where) {
    const grow = (x, y, z, tall, turns, seed) => {
      for (let up = 0; up < tall; up += 1) w.put(x, y + up, z, block('chorus_plant', SHAPES.stalk));
      let forked = false;
      if (turns) [[1, 0], [-1, 0], [0, 1], [0, -1]].forEach(([dx, dz], side) => {
        if (hash(x + side * 7, z + y, seed) < 0.5) return;
        forked = true;
        w.put(x + dx, y + tall - 1, z + dz, block('chorus_plant', SHAPES.inset));
        grow(x + dx * 2, y + tall - 1, z + dz * 2, 2 + Math.floor(hash(x + side, z - y, seed + 1) * 3), turns - 1, seed + 2);
      });
      if (!forked) w.put(x, y + tall, z, block('chorus_flower', SHAPES.inset));
    };
    scatter(w, gap, 0.6, (x, y, z, extra) => {
      const [turn, far] = w.seen(x, z);
      if (w.get(x, y - 1, z) !== block('end_stone') || !where(x, z) || Math.abs(turn) < 8 && far < 40) return;
      grow(x, y, z, 3 + extra, 2, 85);
    });
  }

  /** The dragon in flight, past the camera with its wings raised, of dark blocks. */
  function dragon(w, cx, cy, cz) {
    // Along the body, up, and to its left
    // It comes nearer, across the view, from whichever side that is
    const [sin, cos] = [Math.sin(w.lookout), Math.cos(w.lookout)];
    const way = [-0.45 * sin - 0.89 * w.side * cos, 0.45 * cos - 0.89 * w.side * sin];
    const dot = (along, up, left, value) => {
      const x = Math.round(cx + way[0] * along + way[1] * left);
      const z = Math.round(cz + way[1] * along - way[0] * left);
      w.set(x, Math.round(cy + up), z, value);
    };
    const skin = (a, b, c) => block(hash(Math.round(a * 5 + c), Math.round(b * 3), 86) > 0.8 ? 'deepslate_tiles' : 'obsidian');
    const lump = (along, up, left, ra, ru, rl) => {
      for (let a = -ra; a <= ra; a += 0.5) for (let u = -ru; u <= ru; u += 0.5) for (let l = -rl; l <= rl; l += 0.5) dot(along + a, up + u, left + l, skin(along + a, up + u, left + l));
    };
    lump(0, 0, 0, 6, 1.5, 2);
    // The tail swings aside, the neck rises to the head
    for (let part = 0; part < 16; part += 1) lump(-7 - part * 1.2, Math.sin(part * 0.3) * 2, part * part * 0.06, 0.6, part < 8 ? 1 : 0.5, part < 8 ? 1 : 0.5);
    for (let part = 0; part < 6; part += 1) lump(7 + part * 1.2, part * 0.7, -part * 0.5, 0.7, 1, 1);
    lump(15, 5, -3.5, 1.5, 1.5, 2);
    lump(18, 4.2, -3.5, 1.8, 0.5, 1);
    lump(17.5, 2.8, -3.5, 1.5, 0, 1);
    for (const side of [-1, 1]) {
      for (const inward of [1.5]) dot(17, 5.5, -3.5 + side * inward, block('end_crystal'));
      lump(13, 7.5, -3.5 + side * 1.5, 0.5, 0.8, 0);
      // The wings: bones with a paler skin between them
      for (let far = 0; far <= 20; far += 0.5) {
        const rise = 1.5 + Math.sin(Math.min(1, far / 13) * Math.PI / 2) * 10 - Math.max(0, far - 13) * 0.55;
        const deep = 11 - far * 0.38 + Math.abs(far % 6 - 3) * 0.8;
        for (let back = 0; back <= deep; back += 0.5) dot(4 - back - far * 0.25, rise - back * 0.12, side * (2.5 + far), back < 1 || Math.abs(far % 6 - 0) < 0.5 ? block('obsidian') : block('purpur_block'));
      }
      for (const along of [-4, 4]) lump(along, -2.8, side * 2, 0.5, 1.2, 0.5);
    }
  }

  // ---------- The scenes

  const scenes = {
    coast: {
      name: 'Sunset coast',
      sun: [0, 0.085],
      sky: {},
      build(w) {
        const SEA = -11;
        w.land((x, z) => {
          // The sea lies open towards the sun, the land rises to both sides
          let turn = Math.atan2(x, -z) - w.lookout;
          if (turn > Math.PI) turn -= 2 * Math.PI;
          if (turn < -Math.PI) turn += 2 * Math.PI;
          const aside = clamp((Math.abs(turn + 0.05) - 0.16) / 0.5);
          const rough = fractal(x / 40, z / 40, 11);
          const hills = SEA - 8 + aside * (7 + 58 * Math.pow(fractal(x / 70 + 7, z / 70, 31), 1.8) * clamp((Math.hypot(x, z) - 24) / 100)) + rough * 13;
          const home = w.home(x, z, rough);
          const height = home > 0.92 ? 0 : hills * (1 - smooth(home));
          return Math.max(FLOOR + 1, Math.min(TOP - 14, FLOOR + (height - FLOOR) * shore(x, z)));
        }, (x, z, height) => height <= SEA + 2 ? SAND : w.steep(x, z) > 4 ? ROCK : height > 30 + hash(x, z, 5) * 4 ? SNOW : GRASS);
        sow(w, 'grass', meadow());
        scatter(w, 6, (x, z) => 0.12 + 0.95 * noise(x / 34, z / 34, 71), (x, y, z, extra, pick) => {
          if (w.get(x, y - 1, z) !== block('grass')) return;
          const wood = noise(x / 45, z / 45, 91);
          if (wood > 0.60) trees.cherry(w, x, y, z, 5 + extra);
          else if (y > 9 || wood < 0.30) trees.spruce(w, x, y, z, 7 + extra * 2);
          else if (pick > 0.75) trees.round(w, x, y, z, 'birch', 5 + extra);
          else trees.round(w, x, y, z, 'oak', 4 + extra);
        });
        w.wall({ bricks: brickWall(STONE), fence: 'spruce_planks', lamp: block('lantern', SHAPES.lantern) });
      }
    },

    pagoda: {
      name: 'Cherry pagoda',
      // Morning light from behind the camera, on the pagoda
      sun: [-118, 0.42],
      sky: {
        horizon: tone([0.95, 0.60, 0.56]), horizonSun: tone([1.1, 0.72, 0.50]), middle: tone([0.42, 0.52, 0.80]), middleSun: tone([0.7, 0.62, 0.70]), zenith: tone([0.10, 0.25, 0.62]),
        cloudBody: [0.72, 0.56, 0.62], cloudBodySun: [0.85, 0.66, 0.62], cloudEdge: [1.15, 0.95, 0.92], cloudEdgeSun: [1.4, 1.1, 0.95], stars: 0,
        sunlight: [2.7, 1.85, 1.35], ambient: [0.50, 0.48, 0.62], bounce: [0.12, 0.08, 0.06], flare: [0.3, 0.2, 0.15], lamps: 0.7,
        seaLevel: -2, waterTint: [0.05, 0.17, 0.22], fogRange: 260, exposure: 0.84
      },
      build(w) {
        const [px, pz] = w.site(-2, 78);
        const [lx, lz] = w.site(0, 36);
        const [ax, az] = w.site(4, 56);
        w.land((x, z) => {
          const rough = fractal(x / 36, z / 36, 12);
          let height = rough * 4 + 40 * Math.pow(fractal(x / 60 + 3, z / 60, 32), 1.7) * clamp((Math.hypot(x, z) - 70) / 80);
          const court = Math.max(Math.abs(x - px), Math.abs(z - pz));
          height += (2 - height) * smooth(clamp((24 - court) / 10));
          height += (0 - height) * smooth(clamp(w.home(x, z) * 1.4));
          // The pond in front of the pagoda
          return pool(height, x, z, lx, lz, 15, 11, -2, 13);
        }, (x, z, height) => height <= -2 ? [block('clay'), block('dirt'), block('stone')] : w.steep(x, z) > 4 ? ROCK : GRASS);
        const petals = (x, z, chance) => chance > 0.86 - noise(x / 9, z / 9, 24) * 0.45 && chance < 0.9 ? block('pink_petals', SHAPES.carpet) : meadow(0.8, ['pink_tulip', 'allium', 'oxeye_daisy'])(x, z, chance);
        sow(w, 'grass', petals);

        // A path from the pond to the door
        for (let step = 0; step <= 60; step += 1) {
          const x = Math.round(ax + (px - ax) * step / 60);
          const z = Math.round(az + (pz + 9 - az) * step / 60);
          for (let dx = -1; dx <= 1; dx += 1) for (let dz = -1; dz <= 1; dz += 1) {
            const y = w.ground(x + dx, z + dz);
            if (y < -1) continue;
            w.set(x + dx, y - 1, z + dz, mixed([['polished_andesite', 0.5], ['andesite', 0.3], ['gravel', 0.2]])(x + dx, 0, z + dz));
            w.set(x + dx, y, z + dz, 0);
          }
        }

        // The gate
        {
          const y = w.ground(ax, az);
          const red = block('stripped_mangrove_log');
          for (const side of [-4, 4]) {
            w.box(ax + side, y - 3, az, ax + side, y + 8, az, red);
            w.set(ax + side, y - 1, az, block('deepslate_tiles'));
            w.set(ax + side, y, az, block('deepslate_tiles'));
            w.set(ax + side, y + 5, az + 1, block('lantern', SHAPES.hanging));
          }
          w.box(ax - 5, y + 6, az, ax + 5, y + 6, az, block('mangrove_planks'));
          w.box(ax - 5, y + 8, az, ax + 5, y + 8, az, block('stripped_mangrove_log', SHAPES.logX));
          w.set(ax, y + 7, az, block('gold_block'));
          w.box(ax - 6, y + 9, az, ax + 6, y + 9, az, slab('deepslate_tiles'));
          for (const side of [-1, 1]) {
            w.set(ax + side * 6, y + 9, az, block('deepslate_tiles'));
            w.set(ax + side * 7, y + 9, az, slabHigh('deepslate_tiles'));
            w.set(ax + side * 7, y + 10, az, slab('deepslate_tiles'));
          }
        }

        // The pagoda: four floors, each smaller than the one below
        const y0 = w.ground(px, pz);
        w.box(px - 11, y0 - 3, pz - 11, px + 11, y0, pz + 11, mixed(STONE));
        w.box(px - 10, y0 + 1, pz - 10, px + 10, y0 + 1, pz + 10, block('polished_andesite'));
        for (const step of [0, 1]) w.box(px - 3, y0 + 1 - step, pz + 11 + step, px + 3, y0 + 1 - step, pz + 11 + step, stairs('stone_bricks', 'n'));
        for (let side = -10; side <= 10; side += 1) for (const edge of [-10, 10]) {
          if (Math.abs(side) > 3 || edge < 0) w.link(px + side, y0 + 2, pz + edge, 'mangrove_planks');
          w.link(px + edge, y0 + 2, pz + side, 'mangrove_planks');
        }
        for (const [dx, dz] of [[-10, 10], [10, 10], [-10, -10], [4, 10], [-4, 10]]) w.set(px + dx, y0 + 3, pz + dz, block('lantern', SHAPES.lantern));
        let y = y0 + 2;
        [7, 6, 5, 4].forEach((wide, floor) => {
          const tall = floor ? 3 : 4;
          w.box(px - wide, y - 1, pz - wide, px + wide, y - 1, pz + wide, block('spruce_planks'));
          w.sides(px - wide, y, pz - wide, px + wide, y + tall - 1, pz + wide, (x, level, z) => {
            const along = Math.abs(x - px) === wide ? z - pz : x - px;
            if (Math.abs(along) === wide || Math.abs(along) === (wide > 5 ? 3 : 2)) return block('stripped_mangrove_log');
            if (level === y + tall - 1) return block('mangrove_planks');
            if (level === y) return block('white_terracotta');
            return Math.abs(along) < (wide > 5 ? 3 : 2) ? block(along ? 'window' : 'spruce_planks') : block('white_concrete');
          });
          if (!floor) w.box(px - 1, y, pz + wide, px + 1, y + 2, pz + wide, block('window'));
          // The eaves, turned up at the corners
          const roof = y + tall;
          const out = wide + 3;
          for (let side = -out; side <= out; side += 1) for (const [x, z] of [[side, -out], [side, out], [-out, side], [out, side]]) w.set(px + x, roof, pz + z, slab('deepslate_tiles'));
          for (const [sx, sz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
            w.set(px + sx * out, roof, pz + sz * out, block('deepslate_tiles'));
            w.set(px + sx * out, roof + 1, pz + sz * out, slab('deepslate_tiles'));
            w.set(px + sx * (out - 1), roof, pz + sz * (out - 1), block('deepslate_tiles'));
            w.set(px + sx * out, roof - 1, pz + sz * out, block('lantern', SHAPES.hanging));
          }
          hipRoof(w, px - out + 1, pz - out + 1, px + out - 1, pz + out - 1, roof, 'deepslate_tiles', floor === 3 ? 99 : 3);
          w.box(px - wide + 1, roof, pz - wide + 1, px + wide - 1, roof + 1, pz + wide - 1, block('spruce_planks'));
          y = roof + 3;
          if (floor === 3) {
            const top = hipRoof(w, px - out + 1, pz - out + 1, px + out - 1, pz + out - 1, roof, 'deepslate_tiles');
            w.box(px, top - 1, pz, px, top + 1, pz, block('gold_block'));
            w.link(px, top + 2, pz, 'gold_block');
            w.link(px, top + 3, pz, 'gold_block');
          }
        });

        scatter(w, 7, (x, z) => 0.40 + noise(x / 30, z / 30, 72) * 0.6, (x, ground, z, extra) => {
          const [turn, far] = w.seen(x, z);
          if (w.get(x, ground - 1, z) !== block('grass') || Math.max(Math.abs(x - px), Math.abs(z - pz)) < 17) return;
          if (Math.abs(turn) < 21 && far < 76) return;
          trees.cherry(w, x, ground, z, 5 + extra);
        });
        w.wall({ bricks: brickWall([['stone_bricks', 0.8], ['mossy_stone_bricks', 0.2]]), fence: 'mangrove_planks', lamp: block('lantern', SHAPES.lantern) });
      }
    },

    castle: {
      name: 'Moonlit castle',
      sun: [-7, 0.30],
      sky: {
        horizon: tone([0.030, 0.055, 0.12]), horizonSun: tone([0.07, 0.12, 0.22]), middle: tone([0.012, 0.026, 0.075]), middleSun: tone([0.03, 0.06, 0.14]), zenith: tone([0.004, 0.009, 0.035]),
        glowWide: [0.05, 0.08, 0.12], glowNear: [0.25, 0.32, 0.42],
        cloudBody: [0.018, 0.028, 0.055], cloudBodySun: [0.05, 0.075, 0.13], cloudEdge: [0.05, 0.075, 0.13], cloudEdgeSun: [0.22, 0.30, 0.44], cloudy: 0.8, stars: 1.6,
        disc: [2.6, 2.9, 3.4], moon: 1,
        sunlight: [0.26, 0.36, 0.56], ambient: [0.075, 0.095, 0.17], bounce: [0.02, 0.03, 0.05], flare: [0.10, 0.14, 0.22], lamps: 1.9,
        seaLevel: -5, waterTint: [0.010, 0.025, 0.050], fogRange: 340, exposure: 1.1
      },
      build(w) {
        const [cx, cz] = w.site(2.5, 112);
        const [lx, lz] = w.site(-1, 46);
        w.land((x, z) => {
          let height = fractal(x / 38, z / 38, 14) * 5 - 1 + 44 * Math.pow(fractal(x / 64 + 9, z / 64, 34), 1.8) * clamp((Math.hypot(x, z) - 80) / 70);
          const hill = Math.hypot(x - cx, z - cz);
          height += (3 - height) * smooth(clamp((48 - hill) / 20));
          height += (0 - height) * smooth(clamp(w.home(x, z) * 1.4));
          return pool(height, x, z, lx, lz, 21, 18, -5, 15);
        }, (x, z, height) => height <= -4 ? SAND : w.steep(x, z) > 4 ? ROCK : GRASS);
        sow(w, 'grass', meadow(0.9));
        const stone = mixed([['stone_bricks', 0.70], ['cracked_stone_bricks', 0.12], ['mossy_stone_bricks', 0.08], ['andesite', 0.10]]);
        const slate = mixed([['deepslate_tiles', 0.8], ['deepslate_bricks', 0.2]]);
        const y0 = 3;
        const battlements = (x0, z0, x1, z1, y) => {
          for (let z = z0; z <= z1; z += 1) for (let x = x0; x <= x1; x += 1) {
            if (x !== x0 && x !== x1 && z !== z0 && z !== z1) continue;
            w.set(x, y, z, stone(x, y, z));
            if ((x + z) % 2 === 0) w.set(x, y + 1, z, stone(x, y + 1, z));
          }
        };
        const tower = (x, z, radius, height, roof = true) => {
          w.round(x, z, radius, y0 - 8, y0 + height, stone);
          w.round(x, z, radius + 1, y0 + height - 1, y0 + height, stone);
          for (let level = 5; level < height - 3; level += 5) for (const [dx, dz] of [[0, 1], [-1, 0], [1, 0], [0, -1]]) {
            w.set(x + dx * radius, y0 + level, z + dz * radius, block('window'));
            w.set(x + dx * radius, y0 + level + 1, z + dz * radius, block('window'));
          }
          if (!roof) return;
          w.round(x, z, radius - 0.6, y0 + height + 1, y0 + height + 2, (bx, y, bz) => (bx - x) * (bz - z) === 0 ? block('window') : stone(bx, y, bz));
          const top = cone(w, x, z, radius + 1, y0 + height + 3, slate, 0.5);
          w.link(x, top, z, 'spruce_planks');
          w.link(x, top + 1, z, 'spruce_planks');
          w.box(x + 1, top + 1, z, x + 2, top + 1, z, block('red_wool', SHAPES.sheetX));
        };
        // The outer wall with its towers
        const R = 19;
        w.sides(cx - R, y0 - 8, cz - R, cx + R, y0 + 8, cz + R, stone);
        w.sides(cx - R + 1, y0, cz - R + 1, cx + R - 1, y0 + 7, cz + R - 1, stone);
        battlements(cx - R - 1, cz - R - 1, cx + R + 1, cz + R + 1, y0 + 9);
        for (const [sx, sz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) tower(cx + sx * R, cz + sz * R, 4, 13);
        // The gate with its two turrets, and a path down to the water
        for (const side of [-5, 5]) tower(cx + side, cz + R + 1, 2.6, 11);
        w.box(cx - 2, y0, cz + R - 1, cx + 2, y0 + 5, cz + R + 1, 0);
        for (let x = -2; x <= 2; x += 1) for (let y = 0; y < 5; y += 1) if (y > 2 || x % 2 === 0) w.link(cx + x, y0 + y, cz + R, 'dark_oak_planks');
        for (const side of [-3, 3]) w.set(cx + side, y0 + 4, cz + R + 3, block('lantern', SHAPES.hanging));
        for (let step = 0; step < 24; step += 1) for (let side = -1; side <= 1; side += 1) {
          const [x, z] = [cx + side - Math.floor(step / 3), cz + R + 2 + step];
          const y = w.ground(x, z);
          if (y > -4) { w.set(x, y - 1, z, mixed([['gravel', 0.4], ['cobblestone', 0.4], ['mossy_cobblestone', 0.2]])(x, 0, z)); w.set(x, y, z, 0); }
          if (step % 6 === 3 && side) { w.link(x + side, y, z, 'spruce_planks'); w.set(x + side, y + 1, z, block('lantern', SHAPES.lantern)); }
        }
        // The keep, its hall and its high tower
        w.box(cx - 9, y0, cz - 11, cx + 9, y0 + 15, cz + 5, stone);
        for (let level = 4; level <= 11; level += 7) for (let along = -7; along <= 7; along += 3) for (let up = 0; up < 3; up += 1) {
          w.set(cx + along, y0 + level + up, cz + 5, block('window'));
          w.set(cx - 9, y0 + level + up, cz - 3 + along, block('window'));
        }
        battlements(cx - 10, cz - 12, cx + 10, cz + 6, y0 + 16);
        gableRoof(w, cx - 8, cz - 10, cx + 8, cz + 4, y0 + 17, 'deepslate_tiles', { gable: block('stone_bricks') });
        tower(cx - 9, cz + 5, 3, 19);
        tower(cx + 9, cz + 5, 3, 17);
        tower(cx + 5, cz - 10, 4, 24);
        // Lanterns along the walls
        for (let along = -14; along <= 14; along += 7) {
          w.set(cx + along, y0 + 8, cz + R + 1, 0);
          if (Math.abs(along) > 5) w.set(cx + along, y0 + 8, cz + R + 1, block('lantern', SHAPES.hanging));
          w.set(cx - R - 1, y0 + 8, cz + along, block('lantern', SHAPES.hanging));
        }
        scatter(w, 6, (x, z) => 0.1 + 0.8 * noise(x / 30, z / 30, 73), (x, y, z, extra, pick) => {
          const [turn, far] = w.seen(x, z);
          if (w.get(x, y - 1, z) !== block('grass') || Math.hypot(x - cx, z - cz) < 33) return;
          if (Math.abs(turn) < 18 && far < 112) return;
          if (pick > 0.35) trees.spruce(w, x, y, z, 7 + extra * 2);
          else trees.round(w, x, y, z, 'oak', 4 + extra);
        });
        w.wall({ bricks: brickWall(STONE), fence: 'dark_oak_planks', lamp: block('lantern', SHAPES.lantern) });
      }
    },

    winter: {
      name: 'Northern lights',
      sun: [-140, 0.55],
      sky: {
        horizon: tone([0.030, 0.085, 0.13]), horizonSun: tone([0.035, 0.09, 0.14]), middle: tone([0.012, 0.035, 0.085]), middleSun: tone([0.014, 0.04, 0.09]), zenith: tone([0.004, 0.010, 0.040]),
        glowWide: [0, 0, 0], glowNear: [0.05, 0.07, 0.1], cloudy: 0, stars: 2.0, aurora: 1.5, disc: [2.6, 2.9, 3.4], moon: 1,
        sunlight: [0.17, 0.27, 0.38], ambient: [0.085, 0.14, 0.20], bounce: [0.01, 0.02, 0.03], flare: [0, 0, 0], lamps: 2.0,
        seaLevel: -3, waterTint: [0.010, 0.035, 0.055], exposure: 1.0
      },
      build(w) {
        const [lx, lz] = w.site(0, 38);
        const huts = [[-9, 72, 6, 5, false], [0, 78, 7, 6, true], [9, 68, 6, 5, false], [-4, 104, 6, 5, false], [6, 108, 7, 6, true]].map(([turn, far, ...rest]) => [...w.site(turn, far), ...rest]);
        w.land((x, z) => {
          let height = fractal(x / 34, z / 34, 16) * 4 + 62 * Math.pow(fractal(x / 58 + 5, z / 58, 36), 1.7) * clamp((Math.hypot(x, z) - 75) / 70);
          for (const [hx, hz] of huts) height += (2 - height) * smooth(clamp((17 - Math.hypot(x - hx, z - hz)) / 8));
          height += (0 - height) * smooth(clamp(w.home(x, z) * 1.4));
          return pool(height, x, z, lx, lz, 17, 13, -3, 17);
        }, (x, z, height) => height <= -3 ? [block('gravel'), block('dirt'), block('stone')] : w.steep(x, z) > 5 ? ROCK : [block('snowy_grass'), block('dirt'), block('stone')]);
        // Ice at the shores
        for (let z = -HALF; z < HALF; z += 1) for (let x = -HALF; x < HALF; x += 1) {
          if (w.ground(x, z) < -3 && w.ground(x, z) > -7 + noise(x / 3, z / 3, 18) * 3) w.set(x, -4, z, block('packed_ice'));
        }
        sow(w, 'snowy_grass', (x, z, chance) => chance < 0.02 ? block('fern') : chance > 0.55 && noise(x / 6, z / 6, 19) > 0.45 ? block('snow', SHAPES.layer) : 0);
        const logs = mixed([['stripped_spruce_log', 0.6], ['spruce_planks', 0.4]]);
        huts.forEach(([x, z, wide, deep, across], number) => {
          const y = w.ground(x, z);
          const [a, b, c, d] = [x - wide, z - deep, x + wide, z + deep];
          w.box(a, y - 4, b, c, y - 1, d, mixed([['cobblestone', 0.7], ['stone', 0.3]]));
          w.box(a, y, b, c, y + 5, d, 0);
          w.sides(a, y, b, c, y, d, mixed([['cobblestone', 0.8], ['mossy_cobblestone', 0.2]]));
          w.sides(a, y + 1, b, c, y + 4, d, logs);
          for (const [px, pz] of [[a, b], [a, d], [c, b], [c, d]]) w.box(px, y, pz, px, y + 5, pz, block('spruce_log'));
          for (const along of [-3, 3]) for (const up of [2, 3]) {
            w.box(x + along, y + up, d, x + along + 1, y + up, d, block('window'));
            w.box(a, y + up, z + along - 1, a, y + up, z + along, block('window'));
          }
          // The door, a lantern over it and one on the corner
          w.box(x, y, d, x, y + 1, d, block('dark_oak_planks'));
          w.set(x, y + 3, d + 1, block('lantern', SHAPES.hanging));
          w.set(x, y + 4, d + 1, block('spruce_planks'));
          const roof = gableRoof(w, a - 1, b - 1, c + 1, d + 1, y + 5, 'dark_oak_planks', { across, gable: block('spruce_planks'), snow: true });
          if (across) w.box(x - 1, y + 6, d, x + 1, y + 8, d, block('window'));
          else w.box(a, y + 6, z - 1, a, y + 7, z + 1, block('window'));
          // The chimney
          const [hx, hz] = [x + (across ? 4 : wide - 2), z - (across ? deep - 2 : 3)];
          w.box(hx, y, hz, hx, roof + 3, hz, block('cobblestone'));
          w.set(hx, roof + 4, hz, block('magma', SHAPES.slab));
          // A fence with lanterns
          for (let along = -wide - 2; along <= wide + 2; along += 1) {
            if (Math.abs(along) < 2) continue;
            const fz = d + 5;
            const fy = w.ground(x + along, fz);
            if (fy < 1) continue;
            w.link(x + along, fy, fz, 'spruce_planks');
            if (Math.abs(along) === 2 || along === -wide - 2) w.set(x + along, fy + 1, fz, block('lantern', SHAPES.lantern));
            else w.set(x + along, fy + 1, fz, block('snow', SHAPES.carpet));
          }
          if (number) return;
          // Firewood
          for (let up = 0; up < 3; up += 1) for (let along = 0; along < 4 - up; along += 1) w.set(a - 2, y + up, z + along, block('spruce_log', SHAPES.logX));
        });
        scatter(w, 6, (x, z) => 0.25 + 0.9 * noise(x / 28, z / 28, 74), (x, y, z, extra) => {
          const [turn, far] = w.seen(x, z);
          if (w.get(x, y - 1, z) !== block('snowy_grass') || huts.some(([hx, hz]) => Math.hypot(x - hx, z - hz) < 14)) return;
          if (Math.abs(turn) < 16 && far < 82) return;
          trees.spruce(w, x, y, z, 7 + extra * 3, true);
        });
        w.wall({ bricks: brickWall([['spruce_planks', 1]]), fence: 'dark_oak_planks', lamp: block('lantern', SHAPES.lantern) });
        for (let x = -w.margin; x < w.tilesX + w.margin; x += 1) w.set(x, w.tilesZ + 2, -1, block('snow', SHAPES.layer));
      }
    },

    desert: {
      name: 'Desert temple',
      sun: [-82, 0.50],
      sky: {
        horizon: tone([0.86, 0.66, 0.46]), horizonSun: tone([1.0, 0.74, 0.46]), middle: tone([0.30, 0.52, 0.80]), middleSun: tone([0.50, 0.60, 0.74]), zenith: tone([0.05, 0.22, 0.62]),
        glowWide: [0.2, 0.12, 0.04], cloudBody: [0.75, 0.70, 0.70], cloudBodySun: [0.9, 0.78, 0.68], cloudEdge: [1.25, 1.15, 1.05], cloudEdgeSun: [1.4, 1.2, 1.0], cloudy: 0.75, stars: 0,
        sunlight: [2.8, 1.90, 1.05], ambient: [0.36, 0.38, 0.48], bounce: [0.16, 0.11, 0.06], flare: [0.25, 0.18, 0.1], lamps: 0.6,
        seaLevel: -2, waterTint: [0.02, 0.22, 0.24], fogRange: 260, exposure: 0.74
      },
      build(w) {
        const [px, pz] = w.site(-11, 94);
        const [qx, qz] = w.site(5, 150);
        const [lx, lz] = w.site(1, 36);
        w.land((x, z) => {
          const dunes = Math.abs(Math.sin(x / 19 + fractal(x / 40, z / 40, 21) * 5 + z / 31));
          let height = dunes * 3 + fractal(x / 50, z / 50, 22) * 4;
          height += (2 - height) * smooth(clamp((40 - Math.max(Math.abs(x - px), Math.abs(z - pz))) / 12));
          height += (0 - height) * smooth(clamp(w.home(x, z) * 1.4));
          return pool(height, x, z, lx, lz, 14, 10, -2, 23);
        }, (x, z) => {
          const far = Math.hypot((x - lx) / 14, (z - lz) / 10) + (noise(x / 5, z / 5, 24) - 0.5) * 0.5;
          return far < 1.7 && far > 0.85 ? GRASS : [block('sand'), block('sand'), block('sandstone')];
        });
        sow(w, 'sand', (x, z, chance) => chance < 0.006 ? block('dead_bush') : 0);
        sow(w, 'grass', (x, z, chance) => chance < 0.45 ? block(chance < 0.06 ? 'fern' : 'short_grass') : 0);
        const smoothStone = mixed([['smooth_sandstone', 0.55], ['cut_sandstone', 0.25], ['sandstone', 0.20]]);
        const pyramid = (cx, cz, wide, y) => {
          for (let level = 0; level <= wide; level += 1) {
            const reach = wide - level;
            w.box(cx - reach, y + level, cz - reach, cx + reach, y + level, cz + reach, smoothStone);
            for (let along = -reach; along < reach; along += 1) {
              if (hash(along + cx, level + cz, 25) > 0.96) continue;
              w.set(cx + along, y + level, cz + reach, stairs('smooth_sandstone', 'n'));
              w.set(cx - reach, y + level, cz + along, stairs('smooth_sandstone', 'e'));
            }
            if (level > wide - 4) w.box(cx - reach, y + level, cz - reach, cx + reach, y + level, cz + reach, block('gold_block'));
          }
        };
        const y0 = 2;
        pyramid(px, pz, 27, y0);
        pyramid(qx, qz, 30, w.ground(qx, qz) - 3);
        // The porch of the temple, with columns and coloured bands
        const front = pz + 27;
        w.box(px - 12, y0, front - 12, px + 12, y0 + 11, front + 1, smoothStone);
        w.box(px - 13, y0 + 12, front - 12, px + 13, y0 + 12, front + 5, block('cut_sandstone'));
        w.box(px - 12, y0 + 13, front - 12, px + 12, y0 + 13, front + 4, block('orange_terracotta'));
        w.box(px - 13, y0 + 14, front - 12, px + 13, y0 + 14, front + 5, slab('smooth_sandstone'));
        w.box(px - 13, y0 - 2, front + 1, px + 13, y0, front + 6, block('cut_sandstone'));
        w.box(px - 5, y0, front + 7, px + 5, y0, front + 7, stairs('smooth_sandstone', 'n'));
        for (let along = -12; along <= 12; along += 4) {
          w.box(px + along, y0 + 1, front + 4, px + along, y0 + 11, front + 4, block('chiseled_sandstone'));
          w.box(px + along, y0 + 2, front + 4, px + along, y0 + 10, front + 4, block('cut_sandstone'));
          w.set(px + along, y0 + 11, front + 4, block('blue_terracotta'));
        }
        w.box(px - 2, y0 + 1, front, px + 2, y0 + 7, front + 1, block('obsidian'));
        w.box(px - 3, y0 + 8, front + 1, px + 3, y0 + 8, front + 1, block('blue_terracotta'));
        w.box(px - 1, y0 + 9, front + 1, px + 1, y0 + 10, front + 1, block('orange_terracotta'));
        w.set(px, y0 + 9, front + 1, block('blue_terracotta'));
        for (const side of [-4, 4]) w.set(px + side, y0 + 9, front + 2, block('lantern', SHAPES.hanging));
        // Two towers like those of the game's temples, and obelisks on the way
        for (const side of [-19, 19]) {
          w.box(px + side - 3, y0 - 2, front - 4, px + side + 3, y0 + 18, front + 2, smoothStone);
          w.sides(px + side - 4, y0 + 17, front - 5, px + side + 4, y0 + 17, front + 3, block('cut_sandstone'));
          w.sides(px + side - 3, y0 + 19, front - 4, px + side + 3, y0 + 19, front + 2, (x, y, z) => (x + z) % 2 ? 0 : block('cut_sandstone'));
          for (const [x, y] of [[0, 14], [-1, 13], [1, 13], [0, 12], [0, 6], [-1, 7], [1, 7], [0, 8]]) {
            w.set(px + side + x, y0 + y, front + 2, block('orange_terracotta'));
            w.set(px + side - 3, y0 + y, front - 1 + x, block('orange_terracotta'));
          }
          w.set(px + side, y0 + 13, front + 2, block('blue_terracotta'));
          w.set(px + side - 3, y0 + 13, front - 1, block('blue_terracotta'));
          for (const far of [14]) {
            const [ox, oz] = [px + Math.sign(side) * 9, front + far];
            const y = w.ground(ox, oz);
            w.box(ox - 1, y - 2, oz - 1, ox + 1, y + 1, oz + 1, block('cut_sandstone'));
            w.box(ox, y + 2, oz, ox, y + 10, oz, block('chiseled_sandstone'));
            w.set(ox, y + 11, oz, block('gold_block'));
          }
        }
        scatter(w, 5, 1, (x, y, z, extra, pick) => {
          const soil = w.get(x, y - 1, z);
          const [turn, far] = w.seen(x, z);
          if (soil === block('grass') && pick > 0.3 && Math.abs(turn) > 13) trees.palm(w, x, y, z, 6 + extra * 2);
          else if (soil === block('sand') && pick > 0.94 && !w.get(x, y, z)) for (let up = 0; up < 2 + extra; up += 1) w.set(x, y + up, z, block('cactus', SHAPES.inset));
        });
        // Two palms at the pool, on both sides of the temple
        for (const [turn, far, tall] of [[10.5, 40, 8], [-10.5, 50, 9]]) {
          const [x, z] = w.site(turn, far);
          trees.palm(w, x, w.ground(x, z), z, tall);
        }
        w.wall({ bricks: brickWall([['cut_sandstone', 0.7], ['chiseled_sandstone', 0.12], ['smooth_sandstone', 0.18]]), fence: 'sandstone', shape: SHAPES.wall, lamp: block('lantern', SHAPES.lantern) });
      }
    },

    fortress: {
      name: 'Nether fortress',
      sun: [0, 0.3],
      sky: {
        mode: 1, fog: [0.20, 0.032, 0.014], fogStart: 30, fogRange: 135, fogPower: 1.5, stars: 0, cloudy: 0,
        sunlight: [0, 0, 0], ambient: [0.46, 0.33, 0.31], bounce: [0.10, 0.03, 0.01], flare: [0.25, 0.05, 0.01], lamps: 1.7,
        sea: 2, seaLevel: -4, seaGlow: [4.2, 1.5, 0.35], exposure: 0.95
      },
      build(w) {
        const [fx, fz] = w.site(-1, 80);
        w.land((x, z) => {
          const [turn] = w.seen(x, z);
          const aside = clamp((Math.abs(turn + 1) - 9) / 14);
          let height = -14 + aside * (11 + fractal(x / 26, z / 26, 26) * 22) + fractal(x / 15, z / 15, 27) * 8;
          height += (0 - height) * smooth(clamp(w.home(x, z, fractal(x / 12, z / 12, 28)) * 1.3));
          return height;
        }, (x, z, height) => {
          const kind = noise(x / 22, z / 22, 29);
          const cover = height <= -3 ? 'magma' : w.steep(x, z) > 3 ? kind > 0.6 ? 'blackstone' : 'netherrack' : kind > 0.75 && w.home(x, z) < 0.3 ? 'soul_sand' : 'crimson_nylium';
          return [block(cover), block(cover === 'blackstone' ? cover : 'netherrack'), block('netherrack')];
        });
        roofOver(w, (x, z) => 40 - fractal(x / 24, z / 24, 30) * 20 + w.home(x, z) * 10, 'netherrack');
        sow(w, 'crimson_nylium', (x, z, chance) => chance < 0.14 * noise(x / 6, z / 6, 31) * 2 ? block(chance < 0.025 ? 'crimson_fungus' : 'crimson_roots') : 0);
        const brick = mixed([['nether_bricks', 0.86], ['cracked_nether_bricks', 0.10], ['red_nether_bricks', 0.04]]);
        // A bridge across the view, on arches that stand in the lava
        const deck = 8;
        const bridge = (x0, x1, z, along) => {
          for (let x = x0; x <= x1; x += 1) {
            const put = (side, y, value) => along ? w.set(x, y, z + side, value) : w.set(z + side, y, x, value);
            const pier = ((x % 13) + 13) % 13;
            for (let side = -3; side <= 3; side += 1) {
              put(side, deck, block('nether_bricks'));
              put(side, deck - 1, brick(x, deck, side));
              for (let y = deck + 1; y < deck + 8; y += 1) put(side, y, 0);
              const arch = pier < 3 ? 99 : [2, 1, 1, 0, 0, 0, 1, 1, 2, 3][pier - 3] ?? 0;
              for (let y = deck - 2; y >= (pier < 3 ? FLOOR : deck - 2 - arch); y -= 1) if (Math.abs(side) < 3 || pier < 3) put(side, y, brick(x, y, side));
            }
            for (const side of [-3, 3]) {
              put(side, deck + 1, block('nether_bricks'));
              if (along) w.link(x, deck + 2, z + side, 'nether_bricks');
              else w.link(z + side, deck + 2, x, 'nether_bricks');
              if (pier === 1) { put(side, deck + 2, block('nether_bricks')); put(side, deck + 3, block('lantern', SHAPES.lantern)); }
            }
          }
        };
        bridge(fx - 60, fx + 60, fz, true);
        bridge(fz - 60, fz + 34, fx, false);
        // The keep where the bridges meet
        const y0 = deck;
        w.box(fx - 9, FLOOR, fz - 9, fx + 9, y0 + 11, fz + 9, brick);
        for (const [dx, dz] of [[-9, 9], [9, 9], [-9, -9], [9, -9]]) {
          w.box(fx + dx - 2, FLOOR, fz + dz - 2, fx + dx + 2, y0 + 16, fz + dz + 2, brick);
          w.sides(fx + dx - 3, y0 + 16, fz + dz - 3, fx + dx + 3, y0 + 17, fz + dz + 3, (x, y, z) => y === y0 + 16 || (x + z) % 2 === 0 ? block('nether_bricks') : 0);
          hipRoof(w, fx + dx - 2, fz + dz - 2, fx + dx + 2, fz + dz + 2, y0 + 17, 'red_nether_bricks');
          for (const up of [3, 9]) for (const [sx, sz] of [[0, 3], [-3, 0]]) w.box(fx + dx + sx - Math.sign(sx), y0 + up, fz + dz + sz - Math.sign(sz), fx + dx + sx - Math.sign(sx), y0 + up + 2, fz + dz + sz - Math.sign(sz), block('window'));
        }
        w.sides(fx - 10, y0 + 12, fz - 10, fx + 10, y0 + 13, fz + 10, (x, y, z) => y === y0 + 12 || (x + z) % 3 ? block('red_nether_bricks') : 0);
        hipRoof(w, fx - 7, fz - 7, fx + 7, fz + 7, y0 + 13, 'nether_bricks');
        for (let along = -5; along <= 5; along += 1) for (let up = 2; up <= 7; up += 1) {
          if (Math.abs(along) % 2 === 0 && up < 7) { w.link(fx + along, y0 + up, fz + 9, 'nether_bricks'); w.link(fx - 9, y0 + up, fz + along, 'nether_bricks'); }
          else if (up < 7) { w.set(fx + along, y0 + up, fz + 9, block('window')); w.set(fx - 9, y0 + up, fz + along, block('window')); }
        }
        // Bands of blackstone, and lanterns that light the walls
        for (const up of [-1, 9]) w.sides(fx - 10, y0 + up, fz - 10, fx + 10, y0 + up, fz + 10, block('polished_blackstone_bricks'));
        for (let along = -7; along <= 7; along += 7) for (const up of [-2, 8]) {
          w.set(fx + along, y0 + up, fz + 10, block('lantern', SHAPES.hanging));
          w.set(fx - 10, y0 + up, fz + along, block('lantern', SHAPES.hanging));
        }
        w.box(fx - 10, y0 + 1, fz - 2, fx - 9, y0 + 6, fz + 2, block('obsidian'));
        // Lava falls from the roof of the nether
        for (const [turn, far, wide] of [[-10, 78, 2], [8.5, 70, 2], [3, 105, 3], [-32, 50, 2], [13, 46, 1]]) {
          const [x, z] = w.site(turn, far);
          w.round(x, z, wide, FLOOR, TOP - 6, (bx, y, bz) => w.get(bx, y, bz) || block('lava'));
        }
        for (const [turn, far, high] of [[-7, 40, -3], [6, 34, -5], [10, 58, 6], [-12, 90, 14]]) {
          const [x, z] = w.site(turn, far);
          for (let dz = -2; dz <= 2; dz += 1) for (let dx = -2; dx <= 2; dx += 1) {
            const tall = high - Math.floor((Math.abs(dx) + Math.abs(dz)) * 2.5 + hash(x + dx, z + dz, 32) * 3);
            for (let y = FLOOR; y <= tall; y += 1) w.put(x + dx, y, z + dz, block('basalt'));
          }
        }
        scatter(w, 7, (x, z) => 0.55 * noise(x / 20, z / 20, 75) + 0.2, (x, y, z, extra) => {
          const [turn, far] = w.seen(x, z);
          if (w.get(x, y - 1, z) !== block('crimson_nylium') || Math.abs(turn) < 12 && far < 90) return;
          if (Math.abs(z - fz) < 9 || Math.abs(x - fx) < 14) return;
          trees.fungus(w, x, y, z, 7 + extra * 3, 'crimson');
        });
        w.wall({ bricks: brickWall([['nether_bricks', 0.8], ['cracked_nether_bricks', 0.12], ['chiseled_nether_bricks', 0.08]]), fence: 'nether_bricks', lamp: block('lantern', SHAPES.lantern) });
      }
    },

    warped: {
      name: 'Warped forest portal',
      sun: [0, 0.3],
      sky: {
        mode: 1, fog: [0.030, 0.105, 0.125], fogStart: 12, fogRange: 80, fogPower: 1.3, stars: 0, cloudy: 0,
        sunlight: [0, 0, 0], ambient: [0.20, 0.30, 0.34], bounce: [0.02, 0.05, 0.06], flare: [0.06, 0.02, 0.12], lampHalo: [0.12, 0.55, 0.75], lamps: 1.8,
        sea: 0, exposure: 0.95
      },
      build(w) {
        const [px, pz] = w.site(-1, 34);
        w.land((x, z) => {
          let height = fractal(x / 24, z / 24, 36) * 12 - 3 + clamp((Math.hypot(x, z) - 60) / 60) * fractal(x / 30, z / 30, 37) * 20;
          height += (1 - height) * smooth(clamp((17 - Math.hypot(x - px, z - pz)) / 8));
          return height + (0 - height) * smooth(clamp(w.home(x, z) * 1.4));
        }, (x, z) => {
          const near = Math.hypot(x - px, z - pz) + (hash(x, z, 38) - 0.5) * 7;
          const cover = near < 9 ? mixed([['netherrack', 0.30], ['blackstone', 0.40], ['magma', 0.14], ['polished_blackstone_bricks', 0.16]], 39)(x, 0, z) : w.steep(x, z) > 3 ? block('netherrack') : block('warped_nylium');
          return [cover, block('netherrack'), block('netherrack')];
        });
        roofOver(w, (x, z) => 38 - fractal(x / 22, z / 22, 40) * 18 + w.home(x, z) * 8, 'netherrack');
        sow(w, 'warped_nylium', (x, z, chance) => {
          const patch = noise(x / 6, z / 6, 41);
          if (chance > 0.985 && w.home(x, z) < 0.6) {
            const tall = 2 + Math.floor(hash(x, z, 42) * 6);
            const y = w.ground(x, z);
            for (let up = 1; up < tall; up += 1) w.put(x, y + up, z, block(up === tall - 1 ? 'twisting_vines' : 'twisting_vines_plant'));
            return block('twisting_vines_plant');
          }
          return chance < patch * 0.42 ? block(chance < 0.02 ? 'warped_fungus' : chance < 0.16 ? 'warped_roots' : 'nether_sprouts') : 0;
        });
        // The great portal on its steps
        const y0 = w.ground(px, pz);
        const black = mixed([['polished_blackstone_bricks', 0.66], ['cracked_polished_blackstone_bricks', 0.20], ['gilded_blackstone', 0.06], ['blackstone', 0.08]], 43);
        w.box(px - 8, y0 - 2, pz - 4, px + 8, y0, pz + 4, black);
        w.box(px - 7, y0 + 1, pz - 3, px + 7, y0 + 1, pz + 3, black);
        for (const [level, reach, deep] of [[0, 4, 5], [1, 3, 4]]) w.box(px - reach, y0 + level, pz + deep, px + reach, y0 + level, pz + deep, stairs('polished_blackstone_bricks', 'n'));
        const stone = mixed([['obsidian', 0.68], ['crying_obsidian', 0.32]], 44);
        w.box(px - 5, y0 + 1, pz, px + 5, y0 + 14, pz, stone);
        w.box(px - 4, y0 + 2, pz, px + 4, y0 + 13, pz, block('portal', SHAPES.sheetX));
        for (const side of [-7, 7]) {
          for (const deep of [-3, 3]) {
            const tall = 7 + Math.floor(hash(side, deep, 45) * 4);
            w.box(px + side, y0 + 2, pz + deep, px + side, y0 + tall, pz + deep, black);
            w.set(px + side, y0 + tall + 1, pz + deep, block('gold_block'));
            w.set(px + side, y0 + tall + 2, pz + deep, block('soul_lantern', SHAPES.lantern));
          }
          w.box(px + side, y0 + 2, pz - 1, px + side, y0 + 3, pz + 1, black);
        }
        w.box(px - 6, y0 + 14, pz, px + 6, y0 + 14, pz, black);
        w.box(px - 4, y0 + 15, pz, px + 4, y0 + 15, pz, black);
        w.box(px - 1, y0 + 16, pz, px + 1, y0 + 16, pz, block('gold_block'));
        for (const side of [-3, 3]) w.set(px + side, y0 + 16, pz, block('soul_lantern', SHAPES.lantern));
        scatter(w, 7, (x, z) => 0.35 + 0.6 * noise(x / 20, z / 20, 76), (x, y, z, extra) => {
          const [turn, far] = w.seen(x, z);
          if (w.get(x, y - 1, z) !== block('warped_nylium') || Math.hypot(x - px, z - pz) < 15 || Math.abs(turn) < 12 && far < 44) return;
          trees.fungus(w, x, y, z, 8 + extra * 4, 'warped');
        });
        w.wall({ bricks: brickWall([['polished_blackstone_bricks', 0.72], ['cracked_polished_blackstone_bricks', 0.18], ['gilded_blackstone', 0.10]]), fence: 'blackstone', shape: SHAPES.wall, lamp: block('soul_lantern', SHAPES.lantern) });
      }
    },

    endcity: {
      name: 'End city',
      sun: [-100, 0.6],
      sky: END_SKY,
      build(w) {
        const [cx, cz] = w.site(-4, 88);
        const [sx, sz] = w.site(8, 98);
        const islands = [[w.middle, 2, 30 + w.tilesX, 26, 0], [cx, cz, 34, 30, -4], ...[[-34, 80, 20, -8], [11, 128, 22, 4], [-14, 130, 26, 2], [8, 62, 9, -9]].map(([turn, far, wide, y]) => [...w.site(turn, far), wide, wide, y])];
        endLand(w, islands);
        const purpur = mixed([['purpur_block', 1]]);
        // A storey: walls with pillars, windows and a wider floor above it
        const storey = (x, z, y, wide, tall) => {
          w.box(x - wide, y, z - wide, x + wide, y + tall, z + wide, block('end_stone_bricks'));
          w.sides(x - wide, y, z - wide, x + wide, y + tall, z + wide, (bx, by, bz) => {
            const along = Math.abs(bx - x) === wide ? bz - z : bx - x;
            if (Math.abs(along) === wide) return block('purpur_pillar');
            if (by === y || by === y + tall) return block('purpur_block');
            return Math.abs(along) < 2 && by > y + 1 && by < y + tall - 1 ? block('magenta_stained_glass') : block(by % 4 ? 'end_stone_bricks' : 'purpur_block');
          });
          // Light behind the windows
          w.box(x - wide + 1, y + 2, z - wide + 1, x + wide - 1, y + tall - 2, z + wide - 1, 0);
          w.box(x, y + 2, z, x, y + tall - 2, z, block('end_rod', SHAPES.rod));
          const out = wide + 1;
          w.box(x - out, y + tall + 1, z - out, x + out, y + tall + 1, z + out, block('purpur_block'));
          for (let side = -out; side <= out; side += 1) for (const [dx, dz, way] of [[side, out, 'n'], [side, -out, 's'], [-out, side, 'e'], [out, side, 'w']]) w.set(x + dx, y + tall, z + dz, stairs('purpur_block', way, true));
          for (const [dx, dz] of [[-out, out], [out, out], [-out, -out], [out, -out]]) {
            w.set(x + dx, y + tall + 2, z + dz, block('purpur_block'));
            w.set(x + dx, y + tall + 3, z + dz, block('end_rod', SHAPES.rod));
          }
          return y + tall + 2;
        };
        const y0 = w.ground(cx, cz);
        w.box(cx - 8, y0 - 3, cz - 8, cx + 8, y0, cz + 8, purpur);
        let y = storey(cx, cz, y0 + 1, 6, 6);
        // The thin shaft, then the rooms it carries
        w.box(cx - 3, y, cz - 3, cx + 3, y + 5, cz + 3, (x, by, z) => Math.abs(x - cx) === 3 && Math.abs(z - cz) === 3 ? block('purpur_pillar') : block('end_stone_bricks'));
        y = storey(cx, cz, y + 6, 5, 5);
        w.box(cx - 2, y, cz - 2, cx + 2, y + 3, cz + 2, block('purpur_pillar'));
        y = storey(cx, cz, y + 4, 4, 5);
        hipRoof(w, cx - 4, cz - 4, cx + 4, cz + 4, y, 'purpur_block');
        w.set(cx, y + 5, cz, block('end_rod', SHAPES.rod));
        // Side towers on bridges
        for (const [dx, dz, up, tall] of [[-15, 3, 8, 6], [4, 15, 14, 5]]) {
          const by = y0 + up;
          const [tx, tz] = [cx + dx, cz + dz];
          w.box(tx - 1, w.ground(tx, tz) - 1, tz - 1, tx + 1, by, tz + 1, block('purpur_pillar'));
          const roof = storey(tx, tz, by, 3, tall);
          hipRoof(w, tx - 3, tz - 3, tx + 3, tz + 3, roof, 'purpur_block');
          const steps = Math.max(Math.abs(dx), Math.abs(dz));
          for (let step = 4; step < steps - 3; step += 1) {
            const [bx, bz] = [cx + Math.round(dx * step / steps), cz + Math.round(dz * step / steps)];
            for (const side of [-1, 0, 1]) {
              const [ex, ez] = Math.abs(dx) > Math.abs(dz) ? [bx, bz + side] : [bx + side, bz];
              w.set(ex, by, ez, block('purpur_block'));
              if (side) w.link(ex, by + 1, ez, 'end_stone_bricks', SHAPES.wall);
            }
          }
        }
        // The ship, afloat beside the city
        {
          const [bx, bz, by] = [sx, sz, y0 + 16];
          for (let along = -11; along <= 13; along += 1) {
            const width = along < -8 ? 3 : along < 6 ? 4 : Math.round(4 - (along - 6) * 0.55);
            for (let level = 0; level <= 4; level += 1) {
              const reach = Math.max(0, width - (level < 2 ? 2 - level : 0));
              if (along > 9 && level < 2 || along < -9 && level < 1) continue;
              for (let side = -reach; side <= reach; side += 1) {
                const hull = Math.abs(side) === reach || level === 0 || level === 3 || along === 13 || along === -11;
                w.set(bx + along, by + level, bz + side, hull ? block(level === 3 && Math.abs(side) < reach ? 'end_stone_bricks' : level === 1 ? 'purpur_pillar' : 'purpur_block', level === 1 ? SHAPES.logX : 0) : 0);
              }
            }
          }
          w.box(bx - 11, by + 4, bz - 3, bx - 6, by + 8, bz + 3, block('end_stone_bricks'));
          w.sides(bx - 11, by + 4, bz - 3, bx - 6, by + 8, bz + 3, (x, by2, z) => by2 === by + 6 && (x + z) % 2 ? block('magenta_stained_glass') : block('purpur_block'));
          w.box(bx - 12, by + 9, bz - 4, bx - 5, by + 9, bz + 4, slab('purpur_block'));
          w.box(bx - 1, by + 4, bz, bx - 1, by + 17, bz, block('purpur_pillar'));
          w.box(bx - 1, by + 14, bz - 4, bx - 1, by + 14, bz + 4, block('purpur_pillar', SHAPES.logZ));
          w.box(bx - 2, by + 17, bz - 1, bx, by + 17, bz + 1, slab('purpur_block'));
          w.set(bx - 1, by + 18, bz, block('end_rod', SHAPES.rod));
          for (const side of [-4, 4]) w.set(bx - 1, by + 15, bz + side, block('end_rod', SHAPES.rod));
          // The dragon's head on the bow
          w.box(bx + 14, by + 5, bz, bx + 15, by + 5, bz, block('obsidian'));
          w.set(bx + 14, by + 6, bz, block('obsidian', SHAPES.slab));
          for (const along of [-6, 0, 6]) for (const side of [-4, 4]) w.set(bx + along, by + 5, bz + (along === 6 ? side : side), block('end_rod', SHAPES.rod));
        }
        growChorus(w, 9, (x, z) => Math.max(Math.abs(x - cx), Math.abs(z - cz)) > 11 && (Math.abs(w.seen(x, z)[0]) > 9 || w.seen(x, z)[1] > 95));
        w.wall({ bricks: brickWall([['end_stone_bricks', 0.72], ['purpur_block', 0.28]]), fence: 'purpur_block', shape: SHAPES.wall, lamp: block('end_rod', SHAPES.rod) });
      }
    },

    dragon: {
      name: "Dragon's island",
      sun: [-100, 0.6],
      sky: END_SKY,
      build(w) {
        const [cx, cz] = w.site(1, 58);
        endLand(w, [[cx, cz, 96, 96, 0], [w.middle, 2, 40 + w.tilesX, 30, 0]], 2.5);
        const y0 = w.ground(cx, cz);
        // The way out: a fountain of bedrock with the egg on it
        w.round(cx, cz, 4.6, y0 - 1, y0 - 1, block('bedrock'));
        w.round(cx, cz, 4.6, y0, y0, block('bedrock'), true);
        w.round(cx, cz, 3.4, y0, y0, block('end_portal', SHAPES.slab));
        w.box(cx, y0, cz, cx, y0 + 4, cz, block('bedrock'));
        w.set(cx, y0 + 5, cz, block('dragon_egg', SHAPES.stalk));
        for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) w.set(cx + dx, y0 + 3, cz + dz, block('lantern', SHAPES.lantern));
        // The ten pillars, some with their cages
        for (let number = 0; number < 10; number += 1) {
          const angle = number / 10 * 2 * Math.PI + 0.35;
          const [x, z] = [Math.round(cx + Math.cos(angle) * 36), Math.round(cz + Math.sin(angle) * 36)];
          const [turn, far] = w.seen(x, z);
          if (w.home(x, z) > 0.35 || far < 48 && Math.abs(turn) < 20) continue;
          const tall = [16, 25, 20, 32, 14, 28, 18, 30, 22, 26][number];
          const radius = [2.4, 3.4, 3, 4, 2.4, 4, 3, 4, 3, 3.4][number];
          const y = w.ground(x, z);
          w.round(x, z, radius, y - 6, y + tall, (bx, by, bz) => hash(bx * 3 + bz, by, 46) > 0.97 ? block('crying_obsidian') : block('obsidian'));
          w.set(x, y + tall + 1, z, block('bedrock'));
          w.set(x, y + tall + 2, z, block('end_crystal', SHAPES.core));
          w.set(x, y + tall + 3, z, block('magenta_stained_glass', SHAPES.core));
          if (number % 3 === 1) {
            w.box(x - 2, y + tall + 1, z - 2, x + 2, y + tall + 4, z + 2, (bx, by, bz) => w.get(bx, by, bz));
            for (let up = 1; up <= 4; up += 1) for (let side = -2; side <= 2; side += 1) for (const [dx, dz] of [[side, -2], [side, 2], [-2, side], [2, side]]) w.link(x + dx, y + tall + up, z + dz, 'deepslate', SHAPES.pane);
          }
        }
        {
          const [x, z] = w.site(-0.5, 104);
          dragon(w, x, y0 + 21, z);
        }
        growChorus(w, 13, (x, z) => Math.hypot(x - cx, z - cz) > 48);
        w.wall({ bricks: brickWall([['end_stone_bricks', 0.9], ['end_stone', 0.1]]), fence: 'end_stone_bricks', shape: SHAPES.wall, lamp: block('end_rod', SHAPES.rod) });
      }
    },

    cave: {
      name: 'Lush cave',
      sun: [0, 0.5],
      sky: {
        mode: 1, fog: [0.020, 0.038, 0.030], fogStart: 14, fogRange: 90, fogPower: 1.2, stars: 0, cloudy: 0,
        sunlight: [0, 0, 0], ambient: [0.13, 0.17, 0.17], bounce: [0.02, 0.03, 0.02], flare: [0, 0, 0], disc: [0, 0, 0], lamps: 2.0,
        seaLevel: -2, waterTint: [0.02, 0.10, 0.11], exposure: 1.05
      },
      build(w) {
        const [lx, lz] = w.site(0, 36);
        const [hx, hz] = w.site(-2, 60);
        const spread = (x, z) => {
          // How far a place is from the line between the wall and the house, 1 at the rock
          const [ex, ez] = [hx - w.middle, hz - 4];
          const share = clamp(((x - w.middle) * ex + (z - 4) * ez) / (ex * ex + ez * ez));
          return Math.hypot(x - w.middle - ex * share, z - 4 - ez * share) / (40 + w.tilesX * 2) + (fractal(x / 15, z / 15, 47) - 0.5) * 0.5;
        };
        w.land((x, z) => {
          let height = fractal(x / 17, z / 17, 48) * 9 - 2 + Math.pow(clamp(spread(x, z) - 0.45), 1.4) * 50;
          height += (3 - height) * smooth(clamp((13 - Math.hypot(x - hx, z - hz)) / 6));
          height += (0 - height) * smooth(clamp(w.home(x, z) * 1.4));
          return pool(height, x, z, lx, lz, 15, 11, -2, 49);
        }, (x, z, height) => {
          const kind = noise(x / 11, z / 11, 50);
          const rock = kind > 0.62 ? 'tuff' : kind < 0.25 ? 'deepslate' : 'stone';
          return [block(height <= -2 ? 'clay' : w.steep(x, z) > 4 ? rock : 'moss_block'), block(rock), block(rock)];
        });
        const ceiling = (x, z) => 27 + w.tilesZ * 0.8 - fractal(x / 14, z / 14, 51) * 13 - Math.pow(clamp(spread(x, z) - 0.35), 1.3) * 34;
        roofOver(w, ceiling, 'stone', (x, y, z) => {
          const kind = noise(x / 11, z / 11 + y / 9, 50);
          return block(kind > 0.60 ? 'moss_block' : kind < 0.25 ? 'deepslate' : kind < 0.4 ? 'tuff' : 'stone');
        });
        // Vines with berries, and dripstone
        for (let z = -110; z < 60; z += 1) for (let x = -70; x < 110; x += 1) {
          const y = Math.round(ceiling(x, z)) - 1;
          const open = y - w.ground(x, z);
          if (open < 6 || w.get(x, y, z) || Math.hypot(x - w.middle, z - 6) < 12 + w.tilesX) continue;
          const chance = hash(x, z, 53);
          if (chance < 0.028) {
            const long = Math.min(open - 5, 2 + Math.floor(hash(x, z, 54) * 13));
            for (let down = 0; down < long; down += 1) {
              const lit = hash(x + down * 31, z, 55) > 0.62;
              w.put(x, y - down, z, block(`${down === long - 1 ? 'cave_vines' : 'cave_vines_plant'}${lit ? '_lit' : ''}`));
            }
          } else if (chance > 0.988) {
            const long = 1 + Math.floor(hash(x, z, 56) * 4);
            for (let down = 0; down < long; down += 1) w.set(x, y - down, z, block('dripstone_block'));
            w.set(x, y - long, z, block('pointed_dripstone_down_frustum'));
            w.set(x, y - long - 1, z, block('pointed_dripstone_down_tip'));
          }
        }
        sow(w, 'moss_block', (x, z, chance) => {
          const patch = noise(x / 6, z / 6, 57);
          if (chance < patch * 0.30) return block('short_grass');
          if (chance < patch * 0.42) return block('moss_block', SHAPES.carpet);
          return chance > 0.985 ? block('azalea_plant') : 0;
        });
        // A geode in the rock on the right
        {
          const [gx, gz] = w.site(9, 66);
          const gy = w.ground(gx, gz) + 4;
          for (let dy = -8; dy <= 8; dy += 1) for (let dz = -8; dz <= 8; dz += 1) for (let dx = -8; dx <= 8; dx += 1) {
            const far = Math.hypot(dx, dy, dz) + (noise(dx / 3 + 20, dz / 3 + dy / 3, 58) - 0.5);
            const front = w.seen(gx + dx, gz + dz)[1] < 64;
            if (far > 7.6) continue;
            if (front) w.set(gx + dx, gy + dy, gz + dz, 0);
            else if (far > 6.6) w.set(gx + dx, gy + dy, gz + dz, block('deepslate'));
            else if (far > 5.7) w.set(gx + dx, gy + dy, gz + dz, block('calcite'));
            else if (far > 4.7) w.set(gx + dx, gy + dy, gz + dz, block('amethyst_block'));
            else w.set(gx + dx, gy + dy, gz + dz, far > 3.7 && dy < 0 && hash(dx, dz, 59) > 0.4 ? block('amethyst_cluster') : 0);
          }
        }
        // The house on the far bank, and a bridge to it
        {
          const y = w.ground(hx, hz);
          w.box(hx - 6, y - 3, hz - 5, hx + 6, y - 1, hz + 5, mixed([['mossy_cobblestone', 0.5], ['cobblestone', 0.5]]));
          w.box(hx - 6, y, hz - 5, hx + 6, y + 4, hz + 5, 0);
          w.sides(hx - 6, y, hz - 5, hx + 6, y + 4, hz + 5, (x, by, z) => {
            if ((x === hx - 6 || x === hx + 6) && (z === hz - 5 || z === hz + 5) || z === hz + 5 && Math.abs(x - hx) === 2 || x === hx - 6 && z === hz) return block('oak_log');
            if (by === y) return block('mossy_stone_bricks');
            if ((by === y + 2 || by === y + 3) && (Math.abs(x - hx) === 4 || x === hx - 6 && Math.abs(z - hz) > 1 && Math.abs(z - hz) < 4)) return block('window');
            return by === y + 4 ? block('oak_planks') : block('white_terracotta');
          });
          w.box(hx - 1, y, hz + 5, hx + 1, y + 2, hz + 5, block('dark_oak_planks'));
          w.set(hx, y + 2, hz + 5, block('window'));
          gableRoof(w, hx - 7, hz - 6, hx + 7, hz + 6, y + 5, 'dark_oak_planks', { gable: block('oak_planks') });
          w.box(hx - 6, y + 7, hz - 1, hx - 6, y + 8, hz + 1, block('window'));
          for (const side of [-2, 2]) w.set(hx + side, y + 3, hz + 6, block('lantern', SHAPES.hanging));
          // The bridge
          const from = w.site(9, 24);
          const steps = 50;
          let last = null;
          for (let step = 0; step <= steps; step += 1) {
            const x = Math.round(from[0] + (hx + 2 - from[0]) * step / steps);
            const z = Math.round(from[1] + (hz + 8 - from[1]) * step / steps);
            const rise = Math.round(Math.sin(step / steps * Math.PI) * 1.4 - 0.4 + step / steps * 2);
            if (w.ground(x, z) > rise) continue;
            for (let side = -2; side <= 2; side += 1) {
              for (let down = 0; down < 2; down += 1) w.set(x + side, rise - down, z, mixed(STONE)(x + side, rise, z));
              if (step % 10 === 0) for (let down = 2; down < 14; down += 1) w.put(x + side, rise - down, z, block('stone_bricks'));
              w.set(x + side, rise + 1, z, 0);
            }
            for (const side of [-2, 2]) {
              w.link(x + side, rise + 1, z, 'oak_planks');
              if (step % 16 === 8 && last !== z) w.set(x + side, rise + 2, z, block('lantern', SHAPES.lantern));
            }
            last = z;
          }
        }
        scatter(w, 8, 0.7, (x, y, z, extra, pick) => {
          const [turn, far] = w.seen(x, z);
          if (w.get(x, y - 1, z) !== block('moss_block') || ceiling(x, z) - y < 14 || Math.hypot(x - hx, z - hz) < 13 || Math.abs(turn) < 11 && far < 62) return;
          trees.round(w, x, y, z, pick > 0.5 ? 'flowering_azalea' : 'azalea', 5 + extra, 'oak');
        });
        w.wall({ bricks: brickWall([['mossy_stone_bricks', 0.5], ['stone_bricks', 0.35], ['cracked_stone_bricks', 0.15]]), fence: 'oak_planks', lamp: block('lantern', SHAPES.lantern) });
      }
    }
  };

  /** Builds a scene, given by its name or as mapart-places.js makes it. */
  function buildScene(scene, view) {
    const place = typeof scene === 'string' ? scenes[scene] : scene;
    landSeed = place.seed || 0;
    try {
      const w = createWorld(view);
      w.lookout = view.lookout;
      w.side = view.side || 1;
      place.build(w);
      return w.finish();
    } finally {
      landSeed = 0;
    }
  }

  globalThis.mapartScenes = {
    WORLD, TALL, FLOOR, SHAPES, BLOCKS, TEXTURES, scenes, buildScene,
    // What mapart-places.js builds with
    kit: {
      SHAPES, FLOOR, TOP, HALF, scenes, END_SKY, STONE, GRASS, SAND, ROCK, FLOWERS,
      block, slab, stairs, hash, noise, fractal, smooth, clamp, tone, trees, scatter, sow, meadow,
      hipRoof, gableRoof, cone, mixed, brickWall, pool, roofOver, endLand, growChorus
    }
  };
})();
