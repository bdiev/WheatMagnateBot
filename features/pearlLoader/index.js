'use strict';

const { pathfinder, Movements } = require('mineflayer-pathfinder');
const { Goal, GoalCompositeAll, GoalInvert, GoalNear } = require('mineflayer-pathfinder').goals;
const { Vec3 } = require('vec3');
const { nextInteractionSequence } = require('../obsidianFarm/interaction-sequence');
const {
  PEARL_COMMAND_WORDS, PEARL_KEYWORD_PATTERN, normalizePearlKeyword, pearlKeywordProblem, playerPearlHatches, readPearlHatch: readHatch
} = require('../../site/pearl-bases');

const PEARL_LOADER_ROLE = 'pearl_loader';
// Player commands (see handlePrimaryWhisper): "load"; "check" only looks
// whether the pearl is in its stasis chamber; "pearl" is answered from the
// last chamber scan when there is a recent one, else as "check".
// Chambers this close to the loader are looked at while it is in game; pearl
// entities farther away may not be sent by the server, so they are left alone
const CHAMBER_SCAN_RADIUS = 32;
// A scan older than this no longer answers "pearl"; the loader goes to look
const CHAMBER_SCAN_MAX_AGE_MS = 24 * 60 * 60_000;
// After the teleport the loader waits this long for the player's new pearl
const NEW_PEARL_TIMEOUT_MS = 3 * 60_000;
const CANCEL_COMMAND = /^cancel$/i;
// Players waiting while the loader serves someone else: how many, and how long a place is held
const MAX_QUEUE_LENGTH = 20;
const QUEUE_TIMEOUT_MS = 15 * 60_000;
// Stages a request can still be called off in: the trapdoor has not been touched yet
const CANCELLABLE_STAGES = Object.freeze(['lookup', 'connecting', 'navigating', 'checking_pearl', 'aiming', 'awaiting_yes']);
const READY_CONFIRMATIONS = Object.freeze([
  'yes', 'y', 'ye', 'yea', 'yeah', 'yeh', 'yah', 'ya', 'yep', 'yup', 'yas', 'yessir', 'yes sir',
  'yes please', 'yeah sure', 'yep sure', 'ok', 'okay', 'okey', 'k', 'kk', 'ok go', 'sure', 'sure thing',
  'of course', 'ofc', 'absolutely', 'definitely', 'certainly', 'affirmative', 'alright', 'all right',
  'aight', 'ready', 'rdy', 'im ready', 'i am ready', 'ready now', 'go', 'go go', 'go ahead', 'lets go',
  'do it', 'lets do it', 'send it', 'sounds good', 'bet', 'fine', 'cool', 'roger', 'roger that',
  'confirm', 'confirmed', 'please', 'pls', 'plz',
  'да', 'ага', 'угу', 'ок', 'окей', 'го', 'гоу', 'давай', 'да давай', 'погнали', 'готов', 'готова',
  'конечно', 'так', 'так точно', 'поехали'
]);
const PEARL_SEARCH_RADIUS = 2;
const READY_TIMEOUT_MS = 2 * 60_000;
// The player is asked once more this long before the loader gives up waiting
const READY_REMINDER_MS = 30_000;
// Fewer timed requests than this say too little about the usual wait
const MIN_READY_SAMPLES = 3;
const MAX_TIMELINE_ENTRIES = 100;
const PEARL_RELOAD_REMINDERS = Object.freeze([
  'Remember to throw a new ender pearl.',
  "Safe travels! Don't forget to throw a fresh pearl for next time.",
  "Pearl delivered! Toss a new one in so it's ready when you need it.",
  'Welcome back! A new pearl in the chamber keeps your way home open.',
  'All done! Please throw a new pearl so I can bring you back again.',
  'Have a great trip! Leave a fresh pearl behind for your future self.',
  "Teleport complete :) Throw in a new pearl whenever you're ready.",
  "Glad to help! Just drop a new pearl in and you're all set for next time.",
  'Hope you land somewhere nice! Remember to reload your pearl.',
  'Your pearl did its job! Give it a successor - throw a new one in.',
  'Enjoy your adventure! A new pearl now saves a long walk later.',
  "Always happy to pull you through! Don't forget a replacement pearl.",
  'Stay safe out there! Keep a fresh pearl waiting for you here.',
  "Whoosh! You're through. Throw a new pearl so the next trip is just as easy.",
  'Nice to see you! Please refill your pearl before you head off.',
  'One pearl used, one to go - toss a new one in when you can.',
  'Good luck on your journey! Your stasis chamber misses its pearl already.'
]);
const READY_PROMPTS = Object.freeze([
  "Type \"/r yes\" when you're ready.",
  "I'm at your pearl! Reply \"/r yes\" when you're ready to go.",
  "Your pearl is ready to load. Send \"/r yes\" whenever you are.",
  "All set on my side! Type \"/r yes\" and I'll pull you through.",
  "Standing by at your stasis chamber. Just \"/r yes\" when ready.",
  "Ready when you are! Reply \"/r ok\" to teleport.",
  "Hey there! Say \"/r go\" once you're ready to be pulled.",
  "Found your pearl. Type \"/r yes\" to start the teleport.",
  "Everything looks good here. \"/r ready\" whenever you want to come over.",
  "Waiting at your pearl. Answer \"/r yes\" (or ok, sure, go) to teleport.",
  "Hi! Your ride is ready - just \"/r yep\" when you are.",
  "Pearl located and ready. Reply \"/r sure\" and I'll open the trapdoor."
]);
const FACE_DIRECTIONS = [
  new Vec3(0, -1, 0), new Vec3(0, 1, 0),
  new Vec3(0, 0, -1), new Vec3(0, 0, 1),
  new Vec3(-1, 0, 0), new Vec3(1, 0, 0)
];

function cleanWhisperText(value) {
  return String(value || '')
    .replace(/\u00a7[0-9a-fk-or]/gi, '')
    .replace(/[\u0000-\u0008\u000B-\u000C\u000E-\u001F\u007F]/g, '')
    .trim();
}

function isTrapdoor(block) {
  return Boolean(block?.name && /(?:^|_)trapdoor$/i.test(block.name));
}

function trapdoorIsOpen(block) {
  const properties = typeof block?.getProperties === 'function' ? block.getProperties() : null;
  return properties?.open === true || properties?.open === 'true';
}

function trapdoorInteraction(block, bot) {
  const properties = typeof block?.getProperties === 'function' ? block.getProperties() : {};
  const open = properties?.open === true || properties?.open === 'true';
  const facing = String(properties?.facing || '').toLowerCase();
  const half = String(properties?.half || 'bottom').toLowerCase();
  const cursor = new Vec3(0.5, 0.5, 0.5);
  let direction = new Vec3(0, half === 'top' ? -1 : 1, 0);

  if (!open) {
    cursor.y = half === 'top' ? 13 / 16 : 3 / 16;
    return { direction, cursor, properties:{ open, facing, half } };
  }

  // An open trapdoor is a vertical 3/16-wide slab. Mineflayer otherwise
  // clicks the top face at the centre of a full cube, which is not a point on
  // that slab and is commonly rejected by servers with interaction checks.
  const eye = bot?.entity?.position?.offset?.(0, bot.entity.eyeHeight || 1.62, 0);
  if (facing === 'north' || facing === 'south') {
    const min = facing === 'north' ? 13 / 16 : 0;
    const max = facing === 'north' ? 1 : 3 / 16;
    const slabCenter = (min + max) / 2;
    const useNorthFace = eye ? eye.z < block.position.z + slabCenter : facing === 'north';
    direction = new Vec3(0, 0, useNorthFace ? -1 : 1);
    cursor.z = useNorthFace ? min : max;
  } else if (facing === 'west' || facing === 'east') {
    const min = facing === 'west' ? 13 / 16 : 0;
    const max = facing === 'west' ? 1 : 3 / 16;
    const slabCenter = (min + max) / 2;
    const useWestFace = eye ? eye.x < block.position.x + slabCenter : facing === 'west';
    direction = new Vec3(useWestFace ? -1 : 1, 0, 0);
    cursor.x = useWestFace ? min : max;
  }

  return { direction, cursor, properties:{ open, facing, half } };
}

class GoalLookAtTrapdoor extends Goal {
  constructor(block, world, { reach = 4.5, entityHeight = 1.62 } = {}) {
    super();
    this.block = block;
    this.world = world;
    this.reach = reach;
    this.entityHeight = entityHeight;
  }

  heuristic(node) {
    const dx = Math.abs(node.x - this.block.position.x);
    const dy = node.y - this.block.position.y;
    const dz = Math.abs(node.z - this.block.position.z);
    return Math.abs(dx - dz) + Math.min(dx, dz) * Math.SQRT2 + Math.abs(dy);
  }

  isEnd(node) {
    if (!this.world || typeof this.world.raycast !== 'function') return false;
    // Pathfinder nodes are block coordinates; the player stands at the
    // horizontal centre of that block. Aim at the real 3/16 trapdoor slab,
    // not at the empty centre of its containing block.
    const feet = new Vec3(node.x + 0.5, node.y, node.z + 0.5);
    const eye = feet.offset(0, this.entityHeight, 0);
    const interaction = trapdoorInteraction(this.block, {
      entity:{ position:feet,eyeHeight:this.entityHeight }
    });
    const delta = this.block.position.plus(interaction.cursor).minus(eye);
    const distance = delta.norm();
    if (!Number.isFinite(distance) || distance <= 0 || distance > this.reach) return false;
    const hit = this.world.raycast(eye, delta.normalize(), distance + 0.01);
    return Boolean(hit?.position?.equals?.(this.block.position));
  }
}

function vectorToDirection(direction) {
  if (direction.y < 0) return 0;
  if (direction.y > 0) return 1;
  if (direction.z < 0) return 2;
  if (direction.z > 0) return 3;
  if (direction.x < 0) return 4;
  if (direction.x > 0) return 5;
  throw new Error(`Invalid block interaction direction: ${direction}`);
}

