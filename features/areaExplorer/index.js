'use strict';

/**
 * Area Explorer on a bot: flies over the area picked on the site's map by
 * elytra (see features/elytraFlight), draws the map and notes the finds, comes
 * back to where it took off and lands there. The site sees it as one more mod
 * of OnFocus' Area Explorer: the same commands, live run, log, finds and map.
 *
 * A scan asked for in Vandora is a run like any other, but private: its place,
 * its map and its finds go to Vandora's own tables only. To everybody else the
 * bot is idle meanwhile.
 *
 * A run lives through everything but its end: a lost connection, a server
 * restart, a redeploy. What is flown over is saved, and the bot goes on from
 * the air where it was.
 */

const crypto = require('node:crypto');
const zlib = require('node:zlib');
const { createElytraFlight } = require('../elytraFlight');
const { CoveragePlanner } = require('./planner');
const { createFinds } = require('./finds');
const { createMap } = require('./map');
const { createXaeroMap } = require('./xaero');
const { seedOf } = require('./biome-borders');
const { disconnectReasonText } = require('../../minecraft-chat-component');
const { serverKey } = require('../../site/xaero-files');

const AREA_EXPLORER_ROLE = 'area_explorer';
const MAX_SIDE = 8192;
// Blocks over the build limit: nothing to hit, and nothing near in the way of the eye
const CRUISE_OVER_TOP = 2;
const VIEW_DISTANCE = 16;
// Blocks a second up and down; oldfrog.org takes 78
const CLIMB_SPEED = 40;
const DEFAULT_REACH = 7;
const MIN_REACH = 2;
const LEAVE_HEALTH = 14;
// Leaves for this long after trouble, longer each time it comes again soon
const LEAVE_SECONDS = [60, 120, 300, 600];
const CALM_MS = 20 * 60_000;
// Elytra points, all worn and carried ones together, at which it is time to go home
const WORN_OUT = 15;
const REPORT_MS = 1_000;
const IDLE_REPORT_MS = 4_000;
const SCAN_ASK_MS = 4_000;
const DIMENSION_OF_SCANS = 'overworld';
const COVERAGE_MS = 10_000;
const MAP_MS = 8_000;
const SAVE_MS = 20_000;
// Off the server longer than this in a run, the bot takes commands again
const SILENT_MS = 30 * 60_000;
const TAKEOFF_MS = 40_000;
// So many places of it are kept, one every half second
const WAY_LENGTH = 72;
// How the connection's end is called when it was not the bot's own doing
const CUT_OFF = new Set(['socketClosed', 'keepAliveError']);
const SCAN_BUDGET_MS = 6;
// How long a chunk waits for the ones next to it before it is drawn
const EDGE_WAIT_MS = 4000;
const SETTLE_TICKS = 60;
// Over chunks that did not load it waits longer, and has them sent anew on the way
const RETRY_SETTLE_TICKS = 160;
const LOOK_AWAY_TICK = 8;
const ASIDE = 5;
const MIN_SWEEP_SPEED = 25;
// This near to a turning point, in blocks, the bot turns: no need to stop right at it
const TURN_AT = 20;
// Held up this long by a chunk ahead that is not there, in ticks, the bot flies round it; and after this long it joins anew
const JAM_TICKS = 15;
const DETOUR_TICKS = 40;
const JAM_LEAVE_TICKS = 30 * 20;
const JAM_NEAR = 48;
// Without the very chunk it is in the bot does not move at all: in again after this long
const FROZEN_MS = 15_000;
// What keeps a run already under way from going on is tried again this often, each time after leaving for longer
const MAX_STUMBLES = 12;
// How long the right world may take to come: a server that restarts may put the bot in a waiting room first
const WORLD_WAIT_MS = 60_000;
// An area whose run ended early is taken up where it was left for this long
const TAKE_UP_MS = 3 * 24 * 60 * 60_000;
// Limits the site may set, in blocks a second
const SPEED_LIMITS = Object.freeze({ min: 20, max: 78 });
const HAZARD = /lava|water|fire|magma|cactus|campfire|powder_snow|sweet_berry|wither_rose|cobweb|pointed_dripstone|portal|bubble|farmland|turtle_egg|sculk|pressure_plate|tripwire|slime|honey|dragon_egg/;

const wait = ms => new Promise(resolve => { setTimeout(resolve, ms).unref?.(); });
// play.server.org and server.org are one server
const serverFamily = name => serverKey(name).split(':')[0];

