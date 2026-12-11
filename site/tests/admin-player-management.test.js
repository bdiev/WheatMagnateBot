'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  adminPlayerIdentity,
  deleteAdminPlayer,
  getAdminPlayers,
  getPlayerInfoCollectionProgress,
  normalizeAdminPlayerPatch,
  patchAdminPlayer
} = require('../server');

const playerUuid = '11111111-1111-4111-8111-111111111111';
const admin = { id: '7', username: 'SiteAdmin', role: 'admin', status: 'approved' };

const BASE = '00000000-0000-4000-8000-0000000000b1';
const FARM = '00000000-0000-4000-8000-0000000000f1';
const loaders = [
  { id: BASE, username: 'BaseBot', display_name: 'Base Bot', pearl_keyword: 'base' },
  { id: FARM, username: 'FarmBot', display_name: 'Farm Bot', pearl_keyword: 'farm' }
];

function fakeDatabase(player = null) {
  let current = player ? { ...player } : null;
  const statements = [];
  const client = {
    async query(sql, params = []) {
      const compact = String(sql).replace(/\s+/g, ' ').trim();
      statements.push({ sql: compact, params });
      if (['BEGIN', 'COMMIT', 'ROLLBACK'].includes(compact)) return { rows: [], rowCount: 0 };
      if (compact.startsWith('SELECT id,username,player_uuid,last_seen')) {
        return { rows: current ? [{ ...current }] : [], rowCount: current ? 1 : 0 };
      }
      if (compact.startsWith('UPDATE player_activity SET')) {
        const notesMatch = compact.match(/admin_notes=\$(\d+)/);
        const tagsMatch = compact.match(/admin_tags=\$(\d+)/);
        const hatchesMatch = compact.match(/pearl_hatches=\$(\d+)::jsonb/);
        if (notesMatch) current.admin_notes = params[Number(notesMatch[1]) - 1];
        if (tagsMatch) current.admin_tags = params[Number(tagsMatch[1]) - 1];
        if (hatchesMatch) current.pearl_hatches = JSON.parse(params[Number(hatchesMatch[1]) - 1]);
        if (/pearl_hatch_x=NULL,pearl_hatch_y=NULL,pearl_hatch_z=NULL/.test(compact)) {
          current.pearl_hatch_x = current.pearl_hatch_y = current.pearl_hatch_z = null;
        }
        return { rows: [{ ...current }], rowCount: 1 };
      }
      if (compact.startsWith('SELECT id, username, display_name, pearl_keyword FROM bot_accounts')) {
        return { rows: loaders.map(loader => ({ ...loader })), rowCount: loaders.length };
      }
      if (compact.includes('FROM pearl_chamber_scans scan')) return { rows: [], rowCount: 0 };
      if (compact.startsWith('SELECT LOWER(own_name.username)')) {
        return { rows: [{ username_key: 'oldname' }, { username_key: current.username.toLowerCase() }], rowCount: 2 };
      }
      if (compact.startsWith('DELETE FROM player_playtime')) return { rows: [], rowCount: 1 };
      if (compact.startsWith('DELETE FROM player_name_history')) return { rows: [], rowCount: 2 };
      if (compact.startsWith('DELETE FROM nearby_player_sightings')) return { rows: [], rowCount: 1 };
      if (compact.startsWith('DELETE FROM player_activity')) {
        const existed = Boolean(current);
        current = null;
        return { rows: [], rowCount: existed ? 1 : 0 };
      }
      throw new Error(`Unexpected query: ${compact}`);
    },
    release() {}
  };
  return { statements, get player() { return current; }, async connect() { return client; } };
}

