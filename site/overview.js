'use strict';

// Everything the Overview tab shows besides the bots themselves, gathered in
// one answer: today's numbers, players near the bots, supplies and events.

const { whitelistMatchSql } = require('./whitelist-identity');

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const LOW_TPS = 15;
const TPS_STALE_MS = 10 * 60_000;
const TPS_EPISODE_GAP_MS = 10 * 60_000;
const NEARBY_RECENT_MINUTES = 30;
const SUPPLY_STALE_MS = 30 * 60_000;
const DEFAULT_BLOCKS_PER_PICKAXE = 1500;
const FOOD_PER_DAY = 7;
const LOSS_GROUP_MS = 3 * 60_000;
const EVENT_LIMIT = 8;
const FOOD_PATTERN = /apple|beef|porkchop|chicken|mutton|rabbit|cod|salmon|bread|carrot|potato|beetroot|melon|berries|cookie|stew|soup|pie|kelp/i;

const time = value => value == null ? NaN : new Date(value).getTime();
const accountName = account => account.displayName || account.username;
const isOnline = account => account.status === 'connected' && account.statusPayload?.connected === true;

/** The primary bot reports its modules at the top of its status, the others under `modules`. */
function moduleStatus(account, key) {
  const status = account.statusPayload || {};
  return status.modules?.[key] || status[key === 'obsidianFarm' ? 'obsidian' : key] || null;
}

/** Today against the same part of yesterday; the running hour of yesterday counts in proportion. */
function compareWithYesterday(rows, { todayStart, yesterdayStart }, now = Date.now()) {
  const sameMoment = now - DAY_MS;
  let today = 0;
  let yesterday = 0;
  for (const row of rows) {
    const bucket = time(row.bucket);
    const amount = Number(row.amount) || 0;
    if (bucket >= todayStart) today += amount;
    else if (bucket >= yesterdayStart && bucket < sameMoment) {
      yesterday += amount * Math.min(1, (sameMoment - bucket) / HOUR_MS);
    }
  }
  yesterday = Math.round(yesterday);
  return { today, yesterday, change: yesterday > 0 ? Math.round((today / yesterday - 1) * 100) : null };
}

/** What was mined in the last 60 minutes: the running hour and the matching part of the one before. */
function lastHourAmount(rows, now = Date.now()) {
  const current = Math.floor(now / HOUR_MS) * HOUR_MS;
  const elapsed = (now - current) / HOUR_MS;
  let total = 0;
  for (const row of rows) {
    const bucket = time(row.bucket);
    if (bucket === current) total += Number(row.amount) || 0;
    else if (bucket === current - HOUR_MS) total += (Number(row.amount) || 0) * (1 - elapsed);
  }
  return Math.round(total);
}

function ratePerDay(rows, farm, running, now = Date.now()) {
  if (running && farm.sessionPerHour > 0 && farm.sessionSeconds >= 15 * 60) return farm.sessionPerHour * 24;
  const recent = rows.filter(row => Number(row.amount) > 0 && time(row.bucket) >= now - 48 * HOUR_MS);
  if (!recent.length) return 0;
  const first = Math.min(...recent.map(row => time(row.bucket)));
  const total = recent.reduce((sum, row) => sum + Number(row.amount), 0);
  return total / Math.max(1 / 24, (now - first) / DAY_MS);
}

function countSupplies(supplies) {
  const places = [supplies.inventory, supplies.barrel].filter(Boolean);
  const count = (place, matches) => (place.items || []).filter(matches).reduce((sum, item) => sum + (Number(item.count) || 0), 0);
  return {
    pickaxes: places.reduce((sum, place) => sum + count(place, item => /_pickaxe$/i.test(item.name || '') && item.usable !== false), 0),
    food: places.reduce((sum, place) => sum + (Number.isFinite(Number(place.foodCount))
      ? Number(place.foodCount)
      : count(place, item => FOOD_PATTERN.test(item.name || ''))), 0)
  };
}

/** How long the pickaxes and the food of one farm will last, or why that is unknown. */
function supplyForecast({ supplies, farm, rows, running }, now = Date.now()) {
  if (!supplies.hasSnapshot || !supplies.barrel || supplies.barrelError) return { reason: 'barrel' };
  const observedAt = time(supplies.observedAt);
  if (running && !(now - observedAt <= SUPPLY_STALE_MS)) return { reason: 'stale' };
  const { pickaxes, food } = countSupplies(supplies);
  const rate = ratePerDay(rows, farm, running, now);
  const blocksPerPickaxe = farm.blocksPerPickaxe > 0 ? farm.blocksPerPickaxe : DEFAULT_BLOCKS_PER_PICKAXE;
  return {
    reason: null,
    pickaxes,
    food,
    pickaxeDays: pickaxes === 0 ? 0 : rate > 0 ? pickaxes * blocksPerPickaxe / rate : null,
    foodDays: food / FOOD_PER_DAY
  };
}