function createAreaExplorer({
  account, link, log = () => {}, onChange = () => {},
  enterGame = async () => {}, leaveGame = async () => {}, reconnectLater = () => {}, isEnabled = () => true,
  // Before the first take-off, on the ground: what else the bot does is put away
  prepare = async () => {},
  flightOptions = {}
}) {
  let bot = null;
  let flight = null;
  let map = null;
  let xaero = null;
  let finds = null;
  let planner = null;
  let run = null;
  // The area last left unfinished, and what was seen of it
  let unfinished = null;
  // Loaded, not begun here: another process may still be flying it
  let restored = false;
  // The process is about to end: the bot holds still, so that all it saw can be saved
  let parked = false;
  // The health the bot had when it was last well, or came in
  let healthBefore = 20;
  let narrow = 0;
  // Ticks the bot has wanted to go on and could not, and the way round it is trying
  let jam = 0;
  let detour = null;
  let steeredAt = 0;
  // One per flight: work begun for an earlier one must not go on
  let session = 0;
  let mode = 'idle';
  let leg = null;
  // The connection's own count of what its flight took, as last added to the run's
  let counted = {};
  // Why this connection ended, when the server said; since when it lasts; and how late the process ran at worst lately
  let kicked = '';
  let endedBy = '';
  let connectedAt = 0;
  let beatAt = 0;
  let late = [];
  // Where the bot was lately, [when, x, z]: a private scan's page draws its way from it
  let way = [];
  const unsent = new Map();
  let lookingAway = false;
  // What the last connection saw, on its way to the site
  let keeping = Promise.resolve();
  let target = null;
  let settle = 0;
  let blocked = 0;
  let sweepSpeed = Infinity;
  let reach = DEFAULT_REACH;
  let fullReach = DEFAULT_REACH;
  let entering = false;
  let disposed = false;
  let lastError = null;
  let offSince = Date.now();
  let groundedSince = 0;
  let setbacks = [];
  let lastSetbackNote = 0;
  const queue = [];
  // Chunks to be drawn once the ones round them are there, which their edges show; the hash of the world's seed
  const waiting = new Map();
  let seed = null;
  let scanning = false;
  const outFinds = [];
  const outEvents = [];
  // Private ones, and how the last private run ended, till it is written down
  const scanFinds = [];
  let scanEnd = null;
  // The bot that is on its way out already: one trouble is one leave
  let escaping = null;
  let finishing = null;
  let lastAsked = 0;
  const outUpdates = new Map();
  const handled = new Map();
  let reporting = false;
  let lastReport = 0;
  let sentCoverage = { at: 0, version: 0, run: null };
  let lastMap = 0;
  let mapping = null;
  let lastSave = 0;
  let pace = [];

  const ready = loadSaved();
  const timer = setInterval(() => { void heartbeat(); }, 500);
  timer.unref?.();

  const serverName = () => `${account().host}${Number(account().port) === 25565 || !account().port ? '' : `:${account().port}`}`.toLowerCase();
  const inGame = () => Boolean(bot?.entity);

  // ---------- The run

  /** Until the database answers: a run must not be lost because it starts up more slowly than the bot. */
  async function loadSaved() {
    for (let tries = 0; !disposed; tries += 1) {
      try {
        const state = await link.loadRun();
        unfinished = state?.unfinished || null;
        if (!run && state?.area) {
          restore(state);
          if (tries) onChange(getStatus());
        }
        return;
      } catch (error) {
        if (!tries) log(`[AreaExplorer] Could not load the saved run, trying again: ${error.message}`, 'warn');
        await wait(Math.min(30_000, 1_000 * 2 ** tries));
      }
    }
  }

  /** In a redeploy the process before this one may have flown on after the run was loaded here. */
  async function catchUp() {
    if (!restored) return;
    try {
      await link.flush?.();
      const state = await link.loadRun();
      if (!restored) return;
      if (state?.area) restore(state);
      else { run = planner = null; onChange(getStatus()); }
      unfinished = state?.unfinished || null;
    } catch (error) { log(`[AreaExplorer] Going on from what was loaded at first: ${error.message}`, 'warn'); }
    restored = false;
  }

  function restore(state) {
    const { cells, unfinished: _, ...rest } = state;
    run = rest;
    restored = true;
    try {
      planner = new CoveragePlanner(run.area, unpack(cells));
      planner.known = run.known || 0;
      if (run.sections) planner.useSections(run.sections);
    } catch { planner = null; }
  }

  const pack = cells => zlib.deflateSync(cells).toString('base64');
  const unpack = text => zlib.inflateSync(Buffer.from(text, 'base64'));
  const placeOf = ({ server, dimension, area, kind }) => JSON.stringify([server, dimension, area.minCX, area.minCZ, area.maxCX, area.maxCZ, kind]);

  /** The run ends, or makes way for another, with chunks still missing: sent there again, the bot takes it up from here. */
  function leaveUnfinished(ended, its = planner) {
    if (!its) return;
    if (its.finished) { if (unfinished?.place === placeOf(ended)) unfinished = null; return; }
    if (its.done > its.known) unfinished = { place: placeOf(ended), at: Date.now(), cells: pack(seenForGood(its)) };
  }

  /** What is seen but not on the site's map yet is to be seen again after a crash. */
  function seenForGood({ cells: all, minCX, minCZ, maxCX, maxCZ, cols } = planner) {
    const cells = Uint8Array.from(all);
    for (const { cx, cz } of unsent.values()) if (inside({ minCX, minCZ, maxCX, maxCZ }, cx, cz)) cells[(cz - minCZ) * cols + cx - minCX] = 0;
    return cells;
  }

  function save() {
    lastSave = Date.now();
    const kept = unfinished ? { unfinished } : {};
    if (!run) return link.saveRun(unfinished ? kept : null);
    if (finds) run.finds = finds.memory();
    return link.saveRun({
      ...run, ...kept, known: planner?.known || 0,
      ...(planner ? { cells: pack(seenForGood()) } : {})
    });
  }

  function note(type, message, level = 'info', at = bot?.entity?.position) {
    if (run?.private) {
      run.said = message;
      if (type !== 'phase') log(`[AreaExplorer] Private scan: ${type}.`, level === 'success' ? 'info' : level);
      return;
    }
    outEvents.push({
      id: crypto.randomUUID(), at: Date.now(), type, level, message, player: account().username,
      ...(at ? { x: Math.floor(at.x), y: Math.floor(at.y), z: Math.floor(at.z) } : {})
    });
    if (outEvents.length > 500) outEvents.shift();
    if (type !== 'phase') log(`[AreaExplorer] ${message}`, level === 'success' ? 'info' : level);
  }

  function commandState(id, state, reason = '') {
    if (!id) return;
    handled.set(id, { state, reason });
    if (handled.size > 200) handled.delete(handled.keys().next().value);
    outUpdates.set(id, { id, state, reason });
  }

  const sizeOf = area => `${area.maxCX - area.minCX + 1}x${area.maxCZ - area.minCZ + 1} chunks`;

  /** A command from the site. The same one comes again until the site has our answer. */
  async function take(command) {
    const known = handled.get(command.id);
    if (known) { outUpdates.set(command.id, { id: command.id, ...known }); return; }
    const refuse = reason => { commandState(command.id, 'rejected', reason); if (!run?.private) note('warning', `Cannot explore: ${reason}`, 'warn'); };
    if (!['EXPLORE', 'RESCAN'].includes(command.kind)) { refuse('a bot cannot do this.'); return; }
    if (serverFamily(command.server) !== serverFamily(serverName())) { refuse(`this bot plays on ${serverName()}.`); return; }
    if (inGame() && bot.game.dimension !== command.dimension) { refuse(`the bot is in ${bot.game.dimension}, not in ${command.dimension}.`); return; }
    if (run?.private) { refuse('the bot is busy.'); return; }
    const area = { minCX: command.minCX, minCZ: command.minCZ, maxCX: command.maxCX, maxCZ: command.maxCZ };
    if (area.maxCX - area.minCX >= MAX_SIDE || area.maxCZ - area.minCZ >= MAX_SIDE) { refuse('the area is too big.'); return; }
    commandState(command.id, 'accepted');
    if (run?.commandId) commandState(run.commandId, 'stopped', 'Another area was sent');
    await begin({ commandId: command.id, kind: command.kind, server: command.server, dimension: command.dimension, area, by: command.by || '' });
  }

  /** A scan asked for in Vandora. */
  async function takeScan(request) {
    const refuse = reason => link.vandora.saveScan(request.id, { state: 'rejected', message: reason });
    if (run && !run.private) { await refuse('The bot is on an Area Explorer run: stop it first.'); return; }
    if (inGame() && bot.game.dimension !== DIMENSION_OF_SCANS) { await refuse(`The bot is in ${bot.game.dimension}, not in the overworld.`); return; }
    const { id, area, by } = request;
    await link.vandora.saveScan(id, { state: 'running', message: 'Getting ready.' });
    scanEnd = null;
    await begin({
      scanId: id, private: true, kind: 'RESCAN', server: serverName(), dimension: DIMENSION_OF_SCANS, by,
      area
    });
  }

  async function begin(wanted) {
    tally();
    const before = run;
    if (before) leaveUnfinished(before);
    restored = false;
    const { area } = wanted;
    run = {
      ...wanted, startedAt: Date.now(), home: before?.home || null, start: before?.start || null, startedFlying: Boolean(before?.startedFlying && flight?.isFlying()),
      // A bot that was off goes off again after; one that is only reconnecting stays
      leaveAfter: before ? before.leaveAfter : !inGame() && !isEnabled(), paused: false, ending: null, troubles: 0
    };
    planner = null;
    finds = null;
    leg = null;
    pace = [];
    lastError = null;
    sweepSpeed = Infinity;
    note('start', `${run.kind === 'RESCAN' ? 'Rescanning' : 'Exploring'} ${sizeOf(area)} at X ${area.minCX * 16}..${area.maxCX * 16 + 15}, Z ${area.minCZ * 16}..${area.maxCZ * 16 + 15}${run.by ? `, sent by ${run.by}` : ''}.`);
    await save();
    onChange(getStatus());
    if (inGame()) void fly();
    else void enter();
  }

  async function enter() {
    if (entering) return;
    entering = true;
    try {
      await enterGame();
    } catch (error) {
      lastError = error.message;
      log(`[AreaExplorer] Could not enter the game yet: ${error.message}`, 'warn');
    } finally { entering = false; }
  }

  /** The end of the run, on the ground or off the server. */
  async function end(state, message, level) {
    const ended = run;
    if (!ended || finishing === ended) return;
    finishing = ended;
    session += 1;
    mode = 'idle';
    leg = target = null;
    flight?.stop();
    if (!(await walkBack(ended))) { finishing = null; return; }
    commandState(ended.commandId, state, state === 'completed' ? '' : message);
    note(state === 'completed' ? 'finish' : 'stop', message, level || (state === 'completed' ? 'success' : 'warn'));
    await drainScans();
    if (ended.private) scanEnd = { id: ended.scanId, state, message, progress: { percent: planner ? planner.percent : 0, phase: null, paused: false, flight: flightFacts() } };
    const its = planner;
    run = null;
    planner = null;
    await sendMap(true).catch(() => {});
    leaveUnfinished(ended, its);
    await save();
    await report({ force: true });
    await keepScan({ force: true });
    onChange(getStatus());
    if (ended.leaveAfter && inGame()) await leaveGame();
  }

  /** Goes home and lands, then the run ends with this; on the ground it ends at once. */
  function wrapUp(state, message, level) {
    if (!run) return;
    run.ending = { state, message, level };
    run.paused = false;
    leg = null;
    // Off the server above the area: it comes back into the air up there, and flies home first
    const aloft = run.startedFlying && !run.landed;
    if (!inGame()) { if (!isEnabled() || (state !== 'completed' && !aloft)) void end(state, message, level); else void save(); return; }
    if (!flight?.isActive() || (!flight.isFlying() && bot.entity.onGround)) { void end(state, message, level); return; }
    setMode('return');
    void save();
  }

  /** Away from danger: off the server for a while, then on with the run. */
  function escape(type, message) {
    if (!run || !inGame() || escaping === bot) return;
    escaping = bot;
    if (Date.now() - (run.troubleAt || 0) > CALM_MS) run.troubles = 0;
    const seconds = LEAVE_SECONDS[Math.min(run.troubles || 0, LEAVE_SECONDS.length - 1)];
    run.troubles = (run.troubles || 0) + 1;
    run.troubleAt = Date.now();
    note(type, `${message} Off the server for ${seconds < 120 ? `${seconds} s` : `${seconds / 60} min`}.`, 'warn');
    session += 1;
    mode = 'idle';
    void save();
    reconnectLater(seconds * 1000, message);
  }

  /** Something is in the way of a run. One under way is not given up for it: it tries again later, for some hours. */
  async function stumble(state, message, level) {
    if (!run) return;
    if (!run.startedFlying || (run.stumbles || 0) >= MAX_STUMBLES) { await end(state, message, level); return; }
    run.stumbles = (run.stumbles || 0) + 1;
    escape('warning', `${message} Trying again later.`);
  }

  /** Why this cannot be the world the run is in; empty when it can. */
  function elsewhere(current) {
    if (current.game.dimension !== run.dimension) return `The bot is in ${current.game.dimension}, the area in ${run.dimension}.`;
    // Nothing on it at all, though it came by elytra: the waiting room of a server that restarts
    const bare = run.startedFlying && !flight.elytraRemaining() && !(current.inventory?.items?.() || []).length;
    return bare ? 'The bot has nothing on it: this is not where it was flying.' : '';
  }

  /** As far to the sides as chunks are there round a bot that stands still. */
  function reachAround(current) {
    const cx = Math.floor(current.entity.position.x / 16);
    const cz = Math.floor(current.entity.position.z / 16);
    const there = (dx, dz) => Boolean(current.world.getColumn(cx + dx, cz + dz));
    let far = 0;
    while (far <= VIEW_DISTANCE && there(far + 1, 0) && there(-far - 1, 0) && there(0, far + 1) && there(0, -far - 1)) far += 1;
    return far;
  }

  // ---------- Getting off the ground

  async function fly() {
    const own = ++session;
    const current = bot;
    const stale = () => own !== session || bot !== current || !current.entity || !run || disposed;
    mode = 'prepare';
    try {
      await Promise.race([current.waitForChunksToLoad?.(), wait(10_000)]);
      await wait(1_500); // the inventory comes a little after
      if (stale()) return;
      for (const since = Date.now(); run.startedFlying && elsewhere(current) && Date.now() - since < WORLD_WAIT_MS;) {
        await wait(1_000);
        if (stale()) return;
      }
      const wrong = elsewhere(current);
      if (wrong) { await stumble(planner ? 'stopped' : 'rejected', wrong); return; }
      healthBefore = Number(current.health) || 20;
      try { current.setSettings?.({ viewDistance: VIEW_DISTANCE }); } catch {}
      // The server sends one chunk more to each side than its view distance says; what is there already shows if this one does
      const view = Math.min(VIEW_DISTANCE, Number(current.game.serverViewDistance) || DEFAULT_REACH + 1);
      fullReach = reach = Math.max(MIN_REACH, view - 1, Math.min(view + 1, reachAround(current)));
      narrow = 0;
      if (!planner) {
        const left = unfinished?.place === placeOf(run) && Date.now() - unfinished.at < TAKE_UP_MS ? unpack(unfinished.cells).map(cell => (cell === 255 ? 255 : 0)) : null;
        const fresh = new CoveragePlanner(run.area, left);
        if (run.kind === 'EXPLORE') await link.knownChunks(run.server, run.dimension, run.area, (cx, cz) => fresh.markKnown(cx, cz));
        if (stale()) return;
        planner = fresh;
        unsent.clear();
        run.sections = null;
        if (left) note('phase', `Going on where the last run left off: ${planner.done} of ${planner.total} chunks are seen.`);
        else if (planner.known) note('phase', `${planner.known} of ${planner.total} chunks are on the map already: skipping them.`);
      }
      // From the corner it comes to first; a run from before a restart keeps to its way
      if (!run.sections) run.sections = planner.split(Math.floor(current.entity.position.x / 16), Math.floor(current.entity.position.z / 16), reach);
      if (!run.ending && planner.finished) {
        const message = 'The whole area is on the map already.';
        if (!run.startedFlying || run.landed) { wrapUp('completed', message); return; }
        // It went off the server with the last of the area seen: home is still to come
        run.ending = { state: 'completed', message };
        run.paused = false;
      }
      const world = { registry: current.registry, seed, columnAt: (cx, cz) => current.world.getColumn(cx, cz) };
      await keeping;
      if (stale()) return;
      waiting.clear();
      map = createMap({ ...world, dimension: run.dimension });
      map.scope = { server: run.server, dimension: run.dimension, private: Boolean(run.private) };
      // Xaero draws the nether cave by cave: from above it would be all roof
      xaero = run.dimension === 'the_nether' ? null : createXaeroMap(world);
      // Bound to this run: what comes late must not go where another run's goes
      const mine = run;
      const store = mine.private ? link.vandora : link;
      finds ||= createFinds({
        bot: current, dimension: mine.dimension, seen: mine.finds || {},
        emit: find => {
          if (!mine.private) outFinds.push(find);
          else if (inside(mine.area, Math.floor(find.x / 16), Math.floor(find.z / 16))) scanFinds.push(find);
        },
        report: (message, at) => { if (!mine.private || run === mine) note('note', message, 'success', at); },
        baseInfo: (x, z, spacing) => store.baseInfo(mine.server, mine.dimension, x, z, spacing)
      });

      if (!flight.elytraRemaining() && !(await flight.swapElytra().catch(() => false))) {
        await end(run.ending || run.home ? 'stopped' : 'rejected', 'No elytra that still works: give the bot one and send it again.');
        return;
      }
      if (stale()) return;
      const grounded = current.entity.onGround || current.entity.isInWater;
      if (grounded && run.ending) { const { state, message, level } = run.ending; await end(state, message, level); return; }
      if (grounded) {
        if (!run.startedFlying) {
          run.start ||= { x: current.entity.position.x, y: current.entity.position.y, z: current.entity.position.z, yaw: current.entity.yaw, pitch: current.entity.pitch };
          await Promise.race([Promise.resolve(prepare(current)).catch(error => log(`[AreaExplorer] Before the flight: ${error.message}`, 'warn')), wait(30_000)]);
          if (stale()) return;
        }
        if (!(await underOpenSky(current, stale))) {
          if (!stale()) await stumble('rejected', 'There is no open sky to take off into nearby: put the bot outside.');
          return;
        }
        run.home ||= spot(current.entity.position);
      }
      if (run.startedFlying) note('rejoin', 'Carrying on with the run.');
      run.startedFlying = true;
      run.landed = false;
      setMode(run.ending ? 'return' : 'sweep');
      for (const { chunkX, chunkZ, column } of current.world.getColumns()) loaded(Number(chunkX), Number(chunkZ), column);
      groundedSince = Date.now();
      commandState(run.commandId, 'running');
      steeredAt = Date.now();
      flight.start(pilot);
      void save();
      onChange(getStatus());
    } catch (error) {
      if (stale()) return;
      lastError = error.message;
      note('error', `Could not take off: ${error.message}`, 'error');
      escape('warning', 'Trying again later.');
    }
  }

  const inside = (area, cx, cz) => cx >= area.minCX && cx <= area.maxCX && cz >= area.minCZ && cz <= area.maxCZ;
  const spot = at => ({ x: Math.floor(at.x), y: Math.floor(at.y), z: Math.floor(at.z) });

  /** What one would land on in a column: { y, name, safe } with y the height to stand at; null when not loaded. */
  function surface(x, z) {
    const { collision } = flight;
    if (!collision.isLoaded(x, z)) return null;
    for (let y = collision.maxY() - 1; y >= collision.minY(); y -= 1) {
      const state = collision.stateAt(x, y, z);
      if (!state) continue;
      const name = bot.registry.blocksByStateId[state]?.name || '';
      const shape = collision.shapeOf(state);
      if (!shape.length && !HAZARD.test(name)) continue; // grass, flowers
      const flat = shape.length === 1 && shape[0][0] === 0 && shape[0][2] === 0 && shape[0][3] === 1 && shape[0][5] === 1;
      return { x, z, y: y + (shape[0]?.[4] || 0), name, safe: flat && !HAZARD.test(name) };
    }
    return { x, z, y: collision.minY(), name: 'void', safe: false };
  }

  /** Columns around a place, nearest first. */
  function* columnsAround(center, radius) {
    for (let r = 0; r <= radius; r += 1) {
      for (let dx = -r; dx <= r; dx += 1) {
        for (let dz = -r; dz <= r; dz += Math.abs(dx) === r ? 1 : 2 * r || 1) yield surface(center.x + dx, center.z + dz);
      }
    }
  }

  /** On foot, and nothing broken or built on the way. */
  function walking(current) {
    const { pathfinder, Movements } = require('mineflayer-pathfinder');
    if (!current.pathfinder) current.loadPlugin(pathfinder);
    const movements = new Movements(current);
    movements.canDig = false;
    movements.allow1by1towers = false;
    movements.scafoldingBlocks = [];
    return movements;
  }

  /**
   * Back to the very spot the bot stood on before it walked out to take off: its
   * farm may be there. False when it went off the server on the way: then the run
   * is kept, and the bot walks on when it is back.
   */
  async function walkBack(ended) {
    const current = bot;
    const { start } = ended;
    const off = () => Math.hypot(current.entity.position.x - start.x, current.entity.position.z - start.z) + Math.abs(current.entity.position.y - start.y);
    if (!start || !inGame()) return true;
    const standing = () => current.entity?.onGround || current.entity?.isInWater;
    // Just landed: the game's own physics take over within a tick or two
    for (let i = 0; i < 30 && bot === current && current.entity && !standing() && ended.landed; i += 1) await wait(100);
    if (bot !== current || !current.entity) return false;
    if (!standing() || off() < 0.4) return true;
    if (off() < 96) {
      const { goals } = require('mineflayer-pathfinder');
      const movements = walking(current);
      current.pathfinder.setMovements(movements);
      await Promise.race([current.pathfinder.goto(new goals.GoalBlock(Math.floor(start.x), Math.floor(start.y + 0.01), Math.floor(start.z))).catch(() => {}), wait(60_000)]);
      if (bot !== current || !current.entity) return false;
      current.pathfinder.setGoal(null);
      // The last half block, to the same place within it
      for (let i = 0; i < 20 && bot === current && off() > 0.15 && off() < 2; i += 1) {
        await current.lookAt(current.entity.position.offset(start.x - current.entity.position.x, current.entity.height || 1.62, start.z - current.entity.position.z), true).catch(() => {});
        current.setControlState('sneak', true);
        current.setControlState('forward', true);
        await wait(60);
        current.setControlState('forward', false);
        await wait(60);
      }
      if (bot !== current || !current.entity) return false;
      current.setControlState('sneak', false);
      await current.look(start.yaw, start.pitch, true).catch(() => {});
    }
    if (off() > 1) note('warning', 'Landed, but could not get back to the spot it stood on before.', 'warn');
    return true;
  }

  /** Where the sky is open above the bot; walks out of a house or a tree if it must. */
  async function underOpenSky(current, stale) {
    const open = () => {
      const top = surface(Math.floor(current.entity.position.x), Math.floor(current.entity.position.z));
      return flight.collision.clearVertical(current.entity.position, 1, flight.collision.maxY() + 2 - current.entity.position.y)
        >= flight.collision.maxY() + 1 - current.entity.position.y && top;
    };
    if (open()) return true;
    const { goals } = require('mineflayer-pathfinder');
    const movements = walking(current);
    const feet = current.entity.position;
    const spots = [];
    for (const column of columnsAround(spot(feet), 32)) {
      if (column?.safe && Math.abs(column.y - feet.y) <= 16) spots.push(column);
    }
    for (const column of spots.filter((_, i) => i % Math.ceil(spots.length / 6 || 1) === 0).slice(0, 6)) {
      current.pathfinder.setMovements(movements);
      await Promise.race([
        current.pathfinder.goto(new goals.GoalBlock(column.x, Math.round(column.y), column.z)).catch(() => {}),
        wait(30_000)
      ]);
      if (stale()) return false;
      current.pathfinder.setGoal(null);
      if (open()) return true;
    }
    return false;
  }

  // ---------- The flight: asked by elytraFlight every tick

  function setMode(next) {
    if (mode === next) return;
    mode = next;
    blocked = 0;
    settle = jam = 0;
    detour = null;
    target = null;
    if (next === 'return') note('phase', 'Flying home to land.');
  }

  const center = chunk => chunk * 16 + 8;
  const cruiseY = () => flight.collision.maxY() + CRUISE_OVER_TOP;

  /** Straight to a place at the cruising height, slowing down in front of it. */
  function towards(position, x, z, { maxSpeed = Infinity, precise = false, through = false } = {}) {
    const dx = x - position.x;
    const dz = z - position.z;
    const distance = Math.hypot(dx, dz);
    const slow = through ? Infinity : Math.max(precise ? 1 : 8, distance * 2.5);
    return { distance, wish: { x: dx, z: dz, climb: 0, maxSpeed: Math.min(maxSpeed, slow, distance * 20) } };
  }

  function pilot({ position, flying: inAir, tick }) {
    steeredAt = Date.now();
    if (!run) return {};
    if (!inAir) {
      // Came down on its own ground: landed
      if (mode === 'land') { mode = 'landed'; setImmediate(landed); }
      return { climb: mode === 'landed' ? 0 : 1 };
    }
    if (mode === 'land') return landing(position);
    const wish = wayRound(position, flyOn({ position, tick }));
    return run.maxSpeed ? { ...wish, maxSpeed: Math.min(run.maxSpeed, wish.maxSpeed ?? Infinity) } : wish;
  }

  /** The flight never goes into a chunk that is not there. One that never came, right in the way, is flown round. */
  function wayRound(position, wish) {
    const wants = Math.hypot(wish.x || 0, wish.z || 0) > 1 && !wish.climb && (wish.maxSpeed ?? Infinity) > 4;
    if (!wants) { if (!settle) jam = 0; return wish; }
    if (detour) {
      detour.left -= 1;
      if (detour.left > 0) return { ...detour.wish };
      detour = null;
    }
    if (flight.getStats().speed > 2) { jam = Math.max(0, jam - 1); return wish; }
    jam += 1;
    if (jam >= JAM_LEAVE_TICKS) { jam = 0; setImmediate(escape, 'warning', 'The world ahead does not load.'); return {}; }
    if (jam % JAM_TICKS) return wish;
    const ahead = Math.atan2(wish.z, wish.x);
    // The least turn that leads anywhere; when it got nowhere before, a wider one
    for (let turn = 1; turn <= 5; turn += 1) {
      for (const side of [1, -1]) {
        const angle = ahead + side * turn * Math.PI / 6;
        const x = Math.cos(angle);
        const z = Math.sin(angle);
        let free = true;
        for (let d = 8; d <= 64 && free; d += 8) free = flight.collision.isLoaded(position.x + x * d, position.z + z * d);
        if (!free) continue;
        detour = { left: DETOUR_TICKS, wish: { x, z, climb: 0, maxSpeed: MIN_SWEEP_SPEED } };
        return { ...detour.wish };
      }
    }
    return wish;
  }

  function flyOn({ position, tick }) {
    if (position.y < cruiseY() - 0.5) {
      // Joined under something: sideways until the way up is free
      if (flight.collision.clearVertical(position, 1, 1) < 0.5) {
        blocked += 1;
        const angle = Math.floor(blocked / 30) * 2.4;
        return { x: Math.cos(angle), z: Math.sin(angle), climb: 1, maxSpeed: 8 };
      }
      return { climb: 1 };
    }
    if (parked) return {};
    if (mode === 'return') return returning(position);
    if (run.paused || !planner || mode !== 'sweep') return {};
    return sweeping(position, tick);
  }

  function sweeping(position, tick) {
    const cx = Math.floor(position.x / 16);
    const cz = Math.floor(position.z / 16);
    if (!leg) {
      leg = planner.next(cx, cz, reach);
      settle = 0;
      if (!leg) {
        const skipped = planner.skipped ? `, ${planner.skipped} chunks never loaded` : '';
        setImmediate(wrapUp, 'completed', `Explored ${sizeOf(run.area)}${skipped}.`);
        return {};
      }
      leg.stage = 'start';
      // Seen from a little to the side: what is right under the bot never leaves its sight to be sent anew
      if (leg.retry % 2 && fullReach > ASIDE) for (const aim of [leg.start, leg.end]) aim[leg.alongX ? 'cz' : 'cx'] += ASIDE;
      if (planner.lastRound && !run.lastRound) { run.lastRound = true; note('phase', `Flying over ${planner.remaining} missed chunks again.`); }
    }
    const aim = leg[leg.stage];
    const along = planner.along(leg, cx, cz);
    // Nothing to wait for any more: on to the next, wherever along the strip the bot is
    if (!leg.retry && !planner.missingIn(leg, leg.from, leg.to).missing) { nextLeg(); return keepOn(); }
    const { distance, wish } = towards(position, center(aim.cx), center(aim.cz), { through: leg.stage === 'start' && !leg.retry, maxSpeed: leg.stage === 'start' ? Infinity : leg.retry ? MIN_SWEEP_SPEED : sweepSpeed });
    // The place itself may lie in a chunk that is not there: as near as it gets will do
    const there = jam >= JAM_TICKS - 1 && distance < JAM_NEAR;
    if (leg.stage === 'start') {
      if (there || distance < (leg.retry ? 6 : TURN_AT)) leg.stage = 'end';
      steady = wish;
      return wish;
    }
    // The strip's sides fall behind when the server sends slower than the bot flies
    if (tick % 20 === 0 && !leg.retry) {
      const back = leg.forward ? -1 : 1;
      const { missing, looked } = planner.missingIn(leg, along + back * 2, along + back * 6);
      if (looked && missing > looked * 0.15) sweepSpeed = Math.max(MIN_SWEEP_SPEED, Math.min(sweepSpeed, flight.getStats().speed || Infinity) * 0.9);
      else if (Number.isFinite(sweepSpeed)) sweepSpeed = sweepSpeed > flight.settings.speed ? Infinity : sweepSpeed + 2;
    }
    steady = wish;
    if (distance > 6 && !there && !settle) return wish;
    // The last chunks are still on their way
    settle += 1;
    const { missing } = planner.missingIn(leg, along - reach, along + reach);
    if (missing && settle < (leg.retry ? RETRY_SETTLE_TICKS : SETTLE_TICKS)) {
      // The server may take them for sent: looking away, and back again, has it send them once more
      if (leg.retry && settle === LOOK_AWAY_TICK) lookAround(MIN_REACH);
      if (leg.retry && settle === LOOK_AWAY_TICK + 15) lookAround(VIEW_DISTANCE);
      return {};
    }
    if (lookingAway) lookAround(VIEW_DISTANCE);
    nextLeg();
    return wish;
  }

  /** The way it was going, for the tick in which the next strip is chosen. */
  let steady = {};
  function keepOn() { return steady; }

  function nextLeg() {
    const width = Math.max(leg.middle - leg.lo, leg.hi - leg.middle);
    const { retry } = leg;
    const seen = planner.finish(leg);
    // Learns what really loads to the sides, and tries a little more now and then
    if (!retry && seen < width) {
      reach = Math.max(MIN_REACH, seen);
      // Time and again: the server does not send that far
      narrow += 1;
      if (narrow >= 3) { narrow = 0; fullReach = Math.max(MIN_REACH, fullReach - 1); }
    } else {
      if (!retry && width >= reach) narrow = 0;
      if (reach < fullReach) reach += 1;
    }
    leg = null;
    settle = jam = 0;
  }

  function lookAround(viewDistance) {
    lookingAway = viewDistance !== VIEW_DISTANCE;
    try { bot.setSettings?.({ viewDistance }); } catch {}
  }

  function returning(position) {
    target ||= run.home || spot(position);
    const { distance, wish } = towards(position, target.x + 0.5, target.z + 0.5);
    if (distance > 24) return wish;
    // Near enough to see the ground: where exactly
    settle += 1;
    if (settle < 20) return wish;
    const place = landingPlace(target);
    if (place) { mode = 'land'; target = place; return {}; }
    // Only sea, lava or a hole here: looks further on
    blocked += 1;
    settle = 0;
    if (blocked > 40) {
      setImmediate(() => {
        note('error', 'There is nowhere to land: the bot leaves in the air and lands when it is next in the game.', 'error');
        const { state, message, level } = run?.ending || {};
        run.leaveAfter = true;
        void end(state || 'stopped', message || 'Nowhere to land.', level);
      });
      return {};
    }
    const angle = blocked * 2.4;
    target = { x: Math.floor((run.home || position).x + Math.cos(angle) * blocked * 24), z: Math.floor((run.home || position).z + Math.sin(angle) * blocked * 24) };
    return wish;
  }

  function landingPlace(around) {
    const room = column => column?.safe && [[1, 0], [-1, 0], [0, 1], [0, -1]].every(([dx, dz]) => {
      const side = surface(column.x + dx, column.z + dz);
      return side && side.y <= column.y + 0.01 && !/lava|fire|magma/.test(side.name);
    });
    // Home itself does as it is: the bot stood there
    const home = surface(around.x, around.z);
    if (home?.safe) return home;
    for (const column of columnsAround(around, 24)) if (room(column)) return column;
    return null;
  }

  function landing(position) {
    const { distance, wish } = towards(position, target.x + 0.5, target.z + 0.5, { precise: true });
    if (distance > 0.15) return { ...wish, maxSpeed: Math.max(0.4, Math.min(wish.maxSpeed, distance * 8)) };
    return { climb: -1 };
  }

  async function landed() {
    const ending = run?.ending;
    flight?.stop();
    note('phase', 'Landed.');
    if (run) run.landed = true;
    if (run && ending) { await end(ending.state, ending.message, ending.level); return; }
    mode = 'idle';
  }

  /** Comes into the game in the air with no run (stopped up there, say): down, gently. */
  function rescue() {
    const current = bot;
    setTimeout(() => {
      if (bot !== current || run || !current.entity || current.entity.onGround || current.entity.isInWater || flight.isActive()) return;
      if (flight.collision.clearVertical(current.entity.position, -1, 8) < 8 || !flight.elytraRemaining()) return;
      log('[AreaExplorer] In the air with no run: landing.');
      let place = null;
      flight.start(({ position, flying: inAir }) => {
        if (!inAir) { if (current.entity.onGround) setImmediate(() => flight?.stop()); return {}; }
        place ||= landingPlace(spot(position));
        if (!place) return { climb: position.y < cruiseY() ? 1 : 0, x: 1, maxSpeed: 20 };
        const { distance, wish } = towards(position, place.x + 0.5, place.z + 0.5, { precise: true });
        return distance > 0.15 ? { ...wish, maxSpeed: Math.max(0.4, Math.min(20, distance * 8)) } : { climb: -1 };
      });
    }, 1500).unref?.();
  }

  // ---------- What the bot sees

  function loaded(cx, cz, column) {
    // Before the flight it may not be the right world yet; once it is, all that is there comes here
    if (!run || !planner || !column || mode === 'prepare' || parked) return;
    // On the way to a place far off: of no interest to whoever asked for the place
    if (run.private && !inside(run.area, cx, cz)) return;
    if (planner.mark(cx, cz)) { unsent.set(`${cx},${cz}`, { cx, cz }); run.stumbles = 0; }
    queue.push({ cx, cz, column, look: true });
    waiting.set(`${cx},${cz}`, { cx, cz, column, since: Date.now() });
    for (let dz = -1; dz <= 1; dz += 1) {
      for (let dx = -1; dx <= 1; dx += 1) if (waiting.has(`${cx + dx},${cz + dz}`) && surrounded(cx + dx, cz + dz)) drawNext(`${cx + dx},${cz + dz}`);
    }
    startScan();
  }

  function startScan() { if (!scanning && queue.length) { scanning = true; setImmediate(scanSome); } }

  function surrounded(cx, cz) {
    for (let dz = -1; dz <= 1; dz += 1) for (let dx = -1; dx <= 1; dx += 1) if (!bot?.world.getColumn(cx + dx, cz + dz)) return false;
    return true;
  }

  function drawNext(key) {
    queue.push({ ...waiting.get(key), look: false });
    waiting.delete(key);
  }

  /** The edge of what the bot sees has no more chunks coming: it is drawn as it is. */
  function drawEdges(after = EDGE_WAIT_MS) {
    for (const [key, { since }] of waiting) if (Date.now() - since >= after) drawNext(key);
    startScan();
  }

  /** A few milliseconds at a time: the other bots live in this process too. */
  function scanSome(budget = SCAN_BUDGET_MS) {
    const until = performance.now() + budget;
    while (queue.length && performance.now() < until) {
      const { cx, cz, column, look } = queue.shift();
      try {
        if (look) { finds?.scanChunk(cx, cz, column); continue; }
        map?.drawChunk(cx, cz, column);
        xaero?.drawChunk(cx, cz, column);
      } catch (error) { lastError = `Chunk ${cx}, ${cz}: ${error.message}`; }
    }
    scanning = queue.length > 0;
    if (scanning) setTimeout(scanSome, 4).unref?.();
  }

  async function drainScans() { drawEdges(0); while (queue.length) { scanSome(20); await new Promise(setImmediate); } }

  async function sendMap(force = false) {
    if (!map || !run && !force) return;
    if (mapping) { await mapping.catch(() => {}); if (!force) return; }
    const { server, dimension } = map.scope;
    const store = map.scope.private ? link.vandora : link;
    lastMap = Date.now();
    drawEdges();
    const undrawn = new Set([...waiting.keys(), ...queue.map(({ cx, cz }) => `${cx},${cz}`)]);
    const sent = [...unsent].filter(([key]) => !undrawn.has(key));
    mapping = (async () => {
      await map.flush((layer, x, z, png) => store.putRegion(server, layer, x, z, png));
      for (const [key, chunk] of sent) if (unsent.get(key) === chunk) unsent.delete(key);
      await xaero?.flush((x, z, packed) => store.putXaero(server, dimension, x, z, packed), { force });
    })();
    try { await mapping; } finally { mapping = null; }
  }

  // ---------- What the flight takes

  /** Adds what this connection's flight took since the last look to the run's own count. */
  function tally() {
    if (!flight) return;
    const now = flight.getStats();
    const since = name => (now[name] >= (counted[name] || 0) ? now[name] - (counted[name] || 0) : now[name]);
    if (run) {
      const took = run.took ||= { worn: 0, changed: 0, blocks: 0, ticks: 0 };
      took.worn += since('durabilityLost');
      took.changed += since('swaps');
      took.blocks += since('distance');
      took.ticks += since('flightTicks');
    }
    counted = now;
  }

  /** The flight in numbers, for the administrators. */
  function flightFacts() {
    tally();
    const { worn = 0, changed = 0, blocks = 0, ticks = 0 } = run?.took || {};
    const facts = { worn, changed, blocks: Math.round(blocks), seconds: Math.round(ticks / 20), maxSpeed: run?.maxSpeed || null, leaveAfter: Boolean(run?.leaveAfter), ...(run?.drops ? { drops: run.drops } : {}) };
    if (planner) facts.chunks = { done: planner.done - planner.known, total: planner.total - planner.known, skipped: planner.skipped };
    if (!inGame() || !flight) return facts;
    const on = flight.elytraRemaining();
    const spares = flight.spares().map(item => flight.elytraRemaining(item));
    return {
      ...facts, speed: Math.round(flight.getStats().speed), health: Math.round(Number(bot.health) || 0), food: Math.round(Number(bot.food) || 0),
      elytra: { on, spares: spares.length, left: spares.reduce((sum, left) => sum + left, on) }
    };
  }

  // ---------- Reporting

  function phase() {
    if (!run) return inGame() ? 'IDLE' : 'MENU';
    if (!inGame()) return 'MENU';
    if (!planner || mode === 'prepare') return 'SCAN';
    if (finishing === run || mode === 'return' || mode === 'land' || mode === 'landed') return 'HOME';
    return planner.lastRound ? 'CLEANUP' : 'SWEEP';
  }

  /** Seconds left, from how fast chunks came in over the last minutes. */
  function eta() {
    if (!planner || run.paused || mode !== 'sweep') return null;
    const now = Date.now();
    if (!pace.length || now - pace[pace.length - 1].at > 5_000) pace.push({ at: now, left: planner.remaining });
    while (pace.length > 2 && now - pace[0].at > 5 * 60_000) pace.shift();
    const gone = pace[0].left - planner.remaining;
    const took = (now - pace[0].at) / 1000;
    return gone > 0 && took > 10 ? Math.round(planner.remaining * took / gone) : null;
  }

  /** How the area's sections go, as the site draws them; null for an area too small to split. */
  function sectionState() { return planner && run.sections && planner.sectionCount > 1 ? { ...planner.sectionState(), reach } : null; }

  function statusReport() {
    // Nobody is told where a bot with no run stands: it may be somebody's base
    if (!run || run.private) return { player: account().username, phase: inGame() ? 'IDLE' : 'MENU', mode: 'Strips', paused: false };
    const at = bot?.entity?.position;
    const body = {
      player: account().username, phase: phase(), mode: run?.kind === 'RESCAN' ? 'Rescan' : 'Sectors', paused: Boolean(run?.paused),
      // Left out when not known: null would count as 0
      percent: run && planner ? planner.percent : undefined, etaSeconds: (run && eta()) ?? undefined,
      ...(at ? { x: Math.floor(at.x), y: Math.floor(at.y), z: Math.floor(at.z), yaw: (180 - bot.entity.yaw * 180 / Math.PI + 360) % 360 } : {})
    };
    if (run && inGame()) {
      const sectors = sectionState();
      const { minCX, minCZ, maxCX, maxCZ } = run.area;
      body.area = { minX: minCX * 16, minZ: minCZ * 16, maxX: maxCX * 16 + 15, maxZ: maxCZ * 16 + 15, ...(sectors ? { sectors } : {}) };
      const { worn, elytra } = flightFacts();
      if (elytra) body.area.elytra = { worn, left: elytra.left, spares: elytra.spares };
      if (finds) body.runFinds = { ...finds.counts };
      const due = sentCoverage.run !== run || Date.now() - sentCoverage.at > COVERAGE_MS;
      if (planner && due && (sentCoverage.run !== run || sentCoverage.version !== planner.version)) {
        body.coverage = planner.coverage();
        // Another run's grid may have had the same number
        body.coverage.version = Math.floor(Date.now() / 1000) % 2 ** 31;
        sentCoverage = { at: Date.now(), version: planner.version, run };
      }
    }
    return body;
  }

  async function report({ force = false } = {}) {
    if (reporting && !force) return;
    reporting = true;
    lastReport = Date.now();
    const sentFinds = outFinds.splice(0, 500);
    const sentEvents = outEvents.splice(0, 200);
    const updates = [...outUpdates.values()];
    // Off the server in the middle of a run, a mod says nothing: its timeline shows it
    const silent = run?.startedFlying && !run.private && !inGame() && isEnabled() && Date.now() - offSince < SILENT_MS;
    try {
      const answer = await link.report({
        server: run?.server || serverName(), dimension: (!run?.private && run?.dimension) || bot?.game?.dimension || 'overworld',
        finds: sentFinds, events: sentEvents, commandUpdates: updates, ...(silent ? {} : { status: statusReport() })
      });
      for (const update of updates) {
        if ((answer.commandAcks || []).includes(update.id) && outUpdates.get(update.id) === update) outUpdates.delete(update.id);
      }
      for (const command of answer.commands || []) await take(command);
    } catch (error) {
      outFinds.unshift(...sentFinds);
      outEvents.unshift(...sentEvents);
      if (lastError !== error.message) log(`[AreaExplorer] Could not report to the site: ${error.message}`, 'warn');
      lastError = error.message;
    } finally { reporting = false; }
  }

  /** To Vandora: what was found, how it goes, and whether something else is asked for. */
  async function reportScan({ force = false } = {}) {
    if (!link.vandora) return;
    const found = scanFinds.splice(0, 500);
    try {
      if (found.length) await link.vandora.putFinds(run?.server || serverName(), DIMENSION_OF_SCANS, found);
    } catch (error) { scanFinds.unshift(...found); throw error; }
    if (run?.private) {
      const at = bot?.entity?.position;
      await link.vandora.saveScan(run.scanId, {
        state: 'running', message: run.said || '',
        progress: {
          phase: phase(), paused: Boolean(run.paused), percent: planner ? planner.percent : 0, etaSeconds: eta(), online: inGame(), sections: sectionState(), flight: flightFacts(),
          ...(at ? { x: Math.floor(at.x), y: Math.floor(at.y), z: Math.floor(at.z), yaw: Math.round((180 - bot.entity.yaw * 180 / Math.PI + 360) % 360), way } : {}), ...(finds ? { finds: { ...finds.counts } } : {})
        }
      });
    } else if (scanEnd) {
      const ended = scanEnd;
      await link.vandora.saveScan(ended.id, ended);
      if (scanEnd === ended) scanEnd = null;
    }
    if (force || Date.now() - lastAsked < SCAN_ASK_MS) return;
    lastAsked = Date.now();
    const request = await link.vandora.scanRequest();
    if (request) await takeScan(request);
  }

  let scanReporting = false;
  let scanTrouble = null;
  async function keepScan(options) {
    if (scanReporting && !options?.force) return;
    scanReporting = true;
    try {
      await reportScan(options);
      scanTrouble = null;
    } catch (error) {
      // Once for as long as it lasts, and without the query: that names the place
      const trouble = error.code || 'database error';
      if (trouble !== scanTrouble) log(`[AreaExplorer] Could not reach the private scans: ${trouble}`, 'warn');
      scanTrouble = trouble;
    } finally { scanReporting = false; }
  }

  let beat = 0;
  async function heartbeat() {
    await ready;
    if (disposed) return;
    const now = Date.now();
    beat += 1;
    if (beatAt) late = [...late.slice(-59), now - beatAt - 500];
    beatAt = now;
    const here = run?.private && inGame() ? bot.entity?.position : null;
    if (here) way = [...way.slice(1 - WAY_LENGTH), [now, Math.round(here.x), Math.round(here.z)]];
    tally();
    if (run && inGame() && flight?.isActive()) {
      if (beat % 2 === 0) {
        try {
          finds?.scanEntities();
          const at = bot.entity.position;
          if (beat % 20 === 0) finds?.forget(Math.floor(at.x / 16), Math.floor(at.z / 16));
        } catch (error) { lastError = error.message; }
        finds?.confirmBases().catch(error => { lastError = error.message; });
      }
      if (now - lastMap > MAP_MS && !mapping) sendMap().catch(error => { lastError = `Map: ${error.message}`; });
      if (now - lastSave > SAVE_MS) void save();
      checkElytra();
      if (run && now - steeredAt > FROZEN_MS) { steeredAt = now; escape('warning', 'The world round the bot did not load.'); }
      if (flight?.isFlying() || mode !== 'sweep') groundedSince = now;
      else if (run && now - groundedSince > TAKEOFF_MS) { groundedSince = now; await stumble('stopped', 'The bot cannot take off from where it stands.', 'error'); }
    }
    if (now - lastReport >= (run ? REPORT_MS : IDLE_REPORT_MS) - 50) {
      await report();
      await keepScan();
    }
  }

  /** Elytra points to go home with: what the way takes at the rate they went so far, and some over. */
  function pointsHome() {
    const { worn = 0, blocks = 0 } = run.took || {};
    const at = bot.entity.position;
    const way = run.home ? Math.hypot(at.x - run.home.x, at.z - run.home.z) : 0;
    return WORN_OUT + (blocks > 1_000 ? Math.ceil(way * worn / blocks * 1.5) : 0);
  }

  function checkElytra() {
    if (!flight.isFlying() || flight.isSwapping()) return;
    const left = flight.elytraRemaining();
    const spare = flight.spares().reduce((sum, item) => sum + flight.elytraRemaining(item), 0);
    if (spare > 0) return;
    if (left <= 2) {
      // Falls with the next point: out, and not back in
      run.leaveAfter = true;
      void end('stopped', 'The elytra is worn out in the air: the bot left the server. Repair it before it joins again.', 'error');
    } else if (left <= pointsHome() && !run.ending) wrapUp('stopped', `The elytra is nearly worn out (${left} left) and there is no spare.`, 'warn');
  }

  // ---------- The bot

  function onChunk(corner) {
    if (!run || !planner) return;
    const cx = Math.floor(corner.x / 16);
    const cz = Math.floor(corner.z / 16);
    loaded(cx, cz, bot.world.getColumn(cx, cz));
  }

  function onWorld(packet) {
    seed = seedOf(packet) ?? seed;
    // Put into another world in the middle of the flight: it goes on when it is back in its own
    if (!run || !flight?.isActive() || bot.health <= 0) return;
    flight.stop();
    leg = target = null;
    mode = 'prepare';
    keepSeen();
    void fly();
  }

  function onHealth() {
    const { health } = bot;
    // Off the server nothing heals: only one that is being hurt leaves, not one that came in like that
    if (run && flight?.isActive() && health > 0 && health <= LEAVE_HEALTH && health < healthBefore) escape('warning', `Health is down to ${Math.round(health)}.`);
    healthBefore = health;
  }

  function onDeath() {
    if (run) { note('death', 'The bot died.', 'error'); run.home = run.start = null; void end('stopped', 'The bot died.', 'error'); }
  }

  function onEntityStatus(packet) {
    if (run && packet.entityStatus === 35 && packet.entityId === bot?.entity?.id) escape('totem', 'A totem was used up.');
  }

  function onSetback(info) {
    const now = Date.now();
    // One hitch is answered with a pull for every step sent during it: that is one, not many
    if (now - (setbacks.at(-1) ?? 0) >= 500) setbacks = [...setbacks.filter(at => now - at < 60_000), now];
    if (now - lastSetbackNote > 60_000) {
      lastSetbackNote = now;
      note('warning', `The server pulled the bot back at ${Math.round(info.speed)} blocks/s${Math.abs(info.vertical) > 1 ? `, ${Math.round(info.vertical)} up` : ''}.`, 'warn');
    }
    if (setbacks.length >= 15 && run) { setbacks = []; escape('warning', 'The server keeps pulling the bot back.'); }
  }

  function attachBot(next) {
    if (bot === next) return;
    detachBot();
    bot = next || null;
    escaping = null;
    kicked = endedBy = '';
    connectedAt = Date.now();
    bot?.on?.('kicked', onKicked);
    bot?.on?.('error', onError);
    // Before whoever takes the bot away from here on the same event
    bot?.prependListener?.('end', onEnd);
    for (const name of ['login', 'respawn']) bot?._client?.on?.(name, onWorld);
  }

  function onSpawn(spawned = bot) {
    if (spawned !== bot) attachBot(spawned);
    if (!bot || flight) return;
    const current = bot;
    flight = createElytraFlight(current, { verticalSpeed: CLIMB_SPEED, ...flightOptions, onSetback, log: message => log(`[AreaExplorer] ${message}`) });
    current.on('chunkColumnLoad', onChunk);
    current.on('health', onHealth);
    current.on('death', onDeath);
    current._client.on('entity_status', onEntityStatus);
    void ready.then(catchUp).then(() => {
      if (bot !== current || disposed) return;
      if (run) void fly(); else rescue();
    });
  }

  function onKicked(reason) { kicked = disconnectReasonText(reason, bot?.registry?.language) || 'the server gave no reason'; }
  function onError(error) { kicked ||= error?.message || String(error); }

  function onEnd(reason) { endedBy = String(reason || ''); }

  /** Cut off in the middle of a flight, by the server or the network: what is known of it, to find out why. */
  function dropped() {
    // Told to leave, by the run itself, the site or a restart of the process
    const told = escaping === bot || (!kicked && !CUT_OFF.has(endedBy));
    if (told) { note('disconnect', 'Off the server.', 'warn'); return; }
    const reason = kicked || 'the connection broke off';
    const drops = run.drops ||= { count: 0 };
    drops.count += 1;
    drops.reason = reason.slice(0, 200);
    drops.at = Date.now();
    const behind = Math.max(0, ...late);
    const facts = [`after ${Math.round((Date.now() - connectedAt) / 1000)} s`, `at ${Math.round(flight?.getStats().speed || 0)} blocks/s`, behind > 1_000 ? `the bot ran up to ${(behind / 1000).toFixed(1)} s late` : ''];
    note('disconnect', `Off the server: ${drops.reason}`, 'warn');
    log(`[AreaExplorer] Connection lost ${facts.filter(Boolean).join(', ')}: ${drops.reason}`, 'warn');
  }

  /** All that was seen goes on the map before another connection begins one anew: it counts as explored already. */
  function keepSeen() { keeping = drainScans().then(() => sendMap(true)).catch(error => { lastError = `Map: ${error.message}`; }); }

  function detachBot() {
    if (!bot) return;
    tally();
    const flew = run && flight?.isActive();
    drawEdges(0);
    session += 1;
    mode = 'idle';
    leg = target = null;
    flight?.dispose();
    flight = null;
    counted = {};
    way = [];
    finds = finds && run ? (run.finds = finds.memory(), null) : null;
    bot.removeListener?.('chunkColumnLoad', onChunk);
    bot.removeListener?.('health', onHealth);
    bot.removeListener?.('death', onDeath);
    bot.removeListener?.('kicked', onKicked);
    bot.removeListener?.('error', onError);
    bot.removeListener?.('end', onEnd);
    bot._client?.removeListener?.('entity_status', onEntityStatus);
    for (const name of ['login', 'respawn']) bot._client?.removeListener?.(name, onWorld);
    if (flew) { dropped(); void save(); keepSeen(); }
    bot = null;
    offSince = Date.now();
  }

  // ---------- From the site and the runtime

  function requireRun() {
    if (!run) throw new Error('The Area Explorer has no run going.');
  }
  function pause() {
    requireRun();
    if (!run.paused && !run.ending) { run.paused = true; note('pause', 'Paused: holding its place in the air.'); void save(); }
    return getStatus();
  }
  function resume() {
    requireRun();
    if (run.paused) { run.paused = false; pace = []; note('resume', 'Going on.'); void save(); }
    return getStatus();
  }
  function stop() {
    requireRun();
    if (!run.ending) wrapUp('stopped', 'Stopped from the site.', 'info');
    return getStatus();
  }

  /** While it flies: { maxSpeed: blocks a second or null for as fast as it goes, leaveAfter: off the server once it has landed }. */
  function configure({ maxSpeed, leaveAfter } = {}) {
    requireRun();
    if (maxSpeed !== undefined) {
      if (maxSpeed !== null && !(Number.isInteger(maxSpeed) && maxSpeed >= SPEED_LIMITS.min && maxSpeed <= SPEED_LIMITS.max)) {
        throw new Error(`The speed must be from ${SPEED_LIMITS.min} to ${SPEED_LIMITS.max} blocks a second.`);
      }
      run.maxSpeed = maxSpeed;
    }
    if (leaveAfter !== undefined) run.leaveAfter = Boolean(leaveAfter);
    void save();
    return getStatus();
  }

  /** { section: its number, row by row, action: 'fly' now, or 'skip' }. */
  function section({ section: number, action } = {}) {
    requireRun();
    if (!planner || !run.sections) throw new Error('The bot has not begun yet.');
    if (run.ending) throw new Error('The bot is on its way home.');
    if (!Number.isInteger(number) || number < 0 || number >= planner.sectionCount) throw new Error('There is no such section.');
    if (!['fly', 'skip'].includes(action)) throw new Error('Unknown action for a section.');
    if (action === 'skip') planner.passOver(number);
    else {
      planner.flyTo(number);
      run.lastRound = false;
      // What is in sight already does not load again
      if (inGame()) for (const { chunkX, chunkZ, column } of bot.world.getColumns()) loaded(Number(chunkX), Number(chunkZ), column);
    }
    leg = null;
    pace = [];
    void save();
    return getStatus();
  }

  const controls = { pause, resume, stop, configure, section };
  /** What the site's buttons ask for. */
  function control(action, payload) {
    if (!Object.hasOwn(controls, action)) throw new Error('Unsupported Area Explorer action.');
    return controls[action](payload);
  }

  function getStatus() {
    // The status is seen by others than the administrators
    if (run?.private) {
      return { enabled: true, running: Boolean(flight?.isActive()), paused: Boolean(run.paused), phase: 'PRIVATE', kind: null, area: null, percent: null, reach, lastError: null, flight: null, private: true };
    }
    return {
      enabled: Boolean(run), running: Boolean(run && flight?.isActive()), paused: Boolean(run?.paused), phase: phase(),
      kind: run?.kind || null, area: run?.area || null, percent: run && planner ? Math.round(planner.percent * 10) / 10 : null,
      reach, lastError, flight: flight?.isActive() ? flight.getStats() : null
    };
  }

  return {
    /** Resolves once a run from before a restart is known. */
    ready,
    attachBot, onSpawn, detachBot, pause, resume, stop, control, getStatus,
    isBusy: () => Boolean(run || flight?.isActive()),
    /** Players near, and the like: what would lock an idle bot out only sends a run off for a while. */
    escape: message => { if (!run || !flight?.isActive()) return false; escape('warning', message); return true; },
    /** The process is about to end: the bot holds still, and all there is gets saved, the run itself first. */
    async flush() {
      parked = true;
      if (run && !restored) await save();
      keepSeen();
      await keeping;
      if (run && !restored) await save();
      await report({ force: true }); await keepScan({ force: true }); link.flushMap?.(); await link.flush?.();
    },
    dispose() {
      if (disposed) return;
      detachBot();
      disposed = true;
      clearInterval(timer);
    },
    _run: () => run, _take: take, _report: report, _scan: keepScan
  };
}

module.exports = { AREA_EXPLORER_ROLE, createAreaExplorer };