async function testAdminEdit() {
  const database = fakeDatabase({
    id: '42', username: 'CurrentName', player_uuid: playerUuid,
    is_online: false, admin_notes: '', admin_tags: [],
    pearl_hatches: { [FARM]: { x:1,y:2,z:3 } }
  });
  const audits = [];
  const result = await patchAdminPlayer(admin, playerUuid, {
    notes: 'Keep an eye on build activity.', tags: ['Builder', 'trusted'],
    pearlHatches: { [BASE]: { x:120,y:64,z:-42 } }
  }, database, entry => audits.push(entry));
  assert.equal(result.player.notes, 'Keep an eye on build activity.');
  assert.deepEqual(result.player.tags, ['Builder', 'trusted']);
  assert.deepEqual(result.player.pearlHatches.map(entry => [entry.keyword, entry.hatch]),
    [['base', { x:120,y:64,z:-42 }], ['farm', { x:1,y:2,z:3 }]], 'a chamber is saved per base; the other base keeps its own');
  const update = database.statements.find(statement => statement.sql.startsWith('UPDATE player_activity SET'));
  assert.match(update.sql, /admin_notes=\$1,admin_tags=\$2::text\[\],pearl_hatches=\$3::jsonb,pearl_hatch_x=NULL/, 'PATCH must update only allowlisted submitted fields');
  assert.deepEqual(audits[0].details.changedFields, ['notes', 'tags', 'pearlHatches']);

  await patchAdminPlayer(admin, playerUuid, { pearlHatches: { [FARM]: null } }, database, () => {});
  assert.deepEqual(database.player.pearl_hatches, { [BASE]: { x:120,y:64,z:-42 } }, 'empty coordinates remove the chamber at that base');

  // A hatch saved before there were several loaders belongs to the only loader
  const legacy = fakeDatabase({
    id: '43', username: 'OldHatch', player_uuid: playerUuid, admin_notes: '', admin_tags: [],
    pearl_hatches: {}, pearl_hatch_x: 5, pearl_hatch_y: 6, pearl_hatch_z: 7
  });
  loaders.splice(1, 1);
  try {
    await patchAdminPlayer(admin, playerUuid, { notes: 'x' }, legacy, () => {});
    const legacyResult = await patchAdminPlayer(admin, playerUuid, { pearlHatches: {} }, legacy, () => {});
    assert.deepEqual(legacyResult.player.pearlHatches[0].hatch, { x:5,y:6,z:7 });
    assert.deepEqual(legacy.player.pearl_hatches, { [BASE]: { x:5,y:6,z:7 } }, 'saving moves the old hatch to its loader');
    assert.equal(legacy.player.pearl_hatch_x, null);
  } finally {
    loaders.push({ id: FARM, username: 'FarmBot', display_name: 'Farm Bot', pearl_keyword: 'farm' });
  }
  await assert.rejects(
    patchAdminPlayer(admin, playerUuid, { pearlHatches: { '00000000-0000-4000-8000-000000000099': { x:1,y:2,z:3 } } }, database, () => {}),
    error => error.statusCode === 409, 'coordinates are saved only for a Pearl Loader'
  );
  assert.doesNotMatch(JSON.stringify(audits[0]), /Keep an eye/, 'audit logs must not include note contents');
}

async function testEditValidationAndAuthorization() {
  assert.deepEqual(normalizeAdminPlayerPatch({ tags: ['Builder', 'builder'] }), { tags: ['Builder'] });
  assert.throws(() => normalizeAdminPlayerPatch({ username: 'ForgedName' }), /cannot be edited/);
  assert.throws(() => normalizeAdminPlayerPatch({ notes: 123 }), /Notes must be text/);
  assert.throws(() => normalizeAdminPlayerPatch({ tags: ['bad/tag'] }), /Each tag must be/);
  assert.deepEqual(normalizeAdminPlayerPatch({ pearlHatches:{ [BASE]:{x:'10',y:64,z:-20} } }), { pearlHatches:{ [BASE]:{x:10,y:64,z:-20} } });
  assert.deepEqual(normalizeAdminPlayerPatch({ pearlHatches:{ [BASE]:null } }), { pearlHatches:{ [BASE]:null } });
  assert.throws(() => normalizeAdminPlayerPatch({ pearlHatches:{ [BASE]:{x:'',y:64,z:-20} } }), /integer X, Y and Z/);
  assert.throws(() => normalizeAdminPlayerPatch({ pearlHatches:{ base:{x:1,y:64,z:-20} } }), /invalid Pearl Loader/);
  assert.throws(() => normalizeAdminPlayerPatch({ pearlHatch:{x:1,y:64,z:-20} }), /cannot be edited/);
  assert.deepEqual(adminPlayerIdentity(playerUuid), { type: 'uuid', value: playerUuid });
  assert.deepEqual(adminPlayerIdentity('42'), { type: 'id', value: '42' });
  assert.throws(() => adminPlayerIdentity('CurrentName'), error => error.statusCode === 404);
  await assert.rejects(
    patchAdminPlayer({ username: 'Member', role: 'user', status: 'approved' }, playerUuid, { notes: 'no' }, {}),
    error => error.statusCode === 403
  );
}

