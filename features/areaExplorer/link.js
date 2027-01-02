'use strict';

/**
 * The explorer's line to the site. The bots and the site are two processes on
 * one database, so the bot hands its finds, status and map straight to the
 * site's own services here, with no token to copy and nothing over HTTP. What
 * open dashboards should hear of goes through area_explorer_relay, which the
 * site's process reads every second.
 */

const crypto = require('node:crypto');
const { createAreaExplorerService, TOKEN_PREFIX } = require('../../site/area-explorer');
const { createXaeroRegionMapService } = require('../../site/xaero-region-map');
const { createXaeroFilesService } = require('../../site/xaero-files');
const { createVandoraStore } = require('../../site/vandora');

// Regions drawn longer ago than this count as not explored, as for the mod
const MAP_MAX_AGE_DAYS = 182;
const RELAY_KEEP = "INTERVAL '2 minutes'";

const sha256 = text => crypto.createHash('sha256').update(text).digest('hex');

function createExplorerLink({ pool, accountId, name = () => 'Area Explorer', recordSystemLog = async () => {}, onError = () => {} }) {
  let relayed = 0;
  let saving = Promise.resolve();

  function publish(type, payload) {
    relayed += 1;
    const prune = relayed % 100 === 1;
    pool.query('INSERT INTO area_explorer_relay (payload) VALUES ($1::jsonb)', [JSON.stringify(payload)])
      .then(() => prune && pool.query(`DELETE FROM area_explorer_relay WHERE created_at < NOW() - ${RELAY_KEEP}`))
      .catch(onError);
  }

  const finds = createAreaExplorerService({ pool, hashToken: sha256, publish, recordSystemLog });
  const map = createXaeroRegionMapService({ pool, publish, recordSystemLog, rebuild: false });
  const files = createXaeroFilesService({ pool });
  const vandora = createVandoraStore({ pool });

  /** The account's own token, made when it has none (or it was revoked on the site). */
  async function token() {
    const own = () => pool.query(
      `UPDATE area_explorer_tokens SET last_used_at = NOW() WHERE account_id = $1::uuid AND revoked_at IS NULL RETURNING id, name`, [accountId]
    );
    const found = (await own()).rows[0];
    if (found) return found;
    // Nobody is ever given it: only its hash is kept, as of any other
    const secret = TOKEN_PREFIX + crypto.randomBytes(32).toString('base64url');
    await pool.query(
      `INSERT INTO area_explorer_tokens (name, token_hash, token_hint, created_by, account_id)
       VALUES ($1, $2, 'bot', 'WheatMagnateBot', $3::uuid) ON CONFLICT DO NOTHING`, [String(name()).slice(0, 64), sha256(secret), accountId]
    );
    return (await own()).rows[0];
  }

  return {
    /** Everything there is to report; resolves to what the site answers a mod (its commands among it). */
    async report(body) { return finds.ingest(await token(), { commandProtocol: 2, ...body }); },

    putRegion(server, dimension, x, z, png) { return map.putRegion({ server, dimension }, x, z, Date.now(), png); },
    /** The same ground as Xaero keeps it, for the players' own maps. */
    putXaero(server, dimension, x, z, packed) { return files.putChunks(server, dimension, x, z, packed); },
    /** What is still to be told to open maps, before the process ends. */
    flushMap() { map.flushPublish(); },

    /** Calls seen(cx, cz) for each chunk of the area the site's map has. */
    async knownChunks(server, dimension, area, seen) {
      const region = chunk => Math.floor(chunk / 32);
      const { rows } = await pool.query(
        `SELECT x, z, chunk_mask FROM area_explorer_region_tiles
         WHERE server = $1 AND dimension = $2 AND level = 0 AND chunk_mask IS NOT NULL
           AND x BETWEEN $3 AND $4 AND z BETWEEN $5 AND $6 AND source_modified_at > NOW() - make_interval(days => $7)`,
        [server, dimension, region(area.minCX), region(area.maxCX), region(area.minCZ), region(area.maxCZ), MAP_MAX_AGE_DAYS]
      );
      for (const row of rows) {
        const mask = Buffer.from(row.chunk_mask);
        for (let bit = 0; bit < 1024; bit += 1) if (mask[bit >> 3] & (1 << (bit & 7))) seen(row.x * 32 + (bit & 31), row.z * 32 + (bit >> 5));
      }
    },

    /** The highest base number there is, and whether a base is that near already. */
    async baseInfo(server, dimension, x, z, spacing) {
      const near = await pool.query(
        `SELECT 1 FROM area_explorer_finds WHERE server = $1 AND dimension = $2 AND kind = 'BASE'
           AND (x - $3::bigint) * (x - $3::bigint) + (z - $4::bigint) * (z - $4::bigint) <= $5::bigint LIMIT 1`,
        [server, dimension, x, z, spacing * spacing]
      );
      return { highest: Number(await finds.highestBaseNumber(server, dimension)), near: near.rows.length > 0 };
    },

    /** The private scans, which only the Vandora section of the site knows of. */
    vandora: {
      scanRequest: () => vandora.scanRequest(accountId),
      saveScan: (id, report) => vandora.saveScan(accountId, id, report),
      putRegion: vandora.putRegion, putXaero: vandora.putXaero, putFinds: vandora.putFinds, baseInfo: vandora.baseInfo
    },

    async loadRun() {
      return (await pool.query('SELECT state FROM area_explorer_bot_runs WHERE account_id = $1::uuid', [accountId])).rows[0]?.state || null;
    },
    /** In order, and never over a newer one: during a redeploy two processes run side by side. null: no run. */
    saveRun(state) {
      const at = Date.now();
      saving = saving.then(() => pool.query(
        `INSERT INTO area_explorer_bot_runs (account_id, state, saved_at) VALUES ($1::uuid, $2::jsonb, $3)
         ON CONFLICT (account_id) DO UPDATE SET state = EXCLUDED.state, saved_at = EXCLUDED.saved_at
         WHERE area_explorer_bot_runs.saved_at <= EXCLUDED.saved_at`, [accountId, JSON.stringify(state || {}), at]
      )).catch(onError);
      return saving;
    },
    flush: () => saving
  };
}

module.exports = { createExplorerLink };
