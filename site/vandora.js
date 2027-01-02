'use strict';

/**
 * Vandora: an administrator points an Area Explorer bot at a place (their own
 * base, say) and it scans the ground around it. Unlike the Area Explorer, whose
 * map, finds and runs every member sees, nothing of this leaves the
 * administrators: it has tables and routes of its own, the bot writes its
 * progress here only, and neither the logs nor the live updates name the place.
 */

const { createXaeroRegionMapService } = require('./xaero-region-map');
const { dedupeKey, normalizeFind } = require('./area-explorer');
const { PRIVATE_REGIONS, createXaeroFilesService, serverKey } = require('./xaero-files');

const TABLES = Object.freeze({ tiles: 'vandora_region_tiles', dirty: 'vandora_region_dirty' });
const DIMENSION = 'overworld';
const MIN_RADIUS = 16;
const MAX_RADIUS = 10_000;
// Inside the world border, with the radius to spare
const MAX_COORDINATE = 29_900_000;
const MAX_FINDS = 5_000;
const MAX_TILES = 20_000;

const chunkOf = block => Math.floor(block / 16);
/** What a scan goes over, in chunks, both ends in it. */
const areaOf = ({ x, z, radius, min_cx: minCX, min_cz: minCZ, max_cx: maxCX, max_cz: maxCZ }) => (Number.isInteger(minCX)
  ? { minCX, minCZ, maxCX, maxCZ }
  : { minCX: chunkOf(x - radius), minCZ: chunkOf(z - radius), maxCX: chunkOf(x + radius), maxCZ: chunkOf(z + radius) });

const invalid = message => Object.assign(new Error(message), { statusCode: 400 });

/** Where the bot's side reads what is asked of it and writes what it sees. */
function createVandoraStore({ pool }) {
  const map = createXaeroRegionMapService({ pool, tables: TABLES, rebuild: false });
  const files = createXaeroFilesService({ pool });
  return {
    async scanRequest(accountId) {
      const row = (await pool.query(
        `SELECT id, x, z, radius, requested_by, min_cx, min_cz, max_cx, max_cz FROM vandora_scans WHERE account_id = $1::uuid AND state = 'requested'`, [accountId]
      )).rows[0];
      return row ? { id: String(row.id), x: row.x, z: row.z, radius: row.radius, by: row.requested_by, area: areaOf(row) } : null;
    },
    /** How a scan goes; one asked for since, or ended, is left alone. */
    async saveScan(accountId, id, { state, message = '', progress = {} }) {
      await pool.query(
        `UPDATE vandora_scans SET state = $3, message = $4, progress = progress || $5::jsonb, updated_at = NOW()
         WHERE account_id = $1::uuid AND id = $2 AND state IN ('requested', 'running')`,
        [accountId, id, state, String(message).slice(0, 500), JSON.stringify(progress)]
      );
    },
    // By day only: there is no night view here
    async putRegion(server, dimension, x, z, png) { return dimension !== DIMENSION ? null : map.putRegion({ server: serverKey(server), dimension }, x, z, Date.now(), png); },
    /** The same ground as Xaero keeps it, for the PCs picked on the page. */
    putXaero(server, dimension, x, z, packed) { return files.putChunks(server, dimension, x, z, packed, { table: PRIVATE_REGIONS }); },
    async putFinds(server, dimension, raw) {
      for (const find of raw.map(item => normalizeFind(item)).filter(Boolean)) {
        await pool.query(
          `INSERT INTO vandora_finds (server, dimension, kind, x, y, z, found_at, name, item_count, label, details, dedupe_key)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) ON CONFLICT (server, dimension, dedupe_key) DO NOTHING`,
          [serverKey(server), dimension, find.kind, find.x, find.y, find.z, find.foundAt.toISOString(), find.name, find.count, find.label, find.details, dedupeKey(find)]
        );
      }
    },
    /** As the Area Explorer's own: the highest base number, and whether a base is that near already. */
    async baseInfo(server, dimension, x, z, spacing) {
      const row = (await pool.query(
        `SELECT COALESCE(MAX(substring(name from '^Base #([0-9]{1,9})$')::bigint), 0) AS highest,
           COALESCE(BOOL_OR((x - $3::bigint) * (x - $3::bigint) + (z - $4::bigint) * (z - $4::bigint) <= $5::bigint), FALSE) AS near
         FROM vandora_finds WHERE server = $1 AND dimension = $2 AND kind = 'BASE'`,
        [serverKey(server), dimension, x, z, spacing * spacing]
      )).rows[0];
      return { highest: Number(row.highest), near: row.near };
    }
  };
}