async function testDeleteAndRelations() {
  const database = fakeDatabase({
    id: '42', username: 'CurrentName', player_uuid: playerUuid,
    is_online: false, admin_notes: 'private', admin_tags: ['tag']
  });
  const audits = [];
  const result = await deleteAdminPlayer(admin, playerUuid, database, entry => audits.push(entry));
  assert.equal(result.ok, true);
  assert.equal(database.player, null);
  assert.deepEqual(result.deleted, { playtime: 1, aliases: 2, nearbySightings: 1, profile: 1 });
  assert.deepEqual(audits[0].details.preserved, [
    'game_chat_messages', 'whitelist', 'ignored_users', 'site_whisper_messages', 'player_session_events'
  ]);
  const sql = database.statements.map(statement => statement.sql).join('\n');
  assert.match(sql, /DELETE FROM player_playtime/);
  assert.match(sql, /DELETE FROM player_name_history/);
  assert.match(sql, /DELETE FROM nearby_player_sightings/);
  assert.doesNotMatch(sql, /DELETE FROM game_chat_messages|DELETE FROM whitelist|DELETE FROM ignored_users/);
  assert.equal(database.statements.at(-1).sql, 'COMMIT');
}

async function testDeleteGuardsAndMissingPlayer() {
  await assert.rejects(
    deleteAdminPlayer({ username: 'Member', role: 'user', status: 'approved' }, playerUuid, {}),
    error => error.statusCode === 403
  );
  await assert.rejects(deleteAdminPlayer(admin, playerUuid, fakeDatabase(), () => {}), error => error.statusCode === 404);
  await assert.rejects(deleteAdminPlayer(admin, 'not-a-uuid', fakeDatabase(), () => {}), error => error.statusCode === 404);
}

