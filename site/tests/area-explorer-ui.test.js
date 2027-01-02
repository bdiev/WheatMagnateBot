'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../public/app.js'), 'utf8');
const indexHtml = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');
function functionSource(name) {
  const asyncStart = source.indexOf(`async function ${name}(`);
  const start = asyncStart >= 0 ? asyncStart : source.indexOf(`function ${name}(`);
  const next = source.indexOf('\nfunction ', start + 1);
  const nextAsync = source.indexOf('\nasync function ', start + 1);
  return source.slice(start, Math.min(...[next, nextAsync].filter(index => index >= 0)));
}
function fixture() {
  const ae = { scope: 'test|overworld', kind: '', markerName: '', q: '', offset: 0, total: 0, points: [], view: {}, pointsScope: 'test|overworld', showFinds: true };
  const nodes = new Map();
  const requests = [];
  const node = selector => {
    if (!nodes.has(selector)) nodes.set(selector, {
      innerHTML: '', hidden: false, scrollTop: 150, attributes: {}, dataset: {}, classes: new Set(),
      get classList() { const classes = this.classes; return { toggle() {}, add: name => classes.add(name), remove: name => classes.delete(name), contains: name => classes.has(name) }; },
      // Enough of a DOM for the finds list: what its markup holds
      querySelector(selector) { return this.innerHTML.includes(`class="${selector.slice(1)}`) ? {} : null; },
      setAttribute(key, value) { this.attributes[key] = value; },
      removeAttribute(key) { delete this.attributes[key]; }
    });
    return nodes.get(selector);
  };
  const context = vm.createContext({
    state: { activeTab: 'area-explorer', currentUser: {}, realtimeRefreshTimers: {} }, document: { visibilityState: 'visible' },
    areaExplorerState: () => ae, $: node, $$: () => [], AREA_EXPLORER_PAGE_SIZE: 50,
    AREA_EXPLORER_KIND_LABELS: { BASE: 'Base', MARKER: 'Marker', ITEM: 'Loot', SIGN: 'Sign' },
    AREA_EXPLORER_KIND_ORDER: { SIGN: 0, ITEM: 1, MARKER: 2, BASE: 3 },
    AREA_EXPLORER_MAP_LAYERS: ['BASE', 'END_PORTAL', 'MARKER', 'ITEM', 'SIGN'], AREA_EXPLORER_DEFAULT_LAYERS: ['END_PORTAL'], AREA_EXPLORER_NEARBY_RADIUS: 100,
    areaExplorerScopeParams: params => JSON.stringify({ scope: ae.scope, ...params }),
    areaExplorerMarkerFilter: () => ae.markerName,
    renderAreaExplorerFind: find => find.name,
    revealAreaExplorerFind() {}, renderAreaExplorerPager() {}, areaExplorerInTerritory: () => true, AREA_EXPLORER_NEARBY_DOTS: 12, showAreaExplorerNote(text) { context.note = text; }, bindAreaExplorerMap() {}, fitAreaExplorerMap() {}, queueAreaExplorerMapDraw() {},
    ensureItemIcons: async () => ({}),
    loadXaeroRegionMap: async () => {}, escapeHtml: String,
    renderAreaExplorerStatus() {},
    saveAreaExplorerSetting(key, value) { context.savedSetting = { key, value }; },
    formatNumber: String, AREA_EXPLORER_LOG_PAGE: 50, URLSearchParams,
    queueRealtimeRefresh(key) { context.refreshed = (context.refreshed || []).concat(key); },
    refreshAreaExplorerFromEvent() {}, applyAreaExplorerEvents() {},
    fetchJson: url => new Promise((resolve, reject) => requests.push({ url, resolve, reject })),
    AREA_EXPLORER_SKELETON_DELAY_MS: 180, renderAreaExplorerFindsSkeleton: () => '<li class="area-explorer-skeleton"></li>',
    timers: [], setTimeout(fn, ms) { context.timers.push({ fn, ms }); return context.timers.length; }, clearTimeout(id) { if (id) context.timers[id - 1].fn = () => {}; }
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'public', 'map-mover.js'), 'utf8'), context);
  for (const name of ['renderAreaExplorerMarkerVisibility', 'areaExplorerPointLayer', 'isAreaExplorerPointNearby', 'isAreaExplorerPointVisible', 'setAreaExplorerMarkerKind', 'loadAreaExplorerFinds', 'loadAreaExplorerMap', 'setAreaExplorerFindsVisible', 'selectAreaExplorerFind', 'areaExplorerLiveStatus', 'moveAreaExplorerPlayer', 'areaExplorerPlayerMark', 'applyAreaExplorerLiveStatus', 'loadAreaExplorerLive', 'noteAreaExplorerVersions', 'queueAreaExplorerRefresh', 'areaExplorerListAnchor', 'areaExplorerListIds', 'markAreaExplorerNewFinds', 'setAreaExplorerNewFinds', 'setAreaExplorerNearby', 'areaExplorerNearbyIds', 'stepAreaExplorerNearby', 'renderAreaExplorerNearbyPager', 'showAreaExplorerNearbyPage']) vm.runInContext(functionSource(name), context);
  return { ae, node, requests, context };
}

async function testFindsRaceAndScroll() {
  const { ae, node, requests, context } = fixture();
  const first = context.loadAreaExplorerFinds();
  ae.kind = 'BASE';
  const second = context.loadAreaExplorerFinds();
  requests[1].resolve({ total: 1, finds: [{ name: 'New base' }] });
  await second;
  requests[0].resolve({ total: 80, finds: [{ name: 'Old signs' }] });
  await first;
  const list = node('#areaExplorerFinds');
  assert.equal(list.innerHTML, 'New base', 'late responses must not overwrite a newer filter');
  assert.equal(ae.total, 1);
  assert.equal(list.scrollTop, 0, 'a changed filter starts at the top');
  list.scrollTop = 90;
  const refresh = context.loadAreaExplorerFinds();
  requests[2].resolve({ total: 1, finds: [{ name: 'Updated base' }] });
  await refresh;
  assert.equal(list.scrollTop, 90, 'live updates preserve the reading position');
  const failed = context.loadAreaExplorerFinds();
  requests[3].reject(new Error('offline'));
  await assert.rejects(failed, /offline/);
  assert.equal(list.attributes['aria-busy'], undefined, 'errors must clear the loading state');
  const loading = context.loadAreaExplorerFinds();
  ae.scope = '';
  await context.loadAreaExplorerFinds();
  requests[4].resolve({ total: 1, finds: [{ name: 'Removed scope' }] });
  await loading;
  assert.equal(list.innerHTML, '');
  assert.equal(list.attributes['aria-busy'], undefined);
}

async function testMapRace() {
  const { ae, requests, context } = fixture();
  const first = context.loadAreaExplorerMap();
  ae.kind = 'BASE';
  const second = context.loadAreaExplorerMap();
  requests[1].resolve({ points: [['new', 'BASE', 5, 6]] });
  await second;
  requests[0].resolve({ points: [['old', 'SIGN', 1, 2]] });
  await first;
  assert.equal(ae.points[0].id, 'new', 'map filters must also discard late responses');
}

async function testSelectionRace() {
  const { node, requests, context } = fixture();
  const first = context.selectAreaExplorerFind('same');
  await context.selectAreaExplorerFind(null);
  const second = context.selectAreaExplorerFind('same');
  requests[1].resolve({ find: { name: 'Current details' } });
  await second;
  requests[0].resolve({ find: { name: 'Old details' } });
  await first;
  assert.ok(node('#areaExplorerSelected').innerHTML.includes('Current details'));
  assert.ok(!node('#areaExplorerSelected').innerHTML.includes('Old details'));
}

async function testMarkerVisibility() {
  const { ae, node, requests, context } = fixture();
  const selection = context.selectAreaExplorerFind('base');
  context.setAreaExplorerFindsVisible(false);
  assert.equal(ae.showFinds, false);
  assert.equal(ae.selectedId, null);
  assert.equal(node('#areaExplorerToggleFinds').attributes['aria-label'], 'Show map markers');
  assert.equal(context.savedSetting.value, false);
  requests[0].resolve({ find: { name: 'Hidden base' } });
  await selection;
  assert.equal(node('#areaExplorerSelected').hidden, true, 'hiding markers cancels pending details');
  const focus = context.selectAreaExplorerFind('base');
  assert.equal(ae.showFinds, false, 'choosing a find from the list leaves the other markers hidden');
  assert.equal(context.isAreaExplorerPointVisible({ id: 'base', kind: 'BASE' }), true, 'but shows the chosen one');
  assert.equal(context.isAreaExplorerPointVisible({ id: 'other', kind: 'BASE' }), false);
  requests[1].resolve({ find: { name: 'Focused base', kind: 'BASE' } });
  await focus;
  assert.equal(node('#areaExplorerSelected').hidden, false);
  assert.equal(ae.visibleKinds, undefined, 'the checkboxes stay as they were');
}

