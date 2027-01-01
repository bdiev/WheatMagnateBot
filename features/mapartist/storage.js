'use strict';

// The Mapartist's place in the database, next to its file: containers are
// replaced on a redeploy, and their files may go with them.

const LOAD = `SELECT account.id AS account_id, state.state, runtime.status_payload#>'{modules,mapartist}' AS published, schematic.id, schematic.name, schematic.tiles_x, schematic.tiles_z, schematic.tiles
  FROM bot_accounts account
  LEFT JOIN mapartist_states state ON state.account_id = account.id
  LEFT JOIN bot_account_runtime_state runtime ON runtime.account_id = account.id
  LEFT JOIN mapartist_schematics schematic ON schematic.account_id = account.id`;

// Versions that saved to the file only did publish their status. Older than any
// saved state, and without the numbers of the maps: a map is drawn again
function fromStatus(status) {
  if (!status?.config?.start) return null;
  const { enabled, stage, tile, totalMaps, totalCarpets, schematicId, config } = status;
  return {
    savedAt: 0, config, schematicId,
    job: { enabled, stage: ['lock', 'name', 'store'].includes(stage) ? 'draw' : stage, tile, totalMaps, totalCarpets }
  };
}

function fromRow(row) {
  const state = row?.state || fromStatus(row?.published);
  if (!state) return null;
  // A schematic uploaded since belongs to no saved progress: Start takes it
  const own = row.id != null && String(row.id) === state.schematicId;
  return {
    ...state,
    schematic: own ? { id: String(row.id), name: row.name, tilesX: row.tiles_x, tilesZ: row.tiles_z, tiles: row.tiles } : null
  };
}

/** Saved states of all Mapartists: Map account id -> state. */
async function loadMapartistStates(pool) {
  const { rows } = await pool.query(`${LOAD} WHERE account.role = 'mapartist' AND account.deleted_at IS NULL`);
  return new Map(rows.map(row => [row.account_id, fromRow(row)]).filter(([, state]) => state));
}

function createMapartistStorage(pool, accountId, { initial = null, onError = () => {} } = {}) {
  let queue = Promise.resolve();
  return {
    initial,
    async load() {
      const { rows } = await pool.query(`${LOAD} WHERE account.id = $1::uuid`, [accountId]);
      return fromRow(rows[0]);
    },
    // In order, and never over a newer state of another process: during a
    // redeploy the old and the new one run side by side for a while
    save(state) {
      queue = queue.then(() => pool.query(`INSERT INTO mapartist_states(account_id,state,saved_at) VALUES($1::uuid,$2::jsonb,$3)
        ON CONFLICT(account_id) DO UPDATE SET state=EXCLUDED.state,saved_at=EXCLUDED.saved_at
        WHERE mapartist_states.saved_at <= EXCLUDED.saved_at`, [accountId, JSON.stringify(state), state.savedAt])).catch(onError);
      return queue;
    },
    flush: () => queue,
    /**
     * The first map art of the queue becomes the schematic of this account, in
     * one step with the state that goes on with it: a restart in between
     * neither loses nor skips one. Resolves to the schematic, or null when the
     * queue is empty
     */
    async takeQueued(state) {
      const { rows } = await pool.query(`WITH next AS (
          DELETE FROM mapartist_queue WHERE id=(
            SELECT id FROM mapartist_queue WHERE account_id=$1::uuid ORDER BY position,id LIMIT 1 FOR UPDATE SKIP LOCKED
          ) RETURNING *
        ), taken AS (
          INSERT INTO mapartist_schematics(account_id,name,tiles_x,tiles_z,tiles,counts,uploaded_by)
          SELECT account_id,name,tiles_x,tiles_z,tiles,counts,added_by FROM next
          ON CONFLICT(account_id) DO UPDATE SET id=nextval('mapartist_schematics_id_seq'),name=EXCLUDED.name,tiles_x=EXCLUDED.tiles_x,
            tiles_z=EXCLUDED.tiles_z,tiles=EXCLUDED.tiles,counts=EXCLUDED.counts,uploaded_by=EXCLUDED.uploaded_by,uploaded_at=NOW()
          RETURNING account_id,id,name,tiles_x,tiles_z,tiles
        ), noted AS (
          INSERT INTO mapartist_states(account_id,state,saved_at)
          SELECT account_id,$2::jsonb||jsonb_build_object('schematicId',id::text),$3::bigint FROM taken
          ON CONFLICT(account_id) DO UPDATE SET state=EXCLUDED.state,saved_at=EXCLUDED.saved_at
        )
        SELECT id,name,tiles_x,tiles_z,tiles FROM taken`, [accountId, JSON.stringify(state), state.savedAt]);
      const [row] = rows;
      return row ? { id: String(row.id), name: row.name, tilesX: row.tiles_x, tilesZ: row.tiles_z, tiles: row.tiles } : null;
    },
    // A finished map joins the archive with a copy of its schematic. Safe to
    // repeat. Resolves to false when that schematic is gone
    async archiveMap({ run, schematicId, tile, mapId, at }) {
      const { rowCount } = await pool.query(`INSERT INTO mapart_archive AS archive(account_id,run,name,tiles_x,tiles_z,tiles,maps,started_at,finished_at)
        SELECT account_id,$2::bigint,name,tiles_x,tiles_z,tiles,jsonb_build_object($4::text,$5::jsonb),$6::timestamptz,
          CASE WHEN tiles_x*tiles_z=1 THEN $6::timestamptz END
        FROM mapartist_schematics WHERE account_id=$1::uuid AND id=$3::bigint
        ON CONFLICT(account_id,run) DO UPDATE SET maps=archive.maps||EXCLUDED.maps,
          finished_at=COALESCE(archive.finished_at,CASE
            WHEN (SELECT COUNT(*) FROM jsonb_object_keys(archive.maps||EXCLUDED.maps))>=archive.tiles_x*archive.tiles_z
            THEN EXCLUDED.started_at END)`,
      [accountId, run, schematicId, String(tile), JSON.stringify({ id: mapId, at }), at || new Date().toISOString()]);
      return rowCount > 0;
    }
  };
}

module.exports = { createMapartistStorage, loadMapartistStates };