async function testAdminPlayerSortingAndOptimizedQuery() {
  const calls = [];
  const database = {
    async query(sql, params) {
      // The Pearl Loader list is not part of the player query being checked
      if (/FROM bot_accounts/.test(sql)) return { rows: [] };
      const callIndex = calls.length;
      calls.push({ sql: String(sql).replace(/\s+/g, ' ').trim(), params });
      return {
        rows: callIndex === 0
          ? Array.from({ length: 7 }, (_, index) => ({ id: index + 1, username: `Player${index + 1}`, total_seconds: index }))
          : []
      };
    }
  };
  const sorted = await getAdminPlayers(
    admin,
    new URL('https://example.test/api/admin/players?query=bad&sort=joindate&direction=desc&limit=6&offset=12'),
    database
  );
  assert.equal(sorted.players.length, 6);
  assert.equal(sorted.players[1].playtime, '1s', 'sub-minute playtime must remain visible in player cards');
  assert.deepEqual(
    { query: sorted.query, sort: sorted.sort, direction: sorted.direction, limit: sorted.limit, offset: sorted.offset, hasMore: sorted.hasMore },
    { query: 'bad', sort: 'joindate', direction: 'desc', limit: 6, offset: 12, hasMore: true }
  );
  assert.deepEqual(calls[0].params, ['bad', 7, 12]);
  assert.match(calls[0].sql, /WITH candidate_players AS MATERIALIZED/);
  assert.match(calls[0].sql, /ORDER BY pa\.registration_at DESC NULLS LAST/);
  assert.match(calls[0].sql, /LEFT JOIN player_playtime pt_uuid[\s\S]*LEFT JOIN player_playtime pt_name/);
  assert.match(calls[0].sql, /chat_uuid ON candidate\.player_uuid IS NOT NULL[\s\S]*chat_name ON candidate\.player_uuid IS NULL/);
  assert.doesNotMatch(calls[0].sql, /message\.player_uuid=candidate\.player_uuid\)\s+OR/);

  const normalized = await getAdminPlayers(
    admin,
    new URL('https://example.test/api/admin/players?sort=DROP%20TABLE&direction=sideways'),
    database
  );
  assert.equal(normalized.sort, 'playtime');
  assert.equal(normalized.direction, 'asc');
  assert.equal(normalized.limit, 8);
  assert.equal(normalized.offset, 0);
  assert.equal(normalized.hasMore, false);
  assert.deepEqual(calls[1].params, ['', 9, 0]);
  assert.match(calls[1].sql, /ORDER BY total_seconds ASC,LOWER\(pa\.username\) ASC/);

  const seen = await getAdminPlayers(
    admin,
    new URL('https://example.test/api/admin/players?sort=seen&direction=asc'),
    database
  );
  assert.equal(seen.sort, 'seen');
  assert.match(calls[2].sql, /ORDER BY pa\.last_seen DESC NULLS FIRST,LOWER\(pa\.username\) ASC/);
  assert.match(calls[2].sql, /ORDER BY candidate\.last_seen DESC NULLS FIRST,LOWER\(candidate\.username\) ASC/);

  const uuid = await getAdminPlayers(
    admin,
    new URL('https://example.test/api/admin/players?sort=uuid&direction=desc'),
    database
  );
  assert.equal(uuid.sort, 'uuid');
  assert.equal(uuid.direction, 'desc');
  assert.match(calls[3].sql, /ORDER BY pa\.player_uuid DESC NULLS LAST,LOWER\(pa\.username\) ASC/);
  assert.match(calls[3].sql, /ORDER BY candidate\.player_uuid DESC NULLS LAST,LOWER\(candidate\.username\) ASC/);

  const uuidMissingFirst = await getAdminPlayers(
    admin,
    new URL('https://example.test/api/admin/players?sort=uuid&direction=asc'),
    database
  );
  assert.equal(uuidMissingFirst.sort, 'uuid');
  assert.equal(uuidMissingFirst.direction, 'asc');
  assert.match(calls[4].sql, /ORDER BY pa\.player_uuid ASC NULLS FIRST,LOWER\(pa\.username\) ASC/);
  assert.match(calls[4].sql, /ORDER BY candidate\.player_uuid ASC NULLS FIRST,LOWER\(candidate\.username\) ASC/);

  const messages = await getAdminPlayers(
    admin,
    new URL('https://example.test/api/admin/players?sort=messages&direction=desc'),
    database
  );
  assert.equal(messages.sort, 'messages');
  assert.equal(messages.direction, 'desc');
  assert.match(calls[5].sql, /chat_counts_uuid AS MATERIALIZED/);
  assert.match(calls[5].sql, /chat_counts_name AS MATERIALIZED/);
  assert.match(calls[5].sql, /ORDER BY total_messages DESC,LOWER\(pa\.username\) ASC/);
  assert.match(calls[5].sql, /ORDER BY candidate\.total_messages DESC,LOWER\(candidate\.username\) ASC/);
  assert.doesNotMatch(calls[5].sql, /FROM game_chat_messages message/, 'message sorting must reuse the pre-pagination aggregates');
}

