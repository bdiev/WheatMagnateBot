'use strict';

/**
 * Elytra flight without fireworks: a port of OnFocus' Elytra Control
 * (OnFocus/src/main/java/dev/onfocus/addon/modules/ElytraControl.java) to
 * Mineflayer. The bot moves at a set speed where its pilot points it, climbs,
 * sinks and hovers; the gliding itself only has to be true on the server.
 *
 * Durability saver: the server takes one point on every 20th tick of an
 * unbroken glide, and starts counting again when the player is not gliding for
 * a tick. START_FALL_FLYING sent while gliding closes the elytra there, the next
 * one opens it again. Done every few ticks, the count never gets to 20 and the
 * elytra does not wear at all.
 *
 * Mineflayer runs its own physics each tick and sends the position after
 * `physicsTick`. In between this puts the bot where the flight has it, so there
 * is one position packet a tick, as from the game.
 */

const { createCollision } = require('./collision');

const TICKS = 20;
const DEFAULTS = Object.freeze({
  // Blocks per second. oldfrog.org takes 78.3 gliding and about 45 while the elytra is closed
  speed: 78.3,
  closedSpeed: 45,
  verticalSpeed: 20,
  // Seconds from standing still to full speed, and from a gentle climb to full climb
  accelerationTime: 0.4,
  climbRamp: 0.5,
  durabilitySaver: true,
  // Ticks of gliding between resets (durability goes at 20) and ticks closed
  resetInterval: 13,
  closedTicks: 2,
  // Seconds of flight kept clear ahead, and the speed that is always allowed: a wall at 6 cannot hurt
  lookAhead: 0.5,
  tightSpeed: 6,
  setbackPause: 10
});

const GENTLE_CLIMB = 15;
// Blocks above the ground in which the sink is gentle and the elytra stays open
const GROUND_GUARD_BLOCKS = 4;
// Blocks a tick down at which a glide still resets its fall distance (the game: above -0.5)
const SAFE_SINK = 0.45;
// The last block and a half before the ground
const TOUCHDOWN_BLOCKS = 1.5;
const TOUCHDOWN_SINK = 0.15;
const WALL_GAP = 1;
const REOPEN_COOLDOWN_TICKS = 10;
const ECHO_MARGIN_TICKS = 3;
const MAX_CLOSED_TICKS = 8;
const LAG_RESET_INTERVAL = 9;
const SETBACK_STREAK_TICKS = 60;
const VERTICAL_SCALE_TICKS = 200;
// The server glides the player along by itself from where it looks: looking up, that comes to nothing
const FLIGHT_PITCH = Math.PI / 6;
// Setbacks at full speed take the speed down a step; it comes back after a while without one
const SPEED_STEP = 4;
const MIN_SPEED = 30;
const SPEED_RECOVERY_TICKS = 5 * 60 * TICKS;
const MAX_JUMP_WAIT_TICKS = 12;

