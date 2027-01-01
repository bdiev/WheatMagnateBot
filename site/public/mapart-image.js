'use strict';

// Turns a picture into a flat carpet map art, and a map art into a .litematic
// file. Loaded only when somebody converts a picture.

(() => {
  const MAP = 128;
  const linear = Float32Array.from({ length: 256 }, (_, value) => {
    const share = value / 255;
    return share <= 0.04045 ? share / 12.92 : ((share + 0.055) / 1.055) ** 2.4;
  });

  // The same for values between bytes, 0 to 1 in 4096 steps, and the way back
  const STEPS = 4096;
  const opened = Float32Array.from({ length: STEPS + 1 }, (_, value) => {
    const share = value / STEPS;
    return share <= 0.04045 ? share / 12.92 : ((share + 0.055) / 1.055) ** 2.4;
  });
  const open = value => opened[value <= 0 ? 0 : value >= 1 ? STEPS : Math.round(value * STEPS)];
  const close = value => value <= 0.0031308 ? Math.max(0, value) * 12.92 : Math.min(1, 1.055 * value ** (1 / 2.4) - 0.055);

  /** OKLab from linear light: distances in it are close to how different two colours look. */
  function lab(lr, lg, lb) {
    const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
    const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
    const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
    return [
      0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
      1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
      0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s
    ];
  }
  function fromLab(light, a, b) {
    const l = (light + 0.3963377774 * a + 0.2158037573 * b) ** 3;
    const m = (light - 0.1055613458 * a - 0.0638541728 * b) ** 3;
    const s = (light - 0.0894841775 * a - 1.291485548 * b) ** 3;
    return [
      4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
      -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
      -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s
    ];
  }

  // A wrong hue is seen sooner than a wrong brightness: it counts twice
  const HUE = 2;
  const apart = (l, a, b, other) => (l - other[0]) ** 2 + HUE * ((a - other[1]) ** 2 + (b - other[2]) ** 2);

  /** The mean around every cell, over a square of 2 * reach + 1. */
  function blur(values, width, height, reach) {
    const pass = (source, long, lines, next, line) => {
      const result = new Float32Array(source.length);
      for (let number = 0; number < lines; number += 1) {
        const at = place => source[number * line + Math.max(0, Math.min(long - 1, place)) * next];
        let sum = 0;
        for (let place = -reach; place <= reach; place += 1) sum += at(place);
        for (let place = 0; place < long; place += 1) {
          result[number * line + place * next] = sum / (2 * reach + 1);
          sum += at(place + reach + 1) - at(place - reach);
        }
      }
      return result;
    };
    return pass(pass(values, width, height, 1, width), height, width, width, 1);
  }

  /**
   * Fits a picture to what carpets can show. The darkest of them is lighter than
   * the shadows of a picture, and the lightest is no white, so the brightness is
   * stretched between the two, dark pictures are lifted, and details made stronger.
   *   values   0 to 1, red, green and blue of every cell; changed in place
   */
  function fitTones(values, width, height, labs) {
    const count = width * height;
    const [light, a, b] = [0, 1, 2].map(() => new Float32Array(count));
    const histogram = new Uint32Array(1001);
    let known = 0;
    for (let index = 0; index < count; index += 1) {
      const own = lab(open(values[index * 3]), open(values[index * 3 + 1]), open(values[index * 3 + 2]));
      [light[index], a[index], b[index]] = own;
      histogram[Math.max(0, Math.min(1000, Math.round(own[0] * 1000)))] += 1;
      if (labs.some(other => apart(own[0], own[1], own[2], other) < 0.0001)) known += 1;
    }
    // Drawn in the colours of the carpets already
    if (known > count * 0.9) return;
    const share = part => {
      let seen = 0;
      for (let level = 0; level <= 1000; level += 1) {
        seen += histogram[level];
        if (seen >= count * part) return level / 1000;
      }
      return 1;
    };
    const lights = labs.map(own => own[0]);
    const [darkest, lightest] = [Math.min(...lights), Math.max(...lights)];
    // How dark the picture is: a bright one needs little of this
    const dark = Math.max(0, Math.min(1, (0.5 - share(0.5)) / 0.2));
    const low = Math.min(share(0.005 + 0.095 * dark), 0.22);
    const high = Math.max(share(0.999), 0.7);
    let mean = 0;
    for (let index = 0; index < count; index += 1) {
      light[index] = Math.max(0, Math.min(1, (light[index] - low) / (high - low)));
      mean += Math.log(light[index] + 0.05) / count;
    }
    const lift = 1 - dark * (1 - Math.max(0.62, Math.min(1, Math.log(0.37) / Math.min(-0.01, mean))));
    const around = blur(blur(light, width, height, 8), width, height, 8);
    const beside = blur(light, width, height, 1);
    for (let index = 0; index < count; index += 1) {
      const own = light[index];
      const strong = Math.max(0, Math.min(1, own + (own - around[index]) * (0.1 + 0.2 * dark) + (own - beside[index]) * 0.4));
      // The white carpet has no tint: a cream white would be strewn with yellow
      const tint = Math.hypot(a[index], b[index]);
      const pale = Math.max(0, Math.min(1, (strong - 0.85) / 0.12)) * Math.max(0, Math.min(1, (0.07 - tint) / 0.03));
      const vivid = (1.08 + 0.17 * dark) * (1 - 0.65 * pale);
      const color = fromLab(darkest + strong ** lift * (lightest - darkest), a[index] * vivid, b[index] * vivid);
      for (let part = 0; part < 3; part += 1) values[index * 3 + part] = close(color[part]);
    }
  }

  // ---------- The best carpets for a picture

  // Lightness and the two colour axes of OKLab, but straight in linear light: dots
  // next to each other add up in the eye like this, not in the values of a file
  const axes = [[1, 0, 0], [0, 1, 0], [0, 0, 1]].map(part => {
    const l = 0.4122214708 * part[0] + 0.5363325363 * part[1] + 0.0514459929 * part[2];
    const m = 0.2119034982 * part[0] + 0.6806995451 * part[1] + 0.1073969566 * part[2];
    const s = 0.0883024619 * part[0] + 0.2817188376 * part[1] + 0.6299787005 * part[2];
    return [
      0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
      1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
      0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s
    ];
  });
  const onAxis = (axis, r, g, b) => axes[0][axis] * r + axes[1][axis] * g + axes[2][axis] * b;

  /**
   * Every colour as the nearest one that carpets side by side can give, in linear
   * light: how far away that one is, on a grid of GRID + 1 steps of red, green and
   * blue, so nothing changes where the carpets reach. The hue counts most, so a
   * bright blue turns into a duller blue and not into purple.
   */
  const GRID = 32;
  let reachable = null;
  function reachableColors(colors) {
    const name = colors.join();
    if (reachable?.name === name) return reachable;
    const minus = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
    const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    // The outer sides of the body that the colours span
    const points = [];
    const sides = [];
    const PARTS = 16;
    for (let i = 0; i < colors.length; i += 1) for (let j = i + 1; j < colors.length; j += 1) for (let k = j + 1; k < colors.length; k += 1) {
      const [a, b] = [minus(colors[j], colors[i]), minus(colors[k], colors[i])];
      let normal = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
      const long = Math.hypot(...normal);
      if (long < 1e-7) continue;
      normal = normal.map(value => value / long);
      const heights = colors.map(color => dot(normal, minus(color, colors[i])));
      const [above, below] = [heights.some(height => height > 1e-7), heights.some(height => height < -1e-7)];
      // Inside the body, or all colours in one plane, as greys are
      if (above === below) continue;
      if (above) normal = normal.map(value => -value);
      sides.push([...normal, dot(normal, colors[i])]);
      for (let p = 0; p <= PARTS; p += 1) for (let q = 0; p + q <= PARTS; q += 1) {
        const color = [0, 1, 2].map(part => (colors[i][part] * p + colors[j][part] * q + colors[k][part] * (PARTS - p - q)) / PARTS);
        const own = lab(...color);
        points.push([...color, ...own, Math.hypot(own[1], own[2])]);
      }
    }
    const edge = GRID + 1;
    const table = new Float32Array(edge ** 3 * 3);
    for (let r = 0, at = 0; r < edge; r += 1) for (let g = 0; g < edge; g += 1) for (let b = 0; b < edge; b += 1, at += 3) {
      const asked = [open(r / GRID), open(g / GRID), open(b / GRID)];
      let color = asked;
      if (sides.some(side => dot(side, color) > side[3] + 1e-6)) {
        const [l, m, n] = lab(...color);
        const tint = Math.hypot(m, n);
        let least = Infinity;
        for (const point of points) {
          const hue = Math.max(0, point[6] * tint - point[4] * m - point[5] * n);
          const far = (point[3] - l) ** 2 + 0.6 * (point[6] - tint) ** 2 + 8 * hue;
          if (far < least) [least, color] = [far, point];
        }
      }
      for (let part = 0; part < 3; part += 1) table[at + part] = color[part] - asked[part];
    }
    reachable = { name, table, sides };
    return reachable;
  }

  // How far the eye mixes dots, in carpets: colours run together sooner than light and dark
  const MIX_LIGHT = 1;
  const MIX_TINT = 1.5;
  const MIX_REACH = 4;
  const MIX_WIDE = 2 * MIX_REACH + 1;
  // How much a carpet has to suit its own cell: keeps dots of odd colours out, and on edges lines whole
  const ALONE = 0.08;
  const ALONE_ON_EDGE = 0.3;
  const BEST_PASSES = 7;

  /**
   * Goes over a finished map art again and again and changes every carpet that
   * brings the whole closer to the picture as it is seen from some way off.
   *   cells    colour numbers, changed in place
   *   wanted   red, green and blue of every cell, 0 to 1
   */
  function improveCarpets(cells, wanted, width, height, palette, allowed) {
    const count = width * height;
    const lights = palette.map(color => color.map(value => linear[value]));
    const labs = lights.map(color => lab(...color));
    const spots = lights.map(color => [0, 1, 2].map(axis => onAxis(axis, ...color)));
    const { table, sides } = reachableColors(allowed.map(color => lights[color]));
    // The colour to reach in each cell, in OKLab, and how much an error is seen there
    const [light, tintA, tintB, weight, alone] = Array.from({ length: 5 }, () => new Float32Array(count));
    // The error around each cell, as the eye mixes it, on the three axes
    const errors = [0, 1, 2].map(() => new Float32Array(count));
    const edge = GRID + 1;
    const color = [0, 0, 0];
    for (let index = 0; index < count; index += 1) {
      // Between two steps of the table: a rounded colour would already count as an error
      for (let part = 0; part < 3; part += 1) {
        const place = Math.max(0, Math.min(STEPS, wanted[index * 3 + part] * STEPS));
        const step = Math.min(STEPS - 1, Math.floor(place));
        color[part] = opened[step] + (opened[step + 1] - opened[step]) * (place - step);
      }
      let outside = false;
      for (let at = 0; at < sides.length && !outside; at += 1) {
        const side = sides[at];
        outside = side[0] * color[0] + side[1] * color[1] + side[2] * color[2] > side[3] + 1e-5;
      }
      if (outside) {
        const red = Math.max(0, Math.min(GRID - 0.0001, wanted[index * 3] * GRID));
        const green = Math.max(0, Math.min(GRID - 0.0001, wanted[index * 3 + 1] * GRID));
        const blue = Math.max(0, Math.min(GRID - 0.0001, wanted[index * 3 + 2] * GRID));
        const x = red % 1;
        const y = green % 1;
        const z = blue % 1;
        const start = ((Math.floor(red) * edge + Math.floor(green)) * edge + Math.floor(blue)) * 3;
        const down = edge * 3;
        const over = edge * down;
        for (let part = 0, at = start; part < 3; part += 1, at += 1) color[part] += ((table[at] * (1 - z) + table[at + 3] * z) * (1 - y) + (table[at + down] * (1 - z) + table[at + down + 3] * z) * y) * (1 - x)
            + ((table[at + over] * (1 - z) + table[at + over + 3] * z) * (1 - y) + (table[at + over + down] * (1 - z) + table[at + over + down + 3] * z) * y) * x;
      }
      const goal = lab(color[0], color[1], color[2]);
      light[index] = goal[0];
      tintA[index] = goal[1];
      tintB[index] = goal[2];
      weight[index] = 1 / (9 * Math.max(0.15, light[index]) ** 4);
      const own = spots[cells[index]];
      for (let axis = 0; axis < 3; axis += 1) errors[axis][index] = own[axis] - onAxis(axis, color[0], color[1], color[2]);
    }
    for (let y = 0, index = 0; y < height; y += 1) for (let x = 0; x < width; x += 1, index += 1) {
      const across = Math.abs(light[x ? index - 1 : index] - light[x + 1 < width ? index + 1 : index]);
      const down = Math.abs(light[y ? index - width : index] - light[y + 1 < height ? index + width : index]);
      alone[index] = ALONE + ALONE_ON_EDGE * Math.max(0, Math.min(1, (Math.max(across, down) - 0.25) / 0.2));
    }
    // What one dot adds to the cells around it
    const mixing = wide => {
      const line = Array.from({ length: MIX_WIDE }, (_, at) => Math.exp(-((at - MIX_REACH) ** 2) / (4 * wide * wide)));
      const sum = line.reduce((a, b) => a + b);
      return line.map(value => value / sum);
    };
    const lines = [mixing(MIX_LIGHT), mixing(MIX_TINT)];
    const [lightMix, tintMix] = lines.map(line => Float32Array.from({ length: MIX_WIDE ** 2 }, (_, at) => line[Math.floor(at / MIX_WIDE)] * line[at % MIX_WIDE]));
    const passed = new Float32Array(count);
    errors.forEach((values, axis) => {
      const line = lines[axis ? 1 : 0];
      for (let y = 0, index = 0; y < height; y += 1) for (let x = 0; x < width; x += 1, index += 1) {
        let sum = 0;
        for (let at = Math.max(-MIX_REACH, -x); at <= MIX_REACH && x + at < width; at += 1) sum += values[index + at] * line[at + MIX_REACH];
        passed[index] = sum;
      }
      for (let y = 0, index = 0; y < height; y += 1) for (let x = 0; x < width; x += 1, index += 1) {
        let sum = 0;
        for (let at = Math.max(-MIX_REACH, -y); at <= MIX_REACH && y + at < height; at += 1) sum += passed[index + at * width] * line[at + MIX_REACH];
        values[index] = sum;
      }
    });
    const [errorL, errorA, errorB] = errors;
    const middle = (MIX_WIDE ** 2 - 1) / 2;
    const [ownLight, ownTint] = [lightMix[middle], tintMix[middle]];
    // From each carpet to each other one: the step on the three axes, and what it does to its own cell
    const size = palette.length;
    const [stepL, stepA, stepB, alike] = Array.from({ length: 4 }, () => new Float64Array(size * size));
    for (const from of allowed) for (const other of allowed) {
      const at = from * size + other;
      const [a, b, c] = [0, 1, 2].map(axis => spots[other][axis] - spots[from][axis]);
      [stepL[at], stepA[at], stepB[at]] = [a, b, c];
      alike[at] = a * a * ownLight + HUE * (b * b + c * c) * ownTint;
    }
    const numbers = Uint8Array.from(allowed);

    // Only cells near a change are looked at again
    let near = new Uint8Array(count).fill(1);
    for (let pass = 0; pass < BEST_PASSES; pass += 1) {
      const next = new Uint8Array(count);
      let changed = 0;
      // From another corner each time, so that the pattern does not lean
      for (let row = 0; row < height; row += 1) for (let column = 0; column < width; column += 1) {
        const x = pass & 1 ? width - 1 - column : column;
        const y = pass & 2 ? height - 1 - row : row;
        const index = y * width + x;
        if (!near[index]) continue;
        const before = cells[index];
        const l = light[index];
        const m = tintA[index];
        const n = tintB[index];
        const pullL = 2 * errorL[index];
        const pullA = 2 * HUE * errorA[index];
        const pullB = 2 * HUE * errorB[index];
        const seen = weight[index];
        const own = alone[index];
        const here = apart(l, m, n, labs[before]);
        let chosen = before;
        let least = -1e-7;
        for (let number = 0; number < numbers.length; number += 1) {
          const other = numbers[number];
          if (other === before) continue;
          const at = before * size + other;
          const gain = seen * (alike[at] + stepL[at] * pullL + stepA[at] * pullA + stepB[at] * pullB) + own * (apart(l, m, n, labs[other]) - here);
          if (gain < least) { least = gain; chosen = other; }
        }
        if (chosen === before) continue;
        cells[index] = chosen;
        changed += 1;
        const a = stepL[before * size + chosen];
        const b = stepA[before * size + chosen];
        const c = stepB[before * size + chosen];
        const left = Math.max(-MIX_REACH, -x);
        const right = Math.min(MIX_REACH, width - 1 - x);
        for (let v = Math.max(-MIX_REACH, -y); v <= MIX_REACH && y + v < height; v += 1) {
          const line = index + v * width;
          const from = (v + MIX_REACH) * MIX_WIDE + MIX_REACH;
          for (let u = left; u <= right; u += 1) {
            const at = line + u;
            errorL[at] += a * lightMix[from + u];
            errorA[at] += b * tintMix[from + u];
            errorB[at] += c * tintMix[from + u];
            next[at] = 1;
          }
        }
      }
      if (changed < count * 0.002) break;
      near = next;
    }
    return cells;
  }

  const BAYER = [0, 32, 8, 40, 2, 34, 10, 42, 48, 16, 56, 24, 50, 18, 58, 26, 12, 44, 4, 36, 14, 46, 6, 38, 60, 28, 52, 20, 62, 30, 54, 22,
    3, 35, 11, 43, 1, 33, 9, 41, 51, 19, 59, 27, 49, 17, 57, 25, 15, 47, 7, 39, 13, 45, 5, 37, 63, 31, 55, 23, 61, 29, 53, 21];
  /**
   * The colour number of every cell.
   *   pixels      RGBA, width by height, without transparency
   *   palette     [r, g, b] of every colour; allowed: the numbers that may be used
   *   dither      'none', 'smooth' (errors are passed on), 'pattern' (Bayer) or 'best'
   *               (smooth, then every carpet is looked at again)
   *   fit         whether brightness and colours are fitted to the carpets first
   *   grey        drops the colours first, keeping how bright they look
   *   brightness, contrast, saturation   -100 to 100
   */
  function matchCarpets(pixels, width, height, { palette, allowed, dither = 'smooth', fit = false, grey: colourless = false, brightness = 0, contrast = 0, saturation = 0 }) {
    const best = dither === 'best';
    if (best) dither = 'smooth';
    if (!allowed.length) throw new Error('Choose at least one carpet colour.');
    const labs = palette.map(color => lab(...color.map(value => linear[value])));
    const usable = allowed.map(color => [color, labs[color]]);
    const count = width * height;
    const values = new Float32Array(count * 3);
    for (let index = 0; index < count; index += 1) for (let part = 0; part < 3; part += 1) values[index * 3 + part] = pixels[index * 4 + part] / 255;
    if (colourless) {
      for (let at = 0; at < values.length; at += 3) {
        const [light] = lab(open(values[at]), open(values[at + 1]), open(values[at + 2]));
        values[at] = values[at + 1] = values[at + 2] = close(light ** 3);
      }
    }
    if (fit) fitTones(values, width, height, usable.map(([, own]) => own));
    const gain = contrast >= 0 ? 1 + contrast / 50 : 1 + contrast / 100;
    const vivid = saturation >= 0 ? 1 + saturation / 50 : 1 + saturation / 100;
    if (gain !== 1 || vivid !== 1 || brightness) {
      for (let at = 0; at < values.length; at += 3) {
        const grey = 0.299 * values[at] + 0.587 * values[at + 1] + 0.114 * values[at + 2];
        for (let part = 0; part < 3; part += 1) {
          const tuned = (grey + (values[at + part] - grey) * vivid - 0.5) * gain + 0.5 + brightness / 200;
          values[at + part] = Math.max(0, Math.min(1, tuned));
        }
      }
    }
    const cells = new Uint8Array(count);
    const wanted = values.slice();
    const spread = (index, r, g, b, share) => {
      values[index * 3] += r * share;
      values[index * 3 + 1] += g * share;
      values[index * 3 + 2] += b * share;
    };
    // How sharp the picture changes at a cell: 0 on plain areas, 1 on the edge of a letter
    const grey = (x, y) => {
      const at = (Math.max(0, Math.min(height - 1, y)) * width + Math.max(0, Math.min(width - 1, x))) * 3;
      return 0.299 * wanted[at] + 0.587 * wanted[at + 1] + 0.114 * wanted[at + 2];
    };
    const edge = (x, y) => Math.max(0, Math.min(1, (Math.max(Math.abs(grey(x - 1, y) - grey(x + 1, y)), Math.abs(grey(x, y - 1) - grey(x, y + 1))) - 0.3) / 0.2));
    const held = value => value < -0.1 ? -0.1 : value > 1.1 ? 1.1 : value;
    for (let y = 0; y < height; y += 1) {
      // Every other row runs backwards, so that the pattern does not lean
      const back = dither === 'smooth' && y % 2 === 1;
      const step = back ? -1 : 1;
      for (let number = 0; number < width; number += 1) {
        const x = back ? width - 1 - number : number;
        const index = y * width + x;
        const at = index * 3;
        const shift = dither === 'pattern' ? (BAYER[(y & 7) * 8 + (x & 7)] / 63 - 0.5) * 0.22 : 0;
        const [r, g, b] = [held(values[at] + shift), held(values[at + 1] + shift), held(values[at + 2] + shift)];
        const [l, m, n] = lab(open(r), open(g), open(b));
        // A carpet has to suit the cell itself too, not only the error passed on
        // to it: without that, dots of odd colours are strewn over the picture
        const own = dither === 'smooth' ? lab(open(wanted[at]), open(wanted[at + 1]), open(wanted[at + 2])) : null;
        // Edges stay whole lines instead of dashes
        const firm = own ? edge(x, y) : 0;
        let chosen = 0;
        let least = Infinity;
        let off = 0;
        for (const [color, other] of usable) {
          const alone = own ? apart(own[0], own[1], own[2], other) : 0;
          const far = apart(l, m, n, other) + (0.2 + 2 * firm) * alone;
          if (far < least) [chosen, least, off] = [color, far, alone];
        }
        cells[index] = chosen;
        if (!own) continue;
        // Where a carpet is nearly right, plain areas stay plain
        const share = Math.max(0, Math.min(1, (Math.sqrt(off) - 0.02) / 0.03)) * (1 - 0.8 * firm) / 16;
        if (!share) continue;
        const [er, eg, eb] = [r - palette[chosen][0] / 255, g - palette[chosen][1] / 255, b - palette[chosen][2] / 255];
        const ahead = x + step >= 0 && x + step < width;
        const behind = x - step >= 0 && x - step < width;
        if (ahead) spread(index + step, er, eg, eb, 7 * share);
        if (y + 1 < height) {
          if (behind) spread(index + width - step, er, eg, eb, 3 * share);
          spread(index + width, er, eg, eb, 5 * share);
          if (ahead) spread(index + width + step, er, eg, eb, share);
        }
      }
    }
    return best ? improveCarpets(cells, wanted, width, height, palette, allowed) : cells;
  }

  // ---------- Brightness, contrast and saturation that suit a picture

  const LOOKS = { brightness: [-30, -15, 0, 15, 30], contrast: [-20, 0, 20, 40], saturation: [-25, 0, 25, 50] };
  // Closer together than this, two looks are the same to the eye
  const LOOKS_APART = 0.018;

  /** Lightness and colours as they are seen from some way off, where dots run together. */
  function seenFromAfar(colorAt, count, width, height) {
    const parts = [0, 1, 2].map(() => new Float32Array(count));
    for (let index = 0; index < count; index += 1) {
      const color = colorAt(index);
      for (let part = 0; part < 3; part += 1) parts[part][index] = color[part];
    }
    const [r, g, b] = parts.map(values => blur(blur(values, width, height, 1), width, height, 1));
    for (let index = 0; index < count; index += 1) [r[index], g[index], b[index]] = lab(r[index], g[index], b[index]);
    return [r, g, b];
  }

  /**
   * Tries brightness, contrast and saturation on a small version of a picture and
   * gives up to four looks, the one closest to the picture first. Each differs
   * from the others to the eye; the sliders left alone are always among them.
   *   options   as for matchCarpets; its three sliders are not looked at
   * Each look: name, brightness, contrast, saturation, cells
   */
  function suggestLooks(pixels, width, height, options) {
    const { palette, allowed, grey = false } = options;
    if (!allowed.length) throw new Error('Choose at least one carpet colour.');
    const count = width * height;
    const lights = palette.map(color => color.map(value => linear[value]));
    const range = allowed.map(color => lab(...lights[color])[0]);
    const [darkest, lightest] = [Math.min(...range), Math.max(...range)];
    const goal = seenFromAfar(index => [0, 1, 2].map(part => linear[pixels[index * 4 + part]]), count, width, height);
    // No carpet is black or white: all that can be asked for is the same order of light and dark
    for (let index = 0; index < count; index += 1) {
      goal[0][index] = darkest + goal[0][index] * (lightest - darkest);
      if (grey) goal[1][index] = goal[2][index] = 0;
    }
    const wide = values => blur(values, width, height, 3);
    const middle = wide(goal[0]);
    const spread = wide(goal[0].map(value => value * value));
    const loss = seen => {
      const mean = wide(seen[0]);
      const own = wide(seen[0].map(value => value * value));
      const both = wide(seen[0].map((value, index) => value * goal[0][index]));
      let sum = 0;
      for (let index = 0; index < count; index += 1) {
        // Whether the shapes in the picture are still there, whatever the brightness
        const shape = (2 * (both[index] - mean[index] * middle[index]) + 0.0005)
          / (Math.max(0, own[index] - mean[index] ** 2) + Math.max(0, spread[index] - middle[index] ** 2) + 0.0005);
        sum += Math.abs(seen[0][index] - goal[0][index]) + Math.hypot(seen[1][index] - goal[1][index], seen[2][index] - goal[2][index]) + 0.15 * (1 - shape);
      }
      return sum / count;
    };
    const figures = seen => {
      const mean = seen[0].reduce((sum, value) => sum + value, 0) / count;
      return [
        mean,
        Math.sqrt(seen[0].reduce((sum, value) => sum + (value - mean) ** 2, 0) / count),
        seen[1].reduce((sum, value, index) => sum + Math.hypot(value, seen[2][index]), 0) / count
      ];
    };
    const plainLook = { brightness: 0, contrast: 0, saturation: 0 };
    // Drawn in the colours of the carpets already: nothing to tune
    let known = 0;
    for (let index = 0; index < count; index += 1) {
      if (allowed.some(color => palette[color].every((value, part) => Math.abs(value - pixels[index * 4 + part]) < 3))) known += 1;
    }
    if (known > count * 0.9) return [{ ...plainLook, name: 'Unchanged', cells: matchCarpets(pixels, width, height, { ...options, ...plainLook }) }];
    const looks = [];
    for (const brightness of LOOKS.brightness) for (const contrast of LOOKS.contrast) for (const saturation of grey ? [0] : LOOKS.saturation) {
      const look = { brightness, contrast, saturation };
      const cells = matchCarpets(pixels, width, height, { ...options, ...look, dither: options.dither === 'best' ? 'smooth' : options.dither });
      const seen = seenFromAfar(index => lights[cells[index]], count, width, height);
      looks.push({ ...look, seen, loss: loss(seen), figures: figures(seen) });
    }
    const plain = looks.find(look => !look.brightness && !look.contrast && !look.saturation);
    for (const look of looks) {
      // Named by what is seen to change most, not by the sliders: those work on each other
      const changes = look.figures.map((value, at) => (value - plain.figures[at]) / [1, 0.7, 0.5][at]);
      const most = changes.reduce((best, value, at) => Math.abs(value) > Math.abs(changes[best]) ? at : best, 0);
      look.name = look === plain ? 'Unchanged' : [['Darker', 'Lighter'], ['Softer', 'Bolder'], ['Calmer', 'Vivid']][most][changes[most] > 0 ? 1 : 0];
    }
    looks.sort((a, b) => a.loss - b.loss);
    const differ = (one, other) => {
      let sum = 0;
      for (let index = 0; index < count; index += 1) {
        sum += Math.hypot(one.seen[0][index] - other.seen[0][index], one.seen[1][index] - other.seen[1][index], one.seen[2][index] - other.seen[2][index]);
      }
      return sum / count;
    };
    // Hardly better than the sliders left alone is not better
    const chosen = differ(looks[0], plain) < LOOKS_APART ? [plain] : [looks[0], plain];
    for (const look of looks) {
      if (chosen.length === 4) break;
      if (chosen.every(other => other.name !== look.name && differ(other, look) >= LOOKS_APART)) chosen.push(look);
    }
    return chosen.map(({ name, brightness, contrast, saturation }) => ({
      name, brightness, contrast, saturation, cells: matchCarpets(pixels, width, height, { ...options, brightness, contrast, saturation })
    }));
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

  /**
   * The carpets as the eye sees them from afar: dots too small to tell apart
   * add up as light does. Returns RGBA pixels of the smaller size.
   */
  function drawFromAfar(cells, width, height, palette, wide, high) {
    const lights = palette.map(color => color.map(value => linear[value]));
    const sums = new Float32Array(wide * high * 4);
    for (let y = 0; y < height; y += 1) {
      const row = Math.floor(y * high / height) * wide;
      for (let x = 0; x < width; x += 1) {
        const light = lights[cells[y * width + x]];
        const at = (row + Math.floor(x * wide / width)) * 4;
        sums[at] += light[0];
        sums[at + 1] += light[1];
        sums[at + 2] += light[2];
        sums[at + 3] += 1;
      }
    }
    const pixels = new Uint8ClampedArray(sums.length);
    for (let at = 0; at < sums.length; at += 4) {
      for (let part = 0; part < 3; part += 1) pixels[at + part] = close(sums[at + part] / sums[at + 3]) * 255;
      pixels[at + 3] = 255;
    }
    return pixels;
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
    // Cells without a colour stay air
    const used = [...new Set(cells)].filter(color => names[color]).sort((a, b) => a - b);
    const palette = ['air', ...used.map(color => names[color])];
    const place = new Map(used.map((color, index) => [color, index + 1]));
    const bits = Math.max(2, Math.ceil(Math.log2(palette.length)));
    // Packed without gaps, so an entry may run over into the next long. Written
    // in halves of 32 bits, as numbers hold no 64
    const longs = Math.ceil(cells.length * bits / 64);
    const halves = new Uint32Array(longs * 2);
    for (let index = 0; index < cells.length; index += 1) {
      const state = place.get(cells[index]) || 0;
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
        RegionCount: nbt.int(1), TotalBlocks: nbt.int(cells.reduce((sum, color) => sum + (names[color] ? 1 : 0), 0)), TotalVolume: nbt.int(cells.length),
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

  /**
   * Writes text over the carpets: every letter in one carpet colour with hard edges, so it stays readable.
   *   font            CSS font family; it has to be loaded
   *   size            height of a line as a share of the map art's height; made smaller when the text would be too wide
   *   x, y            where the middle of the text is, 0 to 1
   *   color, outline  numbers of the carpets; outline -1 = none
   * Gives the new cells, the box around the text, and x and y as they were used: the text is kept on the map art.
   */
  function writeText(cells, width, height, { text, font, size = 0.25, x = 0.5, y = 0.5, color = 0, outline = -1 }) {
    const lines = text.replace(/\s+$/, '').split('\n').map(line => line.trim());
    if (!lines.some(Boolean)) return { cells, box: null, x, y };
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    context.textAlign = 'center';
    context.lineJoin = 'round';
    // What the letters really cover: the loops of a script font reach far out of their line
    const measure = pixels => {
      context.font = `${pixels}px ${font}`;
      const box = { left: Infinity, right: -Infinity, top: Infinity, bottom: -Infinity };
      lines.forEach((line, index) => {
        if (!line) return;
        const own = context.measureText(line);
        box.left = Math.min(box.left, -own.actualBoundingBoxLeft);
        box.right = Math.max(box.right, own.actualBoundingBoxRight);
        box.top = Math.min(box.top, index * pixels - own.actualBoundingBoxAscent);
        box.bottom = Math.max(box.bottom, index * pixels + own.actualBoundingBoxDescent);
      });
      return box;
    };
    let pixels = Math.max(4, size * height);
    let box = measure(pixels);
    const share = Math.min(1, width * 0.96 / (box.right - box.left), height * 0.96 / (box.bottom - box.top));
    if (share < 1) box = measure(pixels *= share);
    const edge = outline < 0 ? 0 : Math.max(1, pixels / 24);
    const inside = (at, long, all) => Math.max(long / 2 / all, Math.min(1 - long / 2 / all, at));
    x = inside(x, Math.min(width, box.right - box.left + edge * 2), width);
    y = inside(y, Math.min(height, box.bottom - box.top + edge * 2), height);
    const left = Math.round(x * width - (box.left + box.right) / 2);
    const top = Math.round(y * height - (box.top + box.bottom) / 2);
    const written = cells.slice();
    const lay = (carpet, draw) => {
      context.clearRect(0, 0, width, height);
      lines.forEach((line, index) => draw(line, left, top + index * pixels));
      const { data } = context.getImageData(0, 0, width, height);
      for (let index = 0; index < written.length; index += 1) if (data[index * 4 + 3] >= 110) written[index] = carpet;
    };
    if (edge) {
      context.lineWidth = edge * 2;
      lay(outline, (...at) => { context.strokeText(...at); context.fillText(...at); });
    }
    lay(color, (...at) => context.fillText(...at));
    return { cells: written, x, y, box: { left: left + box.left - edge, right: left + box.right + edge, top: top + box.top - edge, bottom: top + box.bottom + edge } };
  }

  /**
   * The sizes in maps that suit the shape of a picture best: one each for a small
   * to a huge map art. lost is the share of the picture that has to be cut off;
   * best marks the smallest one that loses next to nothing.
   */
  function suggestSizes(width, height, { most = 400, side = 100 } = {}) {
    const ratio = width / height;
    const sizes = [];
    let above = 0;
    for (const limit of [4, 12, 36, 100, 200, most]) {
      let own = null;
      for (let count = above + 1; count <= limit; count += 1) {
        for (let wide = 1; wide <= Math.min(count, side); wide += 1) {
          const high = count / wide;
          if (!Number.isInteger(high) || high > side) continue;
          const lost = 1 - Math.min(ratio * high / wide, wide / high / ratio);
          // More maps have to be worth it
          if (!own || lost < own.lost - 0.005) own = { wide, high, lost };
        }
      }
      // Larger, and yet a worse fit by far: of no use to anybody
      if (own && !sizes.some(size => size.lost < own.lost - 0.03)) sizes.push(own);
      above = limit;
    }
    const best = sizes.find(size => size.lost <= 0.03) || sizes.reduce((a, b) => b.lost < a.lost ? b : a);
    return sizes.map(size => ({ ...size, best: size === best }));
  }

  globalThis.mapartImage = { MAP, buildLitematic, litematicFile, drawFromAfar, matchCarpets, samplePicture, suggestLooks, suggestSizes, writeText };

  // The same file as a worker: works beside the page, which stays usable
  if (typeof importScripts === 'function') {
    globalThis.onmessage = ({ data: { pixels, width, height, options, looks } }) => {
      try {
        if (looks) return postMessage({ looks: suggestLooks(pixels, width, height, options) });
        const cells = matchCarpets(pixels, width, height, options);
        postMessage({ cells }, [cells.buffer]);
      } catch (error) {
        postMessage({ error: error.message });
      }
    };
  }
})();
