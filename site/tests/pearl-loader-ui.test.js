'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname,'..','..');
const html = fs.readFileSync(path.join(root,'site','public','index.html'),'utf8');
const app = fs.readFileSync(path.join(root,'site','public','app.js'),'utf8');
const server = fs.readFileSync(path.join(root,'site','server.js'),'utf8');
const css = () => fs.readFileSync(path.join(root,'site','public','styles.css'),'utf8');
const bot = fs.readFileSync(path.join(root,'bot.js'),'utf8');
const botMigration = fs.readFileSync(path.join(root,'database','migrations','040_pearl_loader.sql'),'utf8');
const siteMigration = fs.readFileSync(path.join(root,'site','migrations','040_pearl_loader.sql'),'utf8');

assert.equal(botMigration,siteMigration,'the bot and site must install the same Pearl Loader schema');
assert.match(html,/name="role"[\s\S]*value="pearl_loader">Pearl Loader/);
assert.match(html,/<fieldset class="pearl-hatch-fields">[\s\S]*id="adminPlayerPearlHatches"/,'the player card has one coordinate block per base');
assert.match(app,/data-pearl-axis="\$\{axis\}"/,'each base block has X, Y and Z inputs');
assert.match(html,/name="pearlKeyword"/,'a Pearl Loader account has a base word');
assert.match(app,/field\.hidden = form\.elements\.role\.value !== 'pearl_loader'/,'the word field shows only for a Pearl Loader');
assert.match(app,/role:data\.get\('role'\)/);
assert.match(app,/if \(Object\.keys\(pearlHatches\)\.length\) patch\.pearlHatches = pearlHatches;/,'only changed bases are saved');
assert.doesNotMatch(server,/Only one bot can have the Pearl Loader role/,'there can be a Pearl Loader per base');
assert.match(server,/already uses the word/,'two loaders cannot share a word');
for (const file of ['101_pearl_loader_bases.sql','104_pearl_loader_ready_time.sql']) {
  assert.equal(fs.readFileSync(path.join(root,'database','migrations',file),'utf8'),fs.readFileSync(path.join(root,'site','migrations',file),'utf8'),
    `the bot and site must install the same ${file}`);
}
assert.match(fs.readFileSync(path.join(root,'site','migrations','101_pearl_loader_bases.sql'),'utf8'),/DROP INDEX IF EXISTS bot_accounts_one_pearl_loader_idx/);
assert.match(server,/account\.role === 'pearl_loader' && account\.authType === 'microsoft'\s*\? await queueBotCommand\(currentUser,'account_sign_in'/,
  'a new Pearl Loader is asked to sign in to Microsoft at once');
assert.match(bot,/\['account_sign_in','account_reauthorize'\]\.includes\(type\)[\s\S]*?multiBotManager\.signIn\(/);
assert.match(server,/Pearl Loader can connect only in response to a player Load request/);
assert.match(bot,/accounts[\s\S]*\.filter\(item => item\.enabled && !item\.isDefault\)[\s\S]*\.filter\(item => item\.role !== PEARL_LOADER_ROLE\)/,
  'Pearl Loader must not auto-start with managed accounts');
const counterMigration = fs.readFileSync(path.join(root,'database','migrations','062_pearl_loader_requests.sql'),'utf8');
assert.equal(counterMigration,fs.readFileSync(path.join(root,'site','migrations','062_pearl_loader_requests.sql'),'utf8'),
  'the bot and site must install the same Pearl Loader counter schema');
assert.match(html,/class="admin-hero-stats"[\s\S]*Pearl loads[\s\S]*id="adminPearlLoads"[\s\S]*id="adminPearlLoadsDetail"/,
  'Control center shows the Pearl Loader counter card');
assert.match(server,/FROM pearl_loader_requests[\s\S]*pearlLoads:/,'admin control state reports Pearl Loader counts');
assert.match(app,/setRollingNumber\('#adminPearlLoads', payload\.pearlLoads\?\.completed\)/);
for (const file of ['093_pearl_chamber_scans.sql','094_pearl_chamber_scan_details.sql']) {
  assert.equal(fs.readFileSync(path.join(root,'database','migrations',file),'utf8'),
    fs.readFileSync(path.join(root,'site','migrations',file),'utf8'),`the bot and site must install the same ${file}`);
}
assert.match(app,/'<\/div><p class="pearl-chamber-status" hidden><\/p>'/,'each base block shows the chamber state under its coordinates');
assert.match(server,/pearlHatches = includeAdminFields\s*\?\s*await withPearlChambers\(/,'the admin player profile carries the chamber state of every base');
assert.match(app,/no_trapdoor: 'No trapdoor'/);
assert.match(bot,/pearlLoaderFeature\?\.scanWithBots\(/,'bots in game keep the chamber scan fresh');
assert.match(bot,/pearlLoaderFeature\?\.remindEmptyChamber\(/,'joining players hear about an empty chamber');
// Pasting "x y z" into one coordinate field fills all three
{
  const source = ['parseCoordinateTriple','pasteCoordinateTriple']
    .map(name => app.match(new RegExp('function ' + name + '\\([\\s\\S]*?\\n\\}'))[0]).join('\n');
  const { parse, paste } = new Function(source + '; return { parse:parseCoordinateTriple, paste:pasteCoordinateTriple };')();
  assert.deepEqual(parse('-120 64 3051'),[-120,64,3051]);
  assert.deepEqual(parse('X: 1, Y: 2, Z: -3'),[1,2,-3]);
  assert.deepEqual(parse('/execute in minecraft:overworld run tp @s -10.50 64.00 20.70 90.00 1.50'),[-11,64,20]);
  assert.equal(parse('64'),null);
  const pasteText = text => {
    const inputs = [0,1,2].map(() => ({ value:'', events:0, dispatchEvent() { this.events += 1; } }));
    let prevented = false;
    inputs[1].closest = () => ({ querySelectorAll:() => inputs });
    paste({ target:inputs[1], clipboardData:{ getData:() => text }, preventDefault() { prevented = true; } });
    return { values:inputs.map(input => input.value), events:inputs.map(input => input.events), prevented };
  };
  assert.deepEqual(pasteText('-120 64 3051'),{ values:['-120','64','3051'],events:[1,1,1],prevented:true });
  assert.deepEqual(pasteText('64'),{ values:['','',''],events:[0,0,0],prevented:false },'a single number pastes as usual');
}
// The Pearl Loader page
assert.match(html,/data-tab="pearl-loader"[^>]*>Pearl Loader</,'the Pearl Loader has its own page in the menu');
assert.match(html,/id="tab-pearl-loader"[\s\S]*id="pearlLoaderBars"[\s\S]*id="pearlLoaderSteps"[\s\S]*id="pearlLoaderQueueNote"[\s\S]*id="pearlChambers"[\s\S]*id="pearlLoaderRecent"/);
assert.match(app,/renderPearlLoaderBars\(data\.loaders \|\| \[\]\)/,'one status line per Pearl Loader');
assert.doesNotMatch(html,/id="pearlLoaderQueue"/,'queues are rare, so there is no separate queue panel');
assert.doesNotMatch(css(),/pearl-hero-sky|pearl-orb|pearl-twinkle/,'the page uses the site look, without the End-sky decoration');
assert.doesNotMatch(html,/adminPearlChambers/,'the chamber list moved out of Control center');
assert.match(app,/NAV_DEFAULT_ORDER = Object\.freeze\(\[[^\]]*'trader', 'pearl-loader'/);
assert.match(server,/NAVIGATION_SECTION_ORDER = Object\.freeze\(\[[^\]]*'trader', 'pearl-loader'/);
assert.match(app,/if \(tab === 'pearl-loader'\) loadPearlLoader\(\)/);
assert.match(server,/url\.pathname === '\/api\/pearl-loader'/);
const pageCode = app.slice(app.indexOf('// Pearl Loader page'), app.indexOf('function resetAdminPlayerPearlHatch'));
assert.doesNotMatch(pageCode,/hatch\.x|hatch\.y|hatch\.z|\.hatch\b/,'the Pearl Loader page never shows coordinates');
const chamberRender = app.slice(app.indexOf('function renderPearlChambers'), app.indexOf('function renderPearlLoader('));
assert.match(chamberRender,/patchPearlRows\(\$\('#pearlChambers'\)/,'chamber rows are updated in place, not rebuilt on every refresh');
assert.match(html,/class="panel pearl-bar"[\s\S]*id="pearlLoaderSteps" class="pearl-dots"[\s\S]*class="panel pearl-nums"/,
  'the compact layout: one status line, then the numbers in a row');
assert.match(html,/<tbody id="pearlChambers">[\s\S]*<\/tbody>[\s\S]*<tbody id="pearlLoaderRecent">[\s\S]*<\/tbody>/,'chambers and requests are tables');
assert.doesNotMatch(chamberRender,/grid\.innerHTML\s*=/,'rebuilding the grid every refresh made the cards blink');
assert.match(bot,/connected && !wasConnected[\s\S]*markConnected\?\.\(account\.id\)/,'a managed account records when it gets into the game');
assert.match(server,/GREATEST\(account\.last_connected_at, runtime\.started_at\) AS last_connected_at/,'the page falls back to the runtime start time');
assert.match(html,/id="pearlChamberFilters" class="chart-controls pearl-filters"[\s\S]*class="chart-range-button active" type="button" data-pearl-filter="all"/,
  'the chamber filters use the same segmented control as the other pages');
assert.match(html,/id="tab-pearl-loader"[^>]*data-pearl-loading="true"/,'the page starts with a loading skeleton');
assert.match(html,/<tbody id="pearlChambers">(<tr class="pearl-skeleton-row"[\s\S]*?<\/tr>){6}<\/tbody>/,'skeleton rows stand in for the chambers');
assert.match(html,/<tbody id="pearlLoaderRecent">(<tr class="pearl-skeleton-row"[\s\S]*?<\/tr>){4}<\/tbody>/,'skeleton rows stand in for the requests');
assert.match(app,/if \(child\.dataset\.pearlKey\) keyed\.set\(child\.dataset\.pearlKey, child\);\s*else child\.remove\(\);/,'the first rows replace the skeleton rows');
assert.match(app,/delete tab\.dataset\.pearlLoading;/,'the skeleton goes once the first data is shown');
{
  // Requests stack per player and result
  const PEARL_OUTCOME_LABELS = { completed:'Loaded', no_pearl:'No pearl', failed:'Failed', cancelled:'Cancelled' };
  const stackPearlRequests = new Function('PEARL_OUTCOME_LABELS', app.slice(app.indexOf('function stackPearlRequests'), app.indexOf('function renderPearlLoaderRecent')) + 'return stackPearlRequests;')(PEARL_OUTCOME_LABELS);
  const at = minutes => new Date(Date.UTC(2026, 10, 25, 12) - minutes * 60_000).toISOString();
  const stacks = stackPearlRequests([
    { username:'bdiev_', outcome:'completed', finishedAt:at(27), durationMs:14_000 },
    { username:'bdiev_', outcome:'cancelled', finishedAt:at(43), durationMs:16_000 },
    { username:'BDIEV_', outcome:'completed', finishedAt:at(56), durationMs:16_000 },
    { username:'Alice', outcome:'completed', finishedAt:at(60), durationMs:30_000 }
  ]);
  assert.deepEqual(stacks.map(stack => [stack.username, stack.outcome, stack.count]),
    [['bdiev_','completed',2], ['bdiev_','cancelled',1], ['Alice','completed',1]], 'one row per player and result, newest first');
}
{
  const phone = css().slice(css().indexOf('/* Phones: everything fits the screen width'));
  assert.match(phone,/\.pearl-table-wrap \{ overflow-x: hidden; \}/,'on phones the tables do not scroll sideways');
  assert.match(phone,/\.pearl-table \{ table-layout: fixed; \}/,'on phones the table columns share the screen width');
  assert.match(phone,/\.pearl-filters \{\s*display: grid;\s*grid-template-columns: repeat\(5, minmax\(0, 1fr\)\);\s*overflow: visible;/,
    'on phones the five chamber filters stay in one row without scrolling');
  assert.match(phone,/\.pearl-filter-long \{ display: none; \}\s*#tab-pearl-loader \.pearl-filter-short \{ display: inline; \}/,'phones use the short labels');
}
assert.match(css(),/\.pearl-table td\.pearl-one-line \{ overflow: hidden; white-space: nowrap; text-overflow: ellipsis;/,
  'on phones the Checked cell stays on one line');
assert.match(app,/: 'other block'\} · \$\{ago\}/,'a wrong hatch shows only the block found there and when');
console.log('Pearl Loader admin UI tests passed.');