function testEndPortalLayer() {
  const { ae, context } = fixture();
  const portal = { id: 'p', kind: 'MARKER', name: 'End Portal' }, spawner = { id: 's', kind: 'MARKER', name: 'Spawner' };
  assert.equal(context.isAreaExplorerPointVisible(portal), true, 'End Portals show by default');
  assert.equal(context.isAreaExplorerPointVisible(spawner), false, 'other markers do not');
  assert.equal(context.isAreaExplorerPointVisible({ id: 'b', kind: 'BASE' }), false, 'nor bases');
  context.setAreaExplorerMarkerKind('MARKER', true);
  assert.deepEqual([...ae.visibleKinds], ['END_PORTAL', 'MARKER']);
  assert.equal(context.isAreaExplorerPointVisible(spawner), true);
  ae.selectedId = 'b';
  assert.equal(context.isAreaExplorerPointVisible({ id: 'b', kind: 'BASE' }), true, 'the picked find shows with its box off');
}

function testNearbyMarkers() {
  const { ae, context } = fixture();
  ae.showFinds = false;
  const near = { id: 'n', kind: 'SIGN', x: 160, z: 280 }, far = { id: 'f', kind: 'SIGN', x: 200, z: 300 };
  ae.nearby = { x: 100, z: 200 };
  assert.equal(context.isAreaExplorerPointVisible(near), true, 'a find within 100 blocks shows, markers hidden or not');
  assert.equal(context.isAreaExplorerPointVisible(far), false, 'one further off does not');
  ae.nearby = null;
  assert.equal(context.isAreaExplorerPointVisible(near), false);
}

async function testNearbyPaging() {
  const { ae, node, requests, context } = fixture();
  ae.points = [
    { id: 'mid', kind: 'SIGN', x: 140, z: 200 },
    { id: 'near', kind: 'SIGN', x: 110, z: 200 },
    { id: 'far', kind: 'MARKER', x: 100, z: 290 },
    { id: 'out', kind: 'SIGN', x: 300, z: 200 }
  ];
  context.setAreaExplorerNearby({ x: 100, z: 200 });
  assert.deepEqual([...ae.nearbyIds], ['near', 'mid', 'far'], 'the finds in the circle, nearest first');
  assert.equal(context.note, '3 finds within 100 blocks');
  assert.equal(ae.selectedId, 'near', 'the nearest opens');
  assert.equal(requests.length, 3, 'every find round the spot is fetched at once');
  const box = node('#areaExplorerSelected');
  const pages = [0, 1, 2].map(i => ({ dataset: { nearbyPage: String(i) }, classes: new Set(), get classList() { const c = this.classes; return { toggle: (n, on) => on ? c.add(n) : c.delete(n) }; } }));
  const count = { innerHTML: '' };
  box.querySelectorAll = selector => selector === '[data-nearby-page]' ? pages : [];
  box.querySelector = selector => selector === '[data-nearby-count]' ? count : null;
  for (const request of requests.splice(0)) {
    const id = decodeURIComponent(request.url.split('/').pop());
    if (id === 'far') request.reject(new Error('gone'));
    else request.resolve({ find: { id, name: id, x: 0, z: 0 } });
  }
  await new Promise(resolve => setImmediate(resolve));
  assert.match(box.innerHTML, /data-area-nearby-step="-1"/);
  assert.equal((box.innerHTML.match(/data-nearby-page=/g) || []).length, 3, 'all pages laid out, so the sheet keeps one size');
  assert.match(box.innerHTML, /No longer on the site/, 'a find gone since says so on its page');
  context.stepAreaExplorerNearby(-1);
  assert.equal(ae.selectedId, 'far', 'back from the first goes round to the last');
  assert.equal(requests.length, 0, 'paging fetches nothing more');
  assert.deepEqual(pages.map(page => page.classes.has('is-active')), [false, false, true], 'only the page paged to shows');
  assert.match(count.innerHTML, /<strong>3<\/strong> of 3/);
  context.stepAreaExplorerNearby(1);
  assert.equal(ae.selectedId, 'near');
  context.setAreaExplorerNearby(null);
  assert.equal(ae.selectedId, null, 'hiding the circle closes the find paged to');
  assert.deepEqual([...ae.nearbyIds], []);
}

async function testLiveTelemetry() {
  const { ae, requests, context } = fixture();
  const live = { tokenId: '1', server: 'test', dimension: 'overworld', online: true, x: 0, z: 0, yaw: 0, updatedAt: '2026-10-05T12:00:01Z' };
  const start = Date.parse(live.updatedAt);
  const report = (seconds, change = {}) => context.moveAreaExplorerPlayer({ ...live, x: seconds * 50, updatedAt: new Date(start + seconds * 1000).toISOString(), ...change }, seconds * 1000);
  for (let second = 0; second <= 5; second += 1) report(second);
  const mark = context.areaExplorerPlayerMark(live, 5000);
  assert.equal(Math.round(mark.x), 140, 'shown a little late, between two reports');
  assert.equal(Math.round(mark.heading / Math.PI * 180), 90, 'it heads east, wherever it looks');
  assert.equal(Math.round(mark.speed), 50);
  assert.ok(mark.active && mark.trail.length === 4 && mark.trail[0].age > mark.trail[3].age, 'its way fades behind it');
  assert.equal(context.areaExplorerPlayerMark(live, 60_000).trail.length, 0, 'the trail expires without new reports');
  assert.equal(context.areaExplorerPlayerMark(live, 60_000).active, false, 'and nothing is drawn over and over');
  report(6, { x: 20_000 });
  report(7, { x: 20_000 });
  assert.equal(context.areaExplorerPlayerMark(live, 8300).trail.some(point => point.gap), true, 'teleports never draw a line across the map');
  assert.equal(Math.round(context.areaExplorerPlayerMark(live, 60_000).heading), 3, 'standing it looks where it looks: yaw zero is south');
  report(8, { dimension: 'the_nether' });
  assert.equal(context.areaExplorerPlayerMark(live, 9300).trail.length, 0, 'trails never cross dimensions');
  report(9, { online: false });
  assert.equal(ae.mover, null);
  assert.equal(context.areaExplorerPlayerMark({ ...live, online: false, yaw: null }).heading, 0, 'old mods retain the default orientation');
  context.applyAreaExplorerLiveStatus(live);
  context.applyAreaExplorerLiveStatus({ ...live, x: 99, updatedAt: '2026-10-05T12:00:00Z' });
  assert.equal(ae.summary.statuses[0].x, 0, 'old telemetry cannot move the player backwards');
  const pending = context.loadAreaExplorerLive();
  await context.loadAreaExplorerLive();
  assert.equal(requests.length, 1, 'slow polling must not accumulate requests');
  requests[0].resolve({ statuses: [{ ...live, x: 25, updatedAt: '2026-10-05T12:00:02Z' }] });
  await pending;
  assert.equal(ae.summary.statuses[0].x, 25);
  context.state.eventSource = { readyState: 1 };
  await context.loadAreaExplorerLive();
  assert.equal(requests.length, 1, 'healthy live SSE avoids redundant polling');

  // Without the live stream, the poll's newest find id tells when the finds and highlights are stale
  context.noteAreaExplorerVersions({ finds: '10', events: '3' });
  assert.equal(context.refreshed, undefined, 'the first versions seen are only remembered');
  context.noteAreaExplorerVersions({ finds: '10', events: '3' });
  assert.equal(context.refreshed, undefined);
  context.noteAreaExplorerVersions({ finds: '12', events: '3' });
  assert.deepEqual(context.refreshed, ['area-explorer'], 'a newer find reloads the section');
  assert.equal(ae.findsDirty, true);
}

/** Fake list items at given heights, for the reading position tests. */
function fakeList(ids, scrollTop) {
  const list = {
    scrollTop,
    getBoundingClientRect: () => ({ top: 100 }),
    querySelectorAll: () => list.items
  };
  list.setIds = next => {
    list.items = next.map((id, index) => ({
      dataset: { findId: id }, classes: [],
      classList: { add(name) { this.owner.classes.push(name); } },
      // 50 px each, the list scrolled by scrollTop
      getBoundingClientRect: () => ({ top: 100 + index * 50 - list.scrollTop, bottom: 150 + index * 50 - list.scrollTop })
    }));
    for (const item of list.items) item.classList.owner = item;
  };
  list.setIds(ids);
  return list;
}

