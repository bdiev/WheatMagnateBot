'use strict';

/**
 * Trader: the bot stands on one spot and sells resources to the villagers
 * around it. It never walks: chests, the crafting table and the villagers all
 * have to be within reach of that spot.
 *
 *   1. Scan: from the spot, finds the chests, the crafting table and the
 *      villagers in reach and reads what each villager offers. The site then
 *      marks the chests as sources or the output, and picks the trades
 *   2. It reads the source chests and the villagers once, and keeps what it saw up
 *      to date as it works, so trips follow each other without asking again. A
 *      trip takes up to 18 stacks of what all enabled trades need, nine slots stay
 *      free for the results, the villagers are served one after another, and what
 *      is left stays in the inventory for the next restock. Trades spending emeralds share
 *      a trip of their own, so they use the emeralds from the sources and not the
 *      ones just earned. Where several villagers offer the same trade, the
 *      cheapest gets the stock first
 *      A trade can have a price limit: a villager asking more than that for its
 *      first input is left alone until the price has come down
 *   3. Every nine emeralds become an emerald block at the crafting table. The
 *      blocks and the results of other trades go into the output chest. Fewer
 *      than nine emeralds wait in the inventory for the next round, and go into
 *      the output chest when the trader is turned off. Without a crafting table
 *      loose emeralds stay in the inventory until the trader is turned off
 *   4. With nothing to trade it opens the villagers one after another, since each
 *      restocks at its own time, and starts a new round as soon as one has a trade
 *      the sources can pay for. Villagers restock (and prices change) only during
 *      their working hours, and an open window makes one walk towards the bot and
 *      forget where it was going, so they are left alone the rest of the day, and
 *      opened slowly even then. Trades still open after work are made all the same,
 *      as soon as the sources can pay for them. With the sources too empty for any trade it looks
 *      into them every ten seconds instead, and goes on as soon as they are filled
 *
 * Two kinds of farm, each with a setup of its own that a switch keeps:
 *   - single: everything is in reach of one spot, as above
 *   - floors: the spot is a column of scaffolding through two floors, with
 *     chests and villagers on both. The site asks for the Y of each floor first;
 *     the scan reads both, and the bot climbs to the floor of whatever it opens
 *     next, the floor it is on first. mineflayer's physics takes scaffolding for
 *     a solid block, so the climb is driven here, at the speeds of the game: up
 *     as when holding jump, down while sneaking
 *
 * Chests and villagers are only ever used with shift-clicks. The server refused
 * cursor drags in chests, and mineflayer's bot.trade carries the result on the
 * cursor and throws it on the ground when the inventory is full; a shift-click on
 * the result slot repeats the trade on the server and stops by itself when there
 * is no room. The crafting table takes one drag, see craftByDrag.
 *
 * A source chest that is gone or does not open is skipped for a minute at a time
 * while another one works; the site names it.
 *
 * It never stops on its own: every error is shown and retried. It never writes
 * to the game chat: everything it has to say goes to the log.
 */

const fs = require('node:fs');
const path = require('node:path');
const { Vec3 } = require('vec3');
const { STORAGE_REACH, containerInteraction, sendContainerClick } = require('../../minecraft/container-interaction');
const safeGold = require('../../minecraft/safe-gold-crafting');

const STORAGE_BLOCKS = new Set(['chest', 'trapped_chest', 'barrel']);
const TABLE_BLOCK = 'crafting_table';
const VILLAGER = 'villager';
const EMERALD = 'emerald';
const EMERALD_BLOCK = 'emerald_block';
const EMERALDS_PER_BLOCK = 9;
const GOLD_BLOCK = 'gold_block';
const GOLD_INGOT = 'gold_ingot';
const INGOTS_PER_GOLD_BLOCK = 9;
const CRAFT_RESULT_SLOT = 0;
const CRAFT_GRID_SLOTS = [1, 2, 3, 4, 5, 6, 7, 8, 9];
const DOUBLE_CHEST_SLOTS = 54;
// From the eye to the nearest point of the villager. The server takes up to six
// blocks (the reach of 3 plus its margin of 3); a little less, as villagers move
const VILLAGER_REACH = 5.5;
const MAX_SOURCES = 16;
// One trip to the sources takes at most this many stacks, and leaves this many
// slots free for the results: nine stacks of emeralds make 64 blocks
const MAX_STACKS_PER_TRIP = 18;
const RESERVED_FREE_SLOTS = 9;
// The server sends the whole result of a shift-click in one tick
const TRADE_SETTLE_MS = 50;
// mineflayer's craft is one click per emerald, each waiting for the server, so it
// is only the fallback for a server refusing the fast way; it goes in batches
const MAX_CRAFTS_PER_BATCH = 16;
const CRAFT_TIMEOUT_BASE_MS = 30_000;
const CRAFT_TIMEOUT_PER_CRAFT_MS = 10_000;
const CLICK_TIMEOUT_MS = 5_000;
const SLOT_READY_TIMEOUT_MS = 2_000;
const IDLE_INTERVAL_MS = 5 * 60_000;
// Between two villagers while waiting for restocks: twelve of them take a minute,
// which is nothing to two restocks a day
const VILLAGER_WATCH_GAP_MS = 5_000;
// The hours of the default villager schedule, in ticks of the day. A villager
// restocks only at its job site during the WORK activity
const WORK_STARTS_AT = 2_000;
const WORK_ENDS_AT = 9_000;
// How often it looks at the clock while the villagers are not working
const WORK_POLL_MS = 15_000;
// Between two looks into source chests too empty to pay for any trade
const STOCK_POLL_MS = 10_000;
// A hopper feeding the chest empties and fills it all the time: the log says so
// at most this often
const STOCK_LOG_INTERVAL_MS = 5 * 60_000;
// Trips only open the villagers they trade with, so one left alone for being too
// dear would never be seen getting cheaper: every villager is read this often
const VILLAGER_REFRESH_MS = 3 * 60_000;
// A restock seen, but the round after it made no trade: not again right away
const WATCH_BACKOFF_MS = 30_000;
const RETRY_DELAY_MS = 2_000;
const SUPPLY_RETRY_DELAY_MS = 30_000;
const VILLAGER_COOLDOWN_MS = 60_000;
// A source chest that did not open is left out this long while others work
const SOURCE_COOLDOWN_MS = 60_000;
const CONTAINER_TIMEOUT_MS = 5_000;
// A sleeping or busy villager just doesn't answer
const MERCHANT_TIMEOUT_MS = 5_000;
// Only where the server cannot be asked; see syncWindowState
const SETTLE_MS = 300;
const MODE_SINGLE = 'single';
const MODE_FLOORS = 'floors';
const MODES = [MODE_SINGLE, MODE_FLOORS];
const SCAFFOLDING = 'scaffolding';
const MAX_FLOOR_GAP = 64;
// Climbing in the game: holding jump in scaffolding sets 0.2 a tick, which
// gravity and drag bring down to this; sneaking slides down at most 0.15
const CLIMB_STEP = (0.2 - 0.08) * 0.98;
const DESCENT_MAX = 0.15;
const GRAVITY = 0.08;
const AIR_DRAG = 0.98;
const CLIMB_TICK_MS = 50;
// The server putting the bot back this many times means it refuses the climb
const CLIMB_PUSHBACKS = 5;
const ON_FLOOR = 0.2;

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function withTimeout(promise, ms, message) {
  let timer = null;
  return Promise.race([
    promise,
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message)), ms); })
  ]).finally(() => clearTimeout(timer));
}

function supplyError(message) {
  return Object.assign(new Error(message), { code: 'TRADER_SUPPLY' });
}

function positionKey(pos) {
  return `${pos.x},${pos.y},${pos.z}`;
}

function validPosition(pos) {
  return Boolean(pos) && [pos.x, pos.y, pos.z].every(Number.isInteger);
}

function plainPosition(pos) {
  return { x: pos.x, y: pos.y, z: pos.z };
}

function samePosition(a, b) {
  return Boolean(a && b) && a.x === b.x && a.y === b.y && a.z === b.z;
}

// Two different whole Ys in the user's order, not too far apart to climb
function validFloors(floors) {
  return Array.isArray(floors) && floors.length === 2 && floors.every(Number.isInteger)
    && floors[0] !== floors[1] && Math.abs(floors[1] - floors[0]) <= MAX_FLOOR_GAP;
}

// One farm's setup as saved: the spot, the chests, the choices and the scan
function readFarm(source = {}) {
  return {
    anchor: validPosition(source.anchor) ? plainPosition(source.anchor) : null,
    floors: validFloors(source.floors) ? [...source.floors] : null,
    sources: Array.isArray(source.sources) ? source.sources.filter(validPosition).map(plainPosition).slice(0, MAX_SOURCES) : [],
    output: validPosition(source.output) ? plainPosition(source.output) : null,
    craftingTable: validPosition(source.craftingTable) ? plainPosition(source.craftingTable) : null,
    // What the site chose per trade; a trade without a choice follows defaultEnabled
    tradeChoices: source.tradeChoices && typeof source.tradeChoices === 'object' ? { ...source.tradeChoices } : {},
    // The most a trade may cost in its first input; a trade without one has no limit
    priceLimits: source.priceLimits && typeof source.priceLimits === 'object' ? { ...source.priceLimits } : {},
    containers: Array.isArray(source.containers) ? source.containers.filter(validPosition) : [],
    merchants: (Array.isArray(source.merchants) ? source.merchants : []).filter(entry => entry?.id && Array.isArray(entry.offers))
  };
}

// A trade is known by its items: its place in the list shifts when the villager
// levels up
function tradeKey(input1, input2, output) {
  return `${input1}+${input2 || ''}>${output}`;
}

// Only ordinary stacks are traded: no enchanted, named or damaged items
function isPlainItem(item) {
  if (!item || item.nbt || item.components?.length) return false;
  return !(Number(item.durabilityUsed) > 0);
}

function hasAddedComponents(raw) {
  return Number(raw?.addedComponentCount) > 0 || (Array.isArray(raw?.components) && raw.components.length > 0);
}

// The price a villager really asks, as the client works it out from demand and
// reputation; the same sum as in mineflayer's villager plugin
function realPrice(trade, input1) {
  if (trade.demand === undefined || trade.specialPrice === undefined) return input1.count;
  const demandExtra = Math.max(0, Math.floor(input1.count * trade.demand * trade.priceMultiplier));
  return Math.min(Math.max(input1.count + trade.specialPrice + demandExtra, 1), input1.stackSize || 64);
}

// The trade_list packet as offers. The fields named as in mineflayer's villager
// plugin are the ones its window handling reads from window.selectedTrade
function parseOffers(Item, packet) {
  return (packet?.trades || []).map((trade, index) => {
    const inputItem1 = Item.fromNotch(trade.inputItem1);
    const hasItem2 = Boolean(trade.inputItem2 && Number(trade.inputItem2.itemCount) > 0);
    const inputItem2 = hasItem2 ? Item.fromNotch(trade.inputItem2) : null;
    const outputItem = Item.fromNotch(trade.outputItem);
    if (!inputItem1 || !outputItem) return null;
    const price = realPrice(trade, inputItem1);
    return {
      index,
      key: tradeKey(inputItem1.name, inputItem2?.name, outputItem.name),
      inputItem1,
      inputItem2,
      hasItem2,
      outputItem,
      realPrice: price,
      price2: inputItem2?.count || 0,
      outputCount: outputItem.count,
      uses: Number(trade.nbTradeUses) || 0,
      maxUses: Number(trade.maximumNbTradeUses) || 0,
      tradeDisabled: Boolean(trade.tradeDisabled),
      // Enchanted books and the like are left out, on either side of the trade:
      // only ordinary stacks are counted and moved
      plain: ![trade.inputItem1, trade.inputItem2, trade.outputItem].some(hasAddedComponents)
    };
  }).filter(Boolean);
}

// How many times the trade can run from the stock in the sources
function usesFromStock(offer, stock) {
  if (offer.tradeDisabled || !offer.plain) return 0;
  const left = offer.maxUses - offer.uses;
  if (left <= 0 || offer.realPrice <= 0) return 0;
  let uses = Math.min(left, Math.floor((stock.get(offer.inputItem1.name) || 0) / offer.realPrice));
  if (offer.hasItem2) uses = Math.min(uses, Math.floor((stock.get(offer.inputItem2.name) || 0) / offer.price2));
  return Math.max(0, uses);
}

