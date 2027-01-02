'use strict';

/**
 * The map the Area Explorer bots draw, as Xaero's World Map keeps it on a
 * player's PC: region files of format 6.8, as World Map 1.40 to 1.46 saves
 * them. OnFocus takes them from here with its site token and merges them into
 * the player's own map, as it does from a second PC.
 *
 * A region is stored chunk by chunk (see features/areaExplorer/xaero.js for a
 * chunk's record), each with a palette of its own: a chunk seen again simply
 * takes the place of its old record. Only when a PC asks for it is it made into
 * a file, with one palette for the whole region.
 */

const zlib = require('node:zlib');

const FORMAT = 6 << 16 | 8;
const REGION_CHUNKS = 32;
const PIXELS = 256;
const SURFACE = 0x7fffffff;
const CAVE_DEPTH = 30; // Xaero's own default, unused on the surface
const NOT_GRASS = 1;
const HAS_OVERLAYS = 2;
const HAS_BIOME = 0x100000;
const NEW_STATE = 0x200000;
const NEW_BIOME = 0x400000;
const HAS_TOP = 0x1000000;
const OVERLAY_NEW_STATE = 1024;
// Kept for a PC to fetch this long, and no more of it than this
const KEEP_DAYS = 30;
const KEEP_BYTES = 2 * 1024 ** 3;
const DIMENSIONS = ['overworld', 'the_nether', 'the_end'];
const PUBLIC = 'area_explorer_xaero_regions';
// Vandora's private scans: only for the PCs an administrator picked
const PRIVATE = 'vandora_xaero_regions';

/** Records kept one after another, each with its length before it. */
function packRecords(records) {
  return zlib.deflateSync(Buffer.concat([...records].flatMap(record => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(record.length);
    return [length, record];
  })), { level: 6 });
}

/** A region's records by chunk: x * 32 + z in it. */
function unpackRecords(packed) {
  const records = new Map();
  if (!packed) return records;
  const data = zlib.inflateSync(packed);
  for (let at = 0; at < data.length;) {
    const length = data.readUInt32BE(at);
    const record = data.subarray(at + 4, at + 4 + length);
    records.set(record[0] * REGION_CHUNKS + record[1], record);
    at += 4 + length;
  }
  return records;
}

/** The records of both, the newer ones over the older. */
function mergeRecords(older, newer) {
  return packRecords(new Map([...unpackRecords(older), ...unpackRecords(newer)]).values());
}

/** One pass over a record: calls pixel({ state, height, top, light, biome, overlays }) for each of its 256. */
function readRecord(record, pixel) {
  let at = 2;
  const states = [];
  for (let left = record[at++]; left > 0; left -= 1) {
    const length = record.readUInt16BE(at);
    states.push(record.subarray(at + 2, at + 2 + length));
    at += 2 + length;
  }
  const biomes = [];
  for (let left = record[at++]; left > 0; left -= 1) {
    const length = record.readUInt16BE(at);
    biomes.push(record.subarray(at, at + 2 + length));
    at += 2 + length;
  }
  for (let i = 0; i < PIXELS; i += 1) {
    const overlays = [];
    const count = record[at + 7];
    for (let k = 0; k < count; k += 1) {
      const from = at + 8 + k * 3;
      overlays.push({ state: record[from] === 255 ? null : states[record[from]], light: record[from + 1], opacity: record[from + 2] });
    }
    pixel({ state: states[record[at]], height: record.readInt16BE(at + 1), top: record.readInt16BE(at + 3), light: record[at + 5], biome: biomes[record[at + 6]], overlays });
    at += 8 + count * 3;
  }
}

