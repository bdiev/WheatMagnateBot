'use strict';

// Draws a finished map art as it would hang in the game: item frames on a wall
// an arm's length away, a blocky coast at sunset behind it. The scene is traced
// in a WebGL2 shader; nothing in it is taken from the game's own files.

(() => {
  const WORLD = 512;
  const SEA = -15;
  const WIDTH = 2560;
  const HEIGHT = 1440;
  const FOV = Math.tan(27 * Math.PI / 180);
  const STRIP = 96;

  // ---------- The coast: a column map of ground, leaves and what they are made of

  const hash = (x, z, seed = 0) => {
    let value = Math.imul(x | 0, 374761393) + Math.imul(z | 0, 668265263) + Math.imul(seed | 0, 1274126177);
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

  const GRASS = 0;
  const SAND = 1;
  const STONE = 2;
  const SNOW = 3;
  const OAK = 0;
  const SPRUCE = 4;
  const CHERRY = 8;

  /** Four bytes a column: ground top, lowest and highest leaf (0 for none), materials. */
  function buildCoast(width, sun) {
    const data = new Uint8Array(WORLD * WORLD * 4);
    const top = new Int16Array(WORLD * WORLD);
    const at = (x, z) => (z + WORLD / 2) * WORLD + x + WORLD / 2;
    const half = WORLD / 2;
    const toSun = Math.atan2(sun[0], -sun[2]);
    for (let z = -half; z < half; z += 1) {
      for (let x = -half; x < half; x += 1) {
        const far = Math.hypot(x, z);
        // The sea lies open towards the sun, the land rises to both sides
        let turn = Math.atan2(x, -z) - toSun;
        if (turn > Math.PI) turn -= 2 * Math.PI;
        if (turn < -Math.PI) turn += 2 * Math.PI;
        const aside = clamp((Math.abs(turn + 0.05) - 0.2) / 0.5);
        const rough = fractal(x / 46, z / 46, 11);
        const hills = SEA - 7 + aside * (6 + 62 * Math.pow(fractal(x / 88 + 7, z / 88, 31), 1.7) * clamp((far - 30) / 130)) + rough * 13;
        const home = clamp(1 - (Math.hypot(x / (width / 2 + 9), (z - 3) / 11) - 1) / 1.1 - rough * 0.35);
        let height = Math.round(hills + (0 - hills) * smooth(home));
        if (home > 0.9) height = 0;
        top[at(x, z)] = Math.max(-40, Math.min(90, height));
      }
    }
    for (let z = -half; z < half; z += 1) {
      for (let x = -half; x < half; x += 1) {
        const height = top[at(x, z)];
        const steep = Math.abs(height - (top[at(Math.min(half - 1, x + 2), z)] ?? height)) + Math.abs(height - (top[at(x, Math.min(half - 1, z + 2))] ?? height));
        const ground = height <= SEA + 1 ? SAND : height > 26 + hash(x, z, 5) * 4 ? SNOW : steep > 5 ? STONE : GRASS;
        data.set([height + 60, 0, 0, ground], at(x, z) * 4);
      }
    }
    const leaf = (x, z, low, high, kind) => {
      if (Math.max(Math.abs(x), Math.abs(z)) >= half) return;
      const index = at(x, z) * 4;
      if (low + 60 < 1 || high + 60 > 254) return;
      data[index + 1] = data[index + 1] ? Math.min(data[index + 1], low + 60) : low + 60;
      data[index + 2] = Math.max(data[index + 2], high + 60);
      data[index + 3] = (data[index + 3] & 3) | kind | (data[index + 3] & 16);
    };
    for (let cz = -half / 6 + 1; cz < half / 6 - 1; cz += 1) {
      for (let cx = -half / 6 + 1; cx < half / 6 - 1; cx += 1) {
        const x = Math.floor(cx) * 6 + Math.floor(hash(cx, cz, 1) * 5);
        const z = Math.floor(cz) * 6 + Math.floor(hash(cx, cz, 2) * 5);
        const height = top[at(x, z)];
        if ((data[at(x, z) * 4 + 3] & 3) !== GRASS || height < SEA + 3) continue;
        // Nothing that hides the view right behind the wall
        if (Math.hypot(x, z) < width / 2 + 26) continue;
        if (hash(cx, cz, 3) > 0.25 + 0.75 * noise(x / 40, z / 40, 71)) continue;
        const kind = noise(x / 60, z / 60, 91) > 0.62 ? CHERRY : height > 8 || hash(cx, cz, 4) > 0.75 ? SPRUCE : OAK;
        const trunk = (kind === SPRUCE ? 3 : 4) + Math.floor(hash(cx, cz, 6) * 2);
        const reach = kind === CHERRY ? 3 : 2;
        for (let dz = -reach; dz <= reach; dz += 1) {
          for (let dx = -reach; dx <= reach; dx += 1) {
            const off = Math.abs(dx) + Math.abs(dz);
            if (Math.abs(dx) === reach && Math.abs(dz) === reach && hash(x + dx, z + dz, 7) > 0.15) continue;
            const high = kind === SPRUCE ? height + trunk + 6 - off * 2 : height + trunk + (off <= 1 ? 3 : off <= 3 ? 2 : 1);
            const low = kind === SPRUCE ? height + 2 + (off > 2 ? 0 : 1) : height + trunk - (off > 3 ? 0 : 1);
            if (high > low) leaf(x + dx, z + dz, low, high, kind);
          }
        }
        data[at(x, z) * 4 + 3] |= 16;
      }
    }
    return data;
  }

  // ---------- The shader

  const VERTEX = `#version 300 es
  in vec2 corner; void main() { gl_Position = vec4(corner, 0.0, 1.0); }`;

  const FRAGMENT = `#version 300 es
  precision highp float;
  precision highp int;
  uniform vec2 size;
  uniform float fov;
  uniform vec3 camera;
  uniform mat3 view;
  uniform vec3 sun;
  uniform vec2 maps;      // the picture in blocks
  uniform float base;     // its lower edge
  uniform float texels;   // of the picture for one block
  uniform highp usampler2D coast;
  uniform sampler2D art;
  out vec4 result;

  const float SEA = ${SEA.toFixed(1)} + 0.88;
  const int HALF = ${WORLD / 2};
  const float FAR = 1e9;

  float hash(vec3 p) {
    p = fract(p * vec3(0.1031, 0.1130, 0.0973));
    p += dot(p, p.yzx + 33.33);
    return fract((p.x + p.y) * p.z);
  }
  float valueNoise(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(vec3(i, 1.0)), hash(vec3(i + vec2(1, 0), 1.0)), f.x),
      mix(hash(vec3(i + vec2(0, 1), 1.0)), hash(vec3(i + vec2(1, 1), 1.0)), f.x), f.y);
  }

  // ---------- Sky

  vec3 skyColor(vec3 d) {
    float up = max(d.y, 0.0);
    float near = max(dot(normalize(d.xz), normalize(sun.xz)), 0.0);
    float side = near * near;
    vec3 horizon = mix(vec3(0.40, 0.27, 0.40), vec3(1.05, 0.40, 0.13), side);
    vec3 middle = mix(vec3(0.17, 0.19, 0.42), vec3(0.62, 0.25, 0.30), side);
    vec3 zenith = vec3(0.022, 0.065, 0.22);
    vec3 c = mix(horizon, middle, smoothstep(0.0, 0.20, up));
    c = mix(c, zenith, smoothstep(0.10, 0.62, up));
    float s = max(dot(d, sun), 0.0);
    c += vec3(1.0, 0.38, 0.09) * pow(s, 18.0) * 0.38 + vec3(1.7, 0.80, 0.26) * pow(s, 220.0) * 0.8;
    return c;
  }

  #define CLOUD(c) (valueNoise((c) * vec2(0.24, 0.40)) * 0.72 + hash(vec3(c, 5.0)) * 0.30 > 0.60)
  vec4 clouds(vec3 o, vec3 d) {
    // Flat boxes high above, lit from below by the low sun, with a bright rim
    const float WIDE = 13.0, LOW = 92.0, THICK = 5.0;
    if (d.y < 0.012) return vec4(0);
    float t = (LOW - o.y) / d.y, last = (LOW + THICK - o.y) / d.y;
    if (t > 2400.0) return vec4(0);
    vec2 q = d.xz / WIDE + 1e-6, p = (o.xz + d.xz * t) / WIDE + vec2(3.7, 9.2);
    vec2 cell = floor(p), inv = 1.0 / abs(q), dir = sign(q);
    vec2 next = t + (dir * (cell - p) + dir * 0.5 + 0.5) * inv;
    float s = max(dot(normalize(d.xz), normalize(sun.xz)), 0.0);
    s *= s;
    vec3 body = mix(vec3(0.17, 0.15, 0.29), vec3(0.62, 0.22, 0.20), s);
    vec3 edge = mix(vec3(0.70, 0.40, 0.46), vec3(1.9, 0.95, 0.42), s);
    vec2 n = vec2(0);
    for (int i = 0; i < 12 && t < last; i++) {
      if (CLOUD(cell)) {
        vec3 color;
        if (n == vec2(0)) {
          vec2 f = fract((o.xz + d.xz * t) / WIDE + vec2(3.7, 9.2));
          float rim = 1.0;
          if (!CLOUD(cell + vec2(1, 0))) rim = min(rim, 1.0 - f.x);
          if (!CLOUD(cell - vec2(1, 0))) rim = min(rim, f.x);
          if (!CLOUD(cell + vec2(0, 1))) rim = min(rim, 1.0 - f.y);
          if (!CLOUD(cell - vec2(0, 1))) rim = min(rim, f.y);
          color = mix(edge, body, smoothstep(0.03, 0.30, rim));
        } else color = mix(body, edge, 0.35 + 0.65 * max(dot(n, normalize(sun.xz)), 0.0) + 0.25 * s);
        return vec4(color, 0.88 * exp(-t / 1100.0));
      }
      if (next.x < next.y) { t = next.x; next.x += inv.x; cell.x += dir.x; n = vec2(-dir.x, 0); }
      else { t = next.y; next.y += inv.y; cell.y += dir.y; n = vec2(0, -dir.y); }
    }
    return vec4(0);
  }

  vec3 heaven(vec3 o, vec3 d) {
    vec3 c = skyColor(d);
    // The sun is a square, as it should be
    vec3 right = normalize(cross(sun, vec3(0, 1, 0)));
    vec3 above = cross(right, sun);
    vec2 q = abs(vec2(dot(d, right), dot(d, above))) / max(dot(d, sun), 0.001);
    float disc = dot(d, sun) > 0.0 ? 1.0 - smoothstep(0.036, 0.0385, max(q.x, q.y)) : 0.0;
    c = mix(c, vec3(7.0, 4.4, 1.9), disc);
    if (d.y > 0.18) {
      vec2 p = d.xz / d.y * 60.0;
      float star = step(0.9965, hash(vec3(floor(p), 9.0)));
      vec2 f = abs(fract(p) - 0.5);
      c += vec3(0.75, 0.82, 1.0) * star * step(max(f.x, f.y), 0.22) * smoothstep(0.28, 0.6, d.y) * 0.8;
    }
    vec4 cloud = clouds(o, d);
    return mix(c, cloud.rgb, cloud.a);
  }

  // ---------- The coast

  uvec4 column(ivec2 p) {
    p += HALF;
    if (p.x < 0 || p.y < 0 || p.x >= HALF * 2 || p.y >= HALF * 2) return uvec4(0);
    return texelFetch(coast, p, 0);
  }

  struct Hit { float t; vec3 n; int kind; };
  // kinds: 0 none, 1 grass, 2 sand, 3 stone, 4 snow, 5-7 leaves, 8 trunk

  Hit traceCoast(vec3 o, vec3 d, int steps) {
    ivec2 cell = ivec2(floor(o.xz));
    vec2 inv = 1.0 / (abs(d.xz) + 1e-7);
    ivec2 dir = ivec2(d.x >= 0.0 ? 1 : -1, d.z >= 0.0 ? 1 : -1);
    vec2 next = vec2(d.x >= 0.0 ? 1.0 - fract(o.x) : fract(o.x), d.z >= 0.0 ? 1.0 - fract(o.z) : fract(o.z)) * inv;
    float t = 0.0;
    vec3 n = vec3(0, 1, 0);
    for (int i = 0; i < steps; i++) {
      float out_ = min(next.x, next.y);
      uvec4 c = column(cell);
      if (c.x > 0u) {
        float top = float(c.x) - 60.0;
        float y0 = o.y + d.y * t, y1 = o.y + d.y * out_;
        int ground = int(c.w & 3u) + 1;
        float best = FAR; vec3 bn = n; int kind = 0;
        if (y0 < top && t > 0.0) { best = t; kind = ground; }
        else if (min(y0, y1) < top && d.y < 0.0) { best = (top - o.y) / d.y; bn = vec3(0, 1, 0); kind = ground; }
        if (c.y > 0u) {
          float low = float(c.y) - 60.0, high = float(c.z) - 60.0;
          float ta = (low - o.y) / d.y, tb = (high - o.y) / d.y;
          float enter = max(t, min(ta, tb)), leave = min(out_, max(ta, tb));
          if (enter < leave && enter < best && enter > 0.0) {
            best = enter;
            bn = enter > t ? vec3(0, -sign(d.y), 0) : n;
            kind = 5 + int((c.w >> 2) & 3u);
          }
          if ((c.w & 16u) != 0u) {
            vec2 mid = vec2(cell) + 0.5;
            if (y0 < low && y0 > top && t > 0.0 && t < best) { best = t; bn = n; kind = 8; }
          }
        }
        if (kind > 0) return Hit(best, bn, kind);
      }
      if (next.x < next.y) { t = next.x; next.x += inv.x; cell.x += dir.x; n = vec3(-dir.x, 0, 0); }
      else { t = next.y; next.y += inv.y; cell.y += dir.y; n = vec3(0, 0, -dir.y); }
      if (max(abs(cell.x), abs(cell.y)) > HALF || (d.y > 0.0 && o.y + d.y * t > 100.0)) break;
    }
    return Hit(FAR, n, 0);
  }

  vec3 texelOf(vec3 p, vec3 n) {
    // The 16x16 texel of a face, and the block it is on
    vec2 uv = abs(n.x) > 0.5 ? p.zy : abs(n.y) > 0.5 ? p.xz : p.xy;
    return vec3(floor(fract(uv) * 16.0), hash(floor(p - n * 0.01) + n * 7.0));
  }

  vec3 coastAlbedo(vec3 p, vec3 n, int kind, float t) {
    vec3 x = texelOf(p, n);
    float grain = hash(vec3(x.xy, x.z * 91.0));
    float detail = exp(-t / 90.0);
    grain = mix(0.5, grain, detail);
    vec3 block = floor(p - n * 0.01);
    float patchy = valueNoise(block.xz / 9.0);
    if (kind == 1) {
      vec3 green = mix(vec3(0.17, 0.30, 0.08), vec3(0.28, 0.36, 0.10), patchy);
      vec3 dirt = vec3(0.27, 0.17, 0.10);
      float fringe = 12.0 + floor(hash(vec3(x.x, x.z * 31.0, 3.0)) * 3.0);
      vec3 c = n.y > 0.5 || x.y >= fringe && n.y == 0.0 && fract(p.y) * 16.0 >= fringe ? green : dirt;
      return c * (0.70 + 0.6 * grain);
    }
    if (kind == 2) return vec3(0.62, 0.52, 0.34) * (0.85 + 0.3 * grain);
    if (kind == 3) return vec3(0.27, 0.265, 0.27) * (0.72 + 0.55 * mix(0.5, hash(vec3(floor(x.x / 3.0), x.y, x.z * 17.0)), detail));
    if (kind == 4) return vec3(0.80, 0.82, 0.88) * (0.92 + 0.12 * grain);
    if (kind == 8) return vec3(0.19, 0.13, 0.08) * (0.65 + 0.7 * hash(vec3(x.x, 1.0, x.z)));
    vec3 leaf = kind == 5 ? vec3(0.15, 0.27, 0.06) : kind == 6 ? vec3(0.07, 0.16, 0.09) : vec3(0.72, 0.38, 0.50);
    return leaf * (0.45 + 1.05 * grain) * (0.8 + 0.4 * hash(block));
  }

  const vec3 SUNLIGHT = vec3(3.4, 1.55, 0.62);

  vec3 haze(vec3 c, vec3 d, float t) {
    vec3 air = skyColor(normalize(vec3(d.x, max(d.y, 0.015), d.z)));
    return mix(c, air, 1.0 - exp(-pow(max(t - 14.0, 0.0) / 330.0, 1.25)));
  }

  vec3 shadeCoast(vec3 o, vec3 d, Hit h, bool shadows) {
    vec3 p = o + d * h.t;
    vec3 albedo = coastAlbedo(p, h.n, h.kind, h.t);
    float facing = max(dot(h.n, sun), 0.0);
    // Leaves let the light behind them through
    bool leaf = h.kind >= 5 && h.kind <= 7;
    float through = leaf ? 0.32 : 0.0;
    float lit = 1.0;
    if (shadows && (facing > 0.0 || leaf)) lit = traceCoast(p + h.n * 0.02 + sun * 0.02, sun, 90).kind > 0 ? 0.0 : 1.0;
    vec3 ambient = mix(vec3(0.26, 0.24, 0.32), vec3(0.42, 0.44, 0.66), h.n.y * 0.5 + 0.5);
    vec3 light = ambient + SUNLIGHT * lit * (facing * 1.5 + through) + vec3(0.32, 0.16, 0.08) * max(dot(h.n, normalize(vec3(sun.x, 0, sun.z))), 0.0);
    return haze(albedo * light, d, h.t);
  }

  vec3 outside(vec3 o, vec3 d) {
    Hit h = traceCoast(o, d, 620);
    float sea = d.y < 0.0 ? (SEA - o.y) / d.y : FAR;
    if (sea < h.t) {
      vec3 p = o + d * sea;
      // Shader water: long soft waves, finer near by
      float calm = exp(-sea / 260.0);
      vec2 w = p.xz;
      vec2 e = vec2(0.35, 0.0);
      #define WAVE(q) (valueNoise((q) * vec2(0.23, 0.42)) * 0.62 + valueNoise((q) * vec2(0.75, 1.1) + 7.0) * 0.26 + valueNoise((q) * 2.4) * 0.12)
      float c0 = WAVE(w);
      vec3 n = normalize(vec3((c0 - WAVE(w + e.xy)) * 0.55, 1.0, (c0 - WAVE(w + e.yx)) * 0.55) * vec3(0.35 + calm, 1.0, 0.35 + calm));
      vec3 r = reflect(d, n);
      r.y = abs(r.y) + 0.004;
      r = normalize(r);
      Hit m = traceCoast(p + vec3(0, 0.02, 0), r, 170);
      vec3 mirror = m.kind > 0 ? shadeCoast(p, r, m, false) : skyColor(r);
      if (m.kind == 0) {
        vec4 cl = clouds(p, r);
        mirror = mix(mirror, cl.rgb, cl.a);
        mirror += vec3(5.5, 2.7, 1.0) * pow(max(dot(r, sun), 0.0), 520.0) * 1.7;
      }
      float fresnel = 0.05 + 0.95 * pow(1.0 - max(dot(-d, n), 0.0), 4.0);
      vec3 deep = vec3(0.025, 0.10, 0.14);
      return haze(mix(deep, mirror, fresnel), d, sea * 0.75);
    }
    if (h.kind > 0) return shadeCoast(o, d, h, true);
    return heaven(o, d);
  }

  // ---------- The wall

  float box(vec3 o, vec3 d, vec3 low, vec3 high, out vec3 n) {
    vec3 a = (low - o) / d, b = (high - o) / d;
    vec3 near = min(a, b), far = max(a, b);
    float t = max(max(near.x, near.y), near.z);
    n = -sign(d) * step(near.yzx, near.xyz) * step(near.zxy, near.xyz);
    return t > 0.0 && t < min(min(far.x, far.y), far.z) ? t : FAR;
  }

  vec3 planks(vec2 uv, float seed, vec3 tone) {
    vec2 x = floor(uv * 16.0);
    float board = floor(x.y / 4.0);
    float line = mod(x.y, 4.0) < 0.5 ? 0.62 : 1.0;
    float cut = mod(x.x + hash(vec3(board, seed, 2.0)) * 16.0, 16.0) < 1.0 ? 0.68 : 1.0;
    float grain = 0.82 + 0.34 * hash(vec3(floor(x.x / 3.0 + hash(vec3(x.y, seed, 1.0)) * 5.0), x.y, seed));
    return tone * grain * line * cut * (0.9 + 0.2 * hash(vec3(board, floor(uv.x), seed)));
  }

  vec3 bricks(vec2 uv) {
    vec2 x = floor(uv * 16.0);
    float row = floor(x.y / 8.0);
    float shift = mod(row, 2.0) * 8.0;
    vec2 at = vec2(mod(x.x + shift, 16.0), mod(x.y, 8.0));
    float joint = at.y < 1.0 || at.x < 1.0 ? 0.48 : 1.0;
    float light = at.y > 6.5 || at.x < 2.0 && at.x > 0.5 ? 1.16 : 1.0;
    float grain = 0.80 + 0.36 * hash(vec3(x, 4.0));
    float stone = 0.86 + 0.28 * hash(vec3(floor((x.x + shift) / 16.0), row, 8.0));
    return vec3(0.40, 0.385, 0.385) * joint * light * grain * stone;
  }

  vec3 lampAt(int i) {
    // A lantern hangs under each end of the beam
    float x = i == 0 ? -0.52 : maps.x + 0.52;
    return vec3(x, base + maps.y - 0.36, -0.30);
  }

  vec3 lamplight(vec3 p, vec3 n) {
    vec3 sum = vec3(0);
    for (int i = 0; i < 2; i++) {
      vec3 to = lampAt(i) - p;
      float far = length(to);
      sum += vec3(1.25, 0.62, 0.23) * (0.35 + 0.65 * max(dot(n, to / far), 0.0)) / (0.42 + far * far * 0.75);
    }
    return sum;
  }

  vec3 lens(vec3 c) {
    c *= 0.92;
    return clamp((c * (2.51 * c + 0.03)) / (c * (2.43 * c + 0.59) + 0.14), 0.0, 1.0);
  }

  vec3 render(vec3 o, vec3 d) {
    float best = FAR; vec3 bn = vec3(0); int part = 0; vec3 n; float t;
    float top = base + maps.y;
    #define PART(id, low, high) t = box(o, d, low, high, n); if (t < best) { best = t; bn = n; part = id; }
    PART(1, vec3(0.0, 0.0, -1.0), vec3(maps.x, top, 0.0))
    PART(2, vec3(-0.1875, 0.0, -0.75), vec3(0.0, top, -0.25))
    PART(2, vec3(maps.x, 0.0, -0.75), vec3(maps.x + 0.1875, top, -0.25))
    PART(3, vec3(-0.8125, top, -1.0625), vec3(maps.x + 0.8125, top + 0.1875, 0.1875))
    PART(4, vec3(0.0, base, 0.0), vec3(maps.x, top, 0.0625))
    PART(5, vec3(-3.0, -0.5, -1.0), vec3(maps.x + 3.0, 0.004, 14.0))
    for (int i = 0; i < 2; i++) {
      vec3 l = lampAt(i);
      PART(6, l - vec3(0.15, 0.18, 0.15), l + vec3(0.15, 0.17, 0.15))
      PART(7, l + vec3(-0.10, 0.17, -0.10), l + vec3(0.10, 0.235, 0.10))
      PART(7, l + vec3(-0.025, 0.235, -0.025), l + vec3(0.025, 0.36, 0.025))
    }
    vec3 c;
    Hit near = traceCoast(o, d, 48);
    if (part == 0 || near.t < best) {
      c = outside(o, d);
      part = 0;
    } else {
      vec3 p = o + d * best;
      vec2 uv = abs(bn.x) > 0.5 ? p.zy : abs(bn.y) > 0.5 ? p.xz : p.xy;
      vec3 ambient = mix(vec3(0.30, 0.27, 0.33), vec3(0.50, 0.47, 0.60), bn.y * 0.5 + 0.5);
      float lit = max(dot(bn, sun), 0.0);
      if (lit > 0.0 && part != 5) lit *= traceCoast(p + bn * 0.02, sun, 60).kind > 0 ? 0.0 : 1.0;
      if (part == 5) {
        // The wall throws a long shadow towards the camera
        vec3 m;
        if (box(p + vec3(0, 0.01, 0), sun, vec3(0.0, 0.0, -1.0), vec3(maps.x, top + 0.2, 0.0), m) < FAR) lit = 0.0;
        else lit *= 2.4;
      }
      vec3 light = ambient + SUNLIGHT * lit + lamplight(p, bn);
      if (part == 4 && bn.z > 0.5) {
        vec2 q = vec2(p.x / maps.x, 1.0 - (p.y - base) / maps.y);
        vec3 picture = textureLod(art, q, max(0.0, log2(texels * best * 2.0 * fov / size.y))).rgb;
        // Kept close to its true colours: the lamps only warm it
        vec3 glow = lamplight(p, bn);
        vec3 tint = min(vec3(0.97, 0.94, 0.93) + glow * vec3(0.16, 0.13, 0.10), vec3(1.12));
        vec2 edge = min(vec2(p.x, p.y - base), maps - vec2(p.x, p.y - base));
        tint *= 0.90 + 0.10 * smoothstep(0.0, 0.10, min(edge.x, edge.y));
        return min(picture * tint, 1.0);
      }
      vec3 albedo;
      if (part == 1) albedo = bricks(uv);
      else if (part == 2) {
        vec2 x = floor(uv * 16.0);
        albedo = vec3(0.21, 0.145, 0.09) * (0.60 + 0.75 * hash(vec3(x.x, floor(x.y / 5.0 + hash(vec3(x.x, 0.0, 5.0)) * 4.0), 6.0)));
      } else if (part == 3) albedo = planks(uv, 3.0, vec3(0.235, 0.155, 0.09));
      else if (part == 4) albedo = vec3(0.42, 0.29, 0.16);
      else if (part == 5) albedo = planks(uv.yx, 5.0, vec3(0.34, 0.235, 0.135));
      else if (part == 7) albedo = vec3(0.10, 0.11, 0.14);
      else {
        vec3 l = p - lampAt(p.x < maps.x * 0.5 ? 0 : 1);
        vec2 q = abs(bn.x) > 0.5 ? l.zy : l.xy;
        bool cage = abs(q.x) > 0.115 || q.y > 0.13 || q.y < -0.14 || abs(bn.y) > 0.5;
        if (!cage) return lens(vec3(3.0, 1.35, 0.36) * (0.7 + 0.5 * hash(vec3(floor(q * 20.0), 2.0)) + 1.6 * exp(-dot(q, q) * 90.0)));
        albedo = vec3(0.12, 0.13, 0.17);
      }
      // Corners are darker
      float shade = 1.0;
      if (part == 5) shade *= 0.45 + 0.55 * smoothstep(0.0, 0.9, p.z);
      if (bn.z > 0.5 && part < 3) shade *= (0.55 + 0.45 * smoothstep(0.0, 0.7, p.y)) * (0.45 + 0.55 * smoothstep(0.0, 0.55, top - p.y));
      if (part == 1) {
        vec2 off = max(max(vec2(0.0, base) - p.xy, p.xy - vec2(maps.x, top)), 0.0);
        shade *= 0.62 + 0.38 * smoothstep(0.0, 0.16, length(off));
      }
      c = albedo * light * shade;
    }
    // Light spilling over the lens, less in front of the wall
    float s = max(dot(d, sun), 0.0);
    float spill = part == 0 ? 1.0 : 0.30;
    c += vec3(1.0, 0.42, 0.13) * (pow(s, 90.0) * 0.40 + pow(s, 12.0) * 0.05) * spill;
    for (int i = 0; i < 2; i++) {
      vec3 to = lampAt(i) - o;
      float along = dot(to, d);
      if (best < along - 0.5 && part != 0) continue;
      float miss = length(to - d * along);
      c += vec3(1.0, 0.50, 0.17) * 0.010 / (miss * miss + 0.035);
    }
    return lens(c);
  }

  void main() {
    vec3 sum = vec3(0);
    for (int i = 0; i < 4; i++) {
      vec2 jitter = vec2(i == 0 || i == 3 ? 0.125 : 0.625, float(i) * 0.25 + 0.125) + vec2(i == 3 ? 0.75 : i == 0 ? 0.25 : i == 1 ? 0.25 : -0.5, 0.0);
      vec2 at = ((gl_FragCoord.xy - 0.5 + jitter) * 2.0 - size) / size.y * fov;
      sum += render(camera, normalize(view * vec3(at, -1.0)));
    }
    vec3 c = sum / 4.0;
    vec2 q = gl_FragCoord.xy / size - 0.5;
    c *= 1.0 - dot(q, q) * 0.38;
    // Hides the steps of the sky's gradient
    c += (hash(vec3(gl_FragCoord.xy, 1.0)) - 0.5) / 255.0;
    result = vec4(c, 1.0);
  }`;

  // ---------- Drawing

  function compile(gl) {
    const program = gl.createProgram();
    for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]]) {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      const reason = gl.getAttachedShaders(program).map(shader => gl.getShaderInfoLog(shader)).join(' ').trim();
      throw new Error(`The scene could not be prepared. ${reason || gl.getProgramInfoLog(program) || ''}`.trim());
    }
    return program;
  }

  /** Where the camera stands, so that the whole picture is seen from as near as it fits. */
  function placeCamera(tilesX, tilesZ, aspect) {
    const base = 1;
    const away = Math.max(tilesZ / (2 * FOV * 0.54), tilesX / (2 * FOV * aspect * 0.50), 1.5);
    const middle = [tilesX / 2, base + tilesZ / 2, 0];
    const camera = [middle[0] - away * 0.16, middle[1] + away * 0.05, away];
    const target = [middle[0] + away * 0.17, middle[1] + away * 0.075, 0];
    const normalize = v => { const length = Math.hypot(...v); return v.map(value => value / length); };
    const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
    const back = normalize(camera.map((value, axis) => value - target[axis]));
    const right = normalize(cross([0, 1, 0], back));
    const up = cross(back, right);
    // The sun stands over the sea, right of the wall
    const edge = 0.63 * FOV * aspect;
    const flat = normalize([right[0] * edge - back[0], 0, right[2] * edge - back[2]]);
    return { base, camera, view: [...right, ...up, ...back], sun: normalize([flat[0], 0.085, flat[2]]) };
  }

  /**
   * Renders the picture on its wall into a canvas.
   *   picture   an image or canvas of tilesX * 128 by tilesZ * 128 pixels
   */
  async function renderMapartScene(picture, tilesX, tilesZ, { width = WIDTH, height = HEIGHT, onProgress = () => {} } = {}) {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const gl = canvas.getContext('webgl2', { antialias: false, alpha: false, depth: false, preserveDrawingBuffer: true, powerPreference: 'high-performance' });
    if (!gl) throw new Error('This browser cannot draw the scene (WebGL 2 is off).');
    try {
      const program = compile(gl);
      gl.useProgram(program);
      const { base, camera, view, sun } = placeCamera(tilesX, tilesZ, width / height);
      const uniform = name => gl.getUniformLocation(program, name);

      gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
      const corner = gl.getAttribLocation(program, 'corner');
      gl.enableVertexAttribArray(corner);
      gl.vertexAttribPointer(corner, 2, gl.FLOAT, false, 0, 0);

      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8UI, WORLD, WORLD, 0, gl.RGBA_INTEGER, gl.UNSIGNED_BYTE, buildCoast(tilesX, sun));
      for (const [name, value] of [[gl.TEXTURE_MIN_FILTER, gl.NEAREST], [gl.TEXTURE_MAG_FILTER, gl.NEAREST]]) gl.texParameteri(gl.TEXTURE_2D, name, value);

      // Larger pictures than the graphics card takes are shrunk first
      const limit = Math.min(8192, gl.getParameter(gl.MAX_TEXTURE_SIZE));
      const share = Math.min(1, limit / (Math.max(tilesX, tilesZ) * 128));
      const art = document.createElement('canvas');
      art.width = Math.round(tilesX * 128 * share);
      art.height = Math.round(tilesZ * 128 * share);
      const context = art.getContext('2d');
      context.fillStyle = '#c9ab7c';
      context.fillRect(0, 0, art.width, art.height);
      context.imageSmoothingEnabled = share < 1;
      context.drawImage(picture, 0, 0, art.width, art.height);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, art);
      gl.generateMipmap(gl.TEXTURE_2D);
      for (const [name, value] of [
        [gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR], [gl.TEXTURE_MAG_FILTER, gl.NEAREST],
        [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]
      ]) gl.texParameteri(gl.TEXTURE_2D, name, value);

      gl.uniform1i(uniform('coast'), 0);
      gl.uniform1i(uniform('art'), 1);
      gl.uniform2f(uniform('size'), width, height);
      gl.uniform1f(uniform('fov'), FOV);
      gl.uniform3fv(uniform('camera'), camera);
      gl.uniformMatrix3fv(uniform('view'), false, view);
      gl.uniform3fv(uniform('sun'), sun);
      gl.uniform2f(uniform('maps'), tilesX, tilesZ);
      gl.uniform1f(uniform('base'), base);
      gl.uniform1f(uniform('texels'), 128 * share);

      // In pieces, so that a slow graphics card neither freezes the page nor
      // is reset by the browser for taking too long
      gl.viewport(0, 0, width, height);
      gl.enable(gl.SCISSOR_TEST);
      const pixel = new Uint8Array(4);
      const pieces = Math.ceil(height / STRIP) * 4;
      let done = 0;
      for (let top = height; top > 0; top -= STRIP) {
        for (let column = 0; column < 4; column += 1) {
          const y = Math.max(0, top - STRIP);
          const x = Math.floor(width * column / 4);
          gl.scissor(x, y, Math.floor(width * (column + 1) / 4) - x, top - y);
          gl.drawArrays(gl.TRIANGLES, 0, 3);
          gl.readPixels(x, y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
          if (gl.isContextLost()) throw new Error('The graphics card gave up on the scene. Try again.');
          done += 1;
          onProgress(done / pieces);
          await new Promise(resolve => setTimeout(resolve, 0));
        }
      }
      return await new Promise((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('The picture could not be saved.')), 'image/png'));
    } finally {
      gl.getExtension('WEBGL_lose_context')?.loseContext();
    }
  }

  globalThis.renderMapartScene = renderMapartScene;
})();