function createTrader({
  stateFile = null, log = () => {}, onChange = () => {},
  containerTimeoutMs = CONTAINER_TIMEOUT_MS, merchantTimeoutMs = MERCHANT_TIMEOUT_MS,
  idleIntervalMs = IDLE_INTERVAL_MS, retryDelayMs = RETRY_DELAY_MS, supplyRetryDelayMs = SUPPLY_RETRY_DELAY_MS,
  villagerCooldownMs = VILLAGER_COOLDOWN_MS, settleMs = SETTLE_MS,
  villagerWatchGapMs = VILLAGER_WATCH_GAP_MS, watchBackoffMs = WATCH_BACKOFF_MS, stockPollMs = STOCK_POLL_MS,
  stockLogIntervalMs = STOCK_LOG_INTERVAL_MS, villagerRefreshMs = VILLAGER_REFRESH_MS,
  workPollMs = WORK_POLL_MS, sourceCooldownMs = SOURCE_COOLDOWN_MS, climbTickMs = CLIMB_TICK_MS
} = {}) {
  const saved = loadState();
  // The active farm's setup is kept at the top of the file, as before there
  // were two kinds; the other farm's waits in farms until switched back to
  const active = readFarm(saved);
  const desired = {
    enabled: Boolean(saved.enabled),
    mode: MODES.includes(saved.mode) ? saved.mode : MODE_SINGLE,
    floors: active.floors,
    anchor: active.anchor,
    sources: active.sources,
    output: active.output,
    craftingTable: active.craftingTable,
    tradeChoices: active.tradeChoices,
    priceLimits: active.priceLimits
  };
  const farms = {};
  for (const mode of MODES) {
    if (mode !== desired.mode && saved.farms?.[mode] && typeof saved.farms[mode] === 'object') farms[mode] = saved.farms[mode];
  }
  let totalTrades = Math.max(0, Number(saved.totalTrades) || 0);
  let totalBlocks = Math.max(0, Number(saved.totalBlocks) || 0);
  // A session follows the enabled switch, across reconnects and process restarts.
  let sessionTrades = Math.max(0, Number(saved.sessionTrades) || 0);
  let sessionBlocks = Math.max(0, Number(saved.sessionBlocks) || 0);
  let sessionStartedAt = typeof saved.sessionStartedAt === 'string' && Number.isFinite(Date.parse(saved.sessionStartedAt))
    ? saved.sessionStartedAt : null;
  // What each villager offered when last opened, by UUID; saved, so the bot knows
  // after a restart which items in its inventory belong to the trades
  const merchants = new Map(active.merchants.map(entry => [entry.id, entry]));
  // Every price each trade ever asked for its first input, lowest first, for the
  // site to offer as limits. Never forgotten; a new scan does not touch it
  const priceHistory = {};
  for (const [key, prices] of Object.entries(saved.priceHistory && typeof saved.priceHistory === 'object' ? saved.priceHistory : {})) {
    if (Array.isArray(prices)) prices.forEach(price => notePrice(key, price));
  }
  for (const merchant of merchants.values()) {
    for (const offer of merchant.offers) notePrice(offer.key, offer.price1);
  }
  let containers = active.containers;
  let bot = null;
  let running = false;
  let scanning = false;
  let phase = 'idle';
  let lastErrorMessage = null;
  let outputFull = false;
  let nextCheckAt = null;
  let loopGeneration = 0;
  let loopFinished = Promise.resolve();
  let flushing = Promise.resolve();
  let idleWaiters = [];
  const openingCancels = new Set();
  const villagerRetryAt = new Map();
  // The source chests of the current trip, in the order they were used
  let lastTakenFrom = [];
  // What the bot held before taking resources, to distinguish purchase funds
  // from earnings even when a trip is interrupted.
  let pendingTrip = null;
  let goldOperation = false;
  let goldInventoryBlocked = false;
  // Source emeralds kept for later purchases must not be compacted as earnings.
  let purchaseEmeralds = Math.max(0, Number(saved.purchaseEmeralds) || 0);
  let lastReturnLogAt = -Infinity;
  const quietVillagers = new Set();
  const expensiveSeen = new Map();
  // Off for the connection once a server refused the fast craft
  let dragCraftWorks = true;
  let lastStockLogAt = -Infinity;
  let lastVillagerCheckAt = 0;
  // Worked since they were last read: one more look after work catches a restock
  // from its last minutes
  let workedSinceRead = false;
  // Goes up with every new setup, which ends the wait for restocks
  let settingsVersion = 0;
  // What each villager offered when last opened, as the trades since left it, by
  // UUID, and whether that or the stock in the chests has to be looked at again
  const knownOffers = new Map();
  let checkVillagers = true;
  let checkChests = true;
  // What the source chests held when last opened, by position
  const sourceStock = new Map();
  // Source chests that did not open, by position: why, and when to try again
  const badSources = new Map();

  // Whether it was new
  function notePrice(key, price) {
    if (!Number.isInteger(price) || price < 1) return false;
    const prices = priceHistory[key] || (priceHistory[key] = []);
    if (prices.includes(price)) return false;
    prices.push(price);
    prices.sort((a, b) => a - b);
    return true;
  }

  // A file that cannot be read is kept aside, not overwritten by the next save
  function loadState() {
    if (!stateFile) return {};
    let text;
    try {
      text = fs.readFileSync(stateFile, 'utf8');
    } catch {
      return {};
    }
    try {
      return JSON.parse(text) || {};
    } catch (error) {
      const broken = `${stateFile}.broken`;
      try { fs.copyFileSync(stateFile, broken); } catch {}
      log(`[Trader] The saved state could not be read (${error.message}); it starts empty, the old file is kept as ${path.basename(broken)}.`, 'warn');
      return {};
    }
  }

  // Written next to the file and renamed over it: a crash in the middle of a
  // write leaves the old state, never half of the new one
  function saveState() {
    if (!stateFile) return;
    const text = JSON.stringify({
      ...desired, totalTrades, totalBlocks, sessionTrades, sessionBlocks, sessionStartedAt,
      containers, merchants: [...merchants.values()], priceHistory, farms,
      purchaseEmeralds: pendingTrip?.has(EMERALD) && bot
        ? Math.max(0, carried(bot, EMERALD) - pendingTrip.get(EMERALD)) : purchaseEmeralds
    }, null, 2);
    const temporary = `${stateFile}.tmp`;
    try {
      fs.mkdirSync(path.dirname(stateFile), { recursive: true });
      fs.writeFileSync(temporary, text, 'utf8');
      try {
        fs.renameSync(temporary, stateFile);
      } catch {
        // Windows refuses the rename while another program holds the file open
        fs.writeFileSync(stateFile, text, 'utf8');
        fs.rmSync(temporary, { force: true });
      }
    } catch (error) {
      log(`[Trader] Could not save state: ${error.message}`, 'warn');
    }
  }

  function defaultEnabled(output) {
    return output === EMERALD;
  }

  function isEnabled(key, output) {
    const choice = desired.tradeChoices[key];
    return typeof choice === 'boolean' ? choice : defaultEnabled(output);
  }

  function withinPriceLimit(key, price) {
    const limit = desired.priceLimits[key];
    return !Number.isInteger(limit) || price <= limit;
  }

  function totalStock() {
    const totals = new Map();
    for (const stock of sourceStock.values()) {
      for (const [name, count] of stock) totals.set(name, (totals.get(name) || 0) + count);
    }
    return totals;
  }

  // The villagers in reach now, by UUID; null while the bot is offline and
  // nobody can tell
  function presentIds() {
    if (!bot?.entity) return null;
    return new Set(reachableVillagers(bot).map(villagerId));
  }

  function getStatus() {
    const present = presentIds();
    return {
      enabled: desired.enabled,
      desiredEnabled: desired.enabled,
      running,
      scanning,
      phase,
      mode: desired.mode,
      floors: desired.floors && [...desired.floors],
      // Where the bot stands now, for the site to suggest the floors
      botPosition: feetPosition(),
      anchor: desired.anchor && { ...desired.anchor },
      sources: desired.sources.map(pos => ({ ...pos })),
      output: desired.output && { ...desired.output },
      craftingTable: desired.craftingTable && { ...desired.craftingTable },
      containers: containers.map(entry => ({ ...entry })),
      priceHistory: Object.fromEntries(Object.entries(priceHistory).map(([key, prices]) => [key, [...prices]])),
      villagers: [...merchants.values()].map(merchant => ({
        ...merchant,
        inReach: present ? present.has(merchant.id) : null,
        offers: merchant.offers.map(offer => ({
          ...offer,
          enabled: isEnabled(offer.key, offer.output),
          priceLimit: desired.priceLimits[offer.key] ?? null,
          overLimit: !withinPriceLimit(offer.key, offer.price1)
        }))
      })),
      stock: Object.fromEntries(totalStock()),
      outputFull,
      sourceProblems: desired.sources.filter(pos => badSources.has(positionKey(pos)))
        .map(pos => ({ ...pos, message: badSources.get(positionKey(pos)).message })),
      nextCheckAt,
      sessionTrades,
      sessionBlocks,
      sessionStartedAt,
      totalTrades,
      totalBlocks,
      lastErrorMessage
    };
  }

  function notifyChange() {
    try { Promise.resolve(onChange(getStatus())).catch(() => {}); } catch {}
  }

  function feetPosition(current = bot) {
    const pos = current?.entity?.position;
    return pos ? { x: Math.floor(pos.x), y: Math.floor(pos.y), z: Math.floor(pos.z) } : null;
  }

  function eyePosition(current) {
    return current.entity.position.offset(0, current.entity.eyeHeight || 1.62, 0);
  }

  function floorsActive() {
    return desired.mode === MODE_FLOORS && validFloors(desired.floors);
  }

  // The floor the bot stands on, or null between floors and on a one-spot farm
  function currentFloor(current) {
    if (!floorsActive() || !current?.entity?.position) return null;
    const y = current.entity.position.y;
    return desired.floors.find(floor => Math.abs(y - floor) < ON_FLOOR) ?? null;
  }

  // Where the bot's eye can be: one place on a one-spot farm, one per floor in
  // the column otherwise. Here: only where it is now
  function viewpoints(current, { here = false } = {}) {
    if (here || !floorsActive() || !desired.anchor) return [{ floor: currentFloor(current), eye: eyePosition(current) }];
    const height = current.entity.eyeHeight || 1.62;
    return desired.floors.map(floor => ({
      floor, eye: new Vec3(desired.anchor.x + 0.5, floor + height, desired.anchor.z + 0.5)
    }));
  }

  function nearestViewpoint(current, distanceFrom, options) {
    return viewpoints(current, options)
      .map(view => ({ floor: view.floor, distance: distanceFrom(view.eye) }))
      .sort((a, b) => a.distance - b.distance)[0];
  }

  // The floor a chest is used from: the one the scan found it on, or the nearest
  function blockFloor(current, pos) {
    if (!floorsActive()) return null;
    const scanned = containers.find(entry => samePosition(entry, pos));
    if (desired.floors.includes(scanned?.floor)) return scanned.floor;
    return nearestViewpoint(current, eye => eye.distanceTo(new Vec3(pos.x + 0.5, pos.y + 0.5, pos.z + 0.5))).floor;
  }

  function entityFloor(current, entity) {
    if (!floorsActive()) return null;
    // A villager belongs to the floor under its feet, even when its hitbox
    // can be reached from the other floor.
    return desired.floors.find(floor => Math.abs(entity.position.y - floor) < ON_FLOOR) ?? null;
  }

  // The floor the bot is on comes first; the order is kept otherwise
  function hereFirst(current, list, floorOf) {
    const floor = currentFloor(current);
    if (floor === null) return [...list];
    return list.map((entry, order) => ({ entry, order, away: floorOf(entry) === floor ? 0 : 1 }))
      .sort((a, b) => a.away - b.away || a.order - b.order)
      .map(({ entry }) => entry);
  }

  // The column the bot climbs: scaffolding from the lower floor up to the block
  // it stands on at the upper one
  function assertColumn(current) {
    const low = Math.min(...desired.floors);
    const high = Math.max(...desired.floors);
    const { x, z } = desired.anchor;
    for (let y = low; y < high; y += 1) {
      const block = current.blockAt(new Vec3(x, y, z));
      if (block?.name !== SCAFFOLDING) {
        throw supplyError(`No scaffolding at ${x} ${y} ${z}: the bot goes between the floors through a column of scaffolding at its spot, from Y ${low} to Y ${high - 1}.`);
      }
    }
  }

  function placeBot(current, x, y, z) {
    const position = current.entity.position;
    if (typeof position?.set === 'function') position.set(x, y, z);
    else current.entity.position = new Vec3(x, y, z);
    current.entity.velocity?.set?.(0, 0, 0);
  }

  // Up or down the column to a floor, a game tick at a time: up as when holding
  // jump, down sneaking, as a player does it. mineflayer's physics is off for
  // the climb, as it takes scaffolding for a solid block, and still sends the
  // position every tick. A server that keeps putting the bot back refuses it
  async function goToFloor(context, floor) {
    const { current } = context;
    if (!floorsActive() || floor === null || floor === undefined || currentFloor(current) === floor) return;
    if (!context.active()) throw new Error('Trader stopped.');
    if (!desired.anchor) throw supplyError('Trader has no spot yet: press Scan with the bot in its column.');
    assertColumn(current);
    closeOpenWindow(current);
    const phaseBefore = phase;
    phase = 'climbing';
    notifyChange();
    const x = desired.anchor.x + 0.5;
    const z = desired.anchor.z + 0.5;
    const up = floor > current.entity.position.y;
    const physicsBefore = current.physicsEnabled;
    current.physicsEnabled = false;
    if (!up) current.setControlState?.('sneak', true);
    const ticks = Math.ceil(Math.abs(floor - current.entity.position.y) / Math.min(CLIMB_STEP, DESCENT_MAX)) + 40;
    const deadline = Date.now() + ticks * Math.max(climbTickMs, 1) + 5_000;
    let velocity = 0;
    let pushbacks = 0;
    try {
      while (Math.abs(current.entity.position.y - floor) > 1e-6) {
        if (!context.active()) throw new Error('Trader stopped.');
        if (Date.now() > deadline) throw supplyError(`The bot did not reach the floor at Y ${floor} in time.`);
        const y = current.entity.position.y;
        let step;
        if (up) {
          step = velocity;
          velocity = CLIMB_STEP;
        } else {
          velocity = Math.max(velocity, -DESCENT_MAX);
          step = velocity;
          velocity = (velocity - GRAVITY) * AIR_DRAG;
        }
        const next = up ? Math.min(floor, y + step) : Math.max(floor, y + step);
        placeBot(current, x, next, z);
        current.entity.onGround = next === floor;
        await sleep(climbTickMs);
        if (Math.abs(current.entity.position.y - next) > 0.01) {
          pushbacks += 1;
          velocity = 0;
          if (pushbacks >= CLIMB_PUSHBACKS) {
            throw supplyError(`The server kept putting the bot back while it ${up ? 'climbed' : 'went down'} to the floor at Y ${floor}.`);
          }
        }
      }
      // A moment on the floor before standing up from the sneak
      await sleep(climbTickMs * 2);
    } finally {
      if (!up) current.setControlState?.('sneak', false);
      current.physicsEnabled = physicsBefore ?? true;
      if (phase === 'climbing') phase = phaseBefore;
    }
  }

  // Connection lifecycle: the loop stops with the bot, and an enabled trader
  // comes back on spawn
  function attachBot(nextBot) {
    if (bot === nextBot) return;
    detachBot();
    bot = nextBot || null;
    bot?.on?.('spawn', onBotSpawn);
  }

  function onBotSpawn() {
    if (desired.enabled && !running && bot?.entity) startLoop();
  }

  function detachBot() {
    haltLoop();
    bot?.removeListener?.('spawn', onBotSpawn);
    bot = null;
  }

  function onSpawn(spawnedBot = bot) {
    if (spawnedBot && spawnedBot !== bot) attachBot(spawnedBot);
    if (desired.enabled && !running && bot?.entity) startLoop();
    return getStatus();
  }

  function dispose() {
    saveState();
    detachBot();
  }

  function haltLoop() {
    loopGeneration += 1;
    for (const cancel of openingCancels) cancel();
    if (running) {
      try { if (bot?.currentWindow && !goldOperation && !goldInventoryBlocked && !bot.currentWindow.selectedItem) bot.closeWindow(bot.currentWindow); } catch {}
    }
    running = false;
    nextCheckAt = null;
    wakeIdleWaiters();
    if (!scanning) phase = 'idle';
  }

  function wakeIdleWaiters() {
    const waiters = idleWaiters;
    idleWaiters = [];
    for (const resolve of waiters) resolve();
  }

  function waitIdle(ms) {
    return new Promise(resolve => {
      const timer = setTimeout(done, ms);
      function done() {
        clearTimeout(timer);
        idleWaiters = idleWaiters.filter(entry => entry !== done);
        resolve();
      }
      idleWaiters.push(done);
    });
  }

  // Everything the setup still lacks, in the words the site shows
  function missingSetup() {
    if (desired.mode === MODE_FLOORS && !floorsActive()) return 'Trader needs the Y of both floors first.';
    if (!desired.anchor) return 'Trader has no spot yet: press Scan with the bot in place.';
    if (!desired.sources.length) return 'Trader needs at least one source chest.';
    if (!desired.output) return 'Trader needs an output chest.';
    // A crafting table is optional: without one loose emeralds wait in inventory.
    return null;
  }

  function start() {
    const missing = missingSetup();
    if (missing) throw new Error(missing);
    if (scanning) throw new Error('Trader is still scanning.');
    if (!desired.enabled) {
      sessionTrades = 0;
      sessionBlocks = 0;
      sessionStartedAt = new Date().toISOString();
    }
    desired.enabled = true;
    lastErrorMessage = null;
    outputFull = false;
    saveState();
    if (bot?.entity && !running) startLoop();
    return getStatus();
  }

  // Turned off by hand: the emeralds waiting for a full block and everything
  // else belonging to the trades leave the inventory too. A bot that only went
  // offline keeps them for the next start, and so does one taken over by another
  // module (flush: false), which must not share the open window with it
  function stop({ flush = true } = {}) {
    const current = bot;
    const wasRunning = running;
    desired.enabled = false;
    outputFull = false;
    haltLoop();
    saveState();
    if (wasRunning) log('[Trader] Stopped.');
    if (flush && wasRunning && current?.entity) {
      const generation = loopGeneration;
      const finished = loopFinished;
      flushing = (async () => {
        await finished;
        const context = { current, active: () => generation === loopGeneration && bot === current && Boolean(current.entity) };
        if (!context.active()) return;
        phase = 'flushing';
        notifyChange();
        await flushInventory(context);
      })().catch(error => log(`[Trader] Could not empty the inventory when stopping: ${error.message}`, 'warn'))
        .finally(() => {
          if (generation === loopGeneration) phase = 'idle';
          notifyChange();
        });
    }
    return getStatus();
  }

  // The other farm's setup comes back as it was left, and this one waits for it
  function switchFarm(mode) {
    if (!MODES.includes(mode)) throw new Error('Unknown farm type.');
    if (mode === desired.mode) return;
    if (desired.enabled || running) throw new Error('Stop the Trader before switching the farm.');
    if (scanning) throw new Error('Trader is still scanning.');
    if (phase === 'flushing') throw new Error('Trader is still emptying the inventory.');
    farms[desired.mode] = {
      anchor: desired.anchor, floors: desired.floors, sources: desired.sources, output: desired.output,
      craftingTable: desired.craftingTable, tradeChoices: desired.tradeChoices, priceLimits: desired.priceLimits,
      containers, merchants: [...merchants.values()]
    };
    const next = readFarm(farms[mode]);
    delete farms[mode];
    Object.assign(desired, {
      mode, floors: next.floors, anchor: next.anchor, sources: next.sources, output: next.output,
      craftingTable: next.craftingTable, tradeChoices: next.tradeChoices, priceLimits: next.priceLimits
    });
    containers = next.containers;
    merchants.clear();
    for (const merchant of next.merchants) merchants.set(merchant.id, merchant);
    sourceStock.clear();
    badSources.clear();
    knownOffers.clear();
    villagerRetryAt.clear();
    quietVillagers.clear();
    expensiveSeen.clear();
    lastTakenFrom = [];
    lastErrorMessage = null;
    log(`[Trader] Switched to the ${mode === MODE_FLOORS ? 'two-floor' : 'one-spot'} farm.`);
  }

  // The Ys the bot stands at on each floor. New floors need a new scan
  function setFloors(floors) {
    if (desired.mode !== MODE_FLOORS) throw new Error('Floors are only for the two-floor farm.');
    const next = Array.isArray(floors) ? floors.map(Number) : null;
    if (!next || next.length !== 2 || !next.every(Number.isInteger)) throw new Error('Give the Y of both floors as whole numbers.');
    if (next[0] === next[1]) throw new Error('The two floors need different Ys.');
    if (!validFloors(next)) throw new Error(`The floors can be at most ${MAX_FLOOR_GAP} blocks apart.`);
    if (desired.floors && desired.floors[0] === next[0] && desired.floors[1] === next[1]) return;
    if (desired.enabled || running) throw new Error('Stop the Trader before changing the floors.');
    if (scanning) throw new Error('Trader is still scanning.');
    desired.floors = next;
    desired.anchor = null;
    log(`[Trader] Floors at Y ${next[0]} and Y ${next[1]}; scan from the column next.`);
  }

  function configure({ mode, floors, sources, output, craftingTable, tradeChoices, priceLimits } = {}) {
    if (mode !== undefined) switchFarm(mode);
    if (floors !== undefined) setFloors(floors);
    const nextSources = sources === undefined ? desired.sources : sources;
    const nextOutput = output === undefined ? desired.output : output;
    const nextTable = craftingTable === undefined ? desired.craftingTable : craftingTable;
    if (!Array.isArray(nextSources) || !nextSources.every(validPosition)) throw new Error('Source chests must be block positions.');
    if (nextSources.length > MAX_SOURCES) throw new Error(`Trader takes at most ${MAX_SOURCES} source chests.`);
    if (nextOutput !== null && !validPosition(nextOutput)) throw new Error('The output chest must be a block position.');
    if (nextTable !== null && !validPosition(nextTable)) throw new Error('The crafting table must be a block position.');
    if (nextOutput && nextSources.some(pos => samePosition(pos, nextOutput))) {
      throw new Error('The output chest cannot be a source chest too.');
    }
    desired.sources = nextSources.map(plainPosition);
    desired.output = nextOutput && plainPosition(nextOutput);
    desired.craftingTable = nextTable && plainPosition(nextTable);
    if (tradeChoices && typeof tradeChoices === 'object') {
      for (const [key, value] of Object.entries(tradeChoices)) {
        if (typeof value !== 'boolean') throw new Error('A trade choice must be on or off.');
        desired.tradeChoices[key] = value;
      }
    }
    if (priceLimits && typeof priceLimits === 'object') {
      for (const [key, value] of Object.entries(priceLimits)) {
        if (value !== null && (!Number.isInteger(value) || value < 1)) throw new Error('A price limit must be a whole number above zero.');
        if (value === null) delete desired.priceLimits[key];
        else desired.priceLimits[key] = value;
      }
    }
    for (const key of [...sourceStock.keys()]) {
      if (!desired.sources.some(pos => positionKey(pos) === key)) sourceStock.delete(key);
    }
    badSources.clear();
    saveState();
    settingsVersion += 1;
    checkVillagers = true;
    checkChests = true;
    wakeIdleWaiters();
    return getStatus();
  }

  // The bot's spot, the containers and table in reach, and what the villagers offer
  async function scan() {
    const current = bot;
    if (!current?.entity) throw new Error('Minecraft bot is offline.');
    if (running || desired.enabled) throw new Error('Stop the Trader before scanning.');
    if (scanning) throw new Error('Trader is already scanning.');
    scanning = true;
    phase = 'scanning';
    lastErrorMessage = null;
    notifyChange();
    const generation = loopGeneration;
    const context = { current, active: () => generation === loopGeneration && bot === current && Boolean(current.entity) };
    try {
      await flushing;
      merchants.clear();
      villagerRetryAt.clear();
      if (desired.mode === MODE_FLOORS) {
        await scanFloors(context);
      } else {
        desired.anchor = feetPosition(current);
        containers = await findContainers(context);
        desired.craftingTable = findCraftingTable(current);
        await scanVillagers(context);
      }
      const known = new Set(containers.map(positionKey));
      desired.sources = desired.sources.filter(pos => known.has(positionKey(pos)));
      if (desired.output && !known.has(positionKey(desired.output))) desired.output = null;
      log(`[Trader] Scan: ${containers.length} containers, ${merchants.size} villagers, ${desired.craftingTable ? 'a' : 'no'} crafting table.`);
      saveState();
      return getStatus();
    } finally {
      scanning = false;
      if (phase === 'scanning') phase = 'idle';
      notifyChange();
    }
  }

  // Both floors, the one the bot is nearest first. A chest in reach of both
  // belongs to the first, and the bot ends the scan on the other floor
  async function scanFloors(context) {
    const { current } = context;
    if (!floorsActive()) throw new Error('Enter the Y of both floors first.');
    const feet = feetPosition(current);
    const low = Math.min(...desired.floors);
    const high = Math.max(...desired.floors);
    if (feet.y < low - 1 || feet.y > high + 1) {
      throw new Error(`Put the bot in its scaffolding column on floor 1 (Y ${desired.floors[0]}) or floor 2 (Y ${desired.floors[1]}), then scan.`);
    }
    const y = current.entity.position.y;
    const order = [...desired.floors].sort((a, b) => Math.abs(a - y) - Math.abs(b - y));
    desired.anchor = { x: feet.x, y: order[0], z: feet.z };
    assertColumn(current);
    const seen = new Set();
    const found = [];
    let table = null;
    const height = current.entity.eyeHeight || 1.62;
    for (const [index, floor] of order.entries()) {
      if (!context.active()) break;
      await goToFloor(context, floor);
      phase = 'scanning';
      const later = order.slice(index + 1).map(other => new Vec3(desired.anchor.x + 0.5, other + height, desired.anchor.z + 0.5));
      const here = await findContainers(context, seen, later);
      for (const entry of here) entry.floor = floor;
      found.push(...here);
      table ||= findCraftingTable(current);
      await scanVillagers(context, floor);
      log(`[Trader] Scan: floor ${desired.floors.indexOf(floor) + 1} (Y ${floor}): ${here.length} containers, ${[...merchants.values()].filter(entry => entry.floor === floor).length} villagers.`);
    }
    containers = found;
    desired.craftingTable = table;
  }

  // The villagers in reach from where the bot is, each read once
  async function scanVillagers(context, floor = null) {
    const { current } = context;
    for (const entity of Object.values(current.entities || {})) {
      if (entity?.name !== VILLAGER || !entity.position || merchants.has(villagerId(entity))) continue;
      if (floor !== null && entityFloor(current, entity) !== floor) continue;
      const distance = distanceToEntity(current, entity);
      if (distance > VILLAGER_REACH + 10) continue;
      log(`[Trader] Scan: villager ${villagerId(entity)} at ${distance.toFixed(1)} blocks${distance > VILLAGER_REACH ? ', out of reach' : ''}${floor === null ? '' : ` from Y ${floor}`}.`);
    }
    for (const entity of reachableVillagers(current, { here: true })) {
      if (!context.active()) break;
      if (merchants.has(villagerId(entity))) continue;
      try {
        const { window } = await openMerchant(context, entity, { here: true });
        closeWindow(current, window);
      } catch (error) {
        log(`[Trader] Villager ${villagerId(entity)} did not trade during the scan: ${error.message}`);
        merchants.set(villagerId(entity), { id: villagerId(entity), level: null, offers: [], answered: false, floor });
      }
    }
  }

  function findBlocksInReach(current, names) {
    const ids = names.map(name => current.registry?.blocksByName?.[name]?.id).filter(id => id != null);
    if (!ids.length) return [];
    const eye = eyePosition(current);
    return (current.findBlocks({ matching: ids, maxDistance: Math.ceil(STORAGE_REACH) + 1, count: 64 }) || [])
      .map(pos => ({ pos, distance: eye.distanceTo(pos.offset(0.5, 0.5, 0.5)) }))
      .filter(entry => entry.distance <= STORAGE_REACH)
      .sort((a, b) => a.distance - b.distance)
      .map(entry => current.blockAt(entry.pos))
      .filter(Boolean);
  }

  // The other half of a double chest
  function chestPartner(block) {
    const properties = block.getProperties?.();
    const type = properties?.type;
    if (type !== 'left' && type !== 'right') return null;
    const clockwise = { north: 'east', east: 'south', south: 'west', west: 'north' };
    const counter = { north: 'west', west: 'south', south: 'east', east: 'north' };
    const direction = (type === 'left' ? clockwise : counter)[properties.facing];
    const step = { north: [0, -1], south: [0, 1], west: [-1, 0], east: [1, 0] }[direction];
    return step ? { x: block.position.x + step[0], y: block.position.y, z: block.position.z + step[1] } : null;
  }

  // Each chest once, however many blocks it takes. The block states say which
  // blocks belong together; what the server opens is the proof where they don't:
  // both halves of a double chest open the same 54 slots
  // laterEyes: where the bot will look from next. A chest hidden from here but
  // in reach of one of them is left for it
  async function findContainers(context, seen = new Set(), laterEyes = []) {
    const { current } = context;
    const found = [];
    for (const block of findBlocksInReach(current, [...STORAGE_BLOCKS])) {
      const key = positionKey(block.position);
      if (seen.has(key)) continue;
      const centre = block.position.offset(0.5, 0.5, 0.5);
      if (laterEyes.some(eye => eye.distanceTo(centre) <= STORAGE_REACH)) {
        const hidden = hiddenBy(current, block);
        if (hidden) {
          log(`[Trader] Scan: ${block.name} at ${key} is not visible from Y ${currentFloor(current)} (${hidden}), trying the other floor.`);
          continue;
        }
      }
      seen.add(key);
      const partner = chestPartner(block);
      if (partner) seen.add(positionKey(partner));
      const properties = block.getProperties?.() || {};
      found.push({
        ...plainPosition(block.position), name: block.name, double: Boolean(partner),
        linked: Boolean(partner), state: `${properties.type || '-'}/${properties.facing || '-'}`
      });
    }
    for (const entry of found) {
      if (entry.name === 'barrel' || !context.active()) continue;
      try {
        const window = await openContainer(context, entry, 'A chest', { here: true });
        entry.slots = window.inventoryStart;
        entry.contents = JSON.stringify(window.slots.slice(0, window.inventoryStart).map(item => item && [item.name, item.count]));
        closeWindow(current, window);
      } catch (error) {
        log(`[Trader] Scan: could not open ${entry.name} at ${positionKey(entry)}: ${error.message}`, 'warn');
      }
      log(`[Trader] Scan: ${entry.name} at ${positionKey(entry)}, state ${entry.state}, ${entry.slots ?? '?'} slots.`);
    }
    // In coordinate order, so a row of double chests pairs up from one end
    const unlinked = found.filter(entry => !entry.linked && entry.slots === DOUBLE_CHEST_SLOTS)
      .sort((a, b) => a.x - b.x || a.z - b.z);
    const merged = new Set();
    for (const entry of unlinked) {
      if (merged.has(entry)) continue;
      const half = unlinked.find(other => other !== entry && !merged.has(other)
        && other.name === entry.name && other.y === entry.y
        && Math.abs(other.x - entry.x) + Math.abs(other.z - entry.z) === 1
        && other.contents === entry.contents);
      if (!half) continue;
      merged.add(half);
      merged.add(entry);
      entry.double = true;
      found.splice(found.indexOf(half), 1);
      log(`[Trader] Scan: ${positionKey(entry)} and ${positionKey(half)} are one double chest.`);
    }
    return found.map(({ x, y, z, name, double, slots }) => ({ x, y, z, name, double: double || slots === DOUBLE_CHEST_SLOTS }));
  }

  function findCraftingTable(current) {
    const blocks = findBlocksInReach(current, [TABLE_BLOCK]);
    const block = (floorsActive() && blocks.find(entry => canClick(current, entry))) || blocks[0];
    return block ? plainPosition(block.position) : null;
  }

  // Where to click a block. On two floors the bot looks out of its own column:
  // the scaffolding around its eyes is not in the way
  function aimAt(current, block) {
    const anchor = floorsActive() ? desired.anchor : null;
    const ignore = anchor && (candidate => candidate.name === SCAFFOLDING
      && candidate.position.x === anchor.x && candidate.position.z === anchor.z);
    return containerInteraction(current, block, STORAGE_REACH, { ignore });
  }

  // Why the bot sees no surface of the block from where it stands, or null
  function hiddenBy(current, block) {
    try {
      aimAt(current, block);
      return null;
    } catch (error) {
      return error.message;
    }
  }

  function canClick(current, block) {
    return hiddenBy(current, block) === null;
  }

  function villagerId(entity) {
    return String(entity.uuid || entity.id);
  }

  function distanceToEntity(current, entity, eye = eyePosition(current)) {
    const halfWidth = (entity.width || 0.6) / 2;
    const { x, y, z } = entity.position;
    const height = entity.height || 1.95;
    const clamp = (value, low, high) => Math.min(Math.max(value, low), high);
    return eye.distanceTo(new Vec3(
      clamp(eye.x, x - halfWidth, x + halfWidth),
      clamp(eye.y, y, y + height),
      clamp(eye.z, z - halfWidth, z + halfWidth)
    ));
  }

  // In reach of the bot's spot, or of either floor of its column, nearest
  // first, those on the bot's floor before the others
  function reachableVillagers(current, options) {
    const floor = currentFloor(current);
    return Object.values(current.entities || {})
      .filter(entity => entity?.name === VILLAGER && entity.position)
      .map(entity => {
        const views = viewpoints(current, options);
        const view = floorsActive() ? views.find(view => view.floor !== null && view.floor === entityFloor(current, entity)) : views[0];
        return view ? { entity, floor: view.floor, distance: distanceToEntity(current, entity, view.eye) } : null;
      })
      .filter(entry => entry && entry.distance <= VILLAGER_REACH)
      .sort((a, b) => (a.floor === floor ? 0 : 1) - (b.floor === floor ? 0 : 1) || a.distance - b.distance)
      .map(entry => entry.entity);
  }

  function startLoop() {
    const generation = ++loopGeneration;
    const current = bot;
    running = true;
    // Older state files have no session timestamp. Initialize it once on resume.
    if (!sessionStartedAt) {
      sessionStartedAt = new Date().toISOString();
      saveState();
    }
    dragCraftWorks = true;
    badSources.clear();
    knownOffers.clear();
    checkVillagers = true;
    checkChests = true;
    log('[Trader] Started.');
    loopFinished = loop(generation, current).catch(error => log(`[Trader] Loop crashed: ${error.message}`, 'error'));
  }

  function isCurrent(generation, current) {
    return generation === loopGeneration && running && bot === current && Boolean(current?.entity);
  }

  async function loop(generation, current) {
    const context = { current, active: () => isCurrent(generation, current) };
    await flushing;
    let restockSeen = false;
    let worldReady = typeof current.waitForChunksToLoad !== 'function';
    while (context.active()) {
      try {
        if (!worldReady) {
          phase = 'reading';
          await withTimeout(current.waitForChunksToLoad(), 15_000, 'Trader is waiting for the world to load after reconnecting.');
          if (!context.active()) break;
          if (current.waitForTicks) await current.waitForTicks(2);
          if (!context.active()) break;
          worldReady = true;
        }
        const worked = await runRound(context);
        clearError();
        const fruitless = restockSeen && !worked;
        restockSeen = false;
        if (worked || !context.active()) continue;
        phase = 'waiting';
        nextCheckAt = new Date(Date.now() + idleIntervalMs).toISOString();
        notifyChange();
        if (fruitless) await waitIdle(watchBackoffMs);
        const seen = await watchForRestock(context);
        restockSeen = seen === 'restock' || seen === 'refill';
        // One restocked: the others may have too, so one trip serves them all.
        // Chests just refilled were read, and say nothing about the villagers.
        // Otherwise it is time to see whether the chests were refilled
        if (seen === 'restock') checkVillagers = true;
        else if (seen === false) checkChests = true;
        nextCheckAt = null;
      } catch (error) {
        if (!context.active()) break;
        if (error.code === 'TRADER_INVENTORY_UNSAFE') {
          goldInventoryBlocked = true;
          lastErrorMessage = error.message;
          running = false;
          phase = 'retrying';
          log(`[Trader] ${error.message} Trading paused; inspect the inventory before starting Trader again.`, 'error');
          notifyChange();
          break;
        }
        closeOpenWindow(current);
        const changed = lastErrorMessage !== error.message;
        lastErrorMessage = error.message;
        phase = 'retrying';
        // Once per problem: it may be retried for hours
        if (changed) {
          notifyChange();
          log(`[Trader] ${error.message} Retrying.`, 'warn');
        }
        await waitIdle(error.code === 'TRADER_SUPPLY' ? supplyRetryDelayMs : retryDelayMs);
      }
    }
    if (generation === loopGeneration) running = false;
    saveState();
  }

  function clearError() {
    if (!lastErrorMessage) return;
    log('[Trader] Working again.');
    lastErrorMessage = null;
    notifyChange();
  }

  function assertOnSpot(current) {
    const anchor = desired.anchor;
    const feet = feetPosition(current);
    if (!anchor || !feet) return;
    if (feet.x === anchor.x && feet.z === anchor.z) {
      // Anywhere in its column: the next floor it needs is climbed to from there
      if (floorsActive() && feet.y >= Math.min(...desired.floors) - 1 && feet.y <= Math.max(...desired.floors) + 1) return;
      if (!floorsActive() && Math.abs(feet.y - anchor.y) <= 1) return;
    }
    const spot = floorsActive() ? `column at ${anchor.x} ${anchor.z}` : `spot ${positionKey(anchor)}`;
    throw supplyError(`The bot left its ${spot} and is at ${positionKey(feet)}; it waits there instead of walking.`);
  }

  // One round: tidy up, see what there is, and make every trade that can run
  async function runRound(context) {
    const { current } = context;
    if (goldInventoryBlocked || current.inventory?.selectedItem
      || [1, 2, 3, 4].some(slot => current.inventory?.slots?.[slot])) {
      await safeGold.recoverInventory(current);
      goldInventoryBlocked = false;
    }
    assertOnSpot(current);
    // Settle a trip cut short by a lost connection before planning from leftovers.
    purchaseEmeralds = Math.min(purchaseEmeralds, carried(current, EMERALD));
    await finishPendingTrip(context);
    if (villagerRefreshDue(current)) checkVillagers = true;
    const chestsRead = checkChests;
    if (checkChests) {
      await readSources(context);
      checkChests = false;
    }
    const villagers = reachableVillagers(current);
    if (!villagers.length) throw supplyError('No villager within reach of the bot.');
    if (checkVillagers) {
      const workingAtStart = villagersAreWorking(current);
      for (const entity of villagers) {
        if (!context.active()) return false;
        await surveyVillager(context, entity);
      }
      if (!context.active()) return false;
      checkVillagers = false;
      noteVillagersRead(workingAtStart);
    }
    let plan = planTrades(villagers);
    // Nothing left by what the bot remembers: the one moment the chests are worth
    // reading again, as someone may have filled them
    if (!plan.length && !chestsRead) {
      await readSources(context);
      plan = planTrades(villagers);
    }
    // Off work nobody is asked in turn, so one that never answered would keep its
    // open trades until morning
    if (!plan.length && !villagersMayHaveChanged(current)) {
      for (const entity of villagers) {
        if (!context.active()) return false;
        if (!knownOffers.has(villagerId(entity))) await surveyVillager(context, entity);
      }
      plan = planTrades(villagers);
    }
    await tidyInventory(context);
    if (!context.active()) return false;
    // Past the checks: the site should not show an old problem for a whole round
    clearError();
    // Trades spending emeralds share a trip of their own, so they pay with the
    // emeralds from the sources and never with the ones the selling just earned
    const spendsEmeralds = entry => offerCosts(entry.offer, 1).has(EMERALD);
    const trips = [plan.filter(spendsEmeralds), plan.filter(entry => !spendsEmeralds(entry))]
      .filter(trip => trip.length);
    let worked = false;
    for (const trip of trips) {
      if (!context.active()) return worked;
      if (await makeTrip(context, trip)) worked = true;
      await tidyInventory(context);
    }
    // Not what the bot expected: it looks again before relying on its memory
    if (trips.length && !worked) {
      checkChests = true;
      checkVillagers = true;
    }
    return worked;
  }

  // Says so in the log once per price, not on every look
  function priceAccepted(entity, offer) {
    const seen = `${villagerId(entity)}|${offer.key}`;
    if (withinPriceLimit(offer.key, offer.realPrice)) {
      expensiveSeen.delete(seen);
      return true;
    }
    if (expensiveSeen.get(seen) !== offer.realPrice) {
      expensiveSeen.set(seen, offer.realPrice);
      log(`[Trader] Villager ${villagerId(entity)} asks ${offer.realPrice} for ${offer.key}, above the limit of ${desired.priceLimits[offer.key]}.`);
    }
    return false;
  }

  // Without a clock from the server it counts as working: rather a click too many
  function villagersAreWorking(current) {
    const time = current.time?.timeOfDay;
    if (!Number.isFinite(time)) return true;
    const ofDay = ((time % 24_000) + 24_000) % 24_000;
    return ofDay >= WORK_STARTS_AT && ofDay < WORK_ENDS_AT;
  }

  function villagersMayHaveChanged(current) {
    if (villagersAreWorking(current)) workedSinceRead = true;
    return workedSinceRead;
  }

  // Only a pass begun after work has seen everything: one begun before may have
  // opened a villager that restocked later
  function noteVillagersRead(workingAtStart) {
    lastVillagerCheckAt = Date.now();
    if (!workingAtStart) workedSinceRead = false;
  }

  function villagerRefreshDue(current) {
    return villagersMayHaveChanged(current) && Date.now() - lastVillagerCheckAt >= villagerRefreshMs;
  }

  function planTrades(villagers) {
    const stock = tradeStock();
    const candidates = [];
    for (const entity of villagers) {
      if (Date.now() < (villagerRetryAt.get(villagerId(entity)) || 0)) continue;
      for (const offer of knownOffers.get(villagerId(entity)) || []) {
        if (!isEnabled(offer.key, offer.outputItem.name)) continue;
        if (!priceAccepted(entity, offer)) continue;
        candidates.push({ entity, offer });
      }
    }
    const plan = [];
    for (const { entity, offer } of cheapestFirst(candidates)) {
      const uses = usesFromStock(offer, stock);
      if (!uses) continue;
      for (const [name, count] of offerCosts(offer, uses)) stock.set(name, stock.get(name) - count);
      plan.push({ entity, offer, uses });
    }
    return plan;
  }

  // Where several villagers offer the same trade, the stock goes to the cheapest
  // first. Different trades keep their order: their prices are in different items
  function cheapestFirst(candidates) {
    const groups = new Map();
    for (const candidate of candidates) {
      const group = groups.get(candidate.offer.key) || [];
      group.push(candidate);
      groups.set(candidate.offer.key, group);
    }
    const unitCost = ({ offer }) => offer.realPrice / Math.max(1, offer.outputCount);
    return [...groups.values()].flatMap(group => group
      .map((candidate, order) => ({ candidate, order }))
      .sort((a, b) => unitCost(a.candidate) - unitCost(b.candidate)
        || a.candidate.offer.price2 - b.candidate.offer.price2 || a.order - b.order)
      .map(({ candidate }) => candidate));
  }

  // Opens a villager only to read its offers; null when it is resting or refused
  async function surveyVillager(context, entity) {
    const { current } = context;
    const id = villagerId(entity);
    if (Date.now() < (villagerRetryAt.get(id) || 0)) return null;
    try {
      const { window, offers } = await openMerchant(context, entity);
      closeWindow(current, window);
      villagerRetryAt.delete(id);
      quietVillagers.delete(id);
      return offers;
    } catch (error) {
      if (!context.active()) return null;
      villagerRetryAt.set(id, Date.now() + villagerCooldownMs);
      // A villager sleeps all night: once, not every minute
      if (!quietVillagers.has(id)) {
        quietVillagers.add(id);
        log(`[Trader] Villager ${id} did not open: ${error.message}`);
      }
      return null;
    }
  }

  // Gold supplied as blocks can pay for ingot trades after unpacking.
  function includeGoldIngots(stock) {
    stock.set(GOLD_INGOT, (stock.get(GOLD_INGOT) || 0) + (stock.get(GOLD_BLOCK) || 0) * INGOTS_PER_GOLD_BLOCK);
    return stock;
  }

  // Leftovers remain usable while villagers wait for their next restock.
  // Emeralds earned by selling are kept separate from purchase funds.
  function tradeStock() {
    const stock = totalStock();
    for (const item of bot?.inventory.items() || []) {
      if (item.name !== EMERALD && isPlainItem(item)) stock.set(item.name, (stock.get(item.name) || 0) + item.count);
    }
    stock.set(EMERALD, (stock.get(EMERALD) || 0) + Math.min(purchaseEmeralds, bot ? carried(bot, EMERALD) : 0));
    return includeGoldIngots(stock);
  }

  // Whether any enabled trade could be paid for from what the sources held
  function stockCoversAnOffer() {
    const stock = tradeStock();
    return affordableOffers().some(offer => offer.plain !== false && offer.price1 > 0
      && (stock.get(offer.input1) || 0) >= offer.price1
      && (!offer.input2 || (stock.get(offer.input2) || 0) >= offer.price2));
  }

  // Trades the villagers in reach would still make, but the bot cannot pay for
  function countUnpaidOffers(current) {
    const stock = tradeStock();
    const plenty = { get: () => Infinity };
    return reachableVillagers(current)
      .flatMap(entity => knownOffers.get(villagerId(entity)) || [])
      .filter(offer => isEnabled(offer.key, offer.outputItem.name) && withinPriceLimit(offer.key, offer.realPrice)
        && usesFromStock(offer, plenty) > 0 && usesFromStock(offer, stock) === 0)
      .length;
  }

  function affordableOffers() {
    return enabledOffers({ present: true }).filter(offer => withinPriceLimit(offer.key, offer.price1));
  }

  // Waits by asking the villagers in turn, as each restocks at its own time.
  // 'restock' when one has a trade to make, 'refill' when the chests were filled,
  // 'refresh' when the prices are due to be read again; false when it is time to
  // read the chests again or the setup changed. With nothing to pay with there is
  // nobody to ask for a trade: it is the chests that are watched
  async function watchForRestock(context) {
    const { current } = context;
    const deadline = Date.now() + idleIntervalMs;
    const version = settingsVersion;
    const watching = () => context.active() && version === settingsVersion && Date.now() < deadline;
    const pause = ms => waitIdle(Math.max(0, Math.min(ms, deadline - Date.now())));
    // Between two villagers: a trade still open may only be short of resources
    let chestsReadAt = Date.now();
    const refilled = async () => {
      if (!watching() || Date.now() - chestsReadAt < stockPollMs) return false;
      const unpaid = countUnpaidOffers(current);
      if (!unpaid) return false;
      const waitingPhase = phase;
      await readSources(context);
      chestsReadAt = Date.now();
      phase = waitingPhase;
      notifyChange();
      return context.active() && countUnpaidOffers(current) < unpaid;
    };
    while (watching()) {
      assertOnSpot(current);
      // Known trades the sources cannot pay for. With no trade known, as when every
      // villager was asleep at the start, the villagers still have to be asked
      if (affordableOffers().length && !stockCoversAnOffer()) {
        if (phase !== 'waiting_stock' && Date.now() - lastStockLogAt >= stockLogIntervalMs) {
          lastStockLogAt = Date.now();
          log('[Trader] The source chests hold too little for any trade; waiting for them to be filled.');
        }
        phase = 'waiting_stock';
        notifyChange();
        await pause(stockPollMs);
        if (!watching()) continue;
        await readSources(context);
        if (stockCoversAnOffer()) return 'refill';
        if (villagerRefreshDue(current)) return 'refresh';
        phase = 'waiting_stock';
        continue;
      }
      const hasEnabled = enabledOffers({ present: true }).length > 0;
      if (hasEnabled && !villagersMayHaveChanged(current)) {
        // No restocks now, but trades still open need only the resources
        const unpaid = countUnpaidOffers(current);
        phase = unpaid ? 'waiting_stock' : 'waiting_work';
        notifyChange();
        await pause(unpaid ? stockPollMs : workPollMs);
        if (!unpaid || !watching()) continue;
        await readSources(context);
        if (countUnpaidOffers(current) < unpaid) return 'refill';
        continue;
      }
      // Prices only come down when villagers restock, so they are asked all the same
      phase = hasEnabled && !affordableOffers().length ? 'waiting_price' : 'waiting';
      const villagers = reachableVillagers(current)
        .filter(entity => Date.now() >= (villagerRetryAt.get(villagerId(entity)) || 0));
      if (!villagers.length) {
        await pause(villagerWatchGapMs);
        if (await refilled()) return 'refill';
      }
      const workingAtStart = villagersAreWorking(current);
      for (const entity of villagers) {
        if (!watching()) return false;
        const offers = await surveyVillager(context, entity);
        if (!context.active()) return false;
        const stock = tradeStock();
        const ready = (offers || []).find(offer => isEnabled(offer.key, offer.outputItem.name)
          && priceAccepted(entity, offer) && usesFromStock(offer, stock) > 0);
        if (ready) {
          log(`[Trader] Villager ${villagerId(entity)} has ${ready.key} again.`);
          return 'restock';
        }
        await pause(villagerWatchGapMs);
        if (await refilled()) return 'refill';
      }
      if (villagers.length) noteVillagersRead(workingAtStart);
    }
    return false;
  }

  function offerCosts(offer, uses) {
    const costs = new Map([[offer.inputItem1.name, offer.realPrice * uses]]);
    if (offer.hasItem2) {
      const name = offer.inputItem2.name;
      costs.set(name, (costs.get(name) || 0) + offer.price2 * uses);
    }
    return costs;
  }

  // Items in the inventory that a trade can use
  function carried(current, name) {
    return current.inventory.items()
      .filter(item => item.name === name && isPlainItem(item))
      .reduce((sum, item) => sum + item.count, 0);
  }

  // With present, only the villagers in reach now: one killed or gone stays in
  // the record until the next scan, but must not decide what the bot waits for.
  // Item names come from all of them, so their goods still leave the inventory
  function enabledOffers({ present = false } = {}) {
    const ids = present ? presentIds() : null;
    return [...merchants.values()]
      .filter(merchant => !ids || ids.has(merchant.id))
      .flatMap(merchant => merchant.offers)
      .filter(offer => isEnabled(offer.key, offer.output));
  }

  // What the bot leaves in the output chest. Its own gear is never moved: only
  // names coming out of a trade, or going into one, count as the trader's
  // Loose emeralds stay in the inventory between rounds, including without a table.
  function productNames() {
    return new Set([EMERALD_BLOCK, ...enabledOffers().map(offer => offer.output)
      .filter(name => name !== EMERALD)]);
  }

  function inputNames() {
    const names = new Set(enabledOffers().flatMap(offer => [offer.input1, offer.input2])
      .filter(name => name && name !== EMERALD && !productNames().has(name)));
    if (names.has(GOLD_INGOT) && !productNames().has(GOLD_BLOCK)) names.add(GOLD_BLOCK);
    return names;
  }

  // Keep inputs for later rounds; only compacted emeralds and other products
  // leave the inventory during normal operation.
  async function tidyInventory(context) {
    await craftEmeralds(context);
    await depositProducts(context);
  }

  async function depositProducts(context) {
    const { current } = context;
    const products = productNames();
    const hasProducts = () => current.inventory.items().some(item => products.has(item.name) && isPlainItem(item));
    if (!hasProducts()) {
      setOutputFull(false);
      return;
    }
    phase = 'depositing';
    const window = await openContainer(context, desired.output, 'The output chest');
    try {
      await moveToContainer(context, window, item => products.has(item.name));
      await syncWindowState(current, window);
    } finally {
      closeWindow(current, window);
    }
    if (hasProducts()) {
      setOutputFull(true);
      throw supplyError('The output chest is full; the trades wait for room.');
    }
    setOutputFull(false);
  }

  function setOutputFull(full) {
    if (outputFull === full) return;
    outputFull = full;
    notifyChange();
  }

  // The last step of stop(): nothing that belongs to the trades stays on the bot
  async function flushInventory(context) {
    const { current } = context;
    if (goldInventoryBlocked || current.inventory?.selectedItem || [1, 2, 3, 4].some(slot => current.inventory?.slots?.[slot])) {
      await safeGold.recoverInventory(current);
      goldInventoryBlocked = false;
    }
    // A stop in the middle of a trip spending emeralds: the ones taken to pay go
    // back to the sources, not into the output chest as if earned
    if (desired.sources.length) await finishPendingTrip(context);
    if (purchaseEmeralds > 0 && desired.sources.length) {
      const before = carried(current, EMERALD);
      try {
        await returnToSources(context, new Map([[EMERALD, Math.min(purchaseEmeralds, before)]]));
      } finally {
        purchaseEmeralds = Math.max(0, purchaseEmeralds - (before - carried(current, EMERALD)));
        saveState();
      }
      if (purchaseEmeralds > 0) throw supplyError('The source chests are full; purchase emeralds stayed in the inventory.');
    }
    const inputs = [...inputNames()].filter(name => carried(current, name) > 0);
    if (inputs.length && desired.sources.length) {
      await returnToSources(context, new Map(inputs.map(name => [name, carried(current, name)])));
    }
    if (!desired.output) return;
    // A stop in the middle of a trip finds whole blocks' worth of emeralds. Only
    // fewer than nine should end up in the chest; without a table they all do
    try {
      await craftEmeralds(context);
    } catch (error) {
      log(`[Trader] Could not craft the last emeralds when stopping: ${error.message}`, 'warn');
      closeOpenWindow(current);
    }
    if (!context.active()) return;
    const products = productNames();
    products.add(EMERALD);
    if (!current.inventory.items().some(item => products.has(item.name) && isPlainItem(item))) return;
    const window = await openContainer(context, desired.output, 'The output chest');
    try {
      await moveToContainer(context, window, item => products.has(item.name));
      await syncWindowState(current, window);
    } finally {
      closeWindow(current, window);
    }
  }

  // A stack spread over the grid with one drag, the rest put back, and one
  // shift-click on the result: the way a player does it. The server repeats the
  // craft by itself and stops when there is no room, so nothing lands on the
  // ground. prismarine-windows has no model of a drag, so these clicks are written
  // directly; like mineflayer's own syncWindow they carry an impossible stateId,
  // which makes the server answer with the whole window and the cursor.
  async function craftByDrag(context, table) {
    const { current } = context;
    if (!current.registry.supportFeature?.('stateIdUsed')) return false;
    const { direction, cursor } = aimAt(current, table);
    await current.lookAt(table.position.plus(cursor), true);
    if (current.waitForTicks) await current.waitForTicks(2);
    const window = await waitForContainerWindow(current, table, direction, cursor,
      'The crafting table did not open.', opened => String(opened.type || '').startsWith('minecraft:crafting'));
    const Item = require('prismarine-item')(current.registry);
    const sendDragClick = (slot, mouseButton) => current._client.write('window_click', {
      windowId: window.id,
      stateId: -1,
      slot,
      mouseButton,
      mode: 5,
      changedSlots: [],
      cursorItem: Item.toNotch(window.selectedItem)
    });
    const inventoryCount = name => window.slots.slice(window.inventoryStart, window.inventoryEnd)
      .filter(item => item?.name === name && isPlainItem(item))
      .reduce((sum, item) => sum + item.count, 0);
    const gridEmpty = () => CRAFT_GRID_SLOTS.every(slot => !window.slots[slot]);
    let crafted = false;
    try {
      await syncWindowState(current, window);
      while (context.active() && current.currentWindow === window) {
        const stack = window.slots.slice(window.inventoryStart, window.inventoryEnd)
          .filter(item => item?.name === EMERALD && isPlainItem(item) && item.count >= EMERALDS_PER_BLOCK)
          .sort((a, b) => b.count - a.count)[0];
        if (!stack) break;
        const { slot: stackSlot, count } = stack;
        const blocksBefore = inventoryCount(EMERALD_BLOCK);
        await current.clickWindow(stackSlot, 0, 0);
        sendDragClick(-999, 0);
        for (const slot of CRAFT_GRID_SLOTS) sendDragClick(slot, 1);
        sendDragClick(-999, 2);
        const expected = Math.floor(count / EMERALDS_PER_BLOCK);
        const spread = await waitFor(() => window.slots[CRAFT_RESULT_SLOT]?.name === EMERALD_BLOCK
          && CRAFT_GRID_SLOTS.every(slot => window.slots[slot]?.name === EMERALD), SLOT_READY_TIMEOUT_MS);
        if (!spread) return crafted;
        if (window.selectedItem) await current.clickWindow(stackSlot, 0, 0);
        await withTimeout(current.clickWindow(CRAFT_RESULT_SLOT, 0, 1), CLICK_TIMEOUT_MS, 'The craft click got no answer.')
          .catch(error => log(`[Trader] ${error.message}`, 'warn'));
        if (current._syncWindow) {
          await withTimeout(current._syncWindow(window), CLICK_TIMEOUT_MS, 'The crafting table gave no answer.')
            .catch(error => log(`[Trader] ${error.message}`, 'warn'));
        }
        await waitFor(() => inventoryCount(EMERALD_BLOCK) >= blocksBefore + expected && gridEmpty(), SLOT_READY_TIMEOUT_MS);
        if (inventoryCount(EMERALD_BLOCK) <= blocksBefore) return crafted;
        crafted = true;
        // No room for the rest of the result: it goes back on close, and the
        // products leave the inventory before the next try
        if (!gridEmpty()) break;
      }
      return crafted;
    } finally {
      closeWindow(current, window);
    }
  }

  // Every nine emeralds at the crafting table, as blocks. mineflayer's craft
  // throws a result on the ground when it has no room, so room comes first
  async function craftEmeralds(context) {
    const { current } = context;
    if (!desired.craftingTable) return;
    const earned = () => Math.max(0, carried(current, EMERALD) - purchaseEmeralds);
    while (context.active() && earned() >= EMERALDS_PER_BLOCK) {
      if (!hasRoomForBlock(current)) await depositProducts(context);
      if (!hasRoomForBlock(current)) throw supplyError('No free inventory slot for the emerald blocks.');
      const table = desired.craftingTable && current.blockAt(new Vec3(desired.craftingTable.x, desired.craftingTable.y, desired.craftingTable.z));
      if (table?.name !== TABLE_BLOCK) throw supplyError('The crafting table is not there.');
      const recipe = emeraldBlockRecipe(current, table);
      if (!recipe) throw new Error('No recipe for emerald blocks.');
      const crafts = Math.min(Math.floor(earned() / EMERALDS_PER_BLOCK), MAX_CRAFTS_PER_BATCH);
      await goToFloor(context, blockFloor(current, desired.craftingTable));
      if (!context.active()) return;
      phase = 'crafting';
      closeOpenWindow(current);
      const blocksBefore = carried(current, EMERALD_BLOCK);
      const startedAt = Date.now();
      // Emeralds scattered in small stacks have nothing to spread: only then, or
      // on a server refusing the drag, the slow way is used
      const hasStack = purchaseEmeralds === 0 && current.inventory.items()
        .some(item => item.name === EMERALD && isPlainItem(item) && item.count >= EMERALDS_PER_BLOCK);
      const fast = dragCraftWorks && hasStack && await craftByDrag(context, table);
      if (!context.active()) return;
      if (!fast) {
        if (dragCraftWorks && hasStack) {
          dragCraftWorks = false;
          log('[Trader] The server did not take the fast craft; crafting one block at a time.', 'warn');
        }
        closeOpenWindow(current);
        try {
          await withTimeout(
            current.craft(recipe, crafts, table),
            CRAFT_TIMEOUT_BASE_MS + crafts * CRAFT_TIMEOUT_PER_CRAFT_MS,
            'Crafting emerald blocks took too long.'
          );
        } finally {
          closeOpenWindow(current);
        }
        await sleep(settleMs);
      }
      const made = carried(current, EMERALD_BLOCK) - blocksBefore;
      if (made <= 0) throw new Error('The crafting table gave no emerald blocks.');
      sessionBlocks += made;
      totalBlocks += made;
      saveState();
      log(`[Trader] Crafted ${made} emerald ${made === 1 ? 'block' : 'blocks'} in ${((Date.now() - startedAt) / 1000).toFixed(1)} s.`);
      notifyChange();
    }
  }

  // prismarine-recipe keeps one recipe table for the whole process, and every
  // bot created later swaps in its own registry. A bot on another Minecraft
  // version then leaves recipes with foreign item ids, so the lookup comes up
  // empty: the table is reloaded from this bot's registry and searched again
  function emeraldBlockRecipe(current, table) {
    const blockId = current.registry.itemsByName[EMERALD_BLOCK].id;
    const found = current.recipesFor(blockId, null, 1, table)?.[0];
    if (found) return found;
    const emeraldId = current.registry.itemsByName[EMERALD].id;
    const { Recipe } = require('prismarine-recipe')(current.registry);
    return Recipe.find(blockId, null).find(recipe => (!recipe.requiresTable || table)
      && recipe.delta.some(item => item.id === emeraldId && item.count === -EMERALDS_PER_BLOCK)) || null;
  }

  function hasRoomForBlock(current) {
    if (current.inventory.emptySlotCount() > 0) return true;
    return current.inventory.items().some(item => item.name === EMERALD_BLOCK && item.count < (item.stackSize || 64));
  }

  // Unpack up to one stack per trip, or a smaller batch that fits. Keep room
  // for the planned trade results, including when other inputs stay carried.
  async function prepareGoldIngots(context, needed, reservedSlots) {
    const { current } = context;
    if (carried(current, GOLD_INGOT) + (totalStock().get(GOLD_INGOT) || 0) >= needed) return;
    if (!carried(current, GOLD_BLOCK) && !(totalStock().get(GOLD_BLOCK) > 0)) return;
    const stackSize = current.registry.itemsByName[GOLD_BLOCK].stackSize;
    const ingotStackSize = current.registry.itemsByName[GOLD_INGOT].stackSize;
    const ingotRoom = () => (current.inventory.emptySlotCount() - reservedSlots) * ingotStackSize
      + current.inventory.items().filter(item => item.name === GOLD_INGOT && isPlainItem(item))
        .reduce((sum, item) => sum + ingotStackSize - item.count, 0);
    if (!carried(current, GOLD_BLOCK)) {
      const take = Math.min(stackSize, Math.floor(ingotRoom() / INGOTS_PER_GOLD_BLOCK));
      if (take <= 0 || current.inventory.emptySlotCount() === 0) {
        // Sell carried inputs first; their trades can release crafting space.
        return false;
      }
      await takeFromSources(context, new Map([[GOLD_BLOCK, take]]), { reservedSlots: 0, wholeStacks: false });
    }
    if (!context.active()) return;
    const blocks = carried(current, GOLD_BLOCK);
    let remaining = Math.min(stackSize, blocks, Math.max(0, Math.floor(ingotRoom() / INGOTS_PER_GOLD_BLOCK)));
    // Consuming all carried blocks releases their inventory slots too.
    const blockSlots = current.inventory.items().filter(item => item.name === GOLD_BLOCK && isPlainItem(item)).length;
    if (blocks <= stackSize && blocks * INGOTS_PER_GOLD_BLOCK <= ingotRoom() + blockSlots * ingotStackSize) remaining = blocks;
    if (blocks > 0 && remaining === 0) {
      return false;
    }
    let unpacked = 0;
    while (remaining > 0 && context.active()) {
      phase = 'crafting';
      closeOpenWindow(current);
      let used;
      goldOperation = true;
      try {
        used = await safeGold.unpackGold(current, Math.min(remaining, stackSize), context.active);
      } catch (error) {
        goldInventoryBlocked = true;
        error.code = 'TRADER_INVENTORY_UNSAFE';
        throw error;
      } finally {
        goldOperation = false;
      }
      if (!context.active()) return;
      remaining -= used;
      unpacked += used;
      notifyChange();
    }
    if (unpacked && context.active()) log(`[Trader] Unpacked ${unpacked} gold blocks into ${unpacked * INGOTS_PER_GOLD_BLOCK} gold ingots.`);
  }

  // One visit to the sources for everything in the plan, then the villagers one
  // after another. What did not fit in this trip is for the next round
  async function makeTrip(context, plan) {
    const { current } = context;
    const needed = new Map();
    for (const { offer, uses } of plan) {
      for (const [name, count] of offerCosts(offer, uses)) needed.set(name, (needed.get(name) || 0) + count);
    }
    // Earned emeralds stay out of purchases. Retained purchase funds and other
    // inputs from the last trip go first.
    const before = new Map([...needed.keys()].map(name => [name, name === EMERALD ? Math.max(0, carried(current, EMERALD) - purchaseEmeralds) : 0]));
    pendingTrip = before;
    const usable = name => carried(current, name) - before.get(name);
    let goldBlocked = false;
    if (needed.has(GOLD_INGOT)) {
      before.set(GOLD_BLOCK, 0);
      const outputs = new Map();
      for (const { offer, uses } of plan) {
        const name = offer.outputItem.name;
        outputs.set(name, (outputs.get(name) || 0) + offer.outputCount * uses);
      }
      let resultSlots = 0;
      for (const [name, count] of outputs) {
        const size = current.registry.itemsByName[name]?.stackSize || 64;
        const room = current.inventory.items().filter(item => item.name === name && isPlainItem(item))
          .reduce((sum, item) => sum + size - item.count, 0);
        resultSlots += Math.ceil(Math.max(0, count - room) / size);
      }
      goldBlocked = await prepareGoldIngots(context, needed.get(GOLD_INGOT), Math.max(1, Math.min(RESERVED_FREE_SLOTS, resultSlots))) === false;
      if (!context.active()) return false;
    }
    const stock = totalStock();
    // A gold-block stack may cover only part of a large plan. Missing ingots
    // absent from the sources wait for the next trip, without another chest tour.
    const missing = new Map([...needed].map(([name, count]) => [name, count - usable(name)])
      .filter(([name, count]) => count > 0 && (stock.get(name) || 0) > 0));
    if (missing.size) await takeFromSources(context, missing);
    if (!context.active()) return false;
    if (goldBlocked && !plan.some(({ offer }) => [...offerCosts(offer, 1)].every(([name, cost]) => usable(name) >= cost))) {
      throw supplyError('No inventory space to unpack even one gold block while keeping room for trade results.');
    }
    saveState();
    const inHand = [...needed.keys()].reduce((sum, name) => sum + Math.max(0, usable(name)), 0);
    if (!inHand) {
      pendingTrip = null;
      // With room to spare the chest just no longer held it: what the bot
      // remembered is out of date, which the round after this one corrects
      if (current.inventory.emptySlotCount() > RESERVED_FREE_SLOTS) return false;
      throw supplyError(`No room to take resources: ${current.inventory.emptySlotCount()} free slots, and ${RESERVED_FREE_SLOTS} stay free for the results.`);
    }
    let made = 0;
    for (const { entity, offer, uses } of hereFirst(current, plan, entry => entityFloor(current, entry.entity))) {
      if (!context.active()) break;
      if (Date.now() < (villagerRetryAt.get(villagerId(entity)) || 0)) continue;
      let affordable = uses;
      for (const [name, cost] of offerCosts(offer, 1)) {
        affordable = Math.min(affordable, Math.floor(usable(name) / cost));
      }
      if (affordable > 0) made += await makeTrade(context, entity, offer, affordable);
    }
    await finishPendingTrip(context);
    return made > 0;
  }

  // One trade with what the bot already carries; how many times it ran
  async function makeTrade(context, entity, offer, uses) {
    const { current } = context;
    const outputName = offer.outputItem.name;
    const outputBefore = carried(current, outputName);
    phase = 'trading';
    try {
      await runTrade(context, entity, offer, uses);
    } catch (error) {
      if (!context.active()) throw error;
      // A villager gone or asleep by now is no reason to stop the other trades
      villagerRetryAt.set(villagerId(entity), Date.now() + villagerCooldownMs);
      log(`[Trader] ${offer.key} did not run: ${error.message}`, 'warn');
    }
    const gained = Math.max(0, carried(current, outputName) - outputBefore);
    const made = Math.floor(gained / Math.max(1, offer.outputCount));
    const known = (knownOffers.get(villagerId(entity)) || []).find(entry => entry.key === offer.key);
    if (known) known.uses += made;
    // The site reads the record, which was taken when the window opened, before
    // the trade: it should show the uses as the trade left them
    const shown = merchants.get(villagerId(entity))?.offers.find(entry => entry.key === offer.key);
    if (shown && made > 0) shown.uses = Math.min(shown.maxUses || Infinity, shown.uses + made);
    if (made > 0) {
      sessionTrades += made;
      totalTrades += made;
      saveState();
      notifyChange();
    }
    return made;
  }

  // Keep unused purchase funds along with the other inputs for the next round.
  // Inputs also sold as products still return separately to avoid mixing them.
  async function finishPendingTrip(context) {
    if (!pendingTrip) return;
    if (pendingTrip.has(EMERALD)) {
      purchaseEmeralds = Math.max(0, carried(context.current, EMERALD) - pendingTrip.get(EMERALD));
    }
    const inputs = inputNames();
    await returnTaken(context, new Map([...pendingTrip].filter(([name]) => name !== EMERALD && !inputs.has(name))));
    if (context.active()) {
      pendingTrip = null;
      saveState();
    }
  }

  // Return only inputs which must remain separate from trade products.
  async function returnTaken(context, before) {
    const { current } = context;
    const extra = new Map();
    for (const [name, count] of before) {
      const left = carried(current, name) - count;
      if (left > 0) extra.set(name, left);
    }
    if (extra.size) await returnToSources(context, extra);
  }

  async function runTrade(context, entity, wanted, uses) {
    const { current } = context;
    const { window, offers } = await openMerchant(context, entity);
    try {
      // At the price it asks now, which what the bot remembers may be behind on
      const offer = offers.find(entry => entry.key === wanted.key);
      if (!offer) throw new Error('the villager no longer offers this.');
      // What the bot remembered may have been cheaper: the plan knows better next time
      if (!priceAccepted(entity, offer)) return;
      window.selectedTrade = offer;
      const outputCount = () => window.slots.slice(window.inventoryStart, window.inventoryEnd)
        .filter(item => item?.name === offer.outputItem.name)
        .reduce((sum, item) => sum + item.count, 0);
      const startCount = outputCount();
      const target = Math.min(uses, offer.maxUses - offer.uses) * offer.outputCount;
      while (context.active() && current.currentWindow === window && outputCount() - startCount < target) {
        const beforeClick = outputCount();
        // The server puts what the trade costs into the input slots, a stack at
        // a time, and shows the result in slot 2
        current._client.write('select_trade', { slot: offer.index });
        if (!await waitFor(() => tradeIsReady(window, offer), SLOT_READY_TIMEOUT_MS)) break;
        // Not awaited: mineflayer may wait for a slot update that never comes.
        // The inputs going down is the server's own answer
        const paidBefore = window.slots[0].count;
        clickOutput(current, window);
        const answered = await waitFor(() => !window.slots[0] || window.slots[0].count !== paidBefore, SLOT_READY_TIMEOUT_MS);
        await sleep(Math.min(settleMs, TRADE_SETTLE_MS));
        if (!answered || outputCount() <= beforeClick) break;
      }
      // Unused inputs out of the trade slots first: closing would return them only
      // after the inventory has been counted
      for (const slot of [0, 1]) {
        if (window.slots[slot] && current.currentWindow === window) clickInWindow(current, window, slot);
      }
      await syncWindowState(current, window);
    } finally {
      closeWindow(current, window);
    }
  }

  function tradeIsReady(window, offer) {
    const first = window.slots[0];
    if (first?.name !== offer.inputItem1.name || first.count < offer.realPrice) return false;
    if (offer.hasItem2) {
      const second = window.slots[1];
      if (second?.name !== offer.inputItem2.name || second.count < offer.price2) return false;
    }
    return window.slots[2]?.name === offer.outputItem.name;
  }

  // mineflayer waits for slot updates that may not all come; what counts is what
  // arrives in the inventory
  async function clickInWindow(current, window, slot) {
    try {
      await withTimeout(current.clickWindow(slot, 0, 1), CLICK_TIMEOUT_MS, 'The trade click got no answer.');
    } catch (error) {
      if (current.currentWindow === window) log(`[Trader] ${error.message}`, 'warn');
    }
  }

  function clickOutput(current, window) {
    return clickInWindow(current, window, 2);
  }

  // Asks the server for the whole window. The answer comes after every click sent
  // before it, so the window then is what the server has, one ping later: no
  // guessing how long is long enough. A closed window takes its slots along into
  // the inventory, so closing right after this loses nothing
  async function syncWindowState(current, window) {
    if (current.currentWindow !== window) return;
    if (!current._syncWindow) {
      await sleep(settleMs);
      return;
    }
    await withTimeout(current._syncWindow(window), CLICK_TIMEOUT_MS, 'The server did not report the window.')
      .catch(error => log(`[Trader] ${error.message}`, 'warn'));
  }

  // Opens a villager and notes its offers. A villager can refuse (asleep, busy, a
  // child, no job): mineflayer's openVillager then leaves its packet listener
  // behind, and that listener fails on the next villager's trade list. Both
  // listeners here are removed in every case
  async function openMerchant(context, entity, { here = false } = {}) {
    const { current } = context;
    if (goldInventoryBlocked) throw Object.assign(new Error('Trader inventory needs recovery before opening a villager.'), { code: 'TRADER_INVENTORY_UNSAFE' });
    if (!here) await goToFloor(context, entityFloor(current, entity));
    closeOpenWindow(current);
    let onOpen;
    let onTrades;
    let cancel;
    let window = null;
    let packet = null;
    const opening = new Promise((resolve, reject) => {
      const check = () => {
        if (window && packet && packet.windowId === window.id) resolve();
      };
      onOpen = opened => {
        window = opened;
        check();
      };
      onTrades = trades => {
        packet = trades;
        check();
      };
      cancel = () => reject(new Error('Opening the villager was cancelled.'));
      openingCancels.add(cancel);
      current.on('windowOpen', onOpen);
      current._client.on('trade_list', onTrades);
      Promise.resolve(current.activateEntity(entity)).catch(reject);
    });
    try {
      await withTimeout(opening, merchantTimeoutMs, 'The villager did not answer.');
    } catch (error) {
      if (window && current.currentWindow === window) closeWindow(current, window);
      throw error;
    } finally {
      current.removeListener('windowOpen', onOpen);
      current._client.removeListener('trade_list', onTrades);
      openingCancels.delete(cancel);
    }
    const Item = require('prismarine-item')(current.registry);
    const offers = parseOffers(Item, packet);
    knownOffers.set(villagerId(entity), offers);
    const pricesBefore = (merchants.get(villagerId(entity))?.offers || []).map(offer => offer.price1).join();
    // Not all at once with a save for each: one save if anything was new
    if (offers.map(offer => notePrice(offer.key, offer.realPrice)).some(Boolean)) saveState();
    merchants.set(villagerId(entity), {
      id: villagerId(entity),
      level: Number(packet.villagerLevel) || null,
      answered: true,
      floor: currentFloor(current),
      lastSeenAt: new Date().toISOString(),
      offers: offers.map(offer => ({
        key: offer.key,
        input1: offer.inputItem1.name,
        price1: offer.realPrice,
        input2: offer.inputItem2?.name || null,
        price2: offer.price2,
        output: offer.outputItem.name,
        outputCount: offer.outputCount,
        uses: offer.uses,
        maxUses: offer.maxUses,
        disabled: offer.tradeDisabled,
        plain: offer.plain
      }))
    });
    // A price the site does not show yet: it should not wait for the next update
    if (offers.map(offer => offer.realPrice).join() !== pricesBefore) notifyChange();
    return { window, offers };
  }

  // The source chests to use now. With all of them failing, all are tried again
  function usableSources() {
    const usable = desired.sources.filter(pos => !(Date.now() < badSources.get(positionKey(pos))?.retryAt));
    return usable.length ? usable : desired.sources;
  }

  // null for a chest that is gone or does not open, so that the others still
  // serve; throws only when none of them works
  async function openSource(context, pos) {
    const key = positionKey(pos);
    try {
      const window = await openContainer(context, pos, 'A source chest');
      if (badSources.delete(key)) {
        log(`[Trader] The source chest at ${key} works again.`);
        notifyChange();
      }
      return window;
    } catch (error) {
      if (!context.active() || error.code !== 'TRADER_SUPPLY') throw error;
      // Off its spot nothing opens, which says nothing about the chest
      assertOnSpot(context.current);
      const known = badSources.has(key);
      badSources.set(key, { message: error.message, retryAt: Date.now() + sourceCooldownMs });
      // What it held cannot be counted on
      sourceStock.delete(key);
      if (desired.sources.every(source => badSources.has(positionKey(source)))) throw error;
      if (!known) {
        log(`[Trader] ${error.message} Going on with the other source chests.`, 'warn');
        notifyChange();
      }
      return null;
    }
  }

  async function readSources(context) {
    const { current } = context;
    phase = 'reading';
    for (const pos of hereFirst(current, usableSources(), source => blockFloor(current, source))) {
      if (!context.active()) return;
      const window = await openSource(context, pos);
      if (!window) continue;
      try {
        noteStock(pos, window);
      } finally {
        closeWindow(current, window);
      }
    }
    notifyChange();
  }

  function noteStock(pos, window) {
    const stock = new Map();
    for (const item of window.slots.slice(0, window.inventoryStart)) {
      if (item && isPlainItem(item)) stock.set(item.name, (stock.get(item.name) || 0) + item.count);
    }
    sourceStock.set(positionKey(pos), stock);
  }

  // How much of what is still needed a chest holds
  function usefulIn(pos, left) {
    const stock = sourceStock.get(positionKey(pos));
    if (!stock) return 0;
    let useful = 0;
    for (const [name, count] of left) if (count > 0) useful += Math.min(count, stock.get(name) || 0);
    return useful;
  }

  // How much a chest holds of the items still needed, however much is needed:
  // the fullest chest is emptied first, not just one that holds enough
  function heldIn(pos, left) {
    const stock = sourceStock.get(positionKey(pos));
    if (!stock) return 0;
    let held = 0;
    for (const [name, count] of left) if (count > 0) held += stock.get(name) || 0;
    return held;
  }

  // Whole stacks, the chest holding the most of what is needed first, then the
  // next fullest, until enough is taken, the trip is full, or only the reserved
  // slots are free. With more than one source they are looked into first, as
  // hoppers may have filled them since
  async function takeFromSources(context, needed, { reservedSlots = RESERVED_FREE_SLOTS, wholeStacks = true } = {}) {
    const { current } = context;
    const left = new Map(needed);
    let stacks = 0;
    lastTakenFrom = [];
    if (desired.sources.length > 1) await readSources(context);
    phase = 'restocking';
    const visited = new Set();
    const hereRank = source => (floorsActive() && blockFloor(current, source) !== currentFloor(current) ? 1 : 0);
    while (context.active() && stacks < MAX_STACKS_PER_TRIP && [...left.values()].some(count => count > 0)) {
      // Ties go to the floor the bot is on, then keep the order of the setup
      const pos = desired.sources
        .filter(source => !visited.has(source) && usefulIn(source, left) > 0)
        .sort((a, b) => heldIn(b, left) - heldIn(a, left) || hereRank(a) - hereRank(b))[0];
      if (!pos) break;
      visited.add(pos);
      const window = await openSource(context, pos);
      if (!window) continue;
      try {
        for (const stack of window.slots.slice(0, window.inventoryStart)) {
          if (!stack || !isPlainItem(stack) || !(left.get(stack.name) > 0)) continue;
          if (stacks >= MAX_STACKS_PER_TRIP || freeSlots(window) <= reservedSlots) break;
          const count = wholeStacks ? stack.count : Math.min(stack.count, left.get(stack.name));
          let moved = false;
          if (!wholeStacks) {
            const target = window.slots.findIndex((item, slot) => slot >= window.inventoryStart && slot < window.inventoryEnd
              && (!item || (isPlainItem(item) && item.type === stack.type && item.count + count <= item.stackSize)));
            if (target < 0) break;
            goldOperation = true;
            try {
              await safeGold.moveItems(current, window, stack.slot, target, count, context.active);
              moved = true;
            } catch (error) {
              goldInventoryBlocked = true;
              error.code = 'TRADER_INVENTORY_UNSAFE';
              throw error;
            } finally { goldOperation = false; }
          } else moved = await shiftClick(context, window, stack.slot);
          if (moved) {
            left.set(stack.name, left.get(stack.name) - count);
            stacks += 1;
            if (!lastTakenFrom.includes(pos)) lastTakenFrom.push(pos);
          }
        }
        await syncWindowState(current, window);
        noteStock(pos, window);
      } finally {
        closeWindow(current, window);
      }
    }
  }

  function freeSlots(window) {
    return window.slots.slice(window.inventoryStart, window.inventoryEnd).filter(item => !item).length;
  }

  async function returnToSources(context, amounts) {
    const { current } = context;
    const carriedBefore = new Map([...amounts.keys()].map(name => [name, carried(current, name)]));
    // From the inventory, between two chests: a stack that only partly fitted
    // must still be offered to the next chest
    const remaining = () => new Map([...amounts]
      .map(([name, amount]) => [name, amount - (carriedBefore.get(name) - carried(current, name))])
      .filter(([, count]) => count > 0));
    phase = 'returning';
    // Back where it came from, the chest used last first, and nothing moves from
    // one chest to another. By position: a new setup brings new objects
    const taken = lastTakenFrom.map(positionKey).reverse();
    const order = [
      ...taken.map(key => desired.sources.find(pos => positionKey(pos) === key)).filter(Boolean),
      ...desired.sources.filter(pos => !taken.includes(positionKey(pos)))
    ];
    lastTakenFrom = [];
    const usable = usableSources();
    for (const pos of order) {
      const left = remaining();
      if (!left.size) break;
      if (!usable.includes(pos)) continue;
      const window = await openSource(context, pos);
      if (!window) continue;
      try {
        await moveToContainer(context, window, item => left.get(item.name) > 0, moved => {
          left.set(moved.name, left.get(moved.name) - moved.count);
        }, item => left.get(item.name) || 0);
        await syncWindowState(current, window);
        noteStock(pos, window);
      } finally {
        closeWindow(current, window);
      }
    }
    if (!context.active()) return;
    // What stays is used by a later trip or tried again; the log says so, at
    // most every few minutes
    const unreturned = [...remaining()];
    if (unreturned.length && Date.now() - lastReturnLogAt >= stockLogIntervalMs) {
      lastReturnLogAt = Date.now();
      log(`[Trader] The source chests are full or do not open: ${unreturned.map(([name, count]) => `${count} ${name}`).join(', ')} stayed in the inventory.`, 'warn');
    }
  }

  async function moveToContainer(context, window, wanted, onMoved = () => {}, maxCount = item => item.count) {
    const stacks = window.slots.slice(window.inventoryStart, window.inventoryEnd)
      .filter(item => item && isPlainItem(item));
    for (const stack of stacks) {
      if (!wanted(stack)) continue;
      const { name, count } = stack;
      const amount = Math.min(count, maxCount(stack));
      if (amount <= 0) continue;
      if (amount < count) {
        if (!context.active() || context.current.currentWindow !== window) throw new Error('The container closed while moving items.');
        const room = window.slots.slice(0, window.inventoryStart).reduce((sum, item) => sum
          + (!item ? stack.stackSize : item.type === stack.type && isPlainItem(item) ? Math.max(0, stack.stackSize - item.count) : 0), 0);
        if (!room) continue;
        await withTimeout(context.current.transfer({ window, itemType: stack.type, metadata: stack.metadata ?? null,
          count: Math.min(amount, room), sourceStart: stack.slot, sourceEnd: stack.slot + 1,
          destStart: 0, destEnd: window.inventoryStart }), CRAFT_TIMEOUT_BASE_MS + amount * CLICK_TIMEOUT_MS,
        'Returning the leftover items took too long.');
      } else {
        await shiftClick(context, window, stack.slot);
      }
      const after = window.slots[stack.slot];
      const moved = count - (after?.type === stack.type ? after.count : 0);
      if (moved > 0) onMoved({ name, count: moved });
    }
  }

  async function shiftClick(context, window, slot) {
    const { current } = context;
    // After the window closed, the same slot number means something else
    if (!context.active() || current.currentWindow !== window) throw new Error('The container closed while moving items.');
    const before = window.slots[slot];
    if (!before) return false;
    await current.clickWindow(slot, 0, 1);
    return waitFor(() => {
      const after = window.slots[slot];
      return !after || after.type !== before.type || after.count < before.count;
    }, SLOT_READY_TIMEOUT_MS);
  }

  async function waitFor(check, timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (check()) return true;
      await sleep(25);
    }
    return check();
  }

  function closeWindow(current, window) {
    if (window?.selectedItem || goldInventoryBlocked) return;
    try { if (window && current.currentWindow === window) current.closeWindow(window); } catch {}
  }

  function closeOpenWindow(current) {
    try { if (current.currentWindow) current.closeWindow(current.currentWindow); } catch {}
  }

  async function openContainer(context, pos, label, { here = false } = {}) {
    const { current } = context;
    if (goldInventoryBlocked) throw Object.assign(new Error('Trader inventory needs recovery before opening a container.'), { code: 'TRADER_INVENTORY_UNSAFE' });
    if (!context.active()) throw new Error('Trader stopped.');
    if (!pos) throw supplyError(`${label} is not set.`);
    const preferred = here ? currentFloor(current) : blockFloor(current, pos);
    const floors = !here && floorsActive()
      ? [preferred, ...desired.floors.filter(floor => floor !== preferred)] : [preferred];
    let lastError;
    for (const floor of floors) {
      if (!here) await goToFloor(context, floor);
      // A saved floor is a hint. After reconnecting the server may refuse an
      // otherwise visible click from it; try the other floor before giving up.
      for (let attempt = 0; attempt < 2; attempt += 1) {
        if (!context.active()) throw new Error('Trader stopped.');
        closeOpenWindow(current);
        current.setControlState?.('sneak', false);
        if (current.waitForTicks) await current.waitForTicks(2);
        if (!context.active()) throw new Error('Trader stopped.');
        const block = current.blockAt(new Vec3(pos.x, pos.y, pos.z));
        if (!block || !STORAGE_BLOCKS.has(block.name)) {
          throw supplyError(`${label} at ${positionKey(pos)} is not there.`);
        }
        let interaction;
        try {
          interaction = aimAt(current, block);
        } catch (error) {
          lastError = error;
          break;
        }
        const { direction, cursor } = interaction;
        await current.lookAt(block.position.plus(cursor), true);
        if (current.waitForTicks) await current.waitForTicks(2);
        if (!context.active()) throw new Error('Trader stopped.');
        try {
          const window = await waitForContainerWindow(current, block, direction, cursor, `${label} at ${positionKey(pos)} did not open.`);
          if (!context.active()) {
            closeWindow(current, window);
            throw new Error('Trader stopped.');
          }
          // Persist a new floor only after the server actually opens the chest.
          const scanned = !here && containers.find(entry => samePosition(entry, pos));
          if (scanned && floorsActive() && scanned.floor !== floor) {
            scanned.floor = floor;
            saveState();
            log(`[Trader] ${label} at ${positionKey(pos)} is used from Y ${floor} now.`);
          }
          await syncWindowState(current, window);
          return window;
        } catch (error) {
          if (!context.active()) throw error;
          lastError = error;
        }
      }
    }
    throw supplyError(`${lastError.message} Bot feet at ${positionKey(feetPosition(current))}.`);
  }

  async function waitForContainerWindow(current, block, direction, cursor, message,
    isExpected = opened => String(opened.type || '').startsWith('minecraft:generic')) {
    let onOpen;
    let cancel;
    let cancelled = false;
    const opening = new Promise((resolve, reject) => {
      onOpen = window => {
        // A villager that answers late must not pass for the chest
        if (isExpected(window)) {
          resolve(window);
        } else {
          closeWindow(current, window);
        }
      };
      cancel = () => {
        cancelled = true;
        reject(new Error('Opening the container was cancelled.'));
      };
      openingCancels.add(cancel);
      current.on('windowOpen', onOpen);
      Promise.resolve().then(() => {
        if (cancelled) return;
        if (sendContainerClick(current, block, direction, cursor)) return;
        return current.activateBlock(block, direction, cursor);
      }).catch(reject);
    });
    try {
      return await withTimeout(opening, containerTimeoutMs, message);
    } finally {
      current.removeListener('windowOpen', onOpen);
      openingCancels.delete(cancel);
    }
  }

  return {
    attachBot,
    detachBot,
    onSpawn,
    scan,
    configure,
    start,
    stop,
    dispose,
    getStatus
  };
}

module.exports = {
  createTrader,
  parseOffers,
  usesFromStock,
  tradeKey
};
