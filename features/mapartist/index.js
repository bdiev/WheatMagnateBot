'use strict';

/**
 * Mapartist: the bot builds flat carpet map arts from a schematic and turns
 * each into a locked map. A schematic of several maps is built tile by tile on
 * the same platform. The stages of one tile:
 *
 *   build    the bot looks at the whole area first and goes on from what stands
 *            there; carpets are fetched from the chests as they run out and placed in
 *            a snake of small patches; every cell is read back from the world,
 *            wrong carpets are broken and placed again
 *   draw     an empty map is used at the edge of the area and held on a lap around
 *            it, until the picture the server sends matches the schematic
 *   lock     the map is locked with a glass pane in the cartography table
 *   name     with an anvil set, the map gets the name of the map art and its
 *            number there. That takes a level, so no map is begun without enough
 *            levels for all that are left
 *   store    the map goes into the output chest. Opening that chest also turns
 *            the water on
 *   wash     one lap around the area, then the bot waits until the water took every
 *            carpet, close to those it cannot see from where it stands
 *   drain    the output chest is opened again, which turns the water off
 *   dry      the same until the water is gone; the bot breaks leftover carpets, and
 *            throws what it picked up into the water at the drop point
 *
 * Only the area has to be set. The chests, their colours (a carpet lies on top
 * of each), the table and the trapped chest are read from the world.
 *
 * The stage is saved before anything it cannot repeat, so a restart goes on
 * where it was and never opens the output chest once too often.
 * After the last map the next map art of the queue begins, if there is one.
 * When the chests run out of a colour, the bot stands on the pressure plate of
 * the carpet dupers for a while, if its place is set.
 * It never stops on its own before the last tile: every error is retried.
 */

const fs = require('node:fs');
const path = require('node:path');
const { Vec3 } = require('vec3');
const { STORAGE_REACH, containerInteraction, sendContainerClick } = require('../../minecraft/container-interaction');
const { countSafeFood, findSafeFood } = require('../../minecraft/food-safety');
const {
  CELLS, COLORS, EMPTY, MAP_SIZE, PATCHES,
  carpetColor, carpetName, countMapErrors, decodeTile, isPosition, mapArea, mapAround, mapName, planCarpets, timeLeft
} = require('./plan');
const { aimAtWater, readPlatform } = require('./platform');

const MAPARTIST_ROLE = 'mapartist';
// The dispensers that flood the platform are part of its floor: a plain click
// opens them, a sneaking one places the carpet
const INTERACTIVE_FLOOR = /^(dispenser|dropper|hopper|note_block|crafter|barrel|crafting_table|cartography_table|.*(chest|shulker_box|furnace|smoker|_button|repeater|comparator|trapdoor))$/;
const STAGES = ['build', 'draw', 'lock', 'name', 'store', 'wash', 'drain', 'dry', 'next', 'rest', 'done'];
// After the last map the bot runs the dupers for so long, then it leaves the game
const REST_MINUTES = 10;
const POINTS = ['start', 'end', 'mapChest', 'paneChest', 'table', 'anvil', 'outputChest', 'dropPoint', 'duperPlate', 'foodChest'];
const areaOf = config => config.end ? mapArea(config.start, config.end) : mapAround(config.start);
const MAX_CARPET_CHESTS = 32;

// What a cell holds besides a colour number
const AIR = -1;
const WATER = -2;
const OTHER = -3;
const UNKNOWN = -4;

const PLACE_REACH = 4.4;
// Placements waiting for the server's answer at once
const MAX_IN_FLIGHT = 4;
const PLACE_ANSWER_MS = 1_500;
const MAX_PLACE_ATTEMPTS = 6;
const STANDING_EYE = 1.62;
const SNEAKING_EYE = 1.27;
// For empty maps and glass panes, which stay with the bot between tiles, and
// the map being drawn
const RESERVED_SLOTS = 3;
const MAX_PICTURES = 64;
// With less food than this the bot goes to the food chest for another stack
const FEW_FOOD = 5;
// Longer than any meal takes
const MEAL_MS = 4_000;
const SAVE_EVERY_MS = 30_000;
// The time left is reckoned from so many of the last maps
const TIMED_MAPS = 5;
// Chests without a label the bot looks into for a colour that ran out
const MAX_LOOSE_CHESTS = 24;
// Fewer carpets than this do not tell which map they belong to
const MIN_STANDING = 64;

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const key = pos => `${pos.x} ${pos.y} ${pos.z}`;

function withTimeout(promise, ms, message) {
  let timer = null;
  return Promise.race([
    promise,
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message)), ms); })
  ]).finally(() => clearTimeout(timer));
}

// mineflayer tells of a sneak with player_input, but servers from 1.21.2 to
// 1.21.5 still go by the older entity_action
function setSneak(current, sneaking) {
  if (current.getControlState('sneak') === sneaking) return;
  current.setControlState('sneak', sneaking);
  if (!current.supportFeature('newPlayerInputPacket') || !current.supportFeature('sneakUsesEntityAction')) return;
  current._client.write('entity_action', {
    entityId: current.entity.id, actionId: sneaking ? 'start_sneaking' : 'stop_sneaking', jumpBoost: 0
  });
}

const eyeHeight = current => current.getControlState('sneak') ? SNEAKING_EYE : current.entity.eyeHeight || STANDING_EYE;

// mineflayer always looks from the height of a standing player. Sneaking, the
// eyes are lower, and the look would land short of the block that is clicked
function lookAtPoint(current, point) {
  return current.lookAt(point.offset(0, (current.entity.eyeHeight || STANDING_EYE) - eyeHeight(current), 0), true);
}

function supplyError(message) {
  return Object.assign(new Error(message), { code: 'MAPARTIST_SUPPLY' });
}

/** The number of a filled map, in the item format of any version. */
function mapIdOf(item) {
  if (item?.name !== 'filled_map') return null;
  const component = item.componentMap?.get?.('map_id')?.data;
  const id = component ?? item.nbt?.value?.map?.value;
  return Number.isInteger(id) ? id : null;
}

/** The name an item got in an anvil, in the item format of any version, or null. */
function nameOf(item) {
  // A text, a list of texts or { text, extra }, each of them possibly as NBT
  const read = value => {
    if (Array.isArray(value)) return value.map(read).join('');
    if (value && typeof value === 'object') return 'value' in value ? read(value.value) : read(value.text ?? '') + read(value.extra ?? '');
    return String(value ?? '');
  };
  let name = item?.componentMap?.get?.('custom_name')?.data ?? item?.customName;
  if (typeof name === 'string') try { name = JSON.parse(name); } catch {}
  return read(name) || null;
}

// Walking with mineflayer-pathfinder; nothing is dug or placed on the way
function createNavigator() {
  const movementsOf = new WeakMap();
  async function go(current, goal, message) {
    if (!current.pathfinder) throw new Error('The bot cannot walk: pathfinder is not loaded.');
    const { Movements } = require('mineflayer-pathfinder');
    let movements = movementsOf.get(current);
    if (!movements) {
      movements = new Movements(current);
      movements.canDig = false;
      movements.allow1by1towers = false;
      movements.allowParkour = false;
      // Round the water rather than through it
      movements.liquidCost = 20;
      movements.scafoldingBlocks = [];
      movementsOf.set(current, movements);
    }
    current.pathfinder.setMovements(movements);
    try {
      await withTimeout(current.pathfinder.goto(goal), 60_000, message);
    } catch (error) {
      throw new Error(error.message === message ? message : `${message} ${error.message}`);
    } finally {
      try { current.pathfinder.setGoal(null); } catch {}
      current.clearControlStates?.();
    }
  }
  return {
    near(current, { x, y, z }, range) {
      const { goals } = require('mineflayer-pathfinder');
      const goal = range > 0 ? new goals.GoalNear(x, y, z, range) : new goals.GoalBlock(x, y, z);
      return go(current, goal, `Could not walk to ${x} ${y} ${z}.`);
    },
    nearXZ(current, { x, z }, range) {
      const { goals } = require('mineflayer-pathfinder');
      return go(current, new goals.GoalNearXZ(x, z, range), `Could not walk to ${x} ~ ${z}.`);
    },
    toBlock(current, pos) {
      const { goals } = require('mineflayer-pathfinder');
      return go(current, new goals.GoalLookAtBlock(new Vec3(pos.x, pos.y, pos.z), current.world, { reach: 4 }),
        `Could not walk to the block at ${key(pos)}.`);
    }
  };
}

function normalizeConfig(input = {}, previous = {}) {
  const config = { ...previous };
  for (const name of POINTS) {
    if (input[name] === undefined) continue;
    if (input[name] !== null && !isPosition(input[name])) throw new Error('Coordinates must be whole numbers.');
    config[name] = input[name] && { x: input[name].x, y: input[name].y, z: input[name].z };
  }
  if (input.carpetChests !== undefined) {
    if (!Array.isArray(input.carpetChests) || !input.carpetChests.every(isPosition)) throw new Error('Carpet chests must be block positions.');
    if (input.carpetChests.length > MAX_CARPET_CHESTS) throw new Error(`At most ${MAX_CARPET_CHESTS} carpet chests.`);
    config.carpetChests = input.carpetChests.map(({ x, y, z }) => ({ x, y, z }));
  }
  const number = (name, min, max, fallback) => {
    const value = input[name] ?? previous[name] ?? fallback;
    if (!Number.isInteger(value) || value < min || value > max) throw new Error(`${name} must be a whole number from ${min} to ${max}.`);
    config[name] = value;
  };
  number('lapInset', -16, 32, -2);
  number('blocksPerSecond', 1, 20, 8);
  number('duperMinutes', 1, 60, 3);
  config.carpetChests ||= [];
  if (config.start && config.end) mapArea(config.start, config.end);
  return config;
}