function createElytraFlight(bot, options = {}) {
  const settings = { ...DEFAULTS, ...options };
  const collision = createCollision(bot);
  const onSetback = options.onSetback || (() => {});
  const log = options.log || (() => {});
  const fallFlyingAction = findFallFlyingAction(bot);

  let active = false;
  let pilot = null;
  // Where the flight has the bot, and its speed in blocks a tick
  let pos = null;
  let vel = { x: 0, y: 0, z: 0 };
  // Whether the server has us gliding: as far as our own packets say, and as it last told
  let serverGliding = false;
  let echoedGliding = false;
  let glideTicks = 0;
  let closedFor = 0;
  let sinceSent = 1000;
  let reopenCooldown = 0;
  let airTicks = 0;
  let jumpWait = 0;
  let swimming = false;
  let joinGrace = 0;
  let tick = 0;
  let pauseTicks = 0;
  let setbackStreak = 0;
  let lastSetbackTick = -1000;
  let verticalScale = 1;
  let verticalScaleTicks = 0;
  let climbTicks = 0;
  let climbWay = 0;
  let speedNow = settings.speed;
  let lastSpeedCutTick = -Infinity;
  let groundNear = false;
  let lastDamage = -1;
  // Ticks the server took of late to answer a close: more than the ping while it lags
  let closeSentTick = -1;
  // While the server lags, a close and the open after it can reach it in one tick, and nothing is
  // reset. Not told that it closed, the bot resets again and keeps the elytra closed a little longer
  let closedTicks = settings.closedTicks;
  let closeSentAt = 0;
  let closeEchoed = true;
  let echoDelay = 0;
  let lastTimeAt = Date.now();
  let swapping = false;
  let swapCooldown = 0;
  const stats = {
    flightTicks: 0, resets: 0, resetsSkipped: 0, resetsMissed: 0, resyncs: 0, setbacks: 0, durabilityLost: 0, landings: 0, swaps: 0, maxSpeed: 0, distance: 0
  };

  function chestItem() {
    return bot.inventory?.slots?.[bot.getEquipmentDestSlot('torso')] || null;
  }

  function elytraRemaining(item = chestItem()) {
    if (!item || item.name !== 'elytra') return 0;
    const max = Number(item.maxDurability) || 432;
    return max - (Number(item.durabilityUsed) || 0);
  }

  /** An elytra with one point left does not open any more. */
  function elytraWorks() { return elytraRemaining() > 1; }

  function hasLevitation() {
    const id = bot.registry.effectsByName?.Levitation?.id;
    return id !== undefined && Boolean(bot.entity?.effects?.[id]);
  }

  function inLiquid() {
    return Boolean(bot.entity?.isInWater || bot.entity?.isInLava);
  }

  function canTakeOffHere() {
    return elytraWorks() && !bot.vehicle && !inLiquid() && !hasLevitation();
  }

  function flying() { return serverGliding || closedFor > 0; }

  function roundTripTicks() {
    return Math.max(Math.ceil((Number(bot.player?.ping) || 0) / 50), Math.ceil(echoDelay)) + Math.ceil(closedTicks);
  }

  /** The time comes every 20 server ticks. Late, the server is behind and its silence means nothing. */
  function serverLags() { return Date.now() - lastTimeAt > 1600; }

  /** Blocks along the flat direction that are in chunks the bot has, up to max. */
  function loadedAhead(dirX, dirZ, max) {
    for (let d = 0; d <= max; d += 8) {
      if (!collision.isLoaded(pos.x + dirX * d, pos.z + dirZ * d)) return Math.max(0, d - 8);
    }
    return max;
  }

  function sendFallFlying() {
    sinceSent = 0;
    bot._client.write('entity_action', { entityId: bot.entity.id, actionId: fallFlyingAction, jumpBoost: 0 });
  }

  function open() {
    sendFallFlying();
    serverGliding = true;
    closedFor = 0;
    glideTicks = 0;
    reopenCooldown = REOPEN_COOLDOWN_TICKS;
  }

  function close() {
    sendFallFlying();
    closeSentTick = tick;
    closeSentAt = Date.now();
    closeEchoed = false;
    serverGliding = false;
    closedFor = 1;
    stats.resets += 1;
  }

  function forgetGlide() {
    serverGliding = false;
    closedFor = glideTicks = airTicks = reopenCooldown = climbTicks = 0;
    vel = { x: 0, y: 0, z: 0 };
  }

  /** Blocks a tick up or down now: gentle at first, full after climb-ramp. */
  function climb(way) {
    if (way !== climbWay) climbTicks = 0;
    climbWay = way;
    if (!way) return 0;
    const full = settings.verticalSpeed;
    const ramp = settings.climbRamp * TICKS;
    const now = full > GENTLE_CLIMB && climbTicks < ramp ? GENTLE_CLIMB + (full - GENTLE_CLIMB) * climbTicks / ramp : full;
    climbTicks += 1;
    return way * now * verticalScale / TICKS;
  }

  function trackDurability() {
    const item = chestItem();
    const damage = item?.name === 'elytra' ? Number(item.durabilityUsed) || 0 : -1;
    // A small rise on the same elytra is wear; anything else is another one
    if (lastDamage >= 0 && damage > lastDamage && damage - lastDamage <= 3) stats.durabilityLost += damage - lastDamage;
    lastDamage = damage;
  }

  /**
   * The next step. The pilot says: { x, z } a flat direction (0, 0 to stay),
   * climb: 1, 0 or -1, and optionally maxSpeed and maxClimb in blocks a second.
   */
  function steer() {
    const wish = pilot?.({ position: pos, flying: true, tick }) || {};
    let length = Math.hypot(wish.x || 0, wish.z || 0);
    const dirX = length > 1e-6 ? wish.x / length : 0;
    const dirZ = length > 1e-6 ? wish.z / length : 0;
    length = length > 1e-6 ? 1 : 0;

    let speed = Math.min(speedNow, Number.isFinite(wish.maxSpeed) ? Math.max(0, wish.maxSpeed) : Infinity) / TICKS;
    let y = climb(Math.sign(wish.climb || 0));
    if (Number.isFinite(wish.maxClimb)) y = Math.max(-wish.maxClimb / TICKS, Math.min(wish.maxClimb / TICKS, y));
    // Up or down with the elytra closed gets a setback; level always passes
    if (closedFor > 1) y = 0;

    // Near the ground: gently, or the landing counts as a fall
    const gap = collision.clearVertical(pos, -1, GROUND_GUARD_BLOCKS + Math.max(0, -y));
    groundNear = gap < GROUND_GUARD_BLOCKS;
    if (y < 0) {
      const most = gap <= TOUCHDOWN_BLOCKS ? TOUCHDOWN_SINK
        : groundNear ? Math.min(SAFE_SINK, gap - TOUCHDOWN_BLOCKS + TOUCHDOWN_SINK)
          : Math.max(SAFE_SINK, gap - GROUND_GUARD_BLOCKS);
      y = Math.max(y, -most);
    }

    let braking = false;
    if (length && speed > 0) {
      const aheadTicks = settings.lookAhead * TICKS;
      const clear = collision.clearAhead(pos, dirX, dirZ, speed * aheadTicks + WALL_GAP);
      // Kept a block off: the server glides the player on by itself a little, and that into a wall hurts
      const room = Math.max(0, clear - WALL_GAP);
      const allowed = Math.min(room, Math.max(settings.tightSpeed / TICKS, room / aheadTicks));
      if (allowed < speed) { speed = allowed; braking = true; }
    }

    // Without the chunk it is in the bot does not tick at all, and the glide runs on without its resets
    if (length) {
      const margin = 16;
      const most = Math.max(0, loadedAhead(dirX, dirZ, margin + speed * 12) - margin) / 10;
      if (most < speed) { speed = most; braking = true; }
    }

    // Speeding up takes acceleration-time, slowing down for a wall or a turn point does not wait
    const targetX = dirX * speed * length;
    const targetZ = dirZ * speed * length;
    const change = speedNow / TICKS / Math.max(1, settings.accelerationTime * TICKS);
    const ex = targetX - vel.x;
    const ez = targetZ - vel.z;
    const e = Math.hypot(ex, ez);
    let vx = e <= change ? targetX : vel.x + ex / e * change;
    let vz = e <= change ? targetZ : vel.z + ez / e * change;
    const flown = Math.hypot(vx, vz);
    if ((braking || Number.isFinite(wish.maxSpeed)) && flown > speed) {
      vx *= speed / flown;
      vz *= speed / flown;
    }

    const wanted = Math.hypot(vx, vz);
    const share = closedFor > 0 && wanted > settings.closedSpeed / TICKS ? settings.closedSpeed / TICKS / wanted : 1;
    const step = collision.move(pos, vx * share, y, vz * share);
    // A wall takes off what goes into it; the speed of a shorter step in the gap is kept
    vel.x = Math.abs(step.x - vx * share) > 1e-6 ? step.x : vx;
    vel.z = Math.abs(step.z - vz * share) > 1e-6 ? step.z : vz;
    vel.y = step.y;
    return { ...step, landed: y < 0 && step.y > y + 1e-6, flatX: step.x, flatZ: step.z };
  }

  function apply(step) {
    pos.x += step.x;
    pos.y += step.y;
    // Exactly on the block: a hair below its top is inside it
    if (step.landed) pos.y = Math.ceil(pos.y * 1e6 - 1e-3) / 1e6;
    pos.z += step.z;
    const entity = bot.entity;
    entity.position.set(pos.x, pos.y, pos.z);
    entity.velocity.set(0, 0, 0);
    entity.onGround = Boolean(step.landed);
    const flat = Math.hypot(step.x, step.z);
    if (flat > 0.01) look(Math.atan2(-step.x, -step.z));
    stats.distance += flat;
    stats.maxSpeed = Math.max(stats.maxSpeed, flat * TICKS);
  }

  /** Looks where it flies, and up: see FLIGHT_PITCH. */
  function look(yaw) {
    bot.entity.yaw = yaw;
    bot.entity.pitch = FLIGHT_PITCH;
  }

  function hover() {
    vel.x = vel.y = vel.z = 0;
    climb(0);
    apply({ x: 0, y: 0, z: 0 });
  }

  function onTick() {
    if (!active || !bot.entity) return;
    tick += 1;
    if (sinceSent < 1000) sinceSent += 1;
    if (pauseTicks > 0) pauseTicks -= 1;
    if (reopenCooldown > 0) reopenCooldown -= 1;
    if (verticalScaleTicks > 0) { verticalScaleTicks -= 1; if (!verticalScaleTicks) verticalScale = 1; }
    if (speedNow < settings.speed && tick - lastSpeedCutTick > SPEED_RECOVERY_TICKS) {
      speedNow = Math.min(settings.speed, speedNow + 1);
      lastSpeedCutTick = tick;
    }
    trackDurability();

    if (!flying() && (bot.entity.onGround || inLiquid())) { onGroundTick(); return; }
    if (swimming) { swimming = false; bot.setControlState('jump', false); }
    if (!pos) pos = bot.entity.position.clone();
    if (inLiquid()) { forgetGlide(); pos = null; return; }

    // Just back on the server in mid-air: it knows whether it has us gliding, and says so shortly.
    // A start sent before that would close the elytra
    if (joinGrace > 0) {
      joinGrace -= 1;
      if (echoedGliding) { serverGliding = true; joinGrace = 0; } else if (joinGrace > 0) { hover(); return; }
    }

    if (swapCooldown > 0) swapCooldown -= 1;
    if (!swapping && !swapCooldown && elytraRemaining() <= 2 && bestSpare()) {
      swapCooldown = 40;
      swapElytra().catch(error => log(`Changing the elytra failed: ${error.message}`));
    }
    if (swapping) { forgetGlide(); hover(); return; }

    if (!elytraWorks()) {
      if (flying()) forgetGlide();
      pos = null;
      return;
    }

    if (closedFor > 0) {
      closedFor += 1;
      // By the clock too: after a stall Mineflayer makes up for its ticks all at once
      if (closedFor > closedTicks && Date.now() - closeSentAt >= closedTicks * 50 - 25) open();
    } else if (!serverGliding) {
      // Standing on the edge of a landing, not falling
      if (collision.clearVertical(bot.entity.position, -1, 1) < 0.5
        && !((pilot?.({ position: bot.entity.position, flying: false, tick }) || {}).climb > 0)) { airTicks = 0; pos = null; return; }
      airTicks += 1;
      // The server must first have heard that we left the ground
      if (airTicks < 2 || reopenCooldown > 0 || !canTakeOffHere()) { pos = bot.entity.position.clone(); return; }
      pos = bot.entity.position.clone();
      vel = { x: 0, y: 0, z: 0 };
      open();
    } else {
      stats.flightTicks += 1;
      if (!echoedGliding && !serverLags() && sinceSent > roundTripTicks() + ECHO_MARGIN_TICKS && reopenCooldown === 0) {
        // The server stopped the glide by itself: from now on every reset would work backwards
        stats.resyncs += 1;
        log('The server is not gliding us: opening again.');
        open();
      } else if (settings.durabilitySaver) {
        glideTicks += 1;
        const swallowed = !closeEchoed && glideTicks === Math.min(settings.resetInterval - 1, roundTripTicks() + 1);
        if (swallowed) {
          closedTicks = Math.min(MAX_CLOSED_TICKS, closedTicks + 2);
          stats.resetsMissed += 1;
        }
        if (swallowed || glideTicks >= (closedTicks > settings.closedTicks ? Math.min(settings.resetInterval, LAG_RESET_INTERVAL) : settings.resetInterval)) {
          if (closeEchoed && closedTicks > settings.closedTicks) closedTicks -= 0.25;
          // Closed near the ground a landing is a fall; not seen gliding, a "close" could open it
          if (groundNear) stats.resetsSkipped += 1;
          else if (echoedGliding) close();
        }
      }
    }

    if (pauseTicks > 0) { hover(); return; }
    const step = steer();
    apply(step);
    if (step.landed) {
      stats.landings += 1;
      forgetGlide();
      pos = null;
    }
  }

  function onGroundTick() {
    airTicks = 0;
    pos = null;
    if (serverGliding || closedFor) forgetGlide();
    const wish = pilot?.({ position: bot.entity.position, flying: false, tick }) || {};
    // Fallen into water, say after a lost connection: up to the surface first, from where it leaps out
    swimming = wish.climb > 0 && Boolean(bot.entity.isInWater) && elytraWorks();
    if (swimming) { bot.setControlState('jump', true); jumpWait = 0; return; }
    if (!(wish.climb > 0) || !canTakeOffHere()) { bot.setControlState('jump', false); jumpWait = 0; return; }
    // One jump; the tick after the next opens the elytra
    jumpWait += 1;
    bot.setControlState('jump', jumpWait === 1);
    if (jumpWait > MAX_JUMP_WAIT_TICKS) jumpWait = 0;
  }

  /** The server put us somewhere: after joining, a teleport - or the anticheat pulling us back. */
  function onForcedMove() {
    if (!active) return;
    const to = bot.entity.position;
    const away = pos ? Math.hypot(to.x - pos.x, to.y - pos.y, to.z - pos.z) : 0;
    if (!flying()) { pos = null; return; }
    pos = to.clone();
    stats.setbacks += 1;
    const was = Math.hypot(vel.x, vel.z) * TICKS;
    const fullSpeed = was >= speedNow - 1;
    setbackStreak = tick - lastSetbackTick <= SETBACK_STREAK_TICKS ? Math.min(setbackStreak + 1, 3) : 0;
    lastSetbackTick = tick;
    pauseTicks = settings.setbackPause << setbackStreak;
    // Refused while climbing or sinking: that is what is too fast here
    if (!fullSpeed && Math.abs(vel.y) > 0.05) {
      verticalScale = Math.max(0.2, verticalScale * 0.7);
      verticalScaleTicks = VERTICAL_SCALE_TICKS;
    }
    if (fullSpeed) {
      speedNow = Math.max(Math.min(MIN_SPEED, settings.speed), speedNow - SPEED_STEP);
      lastSpeedCutTick = tick;
    }
    onSetback({ speed: was, vertical: vel.y * TICKS, away, y: to.y, pauseTicks, nextSpeed: speedNow, streak: setbackStreak });
    vel = { x: 0, y: 0, z: 0 };
  }

  function onMetadata(packet) {
    if (packet.entityId !== bot.entity?.id) return;
    for (const entry of packet.metadata || []) {
      if (entry.key !== 0) continue;
      echoedGliding = (Number(entry.value) & 0x80) !== 0;
      if (!echoedGliding && closeSentTick >= 0) {
        closeEchoed = true;
        const took = tick - closeSentTick;
        echoDelay = Math.min(60, took > echoDelay ? took : echoDelay * 0.9 + took * 0.1);
        closeSentTick = -1;
      }
    }
  }

  function onTime() { lastTimeAt = Date.now(); }

  /** Puts on the spare elytra with the most left. In the air the bot holds still meanwhile. */
  async function swapElytra() {
    if (swapping) return false;
    const spare = bestSpare();
    if (!spare) return false;
    swapping = true;
    try {
      await bot.equip(spare, 'torso');
      lastDamage = -1;
      stats.swaps += 1;
      return elytraWorks();
    } finally {
      swapping = false;
      if (active && !bot.entity?.onGround) {
        // Taken off, the server closed it
        serverGliding = false;
        closedFor = 0;
        airTicks = 2;
        reopenCooldown = 1;
      }
    }
  }

  function spares() {
    return (bot.inventory?.items?.() || []).filter(item => item.name === 'elytra' && elytraRemaining(item) > 2);
  }
  function bestSpare() {
    return spares().sort((a, b) => elytraRemaining(b) - elytraRemaining(a))[0] || null;
  }

  function start(newPilot) {
    pilot = newPilot;
    if (active) return;
    active = true;
    forgetGlide();
    pos = null;
    pauseTicks = jumpWait = 0;
    lastDamage = -1;
    // Started in mid-air: joined gliding. Wait for the server's word on it
    joinGrace = bot.entity && !bot.entity.onGround ? 15 : 0;
    bot.on('physicsTick', onTick);
    bot.on('forcedMove', onForcedMove);
  }

  /** Lets go of the bot. In the air it only falls from here: land first. */
  function stop() {
    if (!active) return;
    active = false;
    pilot = null;
    if (closedFor > 0 && bot.entity && !bot.entity.onGround && elytraWorks()) {
      try { sendFallFlying(); } catch {}
    }
    forgetGlide();
    pos = null;
    bot.removeListener('physicsTick', onTick);
    bot.removeListener('forcedMove', onForcedMove);
    try { bot.setControlState('jump', false); } catch {}
  }

  bot._client.on('entity_metadata', onMetadata);
  bot._client.on('update_time', onTime);

  return {
    start,
    stop,
    dispose() {
      stop();
      bot._client.removeListener('entity_metadata', onMetadata);
      bot._client.removeListener('update_time', onTime);
    },
    swapElytra,
    spares,
    elytraRemaining,
    collision,
    settings,
    isActive: () => active,
    isFlying: () => flying(),
    isSwapping: () => swapping,
    getStats: () => ({ ...stats, speedLimit: speedNow, speed: Math.hypot(vel.x, vel.z) * TICKS })
  };
}

/** The action that opens the elytra, by this version's name for it. */
function findFallFlyingAction(bot) {
  const fields = bot.registry?.protocol?.play?.toServer?.types?.packet_entity_action?.[1];
  const type = Array.isArray(fields) ? fields.find(field => field.name === 'actionId')?.type : null;
  const names = Array.isArray(type) && type[0] === 'mapper' ? Object.values(type[1].mappings) : [];
  return names.find(name => /fall_flying|elytra/.test(name)) ?? 8;
}

module.exports = { createElytraFlight, DEFAULTS };