/** region.xaero: the file itself, before it is zipped. */
function regionFile(packed) {
  const records = unpackRecords(packed);
  let out = Buffer.allocUnsafe(1 << 20);
  let size = 0;
  const room = bytes => { if (size + bytes > out.length) out = Buffer.concat([out, Buffer.allocUnsafe(Math.max(out.length, bytes))]); };
  const byte = value => { room(1); out[size] = value & 255; size += 1; };
  const int = value => { room(4); out.writeInt32BE(value | 0, size); size += 4; };
  const raw = bytes => { room(bytes.length); bytes.copy(out, size); size += bytes.length; };
  const palette = new Map();
  const biomePalette = new Map();
  // Written in full the first time, by its number from then on
  const entry = (map, key, bytes, index) => { if (index === undefined) { raw(bytes); map.set(key, map.size); } else int(index); };

  byte(255);
  int(FORMAT);
  for (let tx = 0; tx < 8; tx += 1) {
    for (let tz = 0; tz < 8; tz += 1) {
      const tiles = Array.from({ length: 16 }, (_, i) => records.get((tx * 4 + (i >> 2)) * REGION_CHUNKS + tz * 4 + (i & 3)));
      if (!tiles.some(Boolean)) continue;
      byte(tx << 4 | tz);
      for (const record of tiles) {
        if (!record) { int(-1); continue; }
        readRecord(record, ({ state, height, top, light, biome, overlays }) => {
          const grass = !state.length;
          const key = grass ? null : state.toString('latin1');
          const index = palette.get(key);
          const biomeKey = biome.toString('latin1');
          const biomeIndex = biomePalette.get(biomeKey);
          let params = (grass ? 0 : NOT_GRASS) | (overlays.length ? HAS_OVERLAYS : 0) | light << 8 | (height & 255) << 12 | HAS_BIOME
            | (top === height ? 0 : HAS_TOP) | (height >> 8 & 15) << 25;
          if (!grass && index === undefined) params |= NEW_STATE;
          if (biomeIndex === undefined) params |= NEW_BIOME;
          int(params);
          if (!grass) entry(palette, key, state, index);
          if (top !== height) byte(top);
          if (overlays.length) {
            byte(overlays.length);
            for (const overlay of overlays) {
              const overlayKey = overlay.state?.toString('latin1');
              const overlayIndex = overlay.state ? palette.get(overlayKey) : undefined;
              int((overlay.state ? NOT_GRASS : 0) | overlay.light << 4 | overlay.opacity << 11 | (overlay.state && overlayIndex === undefined ? OVERLAY_NEW_STATE : 0));
              if (overlay.state) entry(palette, overlayKey, overlay.state, overlayIndex);
            }
          }
          entry(biomePalette, biomeKey, biome, biomeIndex);
        });
        byte(1); // how the world was read
        int(SURFACE); // not a cave's map
        byte(CAVE_DEPTH);
      }
    }
  }
  return out.subarray(0, size);
}

/** A zip with one file in it. */
function zipOne(name, data) {
  const body = zlib.deflateRawSync(data, { level: 6 });
  const title = Buffer.from(name);
  const common = Buffer.alloc(26);
  common.writeUInt16LE(20, 0);
  common.writeUInt16LE(8, 4); // deflated
  common.writeUInt16LE(0x21, 8); // the first of January 1980
  common.writeUInt32LE(zlib.crc32(data), 10);
  common.writeUInt32LE(body.length, 14);
  common.writeUInt32LE(data.length, 18);
  common.writeUInt16LE(title.length, 22);
  const signature = value => { const out = Buffer.alloc(4); out.writeUInt32LE(value); return out; };
  const local = Buffer.concat([signature(0x04034b50), common, title, body]);
  const central = Buffer.concat([signature(0x02014b50), Buffer.from([20, 0]), common, Buffer.alloc(14), title]);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(local.length, 16);
  return Buffer.concat([local, central, end]);
}

/** The x_z.zip Xaero would have saved of the region. */
const regionZip = packed => zipOne('region.xaero', regionFile(packed));

// One server under two names: a PC joins by one of them, a bot by the other
const SAME_SERVER = Object.freeze({ 'oldfrog.org': 'oldfag.org' });

/** One name for a server, whatever a PC or a bot calls it: case, the default port and a play. in front aside. */
function serverKey(name) {
  const [host, port] = String(name ?? '').replace(/[\u0000-\u001F\u007F]/g, '').trim().slice(0, 128).toLowerCase().split(':');
  const bare = /^[\d.]+$/.test(host) ? host : host.split('.').filter(Boolean).slice(-2).join('.');
  return (SAME_SERVER[bare] || bare) + (port && port !== '25565' ? `:${port}` : '');
}