function testReadingPositionKept() {
  const { ae, node, context } = fixture();
  ae.newFindsAbove = 0;
  // Scrolled so find "c" is at the top of the list
  const list = fakeList(['a', 'b', 'c', 'd'], 100);
  const anchor = context.areaExplorerListAnchor(list);
  assert.equal(anchor.id, 'c');
  assert.equal(anchor.offset, 0);
  const shown = context.areaExplorerListIds(list);
  list.setIds(['new1', 'new2', 'a', 'b', 'c', 'd']);
  context.markAreaExplorerNewFinds(list, shown, anchor);
  assert.equal(list.scrollTop, 200, 'two new finds above: scrolled down by their height, "c" stays at the top');
  assert.equal(ae.newFindsAbove, 2);
  assert.equal(node('#areaExplorerNewFinds').hidden, false, 'and a button says how many');
  assert.deepEqual(list.items.filter(item => item.classes.includes('is-new')).map(item => item.dataset.findId), ['new1', 'new2']);

  // At the very top the newest simply show up there
  const top = fakeList(['a', 'b'], 0);
  assert.equal(context.areaExplorerListAnchor(top), null);
  const before = context.areaExplorerListIds(top);
  top.setIds(['new', 'a', 'b']);
  context.markAreaExplorerNewFinds(top, before, null);
  assert.equal(top.scrollTop, 0);
  assert.equal(ae.newFindsAbove, 0);
}

function gestureFixture({ interactive = true } = {}) {
  const ae = { view: { cx: 0, cz: 0, scale: 1 }, showFinds: true, points: [] };
  const listeners = new Map(), timers = new Map();
  let nextTimer = 0;
  const canvas = {
    clientWidth: 400, clientHeight: 400,
    classList: { contains: () => interactive },
    getBoundingClientRect: () => ({ left: 0, top: 0 }),
    setPointerCapture() {},
    addEventListener: (name, listener) => listeners.set(name, listener)
  };
  const nodes = {
    '#areaExplorerMap': canvas,
    '#areaExplorerCursor': { hidden: true },
    '#areaExplorerMapWrap': { classList: { contains: () => interactive } },
    '#areaExplorerMenu': { hidden: true }
  };
  const context = vm.createContext({
    areaExplorerState: () => ae, $: selector => nodes[selector],
    state: { activeTab: 'area-explorer' },
    document: { addEventListener() {} }, window: { addEventListener() {} },
    setTimeout: callback => { const id = ++nextTimer; timers.set(id, callback); return id; },
    clearTimeout: id => timers.delete(id),
    AREA_EXPLORER_MAX_SCALE: 16,
    clampAreaExplorerView() {}, queueAreaExplorerMapDraw() {}, noteAreaExplorerViewMoved() {},
    openAreaExplorerMenu(x, z) { context.menuAt = [x, z]; }, closeAreaExplorerMenu() {},
    selectAreaExplorerFind: async id => { context.selections = (context.selections || []).concat(id); },
    areaExplorerInTerritory: () => true, areaExplorerToScreen: () => [200, 200],
    isAreaExplorerPointVisible: () => true,
    setBanner: message => { throw new Error(message); }
  });
  vm.runInContext(functionSource('zoomAreaExplorerMap'), context);
  vm.runInContext(functionSource('areaExplorerHitAt'), context);
  vm.runInContext(functionSource('bindAreaExplorerMap'), context);
  context.bindAreaExplorerMap();
  const send = (type, id, x, y = 200) => listeners.get(type)({
    pointerId: id, pointerType: 'touch', button: 0, clientX: x, clientY: y
  });
  const hold = () => { for (const callback of [...timers.values()]) callback(); timers.clear(); };
  return { ae, context, timers, send, hold, listeners };
}

function testTouchGestures() {
  let f = gestureFixture({ interactive: false });
  f.send('pointerdown', 1, 200);
  assert.equal(f.timers.size, 1, 'embedded map supports holding for actions');
  f.send('pointermove', 1, 230);
  f.send('pointerup', 1, 230);
  assert.equal(f.ae.view.cx, -30, 'one finger pans the embedded map');
  assert.equal(f.ae.view.scale, 1, 'one finger never changes the map zoom');
  assert.equal(f.context.selections, undefined, 'a map swipe must not select a find');

  f = gestureFixture();
  f.send('pointerdown', 1, 200);
  f.hold();
  assert.deepEqual(f.context.menuAt, [200, 200], 'holding opens actions at the touched point');
  f.send('pointerup', 1, 200);
  assert.equal(f.context.selections, undefined, 'releasing a hold must not select a marker or close the menu');

  f = gestureFixture();
  f.send('pointerdown', 1, 200);
  f.send('pointermove', 1, 220);
  assert.equal(f.timers.size, 0, 'dragging cancels the hold timer');
  f.send('pointerup', 1, 220);
  f.hold();
  assert.equal(f.context.menuAt, undefined);
  assert.equal(f.ae.view.cx, -20);

  f = gestureFixture();
  f.send('pointerdown', 1, 100);
  f.send('pointerdown', 2, 300);
  assert.equal(f.timers.size, 0, 'a second finger cancels the hold timer');
  f.send('pointermove', 1, 120);
  f.send('pointermove', 2, 320);
  assert.ok(Math.abs(f.ae.view.cx) < 0.001, 'two fingers moving together do not pan the map');
  assert.ok(Math.abs(f.ae.view.scale - 1) < 0.001, 'parallel movement preserves zoom');
  f.send('pointermove', 2, 420);
  assert.ok(f.ae.view.scale > 1, 'spreading fingers zooms in');
  f.send('pointerup', 2, 420);
  f.send('pointerup', 1, 120);
  assert.equal(f.context.selections, undefined, 'ending a pinch never selects the point underneath');

  f = gestureFixture();
  f.send('pointerdown', 1, 200);
  f.send('pointercancel', 1, 200);
  f.hold();
  f.send('pointerup', 1, 200);
  assert.equal(f.context.menuAt, undefined, 'cancelled touches never open a delayed menu');
  assert.equal(f.context.selections, undefined);
  f.send('pointerdown', 2, 200);
  f.send('pointerup', 2, 200);
  assert.equal(f.context.selections.length, 1, 'a normal tap still works after cancellation');
}

function testFullscreenEscapePriority() {
  const nodes = new Map(), handlers = [];
  const ae = { liveTimer: 1, showFinds: true };
  const node = selector => {
    if (!nodes.has(selector)) nodes.set(selector, {
      hidden: false, value: '', addEventListener() {}, classList: { contains: () => true }
    });
    return nodes.get(selector);
  };
  const context = vm.createContext({
    areaExplorerState: () => ae, $: node, $$: () => [],
    document: { addEventListener: (name, handler) => { if (name === 'keydown') handlers.push(handler); } },
    setAreaExplorerFindsVisible() {}, renderAreaExplorerExtent() {}, bindAreaExplorerVisibility() {}, bindAreaExplorerSignRemoval() {}, focusAreaExplorerPlayer() {},
    setAreaExplorerFullscreen: on => { context.fullscreen = on; }
  });
  vm.runInContext(functionSource('setupAreaExplorer'), context);
  context.setupAreaExplorer();
  handlers[0]({ key: 'Escape' });
  assert.equal(context.fullscreen, undefined, 'Escape first closes a menu without leaving full screen');
  node('#areaExplorerMenu').hidden = true;
  node('#areaExplorerMarkerFilters').hidden = true;
  ae.areaSelection = { picking: true };
  handlers[0]({ key: 'Escape' });
  assert.equal(context.fullscreen, undefined, 'Escape clears the area selection before leaving full screen');
  ae.areaSelection = null;
  handlers[0]({ key: 'Escape' });
  assert.equal(context.fullscreen, false, 'Escape leaves full screen once overlays have been dismissed');
}

function testMarkerAboveDetails() {
  const ae = { view: { cx: 0, cz: 0, scale: 1 } };
  const canvas = { clientWidth: 400, clientHeight: 400, getBoundingClientRect: () => ({ top: 60 }) };
  let sheetTop = 240;
  const sheet = { hidden: false, getBoundingClientRect: () => ({ top: sheetTop }) };
  const context = vm.createContext({
    areaExplorerState: () => ae, $: selector => selector === '#areaExplorerMap' ? canvas : sheet,
    clampAreaExplorerView() {}, queueAreaExplorerMapDraw() {}, noteAreaExplorerViewMoved() {}
  });
  vm.runInContext(functionSource('areaExplorerToScreen'), context);
  vm.runInContext(functionSource('revealAreaExplorerFind'), context);
  context.revealAreaExplorerFind({ x: 0, z: 0 });
  const [, y] = context.areaExplorerToScreen(ae.view, canvas, 0, 0);
  assert.ok(y >= 64 && y < sheetTop - 60 - 24, 'selected point is visible between the legend and its sheet');
  const previousCentre = ae.view.cz;
  sheetTop = 400;
  context.revealAreaExplorerFind({ x: 0, z: 0 });
  assert.equal(ae.view.cz, previousCentre, 'opening details does not move a marker that is already visible');
}

