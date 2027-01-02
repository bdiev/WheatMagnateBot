'use strict';

const http = require('node:http');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { pathToFileURL } = require('node:url');
const { Pool } = require('pg');
const { AccountRepository } = require('./accounts/account-repository');
const { AccountRegistry } = require('./accounts/account-registry');
const { normalizeAccountColor, pickUniqueAccountColor } = require('./accounts/account-colors');
const { ensureAccountColumns } = require('./accounts/account-schema');
const { assertModuleAvailable } = require('./accounts/module-policy');
const { runMigrations } = require('./migrations');
const { SseHub, handleSseRequest } = require('./sse');
const { calculateAnalytics, calculateDowntime, calculateHourlyProduction } = require('./obsidian-analytics');
const { getLogRetentionConfig, pruneExpiredLogs } = require('./log-retention');
const { resolveSystemLogType, listSystemLogTypes } = require('./system-log-types');
const { EVENT_TYPES: PUSH_EVENT_TYPES, PUSH_TEST_TYPES, WebPushService } = require('./web-push');
const { buildPlayerMilestones } = require('./player-milestones');
const { buildPlayerActivityPattern, resolveTimeZone } = require('./player-activity-pattern');
const { KILL_AURA_MOBS, normalizeKillAuraTargets } = require('./kill-aura-catalog');
const { drawMapart, parseMapartSchematic } = require('./mapart-schematic');
const { isValidKillAuraRange, normalizeKillAuraRange } = require('./kill-aura-range');
const { createResourceRequestService } = require('./resource-requests');
const { createAreaExplorerService } = require('./area-explorer');
const { HANDOFF_SWEEP_MS, createBotHandoffService } = require('./bot-handoff');
const { createXaeroRegionMapService } = require('./xaero-region-map');
const { createXaeroFilesService } = require('./xaero-files');
const { createVandoraService } = require('./vandora');
const { normalizeGreenChatMessage } = require('./chat-message-normalization');
const { NEW_PLAYER_WINDOW_DAYS, isNewPlayerRegistration } = require('./player-new-status');
const { createMinecraftAvatarLoader } = require('./minecraft-avatar');
const { loadNameMcCapeTexture } = require('./namemc-capes');
const { createPlayerSkinHistoryService } = require('./player-skin-history');
const { dashedMinecraftUuid,resolveMinecraftProfile } = require('./player-profile-identity');
const { whitelistMatchSql } = require('./whitelist-identity');
const {
  normalizePearlKeyword, pearlKeywordProblem, playerPearlHatches, readPearlHatch, savedPearlHatchObject
} = require('./pearl-bases');
const { loadOverview } = require('./overview');
const { ignoredIdentityMatchSql } = require('./ignored-identity');
const { MinecraftIconCache, minecraftIconEtag } = require('./minecraft-icon-cache');
// Generated from minecraft-data (1.21.4): items whose English name doesn't make their id
const ITEM_NAME_IDS = Object.freeze(require('./item-name-ids.json'));
const {
  MUTATING_METHODS, RateLimiter, clientIp, configuredOrigins, requestIsHttps,
  resolveStaticPath, securityHeaders, trustProxyEnabled, validateOrigin, validHost, verifyCsrfToken
} = require('./security');
require('dotenv').config({ path: path.resolve(__dirname, '..', '.env') });

const PORT = Number(process.env.SITE_PORT || process.env.PORT) || 3080;
const PUBLIC_DIR = path.join(__dirname, 'public');
const ITEMS_DIR = path.join(__dirname, 'items');
const FOOD_DIR = path.join(__dirname, 'food');
const LOGOS_DIR = path.join(__dirname, 'logos');
const SKINVIEW3D_BUNDLES_DIR = path.join(__dirname, 'node_modules', 'skinview3d', 'bundles');
// The bot writes its logs under the repository root. The site's own container has no bot
// next to it, so there the folder the site runs in is used.
const BOT_ROOT = fs.existsSync(path.join(__dirname, '..', 'bot.js')) ? path.resolve(__dirname, '..') : process.cwd();
const MINECRAFT_ICON_CACHE_DIR = path.join(__dirname, 'data', 'minecraft-icons');
const DATABASE_URL = process.env.DATABASE_URL;
const SITE_ADMIN_USERNAME = String(process.env.SITE_ADMIN_USERNAME || '').trim();
const SITE_ADMIN_PASSWORD = process.env.SITE_ADMIN_PASSWORD || '';
const ADMIN_BOOTSTRAP_TOKEN = process.env.ADMIN_BOOTSTRAP_TOKEN || '';
const BOOTSTRAP_TOKEN_CONFIGURED = ADMIN_BOOTSTRAP_TOKEN.length >= 32;
const SITE_TRUST_PROXY = trustProxyEnabled();
const SITE_ALLOWED_ORIGINS = configuredOrigins();
const SESSION_COOKIE = 'wm_session';
const SESSION_MAX_AGE_SECONDS = 60 * 60 * 24 * 30;
// New passwords only: existing shorter ones still sign in
const NEW_PASSWORD_MIN_LENGTH = 10;
const USER_ONLINE_WINDOW_SECONDS = 2 * 60;
const USER_ACTIVITY_TOUCH_INTERVAL_SECONDS = 30;
const DEFAULT_MINECRAFT_ACCOUNT_ID = '00000000-0000-4000-8000-000000000001';
const SUPPORTED_TIMEZONES = Object.freeze([...new Set([
  ...(typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : []),
  'UTC', 'Europe/Vilnius'
])].sort((first, second) => first.localeCompare(second)));
const pool = DATABASE_URL
  ? new Pool({ connectionString: DATABASE_URL })
  : null;
const webPushService = new WebPushService({ pool });
const sseHub = new SseHub({
  maxConnectionsPerUser: Number(process.env.SSE_MAX_CONNECTIONS_PER_USER) || 3,
  heartbeatMs: Number(process.env.SSE_HEARTBEAT_MS) || 25_000
});
const LIVE_DASHBOARD_CACHE_MS = Math.max(250, Number(process.env.LIVE_DASHBOARD_CACHE_MS) || 1_000);
const PLAYER_PRESENCE_TIMEOUT_MS = Math.max(15_000, Number(process.env.PLAYER_PRESENCE_TIMEOUT_MS) || 30_000);
// Four missed 30 s playtime checkpoints mean no live bot owns the timer.
const PLAYTIME_CHECKPOINT_STALE_MS = 120_000;
const PLAYER_PRESENCE_SWEEP_MS = Math.max(5_000, Math.min(PLAYER_PRESENCE_TIMEOUT_MS, 15_000));
let databaseEventTimer = null;
let databaseEventPollRunning = false;
let databaseEventState = null;
let lastDatabaseEventErrorAt = 0;
// With nobody connected over SSE the markers only keep server caches fresh,
// so they are polled far less often. The player_activity counters scan the
// whole table and change rarely, so they are refreshed on a slower cadence.
const DATABASE_EVENT_IDLE_POLL_MS = 5_000;
const PLAYER_INFO_ACTIVITY_POLL_MS = 10_000;
let lastDatabaseEventPollAt = 0;
let playerInfoActivityMarker = { value: null, at: 0 };
// Playtime checkpoints touch player_playtime on every join, leave and TAB change.
// On a busy server that is every second, and each event made every open page
// reload its statistics; a playtime-only change is announced this often at most.
const PLAYTIME_EVENT_INTERVAL_MS = 15_000;
let playtimeEventPending = false;
let lastPlayerInfoEventAt = 0;
let logRetentionTimer = null;
let playerPresenceTimer = null;
let liveDashboardCache = null;
let liveDashboardCacheAt = 0;
let liveDashboardRequest = null;
const OVERVIEW_CACHE_MS = 10_000;
const OVERVIEW_LAST_SEEN_MS = 60_000;
const overviewCache = new Map();
let overviewLastSeen = new Map();
let overviewLastSeenAt = 0;
let accountRegistry = null;
let resourceRequestService = null;
let areaExplorerService = null;
let botHandoffService = null;
let botHandoffTimer = null;
let xaeroRegionMapService = null;
let xaeroFilesService = null;
let vandoraService = null;
const loadMinecraftAvatar = createMinecraftAvatarLoader();
const minecraftSkinCache = new Map();
const playerSkinHistory = createPlayerSkinHistoryService({ pool });
const minecraftIconCache = new MinecraftIconCache({
  cacheDir: MINECRAFT_ICON_CACHE_DIR,
  apiKey: process.env.MINECRAFT_ASSET_API_KEY
});
let requestItemCatalogPromise = null;

async function ensureSiteMinecraftProfileIdentity(username, source) {
  if (!pool || !/^[A-Za-z0-9_]{1,16}$/.test(String(username || '').trim())) return null;
  try {
    const existing = await pool.query(`
      SELECT username,player_uuid
      FROM player_activity activity
      WHERE player_uuid IS NOT NULL
        AND (
          LOWER(activity.username)=LOWER($1)
          OR EXISTS (
            SELECT 1 FROM player_name_history history
            WHERE history.player_uuid=activity.player_uuid
              AND LOWER(history.username)=LOWER($1)
          )
        )
      LIMIT 1
    `, [username]);
    if (existing.rows[0]?.player_uuid) {
      return {
        username:existing.rows[0].username,
        uuid:String(existing.rows[0].player_uuid).toLowerCase()
      };
    }

    const profile = await resolveMinecraftProfile(username);
    const uuid = dashedMinecraftUuid(profile?.id);
    if (!uuid) return null;
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`
        INSERT INTO player_name_history(player_uuid,username,first_seen,last_seen)
        VALUES($1::uuid,$2,NOW(),NOW())
        ON CONFLICT(player_uuid,(LOWER(username)))
        DO UPDATE SET username=EXCLUDED.username,last_seen=NOW()
      `, [uuid,profile.name]);
      await client.query(`
        INSERT INTO player_activity(username,player_uuid,registration_at,is_online)
        VALUES($1,$2::uuid,NOW(),FALSE)
        ON CONFLICT(LOWER(username))
        DO UPDATE SET username=EXCLUDED.username,
                      player_uuid=COALESCE(player_activity.player_uuid,EXCLUDED.player_uuid)
      `, [profile.name,uuid]);
      await client.query(`
        UPDATE player_playtime
        SET username=$1,player_uuid=$2::uuid,updated_at=NOW()
        WHERE player_uuid IS NULL AND LOWER(username)=LOWER($1)
          AND NOT EXISTS (
            SELECT 1 FROM player_playtime owned WHERE owned.player_uuid=$2::uuid
          )
      `, [profile.name,uuid]);
      await client.query(`
        UPDATE game_chat_messages
        SET player_uuid=$2::uuid
        WHERE player_uuid IS NULL AND LOWER(username)=LOWER($1)
      `, [profile.name,uuid]);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
    return { username:profile.name,uuid };
  } catch (error) {
    console.warn(`[PlayerProfiles] ${source}: could not resolve ${username}: ${error.message}`);
    return null;
  }
}
const rateLimiter = new RateLimiter();
const STATIC_SECURITY_AUDIT_WINDOW_MS = 10 * 60 * 1000;
const rateLimiterTimer = setInterval(() => rateLimiter.prune(), 60_000);
rateLimiterTimer.unref?.();

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.ttf': 'font/ttf',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2'
};

function isMinecraftSystemUsername(username) {
  return /^(?:server|console)$/i.test(String(username || '').trim());
}

function isFloodProtectionNotice(message) {
  return /^Skipped [0-9]+ (?:message|messages) due to chat flooding\.$/.test(String(message || '').trim());
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

/** sendJson, gzipped (in the background) for a browser that takes it when the answer is big. */
async function sendJsonCompressed(req, res, statusCode, payload) {
  const body = JSON.stringify(payload);
  const headers = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' };
  if (body.length < 32 * 1024 || !/gzip/.test(String(req.headers['accept-encoding'] || ''))) {
    res.writeHead(statusCode, headers);
    res.end(body);
    return;
  }
  const zipped = await new Promise((resolve, reject) => zlib.gzip(body, (error, result) => (error ? reject(error) : resolve(result))));
  res.writeHead(statusCode, { ...headers, 'Content-Encoding': 'gzip', Vary: 'Accept-Encoding', 'Content-Length': zipped.length });
  res.end(zipped);
}

function sendCsv(res, filename, rows) {
  const escape = value => `"${String(value ?? '').replace(/"/g, '""')}"`;
  const body = rows.map(row => row.map(escape).join(',')).join('\n');
  res.writeHead(200, {
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': `attachment; filename="${filename}"`,
    'Cache-Control': 'no-store'
  });
  res.end(`\uFEFF${body}`);
}

function sendDownload(res, filename, contentType, body) {
  res.writeHead(200, { 'Content-Type': contentType, 'Content-Disposition': `attachment; filename="${filename}"`, 'Cache-Control': 'no-store' });
  res.end(body);
}

function resolveObsidianDebugLogPath({ accountId, createdAt } = {}) {
  const safeAccountId = String(accountId || DEFAULT_MINECRAFT_ACCOUNT_ID).trim().toLowerCase();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(safeAccountId)) {
    throw Object.assign(new Error('Invalid Minecraft account ID.'), { statusCode: 400 });
  }
  const occurredAt = new Date(createdAt);
  if (!Number.isFinite(occurredAt.getTime())) {
    throw Object.assign(new Error('Invalid system log date.'), { statusCode: 400 });
  }
  const dateKey = occurredAt.toISOString().slice(0, 10);
  const accountScopedFilePath = path.join(
    BOT_ROOT,
    'data',
    'bots',
    safeAccountId,
    `obsidian-farm-debug-${dateKey}.log`
  );
  const candidatePaths = [accountScopedFilePath];
  if (safeAccountId === DEFAULT_MINECRAFT_ACCOUNT_ID) {
    // The legacy primary runtime wrote logs in the project root. Keep that
    // location as a fallback while preferring the account-scoped location
    // used by the current multi-account runtime.
    candidatePaths.push(path.join(BOT_ROOT, `obsidian_farm_debug-${dateKey}.log`));
  }
  return {
    accountId: safeAccountId,
    dateKey,
    filePath: candidatePaths[0],
    candidatePaths,
    filename: `obsidian-farm-debug-${dateKey}.log`
  };
}

function serializeObsidianDebugLogFallback(entry, rows = []) {
  const occurredAt = new Date(entry?.created_at);
  const debugLogId = String(entry?.details?.debugLogId || '').trim() || null;
  const header = {
    time: Number.isFinite(occurredAt.getTime()) ? occurredAt.toISOString() : new Date().toISOString(),
    event: 'diagnostic_export',
    source: 'database_fallback',
    reason: 'The container-local daily log was unavailable; this export was reconstructed from persisted system logs.',
    accountId: entry?.account_id || null,
    debugLogId,
    notification: entry?.message || null
  };
  const records = rows.map(row => {
    const details = row?.details && typeof row.details === 'object' && !Array.isArray(row.details)
      ? row.details
      : {};
    if (details.event || details.logId) {
      return {
        time: details.time || row.created_at,
        ...details,
        persistedSystemLog: {
          id: row.id == null ? null : String(row.id),
          level: row.level,
          category: row.category,
          message: row.message
        }
      };
    }
    return {
      time: row.created_at,
      event: 'system_log',
      systemLogId: row.id == null ? null : String(row.id),
      level: row.level,
      category: row.category,
      message: row.message,
      details
    };
  });
  return Buffer.from([...records, header].map(record => JSON.stringify(record)).join('\n') + '\n', 'utf8');
}

async function loadObsidianDebugLogFallback(entry) {
  const result = await pool.query(`
    SELECT id, level, category, message, details, created_at
    FROM site_system_logs
    WHERE account_id = $1::uuid
      AND created_at BETWEEN $2::timestamptz - INTERVAL '15 minutes'
                         AND $2::timestamptz + INTERVAL '5 minutes'
      AND category IN ('obsidian_click', 'minecraft_runtime', 'notification')
    ORDER BY created_at ASC, id ASC
    LIMIT 5000
  `, [entry.account_id, entry.created_at]);
  return serializeObsidianDebugLogFallback(entry, result.rows);
}

async function sendObsidianDebugLogForSystemEntry(currentUser, res, rawId) {
  assertAdminUser(currentUser);
  const id = Number(rawId);
  if (!Number.isSafeInteger(id) || id <= 0) {
    throw Object.assign(new Error('Invalid system log entry.'), { statusCode: 400 });
  }
  const result = await pool.query(`
    SELECT category, message, details, account_id, created_at
    FROM site_system_logs
    WHERE id=$1
  `, [id]);
  const entry = result.rows[0];
  if (!entry || entry.category !== 'notification' || entry.details?.eventType !== 'farm_stalled') {
    throw Object.assign(new Error('Obsidian Farm diagnostics are not available for this entry.'), { statusCode: 404 });
  }

  const debugLog = resolveObsidianDebugLogPath({
    accountId: entry.account_id,
    createdAt: entry.created_at
  });
  let selectedFilePath = null;
  let stat = null;
  for (const candidatePath of debugLog.candidatePaths) {
    try {
      const candidateStat = await fs.promises.stat(candidatePath);
      if (!candidateStat.isFile()) continue;
      selectedFilePath = candidatePath;
      stat = candidateStat;
      break;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  if (!selectedFilePath || !stat) {
    const fallback = await loadObsidianDebugLogFallback(entry);
    res.writeHead(200, {
      'Content-Type': 'application/x-ndjson; charset=utf-8',
      'Content-Disposition': `attachment; filename="${debugLog.filename}"`,
      'Content-Length': fallback.length,
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
      'X-Obsidian-Debug-Source': 'database-fallback'
    });
    res.end(fallback);
    return;
  }

  res.writeHead(200, {
    'Content-Type': 'application/x-ndjson; charset=utf-8',
    'Content-Disposition': `attachment; filename="${debugLog.filename}"`,
    'Content-Length': stat.size,
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff'
  });
  const stream = fs.createReadStream(selectedFilePath);
  stream.on('error', () => res.destroy());
  stream.pipe(res);
}

function sendError(res, statusCode, message) {
  sendJson(res, statusCode, { error: message });
}

function displayGameChatMessage(value) {
  return normalizeGreenChatMessage(value);
}

async function sendMinecraftAvatar(res, url) {
  const username = String(url.searchParams.get('username') || '').trim();
  if (!/^[A-Za-z0-9_]{1,16}$/.test(username)) { sendError(res,400,'Invalid Minecraft username.'); return; }
  let compactUuid = String(url.searchParams.get('uuid') || '').replace(/-/g, '').trim().toLowerCase();
  if (compactUuid && !/^[0-9a-f]{32}$/.test(compactUuid)) { sendError(res,400,'Invalid Minecraft UUID.'); return; }
  let textureHash = String(url.searchParams.get('skin') || '').trim().toLowerCase();
  if (textureHash && !/^[a-z0-9_-]{1,128}$/.test(textureHash)) { sendError(res,400,'Invalid Minecraft skin hash.'); return; }
  if (!textureHash && pool) {
    try {
      // Most list/chat heads only have a name. Use the same stored skin as the
      // profile page, instead of asking Mojang again for every such surface.
      if (!compactUuid) {
        const identity = await resolveStoredPlayerIdentity(username);
        compactUuid = String(identity?.player_uuid || '').replace(/-/g, '').toLowerCase();
      }
      if (compactUuid) {
        const currentSkin = await pool.query(`
          SELECT texture_hash FROM player_skin_history
          WHERE player_uuid=$1::uuid
          ORDER BY last_seen DESC,id DESC LIMIT 1
        `, [compactUuid]);
        textureHash = String(currentSkin.rows[0]?.texture_hash || '').toLowerCase();
      }
    } catch { /* Avatar delivery can continue while stored skin history is unavailable. */ }
  }
  try {
    const { body } = await loadMinecraftAvatar({ username, uuid: compactUuid, textureHash });
    res.writeHead(200,{'Content-Type':'image/png','Cache-Control':'public, no-cache','Content-Length':body.length}); res.end(body); return;
  } catch { /* Do not cache a provider outage as a successful default head. */ }
  sendError(res,502,'Minecraft avatar is temporarily unavailable.');
}

async function resolveStoredPlayerIdentity(username) {
  const result = await pool.query(`
    SELECT pa.username,pa.player_uuid
    FROM player_activity pa
    WHERE LOWER(pa.username)=LOWER($1)
       OR EXISTS (
         SELECT 1 FROM player_name_history pnh
         WHERE pnh.player_uuid=pa.player_uuid AND LOWER(pnh.username)=LOWER($1)
       )
    ORDER BY CASE WHEN LOWER(pa.username)=LOWER($1) THEN 0 ELSE 1 END,
             pa.is_online DESC,COALESCE(pa.last_seen,pa.last_online) DESC NULLS LAST,pa.id DESC
    LIMIT 1
  `, [username]);
  return result.rows[0] || null;
}

async function readPlayerSkinHistory(identity, { refreshFailed = false, currentCapeHash } = {}) {
  const [skinResult, capeResult] = await Promise.all([
    pool.query(`
      SELECT texture_hash,model,cape_hash,first_seen,last_seen
      FROM player_skin_history
      WHERE player_uuid=$1::uuid
      ORDER BY last_seen DESC,id DESC
      LIMIT 100
    `, [identity.player_uuid]),
    pool.query(`
      SELECT cape_hash,cape_name,cape_source,first_seen,last_seen
      FROM player_cape_history
      WHERE player_uuid=$1::uuid
      ORDER BY last_seen DESC,id DESC
      LIMIT 100
    `, [identity.player_uuid])
  ]);
  const resolvedCurrentCapeHash = currentCapeHash === undefined
    ? (skinResult.rows[0]?.cape_hash || null)
    : currentCapeHash;
  const displayCapeRows = [...capeResult.rows];
  displayCapeRows.sort((first,second) => Number(second.cape_hash === resolvedCurrentCapeHash) - Number(first.cape_hash === resolvedCurrentCapeHash));
  return {
    username: identity.username,
    uuid: identity.player_uuid,
    refreshFailed,
    currentCapeHash:resolvedCurrentCapeHash,
    skins: skinResult.rows.map(row => ({
      hash: row.texture_hash,
      model: row.model === 'slim' ? 'slim' : 'classic',
      firstSeen: row.first_seen,
      lastSeen: row.last_seen,
      textureUrl: `/api/minecraft-skin/${encodeURIComponent(row.texture_hash)}.png`,
      capeUrl: row.cape_hash ? `/api/minecraft-cape/${encodeURIComponent(row.cape_hash)}.png` : null
    })),
    capes: displayCapeRows.map(row => ({
      hash: row.cape_hash,
      name: row.cape_name || null,
      source: row.cape_source,
      firstSeen: row.first_seen,
      lastSeen: row.last_seen,
      textureUrl: `/api/minecraft-cape/${encodeURIComponent(row.cape_hash)}.png`
    }))
  };
}

async function getPlayerSkins(url) {
  const requestedUsername = String(url.searchParams.get('username') || '').trim();
  if (!/^[A-Za-z0-9_]{1,16}$/.test(requestedUsername)) {
    throw Object.assign(new Error('Invalid Minecraft username.'), { statusCode:400 });
  }
  const identity = await resolveStoredPlayerIdentity(requestedUsername);
  if (!identity?.player_uuid) throw Object.assign(new Error('Player has no known Minecraft UUID.'), { statusCode:404 });

  let currentCapeHash = null;
  let refreshFailed = false;
  try {
    currentCapeHash = await playerSkinHistory.refreshOnce(identity);
  } catch {
    refreshFailed = true;
  }
  return readPlayerSkinHistory(identity,{ refreshFailed,currentCapeHash });
}

async function sendMinecraftSkin(req, res, textureHash) {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(textureHash)) { sendError(res,404,'Minecraft skin not found.'); return; }
  const cached = minecraftSkinCache.get(textureHash);
  if (cached && Date.now()-cached.storedAt < 6*60*60_000) {
    res.writeHead(200,{'Content-Type':'image/png','Cache-Control':'private, max-age=21600','Content-Length':cached.body.length});
    res.end(req.method === 'HEAD' ? undefined : cached.body);
    return;
  }
  const result = await pool.query(`
    SELECT texture_url FROM player_skin_history
    WHERE texture_hash=$1 ORDER BY last_seen DESC LIMIT 1
  `, [textureHash]);
  if (!result.rowCount) { sendError(res,404,'Minecraft skin not found.'); return; }
  let textureUrl;
  try {
    textureUrl = new URL(result.rows[0].texture_url);
    if (textureUrl.protocol !== 'https:' || textureUrl.hostname !== 'textures.minecraft.net') throw new Error('invalid');
  } catch { sendError(res,404,'Minecraft skin not found.'); return; }
  const response = await fetch(textureUrl,{signal:AbortSignal.timeout(8_000),headers:{Accept:'image/png'}});
  if (!response.ok) { sendError(res,502,'Minecraft skin is temporarily unavailable.'); return; }
  const body = Buffer.from(await response.arrayBuffer());
  const hasPngSignature = body.length >= 8 && body.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
  if (!hasPngSignature || body.length > 256*1024) { sendError(res,502,'Minecraft skin is invalid.'); return; }
  minecraftSkinCache.set(textureHash,{body,storedAt:Date.now()});
  if (minecraftSkinCache.size > 200) minecraftSkinCache.delete(minecraftSkinCache.keys().next().value);
  res.writeHead(200,{'Content-Type':'image/png','Cache-Control':'private, max-age=21600','Content-Length':body.length,'X-Content-Type-Options':'nosniff'});
  res.end(req.method === 'HEAD' ? undefined : body);
}

async function sendMinecraftCape(req, res, capeHash) {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(capeHash)) { sendError(res,404,'Minecraft cape not found.'); return; }
  const cacheKey = `cape:${capeHash}`;
  const cached = minecraftSkinCache.get(cacheKey);
  if (cached && Date.now()-cached.storedAt < 6*60*60_000) {
    res.writeHead(200,{'Content-Type':'image/png','Cache-Control':'private, max-age=21600','Content-Length':cached.body.length});
    res.end(req.method === 'HEAD' ? undefined : cached.body);
    return;
  }
  const result = await pool.query(`
    SELECT cape_url,cape_source FROM player_cape_history
    WHERE cape_hash=$1 ORDER BY last_seen DESC LIMIT 1
  `, [capeHash]);
  if (!result.rowCount) { sendError(res,404,'Minecraft cape not found.'); return; }
  if (result.rows[0].cape_source === 'namemc') {
    try {
      const cape = await loadNameMcCapeTexture(pool,capeHash);
      res.writeHead(200,{'Content-Type':'image/png','Cache-Control':'private, max-age=86400','Content-Length':cape.length,'X-Content-Type-Options':'nosniff'});
      res.end(req.method === 'HEAD' ? undefined : cape);
    } catch {
      sendError(res,502,'NameMC cape is temporarily unavailable.');
    }
    return;
  }
  let capeUrl;
  try {
    capeUrl = new URL(result.rows[0].cape_url);
    if (capeUrl.protocol !== 'https:' || capeUrl.hostname !== 'textures.minecraft.net') throw new Error('invalid');
  } catch { sendError(res,404,'Minecraft cape not found.'); return; }
  const response = await fetch(capeUrl,{signal:AbortSignal.timeout(8_000),headers:{Accept:'image/png'}});
  if (!response.ok) { sendError(res,502,'Minecraft cape is temporarily unavailable.'); return; }
  const body = Buffer.from(await response.arrayBuffer());
  const hasPngSignature = body.length >= 8 && body.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
  if (!hasPngSignature || body.length > 256*1024) { sendError(res,502,'Minecraft cape is invalid.'); return; }
  minecraftSkinCache.set(cacheKey,{body,storedAt:Date.now()});
  if (minecraftSkinCache.size > 200) minecraftSkinCache.delete(minecraftSkinCache.keys().next().value);
  res.writeHead(200,{'Content-Type':'image/png','Cache-Control':'private, max-age=21600','Content-Length':body.length,'X-Content-Type-Options':'nosniff'});
  res.end(req.method === 'HEAD' ? undefined : body);
}

async function sendMinecraftIcon(req, res, type, id) {
  const icon = await minecraftIconCache.get(type, id);
  const etag = minecraftIconEtag(icon.body);
  const headers = {
    'Content-Type': 'image/png',
    'Content-Length': icon.body.length,
    'Cache-Control': 'public, max-age=86400, stale-while-revalidate=604800',
    'X-Minecraft-Icon-Cache': icon.cacheStatus,
    ETag: etag
  };
  if (req.headers['if-none-match'] === etag) {
    res.writeHead(304, headers);
    res.end();
    return;
  }
  res.writeHead(200, headers);
  res.end(req.method === 'HEAD' ? undefined : icon.body);
}

function publicError(err) {
  const statusCode = Number(err?.statusCode) || 500;
  return { statusCode, message: statusCode >= 500 ? 'Internal server error.' : (err?.message || 'Request failed.') };
}

function parseCookies(req) {
  return String(req.headers.cookie || '')
    .split(';')
    .map(part => part.trim())
    .filter(Boolean)
    .reduce((cookies, part) => {
      const index = part.indexOf('=');
      if (index === -1) return cookies;
      try { cookies[decodeURIComponent(part.slice(0, index))] = decodeURIComponent(part.slice(index + 1)); } catch { /* Ignore malformed cookies. */ }
      return cookies;
    }, {});
}

function setSessionCookie(req, res, token) {
  const secure = requestIsHttps(req, SITE_TRUST_PROXY) ? '; Secure' : '';
  res.setHeader('Set-Cookie', `${SESSION_COOKIE}=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_MAX_AGE_SECONDS}${secure}`);
}

function clearSessionCookie(req, res) {
  const secure = requestIsHttps(req, SITE_TRUST_PROXY) ? '; Secure' : '';
  res.setHeader('Set-Cookie', `${SESSION_COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${secure}`);
}

function hashToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function csrfTokenForSessionHash(sessionHash) {
  if (!sessionHash) return null;
  return crypto.createHash('sha256')
    .update('wheatmagnate-csrf:')
    .update(String(sessionHash))
    .digest('base64url');
}

function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt:${salt}:${hash}`;
}

function verifyPassword(password, storedHash) {
  const [method, salt, hash] = String(storedHash || '').split(':');
  if (method !== 'scrypt' || !salt || !hash) return false;
  const actual = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(hash, 'hex');
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

function readJsonBody(req, maxBytes = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', chunk => {
      body += chunk;
      if (body.length > maxBytes) {
        reject(Object.assign(new Error('Request body is too large.'), { statusCode: 413 }));
        req.destroy();
      }
    });
    req.on('end', () => {
      if (!body) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(body));
      } catch {
        reject(Object.assign(new Error('Invalid JSON body.'), { statusCode: 400 }));
      }
    });
    req.on('error', reject);
  });
}

function assertDatabase() {
  if (!pool) {
    const err = new Error('DATABASE_URL is not configured on the server.');
    err.statusCode = 503;
    throw err;
  }
}

async function recordSystemLog({ level = 'info', category = 'site', actor = null, message = '', details = null, accountId = null } = {}) {
  if (!pool || !message) return;
  const safeLevel = ['debug', 'info', 'warn', 'error', 'audit'].includes(level) ? level : 'info';
  const safeCategory = String(category || 'site').trim().slice(0, 64) || 'site';
  const safeActor = actor ? String(actor).trim().slice(0, 64) : null;
  try {
    await pool.query(`
      INSERT INTO site_system_logs (level, category, actor_username, message, details, account_id)
      VALUES ($1, $2, $3, $4, $5, COALESCE($6::uuid, '00000000-0000-4000-8000-000000000001'::uuid))
    `, [safeLevel, safeCategory, safeActor, String(message).slice(0, 2000), details || null, accountId]);
  } catch (err) {
    console.error('[SiteLog] Failed to write system log:', err.message);
  }
}

function toInt(value, fallback = 0) {
  // Number(null) is 0 (finite), so a missing query param would silently
  // coerce to 0 instead of falling back - collapsing e.g. a default page
  // size of 250 down to Math.max(1, 0) = 1. Treat "absent" as absent.
  if (value === null || value === undefined || value === '') return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function formatSeconds(seconds) {
  let left = Math.max(0, Math.floor(Number(seconds) || 0));
  const days = Math.floor(left / 86400);
  left %= 86400;
  const hours = Math.floor(left / 3600);
  left %= 3600;
  const minutes = Math.floor(left / 60);
  const parts = [];
  if (!days && !hours && !minutes) return `${left}s`;
  if (days) parts.push(`${days}d`);
  if (hours || days) parts.push(`${hours}h`);
  parts.push(`${minutes}m`);
  return parts.join(' ');
}

function parsePlaytimeSeconds(value) {
  const input = String(value || '')
    .trim()
    // A copied !pt response can include punctuation and the player's rank.
    .replace(/\s*\[\d+\s*\/\s*\d+\]\s*$/, '')
    .replace(/[.!]\s*$/, '')
    .trim();
  if (!input) return null;

  const units = {
    d: 86400, day: 86400, days: 86400,
    h: 3600, hour: 3600, hours: 3600,
    m: 60, min: 60, mins: 60, minute: 60, minutes: 60,
    s: 1, sec: 1, secs: 1, second: 1, seconds: 1
  };
  let total = 0;
  let matches = 0;
  const tokenPattern = /(\d+)\s*(days?|d|hours?|h|minutes?|mins?|m|seconds?|secs?|s)\b/gi;
  const remainder = input.replace(tokenPattern, (_, amount, unit) => {
    total += Number(amount) * units[unit.toLowerCase()];
    matches += 1;
    return '';
  }).replace(/[\s,]+/g, '');

  return matches > 0 && !remainder && Number.isSafeInteger(total) ? total : null;
}

function parseRegistrationDate(value) {
  const match = String(value || '').trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{2}):(\d{2})$/);
  if (!match) return null;
  const [, month, day, year, hour, minute, second] = match.map(Number);
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (!Number.isFinite(date.getTime())) return null;
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day ||
    date.getUTCHours() !== hour ||
    date.getUTCMinutes() !== minute ||
    date.getUTCSeconds() !== second
  ) {
    return null;
  }
  return date;
}

function toNumber(value, fallback = 0) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function compactFarmState(row = {}) {
  const sessionStartedAt = row.session_started_at || null;
  const sessionSeconds = sessionStartedAt
    ? Math.max(0, Math.floor((Date.now() - new Date(sessionStartedAt).getTime()) / 1000))
    : 0;
  const sessionMined = toInt(row.session_mined);
  const retiredPickaxes = toInt(row.retired_pickaxes);
  const retiredPickaxeBlocks = toInt(row.retired_pickaxe_blocks);

  return {
    sessionMined,
    totalMined: toInt(row.total_mined),
    desiredEnabled: Boolean(row.desired_enabled),
    sessionStartedAt,
    sessionSeconds,
    sessionDuration: formatSeconds(sessionSeconds),
    sessionPerMinute: sessionSeconds > 0 ? Number(((sessionMined / sessionSeconds) * 60).toFixed(1)) : 0,
    sessionPerHour: sessionSeconds > 0 ? Math.round((sessionMined / sessionSeconds) * 3600) : 0,
    retiredPickaxes,
    retiredPickaxeBlocks,
    blocksPerPickaxe: retiredPickaxes > 0 ? Math.round(retiredPickaxeBlocks / retiredPickaxes) : null,
    target: {
      x: row.target_x == null ? null : toInt(row.target_x),
      y: row.target_y == null ? null : toInt(row.target_y),
      z: row.target_z == null ? null : toInt(row.target_z),
      radius: row.target_radius == null ? null : toInt(row.target_radius)
    },
    updatedAt: row.updated_at || null
  };
}

function normalizeItemName(name) {
  return String(name || '')
    .replace(/_/g, ' ')
    .replace(/\b\w/g, char => char.toUpperCase());
}

function normalizeItemIconName(fileName) {
  return path.basename(fileName, path.extname(fileName))
    .replace(/\s+\(\d+\)$/g, '')
    .replace(/[^a-zA-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toLowerCase();
}

async function getItemIcons() {
  const icons = {};

  const addIconsFromDirectory = async (directory, publicPrefix) => {
    const entries = await fs.promises.readdir(directory, { withFileTypes: true }).catch(() => []);
    entries
      .filter(entry => entry.isFile() && /\.(png|jpe?g|webp)$/i.test(entry.name))
      .sort((a, b) => a.name.localeCompare(b.name))
      .forEach(entry => {
        const key = normalizeItemIconName(entry.name);
        if (!key || icons[key]) return;
        icons[key] = `${publicPrefix}/${encodeURIComponent(entry.name)}`;
      });
  };

  await addIconsFromDirectory(ITEMS_DIR, '/items');
  await addIconsFromDirectory(FOOD_DIR, '/food');

  // Item names as the game shows them whose id is something else: "Ward Armor Trim" is ward_armor_trim_smithing_template
  return { icons, names: ITEM_NAME_IDS };
}

async function getRequestItemCatalog() {
  if (!requestItemCatalogPromise) {
    const nonItemAssets = new Set(['icon_search', 'moon', 'muted', 'unmuted']);
    requestItemCatalogPromise = getItemIcons()
      .then(({ icons }) => Object.entries(icons)
        .filter(([key]) => !nonItemAssets.has(key))
        .map(([key, iconUrl]) => ({ key, name: normalizeItemName(key), iconUrl }))
        .sort((first, second) => first.name.localeCompare(second.name)))
      .catch(error => {
        requestItemCatalogPromise = null;
        throw error;
      });
  }
  return requestItemCatalogPromise;
}

function summarizeSupplyLocation(location) {
  const items = Array.isArray(location?.allItems) ? location.allItems : [];
  const foodCount = toInt(location?.foodCount);
  const pickaxes = Array.isArray(location?.pickaxes) ? location.pickaxes : [];
  const usablePickaxeCount = toInt(location?.usablePickaxeCount);
  const totalItems = items.reduce((sum, item) => sum + toInt(item.count), 0);

  return {
    foodCount,
    pickaxeCount: pickaxes.length,
    usablePickaxeCount,
    totalItems,
    items: items
      .map(item => ({
        name: item.name,
        displayName: item.displayName || null,
        label: normalizeItemName(item.name),
        count: toInt(item.count),
        slot: item.slot == null ? null : toInt(item.slot),
        enchantments: Array.isArray(item.enchantments)
          ? item.enchantments.map(enchant => ({
              name: String(enchant.name || '').replace(/^minecraft:/, ''),
              level: toInt(enchant.level ?? enchant.lvl, 1)
            })).filter(enchant => enchant.name)
          : [],
        remainingPercent: item.remainingPercent == null ? null : toNumber(item.remainingPercent),
        usable: item.usable
      }))
      .sort((a, b) => a.label.localeCompare(b.label))
  };
}

function normalizeSupplySnapshot(row) {
  const supplies = row?.supplies || null;
  if (!supplies) {
    return {
      hasSnapshot: false,
      observedAt: null,
      updatedAt: null,
      inventory: null,
      barrel: null,
      barrelError: 'No supply snapshot has been recorded yet.'
    };
  }

  return {
    hasSnapshot: true,
    observedAt: supplies.observedAt || row.observed_at || null,
    updatedAt: row.updated_at || null,
    inventory: summarizeSupplyLocation(supplies.inventory),
    barrel: supplies.barrel ? summarizeSupplyLocation(supplies.barrel) : null,
    barrelError: supplies.barrelError || null
  };
}

// The activity row a whitelist entry `w` refers to (see whitelist-identity.js).
const WHITELIST_ACTIVITY_LATERAL_SQL = `
  SELECT activity.username, activity.player_uuid, activity.is_online
  FROM player_activity activity
  WHERE ${whitelistMatchSql('w', 'activity.username', 'activity.player_uuid')}
  ORDER BY activity.is_online DESC,
           COALESCE(activity.last_seen, activity.last_online) DESC NULLS LAST, activity.id DESC
  LIMIT 1
`;

// Whitelist entries are keyed by player UUID (see migration 061). A fresh
// database creates the table after migrations run, so the column and indexes
// are also ensured here.
async function ensureWhitelistIdentitySchema(database) {
  await database.query('ALTER TABLE whitelist ADD COLUMN IF NOT EXISTS player_uuid UUID');
  await database.query('ALTER TABLE whitelist DROP CONSTRAINT IF EXISTS whitelist_username_key');
  await database.query('DROP INDEX IF EXISTS whitelist_username_lower_idx');
  await database.query(`CREATE UNIQUE INDEX IF NOT EXISTS whitelist_player_uuid_unique_idx
    ON whitelist (player_uuid) WHERE player_uuid IS NOT NULL`);
  await database.query(`CREATE UNIQUE INDEX IF NOT EXISTS whitelist_legacy_username_lower_idx
    ON whitelist (LOWER(username)) WHERE player_uuid IS NULL`);
}

async function ensureOptionalTables() {
  if (!pool) return;
  await runMigrations(pool);
  await pool.query(`INSERT INTO obsidian_farm_analytics_settings(id,timezone,daily_report_enabled,daily_report_hour)
    VALUES(1,$1,$2,$3) ON CONFLICT(id) DO NOTHING`, [
    process.env.OBSIDIAN_ANALYTICS_TIMEZONE || 'Europe/Vilnius',
    process.env.OBSIDIAN_DAILY_REPORT_ENABLED !== 'false',
    Math.max(0, Math.min(23, Number(process.env.OBSIDIAN_DAILY_REPORT_HOUR ?? 9)))
  ]);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS site_users (
      id BIGSERIAL PRIMARY KEY,
      username VARCHAR(64) UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      role VARCHAR(20) NOT NULL DEFAULT 'user',
      status VARCHAR(20) NOT NULL DEFAULT 'approved',
      approved_by BIGINT REFERENCES site_users(id) ON DELETE SET NULL,
      approved_at TIMESTAMPTZ,
      last_seen_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query(`ALTER TABLE site_users ADD COLUMN IF NOT EXISTS role VARCHAR(20) NOT NULL DEFAULT 'user'`);
  await pool.query(`ALTER TABLE site_users ADD COLUMN IF NOT EXISTS status VARCHAR(20) NOT NULL DEFAULT 'approved'`);
  await pool.query(`ALTER TABLE site_users ADD COLUMN IF NOT EXISTS approved_by BIGINT REFERENCES site_users(id) ON DELETE SET NULL`);
  await pool.query(`ALTER TABLE site_users ADD COLUMN IF NOT EXISTS approved_at TIMESTAMPTZ`);
  await pool.query(`ALTER TABLE site_users ADD COLUMN IF NOT EXISTS last_seen_at TIMESTAMPTZ`);
  await pool.query(`
    CREATE UNIQUE INDEX IF NOT EXISTS site_users_username_lower_idx
    ON site_users (LOWER(username))
  `);
  await pool.query(`DO $$ BEGIN
    IF to_regclass('public.push_subscriptions') IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM pg_constraint WHERE conname='push_subscriptions_user_fk'
    ) THEN
      ALTER TABLE push_subscriptions ADD CONSTRAINT push_subscriptions_user_fk
        FOREIGN KEY(user_id) REFERENCES site_users(id) ON DELETE CASCADE;
    END IF;
  END $$`);
  await pool.query(`DO $$ BEGIN
    IF to_regclass('public.site_navigation_preferences') IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM pg_constraint WHERE conname='site_navigation_preferences_user_fk'
    ) THEN
      ALTER TABLE site_navigation_preferences ADD CONSTRAINT site_navigation_preferences_user_fk
        FOREIGN KEY(user_id) REFERENCES site_users(id) ON DELETE CASCADE;
    END IF;
  END $$`);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS site_sessions (
      token_hash TEXT PRIMARY KEY,
      user_id BIGINT NOT NULL REFERENCES site_users(id) ON DELETE CASCADE,
      csrf_token_hash TEXT,
      expires_at TIMESTAMPTZ NOT NULL,
      last_active_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query(`ALTER TABLE site_sessions ADD COLUMN IF NOT EXISTS csrf_token_hash TEXT`);
  await pool.query(`ALTER TABLE site_sessions ADD COLUMN IF NOT EXISTS last_active_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS site_security_state (
      key TEXT PRIMARY KEY,
      value JSONB NOT NULL DEFAULT '{}'::jsonb,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS site_sessions_user_id_idx ON site_sessions (user_id)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS site_sessions_user_activity_idx ON site_sessions (user_id,last_active_at DESC)`);
  await pool.query(`DELETE FROM site_sessions WHERE expires_at <= NOW()`);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS ignored_users (
      id SERIAL PRIMARY KEY,
      username VARCHAR(255) NOT NULL,
      player_uuid UUID,
      added_by VARCHAR(255),
      added_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);
    await pool.query('CREATE UNIQUE INDEX IF NOT EXISTS ignored_users_player_uuid_unique_idx ON ignored_users (player_uuid) WHERE player_uuid IS NOT NULL');
    await pool.query('CREATE UNIQUE INDEX IF NOT EXISTS ignored_users_legacy_username_lower_idx ON ignored_users (LOWER(username)) WHERE player_uuid IS NULL');
  await pool.query(`
    CREATE TABLE IF NOT EXISTS whitelist (
      id SERIAL PRIMARY KEY,
      username VARCHAR(255) NOT NULL,
      player_uuid UUID,
      added_by VARCHAR(255),
      added_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await ensureWhitelistIdentitySchema(pool);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS player_activity (
      id SERIAL PRIMARY KEY,
      username VARCHAR(255) UNIQUE NOT NULL,
      last_seen TIMESTAMP,
      last_online TIMESTAMP,
      online_since TIMESTAMPTZ,
      presence_observed_at TIMESTAMPTZ,
      registration_at TIMESTAMPTZ,
      is_online BOOLEAN DEFAULT FALSE,
      admin_notes TEXT,
      admin_tags TEXT[] NOT NULL DEFAULT '{}'::text[],
      pearl_hatch_x INTEGER,
      pearl_hatch_y INTEGER,
      pearl_hatch_z INTEGER
    )
  `);
  await pool.query(`ALTER TABLE player_activity ALTER COLUMN last_seen DROP DEFAULT`);
  await pool.query(`ALTER TABLE player_activity ALTER COLUMN last_online DROP DEFAULT`);
  await pool.query(`ALTER TABLE player_activity ADD COLUMN IF NOT EXISTS registration_at TIMESTAMPTZ`);
  await pool.query(`ALTER TABLE player_activity ADD COLUMN IF NOT EXISTS presence_observed_at TIMESTAMPTZ`);
  await pool.query(`ALTER TABLE player_activity ADD COLUMN IF NOT EXISTS observed_message_count BIGINT CHECK (observed_message_count >= 0)`);
  await pool.query(`ALTER TABLE player_activity ADD COLUMN IF NOT EXISTS observed_message_count_at TIMESTAMPTZ`);
  await pool.query(`ALTER TABLE player_activity ADD COLUMN IF NOT EXISTS admin_notes TEXT`);
  await pool.query(`ALTER TABLE player_activity ADD COLUMN IF NOT EXISTS admin_tags TEXT[] NOT NULL DEFAULT '{}'::text[]`);
  await pool.query(`ALTER TABLE player_activity ADD COLUMN IF NOT EXISTS pearl_hatch_x INTEGER`);
  await pool.query(`ALTER TABLE player_activity ADD COLUMN IF NOT EXISTS pearl_hatch_y INTEGER`);
  await pool.query(`ALTER TABLE player_activity ADD COLUMN IF NOT EXISTS pearl_hatch_z INTEGER`);
  await pool.query(`ALTER TABLE player_activity ADD COLUMN IF NOT EXISTS pearl_hatches JSONB NOT NULL DEFAULT '{}'::jsonb`);
  await pool.query(`
    UPDATE player_activity
    SET registration_at = COALESCE(last_online, last_seen, NOW())
    WHERE registration_at IS NULL
  `);
  await pool.query(`
    WITH ranked AS (
      SELECT
        id,
        LOWER(username) AS username_key,
        ROW_NUMBER() OVER (
          PARTITION BY LOWER(username)
          ORDER BY is_online DESC, COALESCE(last_seen, last_online, registration_at) DESC NULLS LAST, id DESC
        ) AS rn,
        MAX(last_seen) OVER (PARTITION BY LOWER(username)) AS merged_last_seen,
        MAX(last_online) OVER (PARTITION BY LOWER(username)) AS merged_last_online,
        MIN(registration_at) OVER (PARTITION BY LOWER(username)) AS merged_registration_at,
        BOOL_OR(is_online) OVER (PARTITION BY LOWER(username)) AS merged_is_online
      FROM player_activity
    ),
    updated AS (
      UPDATE player_activity pa
      SET last_seen = ranked.merged_last_seen,
          last_online = ranked.merged_last_online,
          registration_at = ranked.merged_registration_at,
          is_online = ranked.merged_is_online
      FROM ranked
      WHERE pa.id = ranked.id
        AND ranked.rn = 1
      RETURNING pa.id
    )
    DELETE FROM player_activity pa
    USING ranked
    WHERE pa.id = ranked.id
      AND ranked.rn > 1
  `);
  await pool.query(`
    CREATE UNIQUE INDEX IF NOT EXISTS player_activity_username_lower_unique_idx
    ON player_activity (LOWER(username))
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS game_chat_messages (
      id BIGSERIAL PRIMARY KEY,
      username VARCHAR(255) NOT NULL,
      player_uuid UUID,
      message TEXT NOT NULL,
      message_count INTEGER NOT NULL DEFAULT 1,
      is_visible BOOLEAN NOT NULL DEFAULT TRUE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS game_chat_messages_created_at_idx
    ON game_chat_messages (created_at DESC)
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS site_game_chat_outbox (
      id BIGSERIAL PRIMARY KEY,
      sender_username VARCHAR(64) NOT NULL,
      message TEXT NOT NULL,
      status VARCHAR(20) NOT NULL DEFAULT 'pending',
      error TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      sent_at TIMESTAMPTZ
    )
  `);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS site_game_chat_outbox_status_created_idx
    ON site_game_chat_outbox (status, created_at)
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS site_whisper_messages (
      id BIGSERIAL PRIMARY KEY,
      account_id UUID NOT NULL DEFAULT '00000000-0000-4000-8000-000000000001'::uuid,
      player_username VARCHAR(255) NOT NULL,
      direction VARCHAR(16) NOT NULL CHECK (direction IN ('incoming', 'outgoing')),
      site_username VARCHAR(64),
      message TEXT NOT NULL,
      delivery_status VARCHAR(16) NOT NULL DEFAULT 'delivered'
        CHECK (delivery_status IN ('sent', 'delivered')),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query(`
    ALTER TABLE site_whisper_messages
    ADD COLUMN IF NOT EXISTS delivery_status VARCHAR(16) NOT NULL DEFAULT 'delivered'
  `);
  await pool.query(`ALTER TABLE site_whisper_messages ADD COLUMN IF NOT EXISTS account_id UUID NOT NULL DEFAULT '00000000-0000-4000-8000-000000000001'::uuid`);
  await pool.query(`
    DO $$
    BEGIN
      IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'site_whisper_messages_delivery_status_check'
      ) THEN
        ALTER TABLE site_whisper_messages
        ADD CONSTRAINT site_whisper_messages_delivery_status_check
        CHECK (delivery_status IN ('sent', 'delivered'));
      END IF;
    END $$;
  `);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS site_whisper_messages_player_created_idx
    ON site_whisper_messages (LOWER(player_username), created_at DESC)
  `);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS site_whisper_messages_site_player_created_idx
    ON site_whisper_messages (LOWER(site_username), LOWER(player_username), created_at DESC)
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS site_whisper_read_state (
      site_user_id BIGINT NOT NULL REFERENCES site_users(id) ON DELETE CASCADE,
      account_id UUID NOT NULL DEFAULT '00000000-0000-4000-8000-000000000001'::uuid,
      player_key VARCHAR(32) NOT NULL,
      player_username VARCHAR(255) NOT NULL,
      last_read_message_id BIGINT NOT NULL DEFAULT 0,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (site_user_id,account_id,player_key)
    )
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS bot_commands (
      id BIGSERIAL PRIMARY KEY,
      source VARCHAR(32) NOT NULL,
      requested_by VARCHAR(255),
      command_type VARCHAR(64) NOT NULL,
      payload JSONB NOT NULL DEFAULT '{}'::jsonb,
      status VARCHAR(20) NOT NULL DEFAULT 'pending',
      result JSONB,
      error TEXT,
      account_id UUID NOT NULL DEFAULT '00000000-0000-4000-8000-000000000001' REFERENCES bot_accounts(id),
      locked_by VARCHAR(128),
      lease_expires_at TIMESTAMPTZ,
      attempt_count INTEGER NOT NULL DEFAULT 0,
      idempotency_key VARCHAR(128),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      started_at TIMESTAMPTZ,
      finished_at TIMESTAMPTZ
    )
  `);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS bot_commands_status_created_idx
    ON bot_commands (status, created_at)
  `);
  await pool.query(`ALTER TABLE bot_commands
    ADD COLUMN IF NOT EXISTS locked_by VARCHAR(128),
    ADD COLUMN IF NOT EXISTS lease_expires_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS attempt_count INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS idempotency_key VARCHAR(128)`);
  await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS bot_commands_account_idempotency_idx
    ON bot_commands(account_id,idempotency_key) WHERE idempotency_key IS NOT NULL`);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS site_system_logs (
      id BIGSERIAL PRIMARY KEY,
      level VARCHAR(16) NOT NULL DEFAULT 'info',
      category VARCHAR(64) NOT NULL DEFAULT 'site',
      actor_username VARCHAR(64),
      message TEXT NOT NULL,
      details JSONB,
      account_id UUID,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query(`ALTER TABLE site_system_logs ADD COLUMN IF NOT EXISTS account_id UUID`);
  await pool.query(`ALTER TABLE site_system_logs SET (
    autovacuum_vacuum_scale_factor = 0.02,
    autovacuum_vacuum_threshold = 500,
    autovacuum_analyze_scale_factor = 0.05,
    autovacuum_analyze_threshold = 500,
    toast.autovacuum_vacuum_scale_factor = 0.02,
    toast.autovacuum_vacuum_threshold = 500
  )`);
  await pool.query(`CREATE INDEX IF NOT EXISTS site_system_logs_account_created_idx ON site_system_logs (account_id, created_at DESC)`);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS site_system_logs_created_at_idx
    ON site_system_logs (created_at DESC)
  `);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS site_system_logs_level_created_idx
    ON site_system_logs (level, created_at DESC)
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS admin_settings (
      key TEXT PRIMARY KEY,
      value JSONB NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS bot_status_snapshots (
      id SMALLINT PRIMARY KEY CHECK (id = 1),
      status JSONB NOT NULL,
      observed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS obsidian_farm_supply_snapshot (
      id SMALLINT PRIMARY KEY CHECK (id = 1),
      supplies JSONB NOT NULL,
      observed_at TIMESTAMPTZ,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS obsidian_farm_hourly (
      bucket TIMESTAMPTZ PRIMARY KEY,
      mined BIGINT NOT NULL DEFAULT 0 CHECK (mined >= 0),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await ensureAccountColumns(pool);
}

async function getSummary() {
  assertDatabase();

  const [
    players,
    farm,
    todayObsidian,
    latestTps,
    avgTps,
    nearby,
    chat
  ] = await Promise.all([
    pool.query(`
      SELECT
        COUNT(*)::int AS total,
        COUNT(*) FILTER (WHERE pa.is_online = TRUE)::int AS online
      FROM whitelist w
      LEFT JOIN LATERAL (${WHITELIST_ACTIVITY_LATERAL_SQL}) pa ON TRUE
    `),
    pool.query(`
      SELECT session_mined, total_mined, desired_enabled, session_started_at,
             retired_pickaxes, retired_pickaxe_blocks, updated_at
      FROM obsidian_farm_state
      WHERE id = 1
    `),
    pool.query(`
      SELECT COALESCE(mined, 0)::bigint AS mined
      FROM obsidian_farm_daily
      WHERE farm_date = (NOW() AT TIME ZONE 'Europe/Kyiv')::date
    `),
    pool.query(`
      SELECT tps, sampled_at
      FROM bot_tps_samples
      ORDER BY sampled_at DESC
      LIMIT 1
    `),
    pool.query(`
      SELECT ROUND(AVG(tps)::numeric, 1) AS avg_tps
      FROM bot_tps_samples
      WHERE sampled_at >= NOW() - INTERVAL '24 hours'
    `),
    pool.query(`
      SELECT username, distance, last_seen
      FROM nearby_player_sightings
      ORDER BY last_seen DESC
    `),
    pool.query(`
      SELECT COALESCE(SUM(message_count), 0)::bigint AS total
      FROM game_chat_messages
      WHERE created_at >= NOW() - INTERVAL '24 hours'
        AND LOWER(username) NOT IN ('server', 'console')
    `)
  ]);

  const farmRow = farm.rows[0] || {};
  const playerRow = players.rows[0] || {};

  return {
    generatedAt: new Date().toISOString(),
    players: {
      total: toInt(playerRow.total),
      online: toInt(playerRow.online)
    },
    obsidian: {
      sessionMined: toInt(farmRow.session_mined),
      totalMined: toInt(farmRow.total_mined),
      todayMined: toInt(todayObsidian.rows[0]?.mined),
      desiredEnabled: Boolean(farmRow.desired_enabled),
      sessionStartedAt: farmRow.session_started_at || null,
      retiredPickaxes: toInt(farmRow.retired_pickaxes),
      retiredPickaxeBlocks: toInt(farmRow.retired_pickaxe_blocks),
      updatedAt: farmRow.updated_at || null
    },
    tps: {
      latest: latestTps.rows[0]?.tps == null ? null : Number(latestTps.rows[0].tps),
      latestAt: latestTps.rows[0]?.sampled_at || null,
      average24h: avgTps.rows[0]?.avg_tps == null ? null : Number(avgTps.rows[0].avg_tps)
    },
    nearby: nearby.rows.map(row => ({
      username: row.username,
      distance: toInt(row.distance),
      lastSeen: row.last_seen
    })),
    chat: {
      messages24h: toInt(chat.rows[0]?.total)
    }
  };
}

async function getPlayers() {
  assertDatabase();

  const result = await pool.query(`
    WITH matched AS (
      SELECT
        COALESCE(pa.username, w.username) AS username,
        COALESCE(w.player_uuid::text, pa.player_uuid::text, LOWER(w.username)) AS identity_key,
        pa.last_seen,
        pa.last_online,
        COALESCE(pa.is_online, FALSE) AS is_online,
        COALESCE(pt.total_seconds, 0) AS total_seconds
      FROM whitelist w
      LEFT JOIN LATERAL (
        SELECT candidate.*
        FROM player_activity candidate
        WHERE candidate.player_uuid IS NOT NULL
          AND ${whitelistMatchSql('w', 'candidate.username', 'candidate.player_uuid')}
        LIMIT 1
      ) pa ON TRUE
      LEFT JOIN LATERAL (
        SELECT SUM(
          COALESCE(candidate.total_seconds, 0) +
          CASE WHEN candidate.tracking_since IS NULL THEN 0
               ELSE GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (NOW() - candidate.tracking_since)))::BIGINT)
          END
        )::BIGINT AS total_seconds
        FROM player_playtime candidate
        WHERE (pa.player_uuid IS NOT NULL AND candidate.player_uuid = pa.player_uuid)
           OR (pa.player_uuid IS NULL AND candidate.player_uuid IS NULL AND LOWER(candidate.username) = LOWER(w.username))
      ) pt ON TRUE
    ), deduplicated AS (
      SELECT DISTINCT ON (identity_key) *
      FROM matched
      ORDER BY identity_key, is_online DESC, last_seen DESC NULLS LAST
    )
    SELECT
      username, last_seen, last_online, is_online, total_seconds
    FROM deduplicated
    ORDER BY
      is_online DESC,
      total_seconds DESC,
      LOWER(username)
  `);

  return {
    players: result.rows.map(row => {
      const seconds = toInt(row.total_seconds);
      return {
        username: row.username,
        isOnline: Boolean(row.is_online),
        lastSeen: row.last_seen,
        lastOnline: row.last_online,
        totalSeconds: seconds,
        playtime: formatSeconds(seconds)
      };
    })
  };
}

async function getChat(url) {
  assertDatabase();

  const limit = Math.min(500, Math.max(1, toInt(url.searchParams.get('limit'), 200)));
  const aroundId = /^\d+$/.test(url.searchParams.get('around') || '') ? url.searchParams.get('around') : null;
  const beforeId = !aroundId && /^\d+$/.test(url.searchParams.get('before') || '')
    ? url.searchParams.get('before')
    : null;
  const searchQuery = String(url.searchParams.get('q') || '').trim().slice(0, 100);
  const afterId = !aroundId && !beforeId && !searchQuery && /^\d+$/.test(url.searchParams.get('after') || '')
    ? url.searchParams.get('after')
    : null;
  const afterEventId = afterId && /^\d+$/.test(url.searchParams.get('afterEvent') || '')
    ? url.searchParams.get('afterEvent')
    : null;
  const pageLimit = aroundId ? limit : limit + 1;

  // Totals, charts and top chatters alone: the feed is loaded without them.
  if (url.searchParams.get('summary') === '1') return chatSummary(await getChatAnalytics());
  const botTagColumn = `EXISTS (
    SELECT 1
    FROM player_activity tagged_player
    WHERE (
        (game_chat_messages.player_uuid IS NOT NULL AND tagged_player.player_uuid = game_chat_messages.player_uuid)
        OR (game_chat_messages.player_uuid IS NULL AND LOWER(tagged_player.username) = LOWER(game_chat_messages.username))
      )
      AND EXISTS (
        SELECT 1
        FROM UNNEST(COALESCE(tagged_player.admin_tags, '{}'::text[])) AS admin_tag(value)
        WHERE LOWER(TRIM(admin_tag.value)) = 'bot'
      )
  ) AS is_bot`;
  const newPlayerTagColumn = `COALESCE((
    SELECT MIN(new_player.registration_at) > NOW() - INTERVAL '${NEW_PLAYER_WINDOW_DAYS} days'
       AND MIN(new_player.registration_at) <= NOW()
    FROM player_activity new_player
    WHERE (game_chat_messages.player_uuid IS NOT NULL AND new_player.player_uuid = game_chat_messages.player_uuid)
       OR (game_chat_messages.player_uuid IS NULL AND LOWER(new_player.username) = LOWER(game_chat_messages.username))
  ), FALSE) AS is_new_player`;
  const messagesSql = searchQuery
    ? `SELECT id, username, player_uuid, message, message_count, created_at, ${botTagColumn}, ${newPlayerTagColumn}
       FROM game_chat_messages
       WHERE is_visible = TRUE
         AND NOT (
           LOWER(username) IN ('server', 'console')
           AND message ~ '^Skipped [0-9]+ (message|messages) due to chat flooding\\.$'
         )
         AND (
           POSITION(LOWER($2) IN LOWER(message)) > 0
           OR POSITION(LOWER($2) IN LOWER(username)) > 0
         )
         AND ($3::bigint IS NULL OR id < $3::bigint)
       ORDER BY id DESC
       LIMIT $1`
    : aroundId
    ? `SELECT id, username, player_uuid, message, message_count, created_at, is_bot, is_new_player FROM (
         (SELECT id, username, player_uuid, message, message_count, created_at, ${botTagColumn}, ${newPlayerTagColumn}
          FROM game_chat_messages
          WHERE is_visible = TRUE
            AND NOT (
              LOWER(username) IN ('server', 'console')
              AND message ~ '^Skipped [0-9]+ (message|messages) due to chat flooding\\.$'
            )
            AND id <= $2::bigint
          ORDER BY id DESC
          LIMIT (($1 + 1) / 2))
         UNION ALL
         (SELECT id, username, player_uuid, message, message_count, created_at, ${botTagColumn}, ${newPlayerTagColumn}
          FROM game_chat_messages
          WHERE is_visible = TRUE
            AND NOT (
              LOWER(username) IN ('server', 'console')
              AND message ~ '^Skipped [0-9]+ (message|messages) due to chat flooding\\.$'
            )
            AND id > $2::bigint
          ORDER BY id ASC
          LIMIT ($1 / 2))
       ) context_messages`
    : `SELECT id, username, player_uuid, message, message_count, created_at, ${botTagColumn}, ${newPlayerTagColumn}
       FROM game_chat_messages
       WHERE is_visible = TRUE
         AND NOT (
           LOWER(username) IN ('server', 'console')
           AND message ~ '^Skipped [0-9]+ (message|messages) due to chat flooding\\.$'
         )
         AND ($2::bigint IS NULL OR id < $2::bigint)
       ORDER BY id DESC
       LIMIT $1`;
  const messageParams = searchQuery
    ? [pageLimit, searchQuery, beforeId]
    : aroundId ? [limit, aroundId] : [pageLimit, beforeId];

  const mapChatRow = row => ({
    id: row.id,
    type: isFloodProtectionNotice(row.message)
      ? 'flood'
      : isMinecraftSystemUsername(row.username) ? 'server' : 'chat',
    username: row.username,
    playerUuid: row.player_uuid || null,
    message: displayGameChatMessage(row.message),
    messageCount: toInt(row.message_count),
    isBot: Boolean(row.is_bot),
    isNewPlayer: Boolean(row.is_new_player),
    createdAt: row.created_at
  });
  const buildMessagePage = result => {
    const rows = result.rows.slice(0, limit);
    const hasMore = !aroundId && result.rows.length > limit;
    return {
      rows,
      hasMore,
      nextBeforeId: hasMore && rows.length ? String(rows[rows.length - 1].id) : null,
      messages: rows.map(mapChatRow)
        .sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime())
    };
  };

  // Live updates only need the messages newer than the client's latest one.
  // hasGap tells the client it fell too far behind and must reload in full.
  if (afterId) {
    const result = await pool.query(`
      SELECT id, username, player_uuid, message, message_count, created_at, ${botTagColumn}, ${newPlayerTagColumn}
      FROM game_chat_messages
      WHERE is_visible = TRUE
        AND NOT (
          LOWER(username) IN ('server', 'console')
          AND message ~ '^Skipped [0-9]+ (message|messages) due to chat flooding\\.$'
        )
        AND id > $2::bigint
      ORDER BY id ASC
      LIMIT $1
    `, [limit + 1, afterId]);
    const rows = result.rows.slice(0, limit);
    const activity = afterEventId ? await getChatActivity({ afterEventId }) : { messages: [], latestEventId: null };
    return {
      latestId: rows.length ? String(rows[rows.length - 1].id) : afterId,
      latestEventId: activity.latestEventId || afterEventId,
      searchQuery: null,
      messages: [...rows.map(mapChatRow), ...activity.messages]
        .sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()),
      hasGap: result.rows.length > limit
    };
  }

  // Older archive/search pages only need message rows. Avoid recalculating all
  // charts and leaderboards on every upward-scroll request.
  if (beforeId) {
    const page = buildMessagePage(await pool.query(messagesSql, messageParams));
    const activity = searchQuery || !page.messages.length
      ? []
      : (await getChatActivity({ since: page.messages[0].createdAt, beforeMessageId: beforeId })).messages;
    return {
      latestId: null,
      searchQuery: searchQuery || null,
      messages: [...page.messages, ...activity]
        .sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()),
      hasMore: page.hasMore,
      nextBeforeId: page.nextBeforeId
    };
  }

  const withActivity = !aroundId && !searchQuery;
  const [messagesResult, latestEventId, analytics] = await Promise.all([
    pool.query(messagesSql, messageParams),
    // Read before the events themselves, so none can slip between the two.
    withActivity ? getLatestSessionEventId() : null,
    url.searchParams.get('summary') === '0' ? null : getChatAnalytics()
  ]);
  const messagePage = buildMessagePage(messagesResult);
  const activityMessages = withActivity
    ? (await getChatActivity({
      since: messagePage.messages[0]?.createdAt || new Date(Date.now() - 24 * 60 * 60 * 1000)
    })).messages
    : [];

  return {
    latestId: messagePage.rows[0]?.id == null ? '0' : String(messagePage.rows[0].id),
    latestEventId,
    searchQuery: searchQuery || null,
    hasMore: messagePage.hasMore,
    nextBeforeId: messagePage.nextBeforeId,
    messages: [...messagePage.messages, ...activityMessages]
      .sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()),
    ...(analytics ? chatSummary(analytics) : {})
  };
}

async function getLatestSessionEventId() {
  const result = await pool.query('SELECT COALESCE(MAX(id), 0)::text AS latest_event_id FROM player_session_events');
  return String(result.rows[0]?.latest_event_id || '0');
}

const CHAT_ACTIVITY_LIMIT = 300;
// Whenever the bot reconnects, it writes everyone online as left and joined
// again within a moment. That many events at once are not players moving.
const CHAT_ACTIVITY_BURST_SIZE = 6;

/** Joins and leaves for the chat feed: those of a stretch of time, or those after a known event. */
async function getChatActivity({ since = null, beforeMessageId = null, afterEventId = null }) {
  const result = await pool.query(`
    WITH events AS (
      SELECT id, username, event_type, occurred_at
      FROM player_session_events
      WHERE ($1::timestamptz IS NULL OR occurred_at >= $1::timestamptz)
        AND ($2::bigint IS NULL OR occurred_at < (SELECT created_at FROM game_chat_messages WHERE id = $2::bigint))
        AND ($3::bigint IS NULL OR id > $3::bigint)
      ORDER BY occurred_at DESC, id DESC
      LIMIT ${CHAT_ACTIVITY_LIMIT}
    )
    SELECT events.id, events.username, events.event_type, events.occurred_at,
      player.player_uuid, player.admin_tags,
      COALESCE(player.registration_at > NOW() - INTERVAL '${NEW_PLAYER_WINDOW_DAYS} days'
        AND player.registration_at <= NOW(), FALSE) AS is_new_player,
      (SELECT COUNT(*) FROM player_session_events nearby
        WHERE nearby.event_type = events.event_type
          AND nearby.occurred_at BETWEEN events.occurred_at - INTERVAL '2 seconds' AND events.occurred_at + INTERVAL '2 seconds'
      )::int AS nearby_count
    FROM events
    LEFT JOIN LATERAL (
      SELECT player_uuid, admin_tags, registration_at
      FROM player_activity
      WHERE LOWER(player_activity.username) = LOWER(events.username)
      ORDER BY is_online DESC, last_seen DESC NULLS LAST
      LIMIT 1
    ) player ON TRUE
    ORDER BY events.occurred_at, events.id
  `, [since, beforeMessageId, afterEventId]);
  const latestEventId = result.rows.reduce(
    (latest, row) => (latest === null || Number(row.id) > Number(latest) ? String(row.id) : latest), null
  );
  const messages = result.rows
    .filter(row => toInt(row.nearby_count) < CHAT_ACTIVITY_BURST_SIZE)
    .map(row => {
      const event = row.event_type === 'player_joined' ? 'join' : 'leave';
      return {
        id: `activity:${row.id}`,
        type: 'activity',
        username: row.username,
        playerUuid: row.player_uuid || null,
        isBot: Array.isArray(row.admin_tags) && row.admin_tags.some(tag => String(tag).trim().toLowerCase() === 'bot'),
        isNewPlayer: Boolean(row.is_new_player),
        event,
        message: event === 'join' ? 'joined the game' : 'left the game',
        createdAt: row.occurred_at
      };
    });
  return { messages, latestEventId };
}

function chatSummary([hourlyResult, dailyResult, monthlyResult, topChattersResult, totalsResult]) {
  return {
    hourly: hourlyResult.rows.map(row => ({
      label: row.label,
      bucket: row.bucket,
      value: toInt(row.count)
    })),
    daily: dailyResult.rows.map(row => ({
      bucket: row.bucket,
      value: toInt(row.count)
    })),
    monthly: monthlyResult.rows.map(row => ({
      bucket: row.bucket,
      value: toInt(row.count)
    })),
    topChatters: topChattersResult.rows.map(row => ({
      username: row.username,
      count: toInt(row.count)
    })),
    totals: {
      allTime: toInt(totalsResult.rows[0]?.total),
      last24h: toInt(totalsResult.rows[0]?.last_24h),
      activeChatters24h: toInt(totalsResult.rows[0]?.active_chatters_24h)
    }
  };
}

const CHAT_ANALYTICS_CACHE_MS = 30_000;
let chatAnalyticsRequest = null;
let chatAnalyticsExpiresAt = 0;

function getChatAnalytics() {
  if (chatAnalyticsRequest && Date.now() < chatAnalyticsExpiresAt) return chatAnalyticsRequest;
  // Hidden messages (ignored players, flood) are left out, so that the numbers
  // match the feed. Charts and leaderboards are shared across archive requests. Message pages
  // and live updates are still read directly.
  chatAnalyticsExpiresAt = Infinity;
  chatAnalyticsRequest = Promise.all([
    pool.query(`
      WITH buckets AS (
        SELECT generate_series(
          date_trunc('hour', NOW() - INTERVAL '167 hours'),
          date_trunc('hour', NOW()),
          INTERVAL '1 hour'
        ) AS bucket
      ), hourly AS (
        SELECT date_trunc('hour', created_at) AS bucket, SUM(message_count)::bigint AS count
        FROM game_chat_messages
        WHERE created_at >= date_trunc('hour', NOW() - INTERVAL '167 hours')
          AND created_at < date_trunc('hour', NOW()) + INTERVAL '1 hour'
          AND is_visible = TRUE
          AND LOWER(username) NOT IN ('server', 'console')
        GROUP BY 1
      )
      SELECT TO_CHAR(buckets.bucket, 'MM-DD HH24:00') AS label,
             buckets.bucket AS bucket,
             COALESCE(hourly.count, 0)::bigint AS count
      FROM buckets
      LEFT JOIN hourly ON hourly.bucket = buckets.bucket
      ORDER BY buckets.bucket
    `),
    pool.query(`
      WITH bounds AS (
        SELECT date_trunc('day', MIN(created_at)) AS first_day,
               date_trunc('day', NOW()) AS last_day
        FROM game_chat_messages
        WHERE is_visible = TRUE AND LOWER(username) NOT IN ('server', 'console')
      ),
      buckets AS (
        SELECT generate_series(first_day, last_day, INTERVAL '1 day') AS bucket
        FROM bounds
        WHERE first_day IS NOT NULL
      )
      SELECT buckets.bucket,
             COALESCE(SUM(messages.message_count), 0)::bigint AS count
      FROM buckets
      LEFT JOIN game_chat_messages messages
        ON messages.created_at >= buckets.bucket
       AND messages.created_at < buckets.bucket + INTERVAL '1 day'
       AND messages.is_visible = TRUE
       AND LOWER(messages.username) NOT IN ('server', 'console')
      GROUP BY buckets.bucket
      ORDER BY buckets.bucket
    `),
    pool.query(`
      SELECT date_trunc('month', created_at) AS bucket,
             SUM(message_count)::bigint AS count
      FROM game_chat_messages
      WHERE is_visible = TRUE AND LOWER(username) NOT IN ('server', 'console')
      GROUP BY date_trunc('month', created_at)
      ORDER BY bucket
    `),
    pool.query(`
      SELECT messages.username, SUM(messages.message_count)::bigint AS count
      FROM game_chat_messages messages
      WHERE messages.created_at >= NOW() - INTERVAL '24 hours'
        AND messages.is_visible = TRUE
        AND LOWER(messages.username) NOT IN ('server', 'console')
        AND NOT EXISTS (
          SELECT 1
          FROM player_activity tagged_player
          WHERE (
              (messages.player_uuid IS NOT NULL AND tagged_player.player_uuid = messages.player_uuid)
              OR (messages.player_uuid IS NULL AND LOWER(tagged_player.username) = LOWER(messages.username))
            )
            AND EXISTS (
              SELECT 1
              FROM UNNEST(COALESCE(tagged_player.admin_tags, '{}'::text[])) AS admin_tag(value)
              WHERE LOWER(TRIM(admin_tag.value)) = 'bot'
            )
        )
      GROUP BY messages.username
      ORDER BY count DESC, LOWER(username)
      LIMIT 10
    `),
    pool.query(`
      SELECT
        COALESCE(SUM(message_count), 0)::bigint AS total,
        COALESCE(SUM(message_count) FILTER (WHERE created_at >= NOW() - INTERVAL '24 hours'), 0)::bigint AS last_24h,
        COUNT(DISTINCT LOWER(username)) FILTER (WHERE created_at >= NOW() - INTERVAL '24 hours')::int AS active_chatters_24h
      FROM game_chat_messages
      WHERE is_visible = TRUE AND LOWER(username) NOT IN ('server', 'console')
    `)
  ]).then(results => {
    chatAnalyticsExpiresAt = Date.now() + CHAT_ANALYTICS_CACHE_MS;
    return results;
  }).catch(error => {
    chatAnalyticsRequest = null;
    chatAnalyticsExpiresAt = 0;
    throw error;
  });
  return chatAnalyticsRequest;
}

async function queueBotCommand(currentUser, commandType, payload = {}, { source = 'site', accountId = null, idempotencyKey = null } = {}) {
  assertDatabase();
  const safeCommandType = String(commandType || '').trim().toLowerCase();
  if (!safeCommandType) {
    const err = new Error('Command type is required.');
    err.statusCode = 400;
    throw err;
  }

  const result = await pool.query(`
    INSERT INTO bot_commands (source, requested_by, command_type, payload, account_id, idempotency_key)
    VALUES ($1, $2, $3, $4,
      COALESCE($5::uuid,(SELECT id FROM bot_accounts ORDER BY is_default DESC,sort_order LIMIT 1)),$6)
    ON CONFLICT (account_id,idempotency_key) WHERE idempotency_key IS NOT NULL
    DO UPDATE SET idempotency_key=EXCLUDED.idempotency_key
    RETURNING id, source, requested_by, command_type, payload, status, created_at, account_id
  `, [source, currentUser?.username || null, safeCommandType, payload || {}, accountId, idempotencyKey]);

  const row = result.rows[0];
  return {
    queued: true,
    command: {
      id: String(row.id),
      source: row.source,
      requestedBy: row.requested_by,
      commandType: row.command_type,
      payload: row.payload,
      status: row.status,
      createdAt: row.created_at,
      accountId: row.account_id
    }
  };
}

async function commandAccountId(body, currentUser) {
  const accountId = body?.accountId == null ? null : String(body.accountId);
  const account = accountId && validAccountId(accountId) ? (await getAccountRegistry()).get(accountId) : null;
  if (accountId && !account) {
    throw Object.assign(new Error('Minecraft account not found.'), { statusCode:404 });
  }
  if (account && !account.isDefault && !canOperateBots(currentUser)) throw Object.assign(new Error('Operator access is required to switch Minecraft accounts.'),{statusCode:403});
  return accountId;
}

async function primaryOnlyAccountId(currentUser, source, moduleName = 'whisper') {
  const requested = source instanceof URL ? source.searchParams.get('accountId') : source?.accountId;
  const accountId = await commandAccountId({accountId:requested || DEFAULT_MINECRAFT_ACCOUNT_ID},currentUser)
    || DEFAULT_MINECRAFT_ACCOUNT_ID;
  const account = (await getAccountRegistry()).get(accountId);
  assertModuleAvailable(account, moduleName);
  return accountId;
}

function combineRawSupplySnapshots(rows = []) {
  const snapshots = rows
    .map(row => ({ supplies: row?.supplies || null, observedAt: row?.observed_at || row?.supplies?.observedAt || null, updatedAt: row?.updated_at || null }))
    .filter(row => row.supplies);
  if (!snapshots.length) return null;
  const mergeLocation = key => {
    const locations = snapshots.map(row => row.supplies?.[key]).filter(Boolean);
    if (!locations.length) return null;
    return {
      allItems: locations.flatMap(location => Array.isArray(location.allItems) ? location.allItems : []),
      pickaxes: locations.flatMap(location => Array.isArray(location.pickaxes) ? location.pickaxes : []),
      foodCount: locations.reduce((sum, location) => sum + toInt(location.foodCount), 0),
      usablePickaxeCount: locations.reduce((sum, location) => sum + toInt(location.usablePickaxeCount), 0)
    };
  };
  const latest = values => values.filter(Boolean).sort((a, b) => new Date(b) - new Date(a))[0] || null;
  return {
    supplies: {
      inventory: mergeLocation('inventory'),
      barrel: mergeLocation('barrel'),
      barrelError: snapshots.every(row => !row.supplies?.barrel)
        ? snapshots.map(row => row.supplies?.barrelError).find(Boolean) || 'No barrel snapshots have been recorded yet.'
        : null,
      observedAt: latest(snapshots.map(row => row.observedAt))
    },
    observed_at: latest(snapshots.map(row => row.observedAt)),
    updated_at: latest(snapshots.map(row => row.updatedAt))
  };
}

function aggregateSupplyHistory(rows = []) {
  const latestByAccount = new Map();
  const result = [];
  for (const row of [...rows].sort((a, b) => new Date(a.observed_at) - new Date(b.observed_at))) {
    latestByAccount.set(String(row.account_id), row);
    const combined = combineRawSupplySnapshots([...latestByAccount.values()]);
    if (combined?.supplies) result.push({ supplies: combined.supplies, observed_at: row.observed_at });
  }
  return result;
}

function combineFarmStateRows(rows = []) {
  const present = rows.filter(Boolean);
  const dates = key => present.map(row => row[key]).filter(Boolean).sort((a, b) => new Date(b) - new Date(a));
  return {
    session_mined: present.reduce((sum, row) => sum + toInt(row.session_mined), 0),
    total_mined: present.reduce((sum, row) => sum + toInt(row.total_mined), 0),
    desired_enabled: present.some(row => Boolean(row.desired_enabled)),
    session_started_at: dates('session_started_at').at(-1) || null,
    retired_pickaxes: present.reduce((sum, row) => sum + toInt(row.retired_pickaxes), 0),
    retired_pickaxe_blocks: present.reduce((sum, row) => sum + toInt(row.retired_pickaxe_blocks), 0),
    target_x: present.length === 1 ? present[0].target_x : null,
    target_y: present.length === 1 ? present[0].target_y : null,
    target_z: present.length === 1 ? present[0].target_z : null,
    target_radius: present.length === 1 ? present[0].target_radius : null,
    updated_at: dates('updated_at')[0] || null
  };
}

async function getLiveObsidianStats(currentUser, url) {
  assertDatabase();
  const scoped = await scopedAccountRuntime(url, currentUser);
  const requestedScope = String(url.searchParams.get('scope') || 'personal').toLowerCase();
  if (!['personal', 'all'].includes(requestedScope)) {
    throw Object.assign(new Error('Invalid Obsidian statistics scope.'), { statusCode:400 });
  }
  if (requestedScope === 'all') {
    assertBotOperator(currentUser);
    if (scoped) {
      throw Object.assign(new Error('All-bot statistics are available from the primary account only.'), { statusCode:400 });
    }
  }

  let rows;
  if (requestedScope === 'all') {
    rows = (await pool.query(`
      SELECT stats.session_mined,stats.total_mined,stats.desired_enabled,stats.session_started_at,
             stats.retired_pickaxes,stats.retired_pickaxe_blocks,
             stats.target_x,stats.target_y,stats.target_z,stats.target_radius,stats.updated_at,
             COALESCE(
               runtime.status='connected'
               AND runtime.current_task='obsidian'
               AND runtime.updated_at>=NOW()-INTERVAL '15 seconds'
               AND runtime.status_payload->>'connected'='true'
               AND (
                 runtime.status_payload#>>'{modules,obsidianFarm,enabled}'='true'
                 OR runtime.status_payload#>>'{obsidian,enabled}'='true'
               ),
               FALSE
             ) AS is_active
      FROM obsidian_farm_state stats
      LEFT JOIN bot_account_runtime_state runtime ON runtime.account_id=$1::uuid
      WHERE stats.id=1
      UNION ALL
      SELECT stats.session_mined,stats.total_mined,stats.desired_enabled,stats.session_started_at,
             stats.retired_pickaxes,stats.retired_pickaxe_blocks,
             NULL::integer AS target_x,NULL::integer AS target_y,NULL::integer AS target_z,
             NULL::integer AS target_radius,stats.updated_at,
             COALESCE(
               runtime.status='connected'
               AND runtime.current_task='obsidian'
               AND runtime.updated_at>=NOW()-INTERVAL '15 seconds'
               AND runtime.status_payload->>'connected'='true'
               AND (
                 runtime.status_payload#>>'{modules,obsidianFarm,enabled}'='true'
                 OR runtime.status_payload#>>'{obsidian,enabled}'='true'
               ),
               FALSE
             ) AS is_active
      FROM obsidian_account_farm_state stats
      JOIN bot_accounts account ON account.id=stats.account_id
      LEFT JOIN bot_account_runtime_state runtime ON runtime.account_id=stats.account_id
      WHERE account.is_default=FALSE
    `, [DEFAULT_MINECRAFT_ACCOUNT_ID])).rows;
  } else if (scoped) {
    rows = (await pool.query(`
      SELECT session_mined,total_mined,desired_enabled,session_started_at,
             retired_pickaxes,retired_pickaxe_blocks,
             NULL::integer AS target_x,NULL::integer AS target_y,NULL::integer AS target_z,
             NULL::integer AS target_radius,updated_at
      FROM obsidian_account_farm_state
      WHERE account_id=$1::uuid
    `, [scoped.account.id])).rows;
  } else {
    rows = (await pool.query(`
      SELECT session_mined,total_mined,desired_enabled,session_started_at,
             retired_pickaxes,retired_pickaxe_blocks,target_x,target_y,target_z,target_radius,updated_at
      FROM obsidian_farm_state
      WHERE id=1
    `)).rows;
  }

  const farm = compactFarmState(combineFarmStateRows(rows));
  if (requestedScope === 'all') {
    farm.sessionPerHour = rows
      .filter(row => row.is_active)
      .reduce((total, row) => total + compactFarmState(row).sessionPerHour, 0);
    farm.sessionPerMinute = Number((farm.sessionPerHour / 60).toFixed(1));
  }
  return {
    scope: requestedScope,
    accountId: scoped?.account?.id || DEFAULT_MINECRAFT_ACCOUNT_ID,
    farm
  };
}

// Private messages belong to the bot they were sent to; the Pearl Loader,
// which only comes into the game for a request, has none
async function whisperAccountId(currentUser, source) {
  const accountId = await primaryOnlyAccountId(currentUser, source);
  if ((await getAccountRegistry()).get(accountId)?.role === 'pearl_loader') {
    throw Object.assign(new Error('The Pearl Loader account has no private messages.'), { statusCode:403 });
  }
  return accountId;
}

async function queueSiteChatMessage(currentUser, body) {
  assertDatabase();
  const message = String(body.message || '')
    .replace(/[\u0000-\u0008\u000B-\u000C\u000E-\u001F\u007F]/g, '')
    .trim();

  if (!message) {
    const err = new Error('Message is required.');
    err.statusCode = 400;
    throw err;
  }
  if (message.length > 240) {
    const err = new Error('Message must be 240 characters or less.');
    err.statusCode = 400;
    throw err;
  }

  const playerInfoRefresh = normalizePlayerInfoRefreshRequest(body?.playerInfoRefresh, message);

  return queueBotCommand(
    currentUser,
    'chat',
    { message, ...(playerInfoRefresh ? { playerInfoRefresh } : {}) },
    { accountId:await commandAccountId(body,currentUser) }
  );
}

function cleanMinecraftUsername(value) {
  return String(value || '')
    .replace(/[^A-Za-z0-9_]/g, '')
    .trim()
    .slice(0, 32);
}

function normalizePlayerInfoRefreshRequest(value, message) {
  if (value == null) return null;
  const metric = value?.metric;
  const username = cleanMinecraftUsername(value?.username);
  const expectedCommand = metric === 'playtime'
    ? `!pt ${username}`
    : metric === 'messages' ? `!messages ${username}`
    : metric === 'joinDate' ? `!jd ${username}` : metric === 'lastSeen' ? `!seen ${username}` : '';
  if (!username || !expectedCommand || String(message || '').toLowerCase() !== expectedCommand.toLowerCase()) {
    const err = new Error('Invalid player information refresh request.');
    err.statusCode = 400;
    throw err;
  }
  return { metric, username };
}

function cleanWhisperMessage(value) {
  return String(value || '')
    .replace(/\u00a7[0-9a-fk-or]/gi, '')
    .replace(/[\r\n]+/g, ' ')
    .replace(/[\u0000-\u0008\u000B-\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 240);
}

function parseWhisperReadState(url) {
  try {
    const raw = String(url.searchParams.get('readState') || '{}');
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return Object.fromEntries(Object.entries(parsed)
      .map(([username, id]) => [
        cleanMinecraftUsername(username).toLowerCase(),
        String(id || '0').replace(/[^\d]/g, '') || '0'
      ])
      .filter(([username]) => username));
  } catch (_) {
    return {};
  }
}

async function getWhisperOnlinePlayers(currentUser, url) {
  assertDatabase();
  const accountId = await whisperAccountId(currentUser,url);
  const result = await pool.query(`
    WITH read_state AS (
      SELECT player_key, last_read_message_id AS read_id
      FROM site_whisper_read_state
      WHERE site_user_id = $2 AND account_id=$3::uuid
    ),
    owned_dialogs AS (
      SELECT player_username
      FROM site_whisper_messages
      WHERE LOWER(site_username) = LOWER($1) AND account_id=$3::uuid
      GROUP BY LOWER(player_username), player_username
    ),
    dialog_players AS (
      SELECT
        messages.player_username,
        MAX(messages.created_at) AS last_message_at,
        COUNT(*)::int AS message_count,
        COUNT(*) FILTER (
          WHERE messages.direction = 'incoming'
            AND messages.id > COALESCE(read_state.read_id, 0)
        )::int AS unread_count
      FROM site_whisper_messages messages
      JOIN owned_dialogs dialogs ON LOWER(dialogs.player_username) = LOWER(messages.player_username)
      LEFT JOIN read_state ON read_state.player_key = LOWER(messages.player_username)
      WHERE messages.account_id=$3::uuid AND (
        (
          messages.direction = 'outgoing'
          AND LOWER(messages.site_username) = LOWER($1)
        )
        OR (
          messages.direction = 'incoming'
          AND (messages.site_username IS NULL OR LOWER(messages.site_username) = LOWER($1))
        )
      )
      GROUP BY LOWER(messages.player_username), messages.player_username, read_state.read_id
    ),
    names AS (
      SELECT username FROM player_activity WHERE is_online = TRUE
      UNION
      SELECT player_username AS username FROM dialog_players
    ),
    activity AS (
      SELECT DISTINCT ON (LOWER(username))
        LOWER(username) AS username_key,
        username,
        player_uuid,
        last_seen,
        last_online,
        is_online
      FROM player_activity
      ORDER BY LOWER(username), is_online DESC, COALESCE(last_seen, last_online) DESC NULLS LAST, id DESC
    )
    SELECT DISTINCT ON (LOWER(names.username))
      COALESCE(dialogs.player_username, pa.username, names.username) AS username,
      pa.last_seen,
      pa.last_online,
      COALESCE(pa.is_online, FALSE) AS is_online,
      EXISTS (
        SELECT 1 FROM whitelist w WHERE ${whitelistMatchSql('w', 'names.username', 'pa.player_uuid')}
      ) AS is_whitelisted,
      dialogs.last_message_at,
      COALESCE(dialogs.message_count, 0)::int AS message_count,
      COALESCE(dialogs.unread_count, 0)::int AS unread_count
    FROM names
    LEFT JOIN activity pa ON pa.username_key = LOWER(names.username)
    LEFT JOIN dialog_players dialogs ON LOWER(dialogs.player_username) = LOWER(names.username)
    ORDER BY
      LOWER(names.username),
      dialogs.last_message_at DESC NULLS LAST,
      COALESCE(pa.is_online, FALSE) DESC
  `, [currentUser.username, currentUser.id,accountId]);

  return {
    players: result.rows
      .map(row => ({
        username: row.username,
        isOnline: Boolean(row.is_online),
        isWhitelisted: Boolean(row.is_whitelisted),
        lastSeen: row.last_seen,
        lastOnline: row.last_online,
        lastMessageAt: row.last_message_at,
        messageCount: toInt(row.message_count),
        unreadCount: toInt(row.unread_count)
      }))
      .sort((a, b) => {
        const priority = player => {
          if (player.messageCount > 0) return 0;
          if (player.isOnline && player.isWhitelisted) return 1;
          return 2;
        };
        const priorityDiff = priority(a) - priority(b);
        if (priorityDiff !== 0) return priorityDiff;
        return a.username.localeCompare(b.username, undefined, { sensitivity: 'base' });
      })
  };
}

async function getWhisperDialog(currentUser, url) {
  assertDatabase();
  const accountId = await whisperAccountId(currentUser,url);
  const username = cleanMinecraftUsername(url.searchParams.get('username'));
  if (!username) {
    const err = new Error('Player username is required.');
    err.statusCode = 400;
    throw err;
  }

  const limit = Math.min(120, Math.max(1, toInt(url.searchParams.get('limit'), 80)));
  const playerResult = await pool.query(`
    SELECT username, last_seen, last_online, COALESCE(is_online, FALSE) AS is_online
    FROM (
      SELECT DISTINCT ON (LOWER(username))
        username,
        last_seen,
        last_online,
        is_online
      FROM player_activity
      WHERE LOWER(username) = LOWER($1)
      ORDER BY LOWER(username), is_online DESC, COALESCE(last_seen, last_online) DESC NULLS LAST, id DESC
    ) activity
    LIMIT 1
  `, [username]);
  const player = playerResult.rows[0]
    ? {
        username: playerResult.rows[0].username,
        isOnline: Boolean(playerResult.rows[0].is_online),
        lastSeen: playerResult.rows[0].last_seen,
        lastOnline: playerResult.rows[0].last_online
      }
    : {
        username,
        isOnline: false,
        lastSeen: null,
        lastOnline: null
      };
  const owned = await pool.query(`
    SELECT 1
    FROM site_whisper_messages
    WHERE LOWER(player_username) = LOWER($1)
      AND LOWER(site_username) = LOWER($2)
      AND account_id=$3::uuid
    LIMIT 1
  `, [username, currentUser.username,accountId]);

  if (!owned.rowCount) {
    return { username, player, messages: [] };
  }

  const result = await pool.query(`
    SELECT id, player_username, direction, site_username, message, delivery_status, created_at
    FROM site_whisper_messages
    WHERE LOWER(player_username) = LOWER($1)
      AND account_id=$4::uuid
      AND (
        (
          direction = 'outgoing'
          AND LOWER(site_username) = LOWER($2)
        )
        OR (
          direction = 'incoming'
          AND (site_username IS NULL OR LOWER(site_username) = LOWER($2))
        )
      )
    ORDER BY created_at DESC
    LIMIT $3
  `, [username, currentUser.username, limit,accountId]);

  return {
    username,
    player,
    messages: result.rows.reverse().map(row => ({
      id: String(row.id),
      playerUsername: row.player_username,
      direction: row.direction,
      siteUsername: row.site_username,
      message: row.message,
      deliveryStatus: row.delivery_status || 'delivered',
      createdAt: row.created_at
    }))
  };
}

async function deleteWhisperDialog(currentUser, body) {
  assertDatabase();
  const accountId = await whisperAccountId(currentUser,body);
  const username = cleanMinecraftUsername(body.username);
  if (!username) {
    const err = new Error('Player username is required.');
    err.statusCode = 400;
    throw err;
  }

  const result = await pool.query(
    `DELETE FROM site_whisper_messages
     WHERE LOWER(player_username) = LOWER($1)
       AND LOWER(site_username) = LOWER($2)
       AND account_id=$3::uuid`,
    [username, currentUser.username,accountId]
  );

  return {
    ok: true,
    username,
    deleted: result.rowCount
  };
}

async function getWhisperNotifications(currentUser, url) {
  assertDatabase();
  const accountId = await whisperAccountId(currentUser,url);
  const result = await pool.query(`
    WITH owned_dialogs AS (
      SELECT player_username
      FROM site_whisper_messages
      WHERE LOWER(site_username) = LOWER($2) AND account_id=$3::uuid
      GROUP BY LOWER(player_username), player_username
    ),
    visible_messages AS (
      SELECT messages.id, messages.direction, LOWER(messages.player_username) AS player_key
      FROM site_whisper_messages messages
      JOIN owned_dialogs dialogs ON LOWER(dialogs.player_username) = LOWER(messages.player_username)
      WHERE messages.account_id=$3::uuid AND (
        (
          messages.direction = 'outgoing'
          AND LOWER(messages.site_username) = LOWER($2)
        )
        OR (
          messages.direction = 'incoming'
          AND (messages.site_username IS NULL OR LOWER(messages.site_username) = LOWER($2))
        )
      )
    )
    SELECT
      COALESCE(MAX(id), 0)::text AS max_id,
      COUNT(*) FILTER (
        WHERE visible_messages.direction = 'incoming'
          AND visible_messages.id > COALESCE(read_state.last_read_message_id, 0)
      )::int AS unread_count
    FROM visible_messages
    LEFT JOIN site_whisper_read_state read_state
      ON read_state.site_user_id = $1
      AND read_state.account_id=$3::uuid
      AND read_state.player_key = visible_messages.player_key
  `, [currentUser.id, currentUser.username,accountId]);
  const row = result.rows[0] || {};

  return {
    maxId: row.max_id || '0',
    unreadCount: toInt(row.unread_count)
  };
}

async function markWhisperRead(currentUser, body) {
  assertDatabase();
  const accountId = await whisperAccountId(currentUser,body);
  const username = cleanMinecraftUsername(body.username);
  const rawMessageId = String(body.messageId || '0').replace(/[^\d]/g, '');
  const messageId = rawMessageId || '0';
  const legacyReadState = body.readState && typeof body.readState === 'object' && !Array.isArray(body.readState)
    ? body.readState
    : null;

  if (legacyReadState) {
    const entries = Object.entries(legacyReadState)
      .map(([rawUsername, rawId]) => ({
        username: cleanMinecraftUsername(rawUsername),
        id: String(rawId || '0').replace(/[^\d]/g, '') || '0'
      }))
      .filter(entry => entry.username && Number(entry.id) > 0);

    for (const entry of entries) {
      await pool.query(`
        INSERT INTO site_whisper_read_state (site_user_id,account_id,player_key,player_username,last_read_message_id,updated_at)
        VALUES ($1,$4::uuid,LOWER($2),$2,$3::bigint,NOW())
        ON CONFLICT (site_user_id,account_id,player_key) DO UPDATE
        SET player_username = EXCLUDED.player_username,
            last_read_message_id = GREATEST(site_whisper_read_state.last_read_message_id, EXCLUDED.last_read_message_id::bigint),
            updated_at = NOW()
      `, [currentUser.id, entry.username, entry.id,accountId]);
    }
  }

  if (username && Number(messageId) > 0) {
    await pool.query(`
      INSERT INTO site_whisper_read_state (site_user_id,account_id,player_key,player_username,last_read_message_id,updated_at)
      VALUES ($1,$4::uuid,LOWER($2),$2,$3::bigint,NOW())
      ON CONFLICT (site_user_id,account_id,player_key) DO UPDATE
      SET player_username = EXCLUDED.player_username,
          last_read_message_id = GREATEST(site_whisper_read_state.last_read_message_id, EXCLUDED.last_read_message_id::bigint),
          updated_at = NOW()
    `, [currentUser.id, username, messageId,accountId]);
  }

  const notificationsUrl = new URL('http://localhost/api/whisper/notifications');
  notificationsUrl.searchParams.set('accountId',accountId);
  return getWhisperNotifications(currentUser,notificationsUrl);
}

async function queueSiteWhisperMessage(currentUser, body) {
  assertDatabase();
  const accountId = await whisperAccountId(currentUser,body);
  const username = cleanMinecraftUsername(body.username);
  const message = cleanWhisperMessage(body.message);
  if (!username) {
    const err = new Error('Player username is required.');
    err.statusCode = 400;
    throw err;
  }
  if (!message) {
    const err = new Error('Message is required.');
    err.statusCode = 400;
    throw err;
  }
  if (message.startsWith('/') || message.startsWith('!')) {
    const err = new Error('Commands cannot be sent as private messages.');
    err.statusCode = 400;
    throw err;
  }

  const inserted = await pool.query(`
    INSERT INTO site_whisper_messages (account_id,player_username,direction,site_username,message,delivery_status)
    VALUES ($4::uuid,$1,'outgoing',$2,$3,'sent')
    RETURNING id
  `, [username, currentUser?.username || null, message,accountId]);

  const queued = await queueBotCommand(currentUser, 'site_whisper', {
    username,
    message,
    messageId: String(inserted.rows[0]?.id || '')
  }, { accountId });
  return {
    ...queued,
    username,
    message
  };
}

async function getBotStats() {
  assertDatabase();

  const result = await pool.query(`
    SELECT status, observed_at
    FROM bot_status_snapshots
    WHERE id = 1
  `);
  const row = result.rows[0] || {};
  return {
    bot: row.status || null,
    observedAt: row.observed_at || null
  };
}

const NEW_PLAYERS_PAGE_LIMIT = 24;
const PLAYER_STATS_CACHE_TTL_MS = 60_000;
// Bump when the meaning of cached Player Stats values changes, so a snapshot
// persisted by an older build is never shown after a deploy.
const PLAYER_STATS_CACHE_SCHEMA = 5;
let playerStatsCacheValue = null;
let playerStatsCacheExpiresAt = 0;
let playerStatsCachePromise = null;
let playerStatsCacheGeneration = 0;
// Generations the stored snapshot and the in-flight build started from; -1
// marks a snapshot restored from storage, which never counts as current.
let playerStatsCacheValueGeneration = -1;
let playerStatsCachePromiseGeneration = -1;

function invalidatePlayerStatsCache() {
  playerStatsCacheGeneration += 1;
  // Keep the last completed snapshot available while the expensive aggregate
  // is rebuilt. Presence events can arrive frequently, and dropping the value
  // here made the next visit to Player Stats block on every query again.
  playerStatsCacheExpiresAt = 0;
}

async function loadPersistedPlayerStatsCache() {
  if (!pool) return false;
  const result = await pool.query(`
    SELECT payload, generated_at
    FROM site_player_stats_cache
    WHERE id = 1
  `);
  const row = result.rows[0];
  if (!row?.payload || typeof row.payload !== 'object') return false;
  const cachedPlayers = row.payload.players;
  if (!cachedPlayers || cachedPlayers.cacheSchema !== PLAYER_STATS_CACHE_SCHEMA || ![
    'seenToday',
    'seenWeek',
    'seenMonth',
    'seenPreviousDay',
    'seenPreviousWeek',
    'seenPreviousMonth'
  ].every(key => Number.isFinite(Number(cachedPlayers[key])))) {
    return false;
  }
  const generatedAt = new Date(row.generated_at).getTime();
  playerStatsCacheValue = row.payload;
  playerStatsCacheExpiresAt = Number.isFinite(generatedAt)
    ? generatedAt + PLAYER_STATS_CACHE_TTL_MS
    : 0;
  return true;
}

async function persistPlayerStatsCache(value) {
  if (!pool || !value) return;
  await pool.query(`
    INSERT INTO site_player_stats_cache (id, payload, generated_at)
    VALUES (1, $1::jsonb, NOW())
    ON CONFLICT (id) DO UPDATE
    SET payload = EXCLUDED.payload,
        generated_at = EXCLUDED.generated_at
  `, [JSON.stringify(value)]);
}

function publicNewPlayer(row) {
  return {
    username: row.username,
    uuid: row.player_uuid || null,
    firstSeen: row.registration_at,
    isOnline: Boolean(row.is_online),
    isWhitelisted: Boolean(row.is_whitelisted)
  };
}

async function getNewPlayersPage(url = null, database = pool) {
  assertDatabase();
  const limit = Math.min(48, Math.max(8, Number.parseInt(url?.searchParams?.get('limit'), 10) || NEW_PLAYERS_PAGE_LIMIT));
  const offset = Math.min(100_000, Math.max(0, Number.parseInt(url?.searchParams?.get('offset'), 10) || 0));
  // The whitelist match is checked only for the page, not for every identity.
  const result = await database.query(`
    WITH identities AS (
      SELECT
        COALESCE(pa.player_uuid::text, LOWER(pa.username)) AS identity_key,
        (ARRAY_AGG(pa.username ORDER BY COALESCE(pa.last_seen, pa.last_online, pa.registration_at) DESC NULLS LAST, pa.id DESC))[1] AS username,
        MIN(pa.player_uuid::text)::uuid AS player_uuid,
        MIN(pa.registration_at) AS registration_at,
        BOOL_OR(pa.is_online) AS is_online
      FROM player_activity pa
      WHERE pa.registration_at IS NOT NULL
      GROUP BY COALESCE(pa.player_uuid::text, LOWER(pa.username))
    ), page AS (
      SELECT identities.username, identities.player_uuid, identities.registration_at, identities.is_online
      FROM identities
      ORDER BY identities.registration_at DESC, LOWER(identities.username)
      LIMIT $1 OFFSET $2
    )
    SELECT page.username, page.player_uuid, page.registration_at, page.is_online,
           EXISTS (
             SELECT 1 FROM whitelist w
             WHERE ${whitelistMatchSql('w', 'page.username', 'page.player_uuid')}
           ) AS is_whitelisted
    FROM page
    ORDER BY page.registration_at DESC, LOWER(page.username)
  `, [limit + 1, offset]);
  const hasMore = result.rows.length > limit;
  const rows = result.rows.slice(0, limit);
  return {
    players: rows.map(publicNewPlayer),
    limit,
    offset,
    nextOffset: offset + rows.length,
    hasMore
  };
}

async function getPlayerStats() {
  assertDatabase();
  const client = await pool.connect();
  let queryQueue = Promise.resolve();
  const database = {
    query(sql, params = []) {
      const result = queryQueue.then(() => client.query(sql, params));
      queryQueue = result.then(() => undefined, () => undefined);
      return result;
    }
  };

  try {
  const [
    globalLeaderboardResult,
    playersResult,
    activityTotalsResult,
    hourlyAverageOnlineResult,
    milestoneResult,
    newPlayersResult
  ] = await Promise.all([
    database.query(`
      WITH alias_candidates AS (
        SELECT LOWER(username) AS username_key, player_uuid, 1 AS priority
        FROM player_activity
        WHERE player_uuid IS NOT NULL
        UNION ALL
        SELECT LOWER(username), player_uuid, 2
        FROM player_name_history
        WHERE player_uuid IS NOT NULL
        UNION ALL
        SELECT LOWER(username), player_uuid, 3
        FROM player_playtime
        WHERE player_uuid IS NOT NULL
      ), alias_owners AS (
        SELECT DISTINCT ON (username_key) username_key, player_uuid
        FROM alias_candidates
        ORDER BY username_key, priority
      ), uuid_activity AS (
        SELECT DISTINCT ON (player_uuid)
          player_uuid, username, registration_at, last_seen, is_online,
          observed_message_count, observed_message_count_at
        FROM player_activity
        WHERE player_uuid IS NOT NULL
        ORDER BY player_uuid, is_online DESC,
                 COALESCE(last_seen, last_online) DESC NULLS LAST, id DESC
      ), uuid_playtime_names AS (
        SELECT DISTINCT ON (player_uuid) player_uuid, username
        FROM player_playtime
        WHERE player_uuid IS NOT NULL
        ORDER BY player_uuid, updated_at DESC NULLS LAST
      ), uuid_keys AS (
        SELECT player_uuid FROM uuid_activity
        UNION
        SELECT player_uuid FROM uuid_playtime_names
      ), uuid_identities AS (
        SELECT
          'uuid:' || keys.player_uuid::text AS identity_key,
          COALESCE(activity.username, playtime.username) AS username,
          keys.player_uuid,
          activity.registration_at,
          activity.last_seen,
          COALESCE(activity.is_online, FALSE) AS is_online,
          activity.observed_message_count,
          activity.observed_message_count_at
        FROM uuid_keys keys
        LEFT JOIN uuid_activity activity USING (player_uuid)
        LEFT JOIN uuid_playtime_names playtime USING (player_uuid)
      ), legacy_names AS (
        SELECT LOWER(username) AS username_key FROM player_activity WHERE player_uuid IS NULL
        UNION
        SELECT LOWER(username) FROM player_playtime WHERE player_uuid IS NULL
      ), legacy_activity AS (
        SELECT DISTINCT ON (LOWER(username))
          LOWER(username) AS username_key, username, registration_at, last_seen,
          is_online, observed_message_count, observed_message_count_at
        FROM player_activity
        WHERE player_uuid IS NULL
        ORDER BY LOWER(username), is_online DESC,
                 COALESCE(last_seen, last_online) DESC NULLS LAST, id DESC
      ), legacy_playtime_names AS (
        SELECT DISTINCT ON (LOWER(username)) LOWER(username) AS username_key, username
        FROM player_playtime
        WHERE player_uuid IS NULL
        ORDER BY LOWER(username), updated_at DESC NULLS LAST
      ), legacy_identities AS (
        SELECT
          'name:' || names.username_key AS identity_key,
          COALESCE(activity.username, playtime.username, names.username_key) AS username,
          NULL::uuid AS player_uuid,
          activity.registration_at,
          activity.last_seen,
          COALESCE(activity.is_online, FALSE) AS is_online,
          activity.observed_message_count,
          activity.observed_message_count_at
        FROM legacy_names names
        LEFT JOIN alias_owners owner USING (username_key)
        LEFT JOIN legacy_activity activity USING (username_key)
        LEFT JOIN legacy_playtime_names playtime USING (username_key)
        WHERE owner.player_uuid IS NULL
      ), identities AS (
        SELECT * FROM uuid_identities
        UNION ALL
        SELECT * FROM legacy_identities
      ), identity_aliases AS (
        SELECT identity_key, LOWER(username) AS username_key FROM identities
        UNION
        SELECT 'uuid:' || owner.player_uuid::text, owner.username_key
        FROM alias_owners owner
        JOIN identities identity ON identity.identity_key = 'uuid:' || owner.player_uuid::text
      ), mapped_playtime AS (
        SELECT
          CASE
            WHEN entry.player_uuid IS NOT NULL THEN 'uuid:' || entry.player_uuid::text
            WHEN owner.player_uuid IS NOT NULL THEN 'uuid:' || owner.player_uuid::text
            ELSE 'name:' || LOWER(entry.username)
          END AS identity_key,
          COALESCE(entry.total_seconds, 0) +
            CASE WHEN entry.tracking_since IS NULL THEN 0
                 ELSE GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (NOW() - entry.tracking_since)))::bigint)
            END AS effective_seconds
        FROM player_playtime entry
        LEFT JOIN alias_owners owner
          ON entry.player_uuid IS NULL AND owner.username_key = LOWER(entry.username)
      ), playtime_totals AS (
        SELECT identity_key, SUM(effective_seconds)::bigint AS total_seconds
        FROM mapped_playtime
        GROUP BY identity_key
      ), mapped_messages AS (
        SELECT
          CASE
            WHEN message.player_uuid IS NOT NULL THEN 'uuid:' || message.player_uuid::text
            WHEN owner.player_uuid IS NOT NULL THEN 'uuid:' || owner.player_uuid::text
            ELSE 'name:' || LOWER(message.username)
          END AS identity_key,
          message.message_count,
          message.created_at
        FROM game_chat_messages message
        LEFT JOIN alias_owners owner
          ON message.player_uuid IS NULL AND owner.username_key = LOWER(message.username)
      ), message_deltas AS (
        SELECT message.identity_key, SUM(message.message_count)::bigint AS total_messages
        FROM mapped_messages message
        JOIN identities identity USING (identity_key)
        WHERE identity.observed_message_count IS NULL
           OR message.created_at > identity.observed_message_count_at
        GROUP BY message.identity_key
      ), whitelist_flags AS (
        SELECT identity.identity_key, TRUE AS is_whitelisted
        FROM identities identity
        WHERE EXISTS (
          SELECT 1 FROM whitelist entry
          WHERE ${whitelistMatchSql('entry', 'identity.username', 'identity.player_uuid')}
        )
      )
      SELECT
        identity.username,
        identity.player_uuid,
        identity.is_online,
        identity.last_seen,
        identity.registration_at,
        COALESCE(playtime.total_seconds, 0)::bigint AS total_seconds,
        (COALESCE(identity.observed_message_count, 0) +
          COALESCE(messages.total_messages, 0))::bigint AS total_messages,
        COALESCE(flags.is_whitelisted, FALSE) AS is_whitelisted
      FROM identities identity
      LEFT JOIN playtime_totals playtime USING (identity_key)
      LEFT JOIN message_deltas messages USING (identity_key)
      LEFT JOIN whitelist_flags flags USING (identity_key)
      ORDER BY total_seconds DESC, LOWER(identity.username)
    `),
    database.query(`
      SELECT
        COUNT(*)::int AS total,
        COUNT(*) FILTER (WHERE pa.is_online = TRUE)::int AS online,
        COUNT(*) FILTER (WHERE COALESCE(pa.is_online, FALSE) = FALSE)::int AS offline
      FROM whitelist w
      LEFT JOIN LATERAL (${WHITELIST_ACTIVITY_LATERAL_SQL}) pa ON TRUE
    `),
    // Unique players per calendar period. Current and previous periods share
    // one source (session history plus players online right now) so the trend
    // compares like with like, and each previous period is cut at the same
    // elapsed point ("yesterday by this time"), not compared as a full period.
    // Session events are TIMESTAMPTZ, so the local calendar is exact; the naive
    // player_activity.last_seen column is not used here.
    database.query(`
      WITH settings AS (
        SELECT COALESCE(
          (SELECT timezone FROM obsidian_farm_analytics_settings WHERE id = 1),
          'Europe/Vilnius'
        ) AS timezone
      ), bounds AS (
        SELECT
          timezone,
          NOW() AT TIME ZONE timezone AS now_local,
          date_trunc('day', NOW() AT TIME ZONE timezone) AS day_start,
          date_trunc('week', NOW() AT TIME ZONE timezone) AS week_start,
          date_trunc('month', NOW() AT TIME ZONE timezone) AS month_start
        FROM settings
      ), windows AS (
        SELECT period, current_start, previous_start,
          LEAST(current_start, previous_start + (now_local - current_start)) AS previous_end
        FROM bounds
        CROSS JOIN LATERAL (VALUES
          ('day', day_start, day_start - INTERVAL '1 day'),
          ('week', week_start, week_start - INTERVAL '1 week'),
          ('month', month_start, month_start - INTERVAL '1 month')
        ) period_windows(period, current_start, previous_start)
      ), ordered_events AS (
        SELECT
          LOWER(username) AS username_key,
          event_type,
          occurred_at AT TIME ZONE bounds.timezone AS occurred_at,
          LAG(event_type) OVER player_events AS previous_event_type,
          LEAD(occurred_at AT TIME ZONE bounds.timezone) OVER player_events AS next_occurred_at
        FROM player_session_events
        CROSS JOIN bounds
        WHERE occurred_at <= NOW()
          AND occurred_at >= (bounds.month_start - INTERVAL '2 months') AT TIME ZONE bounds.timezone
          AND LOWER(username) <> ''
        WINDOW player_events AS (PARTITION BY LOWER(username) ORDER BY occurred_at, id)
      ), presence AS (
        SELECT
          LOWER(username) AS username_key,
          BOOL_OR(
            is_online = TRUE
            AND presence_observed_at >= NOW() - ($1::double precision * INTERVAL '1 millisecond')
          ) AS is_online,
          MAX(presence_observed_at) AS observed_at
        FROM player_activity
        WHERE LOWER(username) <> ''
        GROUP BY LOWER(username)
      ), sessions AS (
        SELECT
          ordered_events.username_key,
          ordered_events.occurred_at AS started_at,
          COALESCE(
            ordered_events.next_occurred_at,
            -- A join without a later event is only still running for a player
            -- who is online now. Older bot disconnects marked players offline
            -- without a leave event; end those sessions at the last presence
            -- observation instead of stretching them to the current moment.
            CASE
              WHEN presence.is_online THEN bounds.now_local
              ELSE GREATEST(
                ordered_events.occurred_at,
                LEAST(bounds.now_local, COALESCE(presence.observed_at AT TIME ZONE bounds.timezone, ordered_events.occurred_at))
              )
            END
          ) AS ended_at
        FROM ordered_events
        CROSS JOIN bounds
        LEFT JOIN presence ON presence.username_key = ordered_events.username_key
        WHERE ordered_events.event_type = 'player_joined'
        UNION ALL
        -- Players already online when the bot (re)connects get no join event.
        -- Their later leave still proves they were on the server at that time.
        SELECT username_key, occurred_at, occurred_at
        FROM ordered_events
        WHERE event_type = 'player_left'
          AND previous_event_type IS DISTINCT FROM 'player_joined'
      ), online_now AS (
        SELECT DISTINCT LOWER(username) AS username_key
        FROM player_activity
        WHERE is_online = TRUE
          AND presence_observed_at >= NOW() - ($1::double precision * INTERVAL '1 millisecond')
          AND LOWER(username) <> ''
      ), seen AS (
        SELECT windows.period, 'current' AS slot, sessions.username_key
        FROM sessions
        JOIN windows ON sessions.ended_at >= windows.current_start
        UNION ALL
        SELECT windows.period, 'current', online_now.username_key
        FROM online_now
        CROSS JOIN windows
        UNION ALL
        SELECT windows.period, 'previous', sessions.username_key
        FROM sessions
        JOIN windows
          ON sessions.started_at <= windows.previous_end
         AND sessions.ended_at >= windows.previous_start
      )
      SELECT
        COUNT(DISTINCT username_key) FILTER (WHERE period = 'day' AND slot = 'current')::int AS seen_today,
        COUNT(DISTINCT username_key) FILTER (WHERE period = 'week' AND slot = 'current')::int AS seen_week,
        COUNT(DISTINCT username_key) FILTER (WHERE period = 'month' AND slot = 'current')::int AS seen_month,
        COUNT(DISTINCT username_key) FILTER (WHERE period = 'day' AND slot = 'previous')::int AS seen_previous_day,
        COUNT(DISTINCT username_key) FILTER (WHERE period = 'week' AND slot = 'previous')::int AS seen_previous_week,
        COUNT(DISTINCT username_key) FILTER (WHERE period = 'month' AND slot = 'previous')::int AS seen_previous_month
      FROM seen
    `, [PLAYER_PRESENCE_TIMEOUT_MS]),
    database.query(`
      WITH ordered_events AS (
        SELECT
          LOWER(username) AS username_key,
          event_type,
          occurred_at,
          LEAD(occurred_at) OVER (
            PARTITION BY LOWER(username)
            ORDER BY occurred_at, id
          ) AS next_occurred_at
        FROM player_session_events
        WHERE occurred_at <= NOW()
          AND LOWER(username) <> ''
      ),
      presence AS (
        SELECT
          LOWER(username) AS username_key,
          BOOL_OR(
            is_online = TRUE
            AND presence_observed_at >= NOW() - ($1::double precision * INTERVAL '1 millisecond')
          ) AS is_online,
          MAX(presence_observed_at) AS observed_at
        FROM player_activity
        WHERE LOWER(username) <> ''
        GROUP BY LOWER(username)
      ),
      sessions AS (
        SELECT
          event.occurred_at AS started_at,
          COALESCE(
            event.next_occurred_at,
            CASE
              WHEN presence.is_online THEN NOW()
              ELSE GREATEST(
                event.occurred_at,
                LEAST(NOW(), COALESCE(presence.observed_at, event.occurred_at))
              )
            END
          ) AS ended_at
        FROM ordered_events event
        LEFT JOIN presence USING (username_key)
        WHERE event.event_type = 'player_joined'
      ),
      event_bounds AS (
        SELECT MIN(first_occurred_at) AS first_occurred_at
        FROM (
          SELECT MIN(occurred_at) AS first_occurred_at FROM ordered_events
          UNION ALL
          SELECT MIN(bucket) FROM server_online_hourly
        ) bounds
      ),
      buckets AS (
        SELECT bucket
        FROM event_bounds
        CROSS JOIN LATERAL generate_series(
          date_trunc('hour', first_occurred_at),
          date_trunc('hour', NOW()),
          INTERVAL '1 hour'
        ) AS bucket_series(bucket)
        WHERE first_occurred_at IS NOT NULL
      ),
      bucket_overlaps AS (
        SELECT
          bucket,
          EXTRACT(EPOCH FROM (
            LEAST(session.ended_at, bucket + INTERVAL '1 hour', NOW())
            - GREATEST(session.started_at, bucket)
          )) AS online_seconds
        FROM sessions session
        CROSS JOIN LATERAL generate_series(
          date_trunc('hour', session.started_at),
          date_trunc('hour', LEAST(session.ended_at, NOW())),
          INTERVAL '1 hour'
        ) AS bucket_series(bucket)
        WHERE session.ended_at > session.started_at
          AND LEAST(session.ended_at, bucket + INTERVAL '1 hour', NOW())
              > GREATEST(session.started_at, bucket)
      ),
      bucket_totals AS (
        SELECT bucket, SUM(online_seconds) AS online_seconds
        FROM bucket_overlaps
        GROUP BY bucket
      ), sampled_online AS (
        SELECT bucket,
               player_sum::numeric / NULLIF(sample_count,0) AS average_online,
               sample_count::numeric AS sample_weight
        FROM server_online_hourly
        WHERE sample_count > 0
      )
      SELECT
        TO_CHAR(buckets.bucket, 'YYYY-MM-DD HH24:00') AS label,
        buckets.bucket,
        COALESCE(
          sampled_online.average_online,
          COALESCE(bucket_totals.online_seconds, 0)
            / NULLIF(EXTRACT(EPOCH FROM (
                LEAST(buckets.bucket + INTERVAL '1 hour', NOW()) - buckets.bucket
              )), 0)
        ) AS average_online,
        COALESCE(
          sampled_online.sample_weight,
          EXTRACT(EPOCH FROM (
            LEAST(buckets.bucket + INTERVAL '1 hour', NOW()) - buckets.bucket
          ))
        ) AS sample_seconds
      FROM buckets
      LEFT JOIN bucket_totals USING (bucket)
      LEFT JOIN sampled_online USING (bucket)
      ORDER BY buckets.bucket
    `, [PLAYER_PRESENCE_TIMEOUT_MS]),
    database.query(`
      SELECT COALESCE(activity.username, w.username) AS username, activity.registration_at
      FROM whitelist w
      JOIN LATERAL (
        SELECT candidate.username, candidate.registration_at
        FROM player_activity candidate
        WHERE candidate.registration_at IS NOT NULL
          AND ${whitelistMatchSql('w', 'candidate.username', 'candidate.player_uuid')}
        ORDER BY candidate.registration_at ASC, candidate.id
        LIMIT 1
      ) activity ON TRUE
    `),
    getNewPlayersPage(null, database)
  ]);

  const totals = playersResult.rows[0] || {};
  const activityTotals = activityTotalsResult.rows[0] || {};
  const leaderboardRows = globalLeaderboardResult.rows.map(row => {
    const seconds = toInt(row.total_seconds);
    return {
      username: row.username,
      uuid: row.player_uuid || null,
      isOnline: Boolean(row.is_online),
      isWhitelisted: Boolean(row.is_whitelisted),
      lastSeen: row.last_seen,
      joinDate: row.registration_at,
      totalSeconds: seconds,
      playtime: formatSeconds(seconds),
      messageCount: toInt(row.total_messages)
    };
  });
  const whitelistedLeaderboardRows = leaderboardRows.filter(row => row.isWhitelisted);

  return {
    players: {
      cacheSchema: PLAYER_STATS_CACHE_SCHEMA,
      total: toInt(totals.total),
      online: toInt(totals.online),
      offline: toInt(totals.offline),
      seenToday: toInt(activityTotals.seen_today),
      seenWeek: toInt(activityTotals.seen_week),
      seenMonth: toInt(activityTotals.seen_month),
      seenPreviousDay: toInt(activityTotals.seen_previous_day),
      seenPreviousWeek: toInt(activityTotals.seen_previous_week),
      seenPreviousMonth: toInt(activityTotals.seen_previous_month)
    },
    playtimeLeaderboards: {
      global: leaderboardRows,
      whitelisted: whitelistedLeaderboardRows
    },
    playtimeLeaderboard: whitelistedLeaderboardRows,
    hourlyAverageOnline: hourlyAverageOnlineResult.rows.map(row => ({
      label: row.label,
      bucket: row.bucket,
      value: Number(Number(row.average_online || 0).toFixed(2)),
      weight: Number(row.sample_seconds || 0)
    })),
    milestones: buildPlayerMilestones(milestoneResult.rows),
    newPlayers: newPlayersResult.players,
    newPlayersPage: {
      limit: newPlayersResult.limit,
      offset: newPlayersResult.offset,
      nextOffset: newPlayersResult.nextOffset,
      hasMore: newPlayersResult.hasMore
    }
  };
  } finally {
    await queryQueue;
    client.release();
  }
}

function refreshPlayerStatsCache() {
  if (playerStatsCachePromise) return playerStatsCachePromise;

  const generation = playerStatsCacheGeneration;
  playerStatsCachePromiseGeneration = generation;
  playerStatsCachePromise = getPlayerStats()
    .then(value => {
      // Only one build runs at a time, so a finished one is always the newest
      // snapshot. Discarding it when players changed mid-build kept the cache
      // (and New Players) stale for as long as presence events kept arriving;
      // store it and only leave it expired so the next read rebuilds.
      playerStatsCacheValue = value;
      playerStatsCacheValueGeneration = generation;
      playerStatsCacheExpiresAt = generation === playerStatsCacheGeneration
        ? Date.now() + PLAYER_STATS_CACHE_TTL_MS
        : 0;
      persistPlayerStatsCache(value).catch(error => {
        console.error('[Site] Could not persist Player Stats cache:', error.message);
      });
      return value;
    })
    .finally(() => {
      playerStatsCachePromise = null;
    });
  return playerStatsCachePromise;
}

async function getCachedPlayerStats({ force = false } = {}) {
  if (force) {
    // Every open tab forces a refresh on the same player event. Share one
    // build of the current data instead of queueing a full rebuild per tab.
    const isCurrent = () => playerStatsCacheValue
      && playerStatsCacheValueGeneration === playerStatsCacheGeneration
      && Date.now() < playerStatsCacheExpiresAt;
    if (isCurrent()) return playerStatsCacheValue;
    if (playerStatsCachePromise) {
      if (playerStatsCachePromiseGeneration === playerStatsCacheGeneration) return playerStatsCachePromise;
      await playerStatsCachePromise.catch(() => {});
      if (isCurrent()) return playerStatsCacheValue;
    }
    return refreshPlayerStatsCache();
  }

  if (playerStatsCacheValue) {
    if (Date.now() >= playerStatsCacheExpiresAt) {
      refreshPlayerStatsCache().catch(error => {
        console.error('[Site] Could not refresh Player Stats cache:', error.message);
      });
    }
    return playerStatsCacheValue;
  }

  return refreshPlayerStatsCache();
}

function obsidianChartBucketKey(value) {
  if (value instanceof Date) return value.toISOString();
  return String(value ?? '');
}

function attachObsidianAccountSegments(items, rows, accounts) {
  const valuesByBucket = new Map();
  for (const row of rows || []) {
    const bucket = obsidianChartBucketKey(row.bucket);
    if (!valuesByBucket.has(bucket)) valuesByBucket.set(bucket, new Map());
    const values = valuesByBucket.get(bucket);
    values.set(String(row.account_id), (values.get(String(row.account_id)) || 0) + toInt(row.mined));
  }
  return (items || []).map(item => {
    const values = valuesByBucket.get(obsidianChartBucketKey(item.bucket)) || new Map();
    return {
      ...item,
      segments: accounts.map(account => ({
        accountId: account.id,
        name: account.name,
        color: account.color,
        value: values.get(String(account.id)) || 0
      }))
    };
  });
}

function aggregateObsidianAccountSeries(items, rows, accountIds) {
  const allowed = accountIds instanceof Set ? accountIds : new Set(accountIds || []);
  const valuesByBucket = new Map();
  for (const row of rows || []) {
    if (!allowed.has(String(row.account_id))) continue;
    const bucket = obsidianChartBucketKey(row.bucket);
    valuesByBucket.set(bucket, (valuesByBucket.get(bucket) || 0) + toInt(row.mined));
  }
  return (items || []).map(item => {
    const bucket = obsidianChartBucketKey(item.bucket);
    return { ...item, value: valuesByBucket.get(bucket) || 0, observed: valuesByBucket.has(bucket) };
  });
}

async function getObsidianStats(currentUser = null, { scope = 'personal', accountId = DEFAULT_MINECRAFT_ACCOUNT_ID, runtimeFarm = null } = {}) {
  assertDatabase();
  const aggregate = scope === 'all';
  const includePrimary = aggregate || accountId === DEFAULT_MINECRAFT_ACCOUNT_ID;
  const chartAccountResult = aggregate
    ? await pool.query(`
      SELECT account.id,account.username,account.display_name,account.color,account.deleted_at
      FROM bot_accounts account
      WHERE account.is_default=TRUE
         OR EXISTS(SELECT 1 FROM obsidian_account_farm_state stats WHERE stats.account_id=account.id)
         OR EXISTS(SELECT 1 FROM obsidian_account_farm_daily stats WHERE stats.account_id=account.id)
         OR EXISTS(SELECT 1 FROM obsidian_account_farm_hourly stats WHERE stats.account_id=account.id)
      ORDER BY account.is_default DESC,account.sort_order,account.created_at,account.id
    `)
    : { rows: [] };
  const chartAccounts = chartAccountResult.rows.map((account, index) => ({
      id: account.id,
      name: account.display_name || account.username,
      color: /^#[0-9a-f]{6}$/i.test(String(account.color || ''))
        ? account.color
        : ['#7cc242', '#4b91e5', '#e5b94b', '#d26cf0'][index % 4],
      archived: Boolean(account.deleted_at)
    }));
  if (includePrimary) {
    await pool.query(`UPDATE obsidian_farm_goals
      SET baseline_mined=COALESCE((SELECT total_mined FROM obsidian_farm_state WHERE id=1),0),updated_at=NOW()
      WHERE baseline_mined IS NULL`);
  }
  const settingsResult = await pool.query(`SELECT timezone, daily_report_enabled, daily_report_hour FROM obsidian_farm_analytics_settings WHERE id=1`);
  const settings = settingsResult.rows[0] || {
    timezone: process.env.OBSIDIAN_ANALYTICS_TIMEZONE || 'Europe/Vilnius',
    daily_report_enabled: process.env.OBSIDIAN_DAILY_REPORT_ENABLED !== 'false',
    daily_report_hour: process.env.OBSIDIAN_DAILY_REPORT_HOUR == null ? 9 : Number(process.env.OBSIDIAN_DAILY_REPORT_HOUR)
  };
  const timezone = currentUser ? await getAccountTimezone(currentUser.id) : (settings.timezone || 'Europe/Vilnius');
  // Aggregate history is immutable account data and survives a soft-deleted
  // bot profile. Personal/live views still require an active account.
  const managedWhere = `a.is_default=FALSE AND ($1::boolean OR (a.deleted_at IS NULL AND stats.account_id=$2::uuid))`;
  const [primaryFarmResult, managedFarmResult, dailyResult, hourlyResult, supplyResult, supplyHistoryResult, annotationsResult, goalsResult, tpsResult, comparisonResult, toolUsageResult, dailyAccountResult, hourlyAccountResult, accountRateResult, activeAccountResult] = await Promise.all([
    includePrimary ? pool.query(`
      SELECT session_mined,total_mined,desired_enabled,session_started_at,
             retired_pickaxes,retired_pickaxe_blocks,target_x,target_y,target_z,target_radius,updated_at
      FROM obsidian_farm_state WHERE id=1
    `) : Promise.resolve({ rows: [] }),
    pool.query(`
      SELECT COALESCE(SUM(stats.session_mined),0)::bigint AS session_mined,
             COALESCE(SUM(stats.total_mined),0)::bigint AS total_mined,
             COALESCE(BOOL_OR(stats.desired_enabled),FALSE) AS desired_enabled,
             MIN(stats.session_started_at) FILTER(WHERE stats.desired_enabled) AS session_started_at,
             COALESCE(SUM(stats.retired_pickaxes),0)::bigint AS retired_pickaxes,
             COALESCE(SUM(stats.retired_pickaxe_blocks),0)::bigint AS retired_pickaxe_blocks,
             COUNT(stats.account_id)::int AS account_count,
             MAX(stats.updated_at) AS updated_at
      FROM obsidian_account_farm_state stats
      JOIN bot_accounts a ON a.id=stats.account_id
      WHERE ${managedWhere}
    `, [aggregate, accountId]),
    pool.query(`
      WITH dates AS (
        SELECT generate_series((NOW() AT TIME ZONE $1)::date-89,(NOW() AT TIME ZONE $1)::date,INTERVAL '1 day')::date AS farm_date
      ), stats AS (
        SELECT farm_date,mined FROM obsidian_farm_daily WHERE $2::boolean
        UNION ALL
        SELECT managed.farm_date,managed.mined
        FROM obsidian_account_farm_daily managed
        JOIN bot_accounts a ON a.id=managed.account_id
        WHERE a.is_default=FALSE AND ($3::boolean OR (a.deleted_at IS NULL AND managed.account_id=$4::uuid))
      ), totals AS (
        SELECT farm_date,SUM(mined)::bigint AS mined FROM stats GROUP BY farm_date
      )
      SELECT TO_CHAR(dates.farm_date,'MM-DD') AS label,dates.farm_date::text AS bucket,
             COALESCE(totals.mined,0)::bigint AS mined
      FROM dates LEFT JOIN totals USING(farm_date) ORDER BY dates.farm_date
    `, [timezone, includePrimary, aggregate, accountId]),
    pool.query(`
      WITH buckets AS (
        SELECT generate_series(date_trunc('hour',NOW()-INTERVAL '167 hours'),date_trunc('hour',NOW()),INTERVAL '1 hour') AS bucket
      ), stats AS (
        SELECT bucket,mined FROM obsidian_farm_hourly WHERE $1::boolean
        UNION ALL
        SELECT managed.bucket,managed.mined
        FROM obsidian_account_farm_hourly managed
        JOIN bot_accounts a ON a.id=managed.account_id
        WHERE a.is_default=FALSE AND ($2::boolean OR (a.deleted_at IS NULL AND managed.account_id=$3::uuid))
      ), totals AS (
        SELECT bucket,SUM(mined)::bigint AS mined FROM stats GROUP BY bucket
      )
      SELECT TO_CHAR(buckets.bucket,'MM-DD HH24:00') AS label,buckets.bucket,
             COALESCE(totals.mined,0)::bigint AS mined,(totals.bucket IS NOT NULL) AS observed
      FROM buckets LEFT JOIN totals USING(bucket) ORDER BY buckets.bucket
    `, [includePrimary, aggregate, accountId]),
    pool.query(`
      SELECT $4::uuid AS account_id,snapshot.supplies,snapshot.observed_at,snapshot.updated_at
      FROM obsidian_farm_supply_snapshot snapshot
      LEFT JOIN bot_account_runtime_state runtime ON runtime.account_id=$4::uuid
      WHERE snapshot.id=1 AND $1::boolean
        AND (NOT $2::boolean OR (
          runtime.status='connected'
          AND runtime.current_task='obsidian'
          AND runtime.updated_at>=NOW()-INTERVAL '15 seconds'
          AND runtime.status_payload->>'connected'='true'
          AND (
            runtime.status_payload#>>'{modules,obsidianFarm,enabled}'='true'
            OR runtime.status_payload#>>'{obsidian,enabled}'='true'
          )
        ))
      UNION ALL
      SELECT stats.account_id,stats.supplies,stats.observed_at,stats.updated_at
      FROM obsidian_account_farm_supply_snapshot stats
      JOIN bot_accounts a ON a.id=stats.account_id
      LEFT JOIN bot_account_runtime_state runtime ON runtime.account_id=stats.account_id
      WHERE a.is_default=FALSE AND a.deleted_at IS NULL AND ($2::boolean OR stats.account_id=$3::uuid)
        AND (NOT $2::boolean OR (
          runtime.status='connected'
          AND runtime.current_task='obsidian'
          AND runtime.updated_at>=NOW()-INTERVAL '15 seconds'
          AND runtime.status_payload->>'connected'='true'
          AND (
            runtime.status_payload#>>'{modules,obsidianFarm,enabled}'='true'
            OR runtime.status_payload#>>'{obsidian,enabled}'='true'
          )
        ))
    `, [includePrimary, aggregate, accountId, DEFAULT_MINECRAFT_ACCOUNT_ID]),
    pool.query(`
      SELECT $4::uuid AS account_id,supplies,observed_at
      FROM obsidian_farm_supply_history
      WHERE observed_at>=NOW()-INTERVAL '7 days' AND $1::boolean
      UNION ALL
      SELECT stats.account_id,stats.supplies,stats.observed_at
      FROM obsidian_account_farm_supply_history stats
      JOIN bot_accounts a ON a.id=stats.account_id
      WHERE stats.observed_at>=NOW()-INTERVAL '7 days' AND a.is_default=FALSE AND a.deleted_at IS NULL
        AND ($2::boolean OR stats.account_id=$3::uuid)
      ORDER BY observed_at
    `, [includePrimary, aggregate, accountId, DEFAULT_MINECRAFT_ACCOUNT_ID]),
    pool.query(`
      SELECT CONCAT('primary:',id) AS id,$4::uuid AS account_id,event_type,title,details,occurred_at
      FROM obsidian_farm_annotations
      WHERE occurred_at>=NOW()-INTERVAL '90 days' AND $1::boolean
      UNION ALL
      SELECT CONCAT('managed:',stats.id) AS id,stats.account_id,stats.event_type,stats.title,stats.details,stats.occurred_at
      FROM obsidian_account_farm_annotations stats
      JOIN bot_accounts a ON a.id=stats.account_id
      WHERE stats.occurred_at>=NOW()-INTERVAL '90 days' AND a.is_default=FALSE
        AND ($2::boolean OR (a.deleted_at IS NULL AND stats.account_id=$3::uuid))
      ORDER BY occurred_at
    `, [includePrimary, aggregate, accountId, DEFAULT_MINECRAFT_ACCOUNT_ID]),
    includePrimary ? pool.query(`SELECT id,name,target_total,baseline_mined,active,created_at,reached_at FROM obsidian_farm_goals ORDER BY active DESC,created_at DESC`) : Promise.resolve({ rows: [] }),
    includePrimary ? pool.query(`SELECT sampled_at,tps FROM bot_tps_samples WHERE sampled_at>=NOW()-INTERVAL '7 days' ORDER BY sampled_at`) : Promise.resolve({ rows: [] }),
    pool.query(`
      WITH daily AS (
        SELECT farm_date,mined FROM obsidian_farm_daily WHERE $2::boolean
        UNION ALL
        SELECT stats.farm_date,stats.mined FROM obsidian_account_farm_daily stats
        JOIN bot_accounts a ON a.id=stats.account_id
        WHERE a.is_default=FALSE AND ($3::boolean OR (a.deleted_at IS NULL AND stats.account_id=$4::uuid))
      ), hourly AS (
        SELECT bucket,mined FROM obsidian_farm_hourly WHERE $2::boolean
        UNION ALL
        SELECT stats.bucket,stats.mined FROM obsidian_account_farm_hourly stats
        JOIN bot_accounts a ON a.id=stats.account_id
        WHERE a.is_default=FALSE AND ($3::boolean OR (a.deleted_at IS NULL AND stats.account_id=$4::uuid))
      )
      SELECT COALESCE(SUM(mined) FILTER(WHERE farm_date=(NOW() AT TIME ZONE $1)::date),0)::bigint AS today,
        COALESCE(SUM(mined) FILTER(WHERE farm_date=(NOW() AT TIME ZONE $1)::date-1),0)::bigint AS yesterday,
        COALESCE((SELECT SUM(mined) FROM hourly WHERE bucket>=(((NOW() AT TIME ZONE $1)::date-1)::timestamp AT TIME ZONE $1) AND bucket<NOW()-INTERVAL '1 day'),0)::bigint AS yesterday_comparable,
        COALESCE(SUM(mined) FILTER(WHERE farm_date BETWEEN (NOW() AT TIME ZONE $1)::date-6 AND (NOW() AT TIME ZONE $1)::date),0)::bigint AS week,
        COALESCE(SUM(mined) FILTER(WHERE farm_date BETWEEN (NOW() AT TIME ZONE $1)::date-13 AND (NOW() AT TIME ZONE $1)::date-7),0)::bigint AS previous_week
      FROM daily
    `, [timezone, includePrimary, aggregate, accountId]),
    pool.query(`
      SELECT $4::uuid AS account_id,tool_name,blocks_mined,durability_used,remaining_percent,changed_at
      FROM obsidian_farm_tool_usage WHERE changed_at>=NOW()-INTERVAL '90 days' AND $1::boolean
      UNION ALL
      SELECT stats.account_id,stats.tool_name,stats.blocks_mined,stats.durability_used,stats.remaining_percent,stats.changed_at
      FROM obsidian_account_farm_tool_usage stats
      JOIN bot_accounts a ON a.id=stats.account_id
      WHERE stats.changed_at>=NOW()-INTERVAL '90 days' AND a.is_default=FALSE
        AND ($2::boolean OR (a.deleted_at IS NULL AND stats.account_id=$3::uuid))
      ORDER BY changed_at
    `, [includePrimary, aggregate, accountId, DEFAULT_MINECRAFT_ACCOUNT_ID]),
    aggregate ? pool.query(`
      SELECT $1::uuid AS account_id,farm_date::text AS bucket,mined
      FROM obsidian_farm_daily
      WHERE farm_date>=(NOW() AT TIME ZONE $2)::date-89
      UNION ALL
      SELECT stats.account_id,stats.farm_date::text AS bucket,stats.mined
      FROM obsidian_account_farm_daily stats
      JOIN bot_accounts a ON a.id=stats.account_id
      WHERE stats.farm_date>=(NOW() AT TIME ZONE $2)::date-89
        AND a.is_default=FALSE
    `, [DEFAULT_MINECRAFT_ACCOUNT_ID, timezone]) : Promise.resolve({ rows: [] }),
    aggregate ? pool.query(`
      SELECT $1::uuid AS account_id,bucket,mined
      FROM obsidian_farm_hourly
      WHERE bucket>=date_trunc('hour',NOW()-INTERVAL '167 hours')
      UNION ALL
      SELECT stats.account_id,stats.bucket,stats.mined
      FROM obsidian_account_farm_hourly stats
      JOIN bot_accounts a ON a.id=stats.account_id
      WHERE stats.bucket>=date_trunc('hour',NOW()-INTERVAL '167 hours')
        AND a.is_default=FALSE
    `, [DEFAULT_MINECRAFT_ACCOUNT_ID]) : Promise.resolve({ rows: [] }),
    aggregate ? pool.query(`
      SELECT $1::uuid AS account_id,session_mined,total_mined,desired_enabled,session_started_at,
             retired_pickaxes,retired_pickaxe_blocks,updated_at
      FROM obsidian_farm_state
      WHERE id=1
      UNION ALL
      SELECT stats.account_id,stats.session_mined,stats.total_mined,stats.desired_enabled,stats.session_started_at,
             stats.retired_pickaxes,stats.retired_pickaxe_blocks,stats.updated_at
      FROM obsidian_account_farm_state stats
      JOIN bot_accounts a ON a.id=stats.account_id
      WHERE a.is_default=FALSE
    `, [DEFAULT_MINECRAFT_ACCOUNT_ID]) : Promise.resolve({ rows: [] }),
    aggregate ? pool.query(`
      SELECT a.id AS account_id
      FROM bot_accounts a
      JOIN bot_account_runtime_state runtime ON runtime.account_id=a.id
      WHERE a.deleted_at IS NULL
        AND runtime.status='connected'
        AND runtime.current_task='obsidian'
        AND runtime.updated_at>=NOW()-INTERVAL '15 seconds'
        AND runtime.status_payload->>'connected'='true'
        AND (
          runtime.status_payload#>>'{modules,obsidianFarm,enabled}'='true'
          OR runtime.status_payload#>>'{obsidian,enabled}'='true'
        )
    `) : Promise.resolve({ rows: [] })
  ]);

  const farmRows = [
    ...primaryFarmResult.rows,
    ...((aggregate || !includePrimary) && managedFarmResult.rows[0] ? [managedFarmResult.rows[0]] : [])
  ];
  if (!aggregate && !includePrimary && runtimeFarm?.config) {
    const row = farmRows[0] || {};
    row.target_x = runtimeFarm.config.x;
    row.target_y = runtimeFarm.config.y;
    row.target_z = runtimeFarm.config.z;
    row.target_radius = runtimeFarm.config.maxCauldronDist;
  }
  const farm = compactFarmState(combineFarmStateRows(farmRows));
  const activeAccountIds = new Set(activeAccountResult.rows.map(row => String(row.account_id)));
  const activeAccountRows = rows => aggregate
    ? (rows || []).filter(row => activeAccountIds.has(String(row.account_id ?? row.accountId)))
    : (rows || []);
  const activeFarmRows = activeAccountRows(accountRateResult.rows);
  if (aggregate) {
    farm.sessionPerHour = activeFarmRows
      .reduce((sum, row) => sum + compactFarmState(row).sessionPerHour, 0);
    farm.sessionPerMinute = Number((farm.sessionPerHour / 60).toFixed(1));
    farm.desiredEnabled = activeAccountIds.size > 0;
  }
  const hourlyTotals = hourlyResult.rows.map(row => ({
    label: row.label,
    bucket: row.bucket,
    value: toInt(row.mined),
    observed: Boolean(row.observed)
  }));
  const dailyTotals = dailyResult.rows.map(row => ({
    label: row.label,
    bucket: row.bucket,
    value: toInt(row.mined)
  }));
  const hourly = aggregate
    ? attachObsidianAccountSegments(hourlyTotals, hourlyAccountResult.rows, chartAccounts)
    : hourlyTotals;
  const daily = aggregate
    ? attachObsidianAccountSegments(dailyTotals, dailyAccountResult.rows, chartAccounts)
    : dailyTotals;
  const analyticsHourly = aggregate
    ? aggregateObsidianAccountSeries(hourlyTotals, hourlyAccountResult.rows, activeAccountIds)
    : hourly;
  const last7Days = daily.slice(-7).reduce((sum, item) => sum + item.value, 0);

  const supplies = normalizeSupplySnapshot(combineRawSupplySnapshots(supplyResult.rows));
  const accountFarmById = new Map(accountRateResult.rows.map(row => [
    String(row.account_id),
    compactFarmState(row)
  ]));
  const chartAccountById = new Map(chartAccounts.map(account => [String(account.id), account]));
  const supplyAccounts = aggregate
    ? supplyResult.rows.map(row => {
        const accountId = String(row.account_id);
        return {
          accountId,
          name: chartAccountById.get(accountId)?.name || accountId,
          farm: accountFarmById.get(accountId) || compactFarmState(),
          supplies: normalizeSupplySnapshot(row)
        };
      })
    : [];
  const goals = goalsResult.rows.map(row => {
    const targetTotal = toInt(row.target_total);
    const baselineMined = toInt(row.baseline_mined);
    const progress = Math.max(0, farm.totalMined - baselineMined);
    return { id: row.id, name: row.name, targetTotal, baselineMined, progress: Math.min(targetTotal, progress), remaining: Math.max(0, targetTotal - progress), active: row.active, createdAt: row.created_at, reachedAt: row.reached_at };
  });
  const annotations = annotationsResult.rows.map(row => ({ id: row.id, accountId: row.account_id, eventType: row.event_type, title: row.title, details: row.details, occurredAt: row.occurred_at }));
  const comparison = comparisonResult.rows[0] || {};
  const farmPayload = { ...farm, todayMined: toInt(comparison.today), last7Days };
  farmPayload.running = !aggregate && typeof runtimeFarm?.enabled === 'boolean'
    ? Boolean(runtimeFarm.enabled)
    : null;
  const supplyHistory = aggregate
    ? aggregateSupplyHistory(activeAccountRows(supplyHistoryResult.rows))
    : supplyHistoryResult.rows;
  const accountCount = aggregate
    ? activeAccountIds.size
    : 1;
  const analyticsFarm = aggregate
    ? { ...compactFarmState(combineFarmStateRows(activeFarmRows)), desiredEnabled: activeAccountIds.size > 0, running: activeAccountIds.size > 0 }
    : farmPayload;
  const analyticsAnnotations = activeAccountRows(annotations);
  // Tool usage is a historical efficiency baseline, so archived accounts stay
  // in it. Live downtime and forecasts remain scoped to active runtimes.
  const analyticsToolUsage = aggregate ? toolUsageResult.rows : activeAccountRows(toolUsageResult.rows);
  const analyticsNow = new Date();
  const accountProduction = aggregate
    ? [...activeAccountIds].map(activeId => {
        const accountHourly = aggregateObsidianAccountSeries(hourlyTotals, hourlyAccountResult.rows, new Set([activeId]));
        const production = calculateHourlyProduction(accountHourly, analyticsNow);
        const accountAnnotations = analyticsAnnotations.filter(row => String(row.accountId ?? row.account_id) === activeId);
        const downtime = calculateDowntime(
          accountAnnotations,
          analyticsNow.getTime() - 7 * 24 * 60 * 60 * 1000,
          analyticsNow.getTime()
        );
        return {
          rawRate: production.rawRate,
          adjustedRate: production.rawRate * Math.max(0, 1 - downtime.percent / 100),
          sampleHours: production.sampleHours
        };
      })
    : [];
  const aggregateProduction = aggregate
    ? {
        productionRate: accountProduction.reduce((sum, item) => sum + item.rawRate, 0),
        adjustedProductionRate: accountProduction.reduce((sum, item) => sum + item.adjustedRate, 0),
        productionSampleHours: accountProduction.length
          ? Math.min(...accountProduction.map(item => item.sampleHours))
          : 0
      }
    : {};
  return {
    scope: aggregate ? 'all' : 'personal',
    accountId,
    farm: {
      ...farmPayload
    },
    hourly,
    daily,
    chartAccounts,
    supplies,
    supplyAccounts,
    settings: { timezone, dailyReportEnabled: settings.daily_report_enabled, dailyReportHour: settings.daily_report_hour },
    goals,
    annotations,
    analytics: calculateAnalytics({ farm: analyticsFarm, hourly: analyticsHourly, supplies, goals, annotations: analyticsAnnotations, accountCount, now: analyticsNow,
      ...aggregateProduction,
      supplyHistory, toolUsage: analyticsToolUsage, tps: tpsResult.rows,
      comparison: { today: comparison.today, yesterdayComparable: comparison.yesterday_comparable, yesterday: comparison.yesterday, week: comparison.week, previousWeek: comparison.previous_week } })
  };
}

function validAccountId(value) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(value || ''));
}

async function getAccountRegistry() {
  assertDatabase();
  if (!accountRegistry) {
    accountRegistry = new AccountRegistry(new AccountRepository(pool));
    await accountRegistry.load();
  }
  return accountRegistry;
}

function cleanAccountInput(body, { partial = false } = {}) {
  const input = {};
  const assign = (key, value) => { if (!partial || Object.hasOwn(body, key)) input[key] = value; };
  assign('username', String(body.username || '').trim());
  assign('displayName', String(body.displayName || body.username || '').trim());
  assign('host', String(body.host || '').trim());
  assign('port', Number(body.port || 25565));
  assign('minecraftVersion', body.minecraftVersion ? String(body.minecraftVersion).trim() : null);
  assign('authType', String(body.authType || 'microsoft').toLowerCase());
  assign('enabled', body.enabled !== false);
  assign('color', body.color ? String(body.color).slice(0, 16).toLowerCase() : null);
  assign('role', String(body.role || 'general').trim().toLowerCase());
  assign('pearlKeyword', normalizePearlKeyword(body.pearlKeyword));
  if ((!partial || Object.hasOwn(body, 'reconnectBackoffMs'))) assign('reconnectBackoffMs', Number(body.reconnectBackoffMs) || 5000);
  if (Object.hasOwn(input, 'username') && !/^[A-Za-z0-9_]{1,16}$/.test(input.username)) throw Object.assign(new Error('Invalid Minecraft username.'), { statusCode: 400 });
  if (Object.hasOwn(input, 'displayName') && (!input.displayName || input.displayName.length > 96)) throw Object.assign(new Error('Display name is required and must be at most 96 characters.'), { statusCode: 400 });
  if (Object.hasOwn(input, 'host') && (!input.host || input.host.length > 255 || /[\s/]/.test(input.host))) throw Object.assign(new Error('Invalid Minecraft server address.'), { statusCode: 400 });
  if (Object.hasOwn(input, 'port') && (!Number.isInteger(input.port) || input.port < 1 || input.port > 65535)) throw Object.assign(new Error('Port must be between 1 and 65535.'), { statusCode: 400 });
  if (Object.hasOwn(input, 'authType') && !['microsoft','offline'].includes(input.authType)) throw Object.assign(new Error('Unsupported authentication type.'), { statusCode: 400 });
  if (Object.hasOwn(input, 'color') && input.color != null && !normalizeAccountColor(input.color)) throw Object.assign(new Error('Account color must be a six-digit hex color.'), { statusCode: 400 });
  if (Object.hasOwn(input, 'role') && !['general','pearl_loader','mapartist','area_explorer'].includes(input.role)) throw Object.assign(new Error('Unsupported bot role.'), { statusCode: 400 });
  if (Object.hasOwn(input, 'pearlKeyword') && pearlKeywordProblem(input.pearlKeyword)) {
    throw Object.assign(new Error(pearlKeywordProblem(input.pearlKeyword)), { statusCode: 400 });
  }
  return input;
}

// Each Pearl Loader stands at its own base; players call it by its word, so
// two loaders cannot share one. Only a loader keeps a word.
function settlePearlKeyword(registry, changes, account = null) {
  const role = Object.hasOwn(changes, 'role') ? changes.role : account?.role || 'general';
  if (role !== 'pearl_loader') {
    if (account?.pearlKeyword || changes.pearlKeyword) changes.pearlKeyword = null;
    return;
  }
  const keyword = Object.hasOwn(changes, 'pearlKeyword') ? changes.pearlKeyword : normalizePearlKeyword(account?.pearlKeyword);
  if (!keyword) return;
  const taken = registry.list().find(item => item.id !== account?.id && item.role === 'pearl_loader' &&
    normalizePearlKeyword(item.pearlKeyword) === keyword);
  if (taken) {
    throw Object.assign(new Error(`Pearl Loader ${taken.displayName || taken.username} already uses the word "${keyword}".`), { statusCode:409 });
  }
}

async function accountPayloads() {
  const registry = await getAccountRegistry();
  const states = await pool.query('SELECT account_id,status,current_task,last_error,started_at,updated_at,status_payload,NOW() AS db_now FROM bot_account_runtime_state');
  const byId = new Map(states.rows.map(row => [row.account_id, row]));
  return registry.list().map(account => {
    const runtime = byId.get(account.id) || {};
    const statusPayload = freshStoredRuntimePayload(runtime.status_payload, runtime.updated_at, runtimeClockNow(runtime));
    const confirmedConnected = runtime.status === 'connected' && statusPayload?.connected === true;
    const unconfirmedConnectedState = runtime.status === 'connected' && !confirmedConnected;
    return {
      ...account,
      status: unconfirmedConnectedState ? (account.enabled ? 'stopped' : 'disabled') : runtime.status || (account.enabled ? 'stopped' : 'disabled'),
      task: unconfirmedConnectedState ? 'idle' : runtime.current_task || 'idle',
      lastError: runtime.last_error || null,
      startedAt: unconfirmedConnectedState ? null : runtime.started_at || null,
      statusUpdatedAt: runtime.updated_at || null,
      statusPayload
    };
  });
}

// The primary bot reports health, food and ping in its own snapshot, not in the
// runtime state the other bots share; the Overview shows them side by side.
async function withPrimaryVitals(accounts, database = pool) {
  const primary = accounts.find(account => account.isDefault);
  if (!primary || primary.statusPayload?.connected !== true) return accounts;
  const result = await database.query('SELECT status FROM bot_status_snapshots WHERE id=1').catch(() => ({ rows:[] }));
  const status = result.rows[0]?.status;
  if (!status) return accounts;
  const vitals = Object.fromEntries(['health', 'food', 'ping', 'dimension', 'playerCount']
    .filter(key => primary.statusPayload[key] == null && status[key] != null)
    .map(key => [key, status[key]]));
  return accounts.map(account => account === primary
    ? { ...account, statusPayload:{ ...account.statusPayload, ...vitals } }
    : account);
}

// A Microsoft sign-in code would let its reader link the bot's account: admins only
function accountForUser(account, user) {
  if (user?.role === 'admin' || !account.statusPayload) return account;
  const { deviceCode, verificationUri, ...statusPayload } = account.statusPayload;
  return { ...account, statusPayload };
}

// The bots' own accounts hold no presence lease in player_activity, so the
// leaderboard would show a connected bot as offline.
function withBotPresence(stats, accounts) {
  const online = new Set(accounts
    .filter(account => account.status === 'connected' && account.statusPayload?.connected === true)
    .map(account => String(account.statusPayload.username || account.username || '').toLowerCase())
    .filter(Boolean));
  if (!online.size || !stats?.playtimeLeaderboards) return stats;
  const mark = rows => (rows || []).map(row => (
    !row.isOnline && online.has(String(row.username || '').toLowerCase()) ? { ...row, isOnline:true } : row
  ));
  const whitelisted = mark(stats.playtimeLeaderboards.whitelisted);
  return {
    ...stats,
    playtimeLeaderboards:{ global:mark(stats.playtimeLeaderboards.global), whitelisted },
    playtimeLeaderboard:whitelisted
  };
}

const MANAGED_RUNTIME_HEARTBEAT_TIMEOUT_MS = 15_000;

// updated_at is stamped by the database clock, so its age is measured against that
// clock too: the site's own clock may run seconds apart from it, which made a bot
// writing every 5 s look expired on some reads and live on others.
function runtimeClockNow(row) {
  const dbNow = row?.db_now == null ? NaN : new Date(row.db_now).getTime();
  return Number.isFinite(dbNow) ? dbNow : Date.now();
}

function freshStoredRuntimePayload(payload, updatedAt, now = Date.now()) {
  if (!payload || typeof payload !== 'object') return payload || null;
  if (payload.connected !== true) {
    if (payload.status !== 'connected') return payload;
    return {
      ...payload,
      connected: false,
      status: 'stopped',
      health: null,
      food: null,
      ping: null,
      nearbyPlayers: [],
      lastOfflineReason: payload.lastOfflineReason || 'Runtime reported no active Minecraft connection.'
    };
  }
  const heartbeatAt = new Date(updatedAt).getTime();
  if (Number.isFinite(heartbeatAt) && now-heartbeatAt <= MANAGED_RUNTIME_HEARTBEAT_TIMEOUT_MS) return payload;
  return {
    ...payload,
    connected: false,
    status: 'stopped',
    health: null,
    food: null,
    ping: null,
    nearbyPlayers: [],
    lastOfflineReason: payload.lastOfflineReason || 'Runtime heartbeat expired.'
  };
}

async function scopedAccountRuntime(url, currentUser) {
  const accountId = String(url.searchParams.get('accountId') || '');
  if (!accountId) return null;
  if (!validAccountId(accountId)) throw Object.assign(new Error('Invalid account ID.'), { statusCode:400 });
  const registry = await getAccountRegistry();
  const account = registry.get(accountId);
  if (!account) throw Object.assign(new Error('Minecraft account not found.'), { statusCode:404 });
  if (account.isDefault) return null;
  assertBotOperator(currentUser);
  const stateResult = await pool.query('SELECT status_payload,updated_at,NOW() AS db_now FROM bot_account_runtime_state WHERE account_id=$1::uuid',[accountId]);
  const storedState = stateResult.rows[0];
  const botStatus = freshStoredRuntimePayload(storedState?.status_payload, storedState?.updated_at, runtimeClockNow(storedState))
    || {accountId,username:account.username,server:`${account.host}:${account.port}`,connected:false,status:account.enabled?'stopped':'disabled',task:'idle'};
  return { account, bot:botStatus, observedAt:storedState?.updated_at || account.updatedAt };
}

async function getKillAuraStats(currentUser, url) {
  assertDatabase();
  const scoped = await scopedAccountRuntime(url, currentUser);
  const accountId = scoped?.account?.id || DEFAULT_MINECRAFT_ACCOUNT_ID;
  const timezone = await getAccountTimezone(currentUser.id);
  const [stateResult, killsResult, defaultBotResult, hourlyKillsResult, dailyKillsResult, monthlyKillsResult] = await Promise.all([
    pool.query(`
      WITH inserted AS (
        INSERT INTO kill_aura_state(account_id)
        VALUES($1::uuid)
        ON CONFLICT(account_id) DO NOTHING
        RETURNING desired_enabled,selected_mobs,attack_range,criticals_enabled,updated_at
      )
      SELECT desired_enabled,selected_mobs,attack_range,criticals_enabled,updated_at FROM inserted
      UNION ALL
      SELECT desired_enabled,selected_mobs,attack_range,criticals_enabled,updated_at
      FROM kill_aura_state
      WHERE account_id=$1::uuid
      LIMIT 1
    `, [accountId]),
    pool.query(`
      SELECT mob_name,kills,updated_at
      FROM kill_aura_kills
      WHERE account_id=$1::uuid
      ORDER BY kills DESC,mob_name
    `, [accountId]),
    scoped
      ? Promise.resolve({ rows: [] })
      : pool.query('SELECT status,observed_at FROM bot_status_snapshots WHERE id=1'),
    pool.query(`
      WITH buckets AS (
        SELECT generate_series(
          date_trunc('hour',NOW()-INTERVAL '167 hours'),
          date_trunc('hour',NOW()),
          INTERVAL '1 hour'
        ) AS bucket
      ), totals AS (
        SELECT bucket,SUM(kills)::bigint AS kills
        FROM kill_aura_hourly_kills
        WHERE account_id=$1::uuid
          AND bucket>=date_trunc('hour',NOW()-INTERVAL '167 hours')
        GROUP BY bucket
      )
      SELECT buckets.bucket,COALESCE(totals.kills,0)::bigint AS kills
      FROM buckets LEFT JOIN totals USING(bucket)
      ORDER BY buckets.bucket
    `, [accountId]),
    pool.query(`
      WITH dates AS (
        SELECT generate_series(
          (NOW() AT TIME ZONE $2)::date-89,
          (NOW() AT TIME ZONE $2)::date,
          INTERVAL '1 day'
        )::date AS bucket
      ), totals AS (
        SELECT (bucket AT TIME ZONE $2)::date AS bucket,SUM(kills)::bigint AS kills
        FROM kill_aura_hourly_kills
        WHERE account_id=$1::uuid
          AND bucket>=NOW()-INTERVAL '91 days'
        GROUP BY (bucket AT TIME ZONE $2)::date
      )
      SELECT dates.bucket::text AS bucket,COALESCE(totals.kills,0)::bigint AS kills
      FROM dates LEFT JOIN totals USING(bucket)
      ORDER BY dates.bucket
    `, [accountId, timezone]),
    pool.query(`
      WITH bounds AS (
        SELECT COALESCE(
          MIN(date_trunc('month',bucket AT TIME ZONE $2)),
          date_trunc('month',NOW() AT TIME ZONE $2)
        ) AS first_month
        FROM kill_aura_hourly_kills
        WHERE account_id=$1::uuid
      ), months AS (
        SELECT generate_series(
          bounds.first_month,
          date_trunc('month',NOW() AT TIME ZONE $2),
          INTERVAL '1 month'
        )::date AS bucket
        FROM bounds
      ), totals AS (
        SELECT date_trunc('month',bucket AT TIME ZONE $2)::date AS bucket,SUM(kills)::bigint AS kills
        FROM kill_aura_hourly_kills
        WHERE account_id=$1::uuid
        GROUP BY date_trunc('month',bucket AT TIME ZONE $2)::date
      )
      SELECT months.bucket::text AS bucket,COALESCE(totals.kills,0)::bigint AS kills
      FROM months LEFT JOIN totals USING(bucket)
      ORDER BY months.bucket
    `, [accountId, timezone])
  ]);
  const saved = stateResult.rows[0] || {};
  const runtimeBot = scoped?.bot || defaultBotResult.rows[0]?.status || {};
  const runtime = runtimeBot.killAura || {};
  const runtimeConnected = Boolean(runtimeBot.connected);
  const killCounts = new Map(killsResult.rows.map(row => [row.mob_name, toInt(row.kills)]));
  const selectedMobs = normalizeKillAuraTargets(saved.selected_mobs);
  const mobs = KILL_AURA_MOBS.map(mob => ({
    ...mob,
    selected: selectedMobs.includes(mob.id),
    kills: killCounts.get(mob.id) || 0
  }));

  return {
    accountId,
    state: {
      enabled: Boolean(saved.desired_enabled),
      active: Boolean(runtime.active && runtimeConnected),
      selectedMobs,
      attackRange: normalizeKillAuraRange(saved.attack_range ?? runtime.attackRange),
      criticalsEnabled: Boolean(saved.criticals_enabled),
      currentTarget: runtimeConnected ? runtime.currentTarget || null : null,
      currentWeapon: runtimeConnected ? runtime.currentWeapon || null : null,
      sessionKills: toInt(runtime.sessionKills),
      sessionStartedAt: runtime.sessionStartedAt || null,
      lastError: runtime.lastError || null,
      updatedAt: saved.updated_at || null,
      observedAt: scoped?.observedAt || defaultBotResult.rows[0]?.observed_at || null
    },
    totalKills: killsResult.rows.reduce((sum, row) => sum + toInt(row.kills), 0),
    killHistory: {
      hourly: hourlyKillsResult.rows.map(row => ({ bucket: row.bucket, value: toInt(row.kills) })),
      daily: dailyKillsResult.rows.map(row => ({ bucket: row.bucket, label: String(row.bucket).slice(5), value: toInt(row.kills) })),
      monthly: monthlyKillsResult.rows.map(row => ({ bucket: row.bucket, label: String(row.bucket).slice(0, 7), value: toInt(row.kills) }))
    },
    mobs
  };
}

const STONE_MINER_PICKAXES = ['netherite_pickaxe', 'diamond_pickaxe', 'iron_pickaxe', 'stone_pickaxe', 'golden_pickaxe', 'wooden_pickaxe'];
const STONE_MINER_STONES = new Set(['stone', 'cobblestone', 'mossy_cobblestone', 'granite', 'diorite', 'andesite', 'deepslate', 'cobbled_deepslate', 'tuff', 'basalt', 'smooth_basalt', 'blackstone']);
const STONE_MINER_FOODS = ['bread', 'apple', 'beef', 'steak', 'porkchop', 'mutton', 'chicken', 'rabbit', 'carrot', 'potato', 'pie', 'stew', 'melon', 'cookie', 'kelp', 'cod', 'salmon', 'berries', 'beetroot'];

// Where the learned line runs from the bot: a compass side (or up/down) and
// whether it is at head or feet height
// Blocks mined in the last 60 minutes: the current hour so far plus the part
// of the previous hour the window still covers. Built from the stored hours,
// it survives restarts and moves smoothly, unlike a per-session average
function stoneMinerLastHour(rows, now = Date.now()) {
  const current = rows.at(-1);
  if (!current) return 0;
  const elapsed = Math.min(1, Math.max(0, (now - new Date(current.bucket).getTime()) / 3_600_000));
  const previous = rows.at(-2);
  return Math.round(toInt(current.blocks) + (previous ? toInt(previous.blocks) * (1 - elapsed) : 0));
}

function stoneMinerDirection(anchor, blocks) {
  const first = blocks[0];
  if (!anchor || !first) return null;
  const dx = first.x - anchor.x;
  const dz = first.z - anchor.z;
  const dy = first.y - anchor.y;
  let side;
  if (blocks.length > 1 && blocks[1].x === first.x && blocks[1].z === first.z) side = blocks[1].y > first.y ? 'up' : 'down';
  else if (Math.abs(dx) >= Math.abs(dz)) side = dx > 0 ? 'east' : 'west';
  else side = dz > 0 ? 'south' : 'north';
  const height = dy >= 1 ? 'head' : dy === 0 ? 'feet' : 'below';
  return { side, height };
}

// The setup holds coordinates, so the Trader tab is for administrators and operators
async function getTraderState(currentUser, url) {
  assertDatabase();
  assertBotOperator(currentUser);
  const scoped = await scopedAccountRuntime(url, currentUser);
  const defaultBotResult = scoped
    ? { rows: [] }
    : await pool.query('SELECT status,observed_at FROM bot_status_snapshots WHERE id=1');
  const runtimeBot = scoped?.bot || defaultBotResult.rows[0]?.status || {};
  const trader = runtimeBot.trader || runtimeBot.modules?.trader || {};
  const connected = Boolean(runtimeBot.connected ?? runtimeBot.status === 'online');
  return {
    state: {
      ...trader,
      enabled: Boolean(trader.enabled || trader.desiredEnabled),
      running: Boolean(trader.running && connected),
      scanning: Boolean(trader.scanning && connected),
      connected,
      observedAt: scoped?.observedAt || defaultBotResult.rows[0]?.observed_at || null
    }
  };
}

function assertMapartist(account) {
  if (account?.role !== 'mapartist') {
    throw Object.assign(new Error('Give this account the Mapartist role first.'), { statusCode:409 });
  }
}

// Coordinates again, so for administrators and operators. The schematic itself
// is sent only when the page does not have it yet (?schematic=<its id>)
async function getMapartistState(currentUser, url) {
  assertDatabase();
  assertBotOperator(currentUser);
  const scoped = await scopedAccountRuntime(url, currentUser);
  const accountId = scoped?.account?.id || DEFAULT_MINECRAFT_ACCOUNT_ID;
  const available = scoped?.account?.role === 'mapartist';
  const known = String(url.searchParams.get('schematic') || '');
  const { rows } = available ? await pool.query(`SELECT id,name,tiles_x,tiles_z,counts,uploaded_at,
      CASE WHEN id::text=$2 THEN NULL ELSE tiles END AS tiles
    FROM mapartist_schematics WHERE account_id=$1::uuid`, [accountId, known]) : { rows: [] };
  const queued = available ? await pool.query(`SELECT id,name,tiles_x,tiles_z FROM mapartist_queue
    WHERE account_id=$1::uuid ORDER BY position,id`, [accountId]) : { rows: [] };
  const stored = rows[0];
  const module = { ...scoped?.bot?.modules?.mapartist };
  // A bot that has not been on for long tells nothing: an empty form would be
  // saved over the setup it has
  if (available && !module.config) {
    const saved = await pool.query(`SELECT state->'config' AS config FROM mapartist_states WHERE account_id=$1::uuid`, [accountId]);
    if (saved.rows[0]?.config) module.config = saved.rows[0].config;
  }
  const connected = Boolean(scoped?.bot?.connected);
  return {
    accountId,
    available,
    state: {
      ...module,
      loaded: Boolean(scoped?.bot?.modules?.mapartist),
      enabled: Boolean(module.enabled),
      running: Boolean(module.running && connected),
      connected,
      position: connected ? scoped.bot.position || null : null
    },
    schematic: stored ? {
      id: String(stored.id), name: stored.name, tilesX: stored.tiles_x, tilesZ: stored.tiles_z,
      counts: stored.counts, uploadedAt: stored.uploaded_at, ...(stored.tiles ? { tiles: stored.tiles } : {})
    } : null,
    queue: queued.rows.map(row => ({ id: String(row.id), name: row.name, tilesX: row.tiles_x, tilesZ: row.tiles_z }))
  };
}

function normalizeMapartistSettings(payload = {}) {
  const invalid = message => Object.assign(new Error(message), { statusCode:400 });
  const labels = {
    start: 'The start corner', end: 'The end corner', foodChest: 'The food chest', mapChest: 'The empty maps chest', paneChest: 'The glass panes chest',
    table: 'The cartography table', anvil: 'The anvil', outputChest: 'The finished maps chest', dropPoint: 'The drop point',
    duperPlate: 'The duper pressure plate'
  };
  const settings = {};
  for (const [name, label] of Object.entries(labels)) {
    if (payload[name] !== undefined) settings[name] = payload[name] === null ? null : normalizeTraderPosition(payload[name], label);
  }
  if (payload.carpetChests !== undefined) {
    if (!Array.isArray(payload.carpetChests) || payload.carpetChests.length > 32) throw invalid('Mapartist takes at most 32 carpet chests.');
    settings.carpetChests = payload.carpetChests.map(position => normalizeTraderPosition(position, 'A carpet chest'));
  }
  if (payload.blocksPerSecond !== undefined) {
    if (!Number.isInteger(payload.blocksPerSecond) || payload.blocksPerSecond < 1 || payload.blocksPerSecond > 20) {
      throw invalid('Carpets per second must be a whole number from 1 to 20.');
    }
    settings.blocksPerSecond = payload.blocksPerSecond;
  }
  if (payload.duperMinutes !== undefined) {
    if (!Number.isInteger(payload.duperMinutes) || payload.duperMinutes < 1 || payload.duperMinutes > 60) {
      throw invalid('Minutes on the duper plate must be a whole number from 1 to 60.');
    }
    settings.duperMinutes = payload.duperMinutes;
  }
  return settings;
}

const mapartName = value => String(value || '').replace(/[\u0000-\u001F\u007F]/g, '').trim().slice(0, 120);

async function mapartistJob(accountId) {
  const { rows } = await pool.query(`SELECT COALESCE(status_payload->'modules'->'mapartist'->>'enabled','false')='true' AS enabled,
    status_payload->'modules'->'mapartist'->>'run' AS run FROM bot_account_runtime_state WHERE account_id=$1::uuid`, [accountId]);
  return rows[0] || { enabled: false, run: null };
}

// Takes the place of the bot's schematic; one that is off loads it from the
// database at the next Start
async function giveMapartistSchematic(currentUser, accountId, { name, tilesX, tilesZ, tiles, counts }) {
  const { rows } = await pool.query(`INSERT INTO mapartist_schematics(account_id,name,tiles_x,tiles_z,tiles,counts,uploaded_by)
    VALUES($1::uuid,$2,$3,$4,$5::jsonb,$6::jsonb,$7)
    ON CONFLICT(account_id) DO UPDATE SET id=nextval('mapartist_schematics_id_seq'),name=EXCLUDED.name,tiles_x=EXCLUDED.tiles_x,
      tiles_z=EXCLUDED.tiles_z,tiles=EXCLUDED.tiles,counts=EXCLUDED.counts,uploaded_by=EXCLUDED.uploaded_by,uploaded_at=NOW()
    RETURNING id`, [accountId, name, tilesX, tilesZ, JSON.stringify(tiles), JSON.stringify(counts), currentUser.username]);
  const queued = await queueBotCommand(currentUser, 'mapartist_schematic', { id: String(rows[0].id) }, { accountId });
  return { id: String(rows[0].id), name, tilesX, tilesZ, command: queued?.command || null };
}

const MAPARTIST_QUEUE_LIMIT = 50;

// Waits its turn: the bot takes the first one once the current map art is done
async function queueMapart(currentUser, accountId, { name, tilesX, tilesZ, tiles, counts }) {
  const { rows } = await pool.query(`INSERT INTO mapartist_queue(account_id,name,tiles_x,tiles_z,tiles,counts,added_by)
    SELECT $1::uuid,$2,$3::integer,$4::integer,$5::jsonb,$6::jsonb,$7
    WHERE (SELECT COUNT(*) FROM mapartist_queue WHERE account_id=$1::uuid)<$8::integer RETURNING id`,
  [accountId, name, tilesX, tilesZ, JSON.stringify(tiles), JSON.stringify(counts), currentUser.username, MAPARTIST_QUEUE_LIMIT]);
  if (!rows[0]) throw Object.assign(new Error(`The queue takes at most ${MAPARTIST_QUEUE_LIMIT} map arts.`), { statusCode:409 });
  return { id: String(rows[0].id), name, tilesX, tilesZ };
}

/** DELETE takes a map art out of the queue, POST .../move puts it before another one, or last. */
async function manageQueuedMapart(currentUser, req, url, id, action) {
  assertDatabase();
  assertBotOperator(currentUser);
  const accountId = (await scopedAccountRuntime(url, currentUser))?.account?.id || DEFAULT_MINECRAFT_ACCOUNT_ID;
  const own = [id, accountId];
  if (!action && req.method === 'DELETE') {
    const { rowCount } = await pool.query('DELETE FROM mapartist_queue WHERE id=$1::bigint AND account_id=$2::uuid', own);
    if (!rowCount) throw Object.assign(new Error('This map art is not in the queue any more.'), { statusCode:404 });
    return { id, deleted: true };
  }
  if (action === 'move' && req.method === 'POST') {
    const before = (await readJsonBody(req)).before ?? null;
    if (before !== null && !/^\d{1,18}$/.test(String(before))) throw Object.assign(new Error('Choose a place in the queue.'), { statusCode:400 });
    // The places stay the same, only who has them changes
    const { rowCount } = await pool.query(`WITH line AS (
        SELECT id,position,ROW_NUMBER() OVER (ORDER BY position,id) AS place FROM mapartist_queue WHERE account_id=$2::uuid
      ), target AS (
        SELECT CASE WHEN $3::bigint IS NULL THEN (SELECT COUNT(*) FROM line)+1 ELSE (SELECT place FROM line WHERE id=$3::bigint)-0.5 END AS place
      ), moved AS (
        SELECT line.id,ROW_NUMBER() OVER (ORDER BY CASE WHEN line.id=$1::bigint THEN target.place ELSE line.place END) AS place
        FROM line CROSS JOIN target WHERE target.place IS NOT NULL
      )
      UPDATE mapartist_queue queue SET position=line.position FROM moved JOIN line ON line.place=moved.place
      WHERE queue.id=moved.id AND EXISTS(SELECT 1 FROM line WHERE id=$1::bigint)`, [...own, before === null ? null : String(before)]);
    if (!rowCount) throw Object.assign(new Error('The queue has changed meanwhile. Try again.'), { statusCode:409 });
    return { id, moved: true };
  }
  throw Object.assign(new Error('Method not allowed.'), { statusCode:405 });
}

// With queue it waits its turn, also while the bot is building
async function uploadMapartistSchematic(currentUser, body, { queue = false } = {}) {
  assertDatabase();
  const accountId = await commandAccountId(body, currentUser) || DEFAULT_MINECRAFT_ACCOUNT_ID;
  assertMapartist((await getAccountRegistry()).get(accountId));
  if (!queue && (await mapartistJob(accountId)).enabled) throw Object.assign(new Error('Stop the Mapartist before uploading another schematic.'), { statusCode:409 });
  const name = mapartName(body.name) || 'schematic';
  let parsed;
  try {
    parsed = parseMapartSchematic(Buffer.from(String(body.file || ''), 'base64'));
  } catch (error) {
    throw Object.assign(new Error(error.message), { statusCode:400 });
  }
  return (queue ? queueMapart : giveMapartistSchematic)(currentUser, accountId, { ...parsed, name });
}

async function getMapartArchive(currentUser, url) {
  assertDatabase();
  assertBotOperator(currentUser);
  const scoped = await scopedAccountRuntime(url, currentUser);
  const accountId = scoped?.account?.id || DEFAULT_MINECRAFT_ACCOUNT_ID;
  const { rows } = await pool.query(`SELECT id,run,name,tiles_x,tiles_z,maps,started_at,finished_at
    FROM mapart_archive WHERE account_id=$1::uuid ORDER BY COALESCE(finished_at,started_at) DESC,id DESC LIMIT 200`, [accountId]);
  return {
    accountId,
    maparts: rows.map(row => ({
      id: String(row.id), run: Number(row.run), name: row.name, tilesX: row.tiles_x, tilesZ: row.tiles_z,
      maps: Object.entries(row.maps || {}).map(([tile, map]) => ({ tile: Number(tile), id: map?.id ?? null, at: map?.at || null }))
        .sort((a, b) => a.tile - b.tile),
      startedAt: row.started_at, finishedAt: row.finished_at
    }))
  };
}

/**
 * What can be done with one map art of the chosen bot's archive:
 * GET .../schematic, PATCH (its name), DELETE, POST .../build
 * (now) and POST .../queue (after what the bot has to build already)
 */
async function manageArchivedMapart(currentUser, req, url, id, action) {
  assertDatabase();
  assertBotOperator(currentUser);
  const scoped = await scopedAccountRuntime(url, currentUser);
  const accountId = scoped?.account?.id || DEFAULT_MINECRAFT_ACCOUNT_ID;
  const own = [id, accountId];
  const found = row => {
    if (!row) throw Object.assign(new Error('This map art is not in the archive any more.'), { statusCode:404 });
    return row;
  };
  const stored = async () => found((await pool.query('SELECT run,name,tiles_x,tiles_z,tiles FROM mapart_archive WHERE id=$1::bigint AND account_id=$2::uuid', own)).rows[0]);
  if (action === 'schematic' && req.method === 'GET') {
    const mapart = await stored();
    return { name: mapart.name, tilesX: mapart.tiles_x, tilesZ: mapart.tiles_z, tiles: mapart.tiles };
  }
  if (['build', 'queue'].includes(action) && req.method === 'POST') {
    assertMapartist(scoped?.account);
    if (action === 'build' && (await mapartistJob(accountId)).enabled) throw Object.assign(new Error('Stop the Mapartist before giving it another map art.'), { statusCode:409 });
    const mapart = await stored();
    const counts = new Array(16).fill(0);
    for (const tile of mapart.tiles) for (const cell of tile) if (cell !== '.') counts[parseInt(cell, 16)] += 1;
    return (action === 'queue' ? queueMapart : giveMapartistSchematic)(currentUser, accountId, { name: mapart.name, tilesX: mapart.tiles_x, tilesZ: mapart.tiles_z, tiles: mapart.tiles, counts });
  }
  if (!action && req.method === 'PATCH') {
    const name = mapartName((await readJsonBody(req)).name);
    if (!name) throw Object.assign(new Error('Give the map art a name.'), { statusCode:400 });
    const { rows } = await pool.query('UPDATE mapart_archive SET name=$3 WHERE id=$1::bigint AND account_id=$2::uuid RETURNING name', [...own, name]);
    return { id, name: found(rows[0]).name };
  }
  if (!action && req.method === 'DELETE') {
    const [mapart, job] = [await stored(), await mapartistJob(accountId)];
    // Its next finished map would only bring it back, without the earlier ones
    if (job.enabled && job.run === String(mapart.run)) throw Object.assign(new Error('The bot is building this map art. Stop the Mapartist first.'), { statusCode:409 });
    await pool.query('DELETE FROM mapart_archive WHERE id=$1::bigint AND account_id=$2::uuid', own);
    return { id, deleted: true };
  }
  throw Object.assign(new Error('Method not allowed.'), { statusCode:405 });
}

/** The picture of an archived map art, or of one in the queue. A record keeps its picture, so it may be cached for good. */
async function sendMapartPicture(res, currentUser, id, { queued = false } = {}) {
  assertDatabase();
  assertBotOperator(currentUser);
  const { rows } = await pool.query(`SELECT tiles_x,tiles_z,tiles FROM ${queued ? 'mapartist_queue' : 'mapart_archive'} WHERE id=$1::bigint`, [id]);
  if (!rows[0]) throw Object.assign(new Error('This map art is not there any more.'), { statusCode:404 });
  const { width, height, data } = drawMapart({ tilesX: rows[0].tiles_x, tilesZ: rows[0].tiles_z, tiles: rows[0].tiles });
  const body = await require('sharp')(data, { raw: { width, height, channels: 4 } }).png({ compressionLevel: 9 }).toBuffer();
  res.writeHead(200, {
    'Content-Type': 'image/png', 'Content-Length': body.length,
    'Cache-Control': 'private, max-age=31536000, immutable', 'X-Content-Type-Options': 'nosniff'
  });
  res.end(body);
}

function normalizeTraderPosition(value, label) {
  const position = { x: Number(value?.x), y: Number(value?.y), z: Number(value?.z) };
  if (![position.x, position.y, position.z].every(coordinate => Number.isInteger(coordinate) && Math.abs(coordinate) <= 30_000_000)) {
    throw Object.assign(new Error(`${label} must be a block position.`), { statusCode:400 });
  }
  return position;
}

// Only what the Trader setup holds passes on to the bot
/** What an Area Explorer command may carry: nothing but these, each checked. */
function normalizeExplorerControl(commandType, payload = {}) {
  const invalid = message => Object.assign(new Error(message), { statusCode: 400 });
  if (commandType === 'area_explorer_section') {
    if (!Number.isInteger(payload.section) || payload.section < 0 || payload.section > 1_000_000) throw invalid('Pick a section first.');
    if (!['fly', 'skip'].includes(payload.action)) throw invalid('Unknown action for a section.');
    return { section: payload.section, action: payload.action };
  }
  if (commandType !== 'area_explorer_configure') return {};
  const settings = {};
  if (payload.maxSpeed !== undefined) {
    if (payload.maxSpeed !== null && !(Number.isInteger(payload.maxSpeed) && payload.maxSpeed >= 20 && payload.maxSpeed <= 78)) throw invalid('The speed must be from 20 to 78 blocks a second.');
    settings.maxSpeed = payload.maxSpeed;
  }
  if (payload.leaveAfter !== undefined) {
    if (typeof payload.leaveAfter !== 'boolean') throw invalid('leaveAfter must be true or false.');
    settings.leaveAfter = payload.leaveAfter;
  }
  if (!Object.keys(settings).length) throw invalid('Nothing to change.');
  return settings;
}

function normalizeTraderSettings(payload = {}) {
  const invalid = message => Object.assign(new Error(message), { statusCode:400 });
  const settings = {};
  if (payload.mode !== undefined) {
    if (!['single', 'floors'].includes(payload.mode)) throw invalid('Unknown farm type.');
    settings.mode = payload.mode;
  }
  if (payload.floors !== undefined) {
    if (!Array.isArray(payload.floors) || payload.floors.length !== 2
      || !payload.floors.every(y => Number.isInteger(y) && Math.abs(y) <= 4096)) {
      throw invalid('Give the Y of both floors as whole numbers.');
    }
    settings.floors = [...payload.floors];
  }
  if (payload.sources !== undefined) {
    if (!Array.isArray(payload.sources) || payload.sources.length > 16) throw invalid('Trader takes at most 16 source chests.');
    settings.sources = payload.sources.map(position => normalizeTraderPosition(position, 'A source chest'));
  }
  if (payload.output !== undefined) {
    settings.output = payload.output === null ? null : normalizeTraderPosition(payload.output, 'The output chest');
  }
  if (payload.tradeChoices !== undefined) {
    const entries = payload.tradeChoices && typeof payload.tradeChoices === 'object' ? Object.entries(payload.tradeChoices) : null;
    if (!entries || entries.length > 500) throw invalid('Too many trade choices.');
    settings.tradeChoices = {};
    for (const [key, enabled] of entries) {
      if (key.length > 200 || typeof enabled !== 'boolean') throw invalid('Invalid trade choice.');
      settings.tradeChoices[key] = enabled;
    }
  }
  if (payload.priceLimits !== undefined) {
    const entries = payload.priceLimits && typeof payload.priceLimits === 'object' ? Object.entries(payload.priceLimits) : null;
    if (!entries || entries.length > 500) throw invalid('Too many price limits.');
    settings.priceLimits = {};
    for (const [key, limit] of entries) {
      if (key.length > 200 || (limit !== null && (!Number.isInteger(limit) || limit < 1 || limit > 9999))) throw invalid('Invalid price limit.');
      settings.priceLimits[key] = limit;
    }
  }
  return settings;
}

async function getStoneMinerStats(currentUser, url) {
  assertDatabase();
  const scoped = await scopedAccountRuntime(url, currentUser);
  const accountId = scoped?.account?.id || DEFAULT_MINECRAFT_ACCOUNT_ID;
  const timezone = await getAccountTimezone(currentUser.id);
  const [totalsResult, pickaxeResult, defaultBotResult, hourlyResult, dailyResult, monthlyResult] = await Promise.all([
    pool.query(`
      SELECT COALESCE(SUM(blocks),0)::bigint AS total,
             COALESCE(SUM(blocks) FILTER (
               WHERE (bucket AT TIME ZONE $2)::date=(NOW() AT TIME ZONE $2)::date
             ),0)::bigint AS today
      FROM stone_miner_hourly_blocks
      WHERE account_id=$1::uuid
    `, [accountId, timezone]),
    pool.query(`
      SELECT COUNT(*)::int AS retired,
             AVG(blocks_mined) FILTER (WHERE count_in_average) AS average,
             COUNT(*) FILTER (WHERE count_in_average)::int AS averaged
      FROM stone_miner_retired_pickaxes
      WHERE account_id=$1::uuid
    `, [accountId]),
    scoped
      ? Promise.resolve({ rows: [] })
      : pool.query('SELECT status,observed_at FROM bot_status_snapshots WHERE id=1'),
    pool.query(`
      WITH buckets AS (
        SELECT generate_series(
          date_trunc('hour',NOW()-INTERVAL '167 hours'),
          date_trunc('hour',NOW()),
          INTERVAL '1 hour'
        ) AS bucket
      )
      SELECT buckets.bucket,COALESCE(history.blocks,0)::bigint AS blocks
      FROM buckets
      LEFT JOIN stone_miner_hourly_blocks history
        ON history.account_id=$1::uuid AND history.bucket=buckets.bucket
      ORDER BY buckets.bucket
    `, [accountId]),
    pool.query(`
      WITH dates AS (
        SELECT generate_series(
          (NOW() AT TIME ZONE $2)::date-89,
          (NOW() AT TIME ZONE $2)::date,
          INTERVAL '1 day'
        )::date AS bucket
      ), totals AS (
        SELECT (bucket AT TIME ZONE $2)::date AS bucket,SUM(blocks)::bigint AS blocks
        FROM stone_miner_hourly_blocks
        WHERE account_id=$1::uuid
          AND bucket>=NOW()-INTERVAL '91 days'
        GROUP BY (bucket AT TIME ZONE $2)::date
      )
      SELECT dates.bucket::text AS bucket,COALESCE(totals.blocks,0)::bigint AS blocks
      FROM dates LEFT JOIN totals USING(bucket)
      ORDER BY dates.bucket
    `, [accountId, timezone]),
    pool.query(`
      WITH bounds AS (
        SELECT COALESCE(
          MIN(date_trunc('month',bucket AT TIME ZONE $2)),
          date_trunc('month',NOW() AT TIME ZONE $2)
        ) AS first_month
        FROM stone_miner_hourly_blocks
        WHERE account_id=$1::uuid
      ), months AS (
        SELECT generate_series(
          bounds.first_month,
          date_trunc('month',NOW() AT TIME ZONE $2),
          INTERVAL '1 month'
        )::date AS bucket
        FROM bounds
      ), totals AS (
        SELECT date_trunc('month',bucket AT TIME ZONE $2)::date AS bucket,SUM(blocks)::bigint AS blocks
        FROM stone_miner_hourly_blocks
        WHERE account_id=$1::uuid
        GROUP BY date_trunc('month',bucket AT TIME ZONE $2)::date
      )
      SELECT months.bucket::text AS bucket,COALESCE(totals.blocks,0)::bigint AS blocks
      FROM months LEFT JOIN totals USING(bucket)
      ORDER BY months.bucket
    `, [accountId, timezone])
  ]);
  const runtimeBot = scoped?.bot || defaultBotResult.rows[0]?.status || {};
  const miner = runtimeBot.stoneMiner || runtimeBot.modules?.stoneMiner || {};
  const connected = Boolean(runtimeBot.connected ?? runtimeBot.status === 'online');
  const pickaxes = pickaxeResult.rows[0] || {};
  const inventory = connected && Array.isArray(runtimeBot.inventory) ? runtimeBot.inventory.filter(Boolean) : [];
  const carriedPickaxes = inventory.filter(item => STONE_MINER_PICKAXES.includes(item.name));
  const bestPickaxe = carriedPickaxes
    .slice()
    .sort((a, b) => STONE_MINER_PICKAXES.indexOf(a.name) - STONE_MINER_PICKAXES.indexOf(b.name)
      || (Number(b.remainingPercent) || 0) - (Number(a.remainingPercent) || 0))[0] || null;
  const blocks = Array.isArray(miner.blocks) ? miner.blocks.slice(0, 16) : [];
  return {
    accountId,
    timezone,
    line: {
      blocks,
      anchor: miner.anchor || null,
      direction: stoneMinerDirection(miner.anchor, blocks)
    },
    carried: connected ? {
      pickaxe: bestPickaxe && {
        name: bestPickaxe.name,
        remainingPercent: bestPickaxe.remainingPercent == null ? null : Math.round(Number(bestPickaxe.remainingPercent))
      },
      pickaxes: carriedPickaxes.length,
      food: inventory.filter(item => STONE_MINER_FOODS.some(part => item.name.includes(part))).reduce((sum, item) => sum + (Number(item.count) || 0), 0),
      stone: inventory.filter(item => STONE_MINER_STONES.has(item.name)).reduce((sum, item) => sum + (Number(item.count) || 0), 0)
    } : null,
    // As the bot saw them the last time it opened them
    barrel: miner.barrel || null,
    hopper: miner.hopper || null,
    state: {
      enabled: Boolean(miner.enabled),
      running: Boolean(miner.running && connected),
      learning: Boolean(miner.learning && connected),
      connected,
      phase: miner.phase || 'idle',
      blockCount: toInt(miner.blockCount),
      sessionMined: toInt(miner.sessionMined),
      sessionStartedAt: miner.sessionStartedAt || null,
      lastErrorMessage: miner.lastErrorMessage || null,
      hopperFull: Boolean(miner.hopperFull),
      observedAt: scoped?.observedAt || defaultBotResult.rows[0]?.observed_at || null
    },
    totalMined: toInt(totalsResult.rows[0]?.total),
    todayMined: toInt(totalsResult.rows[0]?.today),
    lastHourMined: stoneMinerLastHour(hourlyResult.rows),
    pickaxes: {
      retired: toInt(pickaxes.retired),
      averaged: toInt(pickaxes.averaged),
      averageBlocks: pickaxes.average == null ? null : Math.round(Number(pickaxes.average))
    },
    history: {
      hourly: hourlyResult.rows.map(row => ({ bucket: row.bucket, value: toInt(row.blocks) })),
      daily: dailyResult.rows.map(row => ({ bucket: row.bucket, label: String(row.bucket).slice(5), value: toInt(row.blocks) })),
      monthly: monthlyResult.rows.map(row => ({ bucket: row.bucket, label: String(row.bucket).slice(0, 7), value: toInt(row.blocks) }))
    }
  };
}

async function handleAccountsApi(req, currentUser, url) {
  const collection = url.pathname === '/api/accounts';
  const reorder = url.pathname === '/api/accounts/reorder';
  const match = url.pathname.match(/^\/api\/accounts\/([0-9a-f-]{36})(?:\/(start|stop|restart|pause|resume|reauthorize|status|inventory|obsidian|server-stats))?$/i);
  if (!collection && !reorder && !match) return null;
  const registry = await getAccountRegistry();
  if (collection && req.method === 'GET') {
    const accounts = (await withPrimaryVitals(await accountPayloads())).map(account => accountForUser(account, currentUser));
    return { statusCode:200,payload:{accounts:canOperateBots(currentUser) ? accounts : accounts.filter(account => account.isDefault)} };
  }
  if (collection && req.method === 'POST') {
    assertAdminUser(currentUser);
    const input = cleanAccountInput(await readJsonBody(req, 32 * 1024));
    settlePearlKeyword(registry, input);
    if (input.role === 'pearl_loader') input.enabled = false;
    input.color = pickUniqueAccountColor(registry.list(), input.color);
    const account = await registry.add(input);
    await recordSystemLog({ level:'audit',category:'accounts',actor:currentUser.username,message:`Created Minecraft account ${account.displayName}.`,details:{accountId:account.id} });
    const startCommand = account.enabled ? await queueBotCommand(currentUser,'account_start',{accountId:account.id},{source:'site',accountId:account.id})
      // Never enabled, so its Microsoft code is asked for on its own
      : account.role === 'pearl_loader' && account.authType === 'microsoft'
        ? await queueBotCommand(currentUser,'account_sign_in',{accountId:account.id},{source:'site',accountId:account.id})
        : null;
    return { statusCode: 201, payload: { account, startCommand:startCommand?.command || null } };
  }
  if (reorder && req.method === 'PATCH') {
    assertAdminUser(currentUser);
    const body = await readJsonBody(req, 16 * 1024);
    const orderedAccountIds = Array.isArray(body.accountIds) ? body.accountIds.map(id => String(id).toLowerCase()) : [];
    if (orderedAccountIds.some(id => !validAccountId(id))) {
      throw Object.assign(new Error('Account order contains an invalid account ID.'), { statusCode:400 });
    }
    const accounts = registry.list();
    const secondaryIds = accounts.filter(account => !account.isDefault).map(account => account.id);
    if (
      orderedAccountIds.length !== secondaryIds.length ||
      new Set(orderedAccountIds).size !== orderedAccountIds.length ||
      orderedAccountIds.some(id => !secondaryIds.includes(id))
    ) {
      throw Object.assign(new Error('Account order must contain every secondary account exactly once.'), { statusCode:409 });
    }
    const reordered = await registry.reorder(orderedAccountIds);
    await recordSystemLog({
      level:'audit', category:'accounts', actor:currentUser.username,
      message:'Reordered Minecraft accounts.',
      details:{ primaryAccountId:reordered.find(account => account.isDefault)?.id || null, secondaryAccountIds:orderedAccountIds }
    });
    return { statusCode:200, payload:{ accounts:reordered } };
  }
  if (!match || !validAccountId(match[1])) throw Object.assign(new Error('Invalid account ID.'), { statusCode: 400 });
  const accountId = match[1].toLowerCase();
  const account = registry.get(accountId);
  if (!account) throw Object.assign(new Error('Minecraft account not found.'), { statusCode: 404 });
  if (!account.isDefault && !canOperateBots(currentUser)) throw Object.assign(new Error('Operator access is required to switch Minecraft accounts.'),{statusCode:403});
  const action = match[2];
  if (!action && req.method === 'GET') return { statusCode: 200, payload: { account:accountForUser((await accountPayloads()).find(item => item.id === accountId) || {}, currentUser) } };
  if (!action && req.method === 'PATCH') {
    assertAdminUser(currentUser);
    const changes = cleanAccountInput(await readJsonBody(req, 32 * 1024), { partial:true });
    if (account.isDefault && changes.role === 'pearl_loader') {
      throw Object.assign(new Error('The primary bot cannot be the Pearl Loader because it receives Load requests.'), { statusCode:409 });
    }
    if (account.isDefault && changes.role === 'mapartist') {
      throw Object.assign(new Error('The primary bot cannot be a Mapartist; give the role to another account.'), { statusCode:409 });
    }
    if (account.isDefault && changes.role === 'area_explorer') {
      throw Object.assign(new Error('The primary bot cannot be an Area Explorer; give the role to another account.'), { statusCode:409 });
    }
    settlePearlKeyword(registry, changes, account);
    if (changes.role === 'pearl_loader') changes.enabled = false;
    const connectionKeys = ['username','host','port','minecraftVersion','authType','role'];
    const connectionChanged = connectionKeys.some(key => Object.hasOwn(changes,key) && changes[key] !== account[key]);
    const enabledChanged = Object.hasOwn(changes,'enabled') && changes.enabled !== account.enabled;
    const updated = await registry.update(accountId,changes);
    if (changes.role === 'pearl_loader') {
      await Promise.all([
        pool.query('UPDATE kill_aura_state SET desired_enabled=FALSE,updated_at=NOW() WHERE account_id=$1::uuid',[accountId]),
        pool.query('UPDATE obsidian_account_farm_state SET desired_enabled=FALSE,updated_at=NOW() WHERE account_id=$1::uuid',[accountId])
      ]);
    }
    let runtimeCommand = null;
    if (enabledChanged) runtimeCommand = await queueBotCommand(currentUser,updated.enabled?'account_start':'account_stop',{accountId},{source:'site',accountId});
    else if (connectionChanged && updated.enabled) runtimeCommand = await queueBotCommand(currentUser,'account_restart',{accountId},{source:'site',accountId});
    // After a possible account_stop; with a saved sign-in no code is asked for
    if (updated.role === 'pearl_loader' && updated.authType === 'microsoft' &&
        ['role','username','authType'].some(key => Object.hasOwn(changes,key) && changes[key] !== account[key])) {
      runtimeCommand = await queueBotCommand(currentUser,'account_sign_in',{accountId},{source:'site',accountId});
    }
    await recordSystemLog({level:'audit',category:'accounts',actor:currentUser.username,message:`Updated Minecraft account ${updated.displayName}.`,details:{accountId,connectionChanged,enabledChanged,runtimeCommandId:runtimeCommand?.command?.id || null}});
    return { statusCode:200,payload:{account:updated,runtimeCommand:runtimeCommand?.command || null} };
  }
  if (!action && req.method === 'DELETE') {
    assertAdminUser(currentUser);
    if (account.isDefault) throw Object.assign(new Error('The default account cannot be deleted.'), { statusCode:409 });
    const body = await readJsonBody(req, 8 * 1024).catch(() => ({}));
    if (body.confirm !== account.displayName) throw Object.assign(new Error('Account deletion confirmation does not match.'), { statusCode:409 });
    await queueBotCommand(currentUser, 'account_remove', { accountId }, { source:'site',accountId });
    const removed = await registry.remove(accountId);
    await recordSystemLog({level:'audit',category:'accounts',actor:currentUser.username,message:`Deleted Minecraft account ${removed.displayName}.`,details:{accountId,authCachePreserved:true}});
    return { statusCode:200,payload:{removed:true,accountId,authCachePreserved:true} };
  }
  if (['status','inventory','obsidian','server-stats'].includes(action) && req.method === 'GET') {
    const states = await accountPayloads();
    const selected = accountForUser(states.find(item => item.id === accountId) || {}, currentUser);
    return {statusCode:200,payload:{account:selected,data:selected?.statusPayload || null}};
  }
  if (['start','stop','restart','pause','resume','reauthorize'].includes(action) && req.method === 'POST') {
    if (action === 'reauthorize') assertAdminUser(currentUser);
    else assertBotOperator(currentUser);
    if (account.role === 'pearl_loader' && ['start','restart','resume'].includes(action)) {
      throw Object.assign(new Error('Pearl Loader can connect only in response to a player Load request.'), { statusCode:409 });
    }
    if (account.role !== 'pearl_loader' && !account.enabled && ['restart','resume','reauthorize'].includes(action)) {
      throw Object.assign(new Error('Account enabled is off; turn it on (Start) to connect.'), { statusCode:409 });
    }
    // `enabled` is the durable desired connection state. Persist it before
    // queueing the runtime command so Stop survives a process restart/redeploy,
    // even when the command worker is temporarily unavailable.
    let persistedAccount = account;
    if (action === 'start' || action === 'stop') {
      persistedAccount = await registry.update(accountId, { enabled:action === 'start' });
      // A Start or Stop by hand while someone plays as the bot is the final word: nothing is given back later
      await getBotHandoffService().forget(accountId);
    }
    const queued = await queueBotCommand(currentUser, `account_${action}`, { accountId }, { source:'site',accountId,idempotencyKey:String(req.headers['idempotency-key'] || '').slice(0,128) || null });
    await recordSystemLog({level:'audit',category:'accounts',actor:currentUser.username,message:`Queued ${action} for Minecraft account ${account.displayName}.`,details:{accountId,commandId:queued.command.id,enabled:persistedAccount.enabled}});
    return {statusCode:202,payload:{...queued,account:persistedAccount}};
  }
  throw Object.assign(new Error('Method not allowed.'), { statusCode:405 });
}

async function loadLiveDashboardStats() {
  assertDatabase();
  // Keep this high-frequency endpoint to one database connection. Running these
  // queries through Promise.all can consume three pool slots per browser.
  const client = await pool.connect();
  let botResult;
  let supplyResult;
  let nearbyResult;
  try {
    botResult = await client.query(`SELECT status, observed_at FROM bot_status_snapshots WHERE id = 1`);
    supplyResult = await client.query(`SELECT supplies, observed_at, updated_at FROM obsidian_farm_supply_snapshot WHERE id = 1`);
    nearbyResult = await client.query(`SELECT username, distance, last_seen FROM nearby_player_sightings ORDER BY last_seen DESC`);
  } finally {
    client.release();
  }
  const botRow = botResult.rows[0] || {};
  const bot = botRow.status || null;
  const observedAt = botRow.observed_at || null;
  const liveNearby = Array.isArray(bot?.nearbyPlayers) ? bot.nearbyPlayers : [];
  const nearby = [];
  const seen = new Set();
  for (const player of [...liveNearby.map(player => ({ ...player, lastSeen: observedAt })), ...nearbyResult.rows.map(row => ({
    username: row.username, distance: toInt(row.distance), lastSeen: row.last_seen
  }))]) {
    const key = String(player.username || '').toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    nearby.push(player);
  }
  return {
    bot,
    observedAt,
    supplies: normalizeSupplySnapshot(supplyResult.rows[0]),
    nearby
  };
}

async function getLiveDashboardStats() {
  const now = Date.now();
  if (liveDashboardCache && now - liveDashboardCacheAt < LIVE_DASHBOARD_CACHE_MS) return liveDashboardCache;

  // Coalesce simultaneous polls from all connected browsers into one database
  // read. The promise is cleared after completion so failures remain retryable.
  if (!liveDashboardRequest) {
    liveDashboardRequest = loadLiveDashboardStats()
      .then(payload => {
        liveDashboardCache = payload;
        liveDashboardCacheAt = Date.now();
        return payload;
      })
      .finally(() => { liveDashboardRequest = null; });
  }
  return liveDashboardRequest;
}

/** The accounts a viewer may see, with the primary bot's full status, for the Overview tab. */
async function overviewAccounts(currentUser) {
  const accounts = await accountPayloads();
  const snapshot = await pool.query('SELECT status FROM bot_status_snapshots WHERE id=1').catch(() => ({ rows:[] }));
  const primaryStatus = snapshot.rows[0]?.status || {};
  const all = accounts.map(account => account.isDefault && account.statusPayload?.connected === true
    ? { ...account, statusPayload:{ ...primaryStatus, ...account.statusPayload } }
    : account);
  return { all, visible:canOperateBots(currentUser) ? all : all.filter(account => account.isDefault) };
}

async function getOverview(currentUser) {
  assertDatabase();
  const timezone = await getAccountTimezone(currentUser.id);
  const role = ['admin', 'operator'].includes(currentUser.role) ? currentUser.role : 'user';
  const key = `${role}:${timezone}`;
  const now = Date.now();
  for (const [name, entry] of overviewCache) if (!entry.request && now - entry.at >= OVERVIEW_CACHE_MS) overviewCache.delete(name);
  const cached = overviewCache.get(key);
  // Viewers with the same rights and time zone share one answer, also while it is being read
  if (cached) return cached.request || cached.payload;
  const request = (async () => {
    const { all, visible } = await overviewAccounts(currentUser);
    if (now - overviewLastSeenAt >= OVERVIEW_LAST_SEEN_MS) {
      overviewLastSeen = new Map();
      overviewLastSeenAt = now;
    }
    for (const account of all) {
      if (account.status === 'connected' && account.statusPayload?.connected === true) overviewLastSeen.delete(account.id);
    }
    // One connection for the whole tab, as for the live dashboard
    const client = await pool.connect();
    try {
      return await loadOverview(client, {
        accounts:visible, ownUsernames:all.map(account => account.username), role, timezone,
        primaryId:DEFAULT_MINECRAFT_ACCOUNT_ID, compactFarmState, normalizeSupplySnapshot, lastSeen:overviewLastSeen
      });
    } finally {
      client.release();
    }
  })();
  overviewCache.set(key, { at:now, request });
  try {
    const payload = await request;
    overviewCache.set(key, { at:Date.now(), payload });
    return payload;
  } catch (error) {
    overviewCache.delete(key);
    throw error;
  }
}

async function queueSiteWhisperClaim(currentUser, body) {
  assertDatabase();
  const username = cleanMinecraftUsername(body.username);
  if (!username) {
    const err = new Error('Player username is required.');
    err.statusCode = 400;
    throw err;
  }
  const queued = await queueBotCommand(currentUser, 'site_whisper_claim', { username }, { accountId:await commandAccountId(body,currentUser) });
  return { ...queued, username, claimed: true };
}

async function recordSecurityEvent(req, message, { actor = null, reason = null, details = null } = {}) {
  await recordSystemLog({
    level: 'audit', category: 'security', actor, message,
    details: { ip: clientIp(req, SITE_TRUST_PROXY), method: req.method, path: String(req.url || '').split('?')[0], reason, ...(details || {}) }
  });
}

function shouldRecordStaticSecurityEvent(req, reason, limiter = rateLimiter, windowMs = STATIC_SECURITY_AUDIT_WINDOW_MS) {
  const ip = clientIp(req, SITE_TRUST_PROXY);
  return limiter.consume(`static-security-audit:${reason}:${ip}`, {
    limit: 1,
    windowMs: Math.max(1, Number(windowMs) || STATIC_SECURITY_AUDIT_WINDOW_MS)
  }).allowed;
}

function recordStaticSecurityEvent(req, message, reason) {
  if (!shouldRecordStaticSecurityEvent(req, reason)) return;
  recordSecurityEvent(req, message, {
    reason,
    details: { similarRequestsDeduplicatedForSeconds: STATIC_SECURITY_AUDIT_WINDOW_MS / 1000 }
  });
}

function enforceRateLimit(req, res, scope, subject, policy, { perIp = true } = {}) {
  // perIp: false counts every address together: a limit on the subject itself, however many IPs it comes from
  const ip = perIp ? clientIp(req, SITE_TRUST_PROXY) : '*';
  const normalized = String(subject || '').trim().toLowerCase().slice(0, 128);
  const result = rateLimiter.consume(`${scope}:${ip}:${normalized}`, policy);
  if (result.allowed) return true;
  res.setHeader('Retry-After', String(result.retryAfter));
  sendError(res, 429, 'Too many requests. Try again later.');
  if (result.firstExceeded) {
    recordSecurityEvent(req, `Rate limit exceeded for ${scope}.`, { actor: normalized || null, reason: 'rate_limit' });
  }
  return false;
}

function adminReadRateLimitSubject(username, pathname) {
  const routeFamily = String(pathname || '')
    .split('?')[0]
    .split('/')
    .filter(Boolean)[2] || 'unknown';
  return `${String(username || '').trim().toLowerCase()}:${routeFamily.toLowerCase().slice(0, 64)}`;
}

function safeTokenEqual(actual, expected) {
  const left = crypto.createHash('sha256').update(String(actual || '')).digest();
  const right = crypto.createHash('sha256').update(String(expected || '')).digest();
  return crypto.timingSafeEqual(left, right);
}

async function updateObsidianAnalytics(currentUser, body) {
  assertAdminUser(currentUser);
  if (body.action === 'goal') {
    const name = String(body.name || '').trim().slice(0, 120);
    const target = Math.trunc(Number(body.targetTotal));
    if (!name || !Number.isSafeInteger(target) || target <= 0) throw Object.assign(new Error('Goal name and positive target are required.'), { statusCode: 400 });
    const baselineResult = await pool.query(`SELECT COALESCE(total_mined,0)::bigint AS total_mined FROM obsidian_farm_state WHERE id=1`);
    const baselineMined = toInt(baselineResult.rows[0]?.total_mined);
    await pool.query(`INSERT INTO obsidian_farm_goals(name,target_total,baseline_mined,created_by) VALUES($1,$2,$3,$4)`, [name, target, baselineMined, currentUser.id]);
    await pool.query(`INSERT INTO obsidian_farm_annotations(event_type,title,details) VALUES('settings_changed','Production goal changed',$1::jsonb)`, [JSON.stringify({ name, targetTotal: target, baselineMined, actor: currentUser.username })]);
    await recordSystemLog({ level: 'audit', category: 'obsidian_analytics', actor: currentUser.username, message: `Created obsidian goal ${name}.`, details: { targetTotal: target, baselineMined } });
  } else if (body.action === 'goal_state') {
    await pool.query(`UPDATE obsidian_farm_goals SET active=$1,updated_at=NOW() WHERE id=$2`, [Boolean(body.active), body.id]);
    await pool.query(`INSERT INTO obsidian_farm_annotations(event_type,title,details) VALUES('settings_changed','Production goal state changed',$1::jsonb)`, [JSON.stringify({ id: body.id, active: Boolean(body.active), actor: currentUser.username })]);
    await recordSystemLog({ level: 'audit', category: 'obsidian_analytics', actor: currentUser.username, message: 'Changed obsidian goal state.', details: { id: body.id, active: Boolean(body.active) } });
  } else if (body.action === 'goal_delete') {
    const id = Number(body.id);
    if (!Number.isSafeInteger(id)) throw Object.assign(new Error('Invalid goal id.'), { statusCode: 400 });
    const deleted = await pool.query(`DELETE FROM obsidian_farm_goals WHERE id=$1 RETURNING id,name,target_total,active`, [id]);
    if (!deleted.rowCount) throw Object.assign(new Error('Production goal not found.'), { statusCode: 404 });
    const goal = deleted.rows[0];
    await pool.query(`INSERT INTO obsidian_farm_annotations(event_type,title,details) VALUES('settings_changed','Production goal deleted',$1::jsonb)`, [JSON.stringify({ id, name: goal.name, targetTotal: String(goal.target_total), actor: currentUser.username })]);
    await recordSystemLog({ level: 'audit', category: 'obsidian_analytics', actor: currentUser.username, message: `Deleted obsidian goal ${goal.name}.`, details: { id, targetTotal: String(goal.target_total), wasActive: goal.active } });
  } else if (body.action === 'settings') {
    const timezone = await getAccountTimezone(currentUser.id);
    const hour = Math.max(0, Math.min(23, Math.trunc(Number(body.dailyReportHour))));
    await pool.query(`INSERT INTO obsidian_farm_analytics_settings(id,timezone,daily_report_enabled,daily_report_hour,updated_at)
      VALUES(1,$1,$2,$3,NOW()) ON CONFLICT(id) DO UPDATE SET timezone=EXCLUDED.timezone,daily_report_enabled=EXCLUDED.daily_report_enabled,daily_report_hour=EXCLUDED.daily_report_hour,updated_at=NOW()`, [timezone, Boolean(body.dailyReportEnabled), hour]);
    await pool.query(`INSERT INTO obsidian_farm_annotations(event_type,title,details) VALUES('settings_changed','Analytics settings changed',$1::jsonb)`, [JSON.stringify({ timezone, dailyReportHour: hour, actor: currentUser.username })]);
    await recordSystemLog({ level: 'audit', category: 'obsidian_analytics', actor: currentUser.username, message: 'Updated obsidian analytics settings.', details: { timezone, dailyReportEnabled: Boolean(body.dailyReportEnabled), dailyReportHour: hour } });
  } else throw Object.assign(new Error('Unknown analytics action.'), { statusCode: 400 });
  return getObsidianStats(currentUser);
}

async function exportObsidianCsv(res, url) {
  const from = url.searchParams.get('from') || '1970-01-01';
  const to = url.searchParams.get('to') || '2999-12-31';
  const result = await pool.query(`SELECT h.bucket,h.mined,
    (SELECT ROUND(AVG(t.tps)::numeric,2) FROM bot_tps_samples t WHERE t.sampled_at>=h.bucket AND t.sampled_at<h.bucket+INTERVAL '1 hour') AS avg_tps,
    (SELECT string_agg(a.event_type,'|') FROM obsidian_farm_annotations a WHERE a.occurred_at>=h.bucket AND a.occurred_at<h.bucket+INTERVAL '1 hour') AS annotations
    FROM obsidian_farm_hourly h WHERE h.bucket >= $1::timestamptz AND h.bucket < $2::timestamptz + INTERVAL '1 day' ORDER BY h.bucket`, [from, to]);
  sendCsv(res, 'obsidian-farm.csv', [['timestamp','mined','average_tps','annotations'], ...result.rows.map(row => [row.bucket.toISOString(),row.mined,row.avg_tps,row.annotations])]);
}

async function getServerStats() {
  assertDatabase();

  const [tpsSummaryResult, hourlyTpsResult, nearbyResult] = await Promise.all([
    pool.query(`
      SELECT
        (SELECT tps FROM bot_tps_samples ORDER BY sampled_at DESC LIMIT 1) AS latest,
        (SELECT sampled_at FROM bot_tps_samples ORDER BY sampled_at DESC LIMIT 1) AS latest_at,
        ROUND(AVG(tps)::numeric, 1) AS average_24h,
        ROUND(MIN(tps)::numeric, 1) AS min_24h,
        ROUND(MAX(tps)::numeric, 1) AS max_24h,
        COUNT(*)::int AS samples_24h
      FROM bot_tps_samples
      WHERE sampled_at >= NOW() - INTERVAL '24 hours'
    `),
    pool.query(`
      SELECT TO_CHAR(date_trunc('hour', sampled_at), 'YYYY-MM-DD HH24:00') AS label,
             date_trunc('hour', sampled_at) AS bucket,
             ROUND(AVG(tps)::numeric, 1) AS avg_tps
      FROM bot_tps_samples
      GROUP BY date_trunc('hour', sampled_at)
      ORDER BY bucket
    `),
    pool.query(`
      SELECT username, distance, last_seen
      FROM nearby_player_sightings
      ORDER BY last_seen DESC
    `)
  ]);

  const tpsRow = tpsSummaryResult.rows[0] || {};
  return {
    tps: {
      latest: tpsRow.latest == null ? null : toNumber(tpsRow.latest),
      latestAt: tpsRow.latest_at || null,
      average24h: tpsRow.average_24h == null ? null : toNumber(tpsRow.average_24h),
      min24h: tpsRow.min_24h == null ? null : toNumber(tpsRow.min_24h),
      max24h: tpsRow.max_24h == null ? null : toNumber(tpsRow.max_24h),
      samples24h: toInt(tpsRow.samples_24h)
    },
    hourlyTps: hourlyTpsResult.rows.map(row => ({
      label: row.label,
      bucket: row.bucket,
      value: row.avg_tps == null ? null : toNumber(row.avg_tps)
    })),
    nearby: nearbyResult.rows.map(row => ({
      username: row.username,
      distance: toInt(row.distance),
      lastSeen: row.last_seen
    }))
  };
}

async function searchSeenPlayers(url) {
  assertDatabase();

  const query = String(url.searchParams.get('query') || '').trim();
  if (query.length < 1) {
    return { players: [] };
  }

  const runtimeResult = await pool.query(`
    SELECT account.username,runtime.status,runtime.started_at,
           runtime.updated_at,runtime.status_payload,NOW() AS db_now
    FROM bot_accounts account
    LEFT JOIN bot_account_runtime_state runtime ON runtime.account_id=account.id
    WHERE account.deleted_at IS NULL
      AND LOWER(account.username) LIKE LOWER($1)
  `, [`%${query}%`]);
  const runtimesByUsername = new Map(runtimeResult.rows.map(runtime => [
    String(runtime.username || '').toLowerCase(),
    runtime
  ]));
  const activeRuntimeUsernames = runtimeResult.rows
    .filter(runtime => playerProfileRuntimePresence(runtime).isOnline)
    .map(runtime => String(runtime.username || '').toLowerCase())
    .filter(Boolean);

  const result = await pool.query(`
    WITH uuid_matches AS (
      SELECT
        pa.username,
        pa.player_uuid::text AS uuid,
        EXISTS (
          SELECT 1 FROM whitelist w
          WHERE ${whitelistMatchSql('w', 'pa.username', 'pa.player_uuid')}
        ) AS is_whitelisted,
        pa.last_seen,
        pa.last_online,
        pa.online_since,
        COALESCE(pa.is_online, FALSE) AS is_online,
        COALESCE(pt.total_seconds, 0) AS total_seconds
      FROM player_activity pa
      LEFT JOIN LATERAL (
        SELECT SUM(
          COALESCE(candidate.total_seconds, 0) +
          CASE WHEN candidate.tracking_since IS NULL THEN 0
               ELSE GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (NOW() - candidate.tracking_since)))::BIGINT)
          END
        )::BIGINT AS total_seconds
        FROM player_playtime candidate
        WHERE candidate.player_uuid = pa.player_uuid
      ) pt ON TRUE
      WHERE pa.player_uuid IS NOT NULL
        AND (
          LOWER(pa.username) LIKE LOWER($1)
          OR EXISTS (
            SELECT 1 FROM player_name_history searched_name
            WHERE searched_name.player_uuid = pa.player_uuid
              AND LOWER(searched_name.username) LIKE LOWER($1)
          )
        )
    ), legacy_names AS (
      SELECT w.username FROM whitelist w
      WHERE w.player_uuid IS NULL
        AND NOT EXISTS (
        SELECT 1 FROM player_activity resolved
        WHERE resolved.player_uuid IS NOT NULL
          AND (
            LOWER(resolved.username) = LOWER(w.username)
            OR EXISTS (
              SELECT 1 FROM player_name_history known_name
              WHERE known_name.player_uuid = resolved.player_uuid
                AND LOWER(known_name.username) = LOWER(w.username)
            )
          )
      )
      UNION
      SELECT username FROM player_activity WHERE player_uuid IS NULL
      UNION
      SELECT username FROM player_playtime WHERE player_uuid IS NULL
    ), legacy_matches AS (
      SELECT DISTINCT ON (LOWER(names.username))
        names.username,
        NULL::text AS uuid,
        EXISTS (
          SELECT 1 FROM whitelist w WHERE ${whitelistMatchSql('w', 'names.username', 'NULL::uuid')}
        ) AS is_whitelisted,
        pa.last_seen,
        pa.last_online,
        pa.online_since,
        COALESCE(pa.is_online, FALSE) AS is_online,
        COALESCE(pt.total_seconds, 0) +
          CASE WHEN pt.tracking_since IS NULL THEN 0
               ELSE GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (NOW() - pt.tracking_since)))::BIGINT)
          END AS total_seconds
      FROM legacy_names names
      LEFT JOIN player_activity pa ON pa.player_uuid IS NULL AND LOWER(pa.username) = LOWER(names.username)
      LEFT JOIN player_playtime pt ON pt.player_uuid IS NULL AND LOWER(pt.username) = LOWER(names.username)
      WHERE LOWER(names.username) LIKE LOWER($1)
      ORDER BY LOWER(names.username), pa.is_online DESC, pa.last_seen DESC NULLS LAST
    ), matched AS (
      SELECT * FROM uuid_matches
      UNION ALL
      SELECT * FROM legacy_matches
    )
    SELECT * FROM matched
    ORDER BY
      CASE WHEN is_online OR LOWER(username)=ANY($3::text[]) THEN 0 ELSE 1 END,
      CASE WHEN is_online OR LOWER(username)=ANY($3::text[])
        THEN COALESCE(last_online,last_seen)
        ELSE last_seen
      END DESC NULLS LAST,
      CASE WHEN LOWER(username) = LOWER($2) THEN 0 ELSE 1 END,
      LOWER(username)
    LIMIT 8
  `, [`%${query}%`, query, activeRuntimeUsernames]);

  const players = result.rows.map(row => {
    const seconds = toInt(row.total_seconds);
    const runtimePresence = playerProfileRuntimePresence(
      runtimesByUsername.get(String(row.username || '').toLowerCase())
    );
    const isOnline = Boolean(row.is_online) || runtimePresence.isOnline;
    const onlineSince = isOnline
      ? (runtimePresence.isOnline ? runtimePresence.currentStartedAt || row.online_since : row.online_since)
      : null;
    return {
      username: row.username,
      uuid: row.uuid || null,
      isWhitelisted: Boolean(row.is_whitelisted),
      isOnline,
      onlineSince,
      lastSeen: row.last_seen,
      lastOnline: row.last_online,
      totalSeconds: seconds,
      playtime: formatSeconds(seconds)
    };
  });
  return {
    players: sortSeenPlayers(players)
  };
}

function sortSeenPlayers(players = []) {
  const activityAt = player => {
    const value = player?.isOnline
      ? player.onlineSince || player.lastOnline || player.lastSeen
      : player?.lastSeen || player?.lastOnline;
    const timestamp = new Date(value || 0).getTime();
    return Number.isFinite(timestamp) ? timestamp : 0;
  };
  return [...players].sort((first, second) => {
    if (Boolean(first?.isOnline) !== Boolean(second?.isOnline)) return first?.isOnline ? -1 : 1;
    return activityAt(second) - activityAt(first)
      || String(first?.username || '').localeCompare(String(second?.username || ''), 'en', { sensitivity: 'base' });
  });
}

function buildPlayerGameSessions(events = [], { isOnline = false, currentStartedAt = null, now = new Date(), limit = 100 } = {}) {
  const transitions = events
    .map(event => ({
      type: event.event_type,
      at: new Date(event.occurred_at)
    }))
    .filter(event => ['player_joined', 'player_left'].includes(event.type) && Number.isFinite(event.at.getTime()))
    .sort((first, second) => first.at - second.at);
  const sessions = [];
  let startedAt = null;
  let lastEndedAt = null;

  for (const transition of transitions) {
    if (transition.type === 'player_joined') {
      startedAt = transition.at;
      continue;
    }
    if (!startedAt || transition.at < startedAt) continue;
    sessions.push({
      startedAt: startedAt.toISOString(),
      endedAt: transition.at.toISOString(),
      durationSeconds: Math.max(0, Math.floor((transition.at - startedAt) / 1000)),
      isCurrent: false
    });
    lastEndedAt = transition.at;
    startedAt = null;
  }

  if (isOnline) {
    const fallbackStart = new Date(currentStartedAt || 0);
    let activeStart = startedAt || (Number.isFinite(fallbackStart.getTime()) && fallbackStart.getTime() > 0 ? fallbackStart : null);
    // A stale online_since (or the bot's own start time) can predate the last
    // recorded leave; the live session cannot begin before that leave.
    if (activeStart && lastEndedAt && activeStart < lastEndedAt) activeStart = lastEndedAt;
    const currentTime = new Date(now);
    if (activeStart && Number.isFinite(currentTime.getTime()) && currentTime >= activeStart) {
      sessions.push({
        startedAt: activeStart.toISOString(),
        endedAt: null,
        durationSeconds: Math.max(0, Math.floor((currentTime - activeStart) / 1000)),
        isCurrent: true
      });
    }
  }

  return sessions
    .sort((first, second) => new Date(second.startedAt) - new Date(first.startedAt))
    .slice(0, limit);
}

function playerProfileRuntimePresence(runtime = null, now = runtimeClockNow(runtime)) {
  if (!runtime) return { isOnline: false, currentStartedAt: null };
  const statusPayload = freshStoredRuntimePayload(runtime.status_payload, runtime.updated_at, now);
  const isOnline = runtime.status === 'connected' && statusPayload?.connected === true;
  return {
    isOnline,
    currentStartedAt: isOnline
      ? runtime.started_at || statusPayload?.observedAt || null
      : null
  };
}

async function getPlayerProfile(url, { includeAdminFields = false, timeZone = 'UTC', publicOnly = false } = {}) {
  assertDatabase();

  const username = String(url.searchParams.get('username') || '').trim();
  const messageLimit = Math.min(200, Math.max(20, toInt(url.searchParams.get('messageLimit'), 100)));
  const beforeMessageId = /^\d+$/.test(url.searchParams.get('beforeMessageId') || '')
    ? url.searchParams.get('beforeMessageId')
    : null;
  if (!username) {
    const err = new Error('username is required.');
    err.statusCode = 400;
    throw err;
  }
  if (isMinecraftSystemUsername(username)) {
    const err = new Error('Player not found.');
    err.statusCode = 404;
    throw err;
  }

  const identityResult = await pool.query(`
    SELECT pa.username, pa.player_uuid,
           ARRAY(
             SELECT LOWER(pnh.username)
             FROM player_name_history pnh
             WHERE pnh.player_uuid = pa.player_uuid
           ) AS aliases
    FROM player_activity pa
    WHERE LOWER(pa.username) = LOWER($1)
       OR EXISTS (
         SELECT 1 FROM player_name_history pnh
         WHERE pnh.player_uuid = pa.player_uuid
           AND LOWER(pnh.username) = LOWER($1)
       )
    ORDER BY
      CASE WHEN LOWER(pa.username) = LOWER($1) THEN 0 ELSE 1 END,
      pa.is_online DESC,
      COALESCE(pa.last_seen, pa.last_online) DESC NULLS LAST,
      pa.id DESC
    LIMIT 1
  `, [username]);
  const identity = identityResult.rows[0] || null;
  if (publicOnly && !identity) throw Object.assign(new Error('Player not found.'), { statusCode: 404 });
  const currentUsername = identity?.username || username;
  const playerUuid = identity?.player_uuid || null;
  const aliases = [...new Set([
    username.toLowerCase(),
    currentUsername.toLowerCase(),
    ...((identity?.aliases || []).map(alias => String(alias).toLowerCase()))
  ])];

  // Keep the profile request within a small connection budget. A single card
  // used to fan out to eight concurrent pool clients, which could exhaust the
  // default pg pool and make otherwise fast requests wait behind it.
  const profileTimeZone = resolveTimeZone(timeZone);
  const [profileResult, chatResult, recentChatResult, gameSessionEventsResult] = await Promise.all([
    pool.query(`
      WITH activity AS (
        SELECT id, username, player_uuid, last_seen, last_online, online_since, registration_at, is_online,
               admin_notes, admin_tags, pearl_hatches, pearl_hatch_x, pearl_hatch_y, pearl_hatch_z, last_ping_ms, last_ping_at
        FROM player_activity
        WHERE ($2::uuid IS NOT NULL AND player_uuid = $2::uuid)
           OR ($2::uuid IS NULL AND LOWER(username) = ANY($3::text[]))
        ORDER BY is_online DESC, COALESCE(last_seen, last_online) DESC NULLS LAST, id DESC
        LIMIT 1
      )
      SELECT
        $1::text AS username,
        pa.id,
        pa.player_uuid,
        pa.admin_notes,
        pa.admin_tags,
        pa.pearl_hatches,
        pa.pearl_hatch_x,
        pa.pearl_hatch_y,
        pa.pearl_hatch_z,
        EXISTS (
          SELECT 1 FROM whitelist w
          WHERE ($2::uuid IS NOT NULL AND ${whitelistMatchSql('w', '$1::text', '$2::uuid')})
             OR ($2::uuid IS NULL AND LOWER(w.username) = ANY($3::text[]))
        ) AS is_whitelisted,
        pa.last_seen,
        pa.last_online,
        pa.online_since,
        pa.registration_at,
        TO_CHAR(pa.registration_at AT TIME ZONE 'UTC', 'MM/DD/YYYY HH24:MI:SS') AS registration_display,
        pt.tracking_since,
        COALESCE(pa.is_online, FALSE) AS is_online,
        COALESCE(pt.total_seconds, 0) AS total_seconds,
        COALESCE(ignored.is_ignored, FALSE) AS is_ignored,
        nearby.distance AS nearby_distance,
        nearby.last_seen AS nearby_last_seen,
        pa.last_ping_ms,
        pa.last_ping_at,
        ping.avg_24h AS ping_avg_24h,
        ping.avg_7d AS ping_avg_7d,
        ping.min_7d AS ping_min_7d,
        ping.max_7d AS ping_max_7d,
        ping.avg_all AS ping_avg_all,
        ping.sample_count AS ping_sample_count,
        COALESCE(ping_daily.days, '[]'::json) AS ping_daily,
        COALESCE(names.name_history, '[]'::json) AS name_history,
        bot.account_id AS bot_account_id,
        bot.account_username AS bot_account_username,
        bot.status AS bot_status,
        bot.started_at AS bot_started_at,
        bot.updated_at AS bot_updated_at,
        bot.status_payload AS bot_status_payload,
        bot.db_now AS bot_db_now
      FROM (SELECT 1) seed
      LEFT JOIN activity pa ON TRUE
      LEFT JOIN LATERAL (
        SELECT
          SUM(
            COALESCE(candidate.total_seconds, 0) +
            CASE WHEN candidate.tracking_since IS NULL THEN 0
                 ELSE GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (NOW() - candidate.tracking_since)))::BIGINT)
            END
          )::BIGINT AS total_seconds,
          MIN(candidate.tracking_since) AS tracking_since
        FROM player_playtime candidate
        WHERE ($2::uuid IS NOT NULL AND candidate.player_uuid = $2::uuid)
           OR (candidate.player_uuid IS NULL AND LOWER(candidate.username) = ANY($3::text[]))
      ) pt ON TRUE
      LEFT JOIN LATERAL (
        SELECT TRUE AS is_ignored
        FROM ignored_users entry
        WHERE ${ignoredIdentityMatchSql('entry', '$1::text', '$2::uuid')}
        LIMIT 1
      ) ignored ON TRUE
      LEFT JOIN LATERAL (
        SELECT distance, last_seen
        FROM nearby_player_sightings
        WHERE LOWER(username) = ANY($3::text[])
        ORDER BY last_seen DESC
        LIMIT 1
      ) nearby ON TRUE
      LEFT JOIN LATERAL (
        SELECT
          ROUND(SUM(ping_sum) FILTER (WHERE hour_start >= NOW() - INTERVAL '24 hours')::numeric
            / NULLIF(SUM(sample_count) FILTER (WHERE hour_start >= NOW() - INTERVAL '24 hours'), 0))::int AS avg_24h,
          ROUND(SUM(ping_sum) FILTER (WHERE hour_start >= NOW() - INTERVAL '7 days')::numeric
            / NULLIF(SUM(sample_count) FILTER (WHERE hour_start >= NOW() - INTERVAL '7 days'), 0))::int AS avg_7d,
          MIN(ping_min) FILTER (WHERE hour_start >= NOW() - INTERVAL '7 days') AS min_7d,
          MAX(ping_max) FILTER (WHERE hour_start >= NOW() - INTERVAL '7 days') AS max_7d,
          ROUND(SUM(ping_sum)::numeric / NULLIF(SUM(sample_count), 0))::int AS avg_all,
          COALESCE(SUM(sample_count), 0)::bigint AS sample_count
        FROM player_ping_hourly
        WHERE username_key = ANY($3::text[])
           OR ($2::uuid IS NOT NULL AND player_uuid = $2::uuid)
      ) ping ON TRUE
      LEFT JOIN LATERAL (
        SELECT JSON_AGG(JSON_BUILD_OBJECT(
                 'day', day, 'avg', avg_ping, 'min', min_ping, 'max', max_ping
               ) ORDER BY day) AS days
        FROM (
          SELECT TO_CHAR(date_trunc('day', hour_start AT TIME ZONE $4::text), 'YYYY-MM-DD') AS day,
                 ROUND(SUM(ping_sum)::numeric / NULLIF(SUM(sample_count), 0))::int AS avg_ping,
                 MIN(ping_min) AS min_ping,
                 MAX(ping_max) AS max_ping
          FROM player_ping_hourly
          WHERE (username_key = ANY($3::text[]) OR ($2::uuid IS NOT NULL AND player_uuid = $2::uuid))
            AND hour_start >= NOW() - INTERVAL '30 days'
          GROUP BY 1
        ) daily
      ) ping_daily ON TRUE
      LEFT JOIN LATERAL (
        SELECT JSON_AGG(
          JSON_BUILD_OBJECT(
            'username', pnh.username,
            'firstSeen', pnh.first_seen,
            'lastSeen', pnh.last_seen
          ) ORDER BY pnh.last_seen DESC, pnh.first_seen DESC
        ) AS name_history
        FROM player_name_history pnh
        WHERE pnh.player_uuid = $2::uuid
      ) names ON TRUE
      LEFT JOIN LATERAL (
        SELECT account.id AS account_id,
               account.username AS account_username,
               runtime.status,
               runtime.started_at,
               runtime.updated_at,
               runtime.status_payload,
               NOW() AS db_now
        FROM bot_accounts account
        LEFT JOIN bot_account_runtime_state runtime ON runtime.account_id=account.id
        WHERE account.deleted_at IS NULL
          AND LOWER(account.username)=ANY($3::text[])
        ORDER BY account.is_default DESC,account.sort_order,account.created_at,account.id
        LIMIT 1
      ) bot ON TRUE
    `, [currentUsername, playerUuid, aliases, profileTimeZone]),
    pool.query(`
      WITH message_baseline AS (
        SELECT observed_message_count, observed_message_count_at
        FROM player_activity
        WHERE ($1::uuid IS NOT NULL AND player_uuid = $1::uuid)
           OR ($1::uuid IS NULL AND LOWER(username) = ANY($2::text[]))
        ORDER BY is_online DESC, COALESCE(last_seen, last_online) DESC NULLS LAST, id DESC
        LIMIT 1
      )
      SELECT
        (
          COALESCE(baseline.observed_message_count, 0) +
          COALESCE((
            SELECT SUM(message_count)
            FROM game_chat_messages
            WHERE (
                ($1::uuid IS NOT NULL AND player_uuid = $1::uuid)
                OR (player_uuid IS NULL AND LOWER(username) = ANY($2::text[]))
              )
              AND (
                baseline.observed_message_count IS NULL
                OR created_at > baseline.observed_message_count_at
              )
          ), 0)
        )::bigint AS total,
        COALESCE((
          SELECT SUM(message_count)
          FROM game_chat_messages
          WHERE (
              ($1::uuid IS NOT NULL AND player_uuid = $1::uuid)
              OR (player_uuid IS NULL AND LOWER(username) = ANY($2::text[]))
            )
            AND created_at >= NOW() - INTERVAL '24 hours'
        ), 0)::bigint AS last_24h,
        (
          SELECT created_at
          FROM (
            (
              SELECT created_at, id
              FROM game_chat_messages
              WHERE $1::uuid IS NOT NULL
                AND player_uuid = $1::uuid
              ORDER BY created_at DESC, id DESC
              LIMIT 1
            )
            UNION ALL
            (
              SELECT created_at, id
              FROM game_chat_messages
              WHERE player_uuid IS NULL
                AND LOWER(username) = ANY($2::text[])
              ORDER BY created_at DESC, id DESC
              LIMIT 1
            )
          ) latest_message
          ORDER BY created_at DESC, id DESC
          LIMIT 1
        ) AS last_message_at
      FROM (SELECT 1) seed
      LEFT JOIN message_baseline baseline ON TRUE
    `, [playerUuid, aliases]),
    pool.query(`
      SELECT id, message, created_at, is_visible
      FROM (
        (
          SELECT id, message, created_at, is_visible
          FROM game_chat_messages
          WHERE $1::uuid IS NOT NULL
            AND player_uuid = $1::uuid
            AND (${publicOnly ? 'is_visible = TRUE' : 'TRUE'})
            AND message !~ '^Skipped [0-9]+ (message|messages) due to chat flooding\\.$'
            AND ($3::bigint IS NULL OR id < $3::bigint)
          ORDER BY created_at DESC, id DESC
          LIMIT $4
        )
        UNION ALL
        (
          SELECT id, message, created_at, is_visible
          FROM game_chat_messages
          WHERE player_uuid IS NULL
            AND LOWER(username) = ANY($2::text[])
            AND (${publicOnly ? 'is_visible = TRUE' : 'TRUE'})
            AND message !~ '^Skipped [0-9]+ (message|messages) due to chat flooding\\.$'
            AND ($3::bigint IS NULL OR id < $3::bigint)
          ORDER BY created_at DESC, id DESC
          LIMIT $4
        )
      ) recent_messages
      ORDER BY created_at DESC, id DESC
      LIMIT $4
    `, [playerUuid, aliases, beforeMessageId, messageLimit]),
    pool.query(`
      SELECT event_type,occurred_at,
             (COUNT(*) FILTER (WHERE event_type='player_joined') OVER ())::bigint AS total_sessions
      FROM (
        SELECT event_type,occurred_at,id
        FROM player_session_events
        WHERE event_type IN ('player_joined','player_left')
          AND LOWER(username)=ANY($1::text[])
      ) session_events
      ORDER BY occurred_at DESC,id DESC
      LIMIT 20000
    `, [aliases])
  ]);

  const profile = profileResult.rows[0] || { username };
  const chat = chatResult.rows[0] || {};
  const pearlHatches = includeAdminFields
    ? await withPearlChambers(pearlHatchEntries(profile, await loadPearlLoaderBases()))
    : null;
  const nearby = profile.nearby_last_seen == null
    ? null
    : { distance: profile.nearby_distance, last_seen: profile.nearby_last_seen };
  const seconds = toInt(profile.total_seconds);
  const botAccount = profile.bot_account_id == null
    ? null
    : {
        id: profile.bot_account_id,
        username: profile.bot_account_username,
        status: profile.bot_status,
        started_at: profile.bot_started_at,
        updated_at: profile.bot_updated_at,
        status_payload: profile.bot_status_payload,
        db_now: profile.bot_db_now
      };
  const runtimePresence = playerProfileRuntimePresence(botAccount);
  const isOnline = Boolean(profile.is_online) || runtimePresence.isOnline;
  const currentSessionStartedAt = runtimePresence.isOnline
    ? runtimePresence.currentStartedAt || profile.online_since
    : profile.online_since;
  const allGameSessions = buildPlayerGameSessions(gameSessionEventsResult.rows, {
    isOnline,
    currentStartedAt: currentSessionStartedAt,
    limit: Infinity
  });
  const gameSessions = allGameSessions.slice(0, 100);
  const activityPattern = buildPlayerActivityPattern(allGameSessions, { timeZone: profileTimeZone });
  const nullableInt = value => value == null ? null : toInt(value);
  const gameSessionCount = Math.max(
    toInt(gameSessionEventsResult.rows[0]?.total_sessions),
    gameSessions.length
  );
  // The header draws the full body from the stored skin; no Mojang call here,
  // the skins dialog keeps that history fresh.
  let skin = null;
  if (profile.player_uuid) {
    try {
      const skinResult = await pool.query(`
        SELECT texture_hash, model FROM player_skin_history
        WHERE player_uuid=$1::uuid
        ORDER BY last_seen DESC,id DESC LIMIT 1
      `, [profile.player_uuid]);
      const row = skinResult.rows[0];
      if (row?.texture_hash) skin = { hash: String(row.texture_hash).toLowerCase(), model: row.model === 'slim' ? 'slim' : 'classic' };
    } catch { /* The profile still renders with just the head. */ }
  }

  return {
    username: profile.username || username,
    skin,
    uuid: profile.player_uuid || null,
    nameHistory: Array.isArray(profile.name_history) ? profile.name_history : [],
    isWhitelisted: Boolean(profile.is_whitelisted),
    isIgnored: Boolean(profile.is_ignored),
    isBot: Boolean(botAccount) || (Array.isArray(profile.admin_tags) && profile.admin_tags.some(tag => String(tag).trim().toLowerCase() === 'bot')),
    isNewPlayer: isNewPlayerRegistration(profile.registration_at),
    isOnline,
    trackingSince: profile.tracking_since || null,
    onlineSince: currentSessionStartedAt || null,
    lastSeen: profile.last_seen || null,
    lastOnline: profile.last_online || null,
    registrationAt: profile.registration_at || null,
    registrationDisplay: profile.registration_display || null,
    totalSeconds: seconds,
    playtime: formatSeconds(seconds),
    gameSessionCount,
    gameSessions,
    activityPattern,
    ping: {
      last: nullableInt(profile.last_ping_ms),
      lastAt: profile.last_ping_at || null,
      avg24h: nullableInt(profile.ping_avg_24h),
      avg7d: nullableInt(profile.ping_avg_7d),
      min7d: nullableInt(profile.ping_min_7d),
      max7d: nullableInt(profile.ping_max_7d),
      avgAllTime: nullableInt(profile.ping_avg_all),
      sampleCount: toInt(profile.ping_sample_count),
      daily: Array.isArray(profile.ping_daily) ? profile.ping_daily : []
    },
    chat: {
      totalMessages: toInt(chat.total),
      last24h: toInt(chat.last_24h),
      lastMessageAt: chat.last_message_at || null,
      recentMessages: recentChatResult.rows.map(row => ({
        id: String(row.id),
        message: displayGameChatMessage(row.message),
        createdAt: row.created_at,
        isVisible: Boolean(row.is_visible)
      })),
      hasMoreMessages: recentChatResult.rows.length === messageLimit,
      nextBeforeMessageId: recentChatResult.rows.length
        ? String(recentChatResult.rows[recentChatResult.rows.length - 1].id)
        : null
    },
    nearby: nearby
      ? {
          distance: toInt(nearby.distance),
          lastSeen: nearby.last_seen
        }
      : null,
    ...(includeAdminFields ? {
      id: profile.id == null ? null : String(profile.id),
      identityKey: profile.player_uuid || (profile.id == null ? null : String(profile.id)),
      adminNotes: profile.admin_notes || '',
      adminTags: Array.isArray(profile.admin_tags) ? profile.admin_tags : [],
      pearlHatches
    } : {})
  };
}

const ADMIN_PLAYER_EDITABLE_FIELDS = Object.freeze(['notes', 'tags', 'pearlHatches']);

// Every Pearl Loader, one per base, with the word players call it by
async function loadPearlLoaderBases(database = pool) {
  const result = await database.query(`
    SELECT id, username, display_name, pearl_keyword
    FROM bot_accounts
    WHERE role = 'pearl_loader' AND deleted_at IS NULL AND is_default IS NOT TRUE
    ORDER BY sort_order, created_at, id
  `).catch(() => ({ rows:[] }));
  return (result?.rows || []).filter(row => row?.id).map(row => ({
    accountId: String(row.id),
    keyword: normalizePearlKeyword(row.pearl_keyword),
    name: row.display_name || row.username || 'Pearl Loader'
  }));
}

// A player's chamber at every base: one entry per loader, hatch null where
// the player has none
function pearlHatchEntries(row, bases) {
  const hatches = playerPearlHatches(row, bases.map(base => base.accountId));
  return bases.map(base => ({ ...base, hatch: hatches.get(base.accountId) || null }));
}

async function withPearlChambers(entries, database = pool) {
  const chambers = await loadPearlChamberScans(entries.map(entry => entry.hatch), database);
  return entries.map((entry, index) => ({ ...entry, chamber: chambers[index] }));
}

// What the bots last saw at a stasis chamber: set, empty, no trapdoor at the
// saved coordinates, or unknown while no bot has had it loaded
function publicPearlChamber(hatch, row) {
  if (!hatch) return null;
  if (!row) return { status:'unknown', checkedAt:null, blockName:null };
  return {
    status: row.hatch_found === false ? 'no_trapdoor' : row.pearl_present ? 'set' : 'empty',
    checkedAt: row.checked_at || null,
    blockName: row.block_name || null
  };
}

// One result per hatch, in order; the table arrives with a migration, so a
// missing table reads as nothing seen yet
async function loadPearlChamberScans(hatches, database = pool) {
  const known = hatches.filter(Boolean);
  if (!known.length) return hatches.map(() => null);
  const result = await database.query(`
    SELECT scan.*
    FROM UNNEST($1::int[],$2::int[],$3::int[]) AS wanted(x,y,z)
    JOIN pearl_chamber_scans scan ON scan.hatch_x=wanted.x AND scan.hatch_y=wanted.y AND scan.hatch_z=wanted.z
  `, [known.map(h => h.x), known.map(h => h.y), known.map(h => h.z)]).catch(() => ({ rows:[] }));
  const byKey = new Map(result.rows.map(row => [`${row.hatch_x} ${row.hatch_y} ${row.hatch_z}`, row]));
  return hatches.map(hatch => publicPearlChamber(hatch, hatch ? byKey.get(`${hatch.x} ${hatch.y} ${hatch.z}`) : null));
}
// Every player with a saved hatch and what the bots last saw there. Chamber
// coordinates never leave the server in this list.
async function loadPearlChamberList(database = pool, knownBases = null) {
  const result = await database.query(`
    SELECT DISTINCT ON (COALESCE(player_uuid::text, LOWER(username)))
           username, player_uuid, is_online, pearl_hatches, pearl_hatch_x, pearl_hatch_y, pearl_hatch_z
    FROM player_activity
    WHERE pearl_hatches <> '{}'::jsonb
       OR (pearl_hatch_x IS NOT NULL AND pearl_hatch_y IS NOT NULL AND pearl_hatch_z IS NOT NULL)
    ORDER BY COALESCE(player_uuid::text, LOWER(username)), is_online DESC,
             COALESCE(last_seen, last_online) DESC NULLS LAST, id DESC
  `).catch(() => ({ rows:[] }));
  const bases = knownBases || await loadPearlLoaderBases(database);
  // One row per player and base where the player has a chamber
  const entries = (result.rows || []).flatMap(row => pearlHatchEntries(row, bases)
    .filter(entry => entry.hatch)
    .map(entry => ({ row, entry })));
  const states = await loadPearlChamberScans(entries.map(({ entry }) => entry.hatch), database);
  return entries
    .map(({ row, entry }, index) => ({
      username: row.username,
      uuid: row.player_uuid || null,
      isOnline: Boolean(row.is_online),
      accountId: entry.accountId,
      base: entry.keyword || entry.name,
      ...states[index]
    }))
    .sort((a, b) => a.username.localeCompare(b.username, 'en', { sensitivity:'base' }) ||
      a.base.localeCompare(b.base, 'en', { sensitivity:'base' }));
}

const PEARL_LOADER_STAGES = new Set([
  'lookup','connecting','navigating','checking_pearl','aiming','awaiting_yes',
  'closing','waiting_visibility','opening','awaiting_new_pearl'
]);

function publicPearlLoaderLive(live) {
  const queue = Array.isArray(live?.queue) ? live.queue.slice(0, 20).map(entry => ({
    username: String(entry?.username || '?'),
    position: toInt(entry?.position),
    requestedAt: entry?.requestedAt || null,
    expiresAt: entry?.expiresAt || null
  })) : [];
  return {
    active: Boolean(live?.active),
    warm: Boolean(live?.warm),
    username: live?.active ? String(live.username || '') : null,
    mode: live?.active ? (live.mode === 'check' ? 'check' : 'load') : null,
    stage: live?.active && PEARL_LOADER_STAGES.has(live.stage) ? live.stage : null,
    startedAt: live?.active ? live.startedAt || null : null,
    queue
  };
}

// The Pearl Loader page: every loader (one per base) and what it is doing
// right now (from the primary bot's status snapshot) with its queue, then
// totals, recent requests and every chamber
async function getPearlLoaderState(currentUser, database = pool) {
  assertAdminUser(currentUser);
  const [snapshotResult, accountResult, totalsResult, recentResult, dailyResult] = await Promise.all([
    database.query(`SELECT status->'pearlLoader' AS pearl_loader, observed_at FROM bot_status_snapshots WHERE id = 1`)
      .catch(() => ({ rows:[] })),
    database.query(`
      SELECT account.id, account.username, account.display_name, account.pearl_keyword,
             runtime.status AS runtime_status, runtime.updated_at AS runtime_updated_at,
             GREATEST(account.last_connected_at, runtime.started_at) AS last_connected_at
      FROM bot_accounts account
      LEFT JOIN bot_account_runtime_state runtime ON runtime.account_id = account.id
      WHERE account.role = 'pearl_loader' AND account.deleted_at IS NULL AND account.is_default IS NOT TRUE
      ORDER BY account.sort_order, account.created_at, account.id
    `).catch(() => ({ rows:[] })),
    database.query(`
      SELECT COUNT(*) FILTER (WHERE outcome = 'completed')::int AS completed,
             COUNT(*) FILTER (WHERE outcome = 'completed' AND finished_at >= date_trunc('day', NOW()))::int AS today,
             COUNT(*)::int AS total,
             COUNT(*) FILTER (WHERE finished_at >= NOW() - INTERVAL '30 days')::int AS recent_total,
             COUNT(*) FILTER (WHERE outcome = 'completed' AND finished_at >= NOW() - INTERVAL '30 days')::int AS recent_completed,
             COUNT(*) FILTER (WHERE outcome = 'failed' AND finished_at >= NOW() - INTERVAL '30 days')::int AS recent_failed,
             ROUND(AVG(duration_ms) FILTER (WHERE outcome = 'completed' AND finished_at >= NOW() - INTERVAL '30 days'))::int AS average_ms
      FROM pearl_loader_requests
    `).catch(() => ({ rows:[] })),
    database.query(`
      SELECT username, outcome, finished_at, duration_ms, account_id
      FROM pearl_loader_requests
      ORDER BY finished_at DESC, id DESC
      LIMIT 50
    `).catch(() => ({ rows:[] })),
    database.query(`
      SELECT TO_CHAR(day, 'YYYY-MM-DD') AS day,
             COUNT(request.id) FILTER (WHERE request.outcome = 'completed')::int AS completed,
             COUNT(request.id)::int AS total
      FROM generate_series(date_trunc('day', NOW()) - INTERVAL '13 days', date_trunc('day', NOW()), INTERVAL '1 day') AS day
      LEFT JOIN pearl_loader_requests request
        ON request.finished_at >= day AND request.finished_at < day + INTERVAL '1 day'
      GROUP BY day
      ORDER BY day
    `).catch(() => ({ rows:[] }))
  ]);

  const snapshot = snapshotResult.rows[0] || {};
  const status = snapshot.pearl_loader && typeof snapshot.pearl_loader === 'object' ? snapshot.pearl_loader : null;
  // The bot reports every loader that has worked since it started; an older
  // bot reports only one, at the top level
  const liveById = new Map((Array.isArray(status?.loaders) ? status.loaders : [])
    .filter(item => item?.accountId).map(item => [String(item.accountId), item]));
  const accounts = (accountResult.rows || []).filter(row => row?.id || row?.username);
  const loaders = accounts.map(account => {
    const live = liveById.get(String(account.id)) ||
      (!Array.isArray(status?.loaders) && accounts.length === 1 ? status : null);
    return {
      accountId: account.id ? String(account.id) : null,
      username: account.username,
      displayName: account.display_name,
      keyword: normalizePearlKeyword(account.pearl_keyword),
      runtimeStatus: account.runtime_status || 'stopped',
      runtimeUpdatedAt: account.runtime_updated_at || null,
      lastConnectedAt: account.last_connected_at || null,
      live: publicPearlLoaderLive(live)
    };
  });
  const chambers = await loadPearlChamberList(database, accounts.filter(account => account.id).map(account => ({
    accountId: String(account.id),
    keyword: normalizePearlKeyword(account.pearl_keyword),
    name: account.display_name || account.username || 'Pearl Loader'
  })));
  const totals = totalsResult.rows[0] || {};
  return {
    observedAt: snapshot.observed_at || null,
    loaders,
    totals: {
      completed: toInt(totals.completed),
      today: toInt(totals.today),
      total: toInt(totals.total),
      recentTotal: toInt(totals.recent_total),
      recentCompleted: toInt(totals.recent_completed),
      recentFailed: toInt(totals.recent_failed),
      averageMs: totals.average_ms == null ? null : toInt(totals.average_ms)
    },
    daily: dailyResult.rows.map(row => ({ day: row.day, completed: toInt(row.completed), total: toInt(row.total) })),
    recent: recentResult.rows.map(row => ({
      username: row.username,
      outcome: row.outcome,
      accountId: row.account_id ? String(row.account_id) : null,
      finishedAt: row.finished_at,
      durationMs: row.duration_ms == null ? null : toInt(row.duration_ms)
    })),
    chambers
  };
}

const MINECRAFT_UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function publicAdminPlayer(row) {
  if (!row) return null;
  const seconds = toInt(row.total_seconds);
  return {
    id: String(row.id),
    identityKey: row.player_uuid || String(row.id),
    username: row.username,
    uuid: row.player_uuid || null,
    aliases: Array.isArray(row.aliases) ? row.aliases : [],
    isOnline: Boolean(row.is_online),
    firstSeen: row.registration_at || null,
    lastSeen: row.last_seen || null,
    lastOnline: row.last_online || null,
    totalSeconds: seconds,
    playtime: formatSeconds(seconds),
    totalMessages: toInt(row.total_messages),
    isNew: Boolean(row.is_new),
    notes: row.admin_notes || '',
    tags: Array.isArray(row.admin_tags) ? row.admin_tags : []
  };
}

function normalizeAdminPlayerPatch(body = {}) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    const err = new Error('A JSON object is required.'); err.statusCode = 400; throw err;
  }
  const keys = Object.keys(body);
  const unknownFields = keys.filter(key => !ADMIN_PLAYER_EDITABLE_FIELDS.includes(key));
  if (unknownFields.length) {
    const err = new Error(`Player fields cannot be edited: ${unknownFields.join(', ')}.`); err.statusCode = 400; throw err;
  }
  if (!keys.length) {
    const err = new Error('No player fields were provided.'); err.statusCode = 400; throw err;
  }
  const patch = {};
  if (Object.hasOwn(body, 'notes')) {
    if (typeof body.notes !== 'string') {
      const err = new Error('Notes must be text.'); err.statusCode = 400; throw err;
    }
    patch.notes = body.notes.trim();
    if (patch.notes.length > 2000) {
      const err = new Error('Notes must not exceed 2000 characters.'); err.statusCode = 400; throw err;
    }
  }
  if (Object.hasOwn(body, 'tags')) {
    if (!Array.isArray(body.tags) || body.tags.length > 20 || body.tags.some(tag => typeof tag !== 'string')) {
      const err = new Error('Tags must be an array containing at most 20 text values.'); err.statusCode = 400; throw err;
    }
    const seen = new Set();
    patch.tags = body.tags.map(tag => tag.trim()).filter(tag => {
      if (!tag || tag.length > 32 || !/^[\p{L}\p{N}_. -]+$/u.test(tag)) {
        const err = new Error('Each tag must be 1-32 characters and contain only letters, numbers, spaces, dot, dash or underscore.'); err.statusCode = 400; throw err;
      }
      const key = tag.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }
  // { loaderAccountId: {x,y,z} | null }: only the bases named change
  if (Object.hasOwn(body, 'pearlHatches')) {
    const hatches = body.pearlHatches;
    if (!hatches || typeof hatches !== 'object' || Array.isArray(hatches) || Object.keys(hatches).length > 50) {
      const err = new Error('Pearl hatches must be an object of coordinates by Pearl Loader.'); err.statusCode = 400; throw err;
    }
    patch.pearlHatches = {};
    for (const [accountId, hatch] of Object.entries(hatches)) {
      if (!validAccountId(accountId)) {
        const err = new Error('Pearl hatches name an invalid Pearl Loader.'); err.statusCode = 400; throw err;
      }
      if (hatch == null) {
        patch.pearlHatches[accountId.toLowerCase()] = null;
        continue;
      }
      if (typeof hatch !== 'object' || Array.isArray(hatch) ||
          !['x','y','z'].every(axis => hatch[axis] !== '' && hatch[axis] != null &&
            Number.isSafeInteger(Number(hatch[axis])) && Number(hatch[axis]) >= -2147483648 && Number(hatch[axis]) <= 2147483647)) {
        const err = new Error('Pearl hatch coordinates must contain integer X, Y and Z values.'); err.statusCode = 400; throw err;
      }
      patch.pearlHatches[accountId.toLowerCase()] = { x:Number(hatch.x),y:Number(hatch.y),z:Number(hatch.z) };
    }
  }
  return patch;
}

function adminPlayerIdentity(value) {
  const identifier = String(value || '').trim();
  if (MINECRAFT_UUID_PATTERN.test(identifier)) return { type: 'uuid', value: identifier.toLowerCase() };
  if (/^[1-9]\d*$/.test(identifier)) return { type: 'id', value: identifier };
  const err = new Error('Player not found.'); err.statusCode = 404; throw err;
}

async function selectAdminPlayer(executor, identifier, { forUpdate = false } = {}) {
  const identity = adminPlayerIdentity(identifier);
  const result = await executor.query(`
    SELECT id,username,player_uuid,last_seen,last_online,registration_at,is_online,admin_notes,admin_tags,
           pearl_hatches,pearl_hatch_x,pearl_hatch_y,pearl_hatch_z
    FROM player_activity
    WHERE ${identity.type === 'uuid' ? 'player_uuid=$1::uuid' : 'id=$1::bigint'}
    ${forUpdate ? 'FOR UPDATE' : ''}
  `, [identity.value]);
  if (!result.rows[0]) {
    const err = new Error('Player not found.'); err.statusCode = 404; throw err;
  }
  return result.rows[0];
}

async function getPlayerInfoCollectionProgress(database = pool) {
  const result = await database.query(`
    WITH candidate_players AS (
      SELECT activity.username,
             activity.player_uuid,
             activity.registration_at,
             activity.last_seen,
             activity.observed_message_count
      FROM player_activity activity

      UNION ALL

      SELECT whitelist_player.username,
             whitelist_player.player_uuid,
             NULL::timestamptz AS registration_at,
             NULL::timestamptz AS last_seen,
             NULL::bigint AS observed_message_count
      FROM whitelist whitelist_player
      WHERE NOT EXISTS (
        SELECT 1 FROM player_activity activity
        WHERE (whitelist_player.player_uuid IS NOT NULL AND activity.player_uuid = whitelist_player.player_uuid)
           OR LOWER(activity.username) = LOWER(whitelist_player.username)
      )

      UNION ALL

      SELECT playtime.username,
             playtime.player_uuid,
             NULL::timestamptz AS registration_at,
             NULL::timestamptz AS last_seen,
             NULL::bigint AS observed_message_count
      FROM player_playtime playtime
      WHERE NOT EXISTS (
        SELECT 1 FROM player_activity activity
        WHERE playtime.player_uuid IS NOT NULL AND activity.player_uuid = playtime.player_uuid
      )
        AND NOT EXISTS (
          SELECT 1 FROM player_activity activity
          WHERE LOWER(activity.username) = LOWER(playtime.username)
        )
        AND NOT EXISTS (
          SELECT 1 FROM whitelist whitelist_player
          WHERE LOWER(whitelist_player.username) = LOWER(playtime.username)
        )
    ), missing AS (
      SELECT candidate.username,
             NOT EXISTS (
               SELECT 1 FROM player_playtime playtime
               WHERE candidate.player_uuid IS NOT NULL
                 AND playtime.player_uuid = candidate.player_uuid
             )
             AND NOT EXISTS (
               SELECT 1 FROM player_playtime playtime
               WHERE LOWER(playtime.username) = LOWER(candidate.username)
             ) AS missing_playtime,
             candidate.observed_message_count IS NULL AS missing_messages,
             -- Separate EXISTS probes let each lookup use the (metric, identity_key)
             -- primary key; one OR-ed probe scanned the table for every player.
             NOT EXISTS (
               SELECT 1
               FROM player_info_observation_state observation
               WHERE observation.metric = 'joinDate'
                 AND observation.imported = TRUE
                 AND observation.identity_key = 'name:' || LOWER(candidate.username)
             )
             AND NOT (
               candidate.player_uuid IS NOT NULL
               AND EXISTS (
                 SELECT 1
                 FROM player_info_observation_state observation
                 WHERE observation.metric = 'joinDate'
                   AND observation.imported = TRUE
                   AND observation.identity_key = 'uuid:' || LOWER(candidate.player_uuid::text)
               )
             )
             AND NOT (
               candidate.player_uuid IS NOT NULL
               AND EXISTS (
                 SELECT 1
                 FROM player_name_history history
                 JOIN player_info_observation_state observation
                   ON observation.metric = 'joinDate'
                  AND observation.imported = TRUE
                  AND observation.identity_key = 'name:' || LOWER(history.username)
                 WHERE history.player_uuid = candidate.player_uuid
               )
             )
             AND (
               candidate.registration_at IS NULL
               OR (
                 candidate.last_seen IS NOT NULL
                 AND candidate.registration_at >= candidate.last_seen
               )
             ) AS missing_join_date,
             candidate.last_seen IS NULL AS missing_last_seen,
             NOT EXISTS (
               SELECT 1 FROM player_info_lookup_exclusions exclusion
               WHERE exclusion.username_key = LOWER(candidate.username)
             ) AS lookup_available
      FROM candidate_players candidate
    )
    SELECT COUNT(*)::int AS total_players,
           COUNT(*) FILTER (
             WHERE lookup_available
               AND (missing_playtime OR missing_messages OR missing_join_date OR missing_last_seen)
           )::int AS remaining_players,
           COUNT(*) FILTER (WHERE lookup_available AND missing_playtime)::int AS missing_playtime,
           COUNT(*) FILTER (WHERE lookup_available AND missing_messages)::int AS missing_messages,
           COUNT(*) FILTER (WHERE lookup_available AND missing_join_date)::int AS missing_join_date,
           COUNT(*) FILTER (WHERE lookup_available AND missing_last_seen)::int AS missing_last_seen,
           COALESCE((
             SELECT JSONB_AGG(JSONB_BUILD_OBJECT(
               'username', item.username,
               'playtime', item.missing_playtime,
               'messages', item.missing_messages,
               'joinDate', item.missing_join_date,
               'lastSeen', item.missing_last_seen
             ) ORDER BY LOWER(item.username), item.username)
             FROM (
               SELECT player.*
               FROM missing player
               WHERE player.lookup_available
                 AND (player.missing_playtime
                   OR player.missing_messages
                   OR player.missing_join_date
                   OR player.missing_last_seen)
               ORDER BY LOWER(player.username), player.username
               LIMIT 100
             ) item
           ), '[]'::jsonb) AS missing_players
    FROM missing
  `);
  const row = result.rows[0] || {};
  const totalPlayers = toInt(row.total_players);
  const remainingPlayers = toInt(row.remaining_players);
  return {
    totalPlayers,
    remainingPlayers,
    completedPlayers: Math.max(0, totalPlayers - remainingPlayers),
    missing: {
      playtime: toInt(row.missing_playtime),
      messages: toInt(row.missing_messages),
      joinDate: toInt(row.missing_join_date),
      lastSeen: toInt(row.missing_last_seen)
    },
    missingCommands: (Array.isArray(row.missing_players) ? row.missing_players : [])
      .filter(player => /^[A-Za-z0-9_]{1,32}$/.test(String(player?.username || '')))
      .flatMap(player => [
        { missing:Boolean(player.playtime),metric:'playtime',prefix:'!pt' },
        { missing:Boolean(player.joinDate),metric:'joinDate',prefix:'!jd' },
        { missing:Boolean(player.lastSeen),metric:'lastSeen',prefix:'!seen' },
        { missing:Boolean(player.messages),metric:'messages',prefix:'!messages' }
      ].filter(item => item.missing).map(item => ({
        metric:item.metric,
        username:player.username,
        command:`${item.prefix} ${player.username}`
      })))
  };
}

// The summary query touches every tracked player, so opening Player Data used to
// wait for it each time. Serve the last result until player information changes;
// invalidation starts the rebuild immediately so the next request joins it.
const PLAYER_INFO_COLLECTION_CACHE_TTL_MS = 60_000;
let playerInfoCollectionCacheValue = null;
let playerInfoCollectionCacheAt = 0;
let playerInfoCollectionCachePromise = null;
let playerInfoCollectionCacheGeneration = 0;

function getCachedPlayerInfoCollectionProgress() {
  const generation = playerInfoCollectionCacheGeneration;
  if (playerInfoCollectionCacheValue
    && playerInfoCollectionCacheAt > 0
    && Date.now() - playerInfoCollectionCacheAt < PLAYER_INFO_COLLECTION_CACHE_TTL_MS) {
    return Promise.resolve(playerInfoCollectionCacheValue);
  }
  if (playerInfoCollectionCachePromise?.generation === generation) return playerInfoCollectionCachePromise;
  const promise = getPlayerInfoCollectionProgress()
    .then(value => {
      if (generation === playerInfoCollectionCacheGeneration) {
        playerInfoCollectionCacheValue = value;
        playerInfoCollectionCacheAt = Date.now();
      }
      return value;
    })
    .finally(() => {
      if (playerInfoCollectionCachePromise === promise) playerInfoCollectionCachePromise = null;
    });
  promise.generation = generation;
  playerInfoCollectionCachePromise = promise;
  return promise;
}

function invalidatePlayerInfoCollectionCache() {
  playerInfoCollectionCacheGeneration += 1;
  playerInfoCollectionCacheAt = 0;
  if (pool) getCachedPlayerInfoCollectionProgress().catch(() => {});
}

// Sort values are never NULL, so the last listed row can always be continued from
const ADMIN_PLAYER_SORTS = Object.freeze({
  playtime: { value: 'total_seconds', type: 'bigint' },
  messages: { value: 'total_messages', type: 'bigint' },
  nickname: { value: 'name_key', type: 'text' },
  uuid: { value: "COALESCE(player_uuid::text,'')", type: 'text' },
  joindate: { value: "COALESCE(registration_at,'-infinity'::timestamptz)", type: 'timestamptz' },
  seen: { value: "CASE WHEN is_online THEN 'infinity'::timestamptz ELSE COALESCE(last_seen,'-infinity'::timestamptz) END", type: 'timestamptz' }
});
const ADMIN_PLAYER_IS_NEW_SQL = `COALESCE(pa.registration_at > NOW() - INTERVAL '${NEW_PLAYER_WINDOW_DAYS} days' AND pa.registration_at <= NOW(),FALSE)`;
const ADMIN_PLAYER_IS_BOT_SQL = "EXISTS (SELECT 1 FROM UNNEST(COALESCE(pa.admin_tags,'{}'::text[])) AS tag(value) WHERE LOWER(TRIM(tag.value))='bot')";
const ADMIN_PLAYER_FILTERS = Object.freeze({
  all: 'TRUE',
  online: 'COALESCE(pa.is_online,FALSE)',
  new: ADMIN_PLAYER_IS_NEW_SQL,
  bots: ADMIN_PLAYER_IS_BOT_SQL,
  notes: "COALESCE(pa.admin_notes,'')<>''",
  nouuid: 'pa.player_uuid IS NULL'
});
const ADMIN_PLAYERS_PAGE_LIMIT = 50;
const ADMIN_PLAYERS_MAX_LIMIT = 200;

// The place after the last listed player: [sort value, name, id]
function adminPlayersCursor(value, type) {
  if (!value) return null;
  let cursor = null;
  try { cursor = JSON.parse(value); } catch { /* reported below */ }
  const valid = Array.isArray(cursor) && cursor.length === 3 && cursor.every(part => typeof part === 'string' && part.length <= 255)
    && /^\d{1,18}$/.test(cursor[2])
    && (type !== 'bigint' || /^-?\d{1,18}$/.test(cursor[0]))
    && (type !== 'timestamptz' || /^(-?infinity|\d{4,6}-\d\d-\d\d \d\d:\d\d:\d\d(\.\d{1,6})?[+-]\d\d(:\d\d){0,2})$/.test(cursor[0]));
  if (!valid) {
    const err = new Error('Invalid player list position.'); err.statusCode = 400; throw err;
  }
  return cursor;
}

async function getAdminPlayersSummary(database = pool) {
  const [counts, tags] = await Promise.all([
    database.query(`
      SELECT ${Object.entries(ADMIN_PLAYER_FILTERS)
        .map(([name, condition]) => `(COUNT(*) FILTER (WHERE ${condition}))::int AS "${name}"`).join(',')}
      FROM player_activity pa
    `),
    database.query(`
      SELECT MIN(TRIM(tag.value)) AS tag,COUNT(DISTINCT pa.id)::int AS players
      FROM player_activity pa CROSS JOIN UNNEST(pa.admin_tags) AS tag(value)
      GROUP BY LOWER(TRIM(tag.value))
      ORDER BY players DESC,tag ASC
      LIMIT 50
    `)
  ]);
  const row = counts.rows[0] || {};
  return {
    counts: Object.fromEntries(Object.keys(ADMIN_PLAYER_FILTERS).map(name => [name, toInt(row[name])])),
    tags: tags.rows.map(item => ({ tag: item.tag, players: toInt(item.players) }))
  };
}

async function getAdminPlayers(currentUser, url, database = pool) {
  assertAdminUser(currentUser);
  const params = url?.searchParams || new URLSearchParams();
  // Online counters alone, after a join or a leave
  if (params.get('summary') === 'only') return { summary: await getAdminPlayersSummary(database) };
  const search = String(params.get('query') || '').trim().slice(0, 64);
  const requestedSort = String(params.get('sort') || '').toLowerCase();
  const requestedFilter = String(params.get('filter') || '').toLowerCase();
  const sort = Object.hasOwn(ADMIN_PLAYER_SORTS, requestedSort) ? requestedSort : 'playtime';
  const filter = Object.hasOwn(ADMIN_PLAYER_FILTERS, requestedFilter) ? requestedFilter : 'all';
  const direction = String(params.get('direction') || '').toLowerCase() === 'asc' ? 'asc' : 'desc';
  const tag = String(params.get('tag') || '').trim().toLowerCase().slice(0, 32);
  const limit = Math.min(ADMIN_PLAYERS_MAX_LIMIT, Math.max(4, Number.parseInt(params.get('limit'), 10) || ADMIN_PLAYERS_PAGE_LIMIT));
  const { value: sortValue, type: sortType } = ADMIN_PLAYER_SORTS[sort];
  const cursor = adminPlayersCursor(params.get('cursor'), sortType);
  const order = `sort_value ${direction.toUpperCase()},name_key ASC,id ASC`;
  const list = database.query(`
    WITH matching AS MATERIALIZED (
      SELECT pa.id,pa.username,LOWER(pa.username) AS name_key,pa.player_uuid,pa.last_seen,pa.last_online,
             pa.registration_at,pa.is_online,pa.admin_notes,pa.admin_tags,${ADMIN_PLAYER_IS_NEW_SQL} AS is_new,
             COALESCE(
               pt_uuid.total_seconds + CASE WHEN pt_uuid.tracking_since IS NULL THEN 0
                 ELSE GREATEST(0,FLOOR(EXTRACT(EPOCH FROM (NOW()-pt_uuid.tracking_since)))::bigint) END,
               pt_name.total_seconds + CASE WHEN pt_name.tracking_since IS NULL THEN 0
                 ELSE GREATEST(0,FLOOR(EXTRACT(EPOCH FROM (NOW()-pt_name.tracking_since)))::bigint) END,
               0
             )::bigint AS total_seconds,
             COALESCE(messages.total_messages,0)::bigint AS total_messages
      FROM player_activity pa
      LEFT JOIN player_playtime pt_uuid
        ON pa.player_uuid IS NOT NULL AND pt_uuid.player_uuid=pa.player_uuid
      LEFT JOIN player_playtime pt_name
        ON pa.player_uuid IS NULL AND pt_name.player_uuid IS NULL AND LOWER(pt_name.username)=LOWER(pa.username)
      LEFT JOIN player_message_totals messages
        ON messages.identity_key=COALESCE(pa.player_uuid::text,'name:'||LOWER(pa.username))
      WHERE ${ADMIN_PLAYER_FILTERS[filter]}
        AND ($1::text='' OR EXISTS (
          SELECT 1 FROM UNNEST(COALESCE(pa.admin_tags,'{}'::text[])) AS own_tag(value) WHERE LOWER(TRIM(own_tag.value))=$1::text
        ))
        AND ($2::text=''
          OR STRPOS(LOWER(pa.username),LOWER($2::text))>0
          OR STRPOS(COALESCE(pa.player_uuid::text,''),LOWER($2::text))>0
          OR EXISTS (SELECT 1 FROM player_name_history alias WHERE alias.player_uuid=pa.player_uuid AND STRPOS(LOWER(alias.username),LOWER($2::text))>0))
    ),
    sorted AS (SELECT matching.*,${sortValue} AS sort_value FROM matching),
    page AS MATERIALIZED (
      SELECT * FROM sorted
      ${cursor ? `WHERE sort_value ${direction === 'desc' ? '<' : '>'} $4::${sortType}
        OR (sort_value=$4::${sortType} AND (name_key,id)>($5::text,$6::bigint))` : ''}
      ORDER BY ${order}
      LIMIT $3
    )
    SELECT page.*,page.sort_value::text AS sort_cursor,(SELECT COUNT(*) FROM matching)::int AS matching_total,
           COALESCE(names.aliases,'{}'::text[]) AS aliases
    FROM page
    LEFT JOIN LATERAL (
      SELECT ARRAY_AGG(history.username ORDER BY history.last_seen DESC) AS aliases
      FROM player_name_history history WHERE history.player_uuid=page.player_uuid
    ) names ON page.player_uuid IS NOT NULL
    ORDER BY ${order}
  `, [tag, search, limit + 1, ...(cursor || [])]);
  // The counters are for the whole list: pages after the first do not need them
  const [result, summary] = await Promise.all([list, cursor ? null : getAdminPlayersSummary(database)]);
  const hasMore = result.rows.length > limit;
  const rows = result.rows.slice(0, limit);
  const last = rows.at(-1);
  return {
    players: rows.map(publicAdminPlayer),
    query: search,
    sort,
    direction,
    filter,
    tag,
    limit,
    total: rows.length ? toInt(rows[0].matching_total) : 0,
    hasMore,
    nextCursor: hasMore ? JSON.stringify([last.sort_cursor, last.name_key, String(last.id)]) : null,
    ...(summary ? { summary } : {})
  };
}

const ADMIN_BULK_TAG_PLAYER_LIMIT = 200;

// Adds or removes tags for one or many players; their other tags stay as they are
async function tagAdminPlayers(currentUser, body, database = pool, audit = recordSystemLog) {
  assertAdminUser(currentUser);
  const reject = (message, statusCode = 400) => { const err = new Error(message); err.statusCode = statusCode; throw err; };
  const add = normalizeAdminPlayerPatch({ tags: body?.add ?? [] }).tags;
  const remove = normalizeAdminPlayerPatch({ tags: body?.remove ?? [] }).tags;
  if (!add.length && !remove.length) reject('Enter a tag.');
  if (!Array.isArray(body.players) || !body.players.length || body.players.length > ADMIN_BULK_TAG_PLAYER_LIMIT) {
    reject(`Choose from 1 to ${ADMIN_BULK_TAG_PLAYER_LIMIT} players.`);
  }
  const identities = body.players.map(adminPlayerIdentity);
  const uuids = identities.filter(item => item.type === 'uuid').map(item => item.value);
  const ids = identities.filter(item => item.type === 'id').map(item => item.value);
  const removed = new Set(remove.map(tag => tag.toLowerCase()));
  const client = await database.connect();
  const changed = [];
  const players = [];
  try {
    await client.query('BEGIN');
    const selected = await client.query(`
      SELECT id,username,player_uuid,admin_tags FROM player_activity
      WHERE player_uuid=ANY($1::uuid[]) OR id=ANY($2::bigint[])
      ORDER BY id FOR UPDATE
    `, [uuids, ids]);
    if (!selected.rows.length) reject('Player not found.', 404);
    for (const row of selected.rows) {
      const current = Array.isArray(row.admin_tags) ? row.admin_tags : [];
      const has = new Set(current.map(tag => tag.trim().toLowerCase()));
      const tags = [
        ...current.filter(tag => !removed.has(tag.trim().toLowerCase())),
        ...add.filter(tag => !has.has(tag.toLowerCase()))
      ];
      if (tags.length > 20) reject(`${row.username} would have more than 20 tags.`, 409);
      if (JSON.stringify(tags) !== JSON.stringify(current)) {
        await client.query('UPDATE player_activity SET admin_tags=$1::text[] WHERE id=$2', [tags, row.id]);
        changed.push(row.username);
      }
      players.push({ identityKey: row.player_uuid || String(row.id), tags });
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
  if (changed.length) {
    await audit({
      level: 'audit', category: 'admin_players', actor: currentUser.username,
      message: `Admin ${currentUser.username} changed tags of ${changed.length === 1 ? `player ${changed[0]}` : `${changed.length} players`}.`,
      details: { added: add, removed: remove, players: changed }
    });
  }
  return { players, changed: changed.length };
}

async function patchAdminPlayer(currentUser, identifier, body, database = pool, audit = recordSystemLog) {
  assertAdminUser(currentUser);
  adminPlayerIdentity(identifier);
  const patch = normalizeAdminPlayerPatch(body);
  const client = await database.connect();
  let target;
  let updated;
  let bases = null;
  let pearlHatches = null;
  let committed = false;
  try {
    await client.query('BEGIN');
    target = await selectAdminPlayer(client, identifier, { forUpdate: true });
    const updates = [];
    const values = [];
    if (Object.hasOwn(patch, 'notes')) {
      values.push(patch.notes || null);
      updates.push(`admin_notes=$${values.length}`);
    }
    if (Object.hasOwn(patch, 'tags')) {
      values.push(patch.tags);
      updates.push(`admin_tags=$${values.length}::text[]`);
    }
    if (Object.hasOwn(patch, 'pearlHatches')) {
      bases = await loadPearlLoaderBases(client);
      const unknown = Object.keys(patch.pearlHatches).filter(id => !bases.some(base => base.accountId === id));
      if (unknown.length) {
        const err = new Error('Pearl hatch coordinates can be saved only for a bot with the Pearl Loader role.'); err.statusCode = 409; throw err;
      }
      // Chambers at bases that are not named stay as they are; the old single
      // hatch columns are folded in and cleared
      const saved = { ...savedPearlHatchObject(target) };
      for (const [id, hatch] of playerPearlHatches(target, bases.map(base => base.accountId))) {
        if (!saved[id]) saved[id] = hatch;
      }
      for (const [id, hatch] of Object.entries(patch.pearlHatches)) {
        if (hatch) saved[id] = hatch;
        else delete saved[id];
      }
      values.push(JSON.stringify(saved));
      updates.push(`pearl_hatches=$${values.length}::jsonb`, 'pearl_hatch_x=NULL', 'pearl_hatch_y=NULL', 'pearl_hatch_z=NULL');
    }
    values.push(target.id);
    const result = await client.query(`
      UPDATE player_activity SET ${updates.join(',')}
      WHERE id=$${values.length}
      RETURNING id,username,player_uuid,last_seen,last_online,registration_at,is_online,admin_notes,admin_tags,
                pearl_hatches,pearl_hatch_x,pearl_hatch_y,pearl_hatch_z
    `, values);
    updated = result.rows[0];
    await client.query('COMMIT');
    committed = true;
    // What the bots last saw at the saved chambers, for the card
    if (bases) pearlHatches = await withPearlChambers(pearlHatchEntries(updated, bases), client);
  } catch (err) {
    if (!committed) await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
  await audit({
    level: 'audit', category: 'admin_players', actor: currentUser.username,
    message: `Admin ${currentUser.username} edited player ${updated.username}.`,
    details: { playerId: String(updated.id), playerUuid: updated.player_uuid || null, changedFields: Object.keys(patch) }
  });
  return {
    player: {
      id: String(updated.id),
      identityKey: updated.player_uuid || String(updated.id),
      username: updated.username,
      uuid: updated.player_uuid || null,
      notes: updated.admin_notes || '',
      tags: Array.isArray(updated.admin_tags) ? updated.admin_tags : [],
      ...(pearlHatches ? { pearlHatches } : {})
    }
  };
}

async function deleteAdminPlayer(currentUser, identifier, database = pool, audit = recordSystemLog) {
  assertAdminUser(currentUser);
  adminPlayerIdentity(identifier);
  const client = await database.connect();
  let target;
  const deleted = {};
  try {
    await client.query('BEGIN');
    target = await selectAdminPlayer(client, identifier, { forUpdate: true });
    let unambiguousAliases = [String(target.username).toLowerCase()];
    if (target.player_uuid) {
      const aliases = await client.query(`
        SELECT LOWER(own_name.username) AS username_key
        FROM player_name_history own_name
        WHERE own_name.player_uuid=$1::uuid
          AND NOT EXISTS (
            SELECT 1 FROM player_name_history reused_name
            WHERE LOWER(reused_name.username)=LOWER(own_name.username)
              AND reused_name.player_uuid<>$1::uuid
          )
      `, [target.player_uuid]);
      unambiguousAliases = [...new Set(aliases.rows.map(row => row.username_key).filter(Boolean))];
      const playtime = await client.query(`DELETE FROM player_playtime
        WHERE player_uuid=$1::uuid
           OR (player_uuid IS NULL AND LOWER(username)=ANY($2::text[]))`, [target.player_uuid, unambiguousAliases]);
      deleted.playtime = playtime.rowCount || 0;
      const names = await client.query('DELETE FROM player_name_history WHERE player_uuid=$1::uuid', [target.player_uuid]);
      deleted.aliases = names.rowCount || 0;
    } else {
      const playtime = await client.query(`DELETE FROM player_playtime WHERE player_uuid IS NULL AND LOWER(username)=LOWER($1)`, [target.username]);
      deleted.playtime = playtime.rowCount || 0;
      deleted.aliases = 0;
    }
    const nearby = await client.query('DELETE FROM nearby_player_sightings WHERE LOWER(username)=ANY($1::text[])', [unambiguousAliases]);
    deleted.nearbySightings = nearby.rowCount || 0;
    const activity = await client.query('DELETE FROM player_activity WHERE id=$1', [target.id]);
    if (!activity.rowCount) {
      const err = new Error('Player not found.'); err.statusCode = 404; throw err;
    }
    deleted.profile = activity.rowCount;
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
  await audit({
    level: 'audit', category: 'admin_players', actor: currentUser.username,
    message: `Admin ${currentUser.username} deleted player ${target.username}.`,
    details: { playerId: String(target.id), playerUuid: target.player_uuid || null, deleted, preserved: ['game_chat_messages', 'whitelist', 'ignored_users', 'site_whisper_messages', 'player_session_events'] }
  });
  return { ok: true, deletedPlayer: { id: String(target.id), username: target.username, uuid: target.player_uuid || null }, deleted };
}

function publicUser(row) {
  if (!row) return null;
  return {
    id: String(row.id),
    username: row.username,
    role: row.role,
    status: row.status,
    createdAt: row.created_at || null,
    approvedAt: row.approved_at || null,
    lastSeenAt: row.last_seen_at || null,
    isOnline: Boolean(row.is_online)
  };
}

async function bootstrapCompleted(client = pool) {
  const result = await client.query(`SELECT 1 FROM site_security_state WHERE key='admin_bootstrap_completed'`);
  return result.rowCount > 0;
}

async function hasAdmin(client = pool) {
  const result = await client.query(`SELECT 1 FROM site_users WHERE role='admin' AND status='approved' LIMIT 1`);
  return result.rowCount > 0;
}

async function createBootstrapAdmin(username, password, source) {
  validateCredentials(username, password, 12);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SELECT pg_advisory_xact_lock(91324681)`);
    if (await bootstrapCompleted(client) || await hasAdmin(client)) {
      const err = new Error('Administrator bootstrap is no longer available.'); err.statusCode = 409; throw err;
    }
    const result = await client.query(`
      INSERT INTO site_users(username,password_hash,role,status,approved_at)
      VALUES($1,$2,'admin','approved',NOW())
      ON CONFLICT ((LOWER(username))) DO UPDATE SET password_hash=EXCLUDED.password_hash, role='admin', status='approved', approved_at=NOW()
      RETURNING id,username,role,status,created_at,approved_at
    `, [username, hashPassword(password)]);
    await client.query(`INSERT INTO site_security_state(key,value) VALUES('admin_bootstrap_completed',$1::jsonb)`, [JSON.stringify({ source, userId: String(result.rows[0].id), completedAt: new Date().toISOString() })]);
    await client.query('COMMIT');
    return result.rows[0];
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally { client.release(); }
}

async function bootstrapAdminFromEnvironment() {
  if (!SITE_ADMIN_USERNAME || !SITE_ADMIN_PASSWORD || await hasAdmin() || await bootstrapCompleted()) return;
  const row = await createBootstrapAdmin(SITE_ADMIN_USERNAME, SITE_ADMIN_PASSWORD, 'environment');
  await recordSystemLog({ level: 'audit', category: 'security', actor: row.username, message: 'Initial administrator bootstrapped from environment.' });
}

async function getCurrentSession(req) {
  assertDatabase();
  const token = parseCookies(req)[SESSION_COOKIE];
  if (!token) return null;
  const result = await pool.query(`
    SELECT u.id, u.username, u.role, u.status, u.created_at, u.approved_at, u.last_seen_at,
           s.csrf_token_hash, s.token_hash, s.last_active_at
    FROM site_sessions s JOIN site_users u ON u.id=s.user_id
    WHERE s.token_hash=$1 AND s.expires_at>NOW() AND u.status='approved'
  `, [hashToken(token)]);
  const row = result.rows[0];
  const lastActiveAt = row?.last_active_at ? new Date(row.last_active_at).getTime() : Number.NaN;
  if (row && (!Number.isFinite(lastActiveAt) || Date.now() - lastActiveAt >= USER_ACTIVITY_TOUCH_INTERVAL_SECONDS * 1000)) {
    await touchSiteSessionActivity(row.token_hash, row.id);
    row.last_active_at = new Date();
    row.last_seen_at = row.last_active_at;
  }
  return row ? { user: publicUser(row), csrfTokenHash: row.csrf_token_hash, sessionHash: row.token_hash } : null;
}

async function getCurrentUser(req) {
  return (await getCurrentSession(req))?.user || null;
}

async function touchSiteSessionActivity(sessionHash, userId, database = pool) {
  return database.query(`
    WITH touched_session AS (
      UPDATE site_sessions
      SET last_active_at=NOW()
      WHERE token_hash=$1 AND user_id=$2
        AND (last_active_at IS NULL OR last_active_at < NOW() - ($3 * INTERVAL '1 second'))
      RETURNING user_id,last_active_at
    )
    UPDATE site_users AS site_user
    SET last_seen_at=touched_session.last_active_at
    FROM touched_session
    WHERE site_user.id=touched_session.user_id
  `, [sessionHash, userId, USER_ACTIVITY_TOUCH_INTERVAL_SECONDS]);
}

async function createSession(req, res, userId) {
  const token = crypto.randomBytes(32).toString('hex');
  const sessionHash = hashToken(token);
  const csrfToken = csrfTokenForSessionHash(sessionHash);
  const expiresAt = new Date(Date.now() + SESSION_MAX_AGE_SECONDS * 1000);
  await pool.query(
    `WITH created_session AS (
       INSERT INTO site_sessions (token_hash, user_id, csrf_token_hash, expires_at, last_active_at)
       VALUES ($1, $2, $3, $4, NOW())
       RETURNING user_id,last_active_at
     )
     UPDATE site_users AS site_user
     SET last_seen_at=created_session.last_active_at
     FROM created_session
     WHERE site_user.id=created_session.user_id`,
    [sessionHash, userId, hashToken(csrfToken), expiresAt]
  );
  setSessionCookie(req, res, token);
  return csrfToken;
}

function normalizeUsername(value) {
  return String(value || '').trim();
}

function registrationDefaults() {
  return { role: 'user', status: 'pending' };
}

function validateCredentials(username, password, minimumLength = NEW_PASSWORD_MIN_LENGTH) {
  if (!/^[A-Za-z0-9_.-]{2,64}$/.test(username)) {
    const err = new Error('Username must be 2-64 characters and use letters, numbers, dot, dash or underscore.');
    err.statusCode = 400;
    throw err;
  }
  if (String(password || '').length < minimumLength || String(password || '').length > 256) {
    const err = new Error(`Password must be between ${minimumLength} and 256 characters.`);
    err.statusCode = 400;
    throw err;
  }
}

function validatePasswordChange(body = {}) {
  const currentPassword = String(body.currentPassword || '');
  const newPassword = String(body.newPassword || '');
  const confirmPassword = String(body.confirmPassword || '');
  if (!currentPassword || currentPassword.length > 256) {
    const err = new Error('Current password is required.');
    err.statusCode = 400;
    throw err;
  }
  if (newPassword.length < NEW_PASSWORD_MIN_LENGTH || newPassword.length > 256) {
    const err = new Error(`New password must be between ${NEW_PASSWORD_MIN_LENGTH} and 256 characters.`);
    err.statusCode = 400;
    throw err;
  }
  if (newPassword !== confirmPassword) {
    const err = new Error('New password confirmation does not match.');
    err.statusCode = 400;
    throw err;
  }
  if (newPassword === currentPassword) {
    const err = new Error('New password must be different from the current password.');
    err.statusCode = 400;
    throw err;
  }
  return { currentPassword, newPassword };
}

async function changeSitePassword(currentUser, currentSessionHash, body, database = pool) {
  const { currentPassword, newPassword } = validatePasswordChange(body);
  const client = await database.connect();
  try {
    await client.query('BEGIN');
    const result = await client.query('SELECT password_hash FROM site_users WHERE id=$1 FOR UPDATE', [currentUser.id]);
    if (!result.rows[0] || !verifyPassword(currentPassword, result.rows[0].password_hash)) {
      const err = new Error('Current password is incorrect.');
      err.statusCode = 400;
      throw err;
    }
    await client.query('UPDATE site_users SET password_hash=$1 WHERE id=$2', [hashPassword(newPassword), currentUser.id]);
    const removedSessions = await client.query(
      'DELETE FROM site_sessions WHERE user_id=$1 AND token_hash<>$2',
      [currentUser.id, currentSessionHash]
    );
    await client.query('COMMIT');
    return { ok: true, signedOutSessions: removedSessions.rowCount || 0 };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

async function handleAuth(req, res, url) {
  assertDatabase();

  if (url.pathname === '/api/auth/me' && req.method === 'GET') {
    const session = await getCurrentSession(req);
    let csrfToken = null;
    if (session) {
      // Keep the token stable for the lifetime of this session. Rotating it on
      // every /api/auth/me request makes another tab's token invalid.
      csrfToken = csrfTokenForSessionHash(session.sessionHash);
      if (!verifyCsrfToken(csrfToken, session.csrfTokenHash)) {
        await pool.query(`UPDATE site_sessions SET csrf_token_hash=$1 WHERE token_hash=$2`, [hashToken(csrfToken), session.sessionHash]);
      }
    }
    const bootstrapAvailable = BOOTSTRAP_TOKEN_CONFIGURED && !await hasAdmin() && !await bootstrapCompleted();
    sendJson(res, 200, { authenticated: Boolean(session), user: session?.user || null, csrfToken, bootstrapAvailable });
    return true;
  }

  if (url.pathname === '/api/auth/logout' && req.method === 'POST') {
    const token = parseCookies(req)[SESSION_COOKIE];
    if (token) {
      await pool.query(`
        WITH removed_session AS (
          DELETE FROM site_sessions WHERE token_hash=$1 RETURNING user_id
        )
        UPDATE site_users AS site_user
        SET last_seen_at=NOW()
        FROM removed_session
        WHERE site_user.id=removed_session.user_id
      `, [hashToken(token)]);
    }
    await recordSystemLog({ level: 'info', category: 'auth', message: 'User logged out.' });
    clearSessionCookie(req, res);
    sendJson(res, 200, { ok: true });
    return true;
  }

  if (url.pathname === '/api/auth/register' && req.method === 'POST') {
    const body = await readJsonBody(req);
    const username = normalizeUsername(body.username);
    const password = String(body.password || '');
    if (!enforceRateLimit(req, res, 'register_ip', '', { limit: 10, windowMs: 60 * 60_000 }) ||
        !enforceRateLimit(req, res, 'register', username, { limit: 5, windowMs: 60 * 60_000 })) return true;
    validateCredentials(username, password);

    const { role, status } = registrationDefaults();
    const existing = await pool.query(`SELECT id FROM site_users WHERE LOWER(username) = LOWER($1)`, [username]);
    if (existing.rowCount) {
      sendError(res, 409, 'This username is already registered.');
      return true;
    }

    const inserted = await pool.query(`
      INSERT INTO site_users (username, password_hash, role, status, approved_at)
      VALUES ($1, $2, $3::text, $4::text, CASE WHEN $4::text = 'approved' THEN NOW() ELSE NULL END)
      RETURNING id, username, role, status, created_at, approved_at
    `, [username, hashPassword(password), role, status]);
    await recordSystemLog({
      level: 'info',
      category: 'auth',
      actor: username,
      message: 'New site registration is waiting for approval.',
      details: { username, role, status }
    });

    sendJson(res, 201, {
      authenticated: false,
      pendingApproval: true,
      message: 'Registration received. Wait until an admin approves your account.'
    });
    return true;
  }

  if (url.pathname === '/api/auth/bootstrap' && req.method === 'POST') {
    const body = await readJsonBody(req, 16 * 1024);
    const username = normalizeUsername(body.username || SITE_ADMIN_USERNAME);
    if (!enforceRateLimit(req, res, 'bootstrap_ip', '', { limit: 8, windowMs: 15 * 60_000 }) ||
        !enforceRateLimit(req, res, 'bootstrap', username, { limit: 5, windowMs: 15 * 60_000 })) return true;
    if (!BOOTSTRAP_TOKEN_CONFIGURED || !safeTokenEqual(body.token, ADMIN_BOOTSTRAP_TOKEN)) {
      await recordSecurityEvent(req, 'Administrator bootstrap rejected.', { actor: username, reason: 'invalid_token' });
      sendError(res, 403, 'Administrator bootstrap failed.');
      return true;
    }
    let user;
    try {
      user = await createBootstrapAdmin(username, String(body.password || ''), 'one_time_token');
    } catch (err) {
      await recordSecurityEvent(req, 'Administrator bootstrap rejected.', { actor: username, reason: err.statusCode === 409 ? 'bootstrap_consumed' : 'invalid_bootstrap_request' });
      throw err;
    }
    const csrfToken = await createSession(req, res, user.id);
    await recordSecurityEvent(req, 'Initial administrator bootstrapped with one-time token.', { actor: user.username });
    sendJson(res, 201, { authenticated: true, user: publicUser(user), csrfToken });
    return true;
  }

  if (url.pathname === '/api/auth/login' && req.method === 'POST') {
    const body = await readJsonBody(req);
    const username = normalizeUsername(body.username);
    const password = String(body.password || '');
    if (!enforceRateLimit(req, res, 'login_ip', '', { limit: 40, windowMs: 15 * 60_000 }) ||
        !enforceRateLimit(req, res, 'login', username, { limit: 8, windowMs: 15 * 60_000 }) ||
        !enforceRateLimit(req, res, 'login_account', username, { limit: 30, windowMs: 15 * 60_000 }, { perIp: false })) return true;
    const result = await pool.query(`
      SELECT id, username, password_hash, role, status, created_at, approved_at
      FROM site_users
      WHERE LOWER(username) = LOWER($1)
    `, [username]);
    const user = result.rows[0];
    if (!user || !verifyPassword(password, user.password_hash)) {
      await recordSecurityEvent(req, 'Failed login.', { actor: username, reason: 'invalid_credentials' });
      sendError(res, 401, 'Invalid username or password.');
      return true;
    }
    if (user.status !== 'approved') {
      await recordSecurityEvent(req, 'Login rejected for an unapproved account.', { actor: user.username, reason: user.status });
      sendError(res, 403, user.status === 'pending' ? 'Your account is waiting for admin approval.' : 'Your account is not approved.');
      return true;
    }
    const csrfToken = await createSession(req, res, user.id);
    await recordSystemLog({
      level: 'info',
      category: 'auth',
      actor: user.username,
      message: 'User logged in.',
      details: { role: user.role }
    });
    sendJson(res, 200, { authenticated: true, user: publicUser(user), csrfToken });
    return true;
  }

  return false;
}

async function getAdminUsers(currentUser, database = pool) {
  if (currentUser.role !== 'admin') {
    const err = new Error('Admin access required.');
    err.statusCode = 403;
    throw err;
  }
  const result = await database.query(`
    SELECT site_user.id, site_user.username, site_user.role, site_user.status,
           site_user.created_at, site_user.approved_at, site_user.last_seen_at,
           COALESCE(presence.is_online, FALSE) AS is_online
    FROM site_users AS site_user
    LEFT JOIN LATERAL (
      SELECT BOOL_OR(site_session.last_active_at >= NOW() - ($1 * INTERVAL '1 second')) AS is_online
      FROM site_sessions AS site_session
      WHERE site_session.user_id=site_user.id AND site_session.expires_at>NOW()
    ) AS presence ON TRUE
    ORDER BY
      CASE site_user.status WHEN 'pending' THEN 0 WHEN 'approved' THEN 1 ELSE 2 END,
      site_user.created_at DESC
  `, [USER_ONLINE_WINDOW_SECONDS]);
  return { users: result.rows.map(publicUser) };
}

// Operators run the bots day to day: every bot's state, the farm modules, start
// and stop. People, whitelist, player data, logs and settings stay with admins.
function canOperateBots(user) {
  return user?.role === 'admin' || user?.role === 'operator';
}

function assertBotOperator(currentUser) {
  if (!canOperateBots(currentUser)) {
    throw Object.assign(new Error('Operator access required.'), { statusCode: 403 });
  }
}

const OPERATOR_BOT_COMMANDS = new Set([
  'pause', 'resume', 'inventory_move',
  'obsidian_toggle', 'obsidian_radius_toggle', 'obsidian_reset_coordinates', 'obsidian_set_coordinates',
  'kill_aura_toggle', 'kill_aura_targets', 'kill_aura_range', 'kill_aura_criticals_toggle',
  'stone_miner_learn', 'stone_miner_toggle', 'stone_miner_clear',
  'trader_scan', 'trader_toggle', 'trader_configure',
  'mapartist_toggle', 'mapartist_configure', 'mapartist_reset',
  'area_explorer_pause', 'area_explorer_resume', 'area_explorer_stop', 'area_explorer_configure', 'area_explorer_section'
]);

function assertAdminUser(currentUser) {
  if (currentUser.role !== 'admin') {
    const err = new Error('Admin access required.');
    err.statusCode = 403;
    throw err;
  }
}

async function updateAdminUser(currentUser, body) {
  assertAdminUser(currentUser);
  const username = normalizeUsername(body.username);
  const action = String(body.action || '');
  if (!username) {
    const err = new Error('Username is required.');
    err.statusCode = 400;
    throw err;
  }
  if (username.toLowerCase() === currentUser.username.toLowerCase() && ['reject', 'remove_admin', 'make_operator'].includes(action)) {
    const err = new Error('You cannot reject or demote your own account.');
    err.statusCode = 400;
    throw err;
  }
  if (['reject', 'remove_admin', 'make_operator'].includes(action)) {
    const target = await pool.query(`SELECT role,status FROM site_users WHERE LOWER(username)=LOWER($1)`, [username]);
    if (target.rows[0]?.role === 'admin' && target.rows[0]?.status === 'approved') {
      const admins = await pool.query(`SELECT COUNT(*)::int AS count FROM site_users WHERE role='admin' AND status='approved'`);
      if ((admins.rows[0]?.count || 0) <= 1) {
        const err = new Error('The last approved administrator cannot be removed.'); err.statusCode = 400; throw err;
      }
    }
  }

  if (action === 'approve') {
    await pool.query(`
      UPDATE site_users
      SET status = 'approved', approved_by = $1, approved_at = NOW()
      WHERE LOWER(username) = LOWER($2)
    `, [currentUser.id, username]);
  } else if (action === 'reject') {
    const removed = await pool.query(
      `DELETE FROM site_users WHERE LOWER(username) = LOWER($1) RETURNING id`,
      [username]
    );
    if (!removed.rowCount) {
      const err = new Error('User not found.');
      err.statusCode = 404;
      throw err;
    }
  } else if (action === 'make_admin') {
    await pool.query(`
      UPDATE site_users
      SET role = 'admin', status = 'approved', approved_by = $1, approved_at = COALESCE(approved_at, NOW())
      WHERE LOWER(username) = LOWER($2)
    `, [currentUser.id, username]);
  } else if (action === 'make_operator') {
    await pool.query(`
      UPDATE site_users
      SET role = 'operator', status = 'approved', approved_by = $1, approved_at = COALESCE(approved_at, NOW())
      WHERE LOWER(username) = LOWER($2)
    `, [currentUser.id, username]);
  } else if (action === 'remove_operator') {
    await pool.query(`UPDATE site_users SET role = 'user' WHERE LOWER(username) = LOWER($1) AND role = 'operator'`, [username]);
  } else if (action === 'remove_admin') {
    await pool.query(`UPDATE site_users SET role = 'user' WHERE LOWER(username) = LOWER($1)`, [username]);
  } else {
    const err = new Error('Unknown admin action.');
    err.statusCode = 400;
    throw err;
  }

  await recordSystemLog({
    level: 'audit',
    category: 'admin_users',
    actor: currentUser.username,
    message: `Admin user action: ${action}`,
    details: { targetUsername: username, action }
  });

  return getAdminUsers(currentUser);
}

async function queueAdminBotCommand(currentUser, body) {
  assertBotOperator(currentUser);

  const commandType = String(body.commandType || body.command_type || '').trim().toLowerCase();
  if (!OPERATOR_BOT_COMMANDS.has(commandType)) assertAdminUser(currentUser);
  const allowed = new Set([
    'pause',
    'resume',
    'follow',
    'follow_stop',
    'drop_item',
    'inventory_move',
    'whitelist_add',
    'whitelist_remove',
    'ignore_chat',
    'unignore_chat',
    'obsidian_toggle',
    'obsidian_radius_toggle',
    'obsidian_reset_coordinates',
    'obsidian_set_coordinates',
    'kill_aura_toggle',
    'kill_aura_targets',
    'kill_aura_range',
    'kill_aura_criticals_toggle',
    'stone_miner_learn',
    'stone_miner_toggle',
    'stone_miner_clear',
    'trader_scan',
    'trader_toggle',
    'trader_configure',
    'mapartist_toggle',
    'mapartist_configure',
    'mapartist_reset',
    'area_explorer_pause',
    'area_explorer_resume',
    'area_explorer_stop',
    'area_explorer_configure',
    'area_explorer_section',
    'child_toggle',
    'child_say',
    'gemini_toggle',
    'child_public_toggle',
    'log_toggle',
    'child_memory_delete',
    'child_memory_correct',
    'child_forget_user',
    'child_style_update',
    'child_example_add',
    'child_example_update',
    'child_example_delete',
    'child_export_state',
    'child_import_state'
  ]);
  if (!allowed.has(commandType)) {
    const err = new Error('Unsupported bot command.');
    err.statusCode = 400;
    throw err;
  }

  const payload = body.payload && typeof body.payload === 'object' ? { ...body.payload } : {};
  if (commandType === 'pause') {
    const minutes = Number(body.minutes);
    if (Number.isFinite(minutes) && minutes > 0) {
      payload.minutes = Math.min(1440, Math.floor(minutes));
    }
  }
  if (commandType === 'kill_aura_targets') {
    payload.targets = normalizeKillAuraTargets(payload.targets);
  }
  if (commandType === 'kill_aura_range') {
    if (!isValidKillAuraRange(payload.value)) {
      const err = new Error('Kill Aura range must be between 0.5 and 3.0 blocks in 0.1 increments.');
      err.statusCode = 400;
      throw err;
    }
    payload.value = normalizeKillAuraRange(payload.value);
  }
  if (commandType === 'kill_aura_criticals_toggle' && typeof payload.enabled !== 'boolean') {
    delete payload.enabled;
  }
  if (commandType === 'kill_aura_toggle' && typeof payload.enabled !== 'boolean') {
    delete payload.enabled;
  }
  if (commandType === 'kill_aura_toggle' && Array.isArray(payload.targets)) {
    payload.targets = normalizeKillAuraTargets(payload.targets);
  }
  if (commandType === 'obsidian_toggle' && typeof payload.enabled !== 'boolean') {
    delete payload.enabled;
  }
  if (['stone_miner_learn', 'stone_miner_toggle', 'trader_toggle', 'mapartist_toggle'].includes(commandType) && typeof payload.enabled !== 'boolean') {
    delete payload.enabled;
  }

  if (commandType === 'log_toggle') {
    // Log switches belong to the whole bot process, not to one account
    const tag = String(payload.tag || '').trim().replace(/\s+/g, ' ');
    if (!/^[A-Za-z][A-Za-z0-9 _.\-]{0,31}$/.test(tag)) {
      const err = new Error('Unknown log.');
      err.statusCode = 400;
      throw err;
    }
    return queueBotCommand(currentUser, commandType, {
      tag,
      ...(typeof payload.enabled === 'boolean' ? { enabled: payload.enabled } : {})
    }, { accountId: DEFAULT_MINECRAFT_ACCOUNT_ID });
  }

  const accountId = await commandAccountId(body,currentUser) || DEFAULT_MINECRAFT_ACCOUNT_ID;
  const account = (await getAccountRegistry()).get(accountId);
  if (commandType.startsWith('child_') || commandType.startsWith('gemini_')) assertModuleAvailable(account, 'growingChild');
  if (commandType.startsWith('mapartist_')) assertMapartist(account);
  if (commandType.startsWith('area_explorer_') && !canExplore(account)) {
    throw Object.assign(new Error('This account is not an Area Explorer.'), { statusCode:409 });
  }
  if (commandType.startsWith('area_explorer_')) {
    return queueBotCommand(currentUser, commandType, normalizeExplorerControl(commandType, payload), { accountId });
  }
  if (commandType === 'mapartist_configure') {
    return queueBotCommand(currentUser, commandType, normalizeMapartistSettings(payload), { accountId });
  }
  return queueBotCommand(currentUser, commandType, commandType === 'trader_configure' ? normalizeTraderSettings(payload) : payload, { accountId });
}

async function setAdminPlaytime(currentUser, body, database = pool, audit = recordSystemLog) {
  assertAdminUser(currentUser);
  if (!database) assertDatabase();

  const rawLine = String(body.line || '').trim();
  const match = rawLine.match(/^([A-Za-z0-9_]{1,32})\s*:\s*([\s\S]+)$/);
  if (!match) {
    const err = new Error('Use format: WheatMagnate: 402 Days, 3 Hours, 19 Minutes');
    err.statusCode = 400;
    throw err;
  }

  const username = match[1];
  const totalSeconds = parsePlaytimeSeconds(match[2]);
  if (totalSeconds == null) {
    const err = new Error('Could not parse playtime duration.');
    err.statusCode = 400;
    throw err;
  }

  if (database === pool) await ensureSiteMinecraftProfileIdentity(username, 'admin playtime update');

  const result = await database.query(`
    WITH identity AS (
      SELECT pa.username, pa.player_uuid
      FROM player_activity pa
      WHERE pa.player_uuid IS NOT NULL
        AND (
          LOWER(pa.username) = LOWER($1)
          OR EXISTS (
            SELECT 1 FROM player_name_history pnh
            WHERE pnh.player_uuid = pa.player_uuid
              AND LOWER(pnh.username) = LOWER($1)
          )
        )
      LIMIT 1
    ), updated_by_uuid AS (
      UPDATE player_playtime pt
      SET username = (SELECT username FROM identity),
          total_seconds = $2,
          tracking_since = CASE WHEN pt.tracking_since IS NULL THEN NULL ELSE NOW() END,
          updated_at = NOW()
      WHERE pt.player_uuid = (SELECT player_uuid FROM identity)
      RETURNING username
    ), inserted AS (
      INSERT INTO player_playtime (username, player_uuid, total_seconds)
      SELECT COALESCE((SELECT username FROM identity), $1),
             (SELECT player_uuid FROM identity),
             $2
      WHERE NOT EXISTS (SELECT 1 FROM updated_by_uuid)
      ON CONFLICT (LOWER(username))
      DO UPDATE SET username = EXCLUDED.username,
                    player_uuid = COALESCE(EXCLUDED.player_uuid, player_playtime.player_uuid),
                    total_seconds = EXCLUDED.total_seconds,
                    tracking_since = CASE WHEN player_playtime.tracking_since IS NULL THEN NULL ELSE NOW() END,
                    updated_at = NOW()
      RETURNING username
    )
    SELECT username FROM updated_by_uuid
    UNION ALL
    SELECT username FROM inserted
  `, [username, totalSeconds]);
  await audit({
    level: 'audit',
    category: 'admin_data',
    actor: currentUser.username,
    message: `Updated playtime for ${username}.`,
    details: { username, totalSeconds }
  });

  return {
    username: result.rows[0]?.username || username,
    totalSeconds,
    playtime: formatSeconds(totalSeconds)
  };
}

async function setAdminRegistrationDate(currentUser, body) {
  assertAdminUser(currentUser);
  assertDatabase();

  const rawLine = String(body.line || '').trim();
  const match = rawLine.match(/^([A-Za-z0-9_]{1,32})\s*:\s*([\s\S]+)$/);
  if (!match) {
    const err = new Error('Use format: WheatMagnate: 01/31/2025 15:40:15');
    err.statusCode = 400;
    throw err;
  }

  const username = match[1];
  const registrationDate = parseRegistrationDate(match[2]);
  if (!registrationDate) {
    const err = new Error('Could not parse registration date.');
    err.statusCode = 400;
    throw err;
  }

  await ensureSiteMinecraftProfileIdentity(username, 'admin registration-date update');

  const result = await pool.query(`
    WITH updated AS (
      UPDATE player_activity
      SET registration_at = $2
      WHERE id = (
        SELECT pa.id
        FROM player_activity pa
        WHERE LOWER(pa.username) = LOWER($1)
           OR EXISTS (
             SELECT 1 FROM player_name_history pnh
             WHERE pnh.player_uuid = pa.player_uuid
               AND LOWER(pnh.username) = LOWER($1)
           )
        ORDER BY pa.is_online DESC, COALESCE(pa.last_seen, pa.last_online) DESC NULLS LAST, pa.id DESC
        LIMIT 1
      )
      RETURNING username, registration_at
    ),
    inserted AS (
      INSERT INTO player_activity (username, registration_at)
      SELECT $1, $2
      WHERE NOT EXISTS (SELECT 1 FROM updated)
      RETURNING username, registration_at
    )
    SELECT username,
           TO_CHAR(registration_at AT TIME ZONE 'UTC', 'MM/DD/YYYY HH24:MI:SS') AS registration_display
    FROM updated
    UNION ALL
    SELECT username,
           TO_CHAR(registration_at AT TIME ZONE 'UTC', 'MM/DD/YYYY HH24:MI:SS') AS registration_display
    FROM inserted
  `, [username, registrationDate]);
  await recordSystemLog({
    level: 'audit',
    category: 'admin_data',
    actor: currentUser.username,
    message: `Updated registration date for ${username}.`,
    details: { username, registrationAt: registrationDate.toISOString() }
  });

  return {
    username: result.rows[0]?.username || username,
    registrationAt: registrationDate,
    registrationDisplay: result.rows[0]?.registration_display || match[2]
  };
}

function commandLogLevel(status, error) {
  if (error || status === 'failed') return 'error';
  if (status === 'pending' || status === 'running') return 'info';
  return 'audit';
}

async function getAdminSystemLogs(currentUser, url) {
  assertAdminUser(currentUser);
  const accountId = await commandAccountId({ accountId: url.searchParams.get('accountId') }, currentUser)
    || DEFAULT_MINECRAFT_ACCOUNT_ID;
  const limit = Math.min(300, Math.max(20, toInt(url.searchParams.get('limit'), 120)));
  const level = String(url.searchParams.get('level') || 'all').toLowerCase();
  const allowedLevels = new Set(['debug', 'info', 'warn', 'error', 'audit']);
  const useLevelFilter = allowedLevels.has(level);
  const logType = resolveSystemLogType(url.searchParams.get('type'));

  const logsQuery = pool.query(`
    SELECT id::text, level, category, actor_username, message, details, created_at, account_id
    FROM site_system_logs
    WHERE ($4::boolean OR account_id = $1::uuid)
      AND ($2::text IS NULL OR level = $2)
      AND ${logType.logCondition}
      AND NOT (
        category = 'bot_console'
        AND (message LIKE '[PlayerJoined]%' OR message LIKE '[PlayerLeft]%')
      )
    ORDER BY created_at DESC
    LIMIT $3
  `, [accountId, useLevelFilter ? level : null, limit, logType.accountScope === 'global']);

  const commandsQuery = logType.commandCondition
    ? pool.query(`
        SELECT id::text, source, requested_by, command_type, payload, status, error, created_at, finished_at, account_id
        FROM bot_commands
        WHERE ($3::boolean OR account_id = $1::uuid)
          AND ${logType.commandCondition}
        ORDER BY created_at DESC
        LIMIT $2
      `, [accountId, limit, logType.accountScope === 'global'])
    : Promise.resolve({ rows: [] });

  const [logsResult, commandsResult] = await Promise.all([logsQuery, commandsQuery]);
  const logs = logsResult.rows.map(row => ({
    id: `log-${row.id}`,
    kind: 'system',
    level: row.level,
    category: row.category,
    actor: row.actor_username,
    message: row.message,
    details: row.details,
    accountId: row.account_id,
    createdAt: row.created_at
  }));
  const commands = commandsResult.rows
    .map(row => ({
      id: `command-${row.id}`,
      kind: 'command',
      level: commandLogLevel(row.status, row.error),
      category: 'bot_command',
      actor: row.requested_by,
      message: `Bot command ${row.command_type} is ${row.status}.`,
      details: {
        commandId: row.id,
        source: row.source,
        commandType: row.command_type,
        payload: row.payload,
        error: row.error,
        finishedAt: row.finished_at
      },
      createdAt: row.created_at,
      accountId: row.account_id
    }))
    .filter(row => !useLevelFilter || row.level === level);

  return {
    accountId,
    type: logType.id,
    types: listSystemLogTypes(),
    logs: [...logs, ...commands]
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
      .slice(0, limit)
  };
}

async function getAdminControlState(currentUser, url) {
  assertBotOperator(currentUser);
  const isAdmin = currentUser.role === 'admin';
  const scoped = url ? await scopedAccountRuntime(url, currentUser) : null;

  const [
    settingsResult,
    botStatusResult,
    whitelistResult,
    ignoredResult,
    onlineResult,
    playerTotalsResult,
    farmStateResult,
    pearlLoadsResult
  ] = await Promise.all([
    pool.query('SELECT key, value FROM admin_settings'),
    scoped
      ? Promise.resolve({ rows:[{ status:scoped.bot, observed_at:scoped.observedAt }] })
      : pool.query('SELECT status, observed_at FROM bot_status_snapshots WHERE id = 1'),
    pool.query(`
      SELECT COALESCE(activity.username, w.username) AS username
      FROM whitelist w
      LEFT JOIN player_activity activity
        ON w.player_uuid IS NOT NULL AND activity.player_uuid = w.player_uuid
      ORDER BY LOWER(COALESCE(activity.username, w.username)) ASC
    `),
    pool.query(`SELECT COALESCE(activity.username, entry.username) AS username
      FROM ignored_users entry
      LEFT JOIN player_activity activity ON activity.player_uuid=entry.player_uuid
      ORDER BY LOWER(COALESCE(activity.username, entry.username)) ASC`),
    scoped ? Promise.resolve({ rows:(scoped.bot.nearbyPlayers || []).map(player => ({ username:player.username })) }) : pool.query(`
      SELECT username
      FROM player_activity
      WHERE is_online = TRUE
      ORDER BY LOWER(username) ASC
    `),
    pool.query('SELECT COUNT(DISTINCT LOWER(username))::int AS total FROM player_activity'),
    scoped ? Promise.resolve({ rows:[] }) : pool.query(`
      SELECT target_x, target_y, target_z, target_radius
      FROM obsidian_farm_state
      WHERE id = 1
    `),
    // The table arrives with a migration; the port opens before migrations run.
    pool.query(`
      SELECT COUNT(*) FILTER (WHERE outcome = 'completed')::int AS completed,
             COUNT(*) FILTER (WHERE outcome = 'completed' AND finished_at >= date_trunc('day', NOW()))::int AS today,
             COUNT(*)::int AS total
      FROM pearl_loader_requests
    `).catch(() => ({ rows:[] }))
  ]);

  const settings = {};
  for (const row of settingsResult.rows) settings[row.key] = row.value;
  const botStatus = botStatusResult.rows[0]?.status || {};
  const farmState = farmStateResult.rows[0] || {};
  if (farmState.target_x != null && farmState.target_y != null && farmState.target_z != null) {
    botStatus.obsidian = {
      ...(botStatus.obsidian || {}),
      config: {
        ...(botStatus.obsidian?.config || {}),
        x: toInt(farmState.target_x),
        y: toInt(farmState.target_y),
        z: toInt(farmState.target_z),
        maxCauldronDist: farmState.target_radius == null ? 5 : toInt(farmState.target_radius)
      }
    };
  }
  // Operators get the bot's state only: the player lists belong to admin forms
  const whitelist = isAdmin ? whitelistResult.rows.map(row => row.username) : [];
  const ignoredChatUsers = isAdmin ? ignoredResult.rows.map(row => row.username) : [];
  const onlinePlayers = !isAdmin ? [] : onlineResult.rows.map(row => row.username);

  return {
    settings: {
      whitelistMode: settings.whitelistMode ?? true,
      dangerRadius: settings.dangerRadius ?? 300,
      messageCooldownMs: settings.messageCooldownMs ?? 5000,
      geminiEnabled: settings.geminiEnabled ?? true,
      childPublicSpeech: settings.childPublicSpeech ?? true,
      logTags: Array.isArray(settings.logTags) ? settings.logTags.filter(tag => typeof tag === 'string') : [],
      mutedLogTags: Array.isArray(settings.mutedLogTags) ? settings.mutedLogTags.filter(tag => typeof tag === 'string') : []
    },
    bot: botStatus,
    inventory: Array.isArray(botStatus.inventory) ? botStatus.inventory : [],
    whitelist,
    ignoredChatUsers,
    onlinePlayers,
    playerTotals: {
      allTime: toInt(playerTotalsResult.rows[0]?.total)
    },
    pearlLoads: pearlLoadsResult.rows[0] ? {
      completed: toInt(pearlLoadsResult.rows[0].completed),
      today: toInt(pearlLoadsResult.rows[0].today),
      total: toInt(pearlLoadsResult.rows[0].total)
    } : null,
    whitelistAddCandidates: onlinePlayers.filter(username =>
      !whitelist.some(entry => entry.toLowerCase() === username.toLowerCase())
    ),
    ignoreCandidates: onlinePlayers.filter(username =>
      !ignoredChatUsers.some(entry => entry.toLowerCase() === username.toLowerCase())
    ),
    nearbyPlayers: Array.isArray(botStatus.nearbyPlayers) ? botStatus.nearbyPlayers : []
  };
}

async function getGrowingChildAdmin(currentUser) {
  assertAdminUser(currentUser);
  const result = await pool.query('SELECT snapshot,updated_at FROM growing_child_admin_snapshot WHERE id=1');
  return { snapshot: result.rows[0]?.snapshot || null, updatedAt: result.rows[0]?.updated_at || null };
}

async function getAdminBotCommandResult(currentUser, id) {
  assertBotOperator(currentUser);
  const result = await pool.query(`SELECT id,status,result,error,created_at,finished_at,requested_by FROM bot_commands WHERE id=$1`, [id]);
  // An operator reads the outcome of their own commands only
  const readable = result.rowCount && (currentUser.role === 'admin'
    || String(result.rows[0].requested_by || '').toLowerCase() === currentUser.username.toLowerCase());
  if (!readable) throw Object.assign(new Error('Bot command not found.'), { statusCode: 404 });
  const row = result.rows[0];
  return { id: String(row.id), status: row.status, result: row.result, error: row.error, createdAt: row.created_at, finishedAt: row.finished_at };
}

async function getNotifications(currentUser, url) {
  assertAdminUser(currentUser);
  const status = String(url.searchParams.get('status') || 'all');
  const severity = String(url.searchParams.get('severity') || 'all');
  const eventType = String(url.searchParams.get('eventType') || 'all');
  const unread = url.searchParams.get('unread') === 'true';
  const limit = Math.min(250, Math.max(1, toInt(url.searchParams.get('limit'), 250)));
  const values = [];
  const where = [];
  if (['active', 'resolved'].includes(status)) { values.push(status); where.push(`status=$${values.length}`); }
  if (['info', 'warning', 'critical'].includes(severity)) { values.push(severity); where.push(`severity=$${values.length}`); }
  if (eventType !== 'all') { values.push(eventType.slice(0, 64)); where.push(`event_type=$${values.length}`); }
  if (unread) where.push('read_at IS NULL');
  values.push(limit);
  const result = await pool.query(`
    SELECT id::text, event_type, dedup_key, severity, status, title, message, metadata,
           occurrence_count, first_triggered_at, last_triggered_at, resolved_at, read_at, created_at
    FROM notifications ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
    ORDER BY CASE status WHEN 'active' THEN 0 ELSE 1 END, created_at DESC LIMIT $${values.length}
  `, values);
  const unreadResult = await pool.query('SELECT COUNT(*)::int AS count FROM notifications WHERE read_at IS NULL');
  return {
    notifications: result.rows.map(row => ({
      id: row.id, eventType: row.event_type, dedupKey: row.dedup_key, severity: row.severity,
      status: row.status, title: row.title, message: row.message, metadata: row.metadata,
      occurrenceCount: row.occurrence_count, firstTriggeredAt: row.first_triggered_at,
      lastTriggeredAt: row.last_triggered_at, resolvedAt: row.resolved_at,
      readAt: row.read_at, createdAt: row.created_at
    })),
    unreadCount: unreadResult.rows[0]?.count || 0,
    viewer: currentUser.username
  };
}

async function markNotificationsRead(currentUser, body) {
  assertAdminUser(currentUser);
  const ids = Array.isArray(body.ids) ? body.ids.map(value => Number(value)).filter(Number.isSafeInteger) : [];
  if (body.all === true) {
    await pool.query('UPDATE notifications SET read_at=COALESCE(read_at,NOW()), read_by=COALESCE(read_by,$1) WHERE read_at IS NULL', [currentUser.id]);
  } else if (ids.length) {
    await pool.query('UPDATE notifications SET read_at=COALESCE(read_at,NOW()), read_by=COALESCE(read_by,$1) WHERE id=ANY($2::bigint[])', [currentUser.id, ids]);
  }
  const count = await pool.query('SELECT COUNT(*)::int AS count FROM notifications WHERE read_at IS NULL');
  return { ok: true, unreadCount: count.rows[0]?.count || 0 };
}

async function resolveNotifications(currentUser, body) {
  assertAdminUser(currentUser);
  const ids = Array.isArray(body.ids) ? body.ids.map(value => Number(value)).filter(Number.isSafeInteger) : [];
  if (!ids.length) throw Object.assign(new Error('Choose a problem to resolve.'), { statusCode: 400 });
  const result = await pool.query(`
    UPDATE notifications
    SET status='resolved', resolved_at=NOW(), read_at=COALESCE(read_at,NOW()), read_by=COALESCE(read_by,$1)
    WHERE id=ANY($2::bigint[]) AND status='active'
    RETURNING id::text, title
  `, [currentUser.id, ids]);
  if (result.rowCount) {
    await recordSystemLog({
      level: 'audit', category: 'notifications', actor: currentUser.username,
      message: `Resolved by hand: ${result.rows.map(row => row.title).join(', ')}`.slice(0, 500),
      details: { notificationIds: result.rows.map(row => row.id) }
    });
  }
  return { ok: true, resolved: result.rowCount };
}

// A problem nobody has reported again for a week is over, or its bot no longer
// runs that module: nothing will ever send its "resolved". If it does come back,
// it opens as a new problem.
const STALE_NOTIFICATION_DAYS = 7;
async function resolveStaleNotifications(database = pool) {
  const result = await database.query(`
    UPDATE notifications SET status='resolved', resolved_at=NOW()
    WHERE status='active' AND last_triggered_at < NOW() - ($1::int * INTERVAL '1 day')
    RETURNING id
  `, [STALE_NOTIFICATION_DAYS]);
  return result.rowCount || 0;
}

async function getPushSettings(currentUser) {
  return {
    configured: webPushService.configured,
    configurationError: webPushService.configured ? null : webPushService.configurationError,
    publicKey: webPushService.configured ? webPushService.publicKey : null,
    eventTypes: PUSH_EVENT_TYPES,
    testTypes: PUSH_TEST_TYPES,
    devices: await webPushService.listForUser(currentUser.id)
  };
}

const NAVIGATION_SECTION_ORDER = Object.freeze(['overview', 'chat', 'bot', 'kill-aura', 'obsidian', 'stone-miner', 'trader', 'pearl-loader', 'mapartist', 'server', 'players', 'area-explorer', 'settings', 'notifications', 'child-ai', 'admin']);

const NAVIGATION_INSERT_AFTER = Object.freeze({ 'stone-miner': 'obsidian', trader: 'stone-miner', 'pearl-loader': 'trader', mapartist: 'pearl-loader' });

function normalizeNavigationPreferences(input = {}) {
  const rawVisibility = input.visibility && typeof input.visibility === 'object' && !Array.isArray(input.visibility) ? input.visibility : {};
  const visibility = {};
  for (const section of NAVIGATION_SECTION_ORDER) {
    if (section !== 'settings' && typeof rawVisibility[section] === 'boolean') visibility[section] = rawVisibility[section];
  }
  const requestedOrder = Array.isArray(input.order) ? input.order.map(String) : [];
  const order = requestedOrder.filter((section, index) => NAVIGATION_SECTION_ORDER.includes(section) && requestedOrder.indexOf(section) === index);
  for (const section of NAVIGATION_SECTION_ORDER) {
    if (order.includes(section)) continue;
    // A section added later goes next to its neighbour in a saved order
    const after = NAVIGATION_INSERT_AFTER[section];
    if (after && order.includes(after)) order.splice(order.indexOf(after) + 1, 0, section);
    else if (section === 'overview') order.unshift(section);
    else order.push(section);
  }
  return { visibility, order };
}

async function getNavigationPreferences(currentUser) {
  const result = await pool.query('SELECT visibility,section_order,updated_at FROM site_navigation_preferences WHERE user_id=$1', [currentUser.id]);
  const row = result.rows[0];
  const preferences = normalizeNavigationPreferences({ visibility: row?.visibility, order: row?.section_order });
  return { ...preferences, exists: Boolean(row), updatedAt: row?.updated_at || null };
}

async function getAccountTimezone(userId) {
  const result = await pool.query('SELECT account_timezone FROM site_navigation_preferences WHERE user_id=$1', [userId]);
  return result.rows[0]?.account_timezone || 'Europe/Vilnius';
}

async function getAccountSettings(currentUser) {
  return { timezone: await getAccountTimezone(currentUser.id) };
}

async function updateAccountSettings(currentUser, body) {
  const timezone = String(body.timezone || '').trim().slice(0, 64);
  try { new Intl.DateTimeFormat('en', { timeZone: timezone }).format(); }
  catch { throw Object.assign(new Error('Invalid timezone.'), { statusCode: 400 }); }
  await pool.query(`INSERT INTO site_navigation_preferences(user_id,account_timezone,updated_at)
    VALUES($1,$2,NOW()) ON CONFLICT(user_id) DO UPDATE SET account_timezone=EXCLUDED.account_timezone,updated_at=NOW()`,
  [currentUser.id, timezone]);
  if (currentUser.role === 'admin') {
    await pool.query(`INSERT INTO obsidian_farm_analytics_settings(id,timezone,updated_at) VALUES(1,$1,NOW())
      ON CONFLICT(id) DO UPDATE SET timezone=EXCLUDED.timezone,updated_at=NOW()`, [timezone]);
  }
  await recordSystemLog({ level: 'audit', category: 'user_settings', actor: currentUser.username,
    message: 'Updated account timezone.', details: { timezone } });
  sseHub.publish('account_settings_updated', { timezone }, { usernames: [currentUser.username] });
  return { timezone };
}

async function updateNavigationPreferences(currentUser, body) {
  const preferences = normalizeNavigationPreferences(body);
  const result = await pool.query(`INSERT INTO site_navigation_preferences(user_id,visibility,section_order,updated_at)
    VALUES($1,$2::jsonb,$3::text[],NOW()) ON CONFLICT(user_id) DO UPDATE SET
    visibility=EXCLUDED.visibility,section_order=EXCLUDED.section_order,updated_at=NOW() RETURNING updated_at`,
  [currentUser.id, JSON.stringify(preferences.visibility), preferences.order]);
  await recordSystemLog({
    level: 'audit', category: 'user_settings', actor: currentUser.username,
    message: 'Updated navigation preferences.', details: { visibleSections: preferences.visibility, sectionOrder: preferences.order }
  });
  sseHub.publish('navigation_settings_updated', { updatedAt: result.rows[0]?.updated_at || null }, { usernames: [currentUser.username] });
  return { ...preferences, exists: true, updatedAt: result.rows[0]?.updated_at || null };
}

async function createPushSubscription(currentUser, body) {
  const id = await webPushService.subscribe(currentUser.id, body);
  await recordSystemLog({
    level: 'audit', category: 'push_settings', actor: currentUser.username,
    message: 'Enabled browser push notifications.', details: { subscriptionId: id, deviceName: String(body.deviceName || 'Browser').slice(0, 80) }
  });
  return { ...await getPushSettings(currentUser), currentSubscriptionId: id };
}

async function updatePushSubscription(currentUser, id, body) {
  await webPushService.update(currentUser.id, id, body);
  await recordSystemLog({
    level: 'audit', category: 'push_settings', actor: currentUser.username,
    message: 'Updated browser push notification settings.', details: { subscriptionId: String(id), enabled: body.enabled !== false }
  });
  return getPushSettings(currentUser);
}

async function deletePushSubscription(currentUser, id) {
  await webPushService.remove(currentUser.id, id);
  await recordSystemLog({
    level: 'audit', category: 'push_settings', actor: currentUser.username,
    message: 'Removed a browser push device.', details: { subscriptionId: String(id) }
  });
  return getPushSettings(currentUser);
}

async function sendTestPush(currentUser, id, testType = 'generic') {
  const result = await webPushService.sendTest(currentUser.id, id, testType);
  await recordSystemLog({
    level: 'audit', category: 'push_settings', actor: currentUser.username,
    message: result.removed ? 'Test push removed an invalid device.' : 'Sent a test browser push.',
    details: { subscriptionId: String(id), testType: String(testType), sent: Boolean(result.sent), removed: Boolean(result.removed) }
  });
  return result;
}

async function getNotificationRules(currentUser) {
  assertAdminUser(currentUser);
  const result = await pool.query(`
    SELECT event_type, enabled, severity, threshold, cooldown_seconds, delivery_channels,
           last_triggered_at, updated_at FROM notification_rules ORDER BY event_type
  `);
  await pool.query(`CREATE TABLE IF NOT EXISTS bot_tps_samples (
    id BIGSERIAL PRIMARY KEY,sampled_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),tps NUMERIC(5,2) NOT NULL CHECK(tps>=0))`);
  await pool.query(`CREATE INDEX IF NOT EXISTS bot_tps_samples_sampled_at_idx ON bot_tps_samples(sampled_at DESC)`);
  await pool.query(`CREATE TABLE IF NOT EXISTS nearby_player_sightings (
    username VARCHAR(255) PRIMARY KEY,last_seen TIMESTAMPTZ NOT NULL DEFAULT NOW(),distance INTEGER NOT NULL CHECK(distance>=0))`);
  await pool.query(`CREATE INDEX IF NOT EXISTS nearby_player_sightings_last_seen_idx ON nearby_player_sightings(last_seen DESC)`);
  return { rules: result.rows.map(row => ({
    eventType: row.event_type, enabled: row.enabled, severity: row.severity,
    threshold: row.threshold, cooldownSeconds: row.cooldown_seconds,
    deliveryChannels: row.delivery_channels, lastTriggeredAt: row.last_triggered_at,
    updatedAt: row.updated_at
  })) };
}

async function updateNotificationRule(currentUser, body) {
  assertAdminUser(currentUser);
  const eventType = String(body.eventType || '').trim();
  const severity = String(body.severity || '').trim();
  const cooldownSeconds = Number(body.cooldownSeconds);
  const channels = Array.isArray(body.deliveryChannels) ? [...new Set(body.deliveryChannels.map(String))] : [];
  if (!eventType || !['info', 'warning', 'critical'].includes(severity) ||
      !Number.isInteger(cooldownSeconds) || cooldownSeconds < 0 ||
      channels.length === 0 || channels.some(channel => !['discord', 'site', 'system_log'].includes(channel))) {
    const err = new Error('Invalid notification rule.'); err.statusCode = 400; throw err;
  }
  const threshold = body.threshold && typeof body.threshold === 'object' ? body.threshold : null;
  const updated = await pool.query(`
    UPDATE notification_rules SET enabled=$2, severity=$3, threshold=$4,
      cooldown_seconds=$5, delivery_channels=$6, updated_at=NOW()
    WHERE event_type=$1 RETURNING event_type
  `, [eventType, Boolean(body.enabled), severity, threshold, cooldownSeconds, channels]);
  if (!updated.rowCount) { const err = new Error('Notification rule not found.'); err.statusCode = 404; throw err; }
  await recordSystemLog({
    level: 'audit', category: 'notification_rules', actor: currentUser.username,
    message: `Updated notification rule ${eventType}.`,
    details: { eventType, enabled: Boolean(body.enabled), severity, threshold, cooldownSeconds, deliveryChannels: channels }
  });
  if (['low_pickaxe_durability', 'no_pickaxes', 'low_food', 'farm_stalled', 'low_tps'].includes(eventType)) {
    await pool.query(`INSERT INTO obsidian_farm_annotations(event_type,title,details) VALUES('settings_changed',$1,$2::jsonb)`, [
      `Notification rule changed: ${eventType}`,
      JSON.stringify({ actor: currentUser.username, enabled: Boolean(body.enabled), severity, threshold, cooldownSeconds })
    ]);
  }
  return getNotificationRules(currentUser);
}

function getAreaExplorerService() {
  if (!areaExplorerService) {
    areaExplorerService = createAreaExplorerService({
      pool, hashToken, readJsonBody, sendJson, sendError, enforceRateLimit, recordSystemLog,
      publish: (type, payload) => sseHub.publish(type, payload)
    });
  }
  return areaExplorerService;
}

function getBotHandoffService() {
  if (!botHandoffService) {
    botHandoffService = createBotHandoffService({
      pool, readJsonBody, sendJson, sendError, enforceRateLimit, recordSystemLog,
      authenticate: req => getAreaExplorerService().authenticate(req),
      setAccountEnabled: async (accountId, enabled) => {
        const registry = await getAccountRegistry();
        if (!registry.get(accountId)) await registry.load();
        await registry.update(accountId, { enabled });
      },
      queueAccountCommand: (accountId, commandType) =>
        queueBotCommand({ username: 'OnFocus' }, commandType, { accountId }, { source: 'mod', accountId })
    });
  }
  return botHandoffService;
}

// Bots whose players stopped checking in from the mod come back online
function startBotHandoffExpiry() {
  if (!pool || botHandoffTimer) return;
  const run = () => getBotHandoffService().expireStale()
    .catch(err => console.error('[BotHandoff] Expiry failed:', err.message));
  run();
  botHandoffTimer = setInterval(run, HANDOFF_SWEEP_MS);
  botHandoffTimer.unref?.();
}

function getXaeroRegionMapService() {
  if (!xaeroRegionMapService) {
    xaeroRegionMapService = createXaeroRegionMapService({
      pool, sendJson, sendError, enforceRateLimit, recordSystemLog,
      authenticate: req => getAreaExplorerService().authenticate(req),
      publish: (type, payload) => sseHub.publish(type, payload)
    });
  }
  return xaeroRegionMapService;
}

function getXaeroFilesService() {
  xaeroFilesService ||= createXaeroFilesService({
    pool, sendJson, sendError, enforceRateLimit,
    authenticate: req => getAreaExplorerService().authenticate(req)
  });
  return xaeroFilesService;
}

/** The bots that can fly over an area: the Area Explorers, and the main one. */
const canExplore = account => Boolean(account && (account.role === 'area_explorer' || account.isDefault));

function getVandoraService() {
  vandoraService ||= createVandoraService({
    pool, sendJson, sendJsonCompressed, recordSystemLog,
    readBody: request => readJsonBody(request),
    accounts: async () => {
      const registry = await getAccountRegistry();
      if (!registry.list().length) await registry.load();
      return registry.list().filter(canExplore).sort((a, b) => Number(b.role === 'area_explorer') - Number(a.role === 'area_explorer'));
    }
  });
  return vandoraService;
}

async function handleApi(req, res, url) {
  let currentUser = null;
  try {
    if (url.pathname === '/api/health') {
      sendJson(res, 200, { ok: true, database: Boolean(pool) });
      return;
    }
    if (url.pathname === '/api/minecraft-avatar' && req.method === 'GET') {
      await sendMinecraftAvatar(res,url);
      return;
    }
    const minecraftIconRoute = url.pathname.match(/^\/api\/minecraft-icon\/(mob|item)\/([^/]+)\.png$/);
    if (minecraftIconRoute && ['GET', 'HEAD'].includes(req.method)) {
      if (!enforceRateLimit(req, res, 'minecraft_icon', '', { limit: 600, windowMs: 60_000 })) return;
      let iconId;
      try { iconId = decodeURIComponent(minecraftIconRoute[2]); }
      catch { sendError(res, 400, 'Invalid Minecraft icon identifier.'); return; }
      try {
        await sendMinecraftIcon(req, res, minecraftIconRoute[1], iconId);
      } catch (err) {
        // An item with no picture: the page shows a fallback - nothing for the system log
        if (Number(err.statusCode) !== 404) throw err;
        if (!res.headersSent) sendError(res, 404, err.message);
      }
      return;
    }
    if (url.pathname.startsWith('/api/auth/')) {
      if (await handleAuth(req, res, url)) return;
      sendError(res, 404, 'Auth route not found.');
      return;
    }

    if (url.pathname.startsWith('/api/public/')) {
      if (req.method !== 'GET') { sendError(res, 405, 'Method not allowed.'); return; }
      if (!enforceRateLimit(req, res, 'public_player', '', { limit: 120, windowMs: 60_000 })) return;
      if (url.pathname === '/api/public/player-search') {
        const query = String(url.searchParams.get('query') || url.searchParams.get('q') || '').trim();
        if (!query) { sendJson(res, 200, { players: [] }); return; }
        if (!/^[A-Za-z0-9_]{1,16}$/.test(query)) { sendError(res, 400, 'Invalid player name.'); return; }
        const searchUrl = new URL(url);
        searchUrl.searchParams.set('query', query);
        const result = await searchSeenPlayers(searchUrl);
        sendJson(res, 200, { players: result.players.map(player => ({
          username: player.username,
          uuid: player.uuid,
          isOnline: player.isOnline,
          onlineSince: player.onlineSince,
          lastSeen: player.lastSeen
        })) });
        return;
      }
      const username = String(url.searchParams.get('username') || url.searchParams.get('player') || '');
      if (!/^[A-Za-z0-9_]{1,16}$/.test(username)) { sendError(res, 400, 'Invalid player name.'); return; }
      if (url.pathname === '/api/public/player') {
        sendJson(res, 200, await getPlayerProfile(url, { publicOnly: true, timeZone: url.searchParams.get('timeZone') || 'UTC' }));
      } else if (url.pathname === '/api/public/player-skins') {
        sendJson(res, 200, await getPlayerSkins(url));
      } else if (url.pathname === '/api/public/player-signs') {
        assertDatabase();
        // Anyone may read the text, but where a sign stands is for signed-in users only: it gives bases away
        const result = await getAreaExplorerService().getPlayerSigns(url);
        if (Array.isArray(result.signs)) result.signs = result.signs.map(({ x, y, z, favorite, ...sign }) => sign);
        sendJson(res, 200, result);
      } else {
        sendError(res, 404, 'API route not found.');
      }
      return;
    }
    // Skin/cape textures are public assets; all control routes below still require a session.
    const publicTexture = url.pathname.match(/^\/api\/minecraft-(skin|cape)\/([A-Za-z0-9_-]{1,128})\.png$/);
    if (publicTexture && ['GET', 'HEAD'].includes(req.method)) {
      if (!enforceRateLimit(req, res, 'public_texture', '', { limit: 300, windowMs: 60_000 })) return;
      if (publicTexture[1] === 'skin') await sendMinecraftSkin(req, res, publicTexture[2]);
      else await sendMinecraftCape(req, res, publicTexture[2]);
      return;
    }

    currentUser = await getCurrentUser(req);
    if (!currentUser) {
      sendError(res, 401, 'Login required.');
      return;
    }
    if (url.pathname === '/api/player-skins' && req.method === 'GET') {
      if (!enforceRateLimit(req, res, 'player_skins', currentUser.username, { limit: 60, windowMs: 60_000 })) return;
      sendJson(res, 200, await getPlayerSkins(url));
      return;
    }
    const isAdminMutation = MUTATING_METHODS.has(req.method) && (url.pathname.startsWith('/api/admin/') || url.pathname === '/api/obsidian' || url.pathname.startsWith('/api/notifications/'));
    if (isAdminMutation && !enforceRateLimit(req, res, 'admin', currentUser.username, { limit: 60, windowMs: 60_000 })) return;
    if (url.pathname.startsWith('/api/admin/') && !MUTATING_METHODS.has(req.method)
        && !enforceRateLimit(req, res, 'admin_read', adminReadRateLimitSubject(currentUser.username, url.pathname), { limit: 180, windowMs: 60_000 })) return;
    if (url.pathname === '/api/chat/send' && !enforceRateLimit(req, res, 'chat_send', currentUser.username, { limit: 15, windowMs: 60_000 })) return;
    if (url.pathname === '/api/whisper/send' && !enforceRateLimit(req, res, 'whisper_send', currentUser.username, { limit: 20, windowMs: 60_000 })) return;
    if (url.pathname === '/api/whisper/claim' && !enforceRateLimit(req, res, 'whisper_claim', currentUser.username, { limit: 30, windowMs: 60_000 })) return;
    if (MUTATING_METHODS.has(req.method) && url.pathname.startsWith('/api/push/') &&
        !enforceRateLimit(req, res, 'push_settings', currentUser.username, { limit: 20, windowMs: 60_000 })) return;
    if (url.pathname === '/api/push/test' && req.method === 'POST' &&
        !enforceRateLimit(req, res, 'push_test', currentUser.username, { limit: 10, windowMs: 10 * 60_000 })) return;
    if (url.pathname === '/api/settings/navigation' && req.method === 'PUT' &&
        !enforceRateLimit(req, res, 'navigation_settings', currentUser.username, { limit: 60, windowMs: 60_000 })) return;

    if (url.pathname.startsWith('/api/area-explorer/') || url.pathname.startsWith('/api/admin/area-explorer/')) {
      if (!pool) { sendError(res, 503, 'Area Explorer needs the database.'); return; }
      if (await getXaeroRegionMapService().handleRequest(req, res, url)) return;
      const response = await getAreaExplorerService().handleApi(req, currentUser, url, { assertAdmin: assertAdminUser, readBody: request => readJsonBody(request) });
      // Gzipped when big: the map's points run to megabytes as the finds pile up
      if (response) { await sendJsonCompressed(req, res, response.statusCode, response.payload); return; }
      sendError(res, 404, 'Area Explorer route not found.');
      return;
    }
    if (url.pathname === '/api/vandora' || url.pathname.startsWith('/api/vandora/')) {
      assertAdminUser(currentUser);
      if (!pool) { sendError(res, 503, 'Vandora needs the database.'); return; }
      if (await getVandoraService().handleRequest(req, res, currentUser, url)) return;
      sendError(res, 404, 'Vandora route not found.');
      return;
    }
    if (url.pathname === '/api/admin/users') {
      if (req.method === 'GET') {
        sendJson(res, 200, await getAdminUsers(currentUser));
        return;
      }
      if (req.method === 'POST') {
        sendJson(res, 200, await updateAdminUser(currentUser, await readJsonBody(req)));
        return;
      }
    }
    if (url.pathname === '/api/accounts' || url.pathname.startsWith('/api/accounts/')) {
      const response = await handleAccountsApi(req, currentUser, url);
      sendJson(res, response.statusCode, response.payload);
      return;
    }
    if (url.pathname === '/api/overview' && req.method === 'GET') {
      sendJson(res, 200, await getOverview(currentUser));
      return;
    }
    if (url.pathname === '/api/pearl-loader' && req.method === 'GET') {
      sendJson(res, 200, await getPearlLoaderState(currentUser));
      return;
    }
    if (url.pathname === '/api/admin/control-state' && req.method === 'GET') {
      sendJson(res, 200, await getAdminControlState(currentUser, url));
      return;
    }
    if (url.pathname === '/api/admin/system-logs' && req.method === 'GET') {
      sendJson(res, 200, await getAdminSystemLogs(currentUser, url));
      return;
    }
    const obsidianDebugLogMatch = url.pathname.match(/^\/api\/admin\/system-logs\/(\d+)\/obsidian-debug-log$/);
    if (obsidianDebugLogMatch && req.method === 'GET') {
      await sendObsidianDebugLogForSystemEntry(currentUser, res, obsidianDebugLogMatch[1]);
      return;
    }
    if (url.pathname === '/api/admin/notification-rules' && req.method === 'GET') {
      sendJson(res, 200, await getNotificationRules(currentUser)); return;
    }
    if (url.pathname === '/api/admin/notification-rules' && req.method === 'PUT') {
      sendJson(res, 200, await updateNotificationRule(currentUser, await readJsonBody(req))); return;
    }
    if (url.pathname === '/api/admin/growing-child' && req.method === 'GET') {
      await primaryOnlyAccountId(currentUser, url, 'growingChild');
      sendJson(res, 200, await getGrowingChildAdmin(currentUser)); return;
    }
    if (url.pathname === '/api/admin/growing-child' && req.method === 'POST') {
      const body = await readJsonBody(req, 32 * 1024 * 1024);
      sendJson(res, 202, await queueAdminBotCommand(currentUser, { commandType: body.commandType, payload: body.payload || {}, accountId:body.accountId })); return;
    }
    if (url.pathname.startsWith('/api/admin/bot-command/') && req.method === 'GET') {
      sendJson(res, 200, await getAdminBotCommandResult(currentUser, url.pathname.split('/').pop())); return;
    }
    if (url.pathname === '/api/admin/bot-command' && req.method === 'POST') {
      sendJson(res, 202, await queueAdminBotCommand(currentUser, await readJsonBody(req)));
      return;
    }
    if (url.pathname === '/api/admin/playtime' && req.method === 'POST') {
      sendJson(res, 200, await setAdminPlaytime(currentUser, await readJsonBody(req)));
      return;
    }
    if (url.pathname === '/api/admin/registration-date' && req.method === 'POST') {
      sendJson(res, 200, await setAdminRegistrationDate(currentUser, await readJsonBody(req)));
      return;
    }

    if (url.pathname === '/api/summary') {
      sendJson(res, 200, await getSummary());
      return;
    }
    if (url.pathname === '/api/timezones' && req.method === 'GET') {
      sendJson(res, 200, { timezones: SUPPORTED_TIMEZONES });
      return;
    }
    if (url.pathname === '/api/settings/account' && req.method === 'GET') {
      sendJson(res, 200, await getAccountSettings(currentUser));
      return;
    }
    if (url.pathname === '/api/settings/account' && req.method === 'PUT') {
      if (!enforceRateLimit(req, res, 'account_settings', currentUser.username, { limit: 30, windowMs: 60_000 })) return;
      sendJson(res, 200, await updateAccountSettings(currentUser, await readJsonBody(req, 16 * 1024)));
      return;
    }
    if (url.pathname === '/api/settings/password' && req.method === 'PUT') {
      if (!enforceRateLimit(req, res, 'password_change', currentUser.username, { limit: 5, windowMs: 15 * 60_000 })) return;
      const currentSessionHash = hashToken(parseCookies(req)[SESSION_COOKIE] || '');
      const result = await changeSitePassword(currentUser, currentSessionHash, await readJsonBody(req, 16 * 1024));
      await recordSystemLog({
        level: 'audit',
        category: 'security',
        actor: currentUser.username,
        message: 'Changed account password.',
        details: { signedOutSessions: result.signedOutSessions }
      });
      sendJson(res, 200, result);
      return;
    }
    if (url.pathname === '/api/notifications' && req.method === 'GET') {
      sendJson(res, 200, await getNotifications(currentUser, url)); return;
    }
    if (url.pathname === '/api/notifications/read' && req.method === 'POST') {
      sendJson(res, 200, await markNotificationsRead(currentUser, await readJsonBody(req))); return;
    }
    if (url.pathname === '/api/notifications/resolve' && req.method === 'POST') {
      sendJson(res, 200, await resolveNotifications(currentUser, await readJsonBody(req))); return;
    }
    if (url.pathname === '/api/push/settings' && req.method === 'GET') {
      sendJson(res, 200, await getPushSettings(currentUser)); return;
    }
    if (url.pathname === '/api/settings/navigation' && req.method === 'GET') {
      sendJson(res, 200, await getNavigationPreferences(currentUser)); return;
    }
    if (url.pathname === '/api/settings/navigation' && req.method === 'PUT') {
      sendJson(res, 200, await updateNavigationPreferences(currentUser, await readJsonBody(req, 16 * 1024))); return;
    }
    if (url.pathname === '/api/push/subscriptions' && req.method === 'POST') {
      sendJson(res, 201, await createPushSubscription(currentUser, await readJsonBody(req, 64 * 1024))); return;
    }
    const pushSubscriptionMatch = url.pathname.match(/^\/api\/push\/subscriptions\/(\d+)$/);
    if (pushSubscriptionMatch && req.method === 'PUT') {
      sendJson(res, 200, await updatePushSubscription(currentUser, pushSubscriptionMatch[1], await readJsonBody(req))); return;
    }
    if (pushSubscriptionMatch && req.method === 'DELETE') {
      sendJson(res, 200, await deletePushSubscription(currentUser, pushSubscriptionMatch[1])); return;
    }
    if (url.pathname === '/api/push/test' && req.method === 'POST') {
      const body = await readJsonBody(req);
      sendJson(res, 200, await sendTestPush(currentUser, String(body.subscriptionId || ''), String(body.testType || 'generic'))); return;
    }
    if (url.pathname === '/api/admin/players' && req.method === 'GET') {
      sendJson(res, 200, await getAdminPlayers(currentUser, url));
      return;
    }
    if (url.pathname === '/api/admin/player-info-collection' && req.method === 'GET') {
      assertAdminUser(currentUser);
      sendJson(res, 200, await getCachedPlayerInfoCollectionProgress());
      return;
    }
    if (url.pathname === '/api/admin/players/tags' && req.method === 'POST') {
      sendJson(res, 200, await tagAdminPlayers(currentUser, await readJsonBody(req)));
      return;
    }
    const adminPlayerRoute = url.pathname.match(/^\/api\/admin\/players\/([^/]+)$/);
    if (adminPlayerRoute && ['PATCH', 'DELETE'].includes(req.method)) {
      let identifier;
      try { identifier = decodeURIComponent(adminPlayerRoute[1]); }
      catch { sendError(res, 404, 'Player not found.'); return; }
      const result = req.method === 'PATCH'
        ? await patchAdminPlayer(currentUser, identifier, await readJsonBody(req))
        : await deleteAdminPlayer(currentUser, identifier);
      invalidatePlayerInfoCollectionCache();
      sendJson(res, 200, result);
      return;
    }
    if (url.pathname === '/api/players') {
      sendJson(res, 200, await getPlayers());
      return;
    }
    if (url.pathname === '/api/chat') {
      sendJson(res, 200, await getChat(url));
      return;
    }
    if (url.pathname === '/api/chat/version' && req.method === 'GET') {
      const result = await pool.query('SELECT COALESCE(MAX(id),0)::text AS latest_id FROM game_chat_messages WHERE is_visible = TRUE');
      sendJson(res, 200, { latestId: result.rows[0]?.latest_id || '0' });
      return;
    }
    if (url.pathname === '/api/chat/send' && req.method === 'POST') {
      sendJson(res, 202, await queueSiteChatMessage(currentUser, await readJsonBody(req)));
      return;
    }
    if (url.pathname === '/api/item-icons') {
      sendJson(res, 200, await getItemIcons());
      return;
    }
    if (url.pathname === '/api/whisper/online' && req.method === 'GET') {
      sendJson(res, 200, await getWhisperOnlinePlayers(currentUser, url));
      return;
    }
    if (url.pathname === '/api/whisper/dialog' && req.method === 'GET') {
      sendJson(res, 200, await getWhisperDialog(currentUser, url));
      return;
    }
    if (url.pathname === '/api/whisper/dialog/delete' && req.method === 'POST') {
      sendJson(res, 200, await deleteWhisperDialog(currentUser, await readJsonBody(req)));
      return;
    }
    if (url.pathname === '/api/whisper/notifications' && req.method === 'GET') {
      sendJson(res, 200, await getWhisperNotifications(currentUser, url));
      return;
    }
    if (url.pathname === '/api/whisper/read' && req.method === 'POST') {
      sendJson(res, 200, await markWhisperRead(currentUser, await readJsonBody(req)));
      return;
    }
    if (url.pathname === '/api/whisper/claim' && req.method === 'POST') {
      sendJson(res, 202, await queueSiteWhisperClaim(currentUser, await readJsonBody(req)));
      return;
    }
    if (url.pathname === '/api/whisper/send' && req.method === 'POST') {
      sendJson(res, 202, await queueSiteWhisperMessage(currentUser, await readJsonBody(req)));
      return;
    }
    if (url.pathname === '/api/bot-stats') {
      const scoped = await scopedAccountRuntime(url,currentUser);
      if (scoped) { sendJson(res,200,{bot:scoped.bot,observedAt:scoped.observedAt}); return; }
      sendJson(res, 200, await getBotStats());
      return;
    }
    if (url.pathname === '/api/live-dashboard') {
      const scoped = await scopedAccountRuntime(url,currentUser);
      if (scoped) {
        const supplyResult = await pool.query(`
          SELECT supplies,observed_at,updated_at
          FROM obsidian_account_farm_supply_snapshot
          WHERE account_id=$1::uuid
        `, [scoped.account.id]);
        sendJson(res,200,{
          bot:scoped.bot,
          observedAt:scoped.observedAt,
          supplies:normalizeSupplySnapshot(supplyResult.rows[0]),
          nearby:scoped.bot.nearbyPlayers || []
        });
        return;
      }
      sendJson(res, 200, await getLiveDashboardStats());
      return;
    }
    if (url.pathname === '/api/kill-aura' && req.method === 'GET') {
      sendJson(res, 200, await getKillAuraStats(currentUser, url));
      return;
    }
    if (url.pathname === '/api/trader' && req.method === 'GET') {
      sendJson(res, 200, await getTraderState(currentUser, url));
      return;
    }
    if (url.pathname === '/api/mapartist' && req.method === 'GET') {
      sendJson(res, 200, await getMapartistState(currentUser, url));
      return;
    }
    if (url.pathname === '/api/mapartist/archive' && req.method === 'GET') {
      sendJson(res, 200, await getMapartArchive(currentUser, url));
      return;
    }
    const mapartPicture = /^\/api\/mapartist\/(archive|queue)\/(\d{1,18})\.png$/.exec(url.pathname);
    if (mapartPicture && req.method === 'GET') {
      await sendMapartPicture(res, currentUser, mapartPicture[2], { queued: mapartPicture[1] === 'queue' });
      return;
    }
    const mapartAction = /^\/api\/mapartist\/archive\/(\d{1,18})(?:\/(schematic|build|queue))?$/.exec(url.pathname);
    if (mapartAction) {
      sendJson(res, 200, await manageArchivedMapart(currentUser, req, url, mapartAction[1], mapartAction[2]));
      return;
    }
    const queuedMapart = /^\/api\/mapartist\/queue\/(\d{1,18})(?:\/(move))?$/.exec(url.pathname);
    if (queuedMapart) {
      sendJson(res, 200, await manageQueuedMapart(currentUser, req, url, queuedMapart[1], queuedMapart[2]));
      return;
    }
    if (url.pathname === '/api/mapartist/queue' && req.method === 'POST') {
      assertBotOperator(currentUser);
      sendJson(res, 200, await uploadMapartistSchematic(currentUser, await readJsonBody(req, 16 * 1024 * 1024), { queue: true }));
      return;
    }
    if (url.pathname === '/api/mapartist/schematic' && req.method === 'POST') {
      assertBotOperator(currentUser);
      sendJson(res, 200, await uploadMapartistSchematic(currentUser, await readJsonBody(req, 16 * 1024 * 1024)));
      return;
    }
    if (url.pathname === '/api/stone-miner' && req.method === 'GET') {
      sendJson(res, 200, await getStoneMinerStats(currentUser, url));
      return;
    }
    if (url.pathname === '/api/obsidian/live' && req.method === 'GET') {
      sendJson(res, 200, await getLiveObsidianStats(currentUser, url));
      return;
    }
    if (url.pathname === '/api/obsidian') {
      const scoped = req.method === 'GET' ? await scopedAccountRuntime(url,currentUser) : null;
      if (req.method === 'GET') {
        const requestedScope = String(url.searchParams.get('scope') || 'personal').toLowerCase();
        if (!['personal','all'].includes(requestedScope)) throw Object.assign(new Error('Invalid Obsidian statistics scope.'), { statusCode:400 });
        if (requestedScope === 'all') {
          assertBotOperator(currentUser);
          if (scoped) throw Object.assign(new Error('All-bot statistics are available from the primary account only.'), { statusCode:400 });
        }
        const localFarm = scoped?.bot?.modules?.obsidianFarm || scoped?.bot?.obsidian || null;
        sendJson(res, 200, await getObsidianStats(currentUser, {
          scope: requestedScope,
          accountId: scoped?.account?.id || DEFAULT_MINECRAFT_ACCOUNT_ID,
          runtimeFarm: localFarm
        }));
      }
      else if (req.method === 'POST') sendJson(res, 200, await updateObsidianAnalytics(currentUser, await readJsonBody(req)));
      else sendError(res, 405, 'Method not allowed.');
      return;
    }
    if (url.pathname === '/api/obsidian/export.csv' && req.method === 'GET') {
      await exportObsidianCsv(res, url);
      return;
    }
    if (url.pathname === '/api/server-stats') {
      const scoped = await scopedAccountRuntime(url,currentUser);
      if (scoped) { sendJson(res,200,{nearby:scoped.bot.nearbyPlayers || [],tps:{latest:null,latestAt:scoped.observedAt,min24h:null,max24h:null},hourlyTps:[]}); return; }
      sendJson(res, 200, await getServerStats());
      return;
    }
    if (url.pathname === '/api/player-stats') {
      const scoped = await scopedAccountRuntime(url,currentUser);
      if (scoped) {
        sendJson(res, 200, { players:{online:0,total:0,seenToday:0,seenWeek:0,seenMonth:0,seenPreviousDay:0,seenPreviousWeek:0,seenPreviousMonth:0},playtimeLeaderboards:{global:[],whitelisted:[]},playtimeLeaderboard:[],milestones:[],newPlayers:[],newPlayersPage:{limit:NEW_PLAYERS_PAGE_LIMIT,offset:0,nextOffset:0,hasMore:false} });
        return;
      }
      const [playerStats, botAccounts] = await Promise.all([
        getCachedPlayerStats({ force: url.searchParams.get('fresh') === '1' }),
        accountPayloads().catch(() => [])
      ]);
      sendJson(res, 200, withBotPresence(playerStats, botAccounts));
      return;
    }
    if (url.pathname === '/api/new-players' && req.method === 'GET') {
      const scoped = await scopedAccountRuntime(url,currentUser);
      if (scoped) {
        sendJson(res, 200, { players: [], limit: NEW_PLAYERS_PAGE_LIMIT, offset: 0, nextOffset: 0, hasMore: false });
        return;
      }
      sendJson(res, 200, await getNewPlayersPage(url));
      return;
    }
    if (url.pathname === '/api/seen-search') {
      sendJson(res, 200, await searchSeenPlayers(url));
      return;
    }
    if (url.pathname === '/api/player') {
      sendJson(res, 200, await getPlayerProfile(url, {
        includeAdminFields: currentUser.role === 'admin',
        timeZone: await getAccountTimezone(currentUser.id)
      }));
      return;
    }
    sendError(res, 404, 'API route not found.');
  } catch (err) {
    await recordSystemLog({
      level: 'error',
      category: [401, 403].includes(Number(err.statusCode)) ? 'security' : 'api',
      actor: currentUser?.username,
      message: `${req.method} ${url.pathname}: ${err.message || 'Internal server error.'}`,
      details: { statusCode: err.statusCode || 500 }
    });
    const safe = publicError(err);
    sendError(res, safe.statusCode, safe.message);
  }
}

function serveStatic(req, res) {
  if (!['GET', 'HEAD'].includes(req.method)) { sendError(res, 405, 'Method not allowed.'); return; }
  const staticUrl = /^\/request\/?(?:\?|$)/.test(String(req.url || '')) ? '/request.html' : req.url;
  const resolved = resolveStaticPath(staticUrl, [
    { mount: '/items', root: ITEMS_DIR }, { mount: '/food', root: FOOD_DIR },
    { mount: '/logos', root: LOGOS_DIR },
    { mount: '/vendor/skinview3d', root: SKINVIEW3D_BUNDLES_DIR },
    { mount: '/', root: PUBLIC_DIR, index: 'index.html' }
  ]);
  if (!resolved) {
    recordStaticSecurityEvent(req, 'Blocked unsafe static file request.', 'invalid_static_path');
    sendError(res, 403, 'Forbidden.');
    return;
  }
  const filePath = resolved.candidate;
  fs.realpath(filePath, (realPathErr, realFilePath) => {
    if (!realPathErr) {
      const realRoot = fs.realpathSync(resolved.root);
      if (realFilePath !== realRoot && !realFilePath.startsWith(`${realRoot}${path.sep}`)) {
        recordStaticSecurityEvent(req, 'Blocked static symlink outside allowed directory.', 'static_symlink_escape');
        sendError(res, 403, 'Forbidden.');
        return;
      }
    }
    fs.readFile(realPathErr ? filePath : realFilePath, (err, data) => {
    if (err) {
      if (resolved.mount !== '/' || path.extname(filePath)) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      fs.readFile(path.join(PUBLIC_DIR, 'index.html'), (fallbackErr, fallback) => {
        if (fallbackErr) {
          res.writeHead(500);
          res.end('Site is not built.');
          return;
        }
        res.writeHead(200, { 'Content-Type': MIME_TYPES['.html'] });
        res.end(req.method === 'HEAD' ? undefined : fallback);
      });
      return;
    }

    const extension = path.extname(filePath).toLowerCase();
    const type = MIME_TYPES[extension] || 'application/octet-stream';
    const etag = `\"${data.length.toString(16)}-${Math.trunc((realPathErr ? fs.statSync(filePath) : fs.statSync(realFilePath)).mtimeMs).toString(16)}\"`;
    const cacheControl = extension === '.html'
      ? 'no-store'
      : path.basename(filePath) === 'sw.js'
        ? 'no-store'
        : 'public, max-age=3600, stale-while-revalidate=86400';
    const headers = { 'Content-Type': type, 'Cache-Control': cacheControl, ETag: etag };
    if (req.headers['if-none-match'] === etag) {
      res.writeHead(304, headers);
      res.end();
      return;
    }

    const compressible = data.length >= 1024 && new Set([
      '.html', '.css', '.js', '.json', '.webmanifest', '.svg', '.ttf', '.woff'
    ]).has(extension);
    const acceptedEncoding = String(req.headers['accept-encoding'] || '');
    let body = data;
    if (compressible && /\bbr\b/.test(acceptedEncoding)) {
      body = zlib.brotliCompressSync(data);
      headers['Content-Encoding'] = 'br';
      headers.Vary = 'Accept-Encoding';
    } else if (compressible && /\bgzip\b/.test(acceptedEncoding)) {
      body = zlib.gzipSync(data);
      headers['Content-Encoding'] = 'gzip';
      headers.Vary = 'Accept-Encoding';
    }
    headers['Content-Length'] = body.length;
    res.writeHead(200, headers);
    res.end(req.method === 'HEAD' ? undefined : body);
    });
  });
}

function escapeHtmlAttribute(value) {
  return String(value ?? '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// What Discord and other chats show for a /player/ link. Only facts already on
// the public page, and none that go stale at once (they keep a preview for hours).
async function playerPreviewTags(username, database = pool) {
  let player = null;
  if (database) {
    try {
      const result = await database.query(`
        SELECT activity.username, activity.registration_at,
               (SELECT SUM(playtime.total_seconds)::bigint FROM player_playtime playtime
                WHERE (activity.player_uuid IS NOT NULL AND playtime.player_uuid = activity.player_uuid)
                   OR (playtime.player_uuid IS NULL AND LOWER(playtime.username) = LOWER(activity.username))) AS total_seconds
        FROM player_activity activity
        WHERE LOWER(activity.username) = LOWER($1)
        ORDER BY COALESCE(activity.last_seen, activity.last_online) DESC NULLS LAST, activity.id DESC
        LIMIT 1
      `, [username]);
      player = result.rows[0] || null;
    } catch { /* The page still opens with the plain preview. */ }
  }
  const name = player?.username || username;
  const joined = player?.registration_at ? new Date(player.registration_at) : null;
  const facts = [
    toInt(player?.total_seconds) > 0 ? `Playtime: ${formatSeconds(toInt(player.total_seconds))}` : '',
    joined && !Number.isNaN(joined.getTime())
      ? `Joined: ${new Intl.DateTimeFormat('en-US', { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' }).format(joined)}`
      : ''
  ].filter(Boolean);
  const description = facts.join(' · ') || 'Minecraft player profile: sessions, activity, skins and chat.';
  let origin = 'https://bdiev.org';
  try {
    const configured = new URL(process.env.SITE_PUBLIC_URL || origin);
    if (['http:', 'https:'].includes(configured.protocol)) origin = configured.origin;
  } catch { /* The default origin is fine. */ }
  const tags = {
    'og:type': 'profile', 'og:site_name': 'WheatMagnateBot', 'og:title': name, 'og:description': description,
    'og:url': `${origin}/player/${encodeURIComponent(username)}`,
    'og:image': `${origin}/api/minecraft-avatar?username=${encodeURIComponent(name)}&size=128`
  };
  return [
    `<meta name="description" content="${escapeHtmlAttribute(description)}">`,
    '<meta name="twitter:card" content="summary">',
    ...Object.entries(tags).map(([property, content]) => `<meta property="${property}" content="${escapeHtmlAttribute(content)}">`)
  ].join('');
}

async function requestHandler(req, res) {
  for (const [name, value] of Object.entries(securityHeaders({ https: requestIsHttps(req, SITE_TRUST_PROXY) }))) res.setHeader(name, value);
  const effectiveHost = SITE_TRUST_PROXY ? String(req.headers['x-forwarded-host'] || '').split(',')[0].trim() || req.headers.host : req.headers.host;
  if (!validHost(effectiveHost)) {
    await recordSecurityEvent(req, 'Request rejected because Host is invalid.', { reason: 'invalid_host' });
    sendError(res, 400, 'Invalid Host header.');
    return;
  }
  let url;
  try { url = new URL(req.url, 'http://localhost'); } catch { sendError(res, 400, 'Invalid request URL.'); return; }
  // The mod sends finds with its own API token, not from a browser: no Origin, no session, no CSRF token
  if (url.pathname === '/api/area-explorer/ingest') {
    try {
      if (!pool) { sendError(res, 503, 'Area Explorer needs the database.'); return; }
      await getAreaExplorerService().handleIngest(req, res);
    } catch (err) {
      const safe = publicError(err);
      if (!res.headersSent) sendError(res, safe.statusCode, safe.message);
    }
    return;
  }
  if (['/api/area-explorer/mod/favorites', '/api/area-explorer/mod/favorites/visited', '/api/area-explorer/mod/base-number'].includes(url.pathname)) {
    try {
      if (!pool) { sendError(res, 503, 'Area Explorer needs the database.'); return; }
      const service = getAreaExplorerService();
      if (url.pathname.endsWith('/favorites')) await service.handleFavorites(req, res, url);
      else if (url.pathname.endsWith('/visited')) await service.handleVisitedFavorites(req, res);
      else await service.handleBaseNumber(req, res, url);
    } catch (err) {
      const safe = publicError(err);
      if (!res.headersSent) sendError(res, safe.statusCode, safe.message);
    }
    return;
  }
  // A person playing as one of the bots, from the mod: the same API token
  if (url.pathname === '/api/mod/bot-handoff') {
    try {
      if (!pool) { sendError(res, 503, 'Bot handoff needs the database.'); return; }
      await getBotHandoffService().handleRequest(req, res);
    } catch (err) {
      const safe = publicError(err);
      if (!res.headersSent) sendError(res, safe.statusCode, safe.message);
    }
    return;
  }
  // The mod's map regions: the same API token, no browser either
  if (url.pathname.startsWith('/api/area-explorer/mod/')) {
    try {
      if (!pool) { sendError(res, 503, 'Area Explorer needs the database.'); return; }
      if (await getXaeroFilesService().handleModRequest(req, res, url)) return;
      if (!await getXaeroRegionMapService().handleModRequest(req, res, url)) sendError(res, 404, 'Area Explorer route not found.');
    } catch (err) {
      const safe = publicError(err);
      if (!res.headersSent) sendError(res, safe.statusCode, safe.message);
    }
    return;
  }
  if (MUTATING_METHODS.has(req.method)) {
    const origin = validateOrigin(req, { trustProxy: SITE_TRUST_PROXY, allowedOrigins: SITE_ALLOWED_ORIGINS });
    if (!origin.ok) {
      await recordSecurityEvent(req, 'Cross-origin state-changing request rejected.', {
        reason: origin.reason,
        details: {
          requestOrigin: String(req.headers.origin || '').slice(0, 255),
          effectiveHost: String(effectiveHost || '').slice(0, 255),
          forwardedProto: SITE_TRUST_PROXY ? String(req.headers['x-forwarded-proto'] || '').slice(0, 32) : 'ignored'
        }
      });
      sendError(res, 403, 'Request origin is not allowed.');
      return;
    }
    const csrfExempt = ['/api/auth/login', '/api/auth/register', '/api/auth/bootstrap'].includes(url.pathname) || url.pathname.startsWith('/api/request/');
    if (url.pathname.startsWith('/api/') && !csrfExempt) {
      const session = await getCurrentSession(req);
      if (!session) { sendError(res, 401, 'Login required.'); return; }
      const supplied = String(req.headers['x-csrf-token'] || '');
      if (!verifyCsrfToken(supplied, session.csrfTokenHash)) {
        await recordSecurityEvent(req, 'Request rejected because CSRF token is missing or invalid.', { actor: session.user.username, reason: 'csrf' });
        sendError(res, 403, 'Invalid CSRF token.');
        return;
      }
    }
  }
  if (url.pathname.startsWith('/api/request/')) {
    if (!resourceRequestService) {
      resourceRequestService = createResourceRequestService({
        pool, hashToken, parseCookies, readJsonBody, sendJson, sendError,
        requestIsHttps, trustProxy: SITE_TRUST_PROXY, getCurrentSession,
        queueBotCommand, enforceRateLimit, recordSystemLog, getItemCatalog: getRequestItemCatalog,
        onRequestCreated: ({ request, requester }) => {
          sseHub.publish('resource_request_updated', {
            action: 'created', requestId: request.id, status: request.status
          }, { roles: ['admin'] });
          webPushService.deliver({
            id: `resource-request-${request.id}`,
            event_type: 'resource_request_created',
            severity: 'info',
            metadata: {
              requestId: request.id,
              minecraftUsername: request.minecraftUsername,
              resources: request.resources,
              requester: requester?.displayName || requester?.discordUsername || null
            }
          }).catch(error => console.error('[Resource Requests] Push delivery failed:', error.message));
        },
        onRequestUpdated: ({ request, previousStatus }) => {
          sseHub.publish('resource_request_updated', {
            action: 'updated', requestId: request.id, status: request.status, previousStatus
          }, { roles: ['admin'] });
        }
      });
    }
    await resourceRequestService.handle(req, res, url);
    return;
  }
  if (url.pathname === '/api/events' && req.method === 'GET') {
    handleSseRequest({ req, res, getCurrentUser, hub: sseHub }).catch(err => {
      const safe = publicError(err);
      if (!res.headersSent) sendError(res, safe.statusCode, safe.message);
      else if (!res.writableEnded) res.end();
    });
    return;
  }
  if (url.pathname.startsWith('/api/')) {
    await handleApi(req, res, url);
    return;
  }
  if (url.pathname.startsWith('/player/')) {
    const match = url.pathname.match(/^\/player\/([A-Za-z0-9_]{1,16})\/?$/);
    if (!match) { sendError(res, 404, 'Player not found.'); return; }
    if (!['GET', 'HEAD'].includes(req.method)) { sendError(res, 405, 'Method not allowed.'); return; }
    const username = match[1];
    const previewTags = await playerPreviewTags(username);
    const html = (await fs.promises.readFile(path.join(PUBLIC_DIR, 'index.html'), 'utf8'))
      .replace('<title>WheatMagnateBot</title>', () => `<title>${username} - WheatMagnateBot</title>${previewTags}`)
      .replace('<body>', `<body data-public-player="${username}">`)
      .replace('</head>', '<link rel="stylesheet" href="/public-player.css?v=13"></head>');
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(req.method === 'HEAD' ? undefined : html);
    return;
  }
  serveStatic(req, res);
}

const server = http.createServer((req, res) => {
  requestHandler(req, res).catch(err => {
    console.error('[Site] Unhandled request error:', err.message);
    if (!res.headersSent) sendError(res, 500, 'Internal server error.');
    else if (!res.writableEnded) res.end();
  });
});

function signature(value) {
  if (value == null) return '';
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : String(value);
}

// Area Explorer bots report from the bots' process, straight to the database
let areaExplorerRelayId = null;
async function relayAreaExplorerBots() {
  const last = areaExplorerRelayId;
  areaExplorerRelayId = await getAreaExplorerService().relayBotUpdates(last);
  // Their map regions need the zoomed-out tiles above them made here
  if (last !== null && areaExplorerRelayId !== last) getXaeroRegionMapService().wake();
}

async function pollDatabaseEvents() {
  if (!pool || databaseEventPollRunning) return;
  if (sseHub.connectionCount === 0 && Date.now() - lastDatabaseEventPollAt < DATABASE_EVENT_IDLE_POLL_MS) return;
  databaseEventPollRunning = true;
  lastDatabaseEventPollAt = Date.now();
  try {
    if (playerInfoActivityMarker.value === null || Date.now() - playerInfoActivityMarker.at >= PLAYER_INFO_ACTIVITY_POLL_MS) {
      const activityResult = await pool.query(`
        SELECT CONCAT(
          COUNT(*) FILTER (WHERE registration_at IS NOT NULL), ':',
          COUNT(*) FILTER (WHERE last_seen IS NOT NULL), ':',
          COUNT(*) FILTER (WHERE observed_message_count IS NOT NULL)
        ) AS player_info_activity
        FROM player_activity
      `);
      playerInfoActivityMarker = { value: String(activityResult.rows[0]?.player_info_activity || '0:0:0'), at: Date.now() };
    }
    const markersResult = await pool.query(`
        SELECT
          (SELECT observed_at FROM bot_status_snapshots WHERE id=1) AS bot_status_at,
          (SELECT COALESCE(MAX(id),0) FROM game_chat_messages WHERE is_visible = TRUE) AS chat_id,
          (SELECT COALESCE(MAX(id),0) FROM site_whisper_messages) AS whisper_id,
          GREATEST(
            COALESCE((SELECT updated_at FROM obsidian_farm_state WHERE id=1), '-infinity'::timestamptz),
            COALESCE((SELECT updated_at FROM obsidian_farm_supply_snapshot WHERE id=1), '-infinity'::timestamptz),
            COALESCE((SELECT MAX(occurred_at) FROM obsidian_farm_annotations), '-infinity'::timestamptz),
            COALESCE((SELECT MAX(updated_at) FROM obsidian_farm_goals), '-infinity'::timestamptz),
            COALESCE((SELECT updated_at FROM obsidian_farm_analytics_settings WHERE id=1), '-infinity'::timestamptz)
          ) AS farm_status_at,
          (SELECT COALESCE(MAX(id),0) FROM notifications) AS notification_id,
          (SELECT MAX(updated_at) FROM player_playtime) AS player_info_at,
          (SELECT MAX(updated_at) FROM player_info_observation_state) AS player_info_observation_at,
          (SELECT MAX(updated_at) FROM player_info_lookup_exclusions) AS player_info_exclusion_at,
          GREATEST(
            COALESCE((SELECT MAX(updated_at) FROM admin_settings), '-infinity'::timestamptz),
            COALESCE((SELECT MAX(COALESCE(finished_at,started_at,created_at)) FROM bot_commands), '-infinity'::timestamptz),
            COALESCE((SELECT MAX(updated_at) FROM notification_rules), '-infinity'::timestamptz)
          ) AS admin_control_at,
          COALESCE(
            (SELECT JSONB_AGG(username ORDER BY LOWER(username)) FROM player_activity WHERE is_online=TRUE),
            '[]'::jsonb
          ) AS online_players
      `);
    lastDatabaseEventErrorAt = 0;
    const row = markersResult.rows[0] || {};
    const next = {
      botStatusAt: signature(row.bot_status_at), chatId: String(row.chat_id || 0),
      whisperId: String(row.whisper_id || 0), farmStatusAt: signature(row.farm_status_at),
      notificationId: String(row.notification_id || 0), adminControlAt: signature(row.admin_control_at),
      playerInfoAt: signature(row.player_info_at),
      playerInfoObservationAt: signature(row.player_info_observation_at),
      playerInfoExclusionAt: signature(row.player_info_exclusion_at),
      playerInfoActivity: playerInfoActivityMarker.value,
      players: new Map((Array.isArray(row.online_players) ? row.online_players : []).map(username => [username.toLowerCase(), username]))
    };
    if (!databaseEventState) {
      databaseEventState = next;
      return;
    }
    const previous = databaseEventState;
    databaseEventState = next;

    if (next.botStatusAt !== previous.botStatusAt) {
      // Do not let the shared dashboard cache hide a newly persisted one-second
      // bot snapshot from the next live refresh.
      liveDashboardCache = null;
      liveDashboardCacheAt = 0;
      sseHub.publish('bot_status_updated', { observedAt: next.botStatusAt });
      sseHub.publish('admin_control_updated', { source: 'bot_status', updatedAt: next.botStatusAt }, { roles: ['admin', 'operator'] });
    }
    const joinedPlayers = [...next.players]
      .filter(([key]) => !previous.players.has(key))
      .map(([, username]) => username);
    const leftPlayers = [...previous.players]
      .filter(([key]) => !next.players.has(key))
      .map(([, username]) => username);
    if (joinedPlayers.length || leftPlayers.length) {
      invalidatePlayerStatsCache();
      invalidatePlayerInfoCollectionCache();
    }
    for (const username of joinedPlayers) sseHub.publish('player_joined', { username });
    for (const username of leftPlayers) sseHub.publish('player_left', { username });
    const playtimeChanged = next.playerInfoAt !== previous.playerInfoAt;
    const playerInfoChanged = next.playerInfoObservationAt !== previous.playerInfoObservationAt
      || next.playerInfoActivity !== previous.playerInfoActivity
      || next.playerInfoExclusionAt !== previous.playerInfoExclusionAt;
    if (playtimeChanged || playerInfoChanged) {
      invalidatePlayerStatsCache();
      invalidatePlayerInfoCollectionCache();
      playtimeEventPending = true;
    }
    if (playerInfoChanged || (playtimeEventPending && Date.now() - lastPlayerInfoEventAt >= PLAYTIME_EVENT_INTERVAL_MS)) {
      playtimeEventPending = false;
      lastPlayerInfoEventAt = Date.now();
      sseHub.publish('player_info_updated', {
        updatedAt: [next.playerInfoAt, next.playerInfoObservationAt, next.playerInfoExclusionAt]
          .filter(Boolean)
          .sort()
          .pop() || null
      });
    }
    if (next.chatId !== previous.chatId) {
      const messages = await pool.query(`SELECT id::text, created_at FROM game_chat_messages WHERE is_visible = TRUE AND id>$1 ORDER BY id ASC LIMIT 100`, [previous.chatId]);
      for (const message of messages.rows) sseHub.publish('chat_message', { id: message.id, createdAt: message.created_at });
    }
    if (next.whisperId !== previous.whisperId) {
      const messages = await pool.query(`SELECT id::text,account_id::text,site_username,player_username,direction,created_at FROM site_whisper_messages WHERE id>$1 ORDER BY id ASC LIMIT 100`, [previous.whisperId]);
      for (const message of messages.rows) {
        sseHub.publish('whisper_message', {
          id: message.id, playerUsername: message.player_username,
          direction: message.direction,createdAt:message.created_at,accountId:message.account_id
        }, { usernames: [message.site_username] });
      }
    }
    await relayAreaExplorerBots().catch(error => console.error('[AreaExplorer] Could not pass on the bots\' reports:', error.message));
    if (next.farmStatusAt !== previous.farmStatusAt) {
      sseHub.publish('farm_status_updated', { updatedAt: next.farmStatusAt });
    }
    if (next.notificationId !== previous.notificationId) {
      sseHub.publish('notification_created', { id: next.notificationId }, { roles: ['admin'] });
    }
    if (next.adminControlAt !== previous.adminControlAt) {
      sseHub.publish('admin_control_updated', { source: 'admin', updatedAt: next.adminControlAt }, { roles: ['admin', 'operator'] });
    }
  } catch (err) {
    if (!lastDatabaseEventErrorAt || Date.now() - lastDatabaseEventErrorAt >= 30_000) {
      lastDatabaseEventErrorAt = Date.now();
      console.error('[SSE] Database event poll failed:', err.message);
    }
  } finally {
    databaseEventPollRunning = false;
  }
}

function startDatabaseEventPoller() {
  if (!pool || databaseEventTimer) return;
  pollDatabaseEvents();
  const intervalMs = Math.min(10_000, Math.max(100, Number(process.env.SSE_DATABASE_POLL_MS) || 1_000));
  databaseEventTimer = setInterval(pollDatabaseEvents, intervalMs);
  databaseEventTimer.unref?.();
}

function startLogRetention() {
  if (!pool || logRetentionTimer) return;
  const retentionConfig = getLogRetentionConfig();
  // Expired rows appear every hour, so an audit entry per run is pure noise:
  // log the first run after startup, then one summary per summaryHours.
  const summaryMs = retentionConfig.summaryHours * 60 * 60 * 1000;
  let pending = { total: 0, systemLogs: 0, batches: 0, runs: 0, since: new Date().toISOString() };
  let lastSummaryAt = 0;
  const run = async () => {
    await resolveStaleNotifications().catch(err => console.error('[Notifications] Stale cleanup failed:', err.message));
    const pruned = await pruneExpiredLogs(pool, retentionConfig);
    pending.total += pruned.total;
    pending.systemLogs += pruned.systemLogs;
    pending.batches += pruned.batches || 0;
    pending.runs += 1;
    if (!pending.total || Date.now() - lastSummaryAt < summaryMs) return;
    const summary = pending;
    lastSummaryAt = Date.now();
    pending = { total: 0, systemLogs: 0, batches: 0, runs: 0, since: new Date().toISOString() };
    await recordSystemLog({
      level: 'audit',
      category: 'log_retention',
      message: summary.runs > 1
        ? `Pruned ${summary.total} expired system log records in ${summary.runs} cleanup runs.`
        : `Pruned ${summary.total} expired system log records.`,
      details: { ...summary, until: new Date().toISOString() }
    });
  };
  run().catch(err => console.error('[LogRetention] Cleanup failed:', err.message));
  logRetentionTimer = setInterval(
    () => run().catch(err => console.error('[LogRetention] Cleanup failed:', err.message)),
    retentionConfig.intervalMinutes * 60 * 1000
  );
  logRetentionTimer.unref?.();
}

async function expireStalePlayerPresence(database = pool, timeoutMs = PLAYER_PRESENCE_TIMEOUT_MS) {
  if (!database) return [];
  const safeTimeoutMs = Math.max(1_000, Number(timeoutMs) || PLAYER_PRESENCE_TIMEOUT_MS);
  const result = await database.query(`
    WITH expired AS (
      UPDATE player_activity
      SET is_online=FALSE,
          online_since=NULL,
          last_seen=CASE
            WHEN presence_observed_at IS NULL THEN last_seen
            ELSE GREATEST(COALESCE(last_seen,presence_observed_at),presence_observed_at)
          END
      WHERE is_online=TRUE
        AND (
          presence_observed_at IS NULL
          OR presence_observed_at < NOW() - ($1::double precision * INTERVAL '1 millisecond')
        )
      RETURNING username,player_uuid,presence_observed_at
    ), expired_events AS (
      INSERT INTO player_session_events(username,event_type,occurred_at)
      SELECT username,'player_left',COALESCE(presence_observed_at,NOW())
      FROM expired
      ON CONFLICT DO NOTHING
      RETURNING username
    ), stopped_playtime AS (
      UPDATE player_playtime playtime
      SET total_seconds=playtime.total_seconds + GREATEST(
            0,
            FLOOR(EXTRACT(EPOCH FROM (
              LEAST(NOW(),COALESCE(expired.presence_observed_at,NOW())) - playtime.tracking_since
            )))::bigint
          ),
          tracking_since=NULL,
          updated_at=NOW()
      FROM expired
      WHERE playtime.tracking_since IS NOT NULL
        AND (
          (playtime.player_uuid IS NOT NULL AND playtime.player_uuid=expired.player_uuid)
          OR (playtime.player_uuid IS NULL AND LOWER(playtime.username)=LOWER(expired.username))
        )
      RETURNING playtime.username
    )
    SELECT username FROM expired ORDER BY LOWER(username)
  `, [safeTimeoutMs]);
  // A live bot checkpoints every running PT timer (updated_at) at least every
  // 30 s. Rows without a presence lease (the bot's own account, TAB-only
  // names) never reach the lease expiry above, so a crashed process would
  // leave them ticking until the next start. Stop them at their last
  // checkpoint, exactly as that next start would.
  await database.query(`
    UPDATE player_playtime
    SET total_seconds=total_seconds + GREATEST(0,FLOOR(EXTRACT(EPOCH FROM (updated_at - tracking_since)))::bigint),
        tracking_since=NULL,
        updated_at=NOW()
    WHERE tracking_since IS NOT NULL
      AND updated_at < NOW() - ($1::double precision * INTERVAL '1 millisecond')
  `, [PLAYTIME_CHECKPOINT_STALE_MS]);
  return result.rows.map(row => row.username);
}

function startPlayerPresenceExpiry() {
  if (!pool || playerPresenceTimer) return;
  const run = async () => {
    const expired = await expireStalePlayerPresence();
    if (expired.length) {
      console.warn(`[PlayerActivity] Expired ${expired.length} stale presence lease(s):`, expired.join(', '));
      liveDashboardCache = null;
      liveDashboardCacheAt = 0;
    }
  };
  run().catch(err => console.error('[PlayerActivity] Presence expiry failed:', err.message));
  playerPresenceTimer = setInterval(
    () => run().catch(err => console.error('[PlayerActivity] Presence expiry failed:', err.message)),
    PLAYER_PRESENCE_SWEEP_MS
  );
  playerPresenceTimer.unref?.();
}

async function startSiteServer() {
  // Bind the HTTP port before migrations. Another service replica can hold a
  // migration advisory lock during a deploy; waiting for it with a closed port
  // makes the reverse proxy report 502 even though the process is healthy.
  await new Promise((resolve, reject) => {
    const handleListenError = error => reject(error);
    server.once('error', handleListenError);
    server.listen(PORT, () => {
      server.off('error', handleListenError);
      console.log(`[Site] WheatMagnateBot site: http://localhost:${PORT}`);
      console.log(`[Site] Static files: ${pathToFileURL(PUBLIC_DIR).href}`);
      resolve();
    });
  });

  try {
    if (ADMIN_BOOTSTRAP_TOKEN && !BOOTSTRAP_TOKEN_CONFIGURED) console.warn('[Site] ADMIN_BOOTSTRAP_TOKEN is ignored because it is shorter than 32 characters.');
    await ensureOptionalTables();
    await expireStalePlayerPresence();
    await bootstrapAdminFromEnvironment();
    await loadPersistedPlayerStatsCache();
    getCachedPlayerStats().catch(error => {
      console.error('[Site] Could not warm Player Stats cache:', error.message);
    });
  } catch (err) {
    console.error('[Site] Failed to initialize database tables:', err.message);
  } finally {
    recordSystemLog({
      level: 'info',
      category: 'site',
      message: `Site server started on port ${PORT}.`
    });
    sseHub.start();
    startDatabaseEventPoller();
    startLogRetention();
    startPlayerPresenceExpiry();
    startBotHandoffExpiry();
    if (pool) getXaeroRegionMapService().start();
  }
}

let shuttingDown = false;
async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  if (databaseEventTimer) clearInterval(databaseEventTimer);
  databaseEventTimer = null;
  if (logRetentionTimer) clearInterval(logRetentionTimer);
  logRetentionTimer = null;
  if (playerPresenceTimer) clearInterval(playerPresenceTimer);
  playerPresenceTimer = null;
  clearInterval(rateLimiterTimer);
  xaeroRegionMapService?.stop();
  vandoraService?.map.stop();
  sseHub.stop();
  await new Promise(resolve => server.close(resolve));
  if (pool) await pool.end().catch(() => {});
  process.exit(0);
}

if (require.main === module) {
  startSiteServer();
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

module.exports = { ADMIN_PLAYER_EDITABLE_FIELDS, getPearlLoaderState, adminPlayerIdentity, adminReadRateLimitSubject, accountForUser, assertAdminUser, assertBotOperator, buildPlayerGameSessions, canOperateBots, changeSitePassword, cleanAccountInput, compactFarmState, csrfTokenForSessionHash, deleteAdminPlayer, expireStalePlayerPresence, freshStoredRuntimePayload, getAdminPlayers, getAdminUsers, getChat, getPlayerInfoCollectionProgress, hashPassword, normalizeAdminPlayerPatch, normalizeNavigationPreferences, normalizePlayerInfoRefreshRequest, normalizeSupplySnapshot, parsePlaytimeSeconds, patchAdminPlayer, playerProfileRuntimePresence, playerPreviewTags, publicUser, queueAdminBotCommand, registrationDefaults, requestHandler, resolveStaleNotifications, resolveObsidianDebugLogPath, serializeObsidianDebugLogFallback, server, setAdminPlaytime, shouldRecordStaticSecurityEvent, sortSeenPlayers, startSiteServer, tagAdminPlayers, touchSiteSessionActivity, validateCredentials, validatePasswordChange, verifyPassword, withBotPresence };
