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
    job: { enabled, stage: ['lock', 'store'].includes(stage) ? 'draw' : stage, tile, totalMaps, totalCarpets }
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
    flush: () => queue
  };
}

module.exports = { createMapartistStorage, loadMapartistStates };