function createXaeroFilesService({ pool, authenticate, enforceRateLimit, sendJson, sendError }) {
  let puts = 0;

  /** Chunks a bot drew: over the same chunks drawn before, next to the others of their region. */
  async function putChunks(server, dimension, x, z, packed, { modifiedMs = Date.now(), table = PUBLIC } = {}) {
    const key = [serverKey(server), dimension, x, z];
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [JSON.stringify(['xaero-file', table, ...key])]);
      const stored = (await client.query(
        `SELECT data FROM ${table} WHERE server = $1 AND dimension = $2 AND x = $3 AND z = $4`, key
      )).rows[0];
      await client.query(
        `INSERT INTO ${table} (server, dimension, x, z, data, modified_ms) VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (server, dimension, x, z) DO UPDATE SET data = EXCLUDED.data, modified_ms = EXCLUDED.modified_ms`,
        [...key, stored ? mergeRecords(Buffer.from(stored.data), packed) : packed, modifiedMs]
      );
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally { client.release(); }
    puts += 1;
    if (puts % 200 === 1) await prune({ table });
  }

  /** Lets go of what the PCs had long enough to fetch, and of the oldest past the size allowed. */
  async function prune({ now = Date.now(), keepBytes = KEEP_BYTES, table = PUBLIC } = {}) {
    await pool.query(
      `DELETE FROM ${table} WHERE modified_ms < $1 OR (server, dimension, x, z) IN (
         SELECT server, dimension, x, z FROM (
           SELECT server, dimension, x, z, SUM(octet_length(data)) OVER (ORDER BY modified_ms DESC, server, dimension, x, z) AS total
           FROM ${table}) sized WHERE total > $2)`,
      [now - KEEP_DAYS * 86_400_000, keepBytes]
    );
  }

  const tablesFor = withPrivate => (withPrivate ? [PUBLIC, PRIVATE] : [PUBLIC]);

  /** [dimension, x, z, modifiedMs] of each region there is. */
  async function listRegions(server, { withPrivate = false } = {}) {
    const all = tablesFor(withPrivate).map(table => `SELECT dimension, x, z, modified_ms FROM ${table} WHERE server = $1`).join(' UNION ALL ');
    // One made of two is newer than either, or a PC that has the one would not ask for it again
    const { rows } = await pool.query(
      `SELECT dimension, x, z, MAX(modified_ms) + COUNT(*) - 1 AS modified_ms FROM (${all}) regions GROUP BY dimension, x, z ORDER BY modified_ms DESC`, [serverKey(server)]
    );
    return rows.map(row => [row.dimension, row.x, row.z, Number(row.modified_ms)]);
  }

  /** The region's zip, or null. */
  async function regionFileOf(server, dimension, x, z, { withPrivate = false } = {}) {
    const all = tablesFor(withPrivate).map(table => `SELECT data, modified_ms FROM ${table} WHERE server = $1 AND dimension = $2 AND x = $3 AND z = $4`).join(' UNION ALL ');
    const parts = (await pool.query(`${all} ORDER BY modified_ms`, [serverKey(server), dimension, x, z])).rows.map(row => Buffer.from(row.data));
    return parts.length ? regionZip(parts.length > 1 ? mergeRecords(...parts) : parts[0]) : null;
  }

  /** The mod's routes, answering as the OnFocus of a second PC does (its ShareServer): true when the request was one of them. */
  async function handleModRequest(req, res, url) {
    const index = url.pathname === '/api/area-explorer/mod/share/regions';
    const region = url.pathname.match(/^\/api\/area-explorer\/mod\/share\/regions\/(\w+)\/(-?\d{1,6})\/(-?\d{1,6})$/);
    if (!index && !region) return false;
    if (req.method !== 'GET') { sendError(res, 405, 'Use GET.'); return true; }
    const token = await authenticate(req);
    if (!token) { sendError(res, 401, 'A valid Area Explorer token is required.'); return true; }
    if (!enforceRateLimit(req, res, 'area_explorer_share', `token:${token.id}`, { limit: 1200, windowMs: 60_000 })) return true;
    const server = serverKey(url.searchParams.get('server'));
    const withPrivate = token.private_map === true;
    if (!server) { sendError(res, 400, 'server is required.'); return true; }
    if (index) { sendJson(res, 200, { regions: await listRegions(server, { withPrivate }) }); return true; }
    const file = DIMENSIONS.includes(region[1]) ? await regionFileOf(server, region[1], Number(region[2]), Number(region[3]), { withPrivate }) : null;
    if (!file) { sendError(res, 404, 'There is no such region.'); return true; }
    res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Length': file.length, 'Cache-Control': 'no-store' });
    res.end(file);
    return true;
  }

  return { putChunks, prune, listRegions, regionFileOf, handleModRequest };
}

module.exports = { PRIVATE_REGIONS: PRIVATE, createXaeroFilesService, serverKey, mergeRecords, packRecords, readRecord, regionFile, regionZip, unpackRecords };