function wholeNumber(value, label, min, max) {
  const number = Number(value);
  if (value === null || value === '' || !Number.isInteger(number) || number < min || number > max) {
    throw invalid(`${label} must be a whole number from ${min.toLocaleString('en-US')} to ${max.toLocaleString('en-US')}.`);
  }
  return number;
}

/** A rectangle marked on the map: { x, z, radius } of the square round it, and its chunks. */
function markedArea(raw) {
  const limit = Math.floor(MAX_COORDINATE / 16);
  const [minCX, minCZ, maxCX, maxCZ] = ['minCX', 'minCZ', 'maxCX', 'maxCZ'].map(key => wholeNumber(raw[key], 'A side of the area', -limit, limit));
  const side = Math.max(maxCX - minCX, maxCZ - minCZ) + 1;
  if (maxCX < minCX || maxCZ < minCZ) throw invalid('The area has its sides the wrong way round.');
  if (side * 16 > MAX_RADIUS * 2) throw invalid(`The area may be up to ${(MAX_RADIUS * 2).toLocaleString('en-US')} blocks to a side.`);
  return { x: (minCX + maxCX + 1) * 8, z: (minCZ + maxCZ + 1) * 8, radius: side * 8, area: [minCX, minCZ, maxCX, maxCZ] };
}