/** Low TPS samples in time order become drops: how deep and for how long. */
function tpsDrops(rows) {
  const drops = [];
  for (const row of rows) {
    const at = time(row.sampled_at);
    const tps = Number(row.tps);
    const last = drops.at(-1);
    if (last && at - last.end <= TPS_EPISODE_GAP_MS) {
      last.end = at;
      last.samples += 1;
      last.tps = Math.min(last.tps, tps);
    } else drops.push({ start: at, end: at, samples: 1, tps });
  }
  return drops.filter(drop => drop.samples > 1).map(drop => ({
    at: new Date(drop.start),
    text: `TPS fell to ${drop.tps.toFixed(1)} for ${Math.max(1, Math.round((drop.end - drop.start) / 60_000))} min`
  }));
}

/** Connections lost together (a server restart drops every bot at once) make one event. */
function lossEvents(losses) {
  const groups = [];
  for (const loss of [...losses].sort((a, b) => time(a.at) - time(b.at))) {
    const at = time(loss.at);
    const last = groups.at(-1);
    if (last && at - last.end <= LOSS_GROUP_MS) {
      last.end = at;
      last.names.set(loss.name, Boolean(last.names.get(loss.name) || loss.kicked));
    } else groups.push({ start: at, end: at, names: new Map([[loss.name, Boolean(loss.kicked)]]) });
  }
  return groups.map(group => {
    const names = [...group.names.keys()];
    const kicked = [...group.names.values()].every(Boolean);
    const who = names.length > 2 ? `${names.length} bots` : names.join(' and ');
    return {
      at: new Date(group.start),
      text: kicked ? `${who} ${names.length > 1 ? 'were' : 'was'} kicked` : `${who} lost connection`
    };
  });
}

/** Newest first; the same thing happening again in a row is counted, not repeated. */
function foldEvents(events, limit = EVENT_LIMIT) {
  const folded = [];
  for (const event of [...events].sort((a, b) => time(b.at) - time(a.at))) {
    const last = folded.at(-1);
    if (last && last.text === event.text && last.player === event.player) last.count += 1;
    else folded.push({ ...event, count: 1 });
  }
  return folded.slice(0, limit);
}

const EMPTY_FARM = Object.freeze({ sessionPerHour: 0, sessionSeconds: 0, blocksPerPickaxe: null });

/**
 * accounts   the bots this viewer may see, with their live status;
 * role       'user' reads the primary bot only, pearls and alerts are for admins.
 */