function createMapartist({
  stateFile = null, storage = null, log = () => {}, onChange = () => {}, onFinished = () => {}, navigator = createNavigator(),
  retryMs = 3_000, supplyRetryMs = 20_000, stallMs = 60_000, pollMs = 1_000, settleMs = 250,
  containerTimeoutMs = 5_000, drawTimeoutMs = 20_000, minuteMs = 60_000
} = {}) {
  const saved = loadState();
  let config = {};
  try { config = normalizeConfig(saved.config || {}); } catch { config = normalizeConfig({}); }
  let schematic = null;
  if (saved.schematic) {
    try { schematic = checkSchematic(saved.schematic); } catch (error) { log(`[Mapartist] ${error.message}`, 'warn'); }
  }
  const job = {
    enabled: Boolean(saved.job?.enabled),
    stage: STAGES.includes(saved.job?.stage) ? saved.job.stage : 'build',
    tile: Math.max(0, Number(saved.job?.tile) || 0),
    // Minutes on the duper plate still to come after the last map
    restLeft: Math.max(0, Number(saved.job?.restLeft) || 0),
    // The schematic is new here: the platform may hold a later map of it
    locate: Boolean(saved.job?.locate),
    // One time this schematic is built, and its maps still to be archived
    run: Number(saved.job?.run) || null,
    unarchived: Array.isArray(saved.job?.unarchived) ? saved.job.unarchived : [],
    // The map being drawn, and the ids of the maps the bot had before it
    mapId: saved.job?.mapId ?? null,
    knownMaps: Array.isArray(saved.job?.knownMaps) ? saved.job.knownMaps : [],
    // Locked maps not in the output chest yet
    toStore: Array.isArray(saved.job?.toStore) ? saved.job.toStore : [],
    // How long the last maps took, and the work on the current one so far:
    // whole is false when it was not built from an empty platform, null while unknown
    times: Array.isArray(saved.job?.times) ? saved.job.times.filter(time => time?.build >= 0 && time.rest >= 0) : [],
    spent: { ...noTime(), ...saved.job?.spent },
    totalMaps: Math.max(0, Number(saved.job?.totalMaps) || 0),
    totalCarpets: Math.max(0, Number(saved.job?.totalCarpets) || 0)
  };
  let bot = null;
  let running = false;
  let generation = 0;
  let loopDone = null;
  let phase = 'idle';
  let lastErrorMessage = null;
  let sessionStartedAt = null;
  let sessionCarpets = 0;
  let lastSavedAt = Number(saved.savedAt) || 0;
  // What readPlatform found around the area, and which of the plain chests
  // turned out to hold the maps and the panes
  let found = null;
  // Columns around the area as last seen, for readPlatform
  const columns = new Map();
  let searchedAt = 0;
  let waterSwitched = false;
  let progress = { placed: 0, total: 0 };
  let stateCodes = null;
  // What each carpet chest held when last opened: key -> { at, colors: Map colour -> count }
  const chestStock = new Map();
  // Colours no chest had, looked for again after a while
  const missingColors = new Map();
  // How long an empty chest is believed to be empty, and a missing colour to be
  // missing: looking again takes the bot away from what it can build
  const believeMs = supplyRetryMs * 30;
  // Colours the dupers were already run for without any arriving: everything
  // else is built before they get another try
  const dupedColors = new Set();
  let duperProblem = null;
  // Why carpets that are in the chests did not get into the inventory
  let takeProblem = null;
  // Why leftovers could not be thrown into the water
  let dropProblem = null;
  // Why there was no food in the food chest, and when it is looked into again
  let foodProblem = null;
  let foodAt = 0;
  // Pictures of maps as the server sends them, by map id
  const pictures = new Map();
  const openingCancels = new Set();
  // The connection the last map was locked on
  let lockedOn = null;

  // ---------- Time

  // When the work was last counted; null while the bot does not work
  let countedAt = null;
  // Carpets of every map of a schematic
  const carpetCounts = new WeakMap();

  function noTime(whole = null) {
    return { build: 0, rest: 0, whole };
  }

  function countTime() {
    if (countedAt === null) return;
    const now = Date.now();
    if (!['next', 'rest', 'done'].includes(job.stage)) job.spent[job.stage === 'build' ? 'build' : 'rest'] += now - countedAt;
    countedAt = now;
  }

  // Waiting for what somebody has to bring says nothing about the next maps
  async function idle(ms) {
    countTime();
    countedAt = null;
    await sleep(ms);
  }

  function carpetsOf() {
    if (!carpetCounts.has(schematic)) carpetCounts.set(schematic, schematic.tiles.map(text => text.length - (text.split(EMPTY).length - 1)));
    return carpetCounts.get(schematic);
  }

  function noteMapTime() {
    countTime();
    const carpets = carpetsOf()[job.tile];
    const { build, rest, whole } = job.spent;
    if (whole && carpets) job.times = [...job.times, { build: build / carpets, rest }].slice(-TIMED_MAPS);
    // The platform is empty now
    job.spent = noTime(true);
  }

  function remainingMs() {
    if (!schematic || ['next', 'rest', 'done'].includes(job.stage)) return null;
    countTime();
    const building = job.stage === 'build';
    return timeLeft(job.times, carpetsOf().slice(job.tile), {
      placed: !building ? 1 : progress.total ? progress.placed / progress.total : 0, rested: building ? 0 : job.spent.rest
    });
  }

  /** What one carpet, and all that follows the last one of a map, took so far in ms. */
  function pace() {
    if (!job.times.length) return null;
    const mean = name => job.times.reduce((sum, time) => sum + time[name], 0) / job.times.length;
    return { build: mean('build'), rest: mean('rest') };
  }

  // ---------- State

  function loadState() {
    let local = {};
    if (stateFile) try { local = JSON.parse(fs.readFileSync(stateFile, 'utf8')) || {}; } catch {}
    const stored = storage?.initial;
    return stored && (!local.job || (Number(stored.savedAt) || 0) > (Number(local.savedAt) || 0))
      ? { ...stored, schematic: stored.schematic || (local.schematic?.id === stored.schematicId ? local.schematic : null) }
      : local;
  }

  // The process this one replaces may have gone on until this bot logged in
  async function takeOver() {
    if (!storage) return;
    try {
      const stored = await storage.load();
      if (!stored || !(Number(stored.savedAt) > lastSavedAt)) return;
      const next = stored.schematic ? checkSchematic(stored.schematic) : schematic;
      if ((next?.id || null) !== (stored.schematicId || null)) return;
      config = normalizeConfig(stored.config || {});
      schematic = next;
      Object.assign(job, stored.job);
      lastSavedAt = Number(stored.savedAt);
      log(`[Mapartist] Goes on from the saved progress: map ${job.tile + 1}, ${job.stage}.`);
    } catch (error) {
      log(`[Mapartist] Could not read the saved progress from the database: ${error.message}`, 'warn');
    }
  }

  // Written aside and renamed: a crash in between must not lose the stage
  function saveState() {
    countTime();
    lastSavedAt = Math.max(Date.now(), lastSavedAt + 1);
    storage?.save({ savedAt: lastSavedAt, config, job: JSON.parse(JSON.stringify(job)), schematicId: schematic?.id || null });
    if (!stateFile) return;
    try {
      fs.mkdirSync(path.dirname(stateFile), { recursive: true });
      fs.writeFileSync(`${stateFile}.tmp`, JSON.stringify({ savedAt: lastSavedAt, config, job, schematic }), 'utf8');
      fs.renameSync(`${stateFile}.tmp`, stateFile);
    } catch (error) {
      log(`[Mapartist] Could not save state: ${error.message}`, 'error');
    }
  }

  function checkSchematic(input) {
    const { name, tilesX, tilesZ, tiles } = input || {};
    if (!Array.isArray(tiles) || !tiles.length || tiles.length !== tilesX * tilesZ) throw new Error('The schematic is damaged: upload it again.');
    tiles.forEach(decodeTile);
    return { id: input.id ? String(input.id) : null, name: String(name || 'schematic').slice(0, 120), tilesX, tilesZ, tiles };
  }

  function notifyChange() {
    try { Promise.resolve(onChange(getStatus())).catch(() => {}); } catch {}
  }

  function setupProblem() {
    if (!schematic) return 'Upload a schematic first.';
    return config.start ? null : 'Set the start corner first.';
  }

  function getStatus() {
    return {
      enabled: job.enabled, desiredEnabled: job.enabled, running, phase, stage: job.stage,
      run: job.run, tile: job.tile, tileCount: schematic?.tiles.length || 0, schematicName: schematic?.name || null, schematicId: schematic?.id || null,
      placed: progress.placed, total: progress.total, remainingMs: remainingMs(), pace: pace(),
      missing: [...missingColors.keys()].map(carpetName),
      totalMaps: job.totalMaps, totalCarpets: job.totalCarpets, sessionCarpets, sessionStartedAt,
      unstoredMaps: job.toStore.length, setupProblem: setupProblem(), lastErrorMessage, foodProblem,
      found: found && {
        table: found.table, outputChest: found.outputChest, mapChest: found.mapChest || null, paneChest: found.paneChest || null,
        carpetChests: found.carpetChests.length, colors: [...new Set(found.carpetChests.map(chest => chest.color))].map(carpetName),
        chests: found.carpetChests.map(({ x, y, z, color }) => ({ x, y, z, color }))
      },
      config: JSON.parse(JSON.stringify(config))
    };
  }

  function setStage(stage) {
    countTime();
    job.stage = stage;
    saveState();
    notifyChange();
  }

  function assertStopped() {
    if (job.enabled) throw new Error('Stop the Mapartist before changing its setup.');
  }

  function configure(input) {
    assertStopped();
    config = normalizeConfig(input, config);
    found = null;
    columns.clear();
    chestStock.clear();
    missingColors.clear();
    dupedColors.clear();
    duperProblem = null;
    takeProblem = null;
    foodProblem = null;
    saveState();
    notifyChange();
    return getStatus();
  }

  function setSchematic(input) {
    assertStopped();
    schematic = checkSchematic(input);
    log(`[Mapartist] New schematic "${schematic.name}": ${schematic.tilesX}x${schematic.tilesZ} maps.`);
    return reset({ locate: true });
  }

  /** Back to the first tile. Maps already locked are still put away. */
  function reset({ locate = false } = {}) {
    assertStopped();
    job.stage = 'build';
    job.tile = 0;
    job.locate = locate;
    job.run = Date.now();
    job.mapId = null;
    job.spent = noTime();
    progress = { placed: 0, total: 0 };
    saveState();
    notifyChange();
    return getStatus();
  }

  // ---------- Queue

  /**
   * Goes on with the first map art of the queue. Returns whether there was one.
   * locate looks for its maps on the platform, which may not be empty
   */
  async function takeNext({ locate = false } = {}) {
    if (!storage?.takeQueued) return false;
    // The archive copies the schematic that is replaced now
    await sendToArchive();
    if (job.unarchived.length) throw new Error('The database does not answer: the last map is not in the archive yet.');
    const begun = { stage: 'build', tile: 0, locate, run: Date.now(), mapId: null, restLeft: 0, spent: noTime(locate ? null : true) };
    const savedAt = Math.max(Date.now(), lastSavedAt + 1);
    const taken = await storage.takeQueued({ savedAt, config, job: { ...JSON.parse(JSON.stringify(job)), ...begun } });
    if (!taken) return false;
    schematic = checkSchematic(taken);
    Object.assign(job, begun);
    lastSavedAt = Math.max(lastSavedAt, savedAt);
    progress = { placed: 0, total: 0 };
    log(`[Mapartist] Next in the queue: "${schematic.name}", ${schematic.tilesX}x${schematic.tilesZ} maps.`);
    saveState();
    notifyChange();
    return true;
  }

  /** For Start, when nothing is left to build. */
  async function takeFromQueue() {
    assertStopped();
    if (schematic && job.stage !== 'done') return false;
    return takeNext({ locate: true });
  }

  // ---------- Running

  function start() {
    const problem = setupProblem();
    if (problem) throw new Error(problem);
    areaOf(config);
    found = null;
    columns.clear();
    searchedAt = 0;
    if (job.stage === 'done' || job.tile >= schematic.tiles.length) reset();
    job.enabled = true;
    lastErrorMessage = null;
    missingColors.clear();
    dupedColors.clear();
    duperProblem = null;
    takeProblem = null;
    foodProblem = null;
    foodAt = 0;
    chestStock.clear();
    saveState();
    if (bot?.entity && !running) startLoop({ fresh: true });
    notifyChange();
    return getStatus();
  }

  function stop() {
    job.enabled = false;
    // Every map is made: stopped by hand, the bot stays in the game
    if (['next', 'rest'].includes(job.stage)) job.stage = 'done';
    lastErrorMessage = null;
    haltLoop();
    saveState();
    return getStatus();
  }

  function onBotSpawn() {
    if (job.enabled && !running && bot?.entity && !setupProblem()) startLoop();
  }

  function attachBot(nextBot) {
    if (bot === nextBot) return;
    detachBot();
    bot = nextBot || null;
    bot?.on?.('spawn', onBotSpawn);
    bot?._client?.on?.('map', onMapPacket);
  }

  function detachBot() {
    haltLoop();
    bot?.removeListener?.('spawn', onBotSpawn);
    bot?._client?.removeListener?.('map', onMapPacket);
    pictures.clear();
    stateCodes = null;
    bot = null;
  }

  function onSpawn(spawnedBot = bot) {
    if (spawnedBot && spawnedBot !== bot) attachBot(spawnedBot);
    onBotSpawn();
    return getStatus();
  }

  // Saves nothing: the process that replaces this one may be further already
  function dispose() {
    detachBot();
  }

  // Holds still for an item drop without turning the job off
  async function pause(timeoutMs = 5_000) {
    if (!running) return false;
    const finished = loopDone;
    haltLoop();
    if (finished) await Promise.race([finished, sleep(timeoutMs)]);
    return true;
  }

  function resume() {
    onBotSpawn();
    return getStatus();
  }

  function haltLoop() {
    countTime();
    countedAt = null;
    generation += 1;
    for (const cancel of openingCancels) cancel();
    if (running) {
      try { bot?.pathfinder?.setGoal?.(null); } catch {}
      try { bot?.stopDigging?.(); } catch {}
      try { if (bot?.currentWindow) bot.closeWindow(bot.currentWindow); } catch {}
    }
    running = false;
    phase = 'idle';
  }

  function startLoop({ fresh = false } = {}) {
    const own = ++generation;
    const current = bot;
    running = true;
    sessionCarpets = 0;
    sessionStartedAt = new Date().toISOString();
    const context = {
      current,
      area: null,
      active: () => own === generation && running && bot === current && Boolean(current?.entity)
    };
    loopDone = loop(context, fresh).catch(error => log(`[Mapartist] Loop crashed: ${error.message}`, 'error'));
  }

  async function loop(context, fresh) {
    const { current, active } = context;
    if (!fresh) await takeOver();
    if (!active()) return;
    if (!job.enabled) {
      haltLoop();
      notifyChange();
      return;
    }
    context.area = areaOf(config);
    sendToArchive();
    if (job.stage !== 'rest') log(`[Mapartist] Started: map ${job.tile + 1} of ${schematic.tiles.length}, ${job.stage}.`);
    if (typeof current.waitForChunksToLoad === 'function') {
      await Promise.race([Promise.resolve(current.waitForChunksToLoad()).catch(() => {}), sleep(15_000)]);
    }
    const steps = { build, draw, lock, name, store, wash, drain, dry, next, rest };
    while (active()) {
      try {
        countedAt ??= Date.now();
        if (!found && !['next', 'rest'].includes(job.stage)) await findPlatform(context);
        if (!active()) break;
        if (['build', 'draw', 'lock', 'rest'].includes(job.stage)) await fetchFood(context);
        if (!active()) break;
        await steps[job.stage](context);
        if (lastErrorMessage && active()) {
          lastErrorMessage = null;
          notifyChange();
        }
        if (job.stage === 'done') break;
      } catch (error) {
        if (!active()) break;
        const changed = lastErrorMessage !== error.message;
        lastErrorMessage = error.message;
        phase = 'retrying';
        if (changed) {
          log(`[Mapartist] ${error.message} Retrying.`, 'warn');
          notifyChange();
        }
        await idle(error.code === 'MAPARTIST_SUPPLY' ? supplyRetryMs : retryMs);
      }
    }
  }

  // ---------- Reading the area

  function codeOfState(current, stateId) {
    if (!stateCodes) {
      stateCodes = new Map();
      const add = (name, code) => {
        const block = current.registry.blocksByName[name];
        if (block) for (let id = block.minStateId; id <= block.maxStateId; id += 1) stateCodes.set(id, code);
      };
      for (const name of ['air', 'cave_air', 'void_air']) add(name, AIR);
      for (const name of ['water', 'bubble_column']) add(name, WATER);
      for (let color = 0; color < 16; color += 1) add(carpetName(color), color);
    }
    return stateCodes.get(stateId) ?? OTHER;
  }

  function readCell({ current, area }, index) {
    const x = area.minX + index % MAP_SIZE;
    const z = area.minZ + Math.floor(index / MAP_SIZE);
    const position = new Vec3(x, area.y, z);
    if (!current.world.getColumnAt(position)) return UNKNOWN;
    return codeOfState(current, current.world.getBlockStateId(position));
  }

  function readArea(context) {
    const cells = new Int8Array(CELLS);
    for (let index = 0; index < CELLS; index += 1) cells[index] = readCell(context, index);
    return cells;
  }

  const cellPosition = (area, index) => ({ x: area.minX + index % MAP_SIZE, y: area.y, z: area.minZ + Math.floor(index / MAP_SIZE) });

  // ---------- Walking

  const isLoaded = (current, x, z) => Boolean(current.world.getColumnAt(new Vec3(x, 0, z)));

  // Chunks far away are not loaded and cannot be planned through: the bot goes
  // towards them in legs, over the platform or the path around it
  async function approach(context, x, z) {
    const { current, area, active } = context;
    for (let leg = 0; leg < 16 && active() && !isLoaded(current, x, z); leg += 1) {
      const from = current.entity.position;
      const dx = x - from.x;
      const dz = z - from.z;
      const share = Math.min(1, 32 / Math.hypot(dx, dz));
      const inset = Math.min(2, config.lapInset);
      const clamp = (value, min) => Math.max(min + inset, Math.min(min + MAP_SIZE - 1 - inset, Math.round(value)));
      await navigator.nearXZ(current, {
        x: clamp(from.x + dx * share, area.minX),
        z: clamp(from.z + dz * share, area.minZ)
      }, 2);
      await sleep(settleMs);
    }
  }

  async function walkTo(context, position, range = 0) {
    const { current } = context;
    const own = current.entity.position;
    if (Math.floor(own.x) === position.x && Math.floor(own.z) === position.z && Math.abs(own.y - position.y) < 1) return;
    await approach(context, position.x, position.z);
    if (!context.active()) return;
    await navigator.near(current, position, range);
  }

  // The corners of the area and the middles of its sides, lapInset blocks
  // inside the edge (outside if negative), in order from the nearest one
  function lapPoints({ current, area }) {
    const low = config.lapInset;
    const high = MAP_SIZE - 1 - config.lapInset;
    const middle = MAP_SIZE / 2;
    const points = [[low, low], [middle, low], [high, low], [high, middle], [high, high], [middle, high], [low, high], [low, middle]]
      .map(([x, z]) => ({ x: area.minX + x, z: area.minZ + z }));
    const own = current.entity.position;
    const far = point => Math.hypot(point.x - own.x, point.z - own.z);
    const first = points.indexOf([...points].sort((a, b) => far(a) - far(b))[0]);
    return [...points.slice(first), ...points.slice(0, first)];
  }

  async function goToLapPoint(context, { x, z }) {
    try {
      await approach(context, x, z);
      if (context.active()) await navigator.nearXZ(context.current, { x, z }, 2);
      return true;
    } catch {
      return false;
    } finally {
      await sleep(settleMs);
    }
  }

  // Once around the area, or until onPoint returns true
  async function lap(context, onPoint = () => {}) {
    const points = lapPoints(context);
    let missed = 0;
    for (const point of [...points, points[0]]) {
      if (!context.active()) return missed;
      if (!await goToLapPoint(context, point)) missed += 1;
      if (onPoint() === true) break;
    }
    return missed;
  }

  // ---------- The platform

  const place = name => config[name] || found?.[name] || null;
  // Chests set by hand may hold any colour, the found ones hold their label's
  // Opening the one that switches the water is never a way to look for carpets
  const switchesWater = chest => [place('outputChest'), ...(found?.trappedChests || [])].some(other => other && key(other) === key(chest));
  const carpetChests = () => [...config.carpetChests, ...(found?.carpetChests || []), ...(found?.extraChests || [])].filter(chest => !switchesWater(chest));

  async function findPlatform(context) {
    const { current, area, active } = context;
    phase = 'searching';
    let seen = null;
    const look = () => {
      seen = readPlatform(current, area, columns);
      const colors = new Set(seen.carpetChests.map(chest => chest.color));
      return Boolean((config.table || seen.table) && (config.outputChest || seen.outputChest)
        && (config.carpetChests.length || colors.size === COLORS.length));
    };
    if (!look()) await lap(context, look);
    if (!active()) return;
    const lost = !(config.table || seen.table) ? 'cartography table'
      : !(config.outputChest || seen.outputChest) ? 'trapped chest for the finished maps'
        : !config.carpetChests.length && !seen.carpetChests.length ? 'chest with a carpet on top' : null;
    if (lost) throw supplyError(`There is no ${lost} within 16 blocks of the map area. Check the corner, or set its place by hand.`);
    found = seen;
    chestStock.clear();
    for (const chest of config.carpetChests.filter(switchesWater)) {
      log(`[Mapartist] The carpet chest at ${key(chest)} switches the water, so no carpets are taken from it.`, 'warn');
    }
    log(`[Mapartist] Found ${found.carpetChests.length} carpet chests in ${new Set(found.carpetChests.map(chest => chest.color)).size} colours around the area.`);
    notifyChange();
  }

  /**
   * A colour ran out in every chest known to hold it. Chests may have been
   * added or labelled since, or stood out of sight, so the bot looks around
   * again, and after that into the chests without a carpet on top.
   * Returns whether there is another chest to take the colour from.
   */
  async function findMoreCarpets(context, absent) {
    const { current, area, active } = context;
    if (!found) await findPlatform(context);
    if (!active()) return false;
    const known = new Set(carpetChests().map(key));
    const look = () => {
      const seen = readPlatform(current, area, columns);
      const { mapChest, paneChest, extraChests } = found;
      found = { ...seen, table: seen.table || found.table, outputChest: seen.outputChest || found.outputChest, mapChest, paneChest, extraChests };
      return found.unseen === 0;
    };
    const more = () => found.carpetChests.some(chest => absent.includes(chest.color) && !known.has(key(chest)) && !switchesWater(chest));
    look();
    if (more()) return true;
    // A walk around everything, so not on every retry
    if (Date.now() - searchedAt < supplyRetryMs * 45) return false;
    searchedAt = Date.now();
    phase = 'searching';
    log(`[Mapartist] No ${absent.map(carpetName).join(', ').replaceAll('_', ' ')} in the known chests: looking for others around the area.`);
    notifyChange();
    if (found.unseen) await lap(context, () => look() || more());
    if (!active()) return false;
    if (more()) return true;
    const from = current.entity.position.clone();
    const far = chest => Math.hypot(chest.x - from.x, chest.y - from.y, chest.z - from.z);
    const loose = found.looseChests.filter(chest => !switchesWater(chest) && !known.has(key(chest)))
      .sort((a, b) => far(a) - far(b)).slice(0, MAX_LOOSE_CHESTS);
    for (const position of loose) {
      if (!active() || !found) return false;
      try {
        const has = await withWindow(context, position, isChest, 'chest', window =>
          chestItems(window).some(item => absent.includes(carpetColor(item.name))));
        if (!has) continue;
        found.extraChests = [...(found.extraChests || []), position];
        log(`[Mapartist] The chest at ${key(position)} has no carpet on top, but holds what is missing.`);
        return true;
      } catch (error) {
        if (active()) log(`[Mapartist] ${error.message}`, 'warn');
      }
    }
    return false;
  }

  // ---------- Containers

  async function openWindow(context, position, names, label) {
    const { current, active } = context;
    phase = 'walking';
    if (!isLoaded(current, position.x, position.z)) {
      await approach(context, position.x, position.z);
      if (active() && !isLoaded(current, position.x, position.z)) await navigator.nearXZ(current, position, 8);
    }
    const target = new Vec3(position.x, position.y, position.z);
    const blockHere = () => {
      const block = current.blockAt(target);
      if (block && !names(block.name)) found = null;
      if (block && !names(block.name)) throw new Error(`There is no ${label} at ${key(position)}, but ${block.name}.`);
      return block;
    };
    const eye = current.entity.position.offset(0, 1.62, 0);
    let aim = null;
    if (blockHere() && eye.distanceTo(target.offset(0.5, 0.5, 0.5)) <= STORAGE_REACH) {
      try { aim = containerInteraction(current, blockHere()); } catch {}
    }
    if (!aim) {
      await navigator.toBlock(current, position);
      if (!active()) throw new Error('Stopped.');
      if (!blockHere()) throw new Error(`The ${label} at ${key(position)} is not loaded.`);
      await sleep(settleMs);
      aim = containerInteraction(current, blockHere());
    }
    const block = blockHere();
    await untilFed(current);
    if (current.currentWindow) current.closeWindow(current.currentWindow);
    await current.lookAt(target.plus(aim.cursor), true);
    if (current.waitForTicks) await current.waitForTicks(2);
    if (!active()) throw new Error('Stopped.');
    let onOpen;
    let cancel;
    try {
      const opened = new Promise((resolve, reject) => {
        onOpen = resolve;
        cancel = () => reject(new Error('Stopped.'));
        openingCancels.add(cancel);
        current.on('windowOpen', onOpen);
        sendContainerClick(current, block, aim.direction, aim.cursor);
      });
      const window = await withTimeout(opened, containerTimeoutMs, `The ${label} at ${key(position)} did not open.`);
      return window;
    } finally {
      current.removeListener('windowOpen', onOpen);
      openingCancels.delete(cancel);
    }
  }

  // Mineflayer does not tell two maps apart when it copies the slots of a closed
  // window: where the locked map took the place of the drawn one, the inventory
  // went on showing the drawn one, and the locked one seemed to be lost
  function syncMaps(current, window) {
    const shift = window.inventoryStart - current.inventory.inventoryStart;
    for (const item of window.slots.slice(window.inventoryStart, window.inventoryEnd)) {
      const slot = item && window.slots.indexOf(item) - shift;
      if (mapIdOf(item) !== null && mapIdOf(current.inventory.slots[slot]) !== mapIdOf(item)) current.inventory.updateSlot(slot, item);
    }
  }

  async function withWindow(context, position, names, label, work, onOpen = () => {}) {
    const window = await openWindow(context, position, names, label);
    try {
      onOpen();
      await sleep(settleMs);
      return await work(window);
    } finally {
      try {
        if (context.current.currentWindow === window) {
          context.current.closeWindow(window);
          syncMaps(context.current, window);
        }
      } catch {}
      await sleep(settleMs);
    }
  }

  const isAnvil = name => /^(chipped_|damaged_)?anvil$/.test(name);
  const isChest = name => /^(chest|trapped_chest|barrel|.*shulker_box|.*copper_chest)$/.test(name);
  const chestItems = window => window.slots.slice(0, window.inventoryStart).filter(Boolean);
  const ownItems = window => window.slots.slice(window.inventoryStart, window.inventoryEnd).filter(Boolean);

  async function waitFor(check, timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    while (!check()) {
      if (Date.now() >= deadline) return false;
      await sleep(50);
    }
    return true;
  }

  // Returns how many items left the slot
  async function shiftClick(current, window, slot) {
    const before = window.slots[slot];
    if (!before) return 0;
    const { name, count } = before;
    const left = () => {
      const item = window.slots[slot];
      return item?.name === name ? item.count : 0;
    };
    await current.clickWindow(slot, 0, 1);
    await waitFor(() => left() < count, 1_000);
    // The server corrects a move it refused a moment later
    await sleep(Math.min(100, settleMs));
    return count - left();
  }

  /** The item from the bot's own stock, or one stack of it from a chest. */
  async function fetchItem(context, name, place, label) {
    const { current, active } = context;
    const carried = () => current.inventory.items().find(item => item.name === name);
    if (carried()) return carried();
    const known = config[place] || found[place];
    if (known) {
      try {
        return await takeItem(context, name, known, label);
      } catch (error) {
        if (config[place] || error.code !== 'MAPARTIST_SUPPLY') throw error;
        // Empty by now: the others may have some
        found[place] = null;
      }
    }
    for (const position of found.supplyChests) {
      if (!active()) return null;
      try {
        const item = await takeItem(context, name, position, label);
        if (found) found[place] = position;
        return item;
      } catch (error) {
        if (error.code !== 'MAPARTIST_SUPPLY') log(`[Mapartist] ${error.message}`, 'warn');
        if (!found) throw error;
      }
    }
    throw supplyError(`No chest near the cartography table has ${name === 'map' ? 'empty maps' : 'glass panes'}.`);
  }

  async function takeItem(context, name, position, label) {
    const { current } = context;
    const carried = () => current.inventory.items().find(item => item.name === name);
    phase = 'restocking';
    await withWindow(context, position, isChest, label, async window => {
      const stack = chestItems(window).filter(item => item.name === name).sort((a, b) => a.count - b.count)[0];
      if (!stack) throw supplyError(`The ${label} at ${key(position)} has no ${name.replaceAll('_', ' ')}.`);
      if (!await shiftClick(current, window, stack.slot)) throw new Error(`Could not take ${name.replaceAll('_', ' ')}: the bot's inventory is full.`);
    });
    if (!carried()) throw new Error(`The ${name.replaceAll('_', ' ')} did not arrive in the inventory.`);
    return carried();
  }

  /**
   * Another stack of food before the last one is eaten. An empty chest does not
   * keep the bot from building; it is looked into again after a while.
   */
  async function fetchFood(context) {
    const { current, active } = context;
    const chest = config.foodChest;
    if (!chest || Date.now() < foodAt || countSafeFood(current) >= FEW_FOOD) return;
    foodAt = Date.now() + supplyRetryMs * 3;
    let problem = null;
    try {
      if (switchesWater(chest)) throw new Error(`The food chest at ${key(chest)} is the one that switches the water.`);
      phase = 'eating';
      notifyChange();
      if (!current.inventory.emptySlotCount()) {
        const [most] = [...carriedCarpets(current)].sort((a, b) => b[1].stacks - a[1].stacks);
        if (most) await stowCarpets(context, new Map([[most[0], 1]]));
        if (!active()) return;
      }
      await withWindow(context, chest, isChest, 'food chest', async window => {
        const food = findSafeFood({ inventory: { items: () => chestItems(window).sort((a, b) => b.count - a.count) } });
        if (!food) throw new Error(`The food chest at ${key(chest)} is empty.`);
        const { name } = food;
        const took = await shiftClick(current, window, food.slot);
        if (!took) throw new Error("The bot could not take any food: its inventory is full.");
        log(`[Mapartist] Took ${took} ${name.replaceAll('_', ' ')} from the food chest.`);
      });
    } catch (error) {
      if (!active()) return;
      problem = error.message;
      if (foodProblem !== problem) log(`[Mapartist] ${problem}`, 'warn');
      // A hungry bot without any food looks again sooner
      if (current.food > 14 || countSafeFood(current)) foodAt = Date.now() + believeMs;
    }
    if (foodProblem === problem) return;
    foodProblem = problem;
    notifyChange();
  }

  // The runtime feeds the bot by itself; its hands are left alone meanwhile
  async function untilFed(current) {
    await waitFor(() => !current.usingHeldItem, 5_000);
  }

  // ---------- Build

  function carriedCarpets(current) {
    const carried = new Map();
    for (const item of current.inventory.items()) {
      const color = carpetColor(item.name);
      if (color < 0) continue;
      const entry = carried.get(color) || { count: 0, stacks: 0 };
      entry.count += item.count;
      entry.stacks += 1;
      carried.set(color, entry);
    }
    return carried;
  }

  function isMissing(color) {
    const until = missingColors.get(color);
    if (until === undefined) return false;
    if (Date.now() < until) return true;
    missingColors.delete(color);
    return false;
  }

  // Before the first carpet: walks around the area until every cell was seen,
  // so that the build goes on from what stands there. Kept over retries
  async function surveyArea(context) {
    const view = watchArea(context);
    view.look();
    if (view.unseen()) {
      phase = 'checking';
      notifyChange();
      await lap(context, () => !view.unseen());
    }
    if (!context.active()) return;
    if (job.locate) {
      job.tile = standingTile(view.cells);
      job.locate = false;
      saveState();
      if (job.tile) log(`[Mapartist] The carpets on the platform belong to map ${job.tile + 1}: going on with that one.`);
    }
    if (job.spent.whole === null) job.spent.whole = !view.cells.some(cell => cell >= 0);
    const tile = decodeTile(schematic.tiles[job.tile]);
    const sum = check => tile.reduce((total, color, index) => total + (check(color, view.cells[index]) ? 1 : 0), 0);
    log(`[Mapartist] Checked the platform: ${sum((color, cell) => color >= 0 && cell === color)} of ${sum(color => color >= 0)} carpets of map ${job.tile + 1} are in place, ${sum((color, cell) => cell >= 0 && cell !== color)} are wrong.`);
    context.view = view;
  }

  // The map nearly all carpets on the platform fit, or else the first one
  function standingTile(cells) {
    const standing = [...cells.keys()].filter(index => cells[index] >= 0);
    if (standing.length < MIN_STANDING) return 0;
    let best = 0;
    let most = -1;
    schematic.tiles.forEach((text, number) => {
      const tile = decodeTile(text);
      const fitting = standing.filter(index => cells[index] === tile[index]).length;
      if (fitting > most) [best, most] = [number, fitting];
    });
    return most >= standing.length * 0.95 ? best : 0;
  }

  // Each name takes a level. Known only now which map it is: the survey may
  // have found a later one on the platform
  async function checkLevels({ current, active }) {
    if (!config.anvil) return;
    const level = () => current.experience?.level;
    await waitFor(() => !active() || Number.isInteger(level()), containerTimeoutMs);
    const left = schematic.tiles.length - job.tile;
    if (!active() || level() >= left) return;
    throw supplyError(`${left === 1 ? 'The map left takes 1 level' : `The ${left} maps left take ${left} levels`} to name, but the bot has ${level() ?? 0}. It begins once it has enough.`);
  }

  async function build(context) {
    const { current, area, active } = context;
    if (!context.view) await surveyArea(context);
    if (!active()) return;
    await checkLevels(context);
    if (!active()) return;
    const tile = decodeTile(schematic.tiles[job.tile]);
    const goal = index => tile[index] >= 0 ? tile[index] : AIR;
    // Patches with a cell the server refused, left for the end
    const refused = new Map();
    while (active()) {
      if (!context.view) await surveyArea(context);
      if (!active()) return;
      context.view.look();
      const { cells } = context.view;
      let placed = 0;
      let total = 0;
      let wet = 0;
      for (let index = 0; index < CELLS; index += 1) {
        if (tile[index] >= 0) {
          total += 1;
          if (cells[index] === tile[index]) placed += 1;
        }
        if (cells[index] === WATER) wet += 1;
        if (cells[index] === OTHER) {
          context.view = null;
          const position = cellPosition(area, index);
          const name = current.blockAt(new Vec3(position.x, position.y, position.z))?.name;
          throw new Error(`There is ${name || 'a block'} in the way at ${key(position)}. Clear it, or check the height of the area.`);
        }
      }
      progress = { placed, total };
      if (Date.now() - lastSavedAt > SAVE_EVERY_MS) saveState();
      if (wet) {
        context.view = null;
        await clearWater(context);
        continue;
      }
      waterSwitched = false;
      await fetchFood(context);
      if (!active()) return;

      const unfinished = PATCHES.filter(patch => patch.cells.some(index => cells[index] !== goal(index)));
      const open = unfinished.filter(patch => !refused.has(patch));
      if (!open.length && unfinished.length) throw refused.get(unfinished[0]);
      if (!open.length) {
        log(`[Mapartist] Map ${job.tile + 1}: all ${total} carpets are in place.`);
        context.view = null;
        setStage('draw');
        return;
      }
      const carried = carriedCarpets(current);
      const todo = color => color >= 0 && !isMissing(color);
      const next = open.find(patch => patch.cells.some(index => cells[index] !== goal(index)
        && (cells[index] !== AIR || todo(tile[index]) || carried.has(tile[index]))));
      if (!next) {
        const names = [...missingColors.keys()].map(carpetName).join(', ').replaceAll('_', ' ');
        forgetStock([...missingColors.keys()]);
        missingColors.clear();
        // Nothing else is left to build: time for another try
        dupedColors.clear();
        if (takeProblem) throw supplyError(takeProblem);
        throw supplyError(`The carpet chests have no more ${names}.${duperProblem ? ` ${duperProblem}` : ''}`);
      }
      if (next.cells.some(index => cells[index] === AIR && todo(tile[index]) && !carried.has(tile[index]))) {
        const order = open.flatMap(patch => patch.cells
          .filter(index => tile[index] >= 0 && cells[index] !== tile[index] && !isMissing(tile[index]))
          .map(index => tile[index]));
        const needed = new Set(next.cells.filter(index => cells[index] === AIR && todo(tile[index]) && !carried.has(tile[index])).map(index => tile[index]));
        const near = new Set(next.cells.filter(index => cells[index] !== tile[index]).map(index => tile[index]));
        await restock(context, order, needed, near);
        // Whatever happens, the rest of the bot gets its turn
        await sleep(0);
        continue;
      }
      try {
        await workPatch(context, next, tile);
        // Building goes on, so what was wrong before is over
        if (lastErrorMessage && active()) {
          lastErrorMessage = null;
          notifyChange();
        }
      } catch (error) {
        if (error.code !== 'MAPARTIST_REFUSED') throw error;
        refused.set(next, error);
        log(`[Mapartist] ${error.message} Building on; it is tried again at the end.`, 'warn');
      }
    }
  }

  // Water left on before the build: it may still be going. If it stays, the
  // output chest is opened, but once only: that may as well turn it on
  async function clearWater(context) {
    phase = 'drying';
    notifyChange();
    const view = watchArea(context);
    if (!await runUntilGone(context, view, isWater) || !context.active()) return;
    if (waterSwitched) throw new Error('The water on the map area does not go. Switch it off by hand: the bot goes on by itself.');
    log('[Mapartist] There is water on the map area before the build: switching it off at the output chest.', 'warn');
    await openOutput(context, null);
    waterSwitched = true;
  }

  // Colours not needed any more go back where that colour is kept
  async function putCarpetsBack(current, window, keep, label) {
    const kept = new Set(chestItems(window).map(item => item.name));
    if (label !== undefined) kept.add(carpetName(label));
    for (const item of ownItems(window)) {
      const color = carpetColor(item.name);
      if (color >= 0 && !keep.has(color) && kept.has(item.name)) await shiftClick(current, window, item.slot);
    }
  }

  // ---------- Carpet dupers

  // tick is told how long the bot stood there since the last time
  async function standOnPlate(context, minutes, tick = () => {}) {
    const { current, active } = context;
    const { x, y, z } = config.duperPlate;
    await approach(context, x, z);
    if (active() && !isLoaded(current, x, z)) await navigator.nearXZ(current, { x, z }, 8);
    // The block under the plate is as easily noted down as the plate itself
    const plate = [y, y + 1, y - 1].map(height => ({ x, y: height, z }))
      .find(spot => /_pressure_plate$/.test(current.blockAt(new Vec3(spot.x, spot.y, spot.z))?.name || ''));
    if (!active()) return;
    if (!plate) throw new Error(`There is no pressure plate at ${key(config.duperPlate)}.`);
    let left = minutes * minuteMs;
    while (active() && left > 0) {
      // Again whenever something pushed the bot off
      await walkTo(context, plate);
      const since = Date.now();
      await sleep(Math.min(pollMs, left));
      left -= Date.now() - since;
      tick(Date.now() - since);
    }
  }

  /**
   * Stands on the pressure plate that runs the dupers, so that they fill the
   * chests. A plate out of reach does not keep the other colours from being
   * built: the problem is told once nothing else is left to do.
   */
  async function runDupers(context, absent) {
    const { active } = context;
    duperProblem = null;
    takeProblem = null;
    phase = 'duping';
    log(`[Mapartist] No ${absent.map(carpetName).join(', ').replaceAll('_', ' ')} in the carpet chests: standing on the duper plate for ${config.duperMinutes} min.`);
    notifyChange();
    try {
      await standOnPlate(context, config.duperMinutes);
    } catch (error) {
      if (!active()) return;
      duperProblem = `The dupers could not be run: ${error.message}`;
      log(`[Mapartist] ${duperProblem}`, 'warn');
    }
  }

  // ---------- Leftovers

  // Throws every carpet the bot carries, but for the colours to keep, from the
  // drop point into the nearest water
  // limits keeps it to so many stacks of each colour. Returns how many stacks went
  async function dropLeftovers(context, keep = new Set(), limits = null) {
    const { current, area, active } = context;
    const spare = () => current.inventory.items().sort((a, b) => a.count - b.count).find(item => {
      const color = carpetColor(item.name);
      return color >= 0 && !keep.has(color) && (!limits || limits.get(color) > 0);
    });
    if (!config.dropPoint || !spare()) return 0;
    phase = 'dropping';
    await walkTo(context, config.dropPoint);
    if (!active()) return 0;
    await untilFed(current);
    const eye = current.entity.position.offset(0, current.entity.eyeHeight || STANDING_EYE, 0);
    const aim = aimAtWater(current, area, eye);
    if (!aim) {
      const problem = `From the drop point ${key(config.dropPoint)} no water can be hit. Set it right next to open water, with nothing in between.`;
      if (dropProblem !== problem) log(`[Mapartist] ${problem} The leftover carpets stay with the bot.`, 'warn');
      dropProblem = problem;
      return 0;
    }
    dropProblem = null;
    const target = new Vec3(aim.x, aim.y, aim.z);
    // The server has to know where the bot looks before the first throw
    await current.lookAt(target, true);
    await current.waitForTicks(3);
    let dropped = 0;
    let stacks = 0;
    for (let item = spare(); item && active(); item = spare()) {
      const { slot, name, count } = item;
      await current.lookAt(target, true);
      await current.waitForTicks(1);
      await current.tossStack(item);
      const gone = () => current.inventory.slots[slot]?.name !== name;
      if (!await waitFor(gone, 2_000)) throw new Error('The leftover carpets could not be thrown away.');
      dropped += count;
      stacks += 1;
      const color = carpetColor(name);
      if (limits) limits.set(color, limits.get(color) - 1);
      await sleep(settleMs);
    }
    if (dropped) log(`[Mapartist] Threw ${dropped} leftover carpets into the water.`);
    return stacks;
  }

  // A drawn map falls to the ground when the inventory is full
  async function makeRoom(context) {
    const { current, active } = context;
    if (!current.inventory.emptySlotCount()) await dropLeftovers(context);
    for (const position of carpetChests()) {
      if (!active() || current.inventory.emptySlotCount() > 0) return;
      phase = 'restocking';
      await withWindow(context, position, isChest, 'carpet chest', window => putCarpetsBack(current, window, new Set()));
    }
    if (active() && !current.inventory.emptySlotCount()) throw new Error("The bot's inventory is full: there is no room for the map.");
  }

  // The chests of these colours are looked into again, and those that may hold any
  function forgetStock(colors) {
    for (const chest of carpetChests()) {
      if (chest.color === undefined || colors.includes(chest.color)) chestStock.delete(key(chest));
    }
  }

  function noteStock(position, window) {
    const contents = new Map();
    for (const item of chestItems(window)) {
      const color = carpetColor(item.name);
      if (color >= 0) contents.set(color, (contents.get(color) || 0) + item.count);
    }
    const full = window.slots.slice(0, window.inventoryStart).every(Boolean);
    chestStock.set(key(position), { at: Date.now(), colors: contents, full });
  }

  const namesOf = colors => colors.map(carpetName).join(', ').replaceAll('_', ' ');

  function leaveForLater(colors, problem) {
    for (const color of colors) missingColors.set(color, Date.now() + supplyRetryMs * 3);
    if (takeProblem !== problem) log(`[Mapartist] ${problem} Building on with the others.`, 'warn');
    takeProblem = problem;
    notifyChange();
  }

  // Makes room for the carpets needed now: into the water at the drop point, or
  // without one back into their chests, which may be full. spare is how many stacks of which colour may go: Map colour -> stacks.
  // Returns whether any of them went
  async function stowCarpets(context, spare) {
    const { current, active } = context;
    if (config.dropPoint) return await dropLeftovers(context, new Set(), spare) > 0;
    let gone = 0;
    for (const position of carpetChests()) {
      const color = position.color;
      if (!active()) break;
      if (!spare.get(color) || chestStock.get(key(position))?.full) continue;
      await withWindow(context, position, isChest, 'carpet chest', async window => {
        noteStock(position, window);
        if (chestStock.get(key(position)).full) return;
        for (const item of ownItems(window).filter(own => carpetColor(own.name) === color).sort((a, b) => a.count - b.count)) {
          if (!spare.get(color) || await shiftClick(current, window, item.slot) < item.count) break;
          spare.set(color, spare.get(color) - 1);
          gone += 1;
        }
        noteStock(position, window);
      });
    }
    return gone > 0;
  }

  /**
   *   order    colours still to be placed, in walking order
   *   needed   those of the next patch the bot has none of
   *   near     all colours of the next patch
   */
  async function restock(context, order, needed, near) {
    const { current, active } = context;
    phase = 'restocking';
    const carried = carriedCarpets(current);
    const others = current.inventory.items().filter(item => carpetColor(item.name) < 0);
    const reserved = Math.max(0, RESERVED_SLOTS - others.filter(item => ['map', 'glass_pane'].includes(item.name)).length);
    const slots = 36 - others.length - reserved;
    const taken = colors => colors.reduce((sum, color) => sum + (carried.get(color)?.stacks || 0), 0);
    // Without a slot for each colour that is needed now, others make room: first
    // the colours needed last, then all but one stack of those needed here
    let short = needed.size - (slots - taken([...carried.keys()]));
    if (carried.size && short > 0) {
      const spare = new Map();
      const give = (color, stacks) => {
        const count = Math.min(short, stacks);
        if (count > 0) spare.set(color, count);
        short -= Math.max(0, count);
      };
      const place = color => order.indexOf(color) + 1 || Infinity;
      const far = [...carried.keys()].filter(color => !near.has(color));
      for (const color of far.sort((a, b) => (place(a) === place(b) ? 0 : place(b) - place(a)))) give(color, carried.get(color).stacks);
      while (short > 0) {
        const [most] = [...near].filter(color => (carried.get(color)?.stacks || 0) - (spare.get(color) || 0) > 1)
          .sort((a, b) => (carried.get(b).stacks - (spare.get(b) || 0)) - (carried.get(a).stacks - (spare.get(a) || 0)));
        if (most === undefined) break;
        spare.set(most, (spare.get(most) || 0) + 1);
        short -= 1;
      }
      if ((spare.size && await stowCarpets(context, spare)) || !active()) return;
      // Building on with what the bot has makes room as well
      leaveForLater([...needed], `The bot's inventory is full: there is no room for ${namesOf([...needed])}. ${config.dropPoint ? dropProblem || 'Take some items from it.' : 'Set a drop point, so that it can throw leftovers away.'}`);
      return;
    }
    // One cell of each needed colour comes first, then the way as it is walked
    const rest = [...order];
    for (const color of needed) rest.splice(rest.indexOf(color), 1);
    const plannedFor = room => planCarpets([...needed, ...rest], Math.max(0, room), carried);
    let wanted = plannedFor(slots);
    // What the bot carries besides takes room as well
    wanted = plannedFor(slots - taken([...carried.keys()].filter(color => !wanted.has(color))));
    const upcoming = new Set(order);
    const lacking = () => {
      const now = carriedCarpets(current);
      return new Map([...wanted].map(([color, count]) => [color, count - (now.get(color)?.count || 0)]).filter(([, count]) => count > 0));
    };
    if (!wanted.size && config.dropPoint && [...carried.keys()].some(color => !upcoming.has(color))) {
      if (!await dropLeftovers(context, upcoming) && active()) throw new Error(dropProblem || 'The leftover carpets could not be thrown away.');
      return;
    }
    if (!wanted.size) throw new Error("The bot's inventory is full of other items: there is no room for carpets.");

    const at = current.entity.position;
    const distance = pos => Math.hypot(pos.x - at.x, pos.z - at.z);
    const errors = [];
    let remembered = false;
    for (const position of carpetChests().sort((a, b) => distance(a) - distance(b))) {
      if (!active()) return;
      const lack = lacking();
      if (!lack.size) break;
      const seen = chestStock.get(key(position));
      const stock = seen?.colors;
      // A label may be wrong: what was seen inside counts more
      if (!stock && position.color !== undefined && !lack.has(position.color)) continue;
      if (stock && ![...lack.keys()].some(color => stock.get(color) > 0)) {
        if (Date.now() - seen.at > supplyRetryMs * 3 && (position.color === undefined || lack.has(position.color))) remembered = true;
        continue;
      }
      try {
        await withWindow(context, position, isChest, 'carpet chest', async window => {
          const held = color => chestItems(window).filter(item => carpetColor(item.name) === color);
          await putCarpetsBack(current, window, upcoming, position.color);
          for (const [color, count] of lack) {
            let left = count;
            while (left > 0 && active()) {
              const stacks = held(color).sort((a, b) => b.count - a.count);
              const stack = stacks.filter(item => item.count >= left).at(-1) || stacks[0];
              const moved = stack ? await shiftClick(current, window, stack.slot) : 0;
              if (!moved) break;
              left -= moved;
            }
          }
          if (!findSafeFood(current)) {
            const food = findSafeFood({ inventory: { items: () => chestItems(window) } });
            if (food) await shiftClick(current, window, food.slot);
          }
          noteStock(position, window);
        });
      } catch (error) {
        if (!active()) return;
        errors.push(error);
      }
    }
    if (!active()) return;
    const after = carriedCarpets(current);
    for (const color of after.keys()) dupedColors.delete(color);
    const absent = [...lacking().keys()].filter(color => !after.has(color));
    // A chest that did not open may hold the colour: that is not a shortage yet
    if (absent.length && errors.length) throw errors[0];
    // Seen in a chest, but it stayed there: that is no shortage
    const refused = absent.filter(color => carpetChests().some(chest => chestStock.get(key(chest))?.colors.get(color) > 0));
    if (refused.length) {
      leaveForLater(refused, `The chests hold ${namesOf(refused)}, but the bot could not take any. It has ${current.inventory.emptySlotCount()} empty slots.`);
      return;
    }
    takeProblem = null;
    if (absent.length) {
      // Chests that were empty a while ago may have been filled since: look again
      if (remembered) {
        forgetStock(absent);
        return;
      }
      if (config.duperPlate && absent.some(color => !dupedColors.has(color))) {
        await runDupers(context, absent);
        for (const color of absent) dupedColors.add(color);
        // They make every colour
        missingColors.clear();
        chestStock.clear();
        return;
      }
      const more = await findMoreCarpets(context, absent);
      if (!active()) return;
      if (more) return;
      for (const color of absent) missingColors.set(color, Date.now() + believeMs);
      log(`[Mapartist] No ${absent.map(carpetName).join(', ').replaceAll('_', ' ')} in the carpet chests; building on with the others.`, 'warn');
      notifyChange();
    }
  }

  // The nearest point of a cell's floor to the bot's eye
  function aimAtFloor(current, position) {
    const eye = current.entity.position.offset(0, eyeHeight(current), 0);
    const near = (value, low) => Math.max(low + 0.2, Math.min(low + 0.8, value));
    const point = new Vec3(near(eye.x, position.x), position.y, near(eye.z, position.z));
    return { point, distance: eye.distanceTo(point) };
  }

  // Another way onto a floor that opens when clicked: against the side of a
  // carpet lying behind the cell, seen from the bot. Null without such a carpet
  function aimAtNeighbour(context, index) {
    const { current, area } = context;
    const position = cellPosition(area, index);
    const eye = current.entity.position.offset(0, eyeHeight(current), 0);
    const [dx, dz] = [position.x + 0.5 - eye.x, position.z + 0.5 - eye.z];
    const sides = [[Math.sign(dx), 0, Math.abs(dx)], [0, Math.sign(dz), Math.abs(dz)]].sort((a, b) => b[2] - a[2]);
    for (const [sx, sz] of sides) {
      const [x, z] = [index % MAP_SIZE + sx, Math.floor(index / MAP_SIZE) + sz];
      if ((!sx && !sz) || x < 0 || z < 0 || x >= MAP_SIZE || z >= MAP_SIZE) continue;
      if (readCell(context, z * MAP_SIZE + x) < 0) continue;
      const block = current.blockAt(new Vec3(area.minX + x, area.y, area.minZ + z));
      const cursor = new Vec3(sx ? (sx > 0 ? 0 : 1) : 0.5, 0.03, sz ? (sz > 0 ? 0 : 1) : 0.5);
      const point = block.position.plus(cursor);
      if (eye.distanceTo(point) <= PLACE_REACH) return { block, direction: new Vec3(-sx, 0, -sz), cursor, point };
    }
    return null;
  }

  // The server refuses a carpet where a player stands
  function isUnderBot(current, position) {
    const { x, z } = current.entity.position;
    return Math.abs(position.x + 0.5 - x) < 0.82 && Math.abs(position.z + 0.5 - z) < 0.82;
  }

  async function workPatch(context, patch, tile) {
    const { current, area, active } = context;
    const attempts = new Map();
    const goal = index => tile[index] >= 0 ? tile[index] : AIR;
    for (const [dx, dz] of [[0, 0], [2, 0], [-2, 0], [0, 2], [0, -2]]) {
      if (!active()) return;
      const carried = carriedCarpets(current);
      const left = patch.cells.filter(index => {
        const cell = readCell(context, index);
        return cell === UNKNOWN || (cell >= 0 && cell !== goal(index)) || (cell === AIR && carried.has(tile[index]));
      });
      if (!left.length) return;
      phase = 'building';
      const clamp = value => Math.max(0, Math.min(MAP_SIZE - 1, value));
      await walkTo(context, { x: area.minX + clamp(patch.centerX + dx), y: area.y, z: area.minZ + clamp(patch.centerZ + dz) });
      await sleep(Math.min(150, settleMs));
      await breakWrong(context, patch, goal);
      await placeCells(context, patch, tile, attempts);
    }
    // Only now, so that one refused cell does not keep the others empty
    const refused = [...attempts].find(([index, tries]) => tries >= MAX_PLACE_ATTEMPTS && readCell(context, index) !== tile[index])?.[0];
    if (refused === undefined || !active()) return;
    const position = cellPosition(area, refused);
    const floor = current.blockAt(new Vec3(position.x, position.y - 1, position.z))?.name;
    throw Object.assign(new Error(`The server does not accept a carpet at ${key(position)} (on ${floor || 'an unknown block'}).`), { code: 'MAPARTIST_REFUSED' });
  }

  async function breakWrong(context, patch, goal) {
    const { current, area, active } = context;
    for (const index of patch.cells) {
      const cell = readCell(context, index);
      if (!active() || cell < 0 || cell === goal(index)) continue;
      const position = cellPosition(area, index);
      if (aimAtFloor(current, position).distance > PLACE_REACH) continue;
      const block = current.blockAt(new Vec3(position.x, position.y, position.z));
      await untilFed(current);
      await withTimeout(current.dig(block, true), 5_000, `Could not break the wrong carpet at ${key(position)}.`);
    }
  }

  async function placeCells(context, patch, tile, attempts) {
    try {
      await placeReachable(context, patch, tile, attempts);
    } finally {
      setSneak(context.current, false);
    }
  }

  async function placeReachable(context, patch, tile, attempts) {
    const { current, area, active } = context;
    const pending = new Map();
    const ticks = Math.max(1, Math.round(20 / config.blocksPerSecond));
    const confirm = () => {
      for (const [index, sent] of pending) {
        if (readCell(context, index) === tile[index]) {
          pending.delete(index);
          progress.placed += 1;
          job.totalCarpets += 1;
          sessionCarpets += 1;
        } else if (Date.now() - sent > PLACE_ANSWER_MS) {
          pending.delete(index);
          attempts.set(index, (attempts.get(index) || 0) + 1);
        }
      }
    };
    while (active()) {
      confirm();
      const waiting = new Map();
      for (const index of pending.keys()) waiting.set(tile[index], (waiting.get(tile[index]) || 0) + 1);
      const carried = carriedCarpets(current);
      const heldColor = carpetColor(current.heldItem?.name);
      let next = -1;
      for (const index of patch.cells) {
        const color = tile[index];
        if (color < 0 || pending.has(index) || attempts.get(index) >= MAX_PLACE_ATTEMPTS || readCell(context, index) !== AIR) continue;
        if ((carried.get(color)?.count || 0) <= (waiting.get(color) || 0)) continue;
        const position = cellPosition(area, index);
        if (isUnderBot(current, position) || aimAtFloor(current, position).distance > PLACE_REACH) continue;
        if (next < 0 || color === heldColor || (tile[next] !== heldColor && color < tile[next])) next = index;
        if (color === heldColor) break;
      }
      if (next < 0 && !pending.size) return;
      if (next < 0 || pending.size >= MAX_IN_FLIGHT) {
        await sleep(25);
        continue;
      }
      await untilFed(current);
      const color = tile[next];
      if (!await holdCarpet(current, color, waiting.get(color) || 0, patch, tile)) {
        await sleep(25);
        continue;
      }
      const position = cellPosition(area, next);
      const floor = current.blockAt(new Vec3(position.x, position.y - 1, position.z));
      if (!floor || floor.boundingBox === 'empty') throw new Error(`There is no floor under ${key(position)}: check the height of the area.`);
      // A click that opened the floor instead: nothing can be placed meanwhile
      if (current.currentWindow) current.closeWindow(current.currentWindow);
      const sneak = INTERACTIVE_FLOOR.test(floor.name);
      if (current.getControlState('sneak') !== sneak) {
        setSneak(current, sneak);
        await current.waitForTicks(2);
      }
      const { point: onFloor } = aimAtFloor(current, position);
      const aim = (sneak && attempts.get(next) % 2 && aimAtNeighbour(context, next))
        || { block: floor, direction: new Vec3(0, 1, 0), cursor: onFloor.minus(floor.position), point: onFloor };
      await lookAtPoint(current, aim.point);
      await current.waitForTicks(1);
      if (!active()) return;
      if (carpetColor(current.heldItem?.name) !== color) continue;
      sendContainerClick(current, aim.block, aim.direction, aim.cursor);
      pending.set(next, Date.now());
      // Stays down until the answer
      if (sneak) await waitFor(() => !active() || readCell(context, next) !== AIR, PLACE_ANSWER_MS);
      if (ticks > 1) await current.waitForTicks(ticks - 1);
    }
  }

  // Takes a stack of the colour in hand. The stack in hand may be used up by
  // placements still on their way; then they are waited for
  async function holdCarpet(current, color, waiting, patch, tile) {
    const name = carpetName(color);
    if (current.heldItem?.name === name) return current.heldItem.count > waiting;
    if (waiting) return false;
    const stacks = current.inventory.items().filter(item => item.name === name).sort((a, b) => a.count - b.count);
    const hotbar = stacks.find(item => item.slot >= 36 && item.slot <= 44);
    if (hotbar) {
      current.setQuickBarSlot(hotbar.slot - 36);
      return true;
    }
    if (!stacks.length) return false;
    const soon = new Set(patch.cells.map(index => tile[index]));
    const slots = Array.from({ length: 9 }, (_, slot) => ({ slot, item: current.inventory.slots[36 + slot] }));
    const free = slots.find(({ item }) => !item)
      || slots.find(({ item }) => carpetColor(item.name) >= 0 && !soon.has(carpetColor(item.name)))
      || slots.find(({ item }) => carpetColor(item.name) >= 0) || slots[0];
    // The number key: one click, and nothing ever hangs on the cursor
    await current.clickWindow(stacks[0].slot, free.slot, 2);
    await current.waitForTicks(1);
    current.setQuickBarSlot(free.slot);
    return current.heldItem?.name === name;
  }

  // ---------- Draw

  function onMapPacket(packet) {
    if (!packet.columns || !packet.data) return;
    let pixels = pictures.get(packet.itemDamage);
    if (!pixels) {
      // Maps in item frames around are sent too
      const oldest = [...pictures.keys()].find(id => id !== job.mapId);
      if (pictures.size >= MAX_PICTURES) pictures.delete(oldest);
      pictures.set(packet.itemDamage, pixels = new Uint8Array(CELLS));
    }
    const [columns, rows, left, top] = [packet.columns & 255, packet.rows & 255, packet.x & 255, packet.y & 255];
    for (let z = 0; z < rows; z += 1) {
      for (let x = 0; x < columns; x += 1) {
        if (left + x < MAP_SIZE && top + z < MAP_SIZE) pixels[(top + z) * MAP_SIZE + left + x] = packet.data[z * columns + x];
      }
    }
  }

  const findMap = (current, id) => id === null ? null : current.inventory.items().find(item => mapIdOf(item) === id) || null;
  const mapIds = items => items.map(mapIdOf).filter(id => id !== null);

  /**
   * The server draws a map only while it is in the hand, and eating takes it
   * out: it is taken back as soon as the bot is done with that.
   */
  async function holdingMap(context, work) {
    const { current, active } = context;
    let busy = false;
    let emptyHanded = 0;
    let usingSince = null;
    const timer = setInterval(async () => {
      usingSince = current.usingHeldItem ? usingSince ?? Date.now() : null;
      // A meal that failed leaves usingHeldItem on
      const eating = current._isEating || (usingSince !== null && Date.now() - usingSince < MEAL_MS);
      if (busy || eating || !active() || mapIdOf(current.heldItem) === job.mapId) {
        emptyHanded = 0;
        return;
      }
      // Not in the moment between taking the food and biting into it
      emptyHanded += 1;
      const map = findMap(current, job.mapId);
      if (emptyHanded < 2 || !map) return;
      busy = true;
      try { await current.equip(map, 'hand'); } catch {} finally { busy = false; }
    }, Math.min(250, pollMs));
    try {
      return await work();
    } finally {
      clearInterval(timer);
    }
  }

  // An empty map becomes the map of the place it is used at: any block of the
  // area will do, so the nearest one
  async function enterArea(context) {
    const { current, area } = context;
    const { x, z } = current.entity.position;
    const inside = (value, min) => Math.max(min + 2, Math.min(min + MAP_SIZE - 3, Math.floor(value)));
    const spot = { x: inside(x, area.minX), z: inside(z, area.minZ) };
    if (Math.floor(x) === spot.x && Math.floor(z) === spot.z) return;
    await approach(context, spot.x, spot.z);
    if (context.active()) await navigator.nearXZ(current, spot, 1);
  }

  async function draw(context) {
    const { current, area, active } = context;
    const tile = decodeTile(schematic.tiles[job.tile]);
    // Used but not saved yet when the connection went: the new map is known by its number
    if (!findMap(current, job.mapId)) job.mapId = null;
    if (job.mapId === null) {
      await makeRoom(context);
      if (active()) await fetchItem(context, 'map', 'mapChest', 'empty maps chest');
      if (!active()) return;
      phase = 'drawing';
      await enterArea(context);
      if (!active()) return;
      await untilFed(current);
      const known = mapIds(current.inventory.items());
      job.knownMaps = known;
      await current.equip(current.inventory.items().find(item => item.name === 'map'), 'hand');
      current.activateItem();
      const fresh = () => mapIds(current.inventory.items()).find(id => !known.includes(id));
      const drawn = await waitFor(() => fresh() !== undefined, containerTimeoutMs);
      // Not food: nothing is being used any longer
      current.usingHeldItem = false;
      if (!drawn) throw new Error('The empty map did not turn into a drawn one.');
      job.mapId = fresh();
      saveState();
      log(`[Mapartist] Drawing map #${job.mapId}.`);
    }
    phase = 'drawing';
    await untilFed(current);
    await current.equip(findMap(current, job.mapId), 'hand');
    const errors = () => pictures.has(job.mapId) ? countMapErrors(tile, pictures.get(job.mapId)) : CELLS;
    const matches = () => errors() === 0;
    const drawn = await holdingMap(context, async () => {
      await lap(context, matches);
      if (!active() || matches() || await waitFor(() => !active() || matches(), drawTimeoutMs)) return true;
      // Something was out of sight from the edge
      await walkTo(context, { x: area.minX + 64, y: area.y, z: area.minZ + 64 });
      return waitFor(() => !active() || matches(), drawTimeoutMs);
    });
    if (!active()) return;
    if (!drawn) {
      const cells = readArea(context);
      if (tile.some((color, index) => cells[index] !== UNKNOWN && cells[index] !== (color >= 0 ? color : AIR))) {
        log('[Mapartist] Carpets changed while the map was drawn; fixing them first.', 'warn');
        setStage('build');
        return;
      }
      throw new Error(pictures.has(job.mapId)
        ? `${errors()} pixels of map #${job.mapId} do not match the schematic yet.`
        : `The server sends no picture of map #${job.mapId}.`);
    }
    log(`[Mapartist] Map #${job.mapId} matches the schematic.`);
    setStage('lock');
  }

  // ---------- Archive

  function archiveMap(tile, mapId, at) {
    if (storage?.archiveMap && schematic?.id) job.unarchived.push({ run: job.run, schematicId: schematic.id, tile, mapId, at });
  }

  // What the database did not take stays in the state for the next time
  let sending = null;
  function sendToArchive() {
    if (!storage?.archiveMap) return Promise.resolve();
    sending ||= sendMaps().finally(() => { sending = null; });
    return sending;
  }

  async function sendMaps() {
    try {
      while (job.unarchived.length) {
        const [entry] = job.unarchived;
        if (!await storage.archiveMap(entry)) log(`[Mapartist] Map #${entry.mapId} is not in the archive: its schematic is gone.`, 'warn');
        job.unarchived = job.unarchived.slice(1);
        saveState();
      }
    } catch (error) {
      log(`[Mapartist] The archive does not answer, the map is added later: ${error.message}`, 'warn');
    }
  }

  // ---------- Lock

  async function lock(context) {
    const { current, active } = context;
    const isNew = id => id !== null && id !== job.mapId && !job.knownMaps.includes(id) && !job.toStore.includes(id);
    const finish = id => {
      job.toStore.push(id);
      job.mapId = null;
      lockedOn = current;
      if (!job.run) {
        // Begun by a version without an archive: its maps are made, their numbers are not known
        job.run = Date.now();
        for (let tile = 0; tile < job.tile; tile += 1) archiveMap(tile, null, null);
      }
      archiveMap(job.tile, id, new Date().toISOString());
      log(`[Mapartist] Locked map #${id}.`);
      setStage(config.anvil ? 'name' : 'store');
      sendToArchive();
    };
    if (!findMap(current, job.mapId)) {
      // Locking makes a new map: it may have been done right before a restart
      const locked = mapIds(current.inventory.items()).find(isNew);
      if (locked !== undefined) return finish(locked);
      log(`[Mapartist] Map #${job.mapId} is gone from the inventory; drawing another.`, 'warn');
      job.mapId = null;
      return setStage('draw');
    }
    await fetchItem(context, 'glass_pane', 'paneChest', 'glass panes chest');
    if (!active()) return;
    phase = 'locking';
    const result = await withWindow(context, place('table'), name => name === 'cartography_table', 'cartography table', async window => {
      const map = ownItems(window).find(item => mapIdOf(item) === job.mapId);
      const panes = ownItems(window).find(item => item.name === 'glass_pane');
      if (!map || !panes) throw new Error('The map or the glass pane is not in the inventory.');
      await shiftClick(current, window, map.slot);
      await shiftClick(current, window, panes.slot);
      if (!await waitFor(() => window.slots[2]?.name === 'filled_map', containerTimeoutMs)) {
        throw new Error('The cartography table does not lock the map.');
      }
      await shiftClick(current, window, 2);
      const lockedId = () => mapIds(ownItems(window)).find(isNew);
      await waitFor(() => lockedId() !== undefined, containerTimeoutMs);
      const id = lockedId();
      if (window.slots[1]) await shiftClick(current, window, 1);
      return id;
    });
    if (result === undefined) throw new Error('The locked map did not arrive in the inventory.');
    finish(result);
  }

  // ---------- Name

  async function name(context) {
    const { current, active } = context;
    if (redrawLost(context)) return;
    const id = job.toStore.at(-1);
    const { anvil } = config;
    if (!anvil || id === undefined) return setStage('store');
    phase = 'naming';
    const block = current.blockAt(new Vec3(anvil.x, anvil.y, anvil.z));
    if (block && !isAnvil(block.name)) {
      throw supplyError(`There is no anvil at ${key(anvil)}, but ${block.name}. Anvils wear out: put a new one there.`);
    }
    const wanted = mapName(schematic.name, job.tile + 1, schematic.tiles.length);
    const named = await withWindow(context, anvil, isAnvil, 'anvil', async window => {
      const own = () => ownItems(window).find(item => mapIdOf(item) === id);
      // Lost without a new connection, as in a death: store says so and goes on
      if (!own()) return null;
      // Done right before a restart: the anvil gives nothing for the same name
      if (nameOf(own()) === wanted) return true;
      if (!(current.experience?.level >= 1)) throw supplyError(`Naming map #${id} takes a level, but the bot has none.`);
      phase = 'naming';
      await shiftClick(current, window, own().slot);
      if (mapIdOf(window.slots[0]) !== id) throw new Error('The map did not get into the anvil.');
      current._client.write('name_item', { name: wanted });
      if (!await waitFor(() => !active() || mapIdOf(window.slots[2]) === id, containerTimeoutMs)) throw new Error('The anvil does not name the map.');
      if (!active()) return false;
      await shiftClick(current, window, 2);
      return waitFor(() => Boolean(own() && nameOf(own())), containerTimeoutMs);
    });
    if (!active()) return;
    if (named === false) throw new Error(`Map #${id} did not come out of the anvil with its name.`);
    if (named) log(`[Mapartist] Map #${id} is now "${wanted}".`);
    setStage('store');
  }

  // ---------- Store and wash

  async function putMapsAway(context, window) {
    for (const id of [...job.toStore]) {
      const item = ownItems(window).find(own => mapIdOf(own) === id);
      if (item && !await shiftClick(context.current, window, item.slot)) continue;
      job.toStore = job.toStore.filter(other => other !== id);
      if (item) job.totalMaps += 1;
      saveState();
      log(item ? `[Mapartist] Map #${id} is in the output chest.` : `[Mapartist] Map #${id} is not in the inventory any more.`, item ? 'info' : 'warn');
    }
  }

  // Each opening of the output chest switches the water, so the next stage is
  // saved the moment it is open, whatever happens to the map after that
  async function openOutput(context, nextStage) {
    await withWindow(context, place('outputChest'), isChest, 'finished maps chest',
      async window => {
        await putMapsAway(context, window);
        // Long enough for the redstone behind a trapped chest to notice
        await sleep(settleMs * 4);
      }, () => { if (nextStage) setStage(nextStage); });
  }

  // Returns whether another map has to be drawn
  function redrawLost(context) {
    // A crash of the server may take the bot back to before the map was locked.
    // Its carpets still lie there, so another one is drawn. Only after a new
    // connection: a map just locked is there
    const last = job.toStore.at(-1);
    if (last === undefined || lockedOn === context.current || findMap(context.current, last)) return false;
    log(`[Mapartist] Map #${last} is gone from the inventory; drawing another.`, 'warn');
    job.toStore = job.toStore.slice(0, -1);
    setStage('draw');
    return true;
  }

  async function store(context) {
    phase = 'storing';
    if (redrawLost(context)) return;
    await openOutput(context, 'wash');
    if (job.toStore.length) log('[Mapartist] The output chest is full: the map stays with the bot until there is room.', 'warn');
  }

  /**
   * Watches the area until count() is 0 or has not changed for patienceMs.
   * Returns what is left.
   */
  async function untilGone(context, count, patienceMs) {
    let left = count();
    let changedAt = Date.now();
    while (context.active() && left > 0 && Date.now() - changedAt < patienceMs) {
      await sleep(pollMs);
      const now = count();
      if (now !== left) changedAt = Date.now();
      left = now;
    }
    return left;
  }

  /**
   * Every opening of the output chest is followed by one run around the area:
   * water and redstone stand still in chunks nobody is near. After it the bot
   * waits, and goes only to those sides where something was left when it last
   * saw them and that are out of sight now. Returns what is left.
   */
  async function runUntilGone(context, view, check) {
    const { current, active } = context;
    const missed = await lap(context, () => { view.look(); });
    if (missed) log(`[Mapartist] ${missed} points of the lap around the area could not be reached.`, 'warn');
    const sides = lapPoints(context);
    let patienceMs = stallMs;
    while (active()) {
      // What does not go here will hardly go elsewhere
      if (await untilGone(context, () => view.inSight(check), patienceMs)) patienceMs = stallMs / 6;
      const waiting = new Set(view.outOfSight(check).map(index => {
        const { x, z } = cellPosition(context.area, index);
        const far = side => Math.hypot(side.x - x, side.z - z);
        return sides.reduce((best, side) => far(side) < far(best) ? side : best);
      }));
      const own = current.entity.position;
      const far = side => Math.hypot(side.x - own.x, side.z - own.z);
      const [next] = [...waiting].filter(side => !side.visited).sort((a, b) => far(a) - far(b));
      if (!next || !active()) break;
      next.visited = true;
      await goToLapPoint(context, next);
      view.look();
    }
    return view.count(check);
  }

  const isCarpet = cell => cell >= 0;
  const isWater = cell => cell === WATER;

  // What was last seen on each cell: chunks unload as the bot walks away
  function watchArea(context) {
    const seen = new Int8Array(CELLS).fill(UNKNOWN);
    const view = {
      cells: seen,
      waterCame: false,
      look() {
        for (let index = 0; index < CELLS; index += 1) {
          const cell = readCell(context, index);
          if (cell !== UNKNOWN) seen[index] = cell;
          if (cell === WATER) view.waterCame = true;
        }
      },
      count(check) {
        view.look();
        return seen.reduce((sum, cell) => sum + (check(cell) ? 1 : 0), 0);
      },
      inSight(check) {
        view.look();
        return seen.reduce((sum, cell, index) => sum + (check(cell) && readCell(context, index) !== UNKNOWN ? 1 : 0), 0);
      },
      outOfSight: check => [...seen.keys()].filter(index => (check(seen[index]) || seen[index] === UNKNOWN) && readCell(context, index) === UNKNOWN),
      carpets: () => view.count(isCarpet),
      water: () => view.count(isWater),
      unseen: () => view.count(cell => cell === UNKNOWN)
    };
    return view;
  }

  async function wash(context) {
    const { active } = context;
    phase = 'washing';
    const view = watchArea(context);
    const left = await runUntilGone(context, view, isCarpet);
    if (!active()) return;
    if (view.unseen()) throw new Error(`${view.unseen()} blocks of the map area could not be looked at.`);
    if (left && !view.waterCame) {
      log('[Mapartist] No water came: opening the output chest again.', 'warn');
      await openOutput(context, null);
      return;
    }
    if (left) log(`[Mapartist] The water left ${left} carpets; the bot will break them.`, 'warn');
    else log('[Mapartist] The water took every carpet.');
    context.washed = view;
    setStage('drain');
  }

  async function drain(context) {
    phase = 'draining';
    // Switched off already, by hand or before a restart: opening the chest
    // now would turn it on
    const view = context.washed || watchArea(context);
    if (view.unseen()) await lap(context, () => !view.unseen());
    if (!context.active()) return;
    if (!view.water() && !view.unseen()) {
      setStage('dry');
      return;
    }
    await openOutput(context, 'dry');
  }

  async function dry(context) {
    const { active } = context;
    phase = 'drying';
    context.washed = null;
    const view = watchArea(context);
    const wet = await runUntilGone(context, view, isWater);
    if (!active()) return;
    if (wet) {
      log('[Mapartist] The water does not go: opening the output chest again.', 'warn');
      await openOutput(context, null);
      return;
    }
    if (view.unseen()) throw new Error(`${view.unseen()} blocks of the map area could not be looked at.`);
    for (const patch of PATCHES) {
      if (!active()) return;
      if (!patch.cells.some(index => view.cells[index] >= 0)) continue;
      await workPatch(context, patch, new Int8Array(CELLS).fill(-1));
      view.look();
    }
    if (!active() || view.carpets()) return;
    // What the water left lying around stays there: it does not hinder the next
    // map and is gone after five minutes
    await dropLeftovers(context);
    if (!active()) return;

    noteMapTime();
    job.tile += 1;
    progress = { placed: 0, total: 0 };
    if (job.tile < schematic.tiles.length) {
      log(`[Mapartist] Next: map ${job.tile + 1} of ${schematic.tiles.length}.`);
      // Just seen to be empty: no need to look over the platform again
      context.view = view;
      setStage('build');
      return;
    }
    log(`[Mapartist] "${schematic.name}" is finished: ${schematic.tiles.length} maps.${job.toStore.length ? ` The output chest was full, ${job.toStore.length} of them stay with the bot.` : ''}`,
      job.toStore.length ? 'warn' : 'info');
    // Just seen to be empty, for the next map art
    context.view = view;
    setStage('next');
  }

  // The next map art of the queue, or some minutes for the dupers
  async function next(context) {
    phase = 'queue';
    if (await takeNext() || !context.active()) return;
    context.view = null;
    job.restLeft = REST_MINUTES;
    setStage('rest');
  }

  // The chests are filled for the next map art before the bot leaves. A plate
  // it cannot get to does not keep it in the game any longer than that
  async function rest(context) {
    const { active } = context;
    // A database that does not answer now does not keep the bot in the game
    const added = () => takeNext({ locate: true }).catch(() => false);
    if (config.duperPlate && job.restLeft > 0) {
      phase = 'resting';
      log(`[Mapartist] Standing on the duper plate for ${Math.ceil(job.restLeft)} min, then the bot leaves the game.`);
      notifyChange();
      const spend = ms => {
        const before = Math.ceil(job.restLeft);
        job.restLeft = Math.max(0, job.restLeft - ms / minuteMs);
        // A restart goes on with the minutes that are left
        if (Math.ceil(job.restLeft) !== before) saveState();
      };
      let told = null;
      while (active() && job.restLeft > 0) {
        // Something may have been added since
        if (await added()) return;
        if (!active()) return;
        phase = 'resting';
        const since = Date.now();
        try {
          await standOnPlate(context, Math.min(1, job.restLeft), spend);
        } catch (error) {
          if (!active()) return;
          if (told !== error.message) log(`[Mapartist] The dupers could not be run: ${error.message}`, 'warn');
          told = error.message;
          await sleep(Math.min(retryMs, job.restLeft * minuteMs));
          if (active()) spend(Date.now() - since);
        }
      }
    }
    if (!active() || await added() || !active()) return;
    job.enabled = false;
    running = false;
    phase = 'idle';
    lastErrorMessage = null;
    setStage('done');
    log('[Mapartist] All maps are done: leaving the game.');
    try { await onFinished(); } catch (error) { log(`[Mapartist] Could not leave the game: ${error.message}`, 'warn'); }
  }

  return {
    attachBot, detachBot, onSpawn, dispose, start, stop, pause, resume,
    configure, setSchematic, takeFromQueue, reset, getStatus
  };
}

module.exports = { MAPARTIST_ROLE, createMapartist, mapIdOf, nameOf };
