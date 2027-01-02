'use strict';

/**
 * The player's box against the blocks around it, as the game moves it: each
 * step is shortened to what the blocks allow, up and down first, then along the
 * longer of the two other ways. A step cut here needs no cutting by the server,
 * so to it nothing was ever run into.
 *
 * A chunk the bot does not have counts as solid: never fly into the unknown.
 */

const HALF_WIDTH = 0.3;
const HEIGHT = 1.8;
const EPSILON = 1e-7;
const FULL_BLOCK = [[0, 0, 0, 1, 1, 1]];
const NO_BOXES = [];

function createCollision(bot) {
  const Block = require('prismarine-block')(bot.registry);
  const shapes = new Map();
  const cursor = { x: 0, y: 0, z: 0 };

  function minY() { return Number.isFinite(bot.game?.minY) ? bot.game.minY : 0; }
  function maxY() { return minY() + (Number(bot.game?.height) || 256); }

  function column(x, z) {
    return bot.world.getColumn(Math.floor(x) >> 4, Math.floor(z) >> 4);
  }

  /** Block state id at whole coordinates; null where the chunk is not loaded. */
  function stateAt(x, y, z) {
    if (y < minY() || y >= maxY()) return 0;
    const chunk = column(x, z);
    if (!chunk) return null;
    cursor.x = x & 15; cursor.y = y; cursor.z = z & 15;
    return chunk.getBlockStateId(cursor);
  }

  function shapeOf(state) {
    if (state === 0) return NO_BOXES;
    if (state === null) return FULL_BLOCK;
    let shape = shapes.get(state);
    if (!shape) {
      shape = Block.fromStateId(state, 0)?.shapes || NO_BOXES;
      shapes.set(state, shape);
    }
    return shape;
  }

  /** Block boxes touching the space from (x1, y1, z1) to (x2, y2, z2). */
  function boxesIn(x1, y1, z1, x2, y2, z2) {
    // Above everything there is to hit: the whole cruise
    if (y1 >= maxY() + 1) return NO_BOXES;
    const found = [];
    for (let x = Math.floor(x1); x <= Math.floor(x2); x += 1) {
      for (let z = Math.floor(z1); z <= Math.floor(z2); z += 1) {
        // A fence or a wall reaches half a block into the one above
        for (let y = Math.floor(y1) - 1; y <= Math.floor(y2); y += 1) {
          for (const box of shapeOf(stateAt(x, y, z))) {
            found.push([x + box[0], y + box[1], z + box[2], x + box[3], y + box[4], z + box[5]]);
          }
        }
      }
    }
    return found;
  }

  function clip(boxes, player, axis, delta) {
    if (delta === 0) return 0;
    const a = (axis + 1) % 3;
    const b = (axis + 2) % 3;
    for (const box of boxes) {
      if (player[a + 3] <= box[a] + EPSILON || player[a] >= box[a + 3] - EPSILON) continue;
      if (player[b + 3] <= box[b] + EPSILON || player[b] >= box[b + 3] - EPSILON) continue;
      if (delta > 0 && player[axis + 3] <= box[axis] + EPSILON) {
        delta = Math.min(delta, Math.max(0, box[axis] - player[axis + 3]));
      } else if (delta < 0 && player[axis] >= box[axis + 3] - EPSILON) {
        delta = Math.max(delta, Math.min(0, box[axis + 3] - player[axis]));
      }
    }
    return delta;
  }

  function playerBox(pos) {
    return [pos.x - HALF_WIDTH, pos.y, pos.z - HALF_WIDTH, pos.x + HALF_WIDTH, pos.y + HEIGHT, pos.z + HALF_WIDTH];
  }

  /** What of the step (dx, dy, dz) the blocks leave. */
  function move(pos, dx, dy, dz) {
    const player = playerBox(pos);
    const boxes = boxesIn(
      player[0] + Math.min(0, dx), player[1] + Math.min(0, dy), player[2] + Math.min(0, dz),
      player[3] + Math.max(0, dx), player[4] + Math.max(0, dy), player[5] + Math.max(0, dz)
    );
    if (!boxes.length) return { x: dx, y: dy, z: dz };
    const step = [dx, dy, dz];
    for (const axis of Math.abs(dx) < Math.abs(dz) ? [1, 2, 0] : [1, 0, 2]) {
      step[axis] = clip(boxes, player, axis, step[axis]);
      player[axis] += step[axis];
      player[axis + 3] += step[axis];
    }
    return { x: step[0], y: step[1], z: step[2] };
  }

  /** Blocks free along the flat unit direction before something is hit, up to max. */
  function clearAhead(pos, dirX, dirZ, max) {
    if (pos.y >= maxY() + 1) return max;
    const at = { x: pos.x, y: pos.y, z: pos.z };
    let free = 0;
    while (free < max) {
      const length = Math.min(2, max - free);
      const step = move(at, dirX * length, 0, dirZ * length);
      const moved = step.x * dirX + step.z * dirZ;
      free += Math.max(0, moved);
      if (moved < length - 1e-4) break;
      at.x += step.x;
      at.z += step.z;
    }
    return free;
  }

  /** Blocks free above (way 1) or below (way -1), up to max. */
  function clearVertical(pos, way, max) {
    const at = { x: pos.x, y: pos.y, z: pos.z };
    let free = 0;
    while (free < max) {
      const length = Math.min(4, max - free);
      const moved = Math.abs(move(at, 0, way * length, 0).y);
      free += moved;
      if (moved < length - 1e-4) break;
      at.y += way * moved;
    }
    return free;
  }

  function isLoaded(x, z) { return Boolean(column(x, z)); }

  return { move, isLoaded, clearAhead, clearVertical, stateAt, shapeOf, minY, maxY };
}

module.exports = { createCollision, HALF_WIDTH, HEIGHT };
