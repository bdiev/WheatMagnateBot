'use strict';

// The live Xaero map: the OnFocus mod sends each region of Xaero's World Map (512 x 512 blocks,
// one pixel a block) as a PNG as it gets drawn, and the dashboard shows them as a zoomable map.
//
// Tiles are anchored to the world: level 0 is the regions themselves, a level-k tile covers 2^k
// regions a side shrunk to 512 px, so it is built from the four level k-1 tiles under it. Uploads
// mark the tile above dirty; a background worker rebuilds dirty tiles a level at a time, which in
// turn marks the tile above theirs, until the top.
//
// The overworld comes twice: by day, and as Xaero shows it at night (the mod works it out from the
// light Xaero keeps). The night one is kept as a dimension of its own, "overworld@night", so it
// has its own tiles and index; the dashboard's list shows it as the overworld's night view.

const crypto = require('node:crypto');
const sharp = require('sharp');
const { decodeTile, encodeRegionTile } = require('./map-tile-compression');

const REGION_PX = 512;
// The map covers at most 250,000 blocks from 0, 0 each way; the dashboard shows ±30k up to all of it
const MAX_DISTANCE = 250_000;
// Level 10: a tile is 1024 regions, 524,288 blocks a side - the whole map in four tiles
const MAX_LEVEL = 10;
const MAX_UPLOAD_BYTES = 4 * 1024 * 1024;
// A tile is rebuilt once it has been dirty this long, so a burst of uploads under it costs one rebuild.
// Zoomed-out levels batch more uploads, but their deadlines are measured from the original
// change, not from each child's rebuild: the whole map must keep up with the flight.
const DIRTY_SETTLE_MS = 2_000;
// Levels 1 to MAX_LEVEL, in order
const LEVEL_SETTLE_MS = Object.freeze([2_000, 5_000, 10_000, 15_000, 20_000, 25_000, 30_000, 30_000, 30_000, 30_000]);
const WORKER_BATCH = 16;
const WORKER_IDLE_MS = 2_000;
// Open dashboards hear of new tiles this soon: the live map keeps up with the flight
const PUBLISH_INTERVAL_MS = 1_000;
const MAX_PUBLISHED_TILES = 400;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const NIGHT_SUFFIX = '@night';
// A region is 32 chunks a side; its drawn ones are kept as 1024 bits
const REGION_CHUNKS = REGION_PX / 16;
const CHUNK_MASK_BYTES = REGION_CHUNKS * REGION_CHUNKS / 8;
// The dashboard's territories, ±30k up to all of it: how much of each is explored
const TERRITORY_RADII = Object.freeze([30_000, 50_000, 100_000, 150_000, 200_000, 250_000]);
// Regions stored before chunk masks were kept get theirs worked out this many at a time
const MASK_BATCH = 32;
// Explored counts are kept this long, unless an upload in the scope changes them first
const EXPLORED_CACHE_MS = 60_000;
const BIT_COUNTS = Uint8Array.from({ length: 256 }, (_, n) => {
  let count = 0;
  for (let v = n; v; v >>= 1) count += v & 1;
  return count;
});

/** What a stored tile is compared by: the same picture is never written again. */
function tileHash(data) {
  return crypto.createHash('md5').update(data).digest('hex');
}

function httpError(statusCode, message) {
  return Object.assign(new Error(message), { statusCode });
}

function normalizeScopeName(value, maxLength) {
  return String(value ?? '').replace(/[\u0000-\u001F\u007F]/g, '').trim().slice(0, maxLength).toLowerCase();
}

function scopeFrom(url) {
  const server = normalizeScopeName(url.searchParams.get('server'), 128);
  const dimension = normalizeScopeName(url.searchParams.get('dimension'), 64);
  if (!server || !dimension) throw httpError(400, 'server and dimension are required.');
  return { server, dimension };
}

function parseRegionCoordinate(value) {
  if (!/^-?\d{1,6}$/.test(String(value))) return null;
  const number = Number(value);
  return tileInRange(0, number) ? number : null;
}

