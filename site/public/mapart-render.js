'use strict';

// Draws a finished map art as it hangs in the game: on a wall an arm's length
// away, in front of one of the places of mapart-scenes.js, as shaders show it.
// The world is a grid of blocks traced in a WebGL2 shader. mapart-blocks.png
// holds the game's block textures (16x16 each, below its 256x256 cloud map).

(() => {
  const { TEXTURES, BLOCKS, SHAPES, WORLD, TALL, FLOOR, scenes, buildScene } = globalThis.mapartScenes;
  const ATLAS = '/mapart-blocks.png?v=2';
  const WIDTH = 2560;
  const HEIGHT = 1440;
  const FOV = Math.tan(27 * Math.PI / 180);
  const STRIP = 96;
  // How wide the farthest things are blurred, of the height of the picture
  const BLUR = 0.0125;
  // Every pixel is looked at in several places, which smooths the edges
  const PASSES = [[0.1, 0.35], [0.6, 0.1], [0.35, 0.6], [0.85, 0.4], [0.2, 0.85], [0.7, 0.9]];

  // ---------- The shader

  const VERTEX = `#version 300 es
  in vec2 corner; void main() { gl_Position = vec4(corner, 0.0, 1.0); }`;

  // What a scene says about its sky and light, with the sunset where it says nothing
  const SKY = {
    // 0 the open sky, 1 fog all around, 2 the End
    mode: 0,
    horizon: [0.34, 0.30, 0.42], horizonSun: [1.10, 0.47, 0.17],
    middle: [0.13, 0.22, 0.46], middleSun: [0.50, 0.33, 0.36],
    zenith: [0.022, 0.095, 0.30],
    glowWide: [0.36, 0.151, 0.04], glowNear: [1.36, 0.68, 0.24],
    cloudBody: [0.050, 0.075, 0.18], cloudBodySun: [0.42, 0.17, 0.13],
    cloudEdge: [0.36, 0.26, 0.32], cloudEdgeSun: [1.55, 0.72, 0.30],
    cloudy: 1, stars: 0.8, aurora: 0,
    disc: [7.0, 5.2, 2.7], moon: 0,
    sunlight: [3.1, 1.42, 0.56], ambient: [0.27, 0.29, 0.43], bounce: [0.30, 0.15, 0.07],
    flare: [1.0, 0.45, 0.15],
    // Full strength of the light that lamps and other blocks give
    lamps: 1.1, lampHalo: [1.0, 0.50, 0.17],
    fog: [0, 0, 0], fogStart: 16, fogRange: 230, fogPower: 1.3,
    // 0 none, 1 water, 2 lava
    sea: 1, seaLevel: -11, waterTint: [0.045, 0.15, 0.24], seaGlow: [0, 0, 0],
    exposure: 0.80
  };
  const uniformsOf = values => Object.entries(values).map(([name, value]) => `uniform ${Array.isArray(value) ? 'vec3' : 'float'} ${name};`).join('\n  ');
  const layer = name => TEXTURES.indexOf(name);

  const FRAGMENT = `#version 300 es
  precision highp float;
  precision highp int;
  precision highp sampler2DArray;
  precision highp sampler3D;
  uniform vec2 size;
  uniform float fov;
  uniform vec2 jitter;    // where in its pixel this pass looks
  uniform vec3 camera;
  uniform mat3 view;
  uniform vec3 sun;
  uniform vec2 maps;      // the picture in blocks
  uniform float base;     // its lower edge
  uniform float texels;   // of the picture for one block
  uniform vec3 lampAt[2];
  uniform highp usampler3D world;
  uniform sampler3D blockLight;
  uniform highp usampler2D blockTable;
  uniform sampler2DArray blocks;
  uniform sampler2D cloudMap;
  uniform sampler2D art;
  ${uniformsOf(SKY)}
  // What is in focus and what is behind it, each times its share of the pixel;
  // with them that share, and how blurred the rest is
  layout(location = 0) out vec4 near;
  layout(location = 1) out vec4 behind;
  float blurred;

  const ivec3 LOW = ivec3(${-WORLD / 2}, ${FLOOR}, ${-WORLD / 2});
  const ivec3 HIGH = ivec3(${WORLD / 2}, ${FLOOR + TALL}, ${WORLD / 2});
  const vec3 SPAN = vec3(${WORLD}.0, ${WORLD}.0, ${TALL}.0);
  const float FAR = 1e9;
  const int AIR = 32768;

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
  float noise3(vec3 p) {
    float z = floor(p.z), f = p.z - z;
    f = f * f * (3.0 - 2.0 * f);
    return mix(valueNoise(p.xy + z * vec2(37.0, 17.0)), valueNoise(p.xy + (z + 1.0) * vec2(37.0, 17.0)), f);
  }

  // ---------- Sky

  vec3 skyColor(vec3 d) {
    if (mode > 0.5 && mode < 1.5) return fog;
    float up = max(d.y, 0.0);
    float near = max(dot(normalize(d.xz + 1e-6), normalize(sun.xz)), 0.0);
    float side = near * near;
    vec3 c = mix(mix(horizon, horizonSun, side), mix(middle, middleSun, side), smoothstep(0.0, 0.24, up));
    c = mix(c, zenith, smoothstep(0.10, 0.60, up));
    float s = max(dot(d, sun), 0.0);
    c += glowWide * pow(s, 18.0) + glowNear * pow(s, 220.0);
    // Deeper, and the colours further apart
    return pow(c, vec3(1.55, 1.65, 1.6)) * vec3(0.92, 0.86, 0.90);
  }

  #define CLOUD(c) (texelFetch(cloudMap, (ivec2(c) + 4096) & 255, 0).r > 0.5)
  vec4 clouds(vec3 o, vec3 d) {
    // The game's cloud map: boxes of 12x4x12, with the bright rim shaders give them
    const float WIDE = 12.0, UNDER = 88.0, THICK = 4.0;
    const vec2 SHIFT = vec2(118.4, 41.7);
    if (d.y < 0.012) return vec4(0);
    float t = (UNDER - o.y) / d.y, last = (UNDER + THICK - o.y) / d.y;
    if (t > 2200.0) return vec4(0);
    vec2 q = d.xz / WIDE + 1e-6, p = (o.xz + d.xz * t) / WIDE + SHIFT;
    vec2 cell = floor(p), inv = 1.0 / abs(q), dir = sign(q);
    vec2 next = t + (dir * (cell - p) + dir * 0.5 + 0.5) * inv;
    float s = max(dot(normalize(d.xz), normalize(sun.xz)), 0.0);
    s *= s;
    vec3 body = mix(cloudBody, cloudBodySun, s), edge = mix(cloudEdge, cloudEdgeSun, s);
    vec2 n = vec2(0);
    for (int i = 0; i < 12 && t < last; i++) {
      if (CLOUD(cell)) {
        vec3 color;
        if (n == vec2(0)) {
          vec2 f = fract((o.xz + d.xz * t) / WIDE + SHIFT);
          float rim = 1.0;
          if (!CLOUD(cell + vec2(1, 0))) rim = min(rim, 1.0 - f.x);
          if (!CLOUD(cell - vec2(1, 0))) rim = min(rim, f.x);
          if (!CLOUD(cell + vec2(0, 1))) rim = min(rim, 1.0 - f.y);
          if (!CLOUD(cell - vec2(0, 1))) rim = min(rim, f.y);
          color = mix(edge, body, smoothstep(0.0, 0.22, rim) * 0.85 + 0.15);
        } else color = mix(body, edge, 0.30 + 0.70 * max(dot(n, normalize(sun.xz)), 0.0) + 0.2 * s);
        return vec4(color, 0.80 * exp(-t / 900.0));
      }
      if (next.x < next.y) { t = next.x; next.x += inv.x; cell.x += dir.x; n = vec2(-dir.x, 0); }
      else { t = next.y; next.y += inv.y; cell.y += dir.y; n = vec2(0, -dir.y); }
    }
    return vec4(0);
  }

  // Curtains of light, green below and violet above
  vec3 northernLights(vec3 d) {
    if (aurora <= 0.0 || d.y < 0.03) return vec3(0);
    vec3 sum = vec3(0);
    for (int i = 0; i < 28; i++) {
      float h = (float(i) + hash(vec3(gl_FragCoord.xy, 3.0))) / 28.0;
      vec2 p = d.xz / (d.y + 0.10) * (1.0 + h * 0.75);
      float bend = valueNoise(p * 0.9 + 3.0) * 2.4 + valueNoise(p * 2.3) * 0.5;
      float band = 1.0 - abs(fract(p.x * 0.33 + p.y * 0.24 + bend * 0.55) * 2.0 - 1.0);
      float ray = 0.45 + 0.55 * valueNoise(p * vec2(9.0, 7.0));
      vec3 tone = mix(vec3(0.08, 1.0, 0.42), vec3(0.45, 0.16, 0.95), smoothstep(0.1, 0.9, h));
      sum += tone * pow(band, 9.0) * ray * exp(-h * 2.0);
    }
    return sum * aurora * 0.12 * smoothstep(0.03, 0.22, d.y);
  }

  vec3 heaven(vec3 o, vec3 d) {
    if (mode > 1.5) {
      // The End: violet mist and stars in every direction
      float mist = noise3(d * 3.0 + 5.0) * 0.6 + noise3(d * 7.0) * 0.28 + noise3(d * 15.0) * 0.12;
      vec3 c = mix(zenith, middle, smoothstep(0.35, 0.72, mist));
      c = mix(c, horizonSun, smoothstep(0.55, 0.85, mist) * 0.8 * smoothstep(0.35, 0.65, noise3(d * 2.1 + 9.0)));
      c = mix(c, horizon, exp(-abs(d.y) * 7.0) * 0.55);
      vec3 a = abs(d);
      vec2 q = a.x > a.y && a.x > a.z ? d.yz / a.x : a.y > a.z ? d.xz / a.y : d.xy / a.z;
      vec2 cell = floor(q * 95.0), f = abs(fract(q * 95.0) - 0.5);
      float star = hash(vec3(cell, 4.0));
      c += mix(vec3(0.9, 0.6, 1.0), vec3(0.7, 0.9, 1.0), fract(star * 777.0)) * step(0.987, star) * step(max(f.x, f.y), 0.12 + 0.3 * fract(star * 91.0)) * stars;
      return c;
    }
    vec3 c = skyColor(d);
    if (mode > 0.5) return c;
    if (d.y > 0.10) {
      vec2 p = d.xz / (d.y + 0.12) * 60.0;
      float star = step(0.9965, hash(vec3(floor(p), 9.0)));
      vec2 f = abs(fract(p) - 0.5);
      c += vec3(0.75, 0.82, 1.0) * star * step(max(f.x, f.y), 0.22) * smoothstep(0.16, 0.5, d.y) * stars;
    }
    c += northernLights(d);
    // The sun is a square, as it should be, and so is the moon
    vec3 right = normalize(cross(sun, vec3(0, 1, 0)));
    vec3 above = cross(right, sun);
    vec2 q = vec2(dot(d, right), dot(d, above)) / max(dot(d, sun), 0.001) / 0.0435;
    if (dot(d, sun) > 0.0 && max(abs(q.x), abs(q.y)) < 1.0) {
      vec3 face = disc;
      if (moon > 0.5) { vec3 m = textureLod(blocks, vec3(q * vec2(0.5, -0.5) + 0.5, ${layer('moon')}.0), 0.0).rgb; face *= m; }
      c = mix(c, face, smoothstep(1.0, 0.966, max(abs(q.x), abs(q.y))));
    }
    if (cloudy > 0.0) {
      vec4 cloud = clouds(o, d);
      c = mix(c, cloud.rgb, cloud.a * cloudy);
    }
    return c;
  }

  // ---------- Blocks

  int valueAt(ivec3 p) {
    if (any(lessThan(p, LOW)) || any(greaterThanEqual(p, HIGH))) return AIR;
    return int(texelFetch(world, (p - LOW).xzy, 0).r);
  }
  bool whole(int shape) { return shape == 0 || shape == ${SHAPES.logX} || shape == ${SHAPES.logZ}; }

  // The size of a texture at a distance: one texel of it for one of the screen
  float detail(float t) { return max(0.0, log2(16.0 * t * 2.0 * fov / size.y) - 0.6); }

  vec4 face(int number, vec2 uv, float lod) {
    // Held off the border: a face ends exactly there
    return textureLod(blocks, vec3(clamp(uv, 0.002, 0.998), float(number)), min(lod, 3.0));
  }

  vec2 faceUv(vec3 local, vec3 n) {
    if (abs(n.y) > 0.5) return local.xz;
    // West to east as seen from outside, and from the top down
    return vec2(n.x > 0.5 ? 1.0 - local.z : n.x < -0.5 ? local.z : n.z > 0.5 ? local.x : 1.0 - local.x, 1.0 - local.y);
  }

  float box(vec3 o, vec3 d, vec3 low, vec3 high, out vec3 n) {
    vec3 a = (low - o) / d, b = (high - o) / d;
    vec3 near = min(a, b), far = max(a, b);
    float t = max(max(near.x, near.y), near.z);
    n = -sign(d) * step(near.yzx, near.xyz) * step(near.zxy, near.xyz);
    return t > 1e-4 && t < min(min(far.x, far.y), far.z) ? t : FAR;
  }

  // The boxes that the shapes of the game's block models are made of
  void boxOf(int s, int i, out vec3 lo, out vec3 hi) {
    lo = vec3(2); hi = vec3(2);
    if (s >= ${SHAPES.fence} && s < ${SHAPES.pane + 16}) {
      bvec4 way = notEqual(ivec4(s) & ivec4(1, 2, 4, 8), ivec4(0));
      bool thin = s >= ${SHAPES.pane}, wall = !thin && s >= ${SHAPES.wall};
      float r = thin ? 0.0625 : wall ? 0.25 : 0.125, a = thin ? 0.0625 : wall ? 0.1875 : 0.0625;
      if (i == 0) { lo = vec3(0.5 - r, 0.0, 0.5 - r); hi = vec3(0.5 + r, 1.0, 0.5 + r); return; }
      bool rail = !thin && !wall, high = i > 2;
      if (high && !rail) return;
      vec2 y = rail ? high ? vec2(0.75, 0.9375) : vec2(0.375, 0.5625) : vec2(0.0, thin ? 1.0 : 0.875);
      if ((i & 1) == 1) {
        if (way.y || way.w) { lo = vec3(way.w ? 0.0 : 0.5, y.x, 0.5 - a); hi = vec3(way.y ? 1.0 : 0.5, y.y, 0.5 + a); }
      } else if (way.x || way.z) { lo = vec3(0.5 - a, y.x, way.x ? 0.0 : 0.5); hi = vec3(0.5 + a, y.y, way.z ? 1.0 : 0.5); }
      return;
    }
    if (s >= ${SHAPES.stairs} && s < ${SHAPES.stairs + 8}) {
      int way = (s - ${SHAPES.stairs}) & 3;
      bool turned = s >= ${SHAPES.stairs + 4};
      if (i == 0) { lo = vec3(0, turned ? 0.5 : 0.0, 0); hi = vec3(1, turned ? 1.0 : 0.5, 1); }
      if (i == 1) {
        lo = vec3(way == 1 ? 0.5 : 0.0, turned ? 0.0 : 0.5, way == 2 ? 0.5 : 0.0);
        hi = vec3(way == 3 ? 0.5 : 1.0, turned ? 0.5 : 1.0, way == 0 ? 0.5 : 1.0);
      }
      return;
    }
    if (s == ${SHAPES.lantern} || s == ${SHAPES.hanging}) {
      float y = s == ${SHAPES.hanging} ? 0.0625 : 0.0;
      if (i == 0) { lo = vec3(0.3125, y, 0.3125); hi = vec3(0.6875, y + 0.4375, 0.6875); }
      if (i == 1) { lo = vec3(0.375, y + 0.4375, 0.375); hi = vec3(0.625, y + 0.5625, 0.625); }
      if (i == 2) { lo = vec3(0.40625, y + 0.5625, 0.49); hi = vec3(0.59375, s == ${SHAPES.hanging} ? 1.0 : 0.6875, 0.51); }
      return;
    }
    if (s == ${SHAPES.rod}) {
      if (i == 0) { lo = vec3(0.4375, 0.0625, 0.4375); hi = vec3(0.5625, 1.0, 0.5625); }
      if (i == 1) { lo = vec3(0.375, 0.0, 0.375); hi = vec3(0.625, 0.0625, 0.625); }
      return;
    }
    if (i > 0) return;
    if (s == ${SHAPES.slab}) { lo = vec3(0); hi = vec3(1, 0.5, 1); }
    if (s == ${SHAPES.slabHigh}) { lo = vec3(0, 0.5, 0); hi = vec3(1); }
    if (s == ${SHAPES.carpet}) { lo = vec3(0); hi = vec3(1, 0.0625, 1); }
    if (s == ${SHAPES.layer}) { lo = vec3(0); hi = vec3(1, 0.1875, 1); }
    if (s == ${SHAPES.inset}) { lo = vec3(0.0625, 0, 0.0625); hi = vec3(0.9375, 1, 0.9375); }
    if (s == ${SHAPES.stalk}) { lo = vec3(0.1875, 0, 0.1875); hi = vec3(0.8125, 1, 0.8125); }
    if (s == ${SHAPES.core}) { lo = vec3(0.1875); hi = vec3(0.8125); }
    if (s == ${SHAPES.sheetX}) { lo = vec3(0, 0, 0.375); hi = vec3(1, 1, 0.625); }
    if (s == ${SHAPES.sheetZ}) { lo = vec3(0.375, 0, 0); hi = vec3(0.625, 1, 1); }
  }

  struct Hit { float t; vec3 n; int block; int shape; vec4 color; };

  // What a ray meets in a cell that is no full cube
  bool shaped(vec3 local, vec3 d, int block, int shape, float limit, float lod, out float t, out vec3 n, out vec4 color) {
    t = FAR; n = vec3(0, 1, 0); color = vec4(0);
    uvec4 look = texelFetch(blockTable, ivec2(block, 0), 0);
    bool cross_ = shape == ${SHAPES.cross};
    for (int i = 0; i < 5; i++) {
      float s; vec3 m = vec3(0, 1, 0); vec2 uv; int number = int(look.y);
      if (cross_) {
        if (i > 1) break;
        vec2 q = i == 0 ? vec2(1, -1) : vec2(1, 1);
        s = ((i == 0 ? 0.0 : 1.0) - dot(local.xz, q)) / dot(d.xz, q);
        if (s <= 1e-4 || s >= min(t, limit)) continue;
        vec3 p = local + d * s;
        if (p.y < 0.0 || p.y > 1.0 || p.x < 0.05 || p.x > 0.95) continue;
        uv = vec2((p.x - 0.05) / 0.9, 1.0 - p.y);
      } else {
        vec3 lo, hi;
        boxOf(shape, i, lo, hi);
        s = box(local, d, lo, hi, m);
        if (s >= t) continue;
        vec3 p = local + d * s;
        uv = faceUv(p, m);
        number = int(m.y > 0.5 ? look.x : m.y < -0.5 ? look.z : look.y);
        if (shape == ${SHAPES.lantern} || shape == ${SHAPES.hanging}) {
          // As the game's lantern model takes them from its texture
          vec3 l = (p - lo) * 16.0;
          vec2 q = abs(m.x) > 0.5 ? l.zy : l.xy;
          if (i == 0) uv = abs(m.y) > 0.5 ? vec2(l.x, 9.0 + l.z) : vec2(q.x, 9.0 - q.y);
          else if (i == 1) uv = abs(m.y) > 0.5 ? vec2(1.0 + l.x, 10.0 + l.z) : vec2(1.0 + q.x, 2.0 - q.y);
          else uv = shape == ${SHAPES.hanging} ? vec2(11.0 + q.x, 6.0 - q.y) : vec2(11.0 + q.x, 12.0 - q.y);
          uv /= 16.0;
        } else if (shape == ${SHAPES.rod}) {
          vec3 l = (p - lo) * 16.0;
          uv = (i == 0 ? vec2(abs(m.x) > 0.5 ? l.z : l.x, abs(m.y) > 0.5 ? l.z : 15.0 - l.y) : vec2(2.0 + l.x, 2.0 + l.z)) / 16.0;
        }
      }
      vec4 c = face(number, uv, cross_ ? 0.0 : lod);
      if (c.a < 0.4) continue;
      t = s; n = m; color = c;
    }
    return t < FAR;
  }

  Hit trace(vec3 o, vec3 d, int steps, float limit) {
    d += vec3(equal(d, vec3(0))) * 1e-6;
    vec3 inv = 1.0 / d, side = step(0.0, d);
    vec3 n = vec3(0, 1, 0);
    float t = 0.0;
    ivec3 cell = ivec3(floor(o));
    for (int i = 0; i < steps && t < limit; i++) {
      if (any(lessThan(cell, LOW)) || any(greaterThanEqual(cell, HIGH))) break;
      int value = int(texelFetch(world, (cell - LOW).xzy, 0).r);
      float reach = 0.0;
      if (value >= AIR) reach = float((value & 255) - 1);
      else {
        int block = value & 255, shape = value >> 8;
        vec3 local = o + d * t - vec3(cell);
        // From just before the cell: a box may begin right at its side
        float back = min(t, 0.01);
        if (whole(shape)) {
          if (t > 0.0) {
            uvec4 look = texelFetch(blockTable, ivec2(block, 0), 0);
            vec2 uv = faceUv(local, n);
            if (shape == ${SHAPES.logX}) { uv = uv.yx; look = abs(n.x) > 0.5 ? look.xxxw : look.yyyw; }
            else if (shape == ${SHAPES.logZ}) { if (abs(n.x) > 0.5) uv = uv.yx; look = abs(n.z) > 0.5 ? look.xxxw : look.yyyw; }
            vec4 c = face(int(n.y > 0.5 ? look.x : n.y < -0.5 ? look.z : look.y), uv, detail(t));
            if ((look.w & 1u) == 0u || c.a > (t > 60.0 ? 0.0 : 0.45)) return Hit(t, n, block, shape, c);
          }
        } else if (shape != ${SHAPES.cross} || t < 90.0) {
          vec3 to = (vec3(cell) + side - o) * inv;
          float s; vec3 m; vec4 c;
          if (shaped(local - d * back, d, block, shape, min(to.x, min(to.y, to.z)) - t + back, detail(t), s, m, c)) return Hit(t - back + s, m, block, shape, c);
        }
      }
      // Out of the empty cube around this cell
      vec3 to = (vec3(cell) + mix(vec3(-reach), vec3(reach + 1.0), side) - o) * inv;
      t = min(to.x, min(to.y, to.z));
      vec3 axis = vec3(to.x <= t, to.y <= t && to.x > t, to.z <= t && to.x > t && to.y > t);
      n = -sign(d) * axis;
      vec3 p = o + d * t;
      ivec3 after = ivec3(floor(p));
      ivec3 edge = cell + ivec3(sign(d)) * int(reach + 1.0);
      cell = ivec3(mix(vec3(clamp(after, cell - int(reach), cell + int(reach))), vec3(edge), axis));
    }
    return Hit(FAR, n, 0, 0, vec4(0));
  }

  // How much the blocks around a corner of a face darken it, smoothly across it
  float solid(ivec3 p) { int v = valueAt(p); return v < AIR && whole(v >> 8) ? 1.0 : 0.0; }
  float corners(vec3 p, vec3 n) {
    ivec3 front = ivec3(floor(p + n * 0.5));
    ivec3 u = abs(n.x) > 0.5 ? ivec3(0, 0, 1) : ivec3(1, 0, 0);
    ivec3 v = abs(n.y) > 0.5 ? ivec3(0, 0, 1) : ivec3(0, 1, 0);
    vec3 local = p - vec3(front);
    vec2 f = vec2(dot(local, vec3(u)), dot(local, vec3(v)));
    float w = solid(front - u), e = solid(front + u), s = solid(front - v), t = solid(front + v);
    float sw = solid(front - u - v), se = solid(front + u - v), tw = solid(front - u + v), te = solid(front + u + v);
    #define CORNER(a, b, c) (1.0 - 0.22 * (a + b + max(c, a * b)))
    return mix(mix(CORNER(w, s, sw), CORNER(e, s, se), f.x), mix(CORNER(w, t, tw), CORNER(e, t, te), f.x), f.y);
  }

  // ---------- Light

  // The light of lamps, spread through the world block by block as in the game
  vec3 lamplight(vec3 p, vec3 n) {
    vec4 v = textureLod(blockLight, ((p + n * 0.5 - vec3(LOW)).xzy) / SPAN, 0.0);
    if (v.a < 0.01) return vec3(0);
    vec3 hue = v.rgb / max(max(v.r, v.g), max(v.b, 0.01));
    return hue * v.a / (4.0 - 3.0 * v.a) * lamps;
  }

  // The game darkens faces by their direction, whatever the light
  vec3 ambientOf(vec3 n) {
    float side = n.y > 0.5 ? 1.0 : n.y < -0.5 ? 0.5 : abs(n.z) > 0.5 ? 0.8 : 0.64;
    return ambient * side + bounce * max(dot(n, normalize(vec3(sun.x, 0.3, sun.z))), 0.0);
  }

  vec3 haze(vec3 c, vec3 o, vec3 d, float t) {
    vec3 air = mode > 1.5 ? fog : skyColor(normalize(vec3(d.x, max(d.y, 0.02), d.z)));
    return mix(c, air, 1.0 - exp(-pow(max(t - fogStart, 0.0) / fogRange, fogPower)));
  }

  float facing(Hit h) {
    uint flags = texelFetch(blockTable, ivec2(h.block, 0), 0).w;
    bool leaf = (flags & 2u) != 0u;
    return h.shape == ${SHAPES.cross} ? 0.36 : max(dot(h.n, sun), 0.0) * (leaf ? 0.55 : 1.35) + (leaf ? 0.22 : 0.0);
  }

  vec3 shade(vec3 o, vec3 d, Hit h, float lit, bool fine) {
    vec3 p = o + d * h.t;
    bool cross_ = h.shape == ${SHAPES.cross};
    float ao = fine && !cross_ && h.t < 150.0 ? corners(p, h.n) : 0.85;
    // Low plants are darker where they stand in the ground
    if (cross_) ao = 0.62 + 0.38 * fract(p.y);
    vec3 light = ambientOf(h.n) * ao + sunlight * lit * facing(h) + lamplight(p, h.n) * ao;
    light += seaGlow * (0.55 - 0.45 * h.n.y) * exp(-max(p.y - seaLevel, 0.0) / 11.0);
    uvec4 glow = texelFetch(blockTable, ivec2(h.block, 1), 0);
    vec3 c = h.color.rgb * light;
    // Whole blocks shine, or only the bright texels of a lantern
    float most = max(h.color.r, max(h.color.g, h.color.b));
    float shine = float(glow.x) / 32.0;
    if (glow.y == 1u) shine *= smoothstep(0.16, 0.5, most) * step(1.25 * min(h.color.r, h.color.b), most);
    c += h.color.rgb * shine;
    return haze(c, o, d, h.t);
  }

  vec3 lens(vec3 c) {
    c *= exposure;
    return clamp((c * (2.51 * c + 0.03)) / (c * (2.43 * c + 0.59) + 0.14), 0.0, 1.0);
  }
  vec3 toScreen(vec3 c) { return mix(c * 12.92, 1.055 * pow(max(c, 0.0), vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }

  vec3 render(vec3 o, vec3 d) {
    Hit h = trace(o, d, 460, FAR);
    vec3 n;
    float t = box(o, d, vec3(0.0, base, 0.0), vec3(maps.x, base + maps.y, 0.0625), n);
    bool atMap = t < h.t;
    blurred = 0.0;
    if (atMap) {
      vec3 p = o + d * t;
      if (n.z > 0.5) {
        vec2 q = vec2(p.x / maps.x, 1.0 - (p.y - base) / maps.y);
        vec3 picture = textureLod(art, q, max(0.0, log2(texels * t * 2.0 * fov / size.y))).rgb;
        // Kept close to its true colours: the lamps only tint it
        vec3 tint = min(vec3(0.95, 0.93, 0.93) + lamplight(p, n) * 0.10, vec3(1.08));
        return min(picture * tint, 1.0);
      }
      h = Hit(t, n, 0, ${SHAPES.slab}, face(${layer('birch_planks')}, faceUv(fract(p - n * 0.001), n), 0.0));
    }
    float at = sea > 0.5 && d.y < 0.0 ? (seaLevel - 0.11 - o.y) / d.y : FAR;
    bool wet = at < h.t, found = h.t < FAR;
    // As a lens focused on the wall sees it: more the farther behind it
    float depth = -d.z * min(at, h.t);
    blurred = wet || found ? max(0.0, 1.0 - (camera.z + 1.0) / max(depth, 0.001)) : 1.0;
    bool water = wet && sea < 1.5;
    vec3 c = vec3(0), p = o + d * (wet ? at : h.t);

    // One more ray: to what the water mirrors, or to the sun
    vec3 from = p, way = sun, wave = vec3(0, 1, 0);
    float turned = 0.0;
    bool again = false;
    if (water) {
      // Shader water: soft waves in steps of a texel, clear at the shore
      float calm = exp(-at / 200.0);
      vec2 w = mix(p.xz, (floor(p.xz * 16.0) + 0.5) / 16.0, calm);
      vec2 e = vec2(0.30, 0.0);
      #define WAVE(q) (valueNoise((q) * vec2(0.23, 0.42)) * 0.62 + valueNoise((q) * vec2(0.75, 1.1) + 7.0) * 0.26 + valueNoise((q) * 2.4) * 0.12)
      float c0 = WAVE(w);
      wave = normalize(vec3((c0 - WAVE(w + e.xy)) * 0.6, 1.0, (c0 - WAVE(w + e.yx)) * 0.6) * vec3(0.35 + calm, 1.0, 0.35 + calm));
      way = reflect(d, wave);
      way.y = abs(way.y) + 0.004;
      way = normalize(way);
      from = p + vec3(0, 0.02, 0);
      again = true;
    } else if (!wet && found) {
      turned = facing(h);
      again = turned > 0.0 && sunlight.r > 0.0;
      from = p + (h.shape == ${SHAPES.cross} ? vec3(0) : h.n * 0.012) + sun * 0.01;
    }
    Hit m = Hit(FAR, vec3(0), 0, 0, vec4(0));
    if (again) m = trace(from, way, water ? 170 : 120, water ? 260.0 : 130.0);

    vec3 open = vec3(0);
    if ((water && m.t == FAR) || (!wet && !found)) open = heaven(water ? from : o, water ? way : d);
    if (water) {
      vec3 mirror = open;
      if (m.t < FAR) mirror = shade(from, way, m, 0.6, false);
      else mirror += disc * 0.8 * pow(max(dot(way, sun), 0.0), 520.0) * 1.7;
      float fresnel = 0.05 + 0.95 * pow(1.0 - max(dot(-d, wave), 0.0), 4.0);
      vec3 texel = face(${layer('water_still')}, fract(p.xz), detail(at)).rgb;
      vec3 deep = waterTint * (0.55 + 1.1 * texel.r);
      if (found) deep = mix(deep, h.color.rgb * (ambient + sunlight * 0.25 + lamplight(o + d * h.t, h.n)) * vec3(0.55, 0.85, 1.0), exp(-(h.t - at) * 0.38));
      c = haze(mix(deep, mirror, fresnel), o, d, at * 0.8);
    } else if (wet) {
      vec2 q = p.xz + (valueNoise(p.xz * 0.15) - 0.5) * 3.0;
      vec3 texel = face(${layer('lava_still')}, fract(p.xz), detail(at)).rgb;
      c = haze(texel * (1.5 + 1.3 * valueNoise(q * 0.22)), o, d, at);
    } else if (found) c = shade(o, d, h, again && m.t < FAR ? 0.0 : 1.0, true);
    else c = open;

    // Light spilling over the lens, less in front of the wall
    float s = max(dot(d, sun), 0.0);
    c += flare * (pow(s, 90.0) * 0.36 + pow(s, 12.0) * 0.05) * (found && !wet && h.t < 24.0 ? 0.30 : 1.0);
    for (int i = 0; i < 2; i++) {
      vec3 to = lampAt[i] + vec3(0, 0.22, 0) - o;
      float along = dot(to, d);
      if (min(h.t, at) < along - 0.5) continue;
      float miss = length(to - d * along);
      c += lampHalo * 0.0055 / (miss * miss + 0.03);
    }
    return toScreen(lens(c));
  }

  void main() {
    vec2 at = ((gl_FragCoord.xy - 0.5 + jitter) * 2.0 - size) / size.y * fov;
    vec3 c = render(camera, normalize(view * vec3(at, -1.0)));
    vec2 q = gl_FragCoord.xy / size - 0.5;
    c *= 1.0 - dot(q, q) * 0.30;
    // Hides the steps of the sky's gradient
    c += (hash(vec3(gl_FragCoord.xy, 1.0 + jitter.x * 9.0)) - 0.5) / 255.0;
    float share = 1.0 - smoothstep(0.0, 0.06, blurred);
    near = vec4(c * share, share);
    behind = vec4(c * (1.0 - share), blurred * (1.0 - share));
  }`;

  // Blurs what is behind the wall and lays what is in focus over it
  const FOCUS = `#version 300 es
  precision highp float;
  uniform sampler2D nearLayer;
  uniform sampler2D behindLayer;
  uniform vec2 size;
  uniform float reach;    // of the widest blur, in pixels
  out vec4 result;

  void main() {
    vec2 at = gl_FragCoord.xy / size;
    vec4 near = texelFetch(nearLayer, ivec2(gl_FragCoord.xy), 0);
    vec4 own = texelFetch(behindLayer, ivec2(gl_FragCoord.xy), 0);
    float open = 1.0 - near.a;
    vec3 c = near.rgb;
    if (open > 0.002) {
      float radius = own.a / open * reach;
      vec3 sum = own.rgb * 0.02;
      float all = open * 0.02;
      const int COUNT = 160;
      float lod = max(0.0, log2(radius * 0.14));
      for (int i = 0; i < COUNT; i++) {
        float far = sqrt((float(i) + 0.5) / float(COUNT)) * radius, turn = float(i) * 2.39996323;
        vec2 q = at + vec2(cos(turn), sin(turn)) * far / size;
        float share = 1.0 - textureLod(nearLayer, q, lod).a;
        if (share < 0.004) continue;
        vec4 other = textureLod(behindLayer, q, lod);
        vec3 color = other.rgb / share;
        // Only what is itself blurred this widely reaches here; lights make bright discs
        float light = dot(color, vec3(0.3, 0.5, 0.2));
        float weight = share * smoothstep(far - 1.5, far + 0.5, other.a / share * reach) * (1.0 + 7.0 * pow(light, 5.0));
        sum += color * weight;
        all += weight;
      }
      c += sum / all * open;
    }
    c += (fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - 0.5) / 255.0;
    result = vec4(c, 1.0);
  }`;

  // ---------- Drawing

  async function compile(gl, fragment) {
    const program = gl.createProgram();
    for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, fragment]]) {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
    }
    // Both programs read the corners from the same place
    gl.bindAttribLocation(program, 0, 'corner');
    gl.linkProgram(program);
    // The first time takes seconds; the page stays usable where the browser allows it
    const parallel = gl.getExtension('KHR_parallel_shader_compile');
    while (parallel && !gl.getProgramParameter(program, parallel.COMPLETION_STATUS_KHR) && !gl.isContextLost()) {
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      const reason = gl.getAttachedShaders(program).map(shader => gl.getShaderInfoLog(shader)).join(' ').trim();
      throw new Error(`The scene could not be prepared. ${reason || gl.getProgramInfoLog(program) || ''}`.trim());
    }
    return program;
  }

  /** For each block its textures (top, side, bottom), whether it has holes (1) and lets light through (2), and its glow. */
  function blockTable() {
    const table = new Uint8Array(2 * 256 * 4);
    BLOCKS.forEach((block, number) => {
      if (!block) return;
      table.set([...block.textures.map(layer), (block.holes ? 1 : 0) + (block.leaves ? 2 : 0)], number * 4);
      table.set([Math.round((block.shine || 0) * 32), block.partly ? 1 : 0], 1024 + number * 4);
    });
    return table;
  }

  /** The cloud map, a byte a cell, and the block textures one after another. */
  async function loadTextures() {
    const image = new Image();
    image.src = ATLAS;
    await image.decode().catch(() => { throw new Error('The block textures could not be loaded.'); });
    const canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    context.drawImage(image, 0, 0);
    const map = context.getImageData(0, 0, 256, 256).data;
    const clouds = Uint8Array.from({ length: 65536 }, (_, index) => map[index * 4 + 3]);
    const blocks = new Uint8Array(TEXTURES.length * 1024);
    TEXTURES.forEach((_, number) => {
      const own = context.getImageData(number % 16 * 16, 256 + (number >> 4) * 16, 16, 16).data;
      // Holes take the average colour: they would darken the smaller sizes
      const sum = [0, 0, 0, 0];
      for (let at = 0; at < 1024; at += 4) if (own[at + 3] > 127) [0, 1, 2].forEach(axis => { sum[axis] += own[at + axis]; sum[3] += axis ? 0 : 1; });
      for (let at = 0; at < 1024; at += 4) if (own[at + 3] <= 127) own.set([...sum.slice(0, 3).map(value => value / Math.max(1, sum[3])), 0], at);
      blocks.set(own, number * 1024);
    });
    return { clouds, blocks };
  }

  /** Where the camera stands, so that the whole picture is seen from as near as it fits. */
  function placeCamera(tilesX, tilesZ, aspect) {
    const base = 1;
    const away = Math.max(tilesZ / (2 * FOV * 0.54), tilesX / (2 * FOV * aspect * 0.46), 1.5);
    // The wall is wider than the picture where that leaves the sun in sight
    const margin = (tilesX / 2 + 2) / (FOV * aspect * away) < 0.65 ? 1 : 0;
    const middle = [tilesX / 2, base + tilesZ / 2, 0];
    const camera = [middle[0] - away * 0.16, middle[1] + away * 0.05, away];
    const target = [middle[0] + away * 0.17, middle[1] + away * 0.075, 0];
    const normalize = v => { const length = Math.hypot(...v); return v.map(value => value / length); };
    const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
    const back = normalize(camera.map((value, axis) => value - target[axis]));
    const right = normalize(cross([0, 1, 0], back));
    const up = cross(back, right);
    // Straight ahead, and the way right of the wall where a scene has its best view
    const heading = Math.atan2(-back[0], back[2]);
    const lookout = heading + Math.atan(0.63 * FOV * aspect);
    return { base, margin, camera, lookout, view: [...right, ...up, ...back] };
  }

  /**
   * Renders the picture on its wall into a canvas.
   *   picture   an image or canvas of tilesX * 128 by tilesZ * 128 pixels
   *   scene     where the wall stands, one of mapartScenes.scenes
   */
  async function renderMapartScene(picture, tilesX, tilesZ, { scene = 'coast', width = WIDTH, height = HEIGHT, onProgress = () => {} } = {}) {
    const place = scenes[scene];
    if (!place) throw new Error('There is no such scene.');
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const gl = canvas.getContext('webgl2', { antialias: false, alpha: false, depth: false, preserveDrawingBuffer: true, powerPreference: 'high-performance' });
    if (!gl) throw new Error('This browser cannot draw the scene (WebGL 2 is off).');
    try {
      const program = await compile(gl, FRAGMENT);
      const focus = await compile(gl, FOCUS);
      gl.useProgram(program);
      const { base, margin, camera, lookout, view } = placeCamera(tilesX, tilesZ, width / height);
      // The sun by its turn from the best view, in degrees, and its height
      const sky = { ...SKY, ...place.sky };
      const [turn, rise] = [place.sun[0] * Math.PI / 180, place.sun[1]];
      const long = Math.hypot(1, rise);
      const sun = [Math.sin(lookout + turn) / long, rise / long, -Math.cos(lookout + turn) / long];
      const uniform = name => gl.getUniformLocation(program, name);

      gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
      const corner = gl.getAttribLocation(program, 'corner');
      gl.enableVertexAttribArray(corner);
      gl.vertexAttribPointer(corner, 2, gl.FLOAT, false, 0, 0);

      const { clouds, blocks } = await loadTextures();
      const texture = (unit, target, options) => {
        gl.activeTexture(gl.TEXTURE0 + unit);
        gl.bindTexture(target, gl.createTexture());
        for (const [name, value] of Object.entries(options)) gl.texParameteri(target, gl[name], gl[value]);
      };
      const sharp = { TEXTURE_MIN_FILTER: 'NEAREST', TEXTURE_MAG_FILTER: 'NEAREST' };
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      const { world, light } = buildScene(scene, { tilesX, tilesZ, margin, camera, lookout, sun });
      texture(0, gl.TEXTURE_3D, sharp);
      gl.texImage3D(gl.TEXTURE_3D, 0, gl.R16UI, WORLD, WORLD, TALL, 0, gl.RED_INTEGER, gl.UNSIGNED_SHORT, world);
      texture(4, gl.TEXTURE_3D, { TEXTURE_MIN_FILTER: 'LINEAR', TEXTURE_MAG_FILTER: 'LINEAR', TEXTURE_WRAP_S: 'CLAMP_TO_EDGE', TEXTURE_WRAP_T: 'CLAMP_TO_EDGE', TEXTURE_WRAP_R: 'CLAMP_TO_EDGE' });
      gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA4, WORLD, WORLD, TALL, 0, gl.RGBA, gl.UNSIGNED_SHORT_4_4_4_4, light);
      texture(5, gl.TEXTURE_2D, sharp);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8UI, 256, 2, 0, gl.RGBA_INTEGER, gl.UNSIGNED_BYTE, blockTable());
      texture(2, gl.TEXTURE_2D_ARRAY, { TEXTURE_MIN_FILTER: 'NEAREST_MIPMAP_LINEAR', TEXTURE_MAG_FILTER: 'NEAREST', TEXTURE_WRAP_S: 'CLAMP_TO_EDGE', TEXTURE_WRAP_T: 'CLAMP_TO_EDGE' });
      gl.texImage3D(gl.TEXTURE_2D_ARRAY, 0, gl.SRGB8_ALPHA8, 16, 16, TEXTURES.length, 0, gl.RGBA, gl.UNSIGNED_BYTE, blocks);
      gl.generateMipmap(gl.TEXTURE_2D_ARRAY);
      texture(3, gl.TEXTURE_2D, sharp);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, 256, 256, 0, gl.RED, gl.UNSIGNED_BYTE, clouds);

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

      gl.uniform1i(uniform('world'), 0);
      gl.uniform1i(uniform('blockLight'), 4);
      gl.uniform1i(uniform('blockTable'), 5);
      gl.uniform1i(uniform('blocks'), 2);
      for (const [name, value] of Object.entries(sky)) {
        if (Array.isArray(value)) gl.uniform3fv(uniform(name), value);
        else gl.uniform1f(uniform(name), value);
      }
      gl.uniform1i(uniform('cloudMap'), 3);
      gl.uniform1i(uniform('art'), 1);
      gl.uniform2f(uniform('size'), width, height);
      gl.uniform1f(uniform('fov'), FOV);
      gl.uniform3fv(uniform('camera'), camera);
      gl.uniformMatrix3fv(uniform('view'), false, view);
      gl.uniform3fv(uniform('sun'), sun);
      gl.uniform2f(uniform('maps'), tilesX, tilesZ);
      gl.uniform3fv(uniform('lampAt'), [-margin - 0.5, tilesZ, -0.5, tilesX + margin + 0.5, tilesZ, -0.5]);
      gl.uniform1f(uniform('base'), base);
      gl.uniform1f(uniform('texels'), 128 * share);

      // Drawn into two pictures first, which the blur is made from
      const layers = [6, 7].map(unit => {
        texture(unit, gl.TEXTURE_2D, { TEXTURE_MIN_FILTER: 'LINEAR_MIPMAP_LINEAR', TEXTURE_MAG_FILTER: 'LINEAR', TEXTURE_WRAP_S: 'CLAMP_TO_EDGE', TEXTURE_WRAP_T: 'CLAMP_TO_EDGE' });
        gl.texStorage2D(gl.TEXTURE_2D, 5, gl.RGBA8, width, height);
        return gl.getParameter(gl.TEXTURE_BINDING_2D);
      });
      gl.bindFramebuffer(gl.FRAMEBUFFER, gl.createFramebuffer());
      layers.forEach((image, number) => gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + number, gl.TEXTURE_2D, image, 0));
      gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);

      // In pieces, so that a slow graphics card neither freezes the page nor
      // is reset by the browser for taking too long
      gl.viewport(0, 0, width, height);
      gl.enable(gl.SCISSOR_TEST);
      const pixel = new Uint8Array(4);
      const pieces = Math.ceil(height / STRIP) * 4;
      const jitter = uniform('jitter');
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.CONSTANT_ALPHA, gl.ONE_MINUS_CONSTANT_ALPHA);
      let done;
      const inPieces = async (draw, from, share) => {
        done = 0;
        for (let top = height; top > 0; top -= STRIP) {
          for (let column = 0; column < 4; column += 1) {
            const y = Math.max(0, top - STRIP);
            const x = Math.floor(width * column / 4);
            gl.scissor(x, y, Math.floor(width * (column + 1) / 4) - x, top - y);
            draw();
            gl.readPixels(x, y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
            if (gl.isContextLost()) throw new Error('The graphics card gave up on the scene. Try again.');
            done += 1;
            onProgress(from + done / pieces * share);
            await new Promise(resolve => setTimeout(resolve, 0));
          }
        }
      };
      await inPieces(() => PASSES.forEach((pass, number) => {
        // Each pass is averaged with those before it
        gl.blendColor(0, 0, 0, 1 / (number + 1));
        gl.uniform2fv(jitter, pass);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      }), 0, 0.85);

      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.disable(gl.BLEND);
      gl.useProgram(focus);
      layers.forEach((image, number) => {
        gl.activeTexture(gl.TEXTURE6 + number);
        gl.generateMipmap(gl.TEXTURE_2D);
        gl.uniform1i(gl.getUniformLocation(focus, number ? 'behindLayer' : 'nearLayer'), 6 + number);
      });
      gl.uniform2f(gl.getUniformLocation(focus, 'size'), width, height);
      gl.uniform1f(gl.getUniformLocation(focus, 'reach'), height * BLUR);
      await inPieces(() => gl.drawArrays(gl.TRIANGLES, 0, 3), 0.85, 0.15);
      return await new Promise((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('The picture could not be saved.')), 'image/png'));
    } finally {
      gl.getExtension('WEBGL_lose_context')?.loseContext();
    }
  }

  globalThis.renderMapartScene = renderMapartScene;
})();