function testEmbeddedTouch() {
  const f = gestureFixture({ interactive: false });
  let prevented = 0;
  f.send('pointerdown', 1, 100);
  f.send('pointerdown', 2, 300);
  f.send('pointermove', 2, 400);
  assert.equal(f.ae.view.scale, 1.5, 'embedded map pinch changes map zoom');
  f.send('pointerup', 2, 400);
  const afterPinch = f.ae.view.cx;
  f.send('pointermove', 1, 130);
  assert.equal(f.ae.view.cx, afterPinch - 20, 'remaining finger resumes panning at the current zoom');
  assert.equal(f.ae.view.scale, 1.5, 'resuming a one-finger drag does not zoom');
  f.send('pointerup', 1, 130);
  assert.equal(f.context.selections, undefined, 'touch gesture completion cannot select a marker');
  const wheel = { deltaY: -100, clientX: 200, clientY: 200, preventDefault: () => { prevented++; } };
  const before = prevented;
  const scaleBeforeWheel = f.ae.view.scale;
  f.listeners.get('wheel')(wheel);
  assert.equal(prevented, before + 1, 'ordinary wheel zooms the embedded map without Ctrl');
  assert.ok(f.ae.view.scale > scaleBeforeWheel, 'wheel scrolling increases map zoom');
}

function testEyeClickAndHold() {
  const handlers = new Map(), timers = new Map();
  let nextTimer = 0;
  const ae = { showFinds: true };
  const eye = { setPointerCapture() {}, setAttribute() {}, addEventListener: (name, fn) => handlers.set(name, fn) };
  const filters = { hidden: true, addEventListener() {}, querySelector: () => ({ focus() {}, addEventListener() {} }) };
  const context = vm.createContext({
    $: selector => selector === '#areaExplorerToggleFinds' ? eye : filters,
    areaExplorerState: () => ae, document: { addEventListener() {} },
    closeAreaExplorerMenu() {}, renderAreaExplorerMarkerVisibility() {},
    closeAreaExplorerMarkerFilters: () => { filters.hidden = true; },
    setAreaExplorerFindsVisible: show => { ae.showFinds = show; },
    setTimeout: fn => { timers.set(++nextTimer, fn); return nextTimer; }, clearTimeout: id => timers.delete(id)
  });
  vm.runInContext(functionSource('bindAreaExplorerVisibility'), context);
  context.bindAreaExplorerVisibility();
  const press = () => handlers.get('pointerdown')({ button: 0, pointerId: 1, clientX: 100, clientY: 100 });
  press(); handlers.get('pointerup')(); handlers.get('click')();
  assert.equal(ae.showFinds, false, 'short click hides markers');
  assert.equal(filters.hidden, true);
  press(); handlers.get('pointerup')(); handlers.get('click')();
  assert.equal(ae.showFinds, true, 'next short click restores markers');
  press(); for (const fn of [...timers.values()]) fn();
  handlers.get('pointerup')(); handlers.get('click')();
  assert.equal(filters.hidden, false, 'hold opens the marker type selector');
  assert.equal(ae.showFinds, true, 'the click after releasing a hold must not hide markers');
  filters.hidden = true;
  press(); handlers.get('pointercancel')();
  for (const fn of [...timers.values()]) fn();
  assert.equal(filters.hidden, true, 'cancelled holds never open the filter selector');
}

function testLootIcons() {
  const context = vm.createContext({
    state: { itemIcons: {}, itemNameIds: { map: 'filled_map', book_and_quill: 'writable_book' } },
    AREA_EXPLORER_KIND_ICONS: { ITEM: 'chest', SIGN: 'oak_sign', MARKER: 'ender_eye' },
    AREA_EXPLORER_MARKER_ICONS: {}, AREA_EXPLORER_MARKER_MOBS: {}
  });
  for (const name of ['normalizeItemIconKey', 'itemIdForName', 'minecraftIconUrl', 'areaExplorerIconUrl', 'areaExplorerFindIcon']) {
    vm.runInContext(functionSource(name), context);
  }
  for (const name of ['Golden Apple', 'Golden Apple (\uEFF4\uEFF4)', '\u00a76Golden Apple \u00a7f(\u00a7f\uEFF4\u00a7f\uEFF4)',
    'Golden Apple [\u{F0001}]', 'Golden Apple (\u{100001})']) {
    const icon = context.areaExplorerFindIcon({ kind: 'ITEM', name });
    assert.equal(icon.src, '/api/minecraft-icon/item/golden_apple.png', 'resource-pack badges must not select the chest fallback');
  }
  assert.equal(context.areaExplorerFindIcon({ kind: 'ITEM', name: 'Enchanted Golden Apple (\uEFF4)' }).src,
    '/api/minecraft-icon/item/enchanted_golden_apple.png', 'enchanted apples must retain their own icon');
  assert.equal(context.areaExplorerFindIcon({ kind: 'ITEM', name: 'Map (\uEFF4)' }).src,
    '/api/minecraft-icon/item/filled_map.png', 'cleaned names must still resolve item aliases');
  assert.equal(context.areaExplorerFindIcon({ kind: 'SIGN', name: 'Pale Oak Wall Sign' }).src,
    '/api/minecraft-icon/item/pale_oak_sign.png', 'wall signs must retain their standing sign icon');
  context.state.itemIcons.golden_apple = '/items/Golden_Apple.png';
  assert.equal(context.areaExplorerFindIcon({ kind: 'ITEM', name: 'Golden Apple (\uEFF4\uEFF4)' }).src,
    '/items/Golden_Apple.png', 'decorated names must use local item icons when available');
}

function testBannerDesigns() {
  const start = source.indexOf('const BANNER_DYE_COLORS');
  const context = vm.createContext({});
  vm.runInContext(source.slice(start, source.indexOf('/** "Green Banner', start)).replace(/^const /gm, 'var '), context);
  // The digits and caches come in with parseBannerDesign: they follow it
  for (const name of ['parseBannerDesign', 'decodeBannerMask', 'bannerDesignIconUrl']) vm.runInContext(functionSource(name), context);
  const patterns = Object.keys(context.BANNER_PATTERN_MASKS);
  assert.equal(patterns.length, 43, "the shading and every one of the game's 42 patterns besides the base");
  for (const name of patterns) assert.equal(context.decodeBannerMask(name)?.length, 800, `${name} covers the 20x40 face`);
  assert.ok(context.decodeBannerMask('border').slice(0, 20).every(value => value === 63), "a border's top row is all pattern");
  assert.ok(context.decodeBannerMask('border')[21 * 20 + 10] === 0, 'and its middle none');
  const design = context.parseBannerDesign('Green Banner: black straight cross, red triangle top, light gray triangle bottom, orange flower');
  assert.equal(design.base, 'green');
  assert.deepEqual([...design.layers.map(layer => layer.join(':'))], ['black:straight_cross', 'red:triangle_top', 'light_gray:triangle_bottom', 'orange:flower'],
    'every layer keeps its colour, multi-word ones too, in the order put on');
  assert.equal(context.parseBannerDesign('Light Blue Banner: plain').layers.length, 0, 'a plain banner has no layers');
  assert.equal(context.parseBannerDesign('Banner'), null, 'no design without details');
  assert.equal(context.bannerDesignIconUrl('Red Banner: black creeper'), null, 'no picture without a page to draw it on: the item icon stands in');
}

function testMarkerTypes() {
  const { ae, context } = fixture();
  ae.visibleKinds = ['BASE', 'SIGN'];
  const sign = { id: 'sign', kind: 'SIGN' };
  const base = { id: 'base', kind: 'BASE' };
  assert.equal(context.isAreaExplorerPointVisible(sign), true);
  context.setAreaExplorerMarkerKind('SIGN', false);
  assert.equal(context.isAreaExplorerPointVisible(sign), false, 'disabled types are excluded from map drawing and hit testing');
  assert.equal(context.isAreaExplorerPointVisible(base), true);
  context.setAreaExplorerFindsVisible(false);
  context.setAreaExplorerFindsVisible(true);
  assert.deepEqual([...ae.visibleKinds], ['BASE'], 'quick hide/show preserves the chosen types');
  context.setAreaExplorerMarkerKind('BASE', false);
  assert.equal(ae.showFinds, false, 'disabling the final type also hides the eye');
  context.setAreaExplorerFindsVisible(true);
  assert.equal(ae.visibleKinds.length, 5, 'showing an empty selection restores all types');
}

function testLocatePlayer() {
  let live = { x: 123, z: -456, online: true };
  const context = vm.createContext({
    areaExplorerLiveStatus: () => live, areaExplorerPlayerMark: ({ x, z }) => ({ x, z }),
    selectAreaExplorerFind: id => { context.selected = id; },
    focusAreaExplorerMap: (x, z) => { context.focused = [x, z]; },
    showAreaExplorerNote: text => { context.note = text; },
    areaExplorerFoundAgo: () => '5m ago'
  });
  vm.runInContext(functionSource('focusAreaExplorerPlayer'), context);
  context.focusAreaExplorerPlayer();
  assert.deepEqual(context.focused, [123, -456]);
  assert.equal(context.selected, null, 'locating the player closes the selected find sheet');
  live = { ...live, online: false };
  context.focusAreaExplorerPlayer();
  assert.match(context.note, /Last reported position/);
  live = null; context.focused = null;
  context.focusAreaExplorerPlayer();
  assert.equal(context.focused, null, 'unknown positions cannot move the map');
}