/** Whether a tile of the level, along one axis, reaches into the map's square, ±250k around 0, 0. */
function tileInRange(level, coordinate) {
  const blocks = REGION_PX * 2 ** level;
  return coordinate * blocks < MAX_DISTANCE && (coordinate + 1) * blocks > -MAX_DISTANCE;
}

/** The tile one level up that a tile is part of. */
function parentOf(level, x, z) {
  return { level: level + 1, x: Math.floor(x / 2), z: Math.floor(z / 2) };
}

function readBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers['content-length']);
    if (Number.isFinite(declared) && declared > maxBytes) {
      reject(httpError(413, 'The region image is too large.'));
      req.resume();
      return;
    }
    const chunks = [];
    let size = 0;
    let failed = false;
    req.on('data', chunk => {
      if (failed) return;
      size += chunk.length;
      if (size > maxBytes) {
        failed = true;
        reject(httpError(413, 'The region image is too large.'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => { if (!failed) resolve(Buffer.concat(chunks)); });
    req.on('error', error => { if (!failed) { failed = true; reject(error); } });
  });
}

/** The chunks with anything drawn in them, from a region's pixels (alpha last): see CHUNK_MASK_BYTES. */
function chunkMaskFromPixels(pixels, channels = 4) {
  const mask = Buffer.alloc(CHUNK_MASK_BYTES);
  for (let cz = 0; cz < REGION_CHUNKS; cz++) {
    for (let cx = 0; cx < REGION_CHUNKS; cx++) {
      let drawn = false;
      for (let y = cz * 16; y < cz * 16 + 16 && !drawn; y++) {
        let at = (y * REGION_PX + cx * 16) * channels + channels - 1;
        for (let x = 0; x < 16; x++, at += channels) {
          if (pixels[at] !== 0) { drawn = true; break; }
        }
      }
      if (drawn) {
        const bit = cz * REGION_CHUNKS + cx;
        mask[bit >> 3] |= 1 << (bit & 7);
      }
    }
  }
  return mask;
}

async function chunkMaskFromImage(image) {
  const { data, info } = await sharp(image).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return chunkMaskFromPixels(data, info.channels);
}

/**
 * Chunks of the stored regions ({x, z, mask}) inside each territory: { radius: chunks }. A
 * territory ±r covers chunks -r/16 up to r/16 - 1 each way.
 */
function countExploredChunks(regions, radii = TERRITORY_RADII) {
  const explored = Object.fromEntries(radii.map(radius => [radius, 0]));
  for (const { x, z, mask } of regions) {
    if (!mask) continue;
    const minCX = x * REGION_CHUNKS, minCZ = z * REGION_CHUNKS;
    let whole = null;
    for (const radius of radii) {
      const half = radius / 16;
      if (minCX >= -half && minCZ >= -half && minCX + REGION_CHUNKS <= half && minCZ + REGION_CHUNKS <= half) {
        if (whole === null) {
          whole = 0;
          for (const byte of mask) whole += BIT_COUNTS[byte];
        }
        explored[radius] += whole;
        continue;
      }
      // On the edge: only the chunks inside count
      for (let cz = Math.max(0, -half - minCZ); cz < Math.min(REGION_CHUNKS, half - minCZ); cz++) {
        for (let cx = Math.max(0, -half - minCX); cx < Math.min(REGION_CHUNKS, half - minCX); cx++) {
          const bit = cz * REGION_CHUNKS + cx;
          if (mask[bit >> 3] & (1 << (bit & 7))) explored[radius]++;
        }
      }
    }
  }
  return explored;
}

/** The region's RGBA pixels and chunk mask, or null when nothing is drawn. */
async function regionPixelsFromPng(png) {
  if (png.length < PNG_SIGNATURE.length || !png.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) {
    throw httpError(400, 'The region must be a PNG.');
  }
  let image;
  try {
    image = sharp(png).ensureAlpha();
    const metadata = await image.metadata();
    if (metadata.width !== REGION_PX || metadata.height !== REGION_PX) throw httpError(400, `A region is ${REGION_PX} x ${REGION_PX} pixels.`);
  } catch (error) {
    throw error.statusCode ? error : httpError(400, 'The region PNG could not be read.');
  }
  const { data, info } = await image.raw().toBuffer({ resolveWithObject: true });
  const mask = chunkMaskFromPixels(data, info.channels);
  if (mask.every(byte => byte === 0)) return null;
  return { pixels: data, info, mask };
}

/** A region's PNG as a level-0 tile: lossless WebP, null when it has no drawn pixel at all. */
async function regionTileFromPng(png) {
  const drawn = await regionPixelsFromPng(png);
  return drawn && { tile: await encodeRegionTile(drawn.pixels, drawn.info), mask: drawn.mask };
}

/**
 * A tile one level up from the four under it ({dx, dz, data} with dx, dz 0 or 1): halved, so each
 * pixel is the average of four. Lossy, since it's a shrunk picture anyway. Null with no children.
 */
async function parentTileFromChildren(children) {
  if (!children.length) return null;
  const composed = await sharp({ create: { width: REGION_PX * 2, height: REGION_PX * 2, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite(children.map(child => ({ input: child.data, left: child.dx * REGION_PX, top: child.dz * REGION_PX })))
    .raw()
    .toBuffer();
  return sharp(composed, { raw: { width: REGION_PX * 2, height: REGION_PX * 2, channels: 4 } })
    .resize(REGION_PX, REGION_PX)
    .webp({ quality: 88, alphaQuality: 100, effort: 4 })
    .toBuffer();
}

function createXaeroRegionMapService({
  pool, authenticate, enforceRateLimit, sendJson, sendError,
  publish = () => {}, recordSystemLog = async () => {},
  now = () => Date.now(), rebuild = true
}) {
  let workerTimer = null;
  let workerRunning = false;
  let stopped = false;
  const pendingPublish = new Map();
  let publishTimer = null;
  // Explored chunk counts by scope: { at, value }
  const exploredCache = new Map();

  /** Tells open dashboards which tiles changed, a few seconds' worth at a time. */
  function queuePublish(scope, level, x, z) {
    const key = `${scope.server}\u0000${scope.dimension}`;
    if (!pendingPublish.has(key)) pendingPublish.set(key, { ...scope, tiles: new Set() });
    const entry = pendingPublish.get(key);
    if (entry.tiles.size <= MAX_PUBLISHED_TILES) entry.tiles.add(`${level},${x},${z}`);
    if (!publishTimer) {
      publishTimer = setTimeout(flushPublish, PUBLISH_INTERVAL_MS);
      publishTimer.unref?.();
    }
  }

  function flushPublish() {
    publishTimer = null;
    for (const entry of pendingPublish.values()) {
      const all = entry.tiles.size > MAX_PUBLISHED_TILES;
      publish('area_explorer_updated', {
        mapTiles: { server: entry.server, dimension: entry.dimension, all, tiles: all ? [] : [...entry.tiles].map(tile => tile.split(',').map(Number)) }
      });
    }
    pendingPublish.clear();
  }

  async function markDirty(scope, level, x, z, dirtyAt = null, db = pool) {
    if (level > MAX_LEVEL) return;
    await db.query(
      `INSERT INTO area_explorer_region_dirty (server, dimension, level, x, z, dirty_at)
       VALUES ($1, $2, $3, $4, $5, COALESCE($6::timestamptz, NOW()))
       ON CONFLICT (server, dimension, level, x, z)
       DO UPDATE SET dirty_at = LEAST(area_explorer_region_dirty.dirty_at, EXCLUDED.dirty_at)`,
      [scope.server, scope.dimension, level, x, z, dirtyAt]
    );
  }

  /** The mod's list of regions the site has, and when each was drawn: [x, z, modifiedMs]. */
  async function regionIndex(scope) {
    const rows = await pool.query(
      `SELECT x, z, (EXTRACT(EPOCH FROM source_modified_at) * 1000)::bigint AS modified
       FROM area_explorer_region_tiles WHERE server = $1 AND dimension = $2 AND level = 0`,
      [scope.server, scope.dimension]
    );
    return { regions: rows.rows.map(row => [row.x, row.z, Number(row.modified)]) };
  }

  /** Applies a newer drawing, keeping previously mapped pixels wherever Xaero left a gap. */
  async function putRegion(scope, x, z, modifiedMs, png) {
    const coordinates = [scope.server, scope.dimension, x, z];
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      // Serialize merges even when two clients upload a region that has no row yet.
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [JSON.stringify(['xaero-region', ...coordinates])]);
      const existing = (await client.query(
        `SELECT data, (EXTRACT(EPOCH FROM source_modified_at) * 1000)::bigint AS modified
         FROM area_explorer_region_tiles WHERE server = $1 AND dimension = $2 AND level = 0 AND x = $3 AND z = $4`,
        coordinates
      )).rows[0];
      if (existing && Number(existing.modified) >= modifiedMs) {
        await client.query('COMMIT');
        return { stored: false, reason: 'up to date' };
      }
      const drawn = await regionPixelsFromPng(png);
      if (!drawn) {
        await client.query('COMMIT');
        return { stored: false };
      }
      const { pixels, info } = drawn;
      let mask = drawn.mask;
      if (existing) {
        const { data: saved } = await decodeTile(Buffer.from(existing.data));
        for (let offset = 0; offset < pixels.length; offset += info.channels) {
          const alpha = offset + info.channels - 1;
          if (pixels[alpha] === 0 && saved[alpha] !== 0) {
            saved.copy(pixels, offset, offset, offset + info.channels);
          }
        }
        if (saved.equals(pixels)) {
          await client.query(
            `UPDATE area_explorer_region_tiles SET source_modified_at = to_timestamp($5 / 1000.0)
             WHERE server = $1 AND dimension = $2 AND level = 0 AND x = $3 AND z = $4`,
            [...coordinates, modifiedMs]
          );
          await client.query('COMMIT');
          return { stored: false, reason: 'unchanged' };
        }
        mask = chunkMaskFromPixels(pixels, info.channels);
      }
      const tile = await encodeRegionTile(pixels, info);
      await client.query(
        `INSERT INTO area_explorer_region_tiles (server, dimension, level, x, z, data, chunk_mask, source_modified_at, updated_at)
         VALUES ($1, $2, 0, $3, $4, $5, $6, to_timestamp($7 / 1000.0), NOW())
         ON CONFLICT (server, dimension, level, x, z)
         DO UPDATE SET data = EXCLUDED.data, chunk_mask = EXCLUDED.chunk_mask, source_modified_at = EXCLUDED.source_modified_at, updated_at = NOW()`,
        [...coordinates, tile, mask, modifiedMs]
      );
      const parent = parentOf(0, x, z);
      await markDirty(scope, parent.level, parent.x, parent.z, null, client);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
    exploredCache.delete(`${scope.server}\u0000${scope.dimension}`);
    queuePublish(scope, 0, x, z);
    scheduleWorker(DIRTY_SETTLE_MS);
    return { stored: true };
  }

  /** Rebuilds one dirty tile from the four under it, and marks the one above it. */
  async function rebuildTile(scope, level, x, z, dirtyAt) {
    const children = (await pool.query(
      `SELECT x, z, data FROM area_explorer_region_tiles
       WHERE server = $1 AND dimension = $2 AND level = $3 AND x BETWEEN $4 AND $5 AND z BETWEEN $6 AND $7`,
      [scope.server, scope.dimension, level - 1, x * 2, x * 2 + 1, z * 2, z * 2 + 1]
    )).rows.map(row => ({ dx: row.x - x * 2, dz: row.z - z * 2, data: Buffer.from(row.data) }));
    const tile = await parentTileFromChildren(children);
    const stored = (await pool.query(
      'SELECT md5(data) AS hash FROM area_explorer_region_tiles WHERE server = $1 AND dimension = $2 AND level = $3 AND x = $4 AND z = $5',
      [scope.server, scope.dimension, level, x, z]
    )).rows[0];
    // The same picture as before (a change under it too small to show at this level): nothing to write or pass up
    if (tile ? stored?.hash === tileHash(tile) : !stored) return;
    if (tile) {
      await pool.query(
        `INSERT INTO area_explorer_region_tiles (server, dimension, level, x, z, data, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, NOW())
         ON CONFLICT (server, dimension, level, x, z) DO UPDATE SET data = EXCLUDED.data, updated_at = NOW()`,
        [scope.server, scope.dimension, level, x, z, tile]
      );
    } else {
      await pool.query('DELETE FROM area_explorer_region_tiles WHERE server = $1 AND dimension = $2 AND level = $3 AND x = $4 AND z = $5', [scope.server, scope.dimension, level, x, z]);
    }
    const parent = parentOf(level, x, z);
    await markDirty(scope, parent.level, parent.x, parent.z, dirtyAt);
    queuePublish(scope, level, x, z);
  }

  /**
   * Rebuilds settled dirty tiles, the longest waiting first - every level gets its turn while
   * regions keep coming, so the zoomed-out map fills in as they do instead of after the last one.
   * A tile built before a child of it is rebuilt again: the child marks it dirty once more.
   * True if there may be more to do right away.
   */
  async function processDirty({ settleMs = null } = {}) {
    // How long each level waits: its own, unless one wait for all is asked for
    const settle = LEVEL_SETTLE_MS.map(ms => (settleMs === null ? ms : settleMs));
    // Taken off the list first: an upload under a tile while it's being rebuilt marks it again
    const rows = (await pool.query(
      `DELETE FROM area_explorer_region_dirty WHERE (server, dimension, level, x, z) IN (
         SELECT server, dimension, level, x, z FROM area_explorer_region_dirty
         WHERE dirty_at <= NOW() - make_interval(secs => COALESCE(($1::int[])[level], $3) / 1000.0)
         ORDER BY dirty_at, level LIMIT $2
       ) RETURNING server, dimension, level, x, z, dirty_at`,
      [settle, WORKER_BATCH, settleMs === null ? DIRTY_SETTLE_MS : settleMs]
    )).rows;
    for (const row of rows) {
      try {
        await rebuildTile({ server: row.server, dimension: row.dimension }, row.level, row.x, row.z, row.dirty_at);
      } catch (error) {
        // Back on the list for the next round
        await markDirty({ server: row.server, dimension: row.dimension }, row.level, row.x, row.z).catch(() => {});
        throw error;
      }
    }
    return rows.length === WORKER_BATCH;
  }

  /** Works out the chunk masks of regions stored before they were kept, a batch at a time. True if there may be more. */
  async function fillChunkMasks({ limit = MASK_BATCH } = {}) {
    const rows = (await pool.query(
      `SELECT server, dimension, x, z, data FROM area_explorer_region_tiles
       WHERE level = 0 AND chunk_mask IS NULL LIMIT $1`,
      [limit]
    )).rows;
    for (const row of rows) {
      const mask = await chunkMaskFromImage(Buffer.from(row.data));
      // Unless an upload replaced the region meanwhile: that one came with its own mask
      await pool.query(
        `UPDATE area_explorer_region_tiles SET chunk_mask = $6
         WHERE server = $1 AND dimension = $2 AND level = 0 AND x = $3 AND z = $4 AND chunk_mask IS NULL AND data = $5`,
        [row.server, row.dimension, row.x, row.z, row.data, mask]
      );
      exploredCache.delete(`${row.server}\u0000${row.dimension}`);
    }
    return rows.length === limit;
  }

  /**
   * How much of each territory the map has: { chunks: { radius: explored }, totals: { radius: all },
   * pending: regions whose chunks aren't worked out yet, left out of the counts }.
   */
  async function exploredChunks(scope) {
    const key = `${scope.server}\u0000${scope.dimension}`;
    const cached = exploredCache.get(key);
    if (cached && now() - cached.at < EXPLORED_CACHE_MS) return cached.value;
    const rows = (await pool.query(
      'SELECT x, z, chunk_mask FROM area_explorer_region_tiles WHERE server = $1 AND dimension = $2 AND level = 0',
      [scope.server, scope.dimension]
    )).rows;
    const value = {
      chunks: countExploredChunks(rows.map(row => ({ x: row.x, z: row.z, mask: row.chunk_mask && Buffer.from(row.chunk_mask) }))),
      totals: Object.fromEntries(TERRITORY_RADII.map(radius => [radius, (radius / 8) ** 2])),
      pending: rows.filter(row => !row.chunk_mask).length
    };
    exploredCache.set(key, { at: now(), value });
    return value;
  }

  /** Another process put regions in: the tiles above them are due a rebuild. */
  function wake() { scheduleWorker(DIRTY_SETTLE_MS); }

  function scheduleWorker(delayMs) {
    // rebuild off: this process only puts regions in, the site's makes the tiles above them
    if (!rebuild || stopped || workerRunning || workerTimer) return;
    workerTimer = setTimeout(runWorker, delayMs);
    workerTimer.unref?.();
  }

  async function runWorker() {
    workerTimer = null;
    workerRunning = true;
    let more = false;
    let failed = false;
    try {
      more = await processDirty();
      if (!more) more = await fillChunkMasks();
    } catch (error) {
      failed = true;
      await recordSystemLog({ level: 'warn', category: 'area_explorer', message: `Xaero map tile rebuild failed: ${error.message}` });
    } finally {
      workerRunning = false;
    }
    if (stopped) return;
    if (more && !failed) {
      scheduleWorker(0);
      return;
    }
    // Anything still dirty (not settled yet, or from before a restart) gets another look later
    const left = (await pool.query('SELECT 1 FROM area_explorer_region_dirty LIMIT 1').catch(() => ({ rows: [] }))).rows.length;
    if (left) scheduleWorker(failed ? 60_000 : WORKER_IDLE_MS);
  }

  /** Starts working off what a restart left dirty. */
  function start() {
    stopped = false;
    scheduleWorker(WORKER_IDLE_MS);
  }

  function stop() {
    stopped = true;
    if (workerTimer) clearTimeout(workerTimer);
    workerTimer = null;
  }

  /** The dashboard's index of a scope: the regions there are (flat [x, z, ...]) and the deepest level. */
  async function mapIndex(scope) {
    const rows = await pool.query(
      'SELECT x, z FROM area_explorer_region_tiles WHERE server = $1 AND dimension = $2 AND level = 0',
      [scope.server, scope.dimension]
    );
    const regions = new Array(rows.rows.length * 2);
    rows.rows.forEach((row, index) => { regions[index * 2] = row.x; regions[index * 2 + 1] = row.z; });
    return { regionSize: REGION_PX, maxLevel: MAX_LEVEL, maxDistance: MAX_DISTANCE, regions };
  }

  /** Every scope with a live map, for the dashboard's server/dimension picker; night: it has the night view too. */
  async function mapScopes() {
    const rows = await pool.query(
      `SELECT server, dimension, COUNT(*)::int AS regions, MAX(updated_at) AS updated_at
       FROM area_explorer_region_tiles WHERE level = 0 GROUP BY server, dimension ORDER BY server, dimension`
    );
    const nights = new Set(rows.rows.filter(row => row.dimension.endsWith(NIGHT_SUFFIX))
      .map(row => `${row.server}\u0000${row.dimension.slice(0, -NIGHT_SUFFIX.length)}`));
    return {
      scopes: rows.rows.filter(row => !row.dimension.endsWith(NIGHT_SUFFIX)).map(row => ({
        server: row.server, dimension: row.dimension, regions: row.regions, updatedAt: row.updated_at,
        night: nights.has(`${row.server}\u0000${row.dimension}`)
      }))
    };
  }

  async function sendTile(req, res, scope, level, x, z) {
    const row = (await pool.query(
      `SELECT data, (EXTRACT(EPOCH FROM updated_at) * 1000)::bigint AS version FROM area_explorer_region_tiles
       WHERE server = $1 AND dimension = $2 AND level = $3 AND x = $4 AND z = $5`,
      [scope.server, scope.dimension, level, x, z]
    )).rows[0];
    if (!row) {
      res.writeHead(404, { 'Cache-Control': 'private, no-cache' });
      res.end();
      return;
    }
    // Tiles change as the map is drawn: the browser keeps them, but asks each time it loads one
    const etag = `"${row.version}"`;
    const headers = { 'Cache-Control': 'private, no-cache', ETag: etag, 'X-Content-Type-Options': 'nosniff' };
    if (req.headers['if-none-match'] === etag) {
      res.writeHead(304, headers);
      res.end();
      return;
    }
    const data = Buffer.from(row.data);
    res.writeHead(200, { ...headers, 'Content-Type': 'image/webp', 'Content-Length': data.length });
    res.end(req.method === 'HEAD' ? undefined : data);
  }

  /** The mod's routes, with its API token instead of a session: true when the request was one of them. */
  async function handleModRequest(req, res, url) {
    const indexRoute = url.pathname === '/api/area-explorer/mod/map/regions';
    const regionRoute = url.pathname.match(/^\/api\/area-explorer\/mod\/map\/regions\/(-?\d{1,6})\/(-?\d{1,6})$/);
    if (!indexRoute && !regionRoute) return false;
    const token = await authenticate(req);
    if (!token) {
      sendError(res, 401, 'A valid Area Explorer token is required.');
      return true;
    }
    if (!enforceRateLimit(req, res, 'area_explorer_map', `token:${token.id}`, { limit: 1200, windowMs: 60_000 })) return true;
    const scope = scopeFrom(url);
    // The night view: a dimension of its own here
    if (url.searchParams.get('layer') === 'night' && !scope.dimension.endsWith(NIGHT_SUFFIX)) scope.dimension += NIGHT_SUFFIX;
    if (indexRoute) {
      if (req.method !== 'GET') { sendError(res, 405, 'Use GET.'); return true; }
      sendJson(res, 200, await regionIndex(scope));
      return true;
    }
    if (req.method !== 'PUT') { sendError(res, 405, 'Use PUT.'); return true; }
    const x = parseRegionCoordinate(regionRoute[1]);
    const z = parseRegionCoordinate(regionRoute[2]);
    if (x === null || z === null) throw httpError(400, `The map only takes regions within ${MAX_DISTANCE} blocks of 0, 0.`);
    const modified = Number(url.searchParams.get('modified'));
    if (!Number.isSafeInteger(modified) || modified < Date.UTC(2009, 0, 1) || modified > now() + 86_400_000) {
      throw httpError(400, 'modified must be when the region was drawn, in milliseconds.');
    }
    const png = await readBody(req, MAX_UPLOAD_BYTES);
    sendJson(res, 200, await putRegion(scope, x, z, modified, png));
    return true;
  }

  /** The dashboard's routes, for a signed-in user: true when the request was one of them. */
  async function handleRequest(req, res, url) {
    if (url.pathname === '/api/area-explorer/map/scopes' && req.method === 'GET') {
      sendJson(res, 200, await mapScopes());
      return true;
    }
    if (url.pathname === '/api/area-explorer/map/explored' && req.method === 'GET') {
      sendJson(res, 200, await exploredChunks(scopeFrom(url)));
      return true;
    }
    if (url.pathname === '/api/area-explorer/map/index' && req.method === 'GET') {
      sendJson(res, 200, await mapIndex(scopeFrom(url)));
      return true;
    }
    const tileRoute = url.pathname.match(/^\/api\/area-explorer\/map\/tiles\/(\d{1,2})\/(-?\d{1,6})\/(-?\d{1,6})\.webp$/);
    if (tileRoute && ['GET', 'HEAD'].includes(req.method)) {
      const level = Number(tileRoute[1]);
      const x = Number(tileRoute[2]), z = Number(tileRoute[3]);
      if (level > MAX_LEVEL || !tileInRange(level, x) || !tileInRange(level, z)) {
        res.writeHead(404, { 'Cache-Control': 'private, max-age=86400' });
        res.end();
        return true;
      }
      await sendTile(req, res, scopeFrom(url), level, x, z);
      return true;
    }
    return false;
  }

  return {
    handleModRequest, handleRequest, start, stop, wake,
    putRegion, processDirty, fillChunkMasks, exploredChunks, regionIndex, mapIndex, mapScopes, flushPublish
  };
}

module.exports = {
  createXaeroRegionMapService,
  chunkMaskFromPixels,
  countExploredChunks,
  parentOf,
  parentTileFromChildren,
  regionTileFromPng,
  tileInRange,
  MAX_DISTANCE,
  MAX_LEVEL,
  NIGHT_SUFFIX,
  REGION_PX,
  TERRITORY_RADII
};