async function loadOverview(client, {
  accounts, ownUsernames = [], role = 'user', timezone, primaryId, compactFarmState, normalizeSupplySnapshot,
  lastSeen: knownLastSeen = new Map(), now = Date.now()
}) {
  // One part that cannot be read leaves its place empty instead of the whole tab.
  const read = async (sql, params = []) => {
    try {
      return (await client.query(sql, params)).rows;
    } catch (error) {
      console.error('[Overview] A part of the overview could not be read:', error.message);
      return null;
    }
  };
  const operates = role === 'admin' || role === 'operator';
  const ids = accounts.map(account => account.id);
  const byId = new Map(accounts.map(account => [account.id, account]));
  const [days] = await read(`
    SELECT ((NOW() AT TIME ZONE $1)::date::timestamp AT TIME ZONE $1) AS today,
           (((NOW() AT TIME ZONE $1)::date-1)::timestamp AT TIME ZONE $1) AS yesterday
  `, [timezone]) || [];
  const dayStarts = {
    todayStart: days ? time(days.today) : Math.floor(now / DAY_MS) * DAY_MS,
    yesterdayStart: days ? time(days.yesterday) : Math.floor(now / DAY_MS) * DAY_MS - DAY_MS
  };
  const today = new Date(dayStarts.todayStart);
  const dayAgo = new Date(now - DAY_MS);
  // Yesterday from its start, and never less than the 48 hours of the supply forecast
  const since = new Date(Math.min(dayStarts.yesterdayStart, now - 49 * HOUR_MS));

  // Server
  const latestTps = await read('SELECT tps,sampled_at FROM bot_tps_samples ORDER BY sampled_at DESC LIMIT 1');
  const lowestTps = await read('SELECT MIN(tps) AS lowest FROM bot_tps_samples WHERE sampled_at>=$1', [today]);
  const lowTps = await read('SELECT tps,sampled_at FROM bot_tps_samples WHERE sampled_at>=$1 AND tps<$2 ORDER BY sampled_at', [dayAgo, LOW_TPS]);
  const freshTps = latestTps?.[0] && now - time(latestTps[0].sampled_at) <= TPS_STALE_MS ? Number(latestTps[0].tps) : null;

  // Mined blocks, by the hour. Totals of everyone keep the archived bots, as Obsidian Farm does.
  const obsidianHourly = await read(`
    SELECT $2::uuid AS account_id,bucket,mined AS amount FROM obsidian_farm_hourly WHERE bucket>=$1
    UNION ALL
    SELECT stats.account_id,stats.bucket,stats.mined FROM obsidian_account_farm_hourly stats
    JOIN bot_accounts account ON account.id=stats.account_id
    WHERE stats.bucket>=$1 AND account.is_default=FALSE AND $3::boolean
  `, [since, primaryId, operates]);
  const stoneHourly = await read(`
    SELECT account_id,bucket,blocks AS amount FROM stone_miner_hourly_blocks
    WHERE bucket>=$1 AND ($3::boolean OR account_id=$2::uuid)
  `, [since, primaryId, operates]);
  const rowsOf = (rows, id) => (rows || []).filter(row => row.account_id === id);

  const kills = await read(`
    SELECT account_id,SUM(kills)::bigint AS kills FROM kill_aura_hourly_kills
    WHERE account_id=ANY($1::uuid[]) AND bucket>=$2 GROUP BY account_id
  `, [ids, today]);

  // Lost connections: the primary bot writes them to its farm history, the others to the system log
  const primaryLosses = await read(`
    SELECT occurred_at AS at,event_type,details FROM obsidian_farm_annotations
    WHERE event_type IN ('bot_disconnected','player_detected') AND occurred_at>=$1 ORDER BY occurred_at
  `, [dayAgo]);
  const managedLosses = operates ? await read(`
    SELECT account_id,created_at AS at,category,details FROM site_system_logs
    WHERE account_id=ANY($1::uuid[]) AND created_at>=$2 AND (
      (category='minecraft_runtime' AND details->>'status'='connecting' AND details->>'error' LIKE 'Disconnected:%')
      OR (category='security' AND details ? 'detectedAt')
    ) ORDER BY created_at
  `, [ids.filter(id => id !== primaryId), dayAgo]) : [];
  const losses = [];
  const threats = [];
  for (const row of [...(primaryLosses || []).map(item => ({ ...item, account_id: primaryId })), ...(managedLosses || [])]) {
    const account = byId.get(row.account_id);
    if (!account) continue;
    const details = row.details || {};
    const intruder = details.playerName || (row.category === 'security' ? details.username : null);
    if (intruder) {
      threats.push({ at: row.at, text: `${accountName(account)} left, too close:`, player: intruder });
      continue;
    }
    const reason = String(details.reason || details.error || '').replace(/^Disconnected:\s*/, '');
    if (/process shutdown|restart command/i.test(reason)) continue;
    losses.push({ id: account.id, name: accountName(account), at: row.at, kicked: details.kicked === true || /kick/i.test(reason), reason });
  }

  // When a bot that is out was last in the game: its first other status after the last connected one
  const absent = accounts.filter(account => !isOnline(account) && account.role !== 'pearl_loader'
    && account.id !== primaryId && !knownLastSeen.has(account.id)).map(account => account.id);
  if (absent.length) {
    const rows = await read(`
      SELECT account.id,gone.at FROM unnest($1::uuid[]) AS account(id)
      JOIN LATERAL (
        SELECT created_at FROM site_system_logs
        WHERE account_id=account.id AND category='minecraft_runtime' AND details->>'status'='connected'
          AND created_at>=NOW()-INTERVAL '30 days'
        ORDER BY created_at DESC LIMIT 1
      ) seen ON TRUE
      JOIN LATERAL (
        SELECT created_at AS at FROM site_system_logs
        WHERE account_id=account.id AND category='minecraft_runtime' AND details->>'status'<>'connected'
          AND created_at>seen.created_at
        ORDER BY created_at LIMIT 1
      ) gone ON TRUE
    `, [absent]);
    for (const id of absent) knownLastSeen.set(id, rows?.find(row => row.id === id)?.at || null);
  }

  const bots = {};
  for (const account of accounts) {
    const loss = losses.filter(item => item.id === account.id).at(-1) || null;
    // The end of a connection follows its kick at once and carries less
    const kick = losses.filter(item => item.id === account.id && item.kicked).at(-1);
    const told = loss && kick && time(loss.at) - time(kick.at) < 60_000 ? kick : loss;
    const seen = [knownLastSeen.get(account.id), account.lastConnectedAt, account.id === primaryId ? loss?.at : null]
      .filter(Boolean).sort((a, b) => time(b) - time(a))[0] || null;
    const obsidian = rowsOf(obsidianHourly, account.id);
    const lastProductive = obsidian.filter(row => Number(row.amount) > 0 && time(row.bucket) >= now - DAY_MS)
      .sort((a, b) => time(b.bucket) - time(a.bucket)).slice(0, 2).map(row => Number(row.amount));
    bots[account.id] = {
      lastSeen: isOnline(account) ? null : seen,
      loss: !isOnline(account) && told ? { at: told.at, kicked: told.kicked, reason: told.reason } : null,
      killsToday: kills ? Number(kills.find(row => row.account_id === account.id)?.kills) || 0 : null,
      obsidianPerHour: obsidianHourly ? lastHourAmount(obsidian, now) : null,
      obsidianLastRate: Math.max(0, ...lastProductive),
      stonePerHour: stoneHourly ? lastHourAmount(rowsOf(stoneHourly, account.id), now) : null
    };
  }

  // Supplies of every farm that runs or is meant to
  const farmRows = await read(`
    SELECT $1::uuid AS account_id,state.session_mined,state.total_mined,state.desired_enabled,state.session_started_at,
           state.retired_pickaxes,state.retired_pickaxe_blocks,snapshot.supplies,snapshot.observed_at
    FROM obsidian_farm_state state LEFT JOIN obsidian_farm_supply_snapshot snapshot ON snapshot.id=1 WHERE state.id=1
    UNION ALL
    SELECT state.account_id,state.session_mined,state.total_mined,state.desired_enabled,state.session_started_at,
           state.retired_pickaxes,state.retired_pickaxe_blocks,snapshot.supplies,snapshot.observed_at
    FROM obsidian_account_farm_state state
    LEFT JOIN obsidian_account_farm_supply_snapshot snapshot ON snapshot.account_id=state.account_id
    WHERE state.account_id=ANY($2::uuid[]) AND state.account_id<>$1::uuid
  `, [primaryId, ids]);
  const supplies = [];
  for (const account of accounts) {
    const row = farmRows?.find(item => item.account_id === account.id);
    const running = isOnline(account) && moduleStatus(account, 'obsidianFarm')?.enabled === true;
    bots[account.id].obsidianWanted = Boolean(running || row?.desired_enabled);
    if (!row || !bots[account.id].obsidianWanted) continue;
    supplies.push({
      accountId: account.id,
      name: accountName(account),
      running,
      ...supplyForecast({
        supplies: normalizeSupplySnapshot(row), farm: row ? compactFarmState(row) : EMPTY_FARM,
        rows: rowsOf(obsidianHourly, account.id), running
      }, now)
    });
  }

  // Players near the bots now, and those the primary bot saw a short while ago
  const own = new Set([...ownUsernames, ...accounts.flatMap(account => [account.username, account.statusPayload?.username])]
    .filter(Boolean).map(name => String(name).toLowerCase()));
  const near = new Map();
  for (const account of accounts.filter(isOnline)) {
    for (const player of Array.isArray(account.statusPayload.nearbyPlayers) ? account.statusPayload.nearbyPlayers : []) {
      const key = String(player?.username || '').toLowerCase();
      if (!key || own.has(key)) continue;
      const distance = Math.round(Number(player.distance) || 0);
      if (near.has(key) && near.get(key).distance <= distance) continue;
      near.set(key, { username: player.username, distance, bot: accountName(account), live: true, lastSeen: null });
    }
  }
  const sightings = byId.has(primaryId) ? await read(`
    SELECT username,distance,last_seen FROM nearby_player_sightings
    WHERE last_seen>=NOW()-($1::int*INTERVAL '1 minute') ORDER BY last_seen DESC LIMIT 20
  `, [NEARBY_RECENT_MINUTES]) || [] : [];
  for (const row of sightings) {
    const key = String(row.username).toLowerCase();
    if (own.has(key) || near.has(key)) continue;
    near.set(key, { username: row.username, distance: Number(row.distance), bot: accountName(byId.get(primaryId)), live: false, lastSeen: row.last_seen });
  }
  const nearby = [...near.values()]
    .sort((a, b) => Number(b.live) - Number(a.live) || (a.live ? a.distance - b.distance : time(b.lastSeen) - time(a.lastSeen)))
    .slice(0, 8);
  if (nearby.length) {
    const listed = await read(`
      SELECT LOWER(near.username) AS key FROM unnest($1::text[]) AS near(username)
      LEFT JOIN LATERAL (
        SELECT player_uuid FROM player_activity activity WHERE LOWER(activity.username)=LOWER(near.username)
        ORDER BY last_seen DESC NULLS LAST LIMIT 1
      ) activity ON TRUE
      WHERE EXISTS(SELECT 1 FROM whitelist entry WHERE ${whitelistMatchSql('entry', 'near.username', 'activity.player_uuid')})
    `, [nearby.map(player => player.username)]);
    const keys = new Set((listed || []).map(row => row.key));
    for (const player of nearby) player.whitelisted = listed ? keys.has(player.username.toLowerCase()) : null;
  }

  const newPlayers = await read(`
    SELECT username,registration_at FROM (
      SELECT DISTINCT ON (COALESCE(player_uuid::text,LOWER(username))) username,registration_at
      FROM player_activity WHERE registration_at>=$1 AND registration_at<=NOW()
      ORDER BY COALESCE(player_uuid::text,LOWER(username)),registration_at
    ) fresh ORDER BY registration_at DESC
  `, [new Date(Math.min(dayStarts.todayStart, now - DAY_MS))]);

  // Pearls and alerts belong to sections only administrators open
  const pearlRows = role === 'admin' ? await read(`
    SELECT username,outcome,finished_at FROM pearl_loader_requests WHERE finished_at>=$1 ORDER BY finished_at DESC
  `, [new Date(Math.min(dayStarts.todayStart, now - DAY_MS))]) : null;
  const lastPearl = role === 'admin' ? await read(`
    SELECT username,finished_at FROM pearl_loader_requests WHERE outcome='completed' ORDER BY finished_at DESC LIMIT 1
  `) : null;
  const alerts = role === 'admin' ? await read(`
    SELECT id::text,event_type,severity,title,message,metadata,last_triggered_at FROM notifications
    WHERE status='active' ORDER BY last_triggered_at DESC LIMIT 20
  `) : null;

  const newToday = (newPlayers || []).filter(row => time(row.registration_at) >= dayStarts.todayStart);
  return {
    observedAt: new Date(now),
    tps: { latest: freshTps, lowestToday: lowestTps?.[0]?.lowest == null ? null : Number(lowestTps[0].lowest) },
    obsidian: obsidianHourly && compareWithYesterday(obsidianHourly, dayStarts, now),
    stone: stoneHourly && compareWithYesterday(stoneHourly, dayStarts, now),
    pearls: pearlRows && {
      today: pearlRows.filter(row => row.outcome === 'completed' && time(row.finished_at) >= dayStarts.todayStart).length,
      last: lastPearl?.[0] ? { username: lastPearl[0].username, at: lastPearl[0].finished_at } : null
    },
    newPlayers: newPlayers && {
      today: newToday.length,
      last: newPlayers[0] ? { username: newPlayers[0].username, at: newPlayers[0].registration_at } : null
    },
    bots,
    supplies,
    nearby,
    alerts: (alerts || []).map(row => ({
      id: row.id, eventType: row.event_type, severity: row.severity, title: row.title, message: row.message,
      accountId: row.metadata?.accountId || primaryId, at: row.last_triggered_at
    })),
    events: foldEvents([
      ...lossEvents(losses),
      ...threats,
      ...tpsDrops(lowTps || []),
      ...(newPlayers || []).filter(row => time(row.registration_at) >= now - DAY_MS)
        .map(row => ({ at: row.registration_at, text: 'New player:', player: row.username })),
      ...(pearlRows || []).filter(row => row.outcome !== 'no_pearl' && time(row.finished_at) >= now - DAY_MS).map(row => ({
        at: row.finished_at, text: row.outcome === 'completed' ? 'Pearl loaded for' : 'Pearl was not loaded for', player: row.username
      }))
    ])
  };
}

module.exports = { compareWithYesterday, foldEvents, lastHourAmount, loadOverview, lossEvents, moduleStatus, supplyForecast, tpsDrops };
