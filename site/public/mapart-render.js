'use strict';

// Draws a finished map art as it hangs in the game: on a wall an arm's length
// away, in front of one of the places of mapart-scenes.js, as shaders show it.
// The world is a grid of blocks traced in a WebGL2 shader. mapart-blocks.png
// holds the game's block textures (16x16 each, below 256 rows of a cloud map that is not used any more).

(() => {
  const { TEXTURES, BLOCKS, SHAPES, WORLD, TALL, FLOOR, scenes, buildScene } = globalThis.mapartScenes;
  const ATLAS = '/mapart-blocks.png?v=2';
  const WIDTH = 2560;
  const HEIGHT = 1440;
  const FOV = Math.tan(27 * Math.PI / 180);
  // How wide the farthest things are blurred, of the height of the picture
  const BLUR = 0.0125;
  // Every pixel is looked at many times, each time with other rays of light. A slow
  // graphics card stops earlier: after so many passes, once the time is up
  const MOST_PASSES = 96;
  const LEAST_PASSES = 4;
  const TIME = 25_000;
  // The rays of each look, the first texture unit for what they meet, and how many
  // rows are drawn at once at most
  const RAYS = 6;
  const HITS = 8;
  const MOST_ROWS = 240;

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
    // How much dust the light of the sun is seen in
    dust: 1,
    exposure: 0.80
  };
  const uniformsOf = values => Object.entries(values).map(([name, value]) => `uniform ${Array.isArray(value) ? 'vec3' : 'float'} ${name};`).join('\n  ');
  const layer = name => TEXTURES.indexOf(name);

  const COMMON = `#version 300 es
  precision highp float;
  precision highp int;
  precision highp sampler2DArray;
  precision highp sampler3D;
  uniform vec2 size;
  uniform float fov;
  uniform int ray;        // which of the rays of a look, see aim
  uniform float strip;    // the lowest row of those drawn at once
  uniform float pass;     // which of the many looks at the scene this is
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
  uniform sampler2D art;
  ${uniformsOf(SKY)}
  vec2 pixel;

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

  // Two chances of this pixel, which over the passes spread out evenly
  vec2 chance(int which) {
    vec3 k = vec3(pixel, float(which) * 7.0 + 1.0);
    vec2 step_ = which == 0 ? vec2(0.92957, 0.86410) : which == 1 ? vec2(0.80325, 0.74669) : which == 2 ? vec2(0.69411, 0.64523) : vec2(0.59980, 0.55756);
    return fract(vec2(hash(k), hash(k + vec3(0.0, 0.0, 3.3))) + pass * step_);
  }
  vec3 onSphere(vec2 r) {
    float y = r.x * 2.0 - 1.0, turn = r.y * 6.2831853, wide = sqrt(max(0.0, 1.0 - y * y));
    return vec3(cos(turn) * wide, y, sin(turn) * wide);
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

  struct Hit { float t; vec3 n; int block; int shape; vec4 color; };

  bool leafy(Hit h) { return h.shape == ${SHAPES.cross} || (texelFetch(blockTable, ivec2(h.block, 0), 0).w & 2u) != 0u; }
  // Leaves let light through, most of it when looked at against the sun
  float facing(Hit h, vec3 n, vec3 d) {
    float through = 0.20 + 0.75 * pow(max(dot(d, sun), 0.0), 4.0);
    return h.shape == ${SHAPES.cross} ? 0.36 + 0.5 * through : leafy(h) ? max(dot(n, sun), 0.0) * 0.62 + through : max(dot(n, sun), 0.0) * 1.35;
  }

  // How the texture stands out: every texel as high as it is bright
  float rise(int number, vec2 texel) {
    vec3 c = texelFetch(blocks, ivec3(clamp(texel, vec2(0), vec2(15)), number), 0).rgb;
    return sqrt(dot(c, vec3(0.3, 0.55, 0.15)));
  }
  vec3 relief(vec3 p, Hit h, float share, out float hollow) {
    uvec4 look = texelFetch(blockTable, ivec2(h.block, 0), 0);
    vec3 n = h.n;
    int number = int(n.y > 0.5 ? look.x : n.y < -0.5 ? look.z : look.y);
    vec2 at = faceUv(fract(p - n * 0.002), n) * 16.0, texel = floor(at), f = at - texel;
    float own = rise(number, texel);
    vec2 before = vec2(rise(number, texel - vec2(1, 0)), rise(number, texel - vec2(0, 1)));
    vec2 after = vec2(rise(number, texel + vec2(1, 0)), rise(number, texel + vec2(0, 1)));
    vec2 slope = (own - before) * smoothstep(0.42, 0.0, f) + (after - own) * smoothstep(0.58, 1.0, f);
    hollow = 1.0 - share * clamp(((before.x + before.y + after.x + after.y) * 0.25 - own) * 2.2, 0.0, 0.45);
    vec3 u = abs(n.y) > 0.5 || n.z > 0.5 ? vec3(1, 0, 0) : n.z < -0.5 ? vec3(-1, 0, 0) : n.x > 0.5 ? vec3(0, 0, -1) : vec3(0, 0, 1);
    vec3 v = abs(n.y) > 0.5 ? vec3(0, 0, 1) : vec3(0, -1, 0);
    return normalize(n - (u * slope.x + v * slope.y) * 2.6 * share);
  }

  // The light that the end of FOCUS turns into this colour of the screen
  vec3 unscreen(vec3 c) {
    vec3 y = min(mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c)), vec3(0.995));
    vec3 a = 2.43 * y - 2.51, b = 0.59 * y - 0.03;
    return (-b - sqrt(max(b * b - 4.0 * a * 0.14 * y, 0.0))) / (2.0 * a);
  }

  // ---------- The rays of one look at the scene

  // The one from the camera; to the sun or, on water, the one mirrored there; one to
  // anywhere around, and from there to the sun; one mirrored by polished blocks; and
  // one to the sun from the air
  const int EYE = 0, FIRST = 1, AROUND = 2, AROUND_SUN = 3, MIRROR = 4, BEAM = 5;
  const int ART = 127;    // the shape that stands for the picture

  uvec4 pack(Hit h) {
    uint side = h.n.x > 0.5 ? 0u : h.n.x < -0.5 ? 1u : h.n.y > 0.5 ? 2u : h.n.y < -0.5 ? 3u : h.n.z > 0.5 ? 4u : 5u;
    return uvec4(floatBitsToUint(h.t), uint(h.block) | uint(h.shape) << 8 | side << 16, packHalf2x16(h.color.rg), packHalf2x16(h.color.ba));
  }
  Hit unpack(uvec4 v) {
    uint side = v.y >> 16;
    vec3 n = vec3(0);
    n[side >> 1] = (side & 1u) == 0u ? 1.0 : -1.0;
    return Hit(uintBitsToFloat(v.x), n, int(v.y & 255u), int(v.y >> 8 & 127u), vec4(unpackHalf2x16(v.z), unpackHalf2x16(v.w)));
  }

  vec3 d;                 // the way the camera looks
  float at;               // how far it is to the water or lava
  bool wet, found, water, block_, cross_;
  vec3 p, start, wave, bump, toSun, there, off;
  float turned, hollow, gloss, metal;

  void look() {
    vec2 jitter = fract(vec2(0.5) + pass * vec2(0.7548777, 0.5698403));
    d = normalize(view * vec3(((pixel - 0.5 + jitter) * 2.0 - size) / size.y * fov, -1.0));
    at = sea > 0.5 && d.y < 0.0 ? (seaLevel - 0.11 - camera.y) / d.y : FAR;
  }

  // What the camera sees there, and where the light goes on to
  void surface(Hit h) {
    wet = at < h.t; found = h.t < FAR;
    water = wet && sea < 1.5; block_ = found && !wet; cross_ = false;
    p = camera + d * (wet ? at : h.t);
    turned = 0.0; hollow = 1.0; gloss = 0.0; metal = 0.0;
    wave = bump = there = vec3(0, 1, 0); toSun = sun; off = d; start = p;
    if (water) {
      // Soft waves, clear at the shore
      float calm = exp(-at / 200.0);
      vec2 w = p.xz + (valueNoise(p.xz * 0.11) - 0.5) * 5.0;
      vec2 e = vec2(0.16, 0.0);
      #define WAVE(q) (valueNoise((q) * vec2(0.23, 0.42)) * 0.62 + valueNoise((q) * vec2(0.75, 1.1) + 7.0) * 0.26 + valueNoise((q) * 2.4) * 0.09 + valueNoise((q) * 6.1) * 0.025)
      float c0 = WAVE(w);
      wave = normalize(vec3((c0 - WAVE(w + e.xy)) * 0.9, 1.0, (c0 - WAVE(w + e.yx)) * 0.9) * vec3(0.35 + calm, 1.0, 0.35 + calm));
      off = reflect(d, wave);
      off.y = abs(off.y) + 0.004;
      off = normalize(off);
      start = p + vec3(0, 0.02, 0);
    } else if (block_ && h.shape != ART) {
      cross_ = h.shape == ${SHAPES.cross};
      // Stone and planks stand out near by
      bump = h.n;
      if (h.shape == 0 && h.t < 70.0) bump = relief(p, h, 1.0 - smoothstep(14.0, 70.0, h.t), hollow);
      turned = dot(h.n, sun) > 0.0 || leafy(h) ? facing(h, bump, d) : 0.0;
      // The sun is no point: the farther a shadow falls the softer it is
      toSun = normalize(sun + onSphere(chance(1)) * 0.022);
      start = p + (cross_ ? vec3(0) : h.n * 0.012) + toSun * 0.004;
      there = normalize((cross_ ? vec3(0, 1, 0) : bump) * 1.002 + onSphere(chance(2)));
      if (!cross_ && dot(there, h.n) < 0.0) there = reflect(there, h.n);
      uvec4 look = texelFetch(blockTable, ivec2(h.block, 1), 0);
      gloss = cross_ ? 0.0 : float(look.z) / 255.0; metal = float(look.w) / 255.0;
      off = normalize(reflect(d, bump) + onSphere(chance(3)) * (1.0 - gloss) * 0.35);
    }
  }
`;

  // Follows one ray of every pixel and keeps what it meets. Apart from the light,
  // as one program for both took the graphics card's compiler half a minute
  const TRACE = `${COMMON}
  uniform highp usampler2D hit0;
  uniform highp usampler2D hit2;
  out uvec4 met;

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


  // Grass and leaves are nowhere of one green, nor is sand or snow; and nothing
  // white throws back all of the light
  vec3 natural(vec3 c, vec3 p, int block) {
    if (texelFetch(blockTable, ivec2(block, 1), 0).x > 0u) return c;
    uint kind = texelFetch(blockTable, ivec2(block, 0), 0).w;
    if ((kind & 12u) != 0u) {
      float wide = valueNoise(p.xz * 0.055 + 3.0), fine = valueNoise(p.xz * 0.31 + p.y * 0.13 + 9.0);
      if ((kind & 4u) != 0u) {
        c = mix(c, vec3(dot(c, vec3(0.3, 0.6, 0.1))) * vec3(1.45, 1.12, 0.42), smoothstep(0.35, 0.95, wide) * 0.42);
        c = mix(c, c * vec3(0.72, 0.92, 0.88), smoothstep(0.55, 0.05, wide) * 0.8);
        c = mix(vec3(dot(c, vec3(0.3, 0.6, 0.1))), c, 0.84) * (0.78 + 0.40 * fine);
      } else c *= mix(vec3(0.86, 0.87, 0.90), vec3(1.04, 1.02, 0.99), 0.55 * wide + 0.45 * fine);
    }
    return c * mix(1.0, 0.66, smoothstep(0.30, 0.85, dot(c, vec3(0.3, 0.6, 0.1))));
  }

  // Where the ray goes, unless this pixel has no use for it
  bool aim(out vec3 from, out vec3 way, out int steps, out float limit) {
    from = camera; way = d; steps = 460; limit = FAR;
    if (ray == EYE) return true;
    ivec2 own = ivec2(gl_FragCoord.xy);
    Hit h = unpack(texelFetch(hit0, own, 0));
    if (h.shape == ART && h.t < FAR) return false;
    surface(h);
    if (ray == FIRST) {
      // A plant does not shade itself
      from = start + (cross_ ? toSun * 0.4 : vec3(0)); way = water ? off : toSun;
      steps = water ? 170 : 120; limit = water ? 260.0 : 130.0;
      return water || turned > 0.0 && sunlight.r > 0.0;
    }
    if (ray == AROUND) {
      from = start + (cross_ ? there * 0.3 : vec3(0)); way = there; steps = 56; limit = 48.0;
      return block_;
    }
    if (ray == AROUND_SUN) {
      Hit m = unpack(texelFetch(hit2, own, 0));
      if (m.t < 0.0 || m.t == FAR || sunlight.r <= 0.0) return false;
      from = start + there * m.t + m.n * 0.012; way = sun; steps = 64; limit = 90.0;
      return facing(m, m.n, there) > 0.0;
    }
    if (ray == MIRROR) {
      from = start; way = off; steps = 90; limit = 110.0;
      return gloss > 0.45 && h.t < 120.0 && dot(off, h.n) > 0.0;
    }
    from = camera + d * min(min(h.t, at), 150.0) * chance(0).y; way = sun; steps = 80; limit = 140.0;
    return sunlight.r > 0.0 && dust > 0.0 && mode < 0.5;
  }

  void main() {
    pixel = gl_FragCoord.xy + vec2(0, strip);
    look();
    vec3 from, way; int steps; float limit;
    if (!aim(from, way, steps, limit)) { met = uvec4(floatBitsToUint(-1.0), 0, 0, 0); return; }
    Hit h = trace(from, way, steps, limit);
    if (h.t < FAR) h.color.rgb = natural(h.color.rgb, from + way * h.t, h.block);
    if (ray == EYE) {
      // The wall: planks at its edges, the picture in front
      vec3 n;
      float t = box(from, way, vec3(0.0, base, 0.0), vec3(maps.x, base + maps.y, 0.0625), n);
      if (t < h.t && n.z > 0.5) h = Hit(t, n, 0, ART, vec4(0));
      else if (t < h.t) h = Hit(t, n, 0, ${SHAPES.slab}, face(${layer('birch_planks')}, faceUv(fract(from + way * t - n * 0.001), n), 0.0));
    }
    met = pack(h);
  }`;

  // Makes light and colour of what the rays have met
  const SHADE = `${COMMON}
  uniform highp usampler2D hit0;
  uniform highp usampler2D hit1;
  uniform highp usampler2D hit2;
  uniform highp usampler2D hit3;
  uniform highp usampler2D hit4;
  uniform highp usampler2D hit5;
  // What is in focus and what is behind it, each times its share of the pixel;
  // with them that share, and how blurred the rest is
  layout(location = 0) out vec4 near;
  layout(location = 1) out vec4 behind;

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

  // Heaps of cloud, thicker below, marched through towards the back
  float cloudAt(vec3 p, float up) {
    vec3 q = p * 0.0125 + vec3(11.0, 0.0, 4.0);
    float d = noise3(q.xzy) * 0.56 + noise3(q.xzy * 2.7 + 5.0) * 0.27 + noise3(q.xzy * 6.9) * 0.17;
    return clamp((d - 0.50 - 0.20 * up * up - 0.10 * smoothstep(0.12, 0.0, up)) * 5.5, 0.0, 1.0);
  }
  vec4 clouds(vec3 o, vec3 d) {
    const float UNDER = 95.0, THICK = 52.0;
    const int STEPS = 14;
    if (d.y < 0.02) return vec4(0);
    float t = (UNDER - o.y) / d.y, last = min((UNDER + THICK - o.y) / d.y, t + 420.0);
    if (t > 2600.0) return vec4(0);
    float s = max(dot(normalize(d.xz), normalize(sun.xz)), 0.0);
    s *= s;
    vec3 body = mix(cloudBody, cloudBodySun, s), edge = mix(cloudEdge, cloudEdgeSun, s);
    float hop = (last - t) / float(STEPS), clear = 1.0;
    vec3 sum = vec3(0);
    t += hop * chance(3).x;
    vec3 toSun = normalize(sun + vec3(0, 0.25, 0));
    for (int i = 0; i < STEPS && clear > 0.03; i++, t += hop) {
      vec3 p = o + d * t;
      float up = (p.y - UNDER) / THICK, thick = cloudAt(p, up);
      if (thick < 0.01) continue;
      float shadow = cloudAt(p + toSun * 11.0, up + toSun.y * 0.2) + cloudAt(p + toSun * 26.0, up + toSun.y * 0.5) * 0.8;
      float bright = exp(-shadow * 1.5);
      float hide = 1.0 - exp(-thick * hop * 0.055);
      sum += mix(body * (0.72 + 0.5 * up), edge * 1.05, bright) * hide * clear;
      clear *= 1.0 - hide;
    }
    float far = exp(-t / 1500.0) * smoothstep(0.02, 0.09, d.y);
    return vec4(sum / max(1.0 - clear, 1e-3), (1.0 - clear) * far);
  }

  // Curtains of light, green below and violet above
  vec3 northernLights(vec3 d) {
    if (aurora <= 0.0 || d.y < 0.03) return vec3(0);
    vec3 sum = vec3(0);
    for (int i = 0; i < 28; i++) {
      float h = (float(i) + hash(vec3(pixel, 3.0))) / 28.0;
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
    // The sun, and the moon with its seas
    vec3 right = normalize(cross(sun, vec3(0, 1, 0)));
    vec3 above = cross(right, sun);
    vec2 q = vec2(dot(d, right), dot(d, above)) / max(dot(d, sun), 0.001) / 0.036;
    float rim = length(q);
    if (dot(d, sun) > 0.0 && rim < 1.0) {
      vec3 face = disc * (moon > 0.5 ? 0.62 + 0.55 * smoothstep(0.30, 0.62, valueNoise(q * 1.7 + 4.0) * 0.6 + valueNoise(q * 4.5) * 0.4) : 1.6);
      c = mix(c, face * (0.75 + 0.25 * sqrt(1.0 - rim * rim)), smoothstep(1.0, 0.95, rim));
    }
    if (cloudy > 0.0) {
      vec4 cloud = clouds(o, d);
      c = mix(c, cloud.rgb, cloud.a * cloudy);
    }
    return c;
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

  vec3 glowOf(Hit h) {
    // Whole blocks shine, or only the bright texels of a lantern
    uvec4 glow = texelFetch(blockTable, ivec2(h.block, 1), 0);
    float most = max(h.color.r, max(h.color.g, h.color.b));
    float shine = float(glow.x) / 32.0;
    if (glow.y == 1u) shine *= smoothstep(0.16, 0.5, most) * step(1.25 * min(h.color.r, h.color.b), most);
    return h.color.rgb * shine;
  }
  vec3 seaLight(vec3 p, vec3 n) { return seaGlow * 0.6 * (0.55 - 0.45 * n.y) * exp(-max(p.y - seaLevel, 0.0) / 11.0); }

  // What a mirror or a far block shows: lit without looking around once more
  vec3 shade(vec3 o, vec3 d, Hit h, float lit) {
    vec3 p = o + d * h.t;
    vec3 light = ambientOf(h.n) * 0.85 + sunlight * lit * facing(h, h.n, d) + lamplight(p, h.n) * 0.85 + seaLight(p, h.n);
    return haze(h.color.rgb * light + glowOf(h), o, d, h.t);
  }


  vec3 render(out float blurred) {
    ivec2 own = ivec2(gl_FragCoord.xy - vec2(0, strip));
    vec3 o = camera;
    Hit h = unpack(texelFetch(hit0, own, 0));
    surface(h);
    blurred = 0.0;
    if (block_ && h.shape == ART) {
      vec2 q = vec2(p.x / maps.x, 1.0 - (p.y - base) / maps.y);
      vec3 picture = textureLod(art, q, max(0.0, log2(texels * h.t * 2.0 * fov / size.y))).rgb;
      // Kept close to its true colours: the lamps only tint it
      vec3 tint = min(vec3(0.95, 0.93, 0.93) + lamplight(p, h.n) * 0.10, vec3(1.08));
      return unscreen(min(picture * tint, 1.0));
    }
    // As a lens focused on the wall sees it: more the farther behind it
    float depth = max(-d.z, 0.5) * min(at, h.t);
    blurred = wet || found ? max(0.0, 1.0 - (camera.z + 1.0) / max(depth, 0.001)) : 1.0;

    // What a mirror shows, or the sky behind everything
    Hit m = Hit(-1.0, vec3(0, 1, 0), 0, 0, vec4(0));
    if (water) m = unpack(texelFetch(hit1, own, 0));
    else if (block_) m = unpack(texelFetch(hit4, own, 0));
    bool open = !wet && !found;
    vec3 other = vec3(0), c = vec3(0);
    if (open || m.t == FAR) {
      other = heaven(open ? o : p, off);
      if (water) other += disc * 1.36 * pow(max(dot(off, sun), 0.0), 520.0);
    } else if (m.t >= 0.0) other = shade(start, off, m, 0.6);

    if (open) c = other;
    else if (water) {
      float fresnel = 0.03 + 0.97 * pow(1.0 - max(dot(-d, wave), 0.0), 4.5);
      vec3 deep = waterTint * (0.75 + 0.5 * valueNoise(p.xz * 0.21));
      if (found) deep = mix(deep, h.color.rgb * (ambient + sunlight * 0.25 + lamplight(o + d * h.t, h.n)) * vec3(0.55, 0.85, 1.0), exp(-(h.t - at) * 0.38));
      c = haze(mix(deep, other, fresnel), o, d, at * 0.8);
    } else if (wet) {
      vec2 q = p.xz + (valueNoise(p.xz * 0.15) - 0.5) * 3.0;
      vec3 texel = face(${layer('lava_still')}, fract(p.xz), detail(at)).rgb;
      c = haze(texel * (1.5 + 1.3 * valueNoise(q * 0.22)), o, d, at);
    } else {
      bool sunny = unpack(texelFetch(hit1, own, 0)).t == FAR;
      // The light from around: of the sky where it is open, else of the blocks
      // there, in their colour and as the sun lights them
      Hit a = unpack(texelFetch(hit2, own, 0));
      vec3 air = ambient * (0.80 + 0.55 * there.y);
      if (mode < 0.5) air = air * 0.80 + skyColor(normalize(vec3(there.x, abs(there.y) + 0.05, there.z))) * 0.42;
      vec3 light = there.y < -0.05 ? ambient * 0.5 : air;
      if (a.t < FAR) {
        vec3 back = a.color.rgb * (ambientOf(a.n) * 0.55 + lamplight(start + there * a.t, a.n)) + min(glowOf(a), vec3(1.2)) * 0.5;
        if (unpack(texelFetch(hit3, own, 0)).t == FAR) back += a.color.rgb * sunlight * facing(a, a.n, there);
        light = mix(air, back, mode < 0.5 ? 1.0 : exp(-a.t / 9.0));
      }
      float ao = cross_ ? 0.62 + 0.38 * fract(p.y) : h.t < 150.0 ? mix(1.0, corners(p, h.n), 0.55) : 0.9;
      light *= cross_ ? 1.0 : 1.12;
      if (sunny) light += sunlight * turned;
      light = (light + lamplight(p, h.n) * mix(1.0, max(dot(bump, h.n), 0.0), 0.8)) * ao * hollow + seaLight(p, h.n);
      c = h.color.rgb * light + glowOf(h);
      // Polished stone, ice and metal mirror what is around them, rough ones a little
      if (gloss > 0.0) {
        float skim = pow(1.0 - max(dot(-d, bump), 0.0), 5.0);
        vec3 tint = mix(vec3(0.04 + 0.5 * gloss * skim), h.color.rgb * 1.25, metal);
        if (sunny) {
          float tight = mix(12.0, 380.0, gloss * gloss);
          c += sunlight * tint * pow(max(dot(normalize(sun - d), bump), 0.0), tight) * (tight + 8.0) * 0.06;
        }
        c = c * (1.0 - metal * 0.75) + min(other, vec3(6.0)) * tint * gloss * (1.0 + 2.0 * skim);
      }
      c = haze(c, o, d, h.t);
    }

    // Sunbeams: light that dust throws towards the camera, where no shadow falls
    if (unpack(texelFetch(hit5, own, 0)).t == FAR) {
      float throws = 0.10 + 0.19 / pow(1.36 - 1.2 * dot(d, sun), 1.5);
      c += sunlight * throws * dust * min(min(h.t, at), 150.0) * 0.00062;
    }

    // Light spilling over the lens, less in front of the wall
    float s = max(dot(d, sun), 0.0);
    c += flare * (pow(s, 90.0) * 0.36 + pow(s, 12.0) * 0.05) * (block_ && h.t < 24.0 ? 0.30 : 1.0);
    for (int i = 0; i < 2; i++) {
      vec3 to = lampAt[i] + vec3(0, 0.22, 0) - o;
      float along = dot(to, d);
      if (min(h.t, at) < along - 0.5) continue;
      float miss = length(to - d * along);
      c += lampHalo * 0.0055 / (miss * miss + 0.03);
    }
    return c * exposure;
  }

  void main() {
    pixel = gl_FragCoord.xy;
    look();
    float blurred;
    vec3 c = max(render(blurred), 0.0);
    // Pressed together, so that one bright ray does not outweigh all others
    c /= 1.0 + max(c.r, max(c.g, c.b));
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

  // Back to the light that was pressed together
  vec3 open_(vec3 c) { return c / max(1.0 - max(c.r, max(c.g, c.b)), 0.02); }
  vec3 all_(vec2 at, float lod) { return textureLod(nearLayer, at, lod).rgb + textureLod(behindLayer, at, lod).rgb; }
  vec3 toScreen(vec3 c) {
    c = clamp((c * (2.51 * c + 0.03)) / (c * (2.43 * c + 0.59) + 0.14), 0.0, 1.0);
    return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
  }

  void main() {
    vec2 at = gl_FragCoord.xy / size;
    vec4 near = texelFetch(nearLayer, ivec2(gl_FragCoord.xy), 0);
    vec4 own = texelFetch(behindLayer, ivec2(gl_FragCoord.xy), 0);
    float open = 1.0 - near.a;
    vec3 c = near.a > 0.002 ? open_(near.rgb / near.a) * near.a : vec3(0);
    if (open > 0.002) {
      float radius = own.a / open * reach;
      vec3 sum = open_(own.rgb / open) * open * 0.02;
      float all = open * 0.02;
      const int COUNT = 160;
      float lod = max(0.0, log2(radius * 0.14));
      for (int i = 0; i < COUNT; i++) {
        float far = sqrt((float(i) + 0.5) / float(COUNT)) * radius, turn = float(i) * 2.39996323;
        vec2 q = at + vec2(cos(turn), sin(turn)) * far / size;
        float share = 1.0 - textureLod(nearLayer, q, lod).a;
        if (share < 0.004) continue;
        vec4 other = textureLod(behindLayer, q, lod);
        vec3 color = open_(other.rgb / share);
        // Only what is itself blurred this widely reaches here
        float weight = share * smoothstep(far - 1.5, far + 0.5, other.a / share * reach);
        sum += color * weight;
        all += weight;
      }
      c += sum / all * open;
    }
    // Bright things glow a little in the lens; the picture itself stays as it is
    vec3 bloom = vec3(0);
    for (int i = 0; i < 24; i++) {
      float far = sqrt((float(i) + 0.5) / 24.0) * size.y * 0.055, turn = float(i) * 2.39996323;
      bloom += max(open_(all_(at + vec2(cos(turn), sin(turn)) * far / size, 4.5)) - 0.9, 0.0);
    }
    c += min(bloom / 24.0, vec3(3.0)) * 0.10 * open;
    vec2 q = at - 0.5;
    c *= 1.0 - dot(q, q) * 0.34 * open;
    c = toScreen(c);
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

  // How much a block mirrors, and whether it is of metal
  const GLOSS = [
    [/^(gold_block)$/, 0.75, 1], [/^(packed_ice)$/, 0.62], [/^(obsidian|crying_obsidian|amethyst_block|magenta_stained_glass|window)$/, 0.6],
    [/^(polished_|smooth_stone|deepslate_tiles|dark_prismarine|purpur)/, 0.48], [/concrete$/, 0.32],
    [/(bricks|deepslate|calcite|blackstone|basalt|andesite|stone|terracotta|sandstone|planks|_log|_stem)/, 0.18], [/^(snow|snowy_grass|clay)$/, 0.24]
  ];

  // What grows green, and what lies loose
  const GREEN = /^(grass|moss_block|short_grass|fern|azalea_plant)$|(?<!cherry)_leaves$/;
  const LOOSE = /^(sand|snow|snowy_grass|gravel|dirt|soul_sand|end_stone|cherry_leaves)$/;

  /** For each block its textures (top, side, bottom), whether it has holes (1) lets light through (2), grows green (4) or lies loose (8), its glow and its gloss. */
  function blockTable() {
    const table = new Uint8Array(2 * 256 * 4);
    BLOCKS.forEach((block, number) => {
      if (!block) return;
      table.set([...block.textures.map(layer), (block.holes ? 1 : 0) + (block.leaves ? 2 : 0) + (GREEN.test(block.name) ? 4 : LOOSE.test(block.name) ? 8 : 0)], number * 4);
      const [, gloss = 0, metal = 0] = GLOSS.find(([names]) => names.test(block.name)) || [];
      table.set([Math.round((block.shine || 0) * 32), block.partly ? 1 : 0, Math.round(255 * gloss), metal * 255], 1024 + number * 4);
    });
    return table;
  }

  /** The block textures one after another. */
  async function loadTextures() {
    const image = new Image();
    image.src = ATLAS;
    await image.decode().catch(() => { throw new Error('The block textures could not be loaded.'); });
    const canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    context.drawImage(image, 0, 0);
    const blocks = new Uint8Array(TEXTURES.length * 1024);
    TEXTURES.forEach((_, number) => {
      const own = context.getImageData(number % 16 * 16, 256 + (number >> 4) * 16, 16, 16).data;
      // Holes take the average colour: they would darken the smaller sizes
      const sum = [0, 0, 0, 0];
      for (let at = 0; at < 1024; at += 4) if (own[at + 3] > 127) [0, 1, 2].forEach(axis => { sum[axis] += own[at + axis]; sum[3] += axis ? 0 : 1; });
      for (let at = 0; at < 1024; at += 4) if (own[at + 3] <= 127) own.set([...sum.slice(0, 3).map(value => value / Math.max(1, sum[3])), 0], at);
      blocks.set(own, number * 1024);
    });
    return blocks;
  }

  /**
   * Where the camera stands and looks: each time from another side, height and
   * distance, with the whole picture large and in sight and the land beside it.
   */
  function placeCamera(tilesX, tilesZ, aspect, random = Math.random) {
    const between = (low, high) => low + (high - low) * random();
    const radians = Math.PI / 180;
    const base = 1;
    const middle = [tilesX / 2, base + tilesZ / 2, 0];
    // The land opens to the right of the picture (1) or to the left of it
    const side = random() < 0.5 ? -1 : 1;
    const around = side * between(-14, 30) * radians;
    const above = between(-5, 11) * radians;
    const near = random();
    // From above the picture hangs lower, so that the horizon stays in sight
    const aim = [-side * between(0.2, 0.42), between(-0.2, 0.06) - Math.max(0, above) * 0.8];
    let away = Math.max(tilesZ / (2 * FOV * (0.48 + 0.2 * near)), tilesX * Math.cos(around) / (2 * FOV * aspect * (0.42 + 0.14 * near)), 1.4);
    for (;;) {
      const camera = [
        middle[0] + away * Math.sin(around) * Math.cos(above),
        Math.max(1.4, middle[1] + away * Math.sin(above)),
        away * Math.cos(around) * Math.cos(above)
      ];
      let heading = -around;
      let pitch = 0;
      let view;
      const project = point => {
        const [x, y, z] = [0, 3, 6].map(row => point.reduce((sum, value, axis) => sum + (value - camera[axis]) * view[row + axis], 0));
        return [x / -z / (FOV * aspect), y / -z / FOV];
      };
      // Turned until the picture is where it should be, and as far as its corners allow
      const wanted = [...aim];
      let spill = 0;
      for (let turn = 0; turn < 24; turn += 1) {
        const [sin, cos, rise, flat] = [Math.sin(heading), Math.cos(heading), Math.sin(pitch), Math.cos(pitch)];
        view = [cos, 0, sin, -sin * rise, flat, cos * rise, -sin * flat, -rise, cos * flat];
        const corners = [0, tilesX].flatMap(x => [base, base + tilesZ].map(y => project([x, y, 0])));
        const at = project(middle);
        spill = 0;
        [0.93, 0.9].forEach((edge, axis) => {
          const over = Math.max(0, ...corners.map(corner => corner[axis] - edge));
          const under = Math.max(0, ...corners.map(corner => -edge - corner[axis]));
          wanted[axis] += under - over;
          spill = Math.max(spill, over, under);
        });
        heading += Math.atan((at[0] - wanted[0]) * FOV * aspect) * 0.8;
        pitch += Math.atan((at[1] - wanted[1]) * FOV) * 0.8;
      }
      if (spill > 0.01) { away *= 1.06; continue; }
      // The wall is wider than the picture where that leaves the sun in sight
      const margin = (tilesX / 2 + 2) / (FOV * aspect * away) < 0.65 ? 1 : 0;
      // The way beside the wall where a scene has its best view
      const lookout = heading + side * Math.atan(0.63 * FOV * aspect);
      return { base, margin, camera, lookout, side, view, project };
    }
  }

  /** Whether nothing stands between the camera and the picture. */
  function seesPicture(world, camera, tilesX, tilesZ, base) {
    const filled = (x, y, z) => {
      const [i, j, k] = [Math.floor(x) + WORLD / 2, Math.floor(y) - FLOOR, Math.floor(z) + WORLD / 2];
      return i >= 0 && i < WORLD && k >= 0 && k < WORLD && j >= 0 && j < TALL && world[(j * WORLD + k) * WORLD + i] < 32768;
    };
    for (const x of [-0.4, 0, 0.4]) for (const y of [-0.4, 0, 0.4]) for (const z of [-0.4, 0, 0.4]) if (filled(camera[0] + x, camera[1] + y, camera[2] + z)) return false;
    const [wide, high] = [Math.max(6, tilesX * 2), Math.max(6, tilesZ * 2)];
    for (let row = 0; row <= high; row += 1) for (let column = 0; column <= wide; column += 1) {
      const way = [0.02 + (tilesX - 0.04) * column / wide - camera[0], base + 0.02 + (tilesZ - 0.04) * row / high - camera[1], 0.02 - camera[2]];
      const steps = Math.ceil(Math.hypot(...way) * 8);
      for (let step = 0; step < steps; step += 1) if (filled(...camera.map((value, axis) => value + way[axis] * step / steps))) return false;
    }
    return true;
  }

  /**
   * Renders the picture on its wall into a canvas.
   *   picture   an image or canvas of tilesX * 128 by tilesZ * 128 pixels
   *   scene     where the wall stands, one of mapartScenes.scenes by its name, or a
   *             place of mapart-places.js
   *   random    chooses the view, another one each time
   */
  async function renderMapartScene(picture, tilesX, tilesZ, { scene = 'coast', width = WIDTH, height = HEIGHT, time = TIME, random = Math.random, onProgress = () => {} } = {}) {
    const place = typeof scene === 'string' ? scenes[scene] : scene;
    if (!place) throw new Error('There is no such scene.');
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const gl = canvas.getContext('webgl2', { antialias: false, alpha: false, depth: false, preserveDrawingBuffer: true, powerPreference: 'high-performance' });
    if (!gl) throw new Error('This browser cannot draw the scene (WebGL 2 is off).');
    try {
      const [tracer, shader, focus] = await Promise.all([TRACE, SHADE, FOCUS].map(source => compile(gl, source)));
      // The sun by its turn from the best view, in degrees, and its height
      const sky = { ...SKY, ...place.sky };
      const [turn, rise] = [place.sun[0] * Math.PI / 180, place.sun[1]];
      const long = Math.hypot(1, rise);
      let shot;
      // The land is laid out for the view; another one when something hides the picture
      for (let left = 8; !shot && left; left -= 1) {
        const { base, margin, camera, lookout, side, view } = placeCamera(tilesX, tilesZ, width / height, random);
        const toSun = lookout + side * turn;
        const sun = [Math.sin(toSun) / long, rise / long, -Math.cos(toSun) / long];
        const built = buildScene(scene, { tilesX, tilesZ, margin, camera, lookout, side, sun });
        if (left === 1 || seesPicture(built.world, camera, tilesX, tilesZ, base)) shot = { ...built, base, margin, camera, view, sun };
      }
      const { world, light, base, margin, camera, view, sun } = shot;

      gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

      const blocks = await loadTextures();
      const texture = (unit, target, options) => {
        gl.activeTexture(gl.TEXTURE0 + unit);
        gl.bindTexture(target, gl.createTexture());
        for (const [name, value] of Object.entries(options)) gl.texParameteri(target, gl[name], gl[value]);
      };
      const sharp = { TEXTURE_MIN_FILTER: 'NEAREST', TEXTURE_MAG_FILTER: 'NEAREST' };
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      texture(0, gl.TEXTURE_3D, sharp);
      gl.texImage3D(gl.TEXTURE_3D, 0, gl.R16UI, WORLD, WORLD, TALL, 0, gl.RED_INTEGER, gl.UNSIGNED_SHORT, world);
      texture(4, gl.TEXTURE_3D, { TEXTURE_MIN_FILTER: 'LINEAR', TEXTURE_MAG_FILTER: 'LINEAR', TEXTURE_WRAP_S: 'CLAMP_TO_EDGE', TEXTURE_WRAP_T: 'CLAMP_TO_EDGE', TEXTURE_WRAP_R: 'CLAMP_TO_EDGE' });
      gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA4, WORLD, WORLD, TALL, 0, gl.RGBA, gl.UNSIGNED_SHORT_4_4_4_4, light);
      texture(5, gl.TEXTURE_2D, sharp);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8UI, 256, 2, 0, gl.RGBA_INTEGER, gl.UNSIGNED_BYTE, blockTable());
      texture(2, gl.TEXTURE_2D_ARRAY, { TEXTURE_MIN_FILTER: 'NEAREST_MIPMAP_LINEAR', TEXTURE_MAG_FILTER: 'NEAREST', TEXTURE_WRAP_S: 'CLAMP_TO_EDGE', TEXTURE_WRAP_T: 'CLAMP_TO_EDGE' });
      gl.texImage3D(gl.TEXTURE_2D_ARRAY, 0, gl.SRGB8_ALPHA8, 16, 16, TEXTURES.length, 0, gl.RGBA, gl.UNSIGNED_BYTE, blocks);
      gl.generateMipmap(gl.TEXTURE_2D_ARRAY);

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

      for (const program of [tracer, shader]) {
        gl.useProgram(program);
        const uniform = name => gl.getUniformLocation(program, name);
        gl.uniform1i(uniform('world'), 0);
        gl.uniform1i(uniform('blockLight'), 4);
        gl.uniform1i(uniform('blockTable'), 5);
        gl.uniform1i(uniform('blocks'), 2);
        for (const [name, value] of Object.entries(sky)) {
          if (Array.isArray(value)) gl.uniform3fv(uniform(name), value);
          else gl.uniform1f(uniform(name), value);
        }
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
        for (let ray = 0; ray < RAYS; ray += 1) gl.uniform1i(uniform(`hit${ray}`), HITS + ray);
      }

      // Drawn into two pictures first, which the blur is made from
      const fine = gl.getExtension('EXT_color_buffer_float') || gl.getExtension('EXT_color_buffer_half_float');
      const layers = [6, 7].map(unit => {
        texture(unit, gl.TEXTURE_2D, { TEXTURE_MIN_FILTER: 'LINEAR_MIPMAP_LINEAR', TEXTURE_MAG_FILTER: 'LINEAR', TEXTURE_WRAP_S: 'CLAMP_TO_EDGE', TEXTURE_WRAP_T: 'CLAMP_TO_EDGE' });
        gl.texStorage2D(gl.TEXTURE_2D, 7, fine ? gl.RGBA16F : gl.RGBA8, width, height);
        return gl.getParameter(gl.TEXTURE_BINDING_2D);
      });
      const target = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, target);
      layers.forEach((image, number) => gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + number, gl.TEXTURE_2D, image, 0));
      gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);

      // What each ray has met, for the rows drawn at once
      const nothing = gl.createTexture();
      const met = Array.from({ length: RAYS }, (_, ray) => {
        texture(HITS + ray, gl.TEXTURE_2D, sharp);
        gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32UI, width, MOST_ROWS);
        const image = gl.getParameter(gl.TEXTURE_BINDING_2D);
        const buffer = gl.createFramebuffer();
        gl.bindFramebuffer(gl.FRAMEBUFFER, buffer);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, image, 0);
        return { image, buffer };
      });
      const bind = (ray, image) => { gl.activeTexture(gl.TEXTURE0 + HITS + ray); gl.bindTexture(gl.TEXTURE_2D, image); };
      bind(0, nothing);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32UI, 1, 1);
      for (const name of ['TEXTURE_MIN_FILTER', 'TEXTURE_MAG_FILTER']) gl.texParameteri(gl.TEXTURE_2D, gl[name], gl.NEAREST);
      const places = Object.fromEntries([[tracer, 'ray'], [tracer, 'pass'], [tracer, 'strip'], [shader, 'pass'], [shader, 'strip']]
        .map(([program, name]) => [(program === tracer ? 'trace ' : 'shade ') + name, gl.getUniformLocation(program, name)]));
      const lookOnce = (number, y, high) => {
        gl.disable(gl.BLEND);
        gl.useProgram(tracer);
        gl.uniform1f(places['trace pass'], number);
        gl.uniform1f(places['trace strip'], y);
        gl.viewport(0, 0, width, MOST_ROWS);
        gl.scissor(0, 0, width, high);
        // None may be read while it is written
        met.forEach((_, ray) => bind(ray, nothing));
        met.forEach(({ image, buffer }, ray) => {
          gl.bindFramebuffer(gl.FRAMEBUFFER, buffer);
          gl.uniform1i(places['trace ray'], ray);
          gl.drawArrays(gl.TRIANGLES, 0, 3);
          bind(ray, image);
        });
        gl.enable(gl.BLEND);
        gl.useProgram(shader);
        gl.uniform1f(places['shade pass'], number);
        gl.uniform1f(places['shade strip'], y);
        gl.bindFramebuffer(gl.FRAMEBUFFER, target);
        gl.viewport(0, 0, width, height);
        gl.scissor(0, y, width, high);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      };

      // In pieces, so that a slow graphics card neither freezes the page nor
      // is reset by the browser for taking too long
      gl.viewport(0, 0, width, height);
      gl.enable(gl.SCISSOR_TEST);
      const pixel = new Float32Array(4);
      const bytes = new Uint8Array(4);
      const breath = () => new Promise(resolve => {
        const { port1, port2 } = new MessageChannel();
        port1.onmessage = resolve;
        port2.postMessage(0);
      });
      // As many rows at once as the card draws in a tenth of a second
      let rows = 48;
      const inPieces = async (draw, screen, onPiece = () => {}) => {
        for (let top = height; top > 0;) {
          const y = Math.max(0, top - rows);
          const since = performance.now();
          draw(y, top - y);
          if (fine && !screen) gl.readPixels(0, y, 1, 1, gl.RGBA, gl.FLOAT, pixel);
          else gl.readPixels(0, y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
          if (gl.isContextLost()) throw new Error('The graphics card gave up on the scene. Try again.');
          const took = performance.now() - since;
          rows = Math.round(Math.max(8, Math.min(MOST_ROWS, rows * Math.max(0.4, Math.min(2, 100 / Math.max(took, 1))))));
          onPiece(1 - y / height);
          top = y;
          await breath();
        }
      };
      gl.blendFunc(gl.CONSTANT_ALPHA, gl.ONE_MINUS_CONSTANT_ALPHA);
      const began = performance.now();
      // Eight bits hold no finer mean than that of a few passes
      const most = fine ? MOST_PASSES : 8;
      for (let number = 0; number < most; number += 1) {
        const spent = performance.now() - began;
        if (number >= LEAST_PASSES && spent * (number + 1) / number > time) break;
        // Each pass is averaged with those before it
        gl.blendColor(0, 0, 0, 1 / (number + 1));
        await inPieces((y, high) => lookOnce(number, y, high), false, part => {
          const share = (number + part) / most;
          onProgress(0.95 * Math.max(share, number >= LEAST_PASSES ? Math.min(1, (performance.now() - began) / time) : 0));
        });
      }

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
      rows = 48;
      await inPieces((y, high) => { gl.scissor(0, y, width, high); gl.drawArrays(gl.TRIANGLES, 0, 3); }, true, part => onProgress(0.95 + 0.05 * part));
      return await new Promise((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('The picture could not be saved.')), 'image/png'));
    } finally {
      gl.getExtension('WEBGL_lose_context')?.loseContext();
    }
  }

  globalThis.renderMapartScene = renderMapartScene;
  globalThis.mapartScenes.placeCamera = placeCamera;
  globalThis.mapartScenes.seesPicture = seesPicture;
})();