async function testPlayerInfoCollectionProgress() {
  let statement = null;
  const progress = await getPlayerInfoCollectionProgress({
    async query(sql) {
      statement = String(sql).replace(/\s+/g, ' ').trim();
      return { rows: [{
        total_players: 120,
        remaining_players: 17,
        missing_playtime: 3,
        missing_messages: 7,
        missing_join_date: 11,
        missing_last_seen: 5,
        missing_players: [
          { username:'bdiev_',playtime:true,messages:true,joinDate:true,lastSeen:true },
          { username:'PlayerTwo',playtime:false,messages:true,joinDate:false,lastSeen:true }
        ]
      }] };
    }
  });
  assert.deepEqual(progress, {
    totalPlayers: 120,
    remainingPlayers: 17,
    completedPlayers: 103,
    missing: { playtime: 3, messages: 7, joinDate: 11, lastSeen: 5 },
    missingCommands: [
      { metric:'playtime',username:'bdiev_',command:'!pt bdiev_' },
      { metric:'joinDate',username:'bdiev_',command:'!jd bdiev_' },
      { metric:'lastSeen',username:'bdiev_',command:'!seen bdiev_' },
      { metric:'messages',username:'bdiev_',command:'!messages bdiev_' },
      { metric:'lastSeen',username:'PlayerTwo',command:'!seen PlayerTwo' },
      { metric:'messages',username:'PlayerTwo',command:'!messages PlayerTwo' }
    ]
  });
  assert.match(statement, /FROM player_activity activity UNION ALL SELECT whitelist_player\.username/,
    'progress must include activity and whitelist-only players');
  assert.match(statement, /UNION ALL SELECT playtime\.username[\s\S]*FROM player_playtime playtime/,
    'progress must include playtime-only players');
  assert.match(statement, /missing_playtime OR missing_messages OR missing_join_date OR missing_last_seen/,
    'a player must remain pending while any collected metric is missing');
  assert.match(statement, /candidate\.registration_at IS NULL[\s\S]*candidate\.registration_at >= candidate\.last_seen/,
    'a registration timestamp equal to or later than last seen must require a fresh !jd lookup');
  assert.match(statement, /observation\.metric = 'joinDate'[\s\S]*observation\.imported = TRUE[\s\S]*AS missing_join_date/,
    'a successfully imported !jd response must remove its lookup card');
  assert.match(statement, /JSONB_AGG\(JSONB_BUILD_OBJECT\([\s\S]*'playtime'[\s\S]*'messages'[\s\S]*'joinDate'[\s\S]*'lastSeen'[\s\S]*LIMIT 100/,
    'the admin response must include every missing metric for a bounded player list');
}

function testArchitectureAndUiContracts() {
  const root = path.resolve(__dirname, '..', '..');
  const serverSource = fs.readFileSync(path.join(root, 'site', 'server.js'), 'utf8');
  const databaseSource = fs.readFileSync(path.join(root, 'database', 'index.js'), 'utf8');
  const appSource = fs.readFileSync(path.join(root, 'site', 'public', 'app.js'), 'utf8');
  const stylesSource = fs.readFileSync(path.join(root, 'site', 'public', 'styles.css'), 'utf8');
  const htmlSource = fs.readFileSync(path.join(root, 'site', 'public', 'index.html'), 'utf8');
  const databaseMigration = fs.readFileSync(path.join(root, 'database', 'migrations', '023_player_admin_metadata.sql'), 'utf8');
  const siteMigration = fs.readFileSync(path.join(root, 'site', 'migrations', '023_player_admin_metadata.sql'), 'utf8');
  const databaseListIndexes = fs.readFileSync(path.join(root, 'database', 'migrations', '024_admin_player_list_indexes.sql'), 'utf8');
  const siteListIndexes = fs.readFileSync(path.join(root, 'site', 'migrations', '024_admin_player_list_indexes.sql'), 'utf8');
  const databaseLookupExclusions = fs.readFileSync(path.join(root, 'database', 'migrations', '042_player_info_lookup_exclusions.sql'), 'utf8');
  const siteLookupExclusions = fs.readFileSync(path.join(root, 'site', 'migrations', '042_player_info_lookup_exclusions.sql'), 'utf8');
  const databaseLookupExclusionReasons = fs.readFileSync(path.join(root, 'database', 'migrations', '043_player_info_lookup_exclusion_reasons.sql'), 'utf8');
  const siteLookupExclusionReasons = fs.readFileSync(path.join(root, 'site', 'migrations', '043_player_info_lookup_exclusion_reasons.sql'), 'utf8');
  assert.equal(databaseMigration, siteMigration, 'bot and site must migrate the same player metadata fields');
  assert.equal(databaseListIndexes, siteListIndexes, 'bot and site must install the same admin-list indexes');
  assert.equal(databaseLookupExclusions, siteLookupExclusions, 'bot and site must install the same unavailable-lookup exclusions');
  assert.equal(databaseLookupExclusionReasons, siteLookupExclusionReasons, 'bot and site must install the same lookup-exclusion reasons');
  assert.match(databaseLookupExclusions, /reason IN \('user_not_found', 'join_date_null'\)/,
    'fresh databases must allow null join-date exclusions');
  assert.match(databaseLookupExclusionReasons, /DROP CONSTRAINT IF EXISTS player_info_lookup_exclusions_reason_check[\s\S]*reason IN \('user_not_found', 'join_date_null'\)/,
    'existing databases must expand the exclusion-reason constraint');
  assert.match(serverSource, /getPlayerProfile\(url, \{ includeAdminFields = false[,} ]/, 'the existing player GET must be reused');
  assert.match(serverSource, /MINECRAFT_UUID_PATTERN[\s\S]*type: 'uuid'/, 'UUID must remain the primary admin identity');
  assert.match(serverSource, /preserved: \['game_chat_messages'/, 'shared history preservation must be explicit and auditable');
  assert.match(databaseSource, /admin_notes = COALESCE[\s\S]*admin_tags = ARRAY/, 'UUID reconciliation must preserve admin-managed metadata');
  assert.match(databaseSource, /INSERT INTO player_activity \(username, player_uuid/, 'a returning UUID player must be recreated by normal tracking');
  assert.match(htmlSource, /id="adminPlayersSearch"[\s\S]*id="adminPlayersSort"[\s\S]*id="adminPlayersDirection"[\s\S]*id="adminPlayersScroller"[\s\S]*id="adminPlayersList"[\s\S]*id="adminPlayersScrollStatus"/);
  assert.match(htmlSource, /id="adminPlayerInfoCollection"[^>]*role="status"/,
    'the Minecraft Players panel must expose information collection progress');
  assert.match(htmlSource, /option value="playtime">Playtime<[\s\S]*option value="nickname">Nickname<[\s\S]*option value="uuid">UUID<[\s\S]*option value="joindate">Join date<[\s\S]*option value="seen">Seen<[\s\S]*option value="messages">Messages</, 'all requested player sort fields must be available');
  assert.match(htmlSource, /id="adminPlayerDeleteModal"[\s\S]*role="alertdialog"/);
  assert.match(appSource, /Object\.keys\(patch\)\.length/, 'the frontend must build a partial patch');
  assert.match(appSource, /state\.adminPlayers = state\.adminPlayers\.filter/, 'delete must remove the card without reloading the page');
  assert.match(appSource, /classList\.toggle\('menu-open', menu\.open\)/, 'an open actions menu must elevate its entire card');
  assert.match(appSource, /document\.addEventListener\('pointerdown', closeAdminPlayerMenus, true\)/, 'clicking or tapping outside a player menu must close it');
  assert.match(appSource, /menu\.contains\(event\.target\)[\s\S]*menu\.removeAttribute\('open'\)/, 'interactions inside the active player menu must not close it');
  assert.match(appSource, /new URLSearchParams\(\{[\s\S]*sort: state\.adminPlayersSort,[\s\S]*direction: state\.adminPlayersDirection,[\s\S]*limit: String\(state\.adminPlayersLimit\),[\s\S]*offset:/, 'sorting and pagination must happen on the server');
  assert.match(appSource, /adminPlayersLimit:\s*12/,
    'the initial player page must fill the scroller without many small requests');
  assert.match(appSource, /state\.adminPlayersLoading \|\| state\.adminPlayersRetryTimer[\s\S]*state\.adminPlayersPendingLoad = requestedLoad/,
    'overlapping player refreshes must be collapsed into the newest pending request');
  assert.match(appSource, /adminPlayersRefresh'\)\?\.addEventListener\('click',[\s\S]*loadAdminPlayers\(\{ showLoading: false, preserveScroll: true \}\)/,
    'manual refresh must retain existing player cards and their scroll position while loading');
  assert.match(appSource, /adminPlayersAppending:\s*false[\s\S]*const loadingMore = state\.adminPlayersLoading && state\.adminPlayersAppending/,
    'the pagination status must not appear during a background refresh');
  assert.match(appSource, /response\.headers\.get\('Retry-After'\)[\s\S]*error\.retryAfterSeconds/,
    'API errors must retain the server retry delay');
  assert.match(appSource, /err\?\.status === 429[\s\S]*adminPlayersRetryTimer = setTimeout[\s\S]*Retrying in \$\{retryAfterSeconds\} seconds/,
    'a rate-limited player list must retry automatically instead of remaining empty');
  assert.match(appSource, /else if \(loaded && !pendingLoad\)[\s\S]*requestAnimationFrame\(maybeLoadMoreAdminPlayers\)/,
    'failed pagination must not recursively issue more requests');
  assert.match(appSource, /function loadAdminPlayerInfoCollection[\s\S]*\/api\/admin\/player-info-collection/,
    'the expensive information summary must load independently from player cards');
  assert.doesNotMatch(appSource.match(/async function loadAdminPlayers\([\s\S]*?\n}\n\nfunction adminPlayerIdentityMarkup/)?.[0] || '', /includeInfoCollection/,
    'a slow information summary must not make the player-card request fail');
  assert.match(serverSource, /\/api\/admin\/player-info-collection[\s\S]*getPlayerInfoCollectionProgress/,
    'the server must expose the information summary independently from the player list');
  assert.match(appSource, /function renderAdminPlayerInfoCollection[\s\S]*players still missing information[\s\S]*Missing values/,
    'the frontend must show the remaining player count and metric breakdown');
  assert.match(serverSource, /prefix:'!pt'[\s\S]*prefix:'!jd'[\s\S]*prefix:'!seen'[\s\S]*prefix:'!messages'/,
    'the API must create commands for all four player information metrics');
  assert.match(serverSource, /player_info_lookup_exclusions exclusion[\s\S]*lookup_available[\s\S]*WHERE player\.lookup_available/,
    'Discord usernames reported as not found must be omitted from missing lookups');
  assert.match(appSource, /function renderAdminPlaytimeCommands[\s\S]*joinDate[\s\S]*progress\.missingCommands[\s\S]*pt\|jd\|seen\|messages/,
    'suspicious join dates returned by the API must render as !jd command cards');
  assert.match(appSource, /function renderAdminPlaytimeCommands[\s\S]*\^!\(\?:pt\|jd\|seen\|messages\)[\s\S]*data-copy-playtime-command/,
    'the Player Data card must render every supported lookup command');
  assert.match(appSource, /admin-player-avatar[^\n]*accountHeadUrl\(player\.username, player\.uuid\)[^\n]*loading="lazy" decoding="async"/, 'player cards must use the UUID-aware cached avatar proxy and asynchronous decoding');
  assert.match(appSource, /admin-player-avatar-button[^>]*data-admin-player-action="view"[^>]*data-player-key/, 'clicking a player avatar must open the profile');
  assert.match(appSource, /admin-player-name-button[^>]*data-admin-player-action="view"[^>]*data-player-key/, 'clicking a player nickname must open the profile');
  assert.match(appSource, /adminPlayersScroller'[\s\S]*addEventListener\('scroll', maybeLoadMoreAdminPlayers/, 'scrolling must progressively load the next server page');
  assert.match(appSource, /insertAdjacentHTML\('beforeend', markup\)/, 'new cards must append without rebuilding loaded cards');
  assert.match(appSource, /player_joined[\s\S]*player_left[\s\S]*loadAdminPlayers\(\{ showLoading: false, preserveScroll: true \}\)/, 'join and leave refreshes must preserve the admin player scroll position');
  assert.match(appSource, /type === 'player_info_updated'[\s\S]*admin-player-info-collection'[\s\S]*loadAdminPlayerInfoCollection\(\{ force: true \}\)/,
    'imported player values must force completed lookup cards to disappear without a page reload');
  assert.match(appSource, /if \(tab === 'admin'\)[\s\S]*loadAdminPlayerInfoCollection\(\{ force: true \}\)/,
    'opening Admin must bypass a stale throttled information summary');
  assert.match(appSource, /admin-player-info'[\s\S]*preserveScroll: true \}\), 2_000\)/,
    'bursts of player updates must be coalesced before refreshing the admin list');
  assert.match(appSource, /adminPlayerInfoCollectionPending[\s\S]*refreshDelay = 750[\s\S]*adminPlayerInfoCollectionTimer/,
    'rapid player-information events must be coalesced without delaying lookup-card removal for a full polling interval');
  assert.match(appSource, /else if \(reconcile\)[\s\S]*existingCards[\s\S]*adminPlayerCardSignature[\s\S]*list\.insertBefore/, 'background refreshes must reconcile keyed cards instead of rebuilding the scrolling list');
  assert.match(appSource, /function updateAdminPlayerCard[\s\S]*data-admin-player-status[\s\S]*data-admin-player-stat[\s\S]*field\.textContent !== String\(value\)/, 'live player values must update inside stable cards without reloading avatars or menus');
  assert.match(appSource, /refreshedByKey[\s\S]*previousPlayers\.map[\s\S]*refreshedPlayers\.forEach/, 'background player refreshes must retain the visible card order');
  assert.match(appSource, /liveScrollTop = scroller\?\.scrollTop[\s\S]*renderAdminPlayers\(state\.adminPlayers, \{ reconcile: true \}\)[\s\S]*scroller\.scrollTop !== liveScrollTop/, 'background player refreshes must preserve the live scroll position captured after the request');
  const adminPlayerLoaderSource = appSource.match(/async function loadAdminPlayers\([\s\S]*?\n}\n\nfunction adminPlayerIdentityMarkup/)?.[0] || '';
  assert.doesNotMatch(adminPlayerLoaderSource, /previousScrollTop/, 'a completed background request must not restore a stale scroll position captured before the request');
  assert.match(stylesSource, /\.admin-players-scroller\s*\{[^}]*max-height:[^;]+;[^}]*overflow-y:auto;/, 'the player card area must stay compact and scroll internally');
  assert.match(stylesSource, /\.admin-player-info-progress\s*\{[^}]*max-width:100%[^}]*white-space:normal;/,
    'the information progress indicator must wrap safely on narrow screens');
  assert.match(stylesSource, /\.admin-player-card\.menu-open\s*\{[^}]*z-index:100/, 'the active player card must render above later cards');
  assert.match(stylesSource, /\.admin-player-avatar-button\s*\{[^}]*grid-column:1;[^}]*min-width:52px!important;/, 'the clickable avatar must stay inside its grid column');
  assert.match(stylesSource, /\.admin-player-card-main\s*\{[^}]*grid-column:2;[^}]*grid-row:1;/, 'the nickname must occupy a separate grid column from the avatar');
  assert.match(stylesSource, /\.admin-player-name-button\s*\{[^}]*line-height:1\.35;/,
    'player nicknames must leave enough vertical space for underscores and glyph descenders');
  assert.match(stylesSource, /\.admin-player-name-button\s*\{[^}]*border-radius:0!important;/,
    'player nicknames must not be clipped by the global rounded button mask');
  assert.match(stylesSource, /\.admin-player-name-button\s*\{[^}]*user-select:text;[^}]*-webkit-user-select:text;/,
    'player nicknames must remain selectable despite also opening the profile on click');
  assert.match(appSource, /async function loadAdminPlayers[\s\S]*?hasActiveTextSelectionWithin\(list\)[\s\S]*?admin-player-selection[\s\S]*?await fetchJson[\s\S]*?hasActiveTextSelectionWithin\(list\)[\s\S]*?admin-player-selection/,
    'player-card refreshes must defer before and after fetching while card text is selected');
  assert.match(appSource, /async function handleAdminPlayerAction[\s\S]*?hasActiveTextSelectionWithin\(button\.closest\('\.admin-player-card'\)\)[\s\S]*?return;/,
    'drag-selecting a player nickname must not trigger the profile action on mouse release');
  assert.doesNotMatch(appSource.match(/async function confirmAdminPlayerDelete\(\)[\s\S]*?\n}/)?.[0] || '', /location\.reload/);
}

(async () => {
  await testAdminEdit();
  await testEditValidationAndAuthorization();
  await testDeleteAndRelations();
  await testDeleteGuardsAndMissingPlayer();
  await testAdminPlayerSortingAndOptimizedQuery();
  await testPlayerInfoCollectionProgress();
  testArchitectureAndUiContracts();
  console.log('Admin Minecraft player management tests passed.');
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
