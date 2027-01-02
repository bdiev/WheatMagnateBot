'use strict';

/**
 * Whoever flies over a map (see vandora.js and the Area Explorer in app.js):
 * where it was is known every half second or so, and comes in bursts. It is
 * shown a little late instead, gliding along the way it really took, with an
 * arrow to where it is heading and the last of its way fading behind it.
 */

// Further apart in time, or faster than anything flies: no line from one to the other
const MAP_MOVER_GAP_MS = 6_000;
const MAP_MOVER_JUMP_SPEED = 250;
// Slower than this, in blocks a second, it stands: it looks where it looks
const MAP_MOVER_MOVING = 3;

/** lag: how late it is shown, longer than the reports ever are apart. */
function createMapMover({ lag, trailMs = 30_000 }) {
  let samples = [];
  let offsets = [];
  let heading = 0;

  const broken = (a, b) => b.at - a.at > MAP_MOVER_GAP_MS || Math.hypot(b.x - a.x, b.z - a.z) > MAP_MOVER_JUMP_SPEED * Math.max(1, (b.at - a.at) / 1000);

  function place(time) {
    if (time <= samples[0].at) return samples[0];
    for (let i = samples.length - 1; i >= 0; i -= 1) {
      const a = samples[i];
      if (a.at > time) continue;
      const b = samples[i + 1];
      if (!b || broken(a, b)) return a;
      const part = (time - a.at) / (b.at - a.at);
      return { x: a.x + (b.x - a.x) * part, z: a.z + (b.z - a.z) * part, yaw: a.yaw };
    }
    return samples[0];
  }

  return {
    clear() { samples = []; offsets = []; },
    /** [{ at, x, z, yaw }], oldest first; at by the clock of whoever reports. What is known already is left out. */
    add(points, now = Date.now()) {
      const fresh = points.filter(point => Number.isFinite(point.x) && Number.isFinite(point.z) && point.at > (samples.at(-1)?.at ?? -Infinity));
      if (!fresh.length) return;
      samples.push(...fresh);
      const newest = samples.at(-1).at;
      samples = samples.filter(point => newest - point.at < trailMs + lag + 5_000);
      // Between the two clocks, by the report that was the quickest to come
      offsets = [...offsets.slice(-11), newest - now];
    },
    /** What to draw now, or null: { x, z, heading, speed, trail: [{ x, z, age: 0 to 1, gap }], active }. */
    at(now = Date.now()) {
      if (!samples.length) return null;
      const time = now + Math.max(...offsets) - lag;
      const here = place(time);
      const before = place(time - 300);
      const after = place(time + 300);
      const dx = after.x - before.x;
      const dz = after.z - before.z;
      const speed = Math.hypot(dx, dz) / 0.6;
      const moving = speed > MAP_MOVER_MOVING && speed < MAP_MOVER_JUMP_SPEED;
      // Up on the map is north; Minecraft's yaw: 0 = south, 90 = west, 180 = north
      if (moving) heading = Math.atan2(dx, -dz);
      else if (Number.isFinite(here.yaw)) heading = (here.yaw + 180) * Math.PI / 180;
      const trail = [];
      let last = null;
      const step = (point, at) => {
        trail.push({ x: point.x, z: point.z, age: Math.max(0, (time - at) / trailMs), gap: Boolean(last && broken(last, { ...point, at })) });
        last = { x: point.x, z: point.z, at };
      };
      const from = time - trailMs;
      if (samples[0].at < from) step(place(from), from);
      for (const sample of samples) if (sample.at >= from && sample.at < time) step(sample, sample.at);
      if (trail.length) step(here, time);
      const moved = trail.some(point => point.x !== here.x || point.z !== here.z);
      return { x: here.x, z: here.z, heading, speed: moving ? speed : 0, trail: moved ? trail : [], active: moved || time < samples.at(-1).at };
    }
  };
}

/** project(x, z) gives the place on the canvas. */
function drawMapMover(ctx, mover, project, { color, outline }) {
  ctx.save();
  ctx.lineJoin = 'round';
  for (const [under, style] of [[2.5, outline], [0, color]]) {
    ctx.strokeStyle = style;
    for (let i = 1; i < mover.trail.length; i += 1) {
      const a = mover.trail[i - 1];
      const b = mover.trail[i];
      if (b.gap) continue;
      const fresh = Math.max(0, 1 - a.age);
      ctx.globalAlpha = (under ? 0.35 : 0.9) * fresh;
      ctx.lineWidth = 1.5 + 2.5 * fresh + under;
      ctx.beginPath();
      ctx.moveTo(...project(a.x, a.z));
      ctx.lineTo(...project(b.x, b.z));
      ctx.stroke();
    }
  }
  ctx.globalAlpha = 1;
  ctx.translate(...project(mover.x, mover.z));
  ctx.rotate(mover.heading);
  if (mover.speed) {
    // Where it is heading, as a beam of light
    const beam = ctx.createLinearGradient(0, -8, 0, -52);
    beam.addColorStop(0, color);
    beam.addColorStop(1, 'transparent');
    ctx.globalAlpha = 0.45;
    ctx.fillStyle = beam;
    ctx.beginPath();
    ctx.moveTo(-3, -6);
    ctx.lineTo(-15, -52);
    ctx.lineTo(15, -52);
    ctx.lineTo(3, -6);
    ctx.closePath();
    ctx.fill();
    ctx.globalAlpha = 1;
  }
  ctx.fillStyle = color;
  ctx.strokeStyle = outline;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(0, -12);
  ctx.lineTo(8, 8);
  ctx.lineTo(0, 4);
  ctx.lineTo(-8, 8);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}

/** How long to wait between two pictures of something moving. */
const mapMoverFrameMs = () => (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 1_000 : 33);
