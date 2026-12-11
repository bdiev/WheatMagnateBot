'use strict';

process.env.DATABASE_URL ||= 'postgres://localhost/pearl-loader-page-test';
const assert = require('node:assert/strict');
const { getPearlLoaderState } = require('../server');

const admin = { id:1, username:'admin', role:'admin' };
const BASE = '00000000-0000-4000-8000-0000000000b1';
const FARM = '00000000-0000-4000-8000-0000000000f1';

function fakeDatabase() {
  return {
    async query(sql) {
      if (/FROM bot_status_snapshots/.test(sql)) {
        const alice = {
          active:true, username:'Alice', mode:'load', stage:'awaiting_yes', startedAt:'2026-11-25T09:59:00.000Z',
          hatch:{ x:123, y:64, z:-456 },
          queue:[{ username:'Bob', position:1, requestedAt:'2026-11-25T09:59:30.000Z', expiresAt:'2026-11-25T10:14:30.000Z' }]
        };
        return { rows:[{ observed_at:'2026-11-25T10:00:00.000Z', pearl_loader:{
          ...alice, accountId:BASE, loaders:[{ accountId:BASE, ...alice }, { accountId:FARM, active:false }]
        } }] };
      }
      if (/FROM bot_accounts account/.test(sql)) {
        return { rows:[
          { id:BASE, username:'PearlBot', display_name:'Pearl Bot', pearl_keyword:'Base', runtime_status:'connected', last_connected_at:'2026-11-25T09:59:10.000Z' },
          { id:FARM, username:'FarmBot', display_name:'Farm Bot', pearl_keyword:'farm', runtime_status:'stopped', last_connected_at:null }
        ] };
      }
      if (/AS recent_total/.test(sql)) {
        return { rows:[{ completed:8, today:2, total:10, recent_total:10, recent_completed:8, recent_failed:1, average_ms:42_000 }] };
      }
      if (/ORDER BY finished_at DESC/.test(sql)) {
        return { rows:[{ username:'Carol', outcome:'completed', finished_at:'2026-11-25T09:00:00.000Z', duration_ms:40_000 }] };
      }
      if (/generate_series/.test(sql)) return { rows:[{ day:'2026-11-25', completed:2, total:3 }] };
      if (/DISTINCT ON/.test(sql)) {
        return { rows:[
          { username:'Zed', player_uuid:null, is_online:false, pearl_hatches:{ [FARM]:{ x:1, y:2, z:3 } } },
          { username:'alice', player_uuid:null, is_online:true, pearl_hatches:{ [BASE]:{ x:123, y:64, z:-456 }, [FARM]:{ x:7, y:64, z:-8 } } }
        ] };
      }
      if (/FROM UNNEST/.test(sql)) {
        return { rows:[{ hatch_x:123, hatch_y:64, hatch_z:-456, pearl_present:true, hatch_found:true, block_name:'oak_trapdoor', checked_at:'2026-11-25T09:58:00.000Z' }] };
      }
      throw new Error(`Unexpected query: ${sql}`);
    }
  };
}

(async () => {
  await assert.rejects(getPearlLoaderState({ id:2, username:'guest', role:'user' }, fakeDatabase()));
  const state = await getPearlLoaderState(admin, fakeDatabase());
  assert.deepEqual(state.loaders.map(loader => [loader.displayName, loader.keyword]), [['Pearl Bot','base'], ['Farm Bot','farm']],
    'every Pearl Loader is listed with its word');
  const [base, farm] = state.loaders;
  assert.equal(base.live.active, true);
  assert.equal(base.live.stage, 'awaiting_yes');
  assert.deepEqual(base.live.queue.map(entry => entry.username), ['Bob']);
  assert.equal(farm.live.active, false, 'each loader shows its own work');
  assert.equal(state.totals.completed, 8);
  assert.equal(state.totals.averageMs, 42_000);
  assert.deepEqual(state.chambers.map(chamber => [chamber.username, chamber.base, chamber.status]),
    [['alice','base','set'], ['alice','farm','unknown'], ['Zed','farm','unknown']],
    'one row per player and base, sorted by name, each with its state');
  const text = JSON.stringify(state);
  assert.doesNotMatch(text, /123|-456|"hatch"|"x":|"z":/, 'the Pearl Loader page never receives chamber coordinates');
  console.log('Pearl Loader page tests passed.');
  process.exit(0);
})().catch(error => { console.error(error); process.exit(1); });