function sendBlockInteraction(bot, block, direction, cursor) {
  if (typeof bot?._client?.write !== 'function' || typeof bot?.supportFeature !== 'function') return false;
  const directionNumber = vectorToDirection(direction);
  const base = { location:block.position,direction:directionNumber };

  if (bot.supportFeature('blockPlaceHasHeldItem')) {
    const Item = require('prismarine-item')(bot.registry);
    bot._client.write('block_place', {
      ...base,
      heldItem:Item.toNotch(bot.heldItem),
      cursorX:cursor.x * 16,
      cursorY:cursor.y * 16,
      cursorZ:cursor.z * 16
    });
  } else if (bot.supportFeature('blockPlaceHasHandAndIntCursor')) {
    bot._client.write('block_place', {
      ...base,hand:0,cursorX:cursor.x * 16,cursorY:cursor.y * 16,cursorZ:cursor.z * 16
    });
  } else if (bot.supportFeature('blockPlaceHasHandAndFloatCursor')) {
    bot._client.write('block_place', {
      ...base,hand:0,cursorX:cursor.x,cursorY:cursor.y,cursorZ:cursor.z
    });
  } else if (bot.supportFeature('blockPlaceHasInsideBlock')) {
    bot._client.write('block_place', {
      ...base,hand:0,cursorX:cursor.x,cursorY:cursor.y,cursorZ:cursor.z,
      insideBlock:false,sequence:nextInteractionSequence(bot),worldBorderHit:false
    });
  } else {
    return false;
  }
  bot.swingArm?.();
  return true;
}

function isEnderPearlEntity(entity) {
  const name = String(entity?.name || '').toLowerCase().replace(/^minecraft:/, '');
  const displayName = String(entity?.displayName || '').toLowerCase();
  return name === 'ender_pearl' || displayName === 'thrown ender pearl';
}

function hasEnderPearlNear(bot, hatch, radius = PEARL_SEARCH_RADIUS) {
  const center = new Vec3(hatch.x + 0.5, hatch.y + 0.5, hatch.z + 0.5);
  return Object.values(bot?.entities || {}).some(entity =>
    isEnderPearlEntity(entity) &&
    entity?.position &&
    center.distanceTo(entity.position) <= radius
  );
}

function timeoutError(message, statusCode = 504) {
  return Object.assign(new Error(message), { statusCode });
}

function createVariedPicker(messages) {
  let last = null;
  return function pick(random = Math.random) {
    const choices = messages.filter(message => message !== last);
    const index = Math.min(choices.length - 1, Math.max(0, Math.floor(random() * choices.length)));
    last = choices[index];
    return last;
  };
}

const pickPearlReloadReminder = createVariedPicker(PEARL_RELOAD_REMINDERS);
const pickReadyPrompt = createVariedPicker(READY_PROMPTS);