function testFavorites() {
  // Each find has a star; the Favorites tab lists the starred ones, its count kept up as stars change
  const buttons = [];
  const button = () => {
    const item = { attributes: { 'aria-label': 'Add to favorites: Elytra ×1', 'aria-pressed': 'false' }, classes: new Set(), title: '' };
    item.classList = { toggle: (name, on) => (on ? item.classes.add(name) : item.classes.delete(name)) };
    item.setAttribute = (key, value) => { item.attributes[key] = String(value); };
    item.getAttribute = key => item.attributes[key];
    buttons.push(item);
    return item;
  };
  const scope = { server: 'test', dimension: 'overworld', favorites: 1 };
  const ae = { scope: 'test|overworld', kind: '' };
  let rendered = 0, reloaded = 0;
  const context = vm.createContext({
    escapeHtml: String, areaExplorerState: () => ae, areaExplorerScopes: () => [scope], CSS: { escape: String },
    $$: () => [button(), button()], renderAreaExplorerScopes() { rendered++; }, loadAreaExplorerFinds: async () => { reloaded++; },
    areaExplorerFindTitle: find => find.name, setBanner() {}
  });
  for (const name of ['renderAreaExplorerFavoriteButton', 'setAreaExplorerFavorite']) vm.runInContext(functionSource(name), context);
  assert.match(context.renderAreaExplorerFavoriteButton({ id: '7', name: 'Elytra', favorite: true }), /data-area-favorite="7" aria-pressed="true"[^>]*title="Remove from favorites"/);
  assert.match(context.renderAreaExplorerFavoriteButton({ id: '7', name: 'Elytra' }), /class="ghost-button area-explorer-favorite" [^>]*aria-pressed="false"/);
  context.setAreaExplorerFavorite('7', true);
  assert.ok(buttons.every(item => item.attributes['aria-pressed'] === 'true' && item.classes.has('is-on')), 'every star of the find lights up');
  assert.equal(buttons[0].attributes['aria-label'], 'Remove from favorites: Elytra ×1');
  assert.deepEqual([scope.favorites, rendered, reloaded], [2, 1, 0], 'the tab count goes up; other tabs keep their list');
  ae.kind = 'FAVORITE';
  context.setAreaExplorerFavorite('7', false);
  assert.deepEqual([scope.favorites, reloaded], [1, 1], 'unstarred in the Favorites tab: the list reloads without it');
  assert.match(functionSource('renderAreaExplorerFind'), /renderAreaExplorerFavoriteButton\(find\)/, 'every find card has its star');
  const html = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');
  assert.match(html, /data-area-kind="FAVORITE"[\s\S]*?data-area-count="FAVORITE"/, 'the Favorites tab, with its count');
}

function testVisitedFavorites() {
  // A favorite visited in game: its star goes off on the open page, for administrators only
  const ae = { kind: 'FAVORITE' }, off = [], on = ['7'];
  const context = vm.createContext({
    areaExplorerState: () => ae, state: { currentUser: { role: 'admin' } }, CSS: { escape: String },
    $: selector => on.some(id => selector.includes(`="${id}"][aria-pressed="true"]`)) || null,
    setAreaExplorerFavorite: (id, favorite) => off.push([id, favorite])
  });
  vm.runInContext(functionSource('noteAreaExplorerUpdate'), context);
  context.noteAreaExplorerUpdate({ unstarred: ['7', '8'] });
  assert.deepEqual([off, ae.findsDirty], [[['7', false]], true], 'only a star that is on goes off, and the Favorites list is loaded again');
  off.length = 0;
  ae.findsDirty = false;
  context.state.currentUser.role = 'user';
  context.noteAreaExplorerUpdate({ unstarred: ['7'] });
  assert.deepEqual([off, ae.findsDirty], [[], false], "another user's stars stay");
}

function testCountsKeepUp() {
  // Steady uploads must not keep pushing the refresh back, so the finds count moves while the mod runs
  const queued = [];
  const context = vm.createContext({ Date, state: { realtimeRefreshTimers: {} }, refreshAreaExplorerFromEvent() {} });
  context.queueRealtimeRefresh = (key, callback, delay) => { queued.push(delay); context.state.realtimeRefreshTimers[key] = 1; };
  vm.runInContext(functionSource('queueAreaExplorerRefresh'), context);
  context.queueAreaExplorerRefresh(180);
  context.queueAreaExplorerRefresh(180);
  context.queueAreaExplorerRefresh(2000);
  assert.deepEqual(queued, [180], 'a refresh on its way is not postponed');
  // Back from the background (or a reconnect): the full sync brings the counts up to date too
  assert.match(functionSource('loadAll'), /activeTab === 'area-explorer'[\s\S]*?loadAreaExplorer\(\{ full: false \}\)/);
  assert.match(functionSource('loadAreaExplorerData'), /summaryRequestId !== requestId\) return/, 'an older summary never replaces a newer one');
  // The first load shows every panel's skeleton, and a failed one doesn't leave them shimmering
  assert.match(functionSource('loadAreaExplorer'), /if \(full && !ae\.everLoaded\) showAreaExplorerSkeletons\(\);[\s\S]*?if \(!ae\.everLoaded\) clearAreaExplorerSkeletons\(\);/);
}

function testPlayerSigns() {
  // The profile's Signs button opens the list of signs with the player's name on them
  assert.match(functionSource('renderPlayerProfile'), /\$\{renderPlayerSignsButton\(profileUsername\)\}/, 'the profile has a Signs button');
  // The button is the count of signs, still opening them; a shimmer until the count is in
  const counts = vm.createContext({ state: {}, escapeHtml: String, formatNumber: value => value.toLocaleString('en-US'), Date });
  for (const name of ['playerSignCount', 'renderPlayerSignsButton']) vm.runInContext(functionSource(name), counts);
  assert.match(counts.renderPlayerSignsButton('Steve'), /data-player-signs="Steve"[^>]*><em class="is-loading-value" data-player-signs-count>-<\/em><\/button>/);
  counts.state.playerSignCounts = new Map([['steve', { total: 1234, at: Date.now() }]]);
  const button = counts.renderPlayerSignsButton('Steve');
  assert.match(button, /data-player-signs="Steve"/);
  assert.match(button, /<em data-player-signs-count>1,234<\/em><\/button>/);
  assert.doesNotMatch(button, /<span/, 'no span: the grid styles those as the card label');
  assert.match(button, /aria-label="Show 1,234 signs with Steve"/);
  assert.match(functionSource('ensurePlayerSignCount'), /signs\?player=\$\{encodeURIComponent\(username\)\}&count=1/);
  assert.match(functionSource('ensurePlayerSignCount'), /PLAYER_SIGN_COUNT_TTL_MS/, 'not fetched on every profile redraw');
  assert.match(functionSource('replacePlayerProfileContent'), /ensurePlayerSignCount\(profile\.username\)/);
  assert.doesNotMatch(source, /<span>Nearby Seen<\/span>/, 'it replaces Nearby Seen');
  assert.match(functionSource('openPlayerSigns'), /content\.innerHTML = renderPlayerSignsSkeleton\(\)/, 'a skeleton while the signs load');
  assert.match(functionSource('openPlayerSigns'), /\/api\/area-explorer\/signs\?player=\$\{encodeURIComponent\(username\)\}/);
  const context = vm.createContext({});
  vm.runInContext(functionSource('highlightPlayerSignName'), context);
  const sign = text => `<pre class="area-explorer-sign"><span class="area-explorer-sign-text">${text}</span></pre>`;
  assert.equal(context.highlightPlayerSignName(sign('Base of steve&#39;s Steven'), 'Steve'), sign('Base of <mark>steve</mark>&#39;s Steven'),
    'the name as a word, any case');
  assert.equal(context.highlightPlayerSignName(sign('say &quot;hi&quot;'), 'quot'), sign('say &quot;hi&quot;'), 'entities are left alone');
  assert.equal(context.highlightPlayerSignName('<span class="area-explorer-find-name">Steve</span>', 'Steve'), '<span class="area-explorer-find-name">Steve</span>',
    'only the sign text is marked');
  // Picked from the list, the sign opens in the Area Explorer once its scope is loaded
  assert.match(functionSource('loadAreaExplorerData'), /pending\.scope === ae\.scope[\s\S]*?focusAreaExplorerMap\(pending\.x, pending\.z\)/);
}

function testMenuHeight() {
  // The right-click menu gives the spot with a fixed Y, in the copied coordinates and the Baritone command
  assert.match(source, /const AREA_EXPLORER_MENU_Y = 325;/);
  const menu = functionSource('openAreaExplorerMenu');
  assert.match(menu, /Copy coordinates \(\$\{x\} \$\{AREA_EXPLORER_MENU_Y\} \$\{z\}\)/);
  assert.match(menu, /`#goto \$\{x\} \$\{AREA_EXPLORER_MENU_Y\} \$\{z\}`/);
}