function createVandoraService({ pool, accounts, readBody, sendJson, sendJsonCompressed, recordSystemLog = async () => {} }) {
  const map = createXaeroRegionMapService({ pool, recordSystemLog, tables: TABLES });
  const serverOf = account => serverKey(`${account.host}:${account.port || 25565}`);

  async function accountOf(id) {
    const list = await accounts();
    const account = id ? list.find(item => item.id === String(id)) : list[0];
    if (!account) throw Object.assign(new Error(id ? 'This bot cannot explore.' : 'There is no bot yet.'), { statusCode: 404 });
    return { account, list };
  }

  async function getState(url) {
    const { account, list } = await accountOf(url.searchParams.get('accountId'));
    const server = serverOf(account);
    // A little back: what was still being written at the last look
    const since = Math.max(0, (Number(url.searchParams.get('since')) || 0) - 10_000);
    const [scan, finds, tiles, pcs, clock] = await Promise.all([
      pool.query('SELECT * FROM vandora_scans WHERE account_id = $1::uuid', [account.id]),
      pool.query(
        `SELECT id, kind, name, item_count, label, details, x, y, z, found_at FROM vandora_finds
         WHERE server = $1 AND dimension = $2 ORDER BY found_at DESC, id DESC LIMIT $3`, [server, DIMENSION, MAX_FINDS]),
      pool.query(
        `SELECT level, x, z, (EXTRACT(EPOCH FROM updated_at) * 1000)::bigint AS version FROM vandora_region_tiles
         WHERE server = $1 AND dimension = $2 AND updated_at > to_timestamp($3 / 1000.0) ORDER BY level DESC LIMIT $4`, [server, DIMENSION, since, MAX_TILES]),
      pool.query('SELECT id, name, private_map, last_used_at FROM area_explorer_tokens WHERE account_id IS NULL AND revoked_at IS NULL ORDER BY last_used_at DESC NULLS LAST, id'),
      pool.query('SELECT (EXTRACT(EPOCH FROM NOW()) * 1000)::bigint AS now')
    ]);
    // The bot draws regions in its own process: the zoomed-out ones above them are made while somebody looks
    map.wake();
    const row = scan.rows[0];
    return {
      accounts: list.map(item => ({ id: item.id, username: item.username, isDefault: Boolean(item.isDefault), server: serverOf(item) })),
      accountId: account.id, server, now: Number(clock.rows[0].now),
      scan: row ? {
        id: String(row.id), x: row.x, z: row.z, radius: row.radius, area: areaOf(row), marked: row.min_cx !== null, by: row.requested_by, state: row.state, message: row.message,
        requestedAt: row.requested_at, updatedAt: row.updated_at, progress: row.progress
      } : null,
      finds: finds.rows.map(find => ({
        id: String(find.id), kind: find.kind, name: find.name, count: find.item_count, label: find.label, details: find.details,
        x: find.x, y: find.y, z: find.z, foundAt: find.found_at
      })),
      pcs: pcs.rows.map(pc => ({ id: String(pc.id), name: pc.name, on: pc.private_map, lastUsedAt: pc.last_used_at })),
      tiles: tiles.rows.map(tile => [tile.level, tile.x, tile.z, Number(tile.version)])
    };
  }

  async function startScan(currentUser, body) {
    const { x, z, radius, area } = body.area ? markedArea(body.area) : {
      x: wholeNumber(body.x, 'X', -MAX_COORDINATE, MAX_COORDINATE),
      z: wholeNumber(body.z, 'Z', -MAX_COORDINATE, MAX_COORDINATE),
      radius: wholeNumber(body.radius, 'The radius', MIN_RADIUS, MAX_RADIUS), area: []
    };
    const { account } = await accountOf(body.accountId);
    await pool.query(
      `INSERT INTO vandora_scans (account_id, x, z, radius, requested_by, min_cx, min_cz, max_cx, max_cz) VALUES ($1::uuid, $2, $3, $4, $5, $6, $7, $8, $9)
       ON CONFLICT (account_id) DO UPDATE SET id = nextval('vandora_scan_ids'), x = EXCLUDED.x, z = EXCLUDED.z, radius = EXCLUDED.radius,
         min_cx = EXCLUDED.min_cx, min_cz = EXCLUDED.min_cz, max_cx = EXCLUDED.max_cx, max_cz = EXCLUDED.max_cz,
         requested_by = EXCLUDED.requested_by, requested_at = NOW(), state = 'requested', message = '', progress = '{}'::jsonb, updated_at = NOW()`,
      [account.id, x, z, radius, String(currentUser.username || ''), ...[0, 1, 2, 3].map(i => area[i] ?? null)]
    );
    await recordSystemLog({ category: 'vandora', actor: currentUser.username, message: `Private scan sent to ${account.username}.` });
    return { ok: true };
  }

  /** Takes back a scan the bot has not taken up yet; one under way is stopped as any run is. */
  async function cancelScan(accountId) {
    const { account } = await accountOf(accountId);
    const { rows } = await pool.query(
      `UPDATE vandora_scans SET state = 'stopped', message = 'Taken back before it began.', updated_at = NOW()
       WHERE account_id = $1::uuid AND state = 'requested' RETURNING id`, [account.id]
    );
    return { cancelled: rows.length > 0 };
  }

  /** Whether a PC gets the private map into its Xaero too, by the site token its OnFocus has. */
  async function setPc(currentUser, body) {
    if (!/^\d{1,18}$/.test(String(body.id)) || typeof body.on !== 'boolean') throw invalid('Which PC, and on or off?');
    const { rows } = await pool.query(
      'UPDATE area_explorer_tokens SET private_map = $2 WHERE id = $1 AND account_id IS NULL AND revoked_at IS NULL RETURNING name', [body.id, body.on]
    );
    if (!rows.length) throw Object.assign(new Error('There is no such PC.'), { statusCode: 404 });
    await recordSystemLog({ category: 'vandora', actor: currentUser.username, message: `The private map ${body.on ? 'now goes' : 'no longer goes'} into Xaero on ${rows[0].name}.` });
    return { ok: true };
  }

  /** Forgets the map and the finds of the bot's server. */
  async function erase(currentUser, accountId) {
    const { account } = await accountOf(accountId);
    const server = serverOf(account);
    for (const table of ['vandora_region_dirty', 'vandora_region_tiles', PRIVATE_REGIONS, 'vandora_finds']) await pool.query(`DELETE FROM ${table} WHERE server = $1`, [server]);
    await recordSystemLog({ category: 'vandora', actor: currentUser.username, message: 'The private map and finds were erased.' });
    return { ok: true };
  }

  /** /api/vandora...: for administrators only, checked by the caller. True when the request was one of them. */
  async function handleRequest(req, res, currentUser, url) {
    if (url.pathname === '/api/vandora' && req.method === 'GET') { await sendJsonCompressed(req, res, 200, await getState(url)); return true; }
    if (url.pathname === '/api/vandora/scan' && req.method === 'POST') { sendJson(res, 200, await startScan(currentUser, await readBody(req))); return true; }
    if (url.pathname === '/api/vandora/scan' && req.method === 'DELETE') { sendJson(res, 200, await cancelScan(url.searchParams.get('accountId'))); return true; }
    if (url.pathname === '/api/vandora/data' && req.method === 'DELETE') { sendJson(res, 200, await erase(currentUser, url.searchParams.get('accountId'))); return true; }
    if (url.pathname === '/api/vandora/pc' && req.method === 'POST') { sendJson(res, 200, await setPc(currentUser, await readBody(req))); return true; }
    const tile = url.pathname.match(/^\/api\/vandora\/tiles\/(\d{1,2})\/(-?\d{1,6})\/(-?\d{1,6})\.webp$/);
    if (tile && ['GET', 'HEAD'].includes(req.method)) {
      const scope = { server: serverKey(url.searchParams.get('server')), dimension: DIMENSION };
      await map.sendTile(req, res, scope, Number(tile[1]), Number(tile[2]), Number(tile[3]));
      return true;
    }
    return false;
  }

  return { handleRequest, getState, startScan, cancelScan, setPc, erase, map };
}

module.exports = { createVandoraService, createVandoraStore, MAX_RADIUS, MIN_RADIUS };