// Lowercases, drops apostrophes, turns punctuation and emoji into spaces and
// collapses stretched letters, so "Yesss!!", "let's go" and "OK :)" all match.
function normalizeConfirmation(value) {
  return cleanWhisperText(value).toLowerCase()
    .replace(/['\u2019`]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/(\p{L})\1+/gu, '$1');
}

const NORMALIZED_READY_CONFIRMATIONS = new Set(READY_CONFIRMATIONS.map(normalizeConfirmation));

function isReadyConfirmation(message) {
  const text = cleanWhisperText(message);
  if (/^\++$/.test(text)) return true;
  return NORMALIZED_READY_CONFIRMATIONS.has(normalizeConfirmation(text));
}

function sendPrivateWhisper(bot, username, message) {
  const safeUsername = String(username || '').trim();
  const safeMessage = String(message || '').replace(/[\r\n]+/g, ' ').trim();
  if (!/^[A-Za-z0-9_]{1,16}$/.test(safeUsername)) throw new Error('Invalid whisper recipient.');
  if (!safeMessage) throw new Error('Whisper message is empty.');
  if (typeof bot?.chat !== 'function') throw new Error('Minecraft bot cannot send whispers.');
  bot.chat(`/w ${safeUsername} ${safeMessage}`);
}

async function blockAtHatch(bot, hatch) {
  return bot?.blockAt?.(new Vec3(hatch.x, hatch.y, hatch.z)) || null;
}

function keywordOf(account) {
  return normalizePearlKeyword(account?.pearlKeyword);
}

function loaderName(account) {
  const keyword = keywordOf(account);
  return keyword ? `Pearl Loader "${keyword}"` : 'Pearl Loader';
}

// " at "base"" after a chamber, when the base has a word
function atBase(account) {
  const keyword = keywordOf(account);
  return keyword ? ` at "${keyword}"` : '';
}

// What a player whispers for a command at this base
function commandFor(account, command) {
  const keyword = keywordOf(account);
  if (!keyword) return command;
  return command === 'load' ? keyword : `${command} ${keyword}`;
}

// "about 40 seconds" for the usual wait, rounded so it does not look exact
function waitText(ms) {
  const seconds = Math.max(5, Math.round(ms / 5_000) * 5);
  if (seconds < 90) return `about ${seconds} seconds`;
  return `about ${Math.round(seconds / 60)} minutes`;
}

// Stages after the player confirmed: the pearl may already be used up
const PULLING_STAGES = Object.freeze(['closing', 'waiting_visibility', 'opening', 'awaiting_new_pearl']);

// What the player hears about a failed request; the technical error itself
// stays in the system log
function playerErrorMessage(error, account, stage = null) {
  const text = String(error?.message || error || '');
  const name = loaderName(account);
  if (/sign-in is not finished/i.test(text)) return `${name} is not signed in yet. Ask an administrator to finish its sign-in.`;
  if (/not a trapdoor|trapdoor is no longer available/i.test(text)) {
    return `There is no trapdoor at your saved pearl hatch coordinates${atBase(account)}. Ask an administrator to check them.`;
  }
  if (PULLING_STAGES.includes(stage)) {
    return `Something went wrong while ${name} was pulling you in. If you were not teleported, whisper "${commandFor(account, 'check')}" to see if your pearl is still there.`;
  }
  if (/did not join|disconnected|became (?:stopped|paused|error)|connection changed/i.test(text)) {
    return `${name} could not stay connected to the server. Your pearl was not touched, try again in a minute.`;
  }
  if (/could not approach|navigation|pathfinder/i.test(text)) {
    return `${name} could not reach your pearl chamber${atBase(account)}. Your pearl was not touched. Ask an administrator to check the way to it.`;
  }
  return `${name} ran into a problem. Try again in a minute; if it keeps happening, ask an administrator.`;
}

function createPearlLoaderFeature({
  pool,
  getRegistry,
  getManager,
  sendPrimaryWhisper,
  log = () => {},
  connectionTimeoutMs = 90_000,
  readyTimeoutMs = READY_TIMEOUT_MS,
  readyReminderMs = READY_REMINDER_MS,
  visibilityTimeoutMs = 15 * 60_000,
  visibilityDistance = 32,
  visibilityPollMs = 250,
  navigationSettleMs = 250,
  navigationTimeoutMs = 20_000,
  navigationAttempts = 2,
  interactionSettleMs = 250,
  interactionTimeoutMs = 1_500,
  interactionAttempts = 3,
  queueTimeoutMs = QUEUE_TIMEOUT_MS,
  // Pearl entities can arrive a moment after the loader reaches the hatch
  pearlRecheckMs = 1_000,
  pearlRecheckAttempts = 3,
  // A whisper sent just before leaving is waited for in the server's echo
  whisperEchoTimeoutMs = 3_000,
  whisperFlushMs = 500,
  maxQueueLength = MAX_QUEUE_LENGTH,
  // Entities arrive a few seconds after joining; the chambers are looked at then
  chamberScanDelayMs = 5_000,
  chamberScanRadius = CHAMBER_SCAN_RADIUS,
  chamberScanMaxAgeMs = CHAMBER_SCAN_MAX_AGE_MS,
  // After the teleport: how long the loader waits for a new pearl, and how
  // long one has to stay by the hatch to count as thrown into the chamber
  newPearlTimeoutMs = NEW_PEARL_TIMEOUT_MS,
  newPearlSettleMs = 1_500,
  // How long the loader stays in game for the next queued player to start
  warmLoaderTimeoutMs = 30_000,
  navigationRange = 2.5,
  interactionReach = 4.5,
  // While waiting for the new pearl the loader stands a few blocks off, out
  // of the way of the player throwing it, but close enough to see it land
  stepBackMinDistance = 3,
  stepBackMaxDistance = 6,
  stepBackGoalFactory = (x, y, z, min, max) => new GoalCompositeAll([
    new GoalInvert(new GoalNear(x, y, z, min)),
    new GoalNear(x, y, z, max)
  ]),
  goalFactory = (x, y, z, range, bot, reach, block) => new GoalCompositeAll([
    new GoalNear(x, y, z, range),
    new GoalLookAtTrapdoor(block, bot.world, { reach })
  ]),
  movementsFactory = bot => new Movements(bot),
  loaderCacheMs = 15_000,
  setTimer = setTimeout,
  clearTimer = clearTimeout
} = {}) {
  if (!pool) throw new Error('Pearl Loader requires a database pool.');
  if (typeof getRegistry !== 'function' || typeof getManager !== 'function') {
    throw new Error('Pearl Loader requires account registry and bot manager access.');
  }

  // Each Pearl Loader account stands at its own base and serves its own
  // players: a lane holds its request, its queue and its warm connection.
  const lanes = new Map();

  // Each request writes one system log when it ends; everything that happened
  // on the way (steps, retries, runtime status changes) goes into its details.
  function note(job, level, message, details = {}) {
    if (!job) return;
    if (job.timeline.length >= MAX_TIMELINE_ENTRIES) job.timeline.shift();
    const known = Object.fromEntries(Object.entries(details || {}).filter(([, value]) => value != null));
    job.timeline.push({ at:new Date().toISOString(), level, message, ...known });
  }

  // Counted separately from the system log, which expires under retention.
  function recordRequest(job, outcome, finishedAt) {
    Promise.resolve().then(() => pool.query(`
      INSERT INTO pearl_loader_requests (username,account_id,outcome,started_at,finished_at,duration_ms,ready_ms)
      VALUES ($1,$2,$3,$4,$5,$6,$7)
    `, [
      String(job.username || '?').slice(0, 32),
      job.accountId || null,
      outcome,
      job.startedAt,
      finishedAt.toISOString(),
      finishedAt.getTime() - new Date(job.startedAt).getTime(),
      job.readyMs
    ])).catch(error => console.error('[PearlLoader] Could not record the request:', error.message));
  }

  // How long this loader usually takes to get ready at a pearl: the median of
  // its latest requests, or null while there are too few of them
  async function usualReadyMs(accountId) {
    try {
      const result = await pool.query(`
        SELECT COUNT(*)::int AS ready_samples,
               PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY ready_ms) AS usual_ready_ms
        FROM (
          SELECT ready_ms FROM pearl_loader_requests
          WHERE account_id=$1 AND ready_ms IS NOT NULL
          ORDER BY finished_at DESC LIMIT 20
        ) latest
      `, [accountId]);
      const row = result?.rows?.[0];
      const usual = Number(row?.usual_ready_ms);
      return Number(row?.ready_samples) >= MIN_READY_SAMPLES && usual > 0 ? usual : null;
    } catch (error) {
      console.error('[PearlLoader] Could not read the usual wait:', error.message);
      return null;
    }
  }

  // A player who asked another of our bots hears back from that bot
  const replyRoutes = new Map();
  const tellPrimary = async (username, message) => {
    const reply = replyRoutes.get(String(username || '').toLowerCase());
    if (typeof reply === 'function') await reply(message);
    else if (typeof sendPrimaryWhisper === 'function') await sendPrimaryWhisper(username, message);
  };

  // Every whisper to the primary may be a base word, so the loader list is
  // kept for a moment; a request itself always reloads it.
  let loaderCache = null;
  async function loaderAccounts() {
    const registry = getRegistry();
    await registry?.load?.();
    const list = (registry?.list?.() || []).filter(account => account.role === PEARL_LOADER_ROLE && !account.isDefault);
    loaderCache = { at:Date.now(), list };
    return list;
  }

  async function knownLoaders() {
    if (loaderCache && Date.now() - loaderCache.at < loaderCacheMs) return loaderCache.list;
    return loaderAccounts();
  }

  async function loadPlayerHatches(username, loaders) {
    const result = await pool.query(`
      SELECT pa.username,pa.pearl_hatches,pa.pearl_hatch_x,pa.pearl_hatch_y,pa.pearl_hatch_z
      FROM player_activity pa
      WHERE LOWER(pa.username)=LOWER($1)
         OR EXISTS (
           SELECT 1 FROM player_name_history history
           WHERE history.player_uuid=pa.player_uuid AND LOWER(history.username)=LOWER($1)
         )
      ORDER BY CASE WHEN LOWER(pa.username)=LOWER($1) THEN 0 ELSE 1 END,
               pa.is_online DESC,COALESCE(pa.last_seen,pa.last_online) DESC NULLS LAST,pa.id DESC
      LIMIT 1
    `, [username]);
    const player = result.rows[0] || null;
    if (!player) return null;
    return { username:player.username || username, hatches:playerPearlHatches(player, loaders.map(loader => loader.id)) };
  }

  // Chamber scans: what a bot saw at each configured trapdoor. Writes go one
  // after another so that a later observation is never overwritten.
  let scanWrites = Promise.resolve();

  // observations: { x, y, z, present, hatchFound = true, blockName = null }
  function recordScans(observations) {
    if (!observations.length) return scanWrites;
    const checkedAt = new Date().toISOString();
    scanWrites = scanWrites.then(() => pool.query(`
      INSERT INTO pearl_chamber_scans (hatch_x,hatch_y,hatch_z,pearl_present,hatch_found,block_name,checked_at)
      SELECT x,y,z,present,found,block,$7::timestamptz
      FROM UNNEST($1::int[],$2::int[],$3::int[],$4::boolean[],$5::boolean[],$6::text[]) AS scan(x,y,z,present,found,block)
      ON CONFLICT (hatch_x,hatch_y,hatch_z) DO UPDATE
        SET pearl_present=EXCLUDED.pearl_present,
            hatch_found=EXCLUDED.hatch_found,
            block_name=EXCLUDED.block_name,
            checked_at=EXCLUDED.checked_at,
            -- An empty chamber is reminded about once; a pearl seen in it starts over
            empty_reminded_at=CASE WHEN EXCLUDED.pearl_present OR NOT EXCLUDED.hatch_found
              THEN NULL ELSE pearl_chamber_scans.empty_reminded_at END
    `, [
      observations.map(item => item.x),
      observations.map(item => item.y),
      observations.map(item => item.z),
      observations.map(item => Boolean(item.present)),
      observations.map(item => item.hatchFound !== false),
      observations.map(item => item.blockName ? String(item.blockName).slice(0, 64) : null),
      checkedAt
    ])).catch(error => console.error('[PearlLoader] Could not save the chamber scan:', error.message));
    return scanWrites;
  }

  async function loadAllHatches() {
    // Every chamber at every base: scans are kept by coordinates
    const result = await pool.query(`
      SELECT pearl_hatches,pearl_hatch_x,pearl_hatch_y,pearl_hatch_z
      FROM player_activity
      WHERE pearl_hatches <> '{}'::jsonb
         OR (pearl_hatch_x IS NOT NULL AND pearl_hatch_y IS NOT NULL AND pearl_hatch_z IS NOT NULL)
    `);
    const seen = new Set();
    return (result?.rows || [])
      .flatMap(row => [
        ...Object.values(row.pearl_hatches && typeof row.pearl_hatches === 'object' ? row.pearl_hatches : {}),
        { x:row.pearl_hatch_x, y:row.pearl_hatch_y, z:row.pearl_hatch_z }
      ])
      .map(readHatch)
      .filter(hatch => {
        if (!hatch) return false;
        const key = `${hatch.x} ${hatch.y} ${hatch.z}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
  }

  // What one bot can tell about each chamber. A chunk it has not loaded tells
  // nothing; a loaded block that is not a trapdoor means the coordinates are
  // wrong (or the hatch is gone); a trapdoor close enough shows its pearl.
  async function observeChambers(bot, hatches) {
    const observations = [];
    if (!bot?.entity?.position) return observations;
    for (const hatch of hatches) {
      const block = await blockAtHatch(bot, hatch);
      if (!block) continue;
      if (!isTrapdoor(block)) {
        observations.push({ ...hatch, present:false, hatchFound:false, blockName:block.name || null });
        continue;
      }
      const center = new Vec3(hatch.x + 0.5, hatch.y + 0.5, hatch.z + 0.5);
      if (bot.entity.position.distanceTo(center) > chamberScanRadius) continue;
      observations.push({ ...hatch, present:hasEnderPearlNear(bot, hatch), hatchFound:true, blockName:block.name });
    }
    return observations;
  }

  // Several bots may see one chamber: a pearl any of them sees counts, and a
  // trapdoor any of them sees outweighs another bot's view of the block
  function mergeObservations(lists) {
    const merged = new Map();
    for (const item of lists.flat()) {
      const key = `${item.x} ${item.y} ${item.z}`;
      const known = merged.get(key);
      if (!known || (item.hatchFound && !known.hatchFound) || (item.present && !known.present)) merged.set(key, item);
    }
    return [...merged.values()];
  }

  // Looks at every configured chamber close enough to be seen from where the
  // loader stands
  async function scanChambers(job, bot) {
    if (!bot?.entity?.position) return null;
    try {
      const hatches = await loadAllHatches();
      const observations = await observeChambers(bot, hatches);
      note(job, 'info', 'Scanned the pearl chambers in view.', {
        chambers:hatches.length,
        scanned:observations.length,
        // Counts only: chamber coordinates are never written out
        missing:observations.filter(item => item.hatchFound && !item.present).length,
        noTrapdoor:observations.filter(item => !item.hatchFound).length
      });
      await recordScans(observations);
      return observations;
    } catch (error) {
      note(job, 'warn', 'Could not scan the pearl chambers.', { error:error?.message || String(error) });
      return null;
    }
  }

  // Any of our bots in game near the chambers keeps the scan fresh, so a new
  // hatch with wrong coordinates shows up on the site within a minute
  let backgroundScan = null;
  function scanWithBots(bots) {
    if (backgroundScan) return backgroundScan;
    const inGame = [...new Set(bots || [])].filter(bot => bot?.entity?.position);
    if (!inGame.length) return Promise.resolve([]);
    backgroundScan = (async () => {
      const hatches = await loadAllHatches();
      if (!hatches.length) return [];
      const observations = mergeObservations(await Promise.all(inGame.map(bot => observeChambers(bot, hatches))));
      await recordScans(observations);
      return observations;
    })().catch(error => {
      console.error('[PearlLoader] Background chamber scan failed:', error.message);
      return [];
    }).finally(() => { backgroundScan = null; });
    return backgroundScan;
  }

  async function loadScanRow(hatch) {
    await scanWrites;
    const result = await pool.query(`
      SELECT pearl_present,hatch_found,checked_at FROM pearl_chamber_scans
      WHERE hatch_x=$1 AND hatch_y=$2 AND hatch_z=$3
    `, [hatch.x, hatch.y, hatch.z]);
    const row = result?.rows?.[0];
    if (!row || typeof row.pearl_present !== 'boolean' || !row.checked_at) return null;
    const checkedAt = new Date(row.checked_at);
    const age = Date.now() - checkedAt.getTime();
    if (!Number.isFinite(age)) return null;
    return { present:row.pearl_present, hatchFound:row.hatch_found !== false, checkedAt, age:Math.max(0, age) };
  }

  // The last scan of this chamber, or null when there is no recent one
  async function loadRecentScan(hatch) {
    const scan = await loadScanRow(hatch);
    return scan && scan.age <= chamberScanMaxAgeMs ? scan : null;
  }

  function agoText(ms) {
    const minutes = Math.floor(ms / 60_000);
    if (minutes < 1) return 'less than a minute ago';
    if (minutes < 60) return `${minutes} minute${minutes === 1 ? '' : 's'} ago`;
    const hours = Math.floor(minutes / 60);
    if (hours < 48) return `${hours} hour${hours === 1 ? '' : 's'} ago`;
    return `${Math.floor(hours / 24)} days ago`;
  }

  // "pearl": the primary answers from the last scan and the loader stays
  // offline; without a recent scan the loader goes to look, as for "check"
  async function answerFromScan(username, account, hatch, playerName = username) {
    const scan = await loadRecentScan(hatch);
    if (!scan) return false;
    const status = !scan.hatchFound ? 'no trapdoor' : scan.present ? 'set' : 'not set';
    const at = atBase(account);
    await tellPrimary(username, !scan.hatchFound
      ? `There is no trapdoor at your saved pearl hatch coordinates${at}. Ask an administrator to check them.`
      : scan.present
        ? `Your ender pearl${at} is set (checked ${agoText(scan.age)}). Whisper "${commandFor(account, 'load')}" when you need it.`
        : `Your ender pearl${at} is not set (checked ${agoText(scan.age)}). Whisper "${commandFor(account, 'check')}" to have it looked at now.`);
    log('info', `${loaderName(account)} answered the pearl of ${playerName} from its last scan: ${status}.`, {
      username:playerName,
      accountId:account.id,
      hatch:{ x:hatch.x, y:hatch.y, z:hatch.z },
      pearlSet:scan.present,
      hatchFound:scan.hatchFound,
      checkedAt:scan.checkedAt.toISOString(),
      fromScan:true
    });
    return true;
  }

  // A player who joins while their chamber was last seen empty hears it once
  // from the primary; the reminder is due again only after a pearl was seen
  async function remindEmptyChamber(username) {
    const key = String(username || '').toLowerCase();
    const loaders = await knownLoaders();
    const player = await loadPlayerHatches(username, loaders);
    if (!player?.hatches.size) return false;
    let reminded = false;
    for (const account of loaders) {
      const hatch = player.hatches.get(account.id);
      if (!hatch || lanes.get(account.id)?.serves(key)) continue;
      await scanWrites;
      const where = [hatch.x, hatch.y, hatch.z];
      const claimed = await pool.query(`
        UPDATE pearl_chamber_scans SET empty_reminded_at=NOW()
        WHERE hatch_x=$1 AND hatch_y=$2 AND hatch_z=$3
          AND pearl_present=FALSE AND hatch_found=TRUE AND empty_reminded_at IS NULL
        RETURNING checked_at
      `, where);
      const row = claimed?.rows?.[0];
      if (!row?.checked_at) continue;
      const age = Math.max(0, Date.now() - new Date(row.checked_at).getTime());
      try {
        if (typeof sendPrimaryWhisper !== 'function') throw new Error('The primary bot cannot whisper.');
        await sendPrimaryWhisper(username,
          `Your pearl chamber${atBase(account)} is empty (checked ${agoText(age)}). Throw a new ender pearl in so Pearl Loader can bring you back.`);
      } catch (error) {
        // Not sent: the next join tries again
        await pool.query(`
          UPDATE pearl_chamber_scans SET empty_reminded_at=NULL
          WHERE hatch_x=$1 AND hatch_y=$2 AND hatch_z=$3
        `, where).catch(() => {});
        throw error;
      }
      log('info', `Reminded ${player.username} that the pearl chamber${atBase(account)} is empty.`, {
        username:player.username,
        accountId:account.id,
        hatch:{ x:hatch.x, y:hatch.y, z:hatch.z },
        checkedAt:new Date(row.checked_at).toISOString()
      });
      reminded = true;
    }
    return reminded;
  }

  // One base's loader: its request, queue and warm connection
  function createLane(accountId) {
  // The loader account as the last request found it (its word, its name)
  let laneAccount = null;
  let activeJob = null;
  // The request whose single summary log is still being written. It outlives
  // activeJob while the loader disconnects so that stop is part of the story.
  let reportingJob = null;
  // Players who asked while the loader was busy, first come first served:
  // { username, usernameKey, requestedAt, expiresAt, timer }
  const queue = [];
  let advanceTimer = null;

  function noteCurrent(level, message, details) {
    if (reportingJob) note(reportingJob, level, message, details);
    else log(level, message, details);
  }

  function writeJobLog(job, level, message, details = {}) {
    if (reportingJob === job) reportingJob = null;
    const finishedAt = new Date();
    const warnings = job.timeline.filter(entry => entry.level === 'warn' || entry.level === 'error').length;
    log(level === 'info' && warnings ? 'warn' : level, message, {
      username:job.username,
      accountId:job.accountId,
      keyword:keywordOf(laneAccount),
      hatch:job.hatch ? { x:job.hatch.x, y:job.hatch.y, z:job.hatch.z } : null,
      ...details,
      startedAt:job.startedAt,
      finishedAt:finishedAt.toISOString(),
      durationMs:finishedAt.getTime() - new Date(job.startedAt).getTime(),
      timeline:job.timeline
    });
    if (details.outcome) recordRequest(job, details.outcome, finishedAt);
  }

  // A loader kept in game for the next player in the queue; if nobody claims
  // it in time it leaves after all
  let warmLoader = null;

  function dropWarmLoader({ stop = true } = {}) {
    const warm = warmLoader;
    if (!warm) return null;
    warmLoader = null;
    clearTimer(warm.timer);
    if (stop) void Promise.resolve().then(() => warm.runtime?.stop?.('Pearl Loader queue is empty')).catch(() => {});
    return warm;
  }

  // Before the loader leaves it looks at the chambers once more: the freshest
  // view, after the entities around it have had time to arrive. With players
  // waiting in the queue it stays in game and goes on to the next one.
  async function leave(job, reason) {
    const bot = job.runtime?.bot;
    const observations = bot?.entity ? await scanChambers(job, bot) : null;
    if (queue.length && bot?.entity && job.runtime && job.accountId && job.runtime.bot === bot) {
      dropWarmLoader();
      note(job, 'info', 'Staying in game for the next player in the queue.', { waiting:queue.length });
      const warm = { runtime:job.runtime, accountId:job.accountId, bot, timer:null };
      warm.timer = setTimer(() => {
        if (warmLoader === warm) dropWarmLoader();
      }, warmLoaderTimeoutMs);
      warm.timer?.unref?.();
      warmLoader = warm;
      return observations;
    }
    await job.runtime?.stop?.(reason).catch(() => {});
    return observations;
  }

  async function waitForLoader(runtime) {
    if (runtime?.bot?.entity) return runtime.bot;
    return new Promise((resolve, reject) => {
      let timer = null;
      const cleanup = () => {
        clearTimer(timer);
        runtime?.off?.('status', onStatus);
        runtime?.off?.('end', onEnd);
      };
      const onStatus = () => {
        if (!runtime?.bot?.entity) return;
        const connectedBot = runtime.bot;
        cleanup();
        resolve(connectedBot);
      };
      const onEnd = reason => {
        // A failed attempt (the server unreachable for a moment) is retried
        // by the runtime itself; the request waits for it until the deadline
        if (runtime?.status === 'connecting') {
          noteCurrent('warn', 'Connection attempt failed; the loader tries again.', { reason:String(reason || 'connection closed') });
          return;
        }
        cleanup();
        reject(new Error(`Pearl Loader disconnected: ${String(reason || 'connection closed')}`));
      };
      runtime?.on?.('status', onStatus);
      runtime?.on?.('end', onEnd);
      timer = setTimer(() => {
        cleanup();
        reject(timeoutError('Pearl Loader did not join the server in time.'));
      }, connectionTimeoutMs);
      timer?.unref?.();
      onStatus();
    });
  }

  function configureSafeMovement(bot) {
    if (!bot?.pathfinder) {
      if (typeof bot?.loadPlugin !== 'function') throw new Error('Pearl Loader pathfinder is unavailable.');
      bot.loadPlugin(pathfinder);
    }
    const movements = movementsFactory(bot);
    movements.canDig = false;
    movements.allow1by1towers = false;
    movements.allowParkour = false;
    movements.allowSprinting = false;
    movements.canOpenDoors = false;
    bot.pathfinder.setMovements?.(movements);
  }

  function isWithinNavigationRange(bot, hatch) {
    const position = bot?.entity?.position?.floored?.();
    if (!position) return false;
    const dx = position.x - hatch.x;
    const dy = position.y - hatch.y;
    const dz = position.z - hatch.z;
    return (dx * dx + dy * dy + dz * dz) <= navigationRange * navigationRange;
  }

  function canInteractWithHatch(bot, hatch, block) {
    if (!isWithinNavigationRange(bot, hatch)) return false;
    const eye = bot?.entity?.position?.offset?.(0, bot.entity.eyeHeight || 1.62, 0);
    if (!eye || typeof bot?.world?.raycast !== 'function') {
      return typeof bot?.canSeeBlock === 'function' && bot.canSeeBlock(block);
    }

    // Test the real thin slab instead of accepting canSeeBlock's full-cube
    // centre fallback, which can report an open trapdoor as visible through
    // empty space and leave the bot beside the wrong interaction face.
    const { cursor } = trapdoorInteraction(block, bot);
    const target = block.position.plus(cursor);
    const delta = target.minus(eye);
    const hit = bot.world.raycast(eye, delta.normalize(), delta.norm() + 0.01);
    if (hit?.position?.equals?.(block.position)) return true;

    // GoalLookAtTrapdoor already restricts pathfinder to a node with a clear
    // ray to the real trapdoor shape. Once the bot stops, its exact position
    // inside that node can differ from the node centre and make a ray aimed at
    // the thin shape's boundary miss because of floating-point rounding. Do
    // not reject an otherwise nearby, client-visible hatch on that local
    // false negative; the server remains the authority for the actual click.
    return typeof bot?.canSeeBlock === 'function' && bot.canSeeBlock(block);
  }

  function cancelNavigation(bot) {
    // pathfinder.stop() only sets a flag that is consumed on a later physics
    // tick. A retry started before that tick can therefore be stopped by the
    // previous attempt. Clearing the goal resets the path synchronously.
    if (typeof bot?.pathfinder?.setGoal === 'function') bot.pathfinder.setGoal(null);
    else bot?.pathfinder?.stop?.();
    bot?.clearControlStates?.();
  }

  async function navigateToHatch(bot, hatch) {
    configureSafeMovement(bot);
    await bot.waitForChunksToLoad?.();
    const attempts = Math.max(1, Number(navigationAttempts) || 1);
    let lastError = null;
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      let timeout = null;
      try {
        let block = await blockAtHatch(bot, hatch);
        if (!isTrapdoor(block)) {
          throw new Error('The configured Pearl Loader block is not a trapdoor.');
        }
        const goal = goalFactory(hatch.x, hatch.y, hatch.z, navigationRange, bot, interactionReach, block);
        const movement = bot.pathfinder.goto(goal);
        const deadline = new Promise((resolve, reject) => {
          timeout = setTimer(() => reject(timeoutError(
            `Pearl Loader navigation timed out after ${navigationTimeoutMs} ms.`
          )), navigationTimeoutMs);
        });
        await Promise.race([movement, deadline]);
        // An empty partial path can make mineflayer-pathfinder's goto helper
        // resolve without the bot moving. Never accept that as arrival.
        await new Promise(resolve => setTimer(resolve, navigationSettleMs));
        bot.clearControlStates?.();
        block = await blockAtHatch(bot, hatch);
        if (!isTrapdoor(block)) {
          throw new Error('The configured Pearl Loader block is not a trapdoor.');
        }
        if (!canInteractWithHatch(bot, hatch, block)) {
          throw new Error('Pathfinder stopped before reaching an interactable side of the trapdoor.');
        }
        lastError = null;
        return block;
      } catch (error) {
        lastError = error;
        cancelNavigation(bot);
        noteCurrent('warn', 'Navigation attempt failed.', {
          attempt,
          attempts,
          error:error?.message || String(error)
        });
        if (attempt < attempts) await new Promise(resolve => setTimer(resolve, navigationSettleMs));
      } finally {
        clearTimer(timeout);
      }
    }
    if (lastError) {
      throw new Error(
        `Pearl Loader could not approach the trapdoor after ${attempts} attempts: ` +
        `${lastError?.message || String(lastError)}`
      );
    }
    throw new Error('Pearl Loader navigation failed without an error.');
  }

  async function aimAtHatch(bot, hatch) {
    let block = await blockAtHatch(bot, hatch);
    if (!isTrapdoor(block)) throw new Error('The configured trapdoor is no longer available.');
    if (!canInteractWithHatch(bot, hatch, block)) block = await navigateToHatch(bot, hatch);
    let interaction = trapdoorInteraction(block, bot);
    if (typeof bot?.lookAt !== 'function') throw new Error('Pearl Loader cannot aim at the trapdoor.');
    bot.clearControlStates?.();
    // Turn at once and let the rotation reach the server before any click.
    // A smooth lookAt resolves as soon as the yaw arrives, while the pitch can
    // still be catching up, so the click would be judged on an old rotation.
    await bot.lookAt(block.position.plus(interaction.cursor), true);
    if (typeof bot.waitForTicks === 'function') await bot.waitForTicks(2).catch(() => {});

    // Resolve the face and hit point from the trapdoor's real outline shape,
    // just as the client does. This matters for a thin open trapdoor: its
    // visible face is not at the centre of the full block cube.
    const eye = bot?.entity?.position?.offset?.(0, bot.entity.eyeHeight || 1.62, 0);
    const target = block.position.plus(interaction.cursor);
    const delta = eye ? target.minus(eye) : null;
    if (delta && typeof bot?.world?.raycast === 'function') {
      const aimed = bot.world.raycast(eye, delta.normalize(), Math.min(interactionReach + 0.25, delta.norm() + 0.05));
      if (aimed?.position?.equals?.(block.position) &&
          Number.isInteger(aimed.face) && FACE_DIRECTIONS[aimed.face] && aimed.intersect?.minus) {
        const hit = aimed.intersect.minus(block.position);
        const clamp = value => Math.max(0.001, Math.min(0.999, Number(value)));
        interaction = {
          ...interaction,
          direction:FACE_DIRECTIONS[aimed.face],
          cursor:new Vec3(clamp(hit.x), clamp(hit.y), clamp(hit.z))
        };
      }
    }
    return { block, interaction };
  }

  async function clickHatch(bot, hatch, block = null) {
    const aimed = await aimAtHatch(bot, hatch);
    block = aimed.block || block;
    const { direction, cursor } = aimed.interaction;
    if (!sendBlockInteraction(bot, block, direction, cursor)) {
      await bot.activateBlock(block, direction, cursor);
    }
    return aimed;
  }

  async function setHatchOpen(bot, hatch, shouldOpen) {
    let block = await blockAtHatch(bot, hatch);
    if (!isTrapdoor(block)) throw new Error('The configured trapdoor is no longer available.');
    if (trapdoorIsOpen(block) === shouldOpen) return false;

    const attempts = Math.max(1, Number(interactionAttempts) || 1);
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      if (!canInteractWithHatch(bot, hatch, block)) block = await navigateToHatch(bot, hatch);
      const aimed = await clickHatch(bot, hatch, block);

      const deadline = Date.now() + Math.max(interactionSettleMs, interactionTimeoutMs);
      do {
        await new Promise(resolve => setTimer(resolve, interactionSettleMs));
        block = await blockAtHatch(bot, hatch);
        if (isTrapdoor(block) && trapdoorIsOpen(block) === shouldOpen) return true;
      } while (Date.now() < deadline);

      if (!isTrapdoor(block)) throw new Error('The configured trapdoor is no longer available.');
      noteCurrent('warn', 'Trapdoor interaction produced no state change.', {
        attempt,
        attempts,
        shouldOpen,
        block:block.name,
        botPosition:bot?.entity?.position || null,
        direction:aimed.interaction.direction,
        cursor:aimed.interaction.cursor,
        yaw:bot?.entity?.yaw,
        pitch:bot?.entity?.pitch
      });
    }

    const properties = typeof block?.getProperties === 'function' ? block.getProperties() : {};
    throw new Error(
      `Pearl Loader could not ${shouldOpen ? 'open' : 'close'} the trapdoor after ${attempts} attempts ` +
      `(facing=${properties?.facing || 'unknown'}, half=${properties?.half || 'unknown'}).`
    );
  }

  async function findPearl(job, bot, hatch) {
    const attempts = Math.max(1, Number(pearlRecheckAttempts) || 1);
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      if (hasEnderPearlNear(bot, hatch)) return true;
      if (attempt < attempts) {
        note(job, 'info', 'No ender pearl seen yet; looking again.', { attempt, attempts });
        await new Promise(resolve => setTimer(resolve, pearlRecheckMs));
        if (activeJob !== job) return false;
      }
    }
    return false;
  }

  function waitForWhisperEcho(bot, message) {
    const expected = cleanWhisperText(message).toLowerCase();
    return new Promise(resolve => {
      let timer = null;
      const onMessage = line => {
        if (!cleanWhisperText(String(line ?? '')).toLowerCase().includes(expected)) return;
        done(true);
      };
      const done = echoed => {
        clearTimer(timer);
        bot.off?.('messagestr', onMessage);
        resolve(echoed);
      };
      bot.on('messagestr', onMessage);
      timer = setTimer(() => done(false), whisperEchoTimeoutMs);
    });
  }

  // The last whisper before the loader leaves: it is resent once if the server
  // does not echo it, and the loader stays a moment so the packet goes out.
  async function sendLastWhisper(job, bot, message) {
    if (typeof bot?.on !== 'function') {
      sendPrivateWhisper(bot, job.username, message);
    } else {
      for (let attempt = 1; attempt <= 2; attempt += 1) {
        const echo = waitForWhisperEcho(bot, message);
        sendPrivateWhisper(bot, job.username, message);
        if (await echo) break;
        note(job, 'warn', 'The server did not echo the whisper.', { attempt, whisper:message });
        if (!bot.entity) break;
      }
    }
    await new Promise(resolve => setTimer(resolve, whisperFlushMs));
  }

  function clearJobTimers(job) {
    if (!job) return;
    clearTimer(job.readyTimer);
    clearTimer(job.readyReminderTimer);
    clearTimer(job.visibilityTimer);
    clearTimer(job.visibilityDeadlineTimer);
    clearTimer(job.scanTimer);
    clearInterval(job.pearlWaitTimer);
    clearTimer(job.pearlWaitDeadlineTimer);
    job.scanTimer = null;
    job.pearlWaitTimer = null;
    job.pearlWaitDeadlineTimer = null;
    job.readyTimer = null;
    job.readyReminderTimer = null;
    job.visibilityTimer = null;
    job.visibilityDeadlineTimer = null;
    if (job.runtime && job.onRuntimeEnd) job.runtime.off?.('end', job.onRuntimeEnd);
    if (job.runtime && job.onRuntimeStatus) job.runtime.off?.('status', job.onRuntimeStatus);
    job.onRuntimeEnd = null;
    job.onRuntimeStatus = null;
  }

  async function failJob(job, error, { notify = true } = {}) {
    if (!job || activeJob !== job) return;
    clearJobTimers(job);
    job.runtime?.assignTask?.('idle');
    activeJob = null;
    note(job, 'error', 'Request failed.', { stage:job.stage, error:error?.message || String(error) });
    await leave(job, 'Pearl Loader request ended');
    writeJobLog(job, 'error', `Pearl Loader request for ${job.username} failed.`, {
      outcome:'failed',
      stage: job.stage,
      error: error?.message || String(error)
    });
    if (notify) await tellPrimary(job.username, playerErrorMessage(error, laneAccount, job.stage)).catch(() => {});
    advanceQueue();
  }

  async function cancelJob(job) {
    if (!job || activeJob !== job) return;
    clearJobTimers(job);
    job.runtime?.assignTask?.('idle');
    activeJob = null;
    note(job, 'info', 'Request cancelled by the player.', { stage:job.stage });
    await leave(job, 'Pearl Loader request cancelled');
    writeJobLog(job, 'info', `Pearl Loader request for ${job.username} was cancelled.`, { outcome:'cancelled', stage:job.stage });
    advanceQueue();
  }

  async function finishJob(job, { newPearl = false } = {}) {
    if (!job || activeJob !== job) return;
    clearJobTimers(job);
    if (job.stage === 'awaiting_new_pearl') cancelNavigation(job.runtime?.bot);
    job.runtime?.assignTask?.('idle');
    activeJob = null;
    note(job, 'info', newPearl
      ? 'New ender pearl is in the chamber; hatch cycle complete.'
      : 'No new ender pearl was thrown; hatch cycle complete.');
    const observations = await leave(job, 'Pearl Loader request complete');
    // The old pearl was used up: the chamber holds a pearl only when a new one
    // was seen settled in it (or seen by the last scan just before leaving)
    const seenOnLeave = observations?.some(item =>
      item.present && item.x === job.hatch.x && item.y === job.hatch.y && item.z === job.hatch.z);
    recordScans([{ ...job.hatch, present:Boolean(newPearl || seenOnLeave) }]);
    writeJobLog(job, 'info', `Pearl Loader completed the hatch cycle for ${job.username}.`, { outcome:'completed' });
    advanceQueue();
  }

  async function finishCheck(job, pearlSet) {
    if (!job || activeJob !== job) return;
    clearJobTimers(job);
    job.runtime?.assignTask?.('idle');
    activeJob = null;
    note(job, 'info', pearlSet ? 'Ender pearl found near the hatch.' : 'No ender pearl found near the hatch.', { radius:PEARL_SEARCH_RADIUS });
    await leave(job, 'Pearl Loader check complete');
    // A check is not a load, so it is left out of the Control center counter
    writeJobLog(job, 'info', `Pearl Loader checked the pearl of ${job.username}: ${pearlSet ? 'set' : 'not set'}.`, {
      check:true,
      pearlSet,
      radius:PEARL_SEARCH_RADIUS
    });
    advanceQueue();
  }

  async function finishMissingPearl(job) {
    if (!job || activeJob !== job) return;
    clearJobTimers(job);
    job.runtime?.assignTask?.('idle');
    activeJob = null;
    note(job, 'info', 'No ender pearl found near the hatch.', { radius:PEARL_SEARCH_RADIUS });
    await leave(job, 'Pearl Loader ender pearl is not set');
    writeJobLog(job, 'info', `Pearl Loader found no ender pearl for ${job.username}.`, {
      outcome:'no_pearl',
      radius:PEARL_SEARCH_RADIUS
    });
    advanceQueue();
  }

  // The queue: a player who asks while the loader serves someone else waits
  // their turn, can leave with "cancel", and loses the place after a while.

  function queuePosition(key) {
    return queue.findIndex(entry => entry.usernameKey === key) + 1;
  }

  function removeFromQueue(key) {
    const index = queue.findIndex(entry => entry.usernameKey === key);
    if (index < 0) return null;
    const [entry] = queue.splice(index, 1);
    clearTimer(entry.timer);
    return entry;
  }

  function minutesText(ms) {
    const minutes = Math.max(1, Math.round(ms / 60_000));
    return `${minutes} minute${minutes === 1 ? '' : 's'}`;
  }

  async function enqueue(username, key, mode) {
    const position = queuePosition(key);
    if (position) {
      await tellPrimary(username, `You are #${position} in the ${loaderName(laneAccount)} queue. Whisper "cancel" to leave it.`);
      return;
    }
    if (queue.length >= maxQueueLength) {
      await tellPrimary(username, `${loaderName(laneAccount)} is busy and its queue is full (${maxQueueLength}). Try again later.`);
      return;
    }
    const now = Date.now();
    const entry = { username, usernameKey:key, mode, requestedAt:new Date(now).toISOString(), expiresAt:new Date(now + queueTimeoutMs).toISOString(), timer:null };
    entry.timer = setTimer(() => {
      if (!removeFromQueue(key)) return;
      log('info', `${loaderName(laneAccount)} queue place of ${username} expired.`, { username, accountId, requestedAt:entry.requestedAt });
      void tellPrimary(username, `Your place in the ${loaderName(laneAccount)} queue expired. Whisper "${commandFor(laneAccount, mode)}" to ask again.`).catch(() => {});
    }, queueTimeoutMs);
    entry.timer?.unref?.();
    queue.push(entry);
    await tellPrimary(username,
      `${loaderName(laneAccount)} is busy with ${activeJob?.username || 'another player'}. You are #${queue.length} in the queue; ` +
      `your place is held for ${minutesText(queueTimeoutMs)}. Whisper "cancel" to leave it.`);
  }

  // The next waiting player is served once the current request has ended.
  function advanceQueue() {
    if (advanceTimer || activeJob || !queue.length) return;
    advanceTimer = setTimer(() => {
      advanceTimer = null;
      if (activeJob) return;
      const next = queue.shift();
      if (!next) return;
      clearTimer(next.timer);
      void tellPrimary(next.username, `Your turn: ${loaderName(laneAccount)} is on its way to your pearl.`).catch(() => {});
      void begin(next.username, next.mode, { announced:true }).catch(error => {
        console.error('[PearlLoader] Queued request failed:', error?.message || error);
        return tellPrimary(next.username, playerErrorMessage(error, laneAccount)).catch(() => {});
      });
    }, 0);
  }

  async function cancel(username) {
    const key = String(username || '').toLowerCase();
    if (removeFromQueue(key)) {
      await tellPrimary(username, `You left the ${loaderName(laneAccount)} queue.`);
      return true;
    }
    const job = activeJob;
    if (!job || job.usernameKey !== key) return false;
    if (!CANCELLABLE_STAGES.includes(job.stage)) {
      await tellPrimary(username, 'Too late to cancel: the trapdoor is already being worked.');
      return true;
    }
    // Still starting the loader: begin() calls it off as soon as that is done
    if (!job.runtime) job.cancelRequested = true;
    else await cancelJob(job);
    await tellPrimary(username, `Your ${loaderName(laneAccount)} request is cancelled.`).catch(() => {});
    return true;
  }

  function playerVisible(bot, username) {
    const entity = Object.values(bot?.entities || {}).find(candidate =>
      candidate?.type === 'player' &&
      String(candidate.username || '').toLowerCase() === String(username || '').toLowerCase() &&
      candidate.position && bot?.entity?.position
    );
    return Boolean(entity && bot.entity.position.distanceTo(entity.position) <= visibilityDistance);
  }

  function monitorForPlayer(job) {
    const check = () => {
      if (activeJob !== job || job.stage !== 'waiting_visibility') return;
      const bot = job.runtime?.bot;
      if (!bot?.entity || !playerVisible(bot, job.username)) return;
      clearTimer(job.visibilityTimer);
      job.visibilityTimer = null;
      job.stage = 'opening';
      note(job, 'info', 'Player entered view; opening the trapdoor.');
      sendPrivateWhisper(bot, job.username, pickPearlReloadReminder());
      setHatchOpen(bot, job.hatch, true)
        .then(() => waitForNewPearl(job))
        .catch(error => failJob(job, error));
    };
    job.visibilityTimer = setInterval(check, visibilityPollMs);
    job.visibilityTimer?.unref?.();
    job.visibilityDeadlineTimer = setTimer(() => {
      const bot = job.runtime?.bot;
      Promise.resolve(bot?.entity ? setHatchOpen(bot, job.hatch, true) : null)
        .catch(() => {})
        .finally(() => failJob(job, timeoutError('The player did not enter Pearl Loader view in time.'), { notify:false }));
    }, visibilityTimeoutMs);
    job.visibilityDeadlineTimer?.unref?.();
    check();
  }

  // Moves a few blocks away from the hatch; staying put is fine if it cannot
  async function stepBack(job) {
    const bot = job.runtime?.bot;
    if (!bot?.entity || !bot.pathfinder?.goto) return;
    let timeout = null;
    try {
      configureSafeMovement(bot);
      const { x, y, z } = job.hatch;
      const movement = bot.pathfinder.goto(stepBackGoalFactory(x, y, z, stepBackMinDistance, stepBackMaxDistance));
      const deadline = new Promise((resolve, reject) => {
        timeout = setTimer(() => reject(timeoutError('Stepping back timed out.')), navigationTimeoutMs);
      });
      await Promise.race([movement, deadline]);
      if (activeJob !== job) return;
      bot.clearControlStates?.();
      note(job, 'info', 'Stepped back from the hatch while waiting for the new pearl.', { botPosition:bot.entity?.position || null });
      // Keeps watching the chamber
      await bot.lookAt?.(new Vec3(x + 0.5, y + 0.5, z + 0.5), true)?.catch?.(() => {});
    } catch (error) {
      if (activeJob === job) {
        cancelNavigation(bot);
        note(job, 'warn', 'Could not step back from the hatch; waiting where it stands.', { error:error?.message || String(error) });
      }
    } finally {
      clearTimer(timeout);
    }
  }

  function pearlIdsNear(bot, hatch) {
    const center = new Vec3(hatch.x + 0.5, hatch.y + 0.5, hatch.z + 0.5);
    return Object.entries(bot?.entities || {})
      .filter(([, entity]) => isEnderPearlEntity(entity) && entity?.position && center.distanceTo(entity.position) <= PEARL_SEARCH_RADIUS)
      .map(([key, entity]) => String(entity.id ?? key));
  }

  // After the teleport the loader stays until the player throws a new pearl
  // into the chamber, so the chamber scan knows it is set again. A pearl
  // counts once it has stayed by the hatch for a moment (not one flying past).
  function waitForNewPearl(job) {
    if (activeJob !== job) return;
    clearTimer(job.visibilityDeadlineTimer);
    job.visibilityDeadlineTimer = null;
    job.stage = 'awaiting_new_pearl';
    note(job, 'info', 'Trapdoor opened; waiting for the player to throw a new pearl.');
    const known = new Set(pearlIdsNear(job.runtime?.bot, job.hatch));
    void stepBack(job);
    const firstSeen = new Map();
    const check = () => {
      if (activeJob !== job || job.stage !== 'awaiting_new_pearl') return;
      const bot = job.runtime?.bot;
      if (!bot?.entity) return;
      const now = Date.now();
      const near = new Set(pearlIdsNear(bot, job.hatch).filter(id => !known.has(id)));
      for (const id of firstSeen.keys()) if (!near.has(id)) firstSeen.delete(id);
      for (const id of near) {
        if (!firstSeen.has(id)) firstSeen.set(id, now);
        if (now - firstSeen.get(id) >= newPearlSettleMs) {
          void finishJob(job, { newPearl:true });
          return;
        }
      }
    };
    job.pearlWaitTimer = setInterval(check, visibilityPollMs);
    job.pearlWaitTimer?.unref?.();
    job.pearlWaitDeadlineTimer = setTimer(() => {
      job.pearlWaitDeadlineTimer = null;
      void finishJob(job, { newPearl:false });
    }, newPearlTimeoutMs);
    job.pearlWaitDeadlineTimer?.unref?.();
    check();
  }

  // account and loaders: as the whisper that asked found them; a queued
  // request looks them up again when its turn comes. announced: the player has
  // already been told that the loader is on its way.
  async function begin(username, mode = 'load', { account:knownAccount = null, loaders:knownLoaderList = null, announced = false } = {}) {
    const key = String(username || '').toLowerCase();
    if (knownAccount) laneAccount = knownAccount;
    if (activeJob) {
      if (activeJob.usernameKey === key) await tellPrimary(username, `Your ${loaderName(laneAccount)} request is already in progress. Whisper "cancel" to call it off.`);
      else await enqueue(username, key, mode);
      return;
    }
    // Asked again while queued, just as the loader came free: served now
    removeFromQueue(key);
    const job = {
      username,
      usernameKey: key,
      mode,
      accountId: null,
      hatch: null,
      stage: 'lookup',
      startedAt: new Date().toISOString(),
      timeline: [],
      runtime: null,
      readyTimer: null,
      readyReminderTimer: null,
      readyMs: null,
      visibilityTimer: null,
      visibilityDeadlineTimer: null,
      aimPromise: null,
      scanTimer: null,
      pearlWaitTimer: null,
      pearlWaitDeadlineTimer: null,
      cancelRequested: false
    };
    activeJob = job;
    try {
      const loaders = knownAccount && knownLoaderList ? knownLoaderList : await loaderAccounts();
      const account = loaders.find(item => item.id === accountId) || null;
      if (job.cancelRequested) { await cancelJob(job); return; }
      if (!account) {
        activeJob = null;
        await tellPrimary(username, `${loaderName(laneAccount)} is no longer a Pearl Loader. Ask an administrator to check the bot roles.`);
        advanceQueue();
        return;
      }
      laneAccount = account;
      const player = await loadPlayerHatches(username, loaders);
      const savedHatch = player?.hatches.get(account.id) || null;
      if (job.cancelRequested) { await cancelJob(job); return; }
      if (!savedHatch) {
        activeJob = null;
        await tellPrimary(username, `Pearl hatch coordinates${atBase(account)} are not configured. Ask an administrator to add them to your player card.`);
        advanceQueue();
        return;
      }
      const hatch = { username:player.username, ...savedHatch };
      const manager = getManager();
      // Connecting now would call off the sign-in the administrator is doing
      if (manager.get(account.id)?.signingIn) throw new Error('its Microsoft sign-in is not finished yet.');
      Object.assign(job, {
        username:hatch.username || username,
        usernameKey:String(hatch.username || username).toLowerCase(),
        accountId:account.id,
        hatch,
        stage:'connecting'
      });
      reportingJob = job;
      note(job, 'info', mode === 'check' ? 'Pearl check requested; connecting the loader.' : 'Load requested; connecting the loader.');
      // Sent before the loader joins, so that "/r" still answers the loader's own whisper
      if (!announced) {
        const usual = await usualReadyMs(account.id);
        await tellPrimary(job.username, `${loaderName(account)} is on its way to your pearl${usual ? `, usually ${waitText(usual)}` : ''}.`).catch(() => {});
        if (activeJob !== job) return;
        if (job.cancelRequested) { await cancelJob(job); return; }
      }
      // Still in game after the previous player in the queue: no reconnect
      const warm = dropWarmLoader({ stop:false });
      const reuse = warm && warm.accountId === account.id && warm.runtime === manager.get(account.id) &&
        warm.runtime?.bot?.entity && warm.runtime.bot === warm.bot;
      if (reuse) note(job, 'info', 'Loader is already in game; going straight to the hatch.');
      else {
        if (warm) await Promise.resolve(warm.runtime?.stop?.('Pearl Loader reconnecting')).catch(() => {});
        if (manager.get(account.id)) await manager.recreate(account.id);
        else await manager.start(account.id);
      }
      const runtime = manager.get(account.id);
      if (!runtime) throw new Error('Pearl Loader runtime could not be started.');
      job.runtime = runtime;
      // Cancelled while it was starting: the loader goes off again
      if (job.cancelRequested) { await cancelJob(job); return; }
      const loaderBot = await waitForLoader(runtime);
      if (activeJob !== job) return;
      runtime.assignTask?.('pearl_loader');
      // Every time the loader is in game it looks at all chambers it can see
      job.scanTimer = setTimer(() => {
        job.scanTimer = null;
        if (activeJob === job && runtime.bot === loaderBot) void scanChambers(job, loaderBot);
      }, chamberScanDelayMs);
      job.scanTimer?.unref?.();
      job.onRuntimeEnd = reason => failJob(job, new Error(`Pearl Loader disconnected: ${String(reason || 'connection closed')}`));
      job.onRuntimeStatus = status => {
        if (['stopped','paused','error'].includes(String(status?.status || ''))) {
          void failJob(job, new Error(`Pearl Loader became ${status.status}.`));
        }
      };
      runtime.once?.('end', job.onRuntimeEnd);
      runtime.on?.('status', job.onRuntimeStatus);
      job.stage = 'navigating';
      note(job, 'info', 'Loader connected; walking to the hatch.');
      await navigateToHatch(loaderBot, hatch);
      if (activeJob !== job || runtime.bot !== loaderBot) throw new Error('Pearl Loader connection changed while navigating.');
      job.stage = 'checking_pearl';
      const pearlSet = await findPearl(job, loaderBot, hatch);
      if (activeJob !== job) return;
      recordScans([{ ...hatch, present:pearlSet }]);
      if (mode === 'check') {
        await sendLastWhisper(job, loaderBot, pearlSet
          ? `Your ender pearl is set. Whisper "${commandFor(laneAccount, 'load')}" when you need it.`
          : 'Your ender pearl is not set.');
        await finishCheck(job, pearlSet);
        return;
      }
      if (!pearlSet) {
        await sendLastWhisper(job, loaderBot, 'Your ender pearl is not set.');
        await finishMissingPearl(job);
        return;
      }
      job.stage = 'aiming';
      sendPrivateWhisper(loaderBot, job.username, pickReadyPrompt());
      if (!reuse) job.readyMs = Date.now() - new Date(job.startedAt).getTime();
      if (readyReminderMs > 0 && readyTimeoutMs > readyReminderMs) {
        job.readyReminderTimer = setTimer(() => {
          job.readyReminderTimer = null;
          if (activeJob !== job || !['aiming','awaiting_yes'].includes(job.stage)) return;
          try {
            sendPrivateWhisper(job.runtime?.bot, job.username,
              `Still waiting for you! Reply "/r yes" in the next ${Math.round(readyReminderMs / 1_000)} seconds or I will leave.`);
          } catch (error) {
            note(job, 'warn', 'Could not send the confirmation reminder.', { error:error?.message || String(error) });
          }
        }, readyTimeoutMs - readyReminderMs);
        job.readyReminderTimer?.unref?.();
      }
      job.readyTimer = setTimer(() => {
        if (activeJob !== job || !['aiming','awaiting_yes'].includes(job.stage)) return;
        job.readyTimer = null;
        try {
          sendPrivateWhisper(job.runtime?.bot, job.username, 'I did not receive an answer, so I am leaving.');
        } catch (error) {
          note(job, 'warn', 'Could not send the confirmation timeout message.', {
            error:error?.message || String(error)
          });
        }
        void failJob(job, timeoutError('The Ready? confirmation expired.'), { notify:false });
      }, readyTimeoutMs);
      job.readyTimer?.unref?.();
      job.aimPromise = aimAtHatch(loaderBot, hatch);
      await job.aimPromise;
      job.aimPromise = null;
      if (activeJob !== job || job.stage !== 'aiming') return;
      job.stage = 'awaiting_yes';
      note(job, 'info', 'Aimed at the trapdoor; waiting for the player to confirm.');
    } catch (error) {
      await failJob(job, error);
    }
  }

  async function handleLoaderWhisper(accountId, username, message) {
    const job = activeJob;
    // Waiting for the new pearl: "cancel" lets the loader go without it
    if (job?.stage === 'awaiting_new_pearl' && job.accountId === accountId &&
        String(username || '').toLowerCase() === job.usernameKey && CANCEL_COMMAND.test(cleanWhisperText(message))) {
      await finishJob(job, { newPearl:false });
      return true;
    }
    if (!job || job.accountId !== accountId || !['aiming','awaiting_yes'].includes(job.stage)) return false;
    if (String(username || '').toLowerCase() !== job.usernameKey) return false;
    if (CANCEL_COMMAND.test(cleanWhisperText(message))) {
      try { sendPrivateWhisper(job.runtime?.bot, job.username, 'Cancelled. I am leaving.'); } catch {}
      await cancelJob(job);
      return true;
    }
    if (!isReadyConfirmation(message)) return false;
    clearTimer(job.readyTimer);
    clearTimer(job.readyReminderTimer);
    job.readyTimer = null;
    job.readyReminderTimer = null;
    if (job.stage === 'aiming') {
      try { await job.aimPromise; }
      catch (error) { await failJob(job, error); return true; }
      if (activeJob !== job) return true;
    }
    job.stage = 'closing';
    note(job, 'info', 'Player confirmed; closing the trapdoor.');
    try {
      const loaderBot = job.runtime?.bot;
      if (!loaderBot?.entity) throw new Error('Pearl Loader disconnected before confirmation.');
      await setHatchOpen(loaderBot, job.hatch, false);
      if (activeJob !== job) return true;
      job.stage = 'waiting_visibility';
      note(job, 'info', 'Trapdoor closed; waiting for the player to come into view.');
      monitorForPlayer(job);
    } catch (error) {
      await failJob(job, error);
    }
    return true;
  }

  // Lets the loader account's runtime logs join the running request's summary
  // instead of becoming separate system logs. Returns false when no request
  // is running on that account, so the caller logs the event itself.
  function recordRuntimeEvent(accountId, level, message, details = {}) {
    if (!reportingJob || reportingJob.accountId !== accountId) return false;
    note(reportingJob, level, message, details);
    return true;
  }

  function isExpectedPlayer(accountId, username) {
    return Boolean(activeJob && activeJob.accountId === accountId && activeJob.usernameKey === String(username || '').toLowerCase());
  }

  function getStatus() {
    const waiting = queue.length
      ? { queue:queue.map((entry, index) => ({ username:entry.username, position:index + 1, requestedAt:entry.requestedAt, expiresAt:entry.expiresAt })) }
      : {};
    // Shown on the site, so chamber coordinates stay out of it
    if (!activeJob) return { active:false, ...(warmLoader ? { warm:true } : {}), ...waiting };
    return {
      active:true,
      accountId:activeJob.accountId,
      username:activeJob.username,
      mode:activeJob.mode,
      stage:activeJob.stage,
      startedAt:activeJob.startedAt,
      ...waiting
    };
  }

  function dispose() {
    clearJobTimers(activeJob);
    activeJob = null;
    reportingJob = null;
    clearTimer(advanceTimer);
    advanceTimer = null;
    for (const entry of queue.splice(0)) clearTimer(entry.timer);
    dropWarmLoader({ stop:false });
  }

  // Busy with or waiting for this player
  function serves(key) {
    return activeJob?.usernameKey === key || queuePosition(key) > 0;
  }

  return { begin, cancel, serves, handleLoaderWhisper, recordRuntimeEvent, isExpectedPlayer, getStatus, dispose };
  }

  function laneFor(accountId) {
    let lane = lanes.get(accountId);
    if (!lane) {
      lane = createLane(accountId);
      lanes.set(accountId, lane);
    }
    return lane;
  }

  function baseList(loaders) {
    return loaders.map(account => keywordOf(account) ? `"${keywordOf(account)}"` : (account.displayName || account.username)).join(', ');
  }

  // Which base a request is for: the one its word names, else the only base
  // where the player has a chamber
  async function request(username, command, keyword) {
    const loaders = await loaderAccounts();
    if (!loaders.length) {
      await tellPrimary(username, 'Pearl Loader is not configured. Ask an administrator to assign the Pearl Loader role to a bot.');
      return;
    }
    let account = null;
    if (keyword) {
      account = loaders.find(item => keywordOf(item) === keyword) || null;
      if (!account) {
        const named = loaders.filter(keywordOf);
        await tellPrimary(username, named.length
          ? `There is no Pearl Loader called "${keyword}". Bases: ${baseList(named)}.`
          : `There is no Pearl Loader called "${keyword}".`);
        return;
      }
    }
    const player = await loadPlayerHatches(username, loaders);
    const hatches = player?.hatches || new Map();
    if (!account) {
      const withChamber = loaders.filter(item => hatches.has(item.id));
      if (!withChamber.length) {
        await tellPrimary(username, 'Pearl hatch coordinates are not configured. Ask an administrator to add them to your player card.');
        return;
      }
      if (withChamber.length > 1) {
        const example = withChamber.find(keywordOf) || withChamber[0];
        await tellPrimary(username,
          `You have pearl chambers at several bases: ${baseList(withChamber)}. ` +
          `Whisper "${commandFor(example, command)}" for the base you need.`);
        return;
      }
      [account] = withChamber;
    } else if (!hatches.has(account.id)) {
      await tellPrimary(username, `Pearl hatch coordinates${atBase(account)} are not configured. Ask an administrator to add them to your player card.`);
      return;
    }
    if (command === 'pearl') {
      const hatch = hatches.get(account.id);
      const answered = hatch
        ? await answerFromScan(username, account, hatch, player.username || username).catch(error => {
          console.error('[PearlLoader] Could not read the chamber scan:', error.message);
          return false;
        })
        : false;
      if (answered) return;
      command = 'check';
    }
    await laneFor(account.id).begin(username, command, { account, loaders });
  }

  // "cancel" without a word calls off everything the player asked for
  async function cancelRequests(username, keyword) {
    let targets = [...lanes.entries()];
    if (keyword) {
      const account = (await knownLoaders()).find(item => keywordOf(item) === keyword);
      targets = targets.filter(([accountId]) => accountId === account?.id);
    }
    let handled = false;
    for (const [, lane] of targets) {
      if (await lane.cancel(username)) handled = true;
    }
    return handled;
  }

  // Whispered to the primary (or another general bot):
  //   load | check | pearl | cancel, each with an optional base word,
  //   or the base word alone, which loads at that base.
  // reply: sends a whisper back from the bot that got this one (the primary when left out)
  async function handlePrimaryWhisper(username, message, { reply = null } = {}) {
    const words = cleanWhisperText(message).toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length || words.length > 2) return false;
    let [command, keyword = null] = words;
    if (!PEARL_COMMAND_WORDS.includes(command)) {
      // Any other single word is ours only when it names a base
      if (words.length !== 1 || !PEARL_KEYWORD_PATTERN.test(command)) return false;
      const loaders = await knownLoaders().catch(() => []);
      if (!loaders.some(account => keywordOf(account) === command)) return false;
      keyword = command;
      command = 'load';
    } else if (keyword) {
      if (!PEARL_KEYWORD_PATTERN.test(keyword)) return false;
      // "load <word>" is plainly meant for us and hears about a wrong word;
      // "check this" and the like go on as an ordinary whisper
      if (command !== 'load') {
        const loaders = await knownLoaders().catch(() => []);
        if (!loaders.some(account => keywordOf(account) === keyword)) return false;
      }
    }
    const key = String(username || '').toLowerCase();
    if (typeof reply === 'function') replyRoutes.set(key, reply);
    else replyRoutes.delete(key);
    // "cancel" is only taken from someone queued or being served; anyone else's goes on as a whisper
    if (command === 'cancel') return cancelRequests(username, keyword);
    try { await request(username, command, keyword); }
    catch (error) {
      console.error('[PearlLoader] Request failed:', error?.message || error);
      const account = keyword ? (loaderCache?.list || []).find(item => keywordOf(item) === keyword) : null;
      await tellPrimary(username, playerErrorMessage(error, account)).catch(() => {});
    }
    return true;
  }

  async function handleLoaderWhisper(accountId, username, message) {
    const lane = lanes.get(accountId);
    return lane ? lane.handleLoaderWhisper(accountId, username, message) : false;
  }

  function recordRuntimeEvent(accountId, level, message, details = {}) {
    return lanes.get(accountId)?.recordRuntimeEvent(accountId, level, message, details) || false;
  }

  function isExpectedPlayer(accountId, username) {
    return lanes.get(accountId)?.isExpectedPlayer(accountId, username) || false;
  }

  // loaders: every lane by account. The top level repeats the busiest lane,
  // as it was when there was only one loader.
  function getStatus() {
    const loaders = [...lanes.entries()].map(([accountId, lane]) => ({ accountId, ...lane.getStatus() }));
    const main = loaders.find(status => status.active) ||
      loaders.find(status => status.queue || status.warm) || null;
    const { accountId:_idle, ...idle } = main && !main.active ? main : {};
    return { ...(main?.active ? main : { active:false, ...idle }), loaders };
  }

  function dispose() {
    for (const lane of lanes.values()) lane.dispose();
    lanes.clear();
    replyRoutes.clear();
  }

  return { handlePrimaryWhisper, handleLoaderWhisper, recordRuntimeEvent, isExpectedPlayer, getStatus, dispose, scanWithBots, remindEmptyChamber, __test:{ isTrapdoor, trapdoorIsOpen, trapdoorInteraction, loadPlayerHatches } };
}

module.exports = {
  CHAMBER_SCAN_MAX_AGE_MS,
  CHAMBER_SCAN_RADIUS,
  PEARL_COMMAND_WORDS,
  PEARL_KEYWORD_PATTERN,
  PEARL_LOADER_ROLE,
  normalizePearlKeyword,
  pearlKeywordProblem,
  readHatch,
  QUEUE_TIMEOUT_MS,
  PEARL_RELOAD_REMINDERS,
  PEARL_SEARCH_RADIUS,
  READY_CONFIRMATIONS,
  READY_PROMPTS,
  READY_TIMEOUT_MS,
  playerErrorMessage,
  waitText,
  cleanWhisperText,
  createPearlLoaderFeature,
  GoalLookAtTrapdoor,
  hasEnderPearlNear,
  isEnderPearlEntity,
  isReadyConfirmation,
  isTrapdoor,
  pickPearlReloadReminder,
  pickReadyPrompt,
  sendPrivateWhisper,
  trapdoorInteraction,
  trapdoorIsOpen
};