function testClusters() {
  const ae = { showFinds: true, visibleKinds: ['BASE', 'END_PORTAL', 'MARKER', 'ITEM', 'SIGN'], selectedId: null, nearby: null, extent: 1e9, points: [] };
  const context = vm.createContext({
    Math, Map, Set, Object, areaExplorerState: () => ae, AREA_EXPLORER_DEFAULT_LAYERS: ['END_PORTAL'],
    AREA_EXPLORER_KIND_ORDER: { SIGN: 0, ITEM: 1, MARKER: 2, BASE: 3 },
    areaExplorerInTerritory: () => true,
    isAreaExplorerPointNearby: point => !!ae.nearby && Math.hypot(point.x - ae.nearby.x, point.z - ae.nearby.z) <= 100
  });
  vm.runInContext(source.match(/const AREA_EXPLORER_MERGE_PX = \d+;/)[0].replace('const', 'var'), context);
  vm.runInContext(source.match(/const AREA_EXPLORER_MERGE_MAX_SCALE = [\d.]+;/)[0].replace('const', 'var'), context);
  for (const name of ['areaExplorerPointLayer', 'isAreaExplorerPointVisible', 'areaExplorerPointSize', 'areaExplorerPointZoomFactor', 'areaExplorerVisiblePoints',
    'areaExplorerMergeCell', 'areaExplorerMergedPoints', 'drawAreaExplorerPoints', 'areaExplorerHitAt']) vm.runInContext(functionSource(name), context);

  assert.equal(context.areaExplorerMergeCell(1), 0, 'close in, every find is drawn');
  assert.equal(context.areaExplorerMergeCell(0.05), 64, 'cells a power of two, a few pixels across');
  assert.equal(context.areaExplorerMergeCell(0.04), context.areaExplorerMergeCell(0.035), 'a small zoom keeps the same cells');
  assert.equal(context.areaExplorerPointZoomFactor(1), 1, 'full size close in');
  assert.equal(context.areaExplorerPointZoomFactor(0.001), 0.6, 'a little smaller far out, never tiny');
  // The finds look as they always did: no bubbles, rings or numbers over the map
  assert.doesNotMatch(functionSource('drawAreaExplorerPoints'), /fillText|globalAlpha/);

  ae.points = [
    { id: 'a', kind: 'SIGN', x: 10, z: 10 }, { id: 'b', kind: 'SIGN', x: 20, z: 30 }, { id: 'c', kind: 'BASE', x: 30, z: 20 },
    { id: 'far', kind: 'ITEM', x: 5000, z: 5000 }
  ];
  let visible = context.areaExplorerVisiblePoints();
  const drawn = context.areaExplorerMergedPoints(visible, 128);
  assert.deepEqual([...drawn.map(point => point.id)], ['a', 'c', 'far'], 'one find of a kind a cell, every kind kept');
  assert.equal(context.areaExplorerMergedPoints(visible, 128), drawn, 'worked out once a level');
  assert.equal(context.areaExplorerVisiblePoints(), visible, 'kept while nothing changes');

  // The picked find is always drawn
  ae.selectedId = 'a';
  visible = context.areaExplorerVisiblePoints();
  assert.deepEqual([...visible.alone.map(point => point.id)], ['a']);
  assert.equal(context.areaExplorerMergedPoints(visible, 128)[0].id, 'b', 'the next sign stands for the cell');
  ae.selectedId = null;

  // Drawn and hit
  const calls = { fill: 0 };
  const ctx = new Proxy({}, { get: (target, name) => name in target ? target[name] : name === 'fill' ? () => { calls.fill += 1; } : () => {}, set: (target, name, value) => { target[name] = value; return true; } });
  const colors = { SIGN: '#1', ITEM: '#2', MARKER: '#3', BASE: '#4', bg: '#0', text: '#f', signOutline: '#5' };
  context.drawAreaExplorerPoints(ctx, { cx: 0, cz: 0, scale: 0.05 }, colors, 800, 600);
  assert.equal(context.areaExplorerHitAt(400 + 5000 * 0.05, 300 + 5000 * 0.05, 10).id, 'far');
  assert.equal(context.areaExplorerHitAt(10, 10, 10), null);
  context.drawAreaExplorerPoints(ctx, { cx: 0, cz: 0, scale: 2 }, colors, 800, 600);
  assert.equal(context.areaExplorerHitAt(400 + 30 * 2, 300 + 20 * 2, 10).id, 'c');

  // 77,000 finds crowded round a base, zoomed out: a few thousand drawn, not 77,000, and fast once worked out
  ae.points = Array.from({ length: 77_000 }, (unused, i) => ({ id: String(i), kind: ['SIGN', 'ITEM', 'MARKER', 'BASE'][i % 4], x: (i * 7919) % 30_000 - 15_000, z: (i * 104_729) % 30_000 - 15_000 }))
    .sort((a, b) => context.AREA_EXPLORER_KIND_ORDER[a.kind] - context.AREA_EXPLORER_KIND_ORDER[b.kind]); // as the page sorts them
  const far = { cx: 0, cz: 0, scale: 0.004 };
  context.drawAreaExplorerPoints(ctx, far, colors, 800, 600);
  assert.ok(ae.drawnHits.length < 10_000, `merged instead of every find (${ae.drawnHits.length} drawn)`);
  calls.fill = 0;
  const started = performance.now();
  for (let frame = 0; frame < 20; frame++) context.drawAreaExplorerPoints(ctx, { ...far, cx: frame * 100 }, colors, 800, 600);
  const perFrame = (performance.now() - started) / 20;
  assert.ok(perFrame < 25, `panning redraws quickly (${perFrame.toFixed(1)} ms a frame)`);
  assert.ok(calls.fill <= 20 * 4, `one fill a kind (${calls.fill / 20} a frame)`);
  // The drawn finds are a picture reused while the view stays: the live trail's redraws skip them
  assert.match(functionSource('drawAreaExplorerPointsLayer'), /if \(layer\.key !== key \|\| layer\.visible !== visible\)/);
  assert.match(source, /drawAreaExplorerPointsLayer\(ctx, view, colors, width, height, ratio\);/);
}

async function testLoadingSkeletons() {
  const { ae, node, requests, context } = fixture();
  const list = node('#areaExplorerFinds');
  // Nothing shown yet: the skeleton at once
  const first = context.loadAreaExplorerFinds();
  assert.equal(list.innerHTML, '<li class="area-explorer-skeleton"></li>', 'an empty list shows its skeleton straight away');
  requests[0].resolve({ total: 1, finds: [{ name: 'Base #1' }] });
  await first;
  assert.equal(list.innerHTML, 'Base #1');

  // Finds showing: another list waits a moment before its skeleton, so a quick answer doesn't flash
  list.innerHTML = '<li class="area-explorer-find">Base #1</li>';
  ae.kind = 'SIGN';
  const second = context.loadAreaExplorerFinds();
  assert.equal(context.timers.at(-1).ms, 180);
  assert.match(list.innerHTML, /Base #1/, 'what was there stays for now');
  context.timers.at(-1).fn();
  assert.match(list.innerHTML, /area-explorer-skeleton/, 'then the skeleton, if the answer is slow');
  requests[1].reject(new Error('down'));
  await assert.rejects(second, /down/);
  assert.match(list.innerHTML, /Could not load the finds/, 'a failed load never leaves the skeleton shimmering');

  // The same list refreshed keeps what it shows
  list.innerHTML = 'Signs';
  ae.renderedFindsQuery = context.areaExplorerScopeParams({ kind: 'SIGN', name: '', q: '', sort: undefined, limit: 50, offset: 0 });
  const timersBefore = context.timers.length;
  const third = context.loadAreaExplorerFinds();
  assert.equal(context.timers.length, timersBefore, 'no skeleton for a refresh');
  assert.equal(list.innerHTML, 'Signs');
  requests[2].resolve({ total: 0, finds: [] });
  await third;

  // The map: its skeleton while another scope's finds come in, gone once they're in or failed
  const wrap = node('#areaExplorerMapWrap');
  ae.scope = 'test|the_nether';
  const map = context.loadAreaExplorerMap();
  assert.ok(wrap.classes.has('is-loading'), "another scope's map loads under its skeleton");
  requests[3].resolve({ points: [] });
  await map;
  assert.ok(!wrap.classes.has('is-loading'));
  const again = context.loadAreaExplorerMap();
  assert.ok(!wrap.classes.has('is-loading'), 'the same scope reloads with no skeleton');
  requests[4].resolve({ points: [] });
  await again;
}

function testSectorGrid() {
  const context = vm.createContext({ escapeHtml: String, formatNumber: String });
  vm.runInContext(source.slice(source.indexOf('const AREA_EXPLORER_SECTOR_CELLS'), source.indexOf('function renderAreaExplorerStatus(')), context);
  const html = context.renderAreaExplorerSectors({ cols: 3, rows: 2, count: 6, done: 2, deferred: 1, skipped: 1, reach: 4, cells: 'cdaosn' });
  assert.match(html, /viewBox="0 0 3 2"/, 'one unit per sector');
  for (const [name, x, y] of [['done', 0, 0], ['deferred', 1, 0], ['current', 2, 0], ['skipped', 1, 1], ['next', 2, 1]]) {
    assert.match(html, new RegExp(`class="is-${name}" x="${x}" y="${y}"`), `${name} sector drawn in its cell`);
  }
  assert.equal((html.match(/class="is-/g) || []).length, 5, 'sectors still to do stay background');
  assert.match(html, /3 \/ 6 sectors · 1 deferred · 1 skipped · swath 4/);
  const large = context.renderAreaExplorerSectors({ cols: 100, rows: 100, count: 10000, done: 9, deferred: 0, skipped: 0, reach: 2, cells: null });
  assert.ok(!large.includes('<svg') && large.includes('10 / 10000 sectors'), 'grids too large for cells show the counts');
}

function testHighlightsEditor() {
  // The draft: moved into place, matched as the site matches
  const editor = { items: [] };
  const context = vm.createContext({ areaExplorerHighlightsEditor: () => editor });
  for (const name of ['moveAreaExplorerHighlights', 'areaExplorerHighlightIndex', 'areaExplorerHighlightMatches',
    'areaExplorerHighlightsStats', 'areaExplorerHighlightsChanges', 'areaExplorerHighlightNote']) vm.runInContext(functionSource(name), context);
  context.formatNumber = value => String(value);
  const reset = () => { editor.items = ['A', 'B', 'C', 'D', 'E'].map((name, id) => ({ id, name, match: 'exact' })); };
  const names = () => editor.items.map(item => item.name).join('');
  reset();
  context.moveAreaExplorerHighlights(new Set([3]), 0);
  assert.equal(names(), 'DABCE', 'a chip dropped at the front');
  reset();
  context.moveAreaExplorerHighlights(new Set([0]), 2);
  assert.equal(names(), 'BCADE', 'before the third of the rest');
  reset();
  context.moveAreaExplorerHighlights(new Set([1]), Infinity);
  assert.equal(names(), 'ACDEB', 'and to the end');
  const list = [{ name: 'Elytra', match: 'exact' }, { name: 'Shulker Box', match: 'contains' }, { name: ' ', match: 'contains' }];
  assert.equal(context.areaExplorerHighlightIndex(list, 'elytra'), 0);
  assert.equal(context.areaExplorerHighlightIndex(list, 'Pink Shulker Box'), 1);
  assert.equal(context.areaExplorerHighlightIndex(list, 'Dirt'), -1, 'a blank entry matches nothing');
  // What each entry gets: finds here and everywhere, the kinds a "contains" takes, and an entry left
  // with nothing because one above takes its loot first
  editor.foundNames = [
    { name: 'Red Shulker Box', count: 3, items: 3, here: 2, hereItems: 2 },
    { name: 'Shulker Box', count: 1, items: 1, here: 1, hereItems: 1 },
    { name: 'Elytra', count: 2, items: 2, here: 0, hereItems: 0 }
  ];
  const items = [
    { id: 1, name: 'Shulker Box', match: 'contains' }, { id: 2, name: 'Red Shulker Box', match: 'exact' },
    { id: 3, name: 'Elytra', match: 'exact' }, { id: 4, name: 'elytra', match: 'exact' }, { id: 5, name: 'Dragon Egg', match: 'exact' }
  ];
  const stats = context.areaExplorerHighlightsStats(items);
  assert.equal(stats.get(1).here, 3);
  assert.equal(stats.get(1).total, 4);
  assert.equal(JSON.stringify(stats.get(1).kinds.map(item => item.name)), '["Red Shulker Box","Shulker Box"]');
  assert.equal(stats.get(2).total, 0);
  assert.equal(stats.get(2).takenBy, items[0], 'the "contains" above takes it first');
  assert.equal(stats.get(3).here, 0, 'found elsewhere only');
  assert.equal(stats.get(3).total, 2);
  assert.equal(stats.get(4).duplicateOf, items[2], 'the same entry twice');
  // What a chip says about itself
  const note = entry => context.areaExplorerHighlightNote(items, stats, entry);
  assert.equal(note(items[0]).text, '2 kinds: Red Shulker Box, Shulker Box');
  assert.equal(note(items[1]).text, 'Taken first by #1 Shulker Box');
  assert.equal(note(items[1]).warn, true);
  assert.equal(note(items[2]).text, '2 elsewhere, none here');
  assert.equal(note(items[3]).text, 'Same as #3');
  assert.equal(note(items[4]).text, 'Not found anywhere yet');
  // The summary of what's unsaved
  editor.saved = [{ name: 'A', match: 'exact' }, { name: 'B', match: 'exact' }, { name: 'C', match: 'exact' }];
  editor.items = [{ name: 'C', match: 'exact' }, { name: 'A', match: 'contains' }, { name: 'D', match: 'exact' }];
  assert.equal(context.areaExplorerHighlightsChanges(), '1 added · 1 removed · 1 changed · order changed');
  editor.items = editor.saved.map(item => ({ ...item }));
  assert.equal(context.areaExplorerHighlightsChanges(), '');
  // Edited in the panel itself, by administrators: no dialog
  assert.match(indexHtml, /class="area-explorer-highlights-actions admin-only" hidden>[\s\S]*?id="areaExplorerHighlightsEdit"[\s\S]*?id="areaExplorerHighlightsCancel"[\s\S]*?id="areaExplorerHighlightsSave"/);
  assert.doesNotMatch(indexHtml, /areaExplorerHighlightsModal/);
  assert.match(functionSource('renderAreaExplorerHighlights'), /if \(editor\.editing\) \{\s+sections\.push\(renderAreaExplorerHighlightsEditing\(\)\)/);
  assert.match(functionSource('renderAreaExplorerHighlights'), /if \(editor\.drag\) \{\s+editor\.renderPending = true;/, 'a live update waits for the chip being dragged');
  assert.match(functionSource('saveAreaExplorerHighlights'), /putJson\(`\/api\/area-explorer\/highlights\?\$\{areaExplorerHighlightsParams\(\)\}`/);
  const bind = functionSource('bindAreaExplorerHighlightsEditor');
  assert.match(bind, /const hold = event\.pointerType !== 'mouse';/, 'a finger drags after a hold, so the page still scrolls');
  assert.match(bind, /touchmove', event => \{ if \(editor\.drag\) event\.preventDefault\(\); \}, \{ passive: false \}/);
  assert.match(bind, /event\.key\.toLowerCase\(\) === 'z'[\s\S]*?undoAreaExplorerHighlights\(\)/, 'Ctrl+Z undoes');
  assert.match(source, /Escape' && \$\('#areaExplorerHighlightsMenu'\) && !\$\('#areaExplorerHighlightsMenu'\)\.hidden\) \{\s+closeAreaExplorerHighlightMenu\(\)/);
}

function testRunTimeline() {
  // Paused stretches and time off the server, from a run's events; open ones run to now
  const context = vm.createContext({});
  vm.runInContext(source.slice(source.indexOf('const AREA_EXPLORER_RUN_BACK'), source.indexOf('const AREA_EXPLORER_RUN_MARKS')), context);
  vm.runInContext(functionSource('areaExplorerRunStretches'), context);
  const at = minutes => new Date(Date.UTC(2026, 10, 26, 12, minutes)).toISOString();
  const now = Date.UTC(2026, 10, 26, 13, 0);
  const events = [
    { type: 'start', occurredAt: at(0) }, { type: 'pause', occurredAt: at(5) }, { type: 'resume', occurredAt: at(8) },
    { type: 'disconnect', occurredAt: at(20) }, { type: 'reconnect', occurredAt: at(21) }, { type: 'rejoin', occurredAt: at(22) },
    { type: 'pause', occurredAt: at(40) }, { type: 'disconnect', occurredAt: at(50) }
  ];
  const { pauses, gaps } = context.areaExplorerRunStretches(events, now);
  assert.equal(JSON.stringify(pauses.map(p => [p.from, p.to, !!p.open])), JSON.stringify([[Date.parse(at(5)), Date.parse(at(8)), false], [Date.parse(at(40)), Date.parse(at(50)), false]]),
    'a pause ends when it resumes, or when the mod loses the server');
  assert.equal(JSON.stringify(gaps.map(g => [g.from, g.to, !!g.open])), JSON.stringify([[Date.parse(at(20)), Date.parse(at(22)), false], [Date.parse(at(50)), now, true]]),
    'off the server until it is back; still off: up to now');
  // Times along it: the clock today, the weekday within a week, the date a week or more away
  const clock = vm.createContext({ state: { accountTimezone: 'UTC' }, formatChatTime: () => 'today' });
  vm.runInContext(functionSource('areaExplorerRunClock'), clock);
  const today = Date.UTC(2026, 10, 26, 20, 0);
  assert.equal(clock.areaExplorerRunClock(today - 3_600_000, today), 'today');
  assert.match(clock.areaExplorerRunClock(today - 3 * 86_400_000, today), /^Mon,? 08:00 PM$/);
  assert.match(clock.areaExplorerRunClock(Date.UTC(2026, 10, 16, 22, 18), today), /^Nov 16,? 10:18 PM$/, 'started over a week ago: the date');
  assert.match(clock.areaExplorerRunClock(Date.UTC(2026, 11, 8, 6, 0), today), /^Dec 8,? 06:00 AM$/, 'done in over a week: the date');
  assert.match(clock.areaExplorerRunClock(Date.UTC(2025, 11, 30, 9, 0), today), /2025/, 'another year: with it');
  // The filled part is the percent explored: the time so far spread over it, the time left over the rest
  vm.runInContext(functionSource('areaExplorerRunPosition'), context);
  const run = { started: 0, now: 100, end: 300, percent: 77 };
  assert.equal(context.areaExplorerRunPosition(100, run), 77, 'now sits at the percent');
  assert.equal(context.areaExplorerRunPosition(50, run), 38.5, 'halfway through the time so far, halfway along the filled part');
  assert.equal(context.areaExplorerRunPosition(200, run), 88.5, 'halfway through the time left, halfway along the rest');
  assert.equal(context.areaExplorerRunPosition(-5, run), 0);
  assert.equal(context.areaExplorerRunPosition(400, run), 100);
  assert.equal(context.areaExplorerRunPosition(100, { started: 0, now: 100, end: 100_000, percent: null }), 0.1, 'no percent: time alone');
  // Marks of a kind close together are one; another kind between them stays apart
  const clusters = vm.createContext({ formatNumber: value => String(value) });
  vm.runInContext(source.slice(source.indexOf('const AREA_EXPLORER_RUN_CLUSTER '), source.indexOf('const AREA_EXPLORER_RUN_ACTIVITY_BARS')), clusters);
  vm.runInContext(functionSource('areaExplorerRunClusters') + functionSource('areaExplorerRunClusterTitle'), clusters);
  const groups = clusters.areaExplorerRunClusters([
    { pos: 10, mark: 'is-warn', text: 'a' }, { pos: 11, mark: 'is-warn', text: 'b' }, { pos: 11.2, mark: 'is-bad', text: 'kick' },
    { pos: 12.4, mark: 'is-warn', text: 'c' }, { pos: 40, mark: 'is-warn', text: 'd' }
  ]);
  assert.equal(JSON.stringify(groups.map(group => [group.mark, group.items.length])), JSON.stringify([['is-warn', 3], ['is-bad', 1], ['is-warn', 1]]));
  assert.equal(clusters.areaExplorerRunClusterTitle(groups[0]), '3 events:\na\nb\nc');
  // Wired: a run going is a timeline, live events land on it, finds bring it afresh
  assert.match(functionSource('renderAreaExplorerStatus'), /const timed = statuses\.filter\(status => areaExplorerRunTimed\(status, now\)\)/);
  assert.match(functionSource('applyAreaExplorerEvents'), /addAreaExplorerRunEvents\(events\);/);
  assert.match(functionSource('noteAreaExplorerUpdate'), /if \(payload\.added\) ae\.runTimelinesDirty = true;/);
  assert.match(functionSource('loadAreaExplorerRunTimeline'), /\/api\/area-explorer\/run\?token=/);
  assert.match(functionSource('renderAreaExplorerRunCard'), /done at <b>/);
}

/** The spawn's map and Vandora are two places of one tab; Vandora opens to administrators only. */
function testPlaces() {
  const vandoraSource = fs.readFileSync(path.join(__dirname, '..', 'public', 'vandora.js'), 'utf8').replace(/\r\n/g, '\n');
  const page = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
  const tab = page.slice(page.indexOf('<section id="tab-area-explorer"'), page.indexOf('<section id="tab-notifications"'));
  assert.ok(tab.includes('id="vandoraView"') && tab.includes('id="areaExplorerView"'), 'both are in the Area Explorer');
  assert.doesNotMatch(page, /data-tab="vandora"/, 'not a section of its own');
  assert.match(tab, /id="areaExplorerPlace" class="[^"]*admin-only/);

  const button = place => ({ dataset: { areaPlace: place }, classList: { toggle: (name, on) => { button[place] = on; } }, setAttribute() {} });
  const buttons = [button('spawn'), button('vandora')];
  const elements = { '#areaExplorerPlace': { dataset: {}, querySelectorAll: () => buttons }, '#areaExplorerView': {}, '#vandoraView': {} };
  const stored = new Map();
  const calls = [];
  const context = vm.createContext({
    state: { activeTab: 'area-explorer', currentUser: { role: 'admin' } }, $: selector => elements[selector],
    localStorage: { getItem: key => stored.get(key) ?? null, setItem: (key, value) => stored.set(key, value) },
    loadVandora: () => calls.push('vandora'), queueAreaExplorerMapDraw: () => calls.push('spawn')
  });
  vm.runInContext(vandoraSource.slice(vandoraSource.indexOf('const AREA_EXPLORER_PLACE_KEY'), vandoraSource.indexOf('const vandoraActive')), context);
  vm.runInContext(vandoraSource.slice(vandoraSource.indexOf('function showAreaExplorerPlace'), vandoraSource.indexOf('const vandoraScanning')), context);
  const shown = () => [elements['#areaExplorerView'].hidden, elements['#vandoraView'].hidden];
  context.showAreaExplorerPlace();
  assert.deepEqual(shown(), [false, true], 'the spawn first');
  buttons[1].onclick();
  assert.deepEqual([shown(), button.vandora, calls.at(-1)], [[true, false], true, 'vandora']);
  context.state.currentUser = { role: 'user' };
  context.showAreaExplorerPlace();
  assert.deepEqual(shown(), [false, true], 'a member sees the spawn, whatever was picked on this computer before');
  context.state.currentUser = { role: 'admin' };
  context.state.activeTab = 'chat';
  calls.length = 0;
  context.showAreaExplorerPlace();
  assert.deepEqual([shown(), calls.length], [[true, false], 0], 'remembered, and nothing is loaded for a closed tab');
}

/** One of our own bots behind a run gets Pause and Stop on its card; a mod, or a viewer, does not. */
async function testBotControls() {
  const posts = [];
  const context = vm.createContext({
    state: { accounts: [{ id: 'bot-1', role: 'area_explorer', username: 'Scout' }, { id: 'bot-2', role: 'general', username: 'Farmer' }], currentUser: { role: 'operator' } },
    escapeHtml: String, renderAreaExplorerStatus() {}, setBanner(text) { context.banner = text; },
    window: { confirm: () => context.sure }, postJson: async (url, body) => { posts.push([url, body.commandType, body.accountId]); }
  });
  for (const name of ['areaExplorerBotAccount', 'renderAreaExplorerBotControls', 'controlAreaExplorerBot']) vm.runInContext(functionSource(name), context);
  const actions = status => [...context.renderAreaExplorerBotControls({ online: true, player: 'Scout', botAccountId: 'bot-1', phase: 'SWEEP', ...status }).matchAll(/control="(\w+)"/g)].map(match => match[1]);
  assert.deepEqual(actions({}), ['pause', 'stop']);
  assert.deepEqual(actions({ paused: true }), ['resume', 'stop']);
  assert.deepEqual(actions({ phase: 'HOME' }), [], 'flying home already');
  assert.deepEqual(actions({ botAccountId: null }), [], 'a mod on a computer is not ours to steer, under the same name or not');
  assert.deepEqual(actions({ botAccountId: 'bot-2' }), ['pause', 'stop'], 'the main bot has no role of its own');
  assert.deepEqual(actions({ online: false }), []);
  context.sure = false;
  await context.controlAreaExplorerBot('stop', 'bot-1');
  assert.equal(posts.length, 0, 'Stop asks first');
  context.sure = true;
  await context.controlAreaExplorerBot('stop', 'bot-1');
  await context.controlAreaExplorerBot('pause', 'bot-1');
  assert.deepEqual(posts.map(post => post[1]), ['area_explorer_stop', 'area_explorer_pause']);
  assert.equal(context.state.areaExplorerControlBusy, false);
  context.state.currentUser.role = 'viewer';
  assert.deepEqual(actions({}), []);
}

(async () => {
  testSectorGrid();
  testPlaces();
  await testLoadingSkeletons();
  await testFindsRaceAndScroll();
  await testMapRace();
  await testSelectionRace();
  await testMarkerVisibility();
  testEndPortalLayer();
  testNearbyMarkers();
  await testNearbyPaging();
  await testLiveTelemetry();
  testReadingPositionKept();
  testTouchGestures();
  testFullscreenEscapePriority();
  testMarkerAboveDetails();
  testEmbeddedTouch();
  testEyeClickAndHold();
  testMarkerTypes();
  testBannerDesigns();
  testLootIcons();
  testLocatePlayer();
  testCountsKeepUp();
  testFavorites();
  testVisitedFavorites();
  testPlayerSigns();
  testMenuHeight();
  testClusters();
  testHighlightsEditor();
  testRunTimeline();
  await testBotControls();
  console.log('Area Explorer UI behavior tests passed.');
})().catch(error => { console.error(error); process.exitCode = 1; });
