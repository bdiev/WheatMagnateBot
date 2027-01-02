'use strict';

/**
 * Vandora: a scan of the ground round a place an administrator names, done by an
 * Area Explorer bot. The map and the finds here are private (see site/vandora.js);
 * the page asks for them itself and nothing of them comes with the live updates.
 * It is the Area Explorer's second place: a switch there goes from spawn to here.
 */

const VANDORA_TILE = 512;
const VANDORA_MAX_LEVEL = 10;
const VANDORA_KINDS = Object.freeze({ BASE: ['Bases', '--area-base'], ITEM: ['Loot', '--area-loot'], MARKER: ['Markers', '--area-marker'], SIGN: ['Signs', '--area-sign'] });
const VANDORA_LIST_STEP = 100;

const vandora = {
  data: null, accountId: '', kind: '', shown: VANDORA_LIST_STEP, selected: '',
  // Every tile the map has: "level,x,z" -> { version, image, loaded }
  tiles: new Map(), server: '', now: 0,
  view: null, frame: 0, timer: 0, loading: null, busy: false, section: -1,
  // The bot on the move: its way comes with every look, two seconds apart, and up to a second late
  // A rectangle being marked, or marked: { x1, z1, x2, z2, drawing }; selecting: the next drag marks one
  selection: null, selecting: false,
  mover: createMapMover({ lag: 3_500 }), base: null, moverTimer: 0
};

const AREA_EXPLORER_PLACE_KEY = 'wm-area-explorer-place';
const areaExplorerPlace = () => (state.currentUser?.role === 'admin' && localStorage.getItem(AREA_EXPLORER_PLACE_KEY) === 'vandora' ? 'vandora' : 'spawn');
const vandoraActive = () => state.activeTab === 'area-explorer' && areaExplorerPlace() === 'vandora' && !document.hidden;

/** Shows the spawn's map or Vandora in the Area Explorer: the one picked now, or the last time. */
function showAreaExplorerPlace(picked) {
  if (picked) localStorage.setItem(AREA_EXPLORER_PLACE_KEY, picked);
  const place = areaExplorerPlace();
  const control = $('#areaExplorerPlace');
  if (!control) return;
  control.dataset.place = place;
  for (const button of control.querySelectorAll('[data-area-place]')) {
    button.classList.toggle('active', button.dataset.areaPlace === place);
    button.setAttribute('aria-pressed', String(button.dataset.areaPlace === place));
    button.onclick ||= () => showAreaExplorerPlace(button.dataset.areaPlace);
  }
  $('#areaExplorerView').hidden = place === 'vandora';
  $('#vandoraView').hidden = place !== 'vandora';
  if (state.activeTab !== 'area-explorer') return;
  if (place === 'vandora') loadVandora();
  else queueAreaExplorerMapDraw();
}
const vandoraScanning = () => ['requested', 'running'].includes(vandora.data?.scan?.state);

async function loadVandora() {
  if (!vandora.ready) { vandora.ready = true; initializeVandora(); }
  if (vandora.loading) return vandora.loading;
  clearTimeout(vandora.timer);
  vandora.loading = (async () => {
    let again = false;
    try {
      const query = new URLSearchParams({ since: String(vandora.now) });
      if (vandora.accountId) query.set('accountId', vandora.accountId);
      const asked = vandora.accountId;
      const data = await fetchJson(`/api/vandora?${query}`);
      if (asked !== vandora.accountId) return; // another bot was picked meanwhile
      takeVandora(data);
      if (vandora.loadFailed) { vandora.loadFailed = false; $('#vandoraMessage').textContent = ''; }
      await ensureItemIcons().catch(() => null);
      renderVandora();
    } catch (error) {
      // Dropped because the account was switched meanwhile: no failure, only ask again
      if (error.name === 'AbortError') { again = true; return; }
      vandora.loadFailed = true;
      $('#vandoraMessage').textContent = `Could not load: ${error.message}`;
      $('#vandoraMessage').dataset.tone = 'error';
    } finally {
      vandora.loading = null;
      clearTimeout(vandora.timer);
      if (vandoraActive()) vandora.timer = setTimeout(loadVandora, again ? 500 : vandoraScanning() ? 2_000 : 15_000);
    }
  })();
  return vandora.loading;
}

function takeVandora(data) {
  const first = !vandora.data;
  const other = data.scan?.id !== vandora.data?.scan?.id;
  if (data.server !== vandora.server) { vandora.tiles.clear(); vandora.server = data.server; }
  for (const [level, x, z, version] of data.tiles) {
    const key = `${level},${x},${z}`;
    const had = vandora.tiles.get(key);
    // The old picture stays till the new one is in
    if (!had) vandora.tiles.set(key, { version, image: null, loading: 0 });
    else had.version = version;
  }
  const { progress } = data.scan || {};
  if (other || data.scan?.state !== 'running') vandora.mover.clear();
  if (data.scan?.state === 'running') vandora.mover.add((progress.way || []).map(([at, x, z]) => ({ at, x, z, yaw: progress.yaw })));
  vandora.now = data.now;
  vandora.data = data;
  vandora.accountId = data.accountId;
  if (first || other) {
    if (data.scan && !data.scan.marked) {
      // The last scan's numbers, unless others are being typed in
      const untouched = !$('#vandoraX').value && !$('#vandoraZ').value;
      for (const [id, value] of [['#vandoraX', data.scan.x], ['#vandoraZ', data.scan.z], ['#vandoraRadius', data.scan.radius]]) {
        if (untouched || !$(id).value || !first) $(id).value = value;
      }
    }
    showVandoraArea();
  }
}

// ---------- The flight in numbers

const ELYTRA_POINTS = 432;

/** [item, title, value, what goes with it, tone, whole row] of each number there is. */
function vandoraFacts(scan) {
  const { flight, online, x, z } = scan.progress;
  if (!flight) return [];
  const running = scan.state === 'running';
  const many = (count, one, more) => `${formatNumber(count)} ${count === 1 ? one : more}`;
  const facts = [['Elytra', 'Elytra used', many(flight.worn, 'point', 'points'), `${flight.worn < ELYTRA_POINTS ? `${Math.ceil(flight.worn / ELYTRA_POINTS * 100)}% of one elytra` : `${(flight.worn / ELYTRA_POINTS).toFixed(1)} elytras`}${flight.changed ? `, ${many(flight.changed, 'change', 'changes')}` : ''}`]];
  if (running && online && flight.elytra) {
    const { on, spares, left } = flight.elytra;
    // By what this run took so far; a few points say nothing yet
    const lasts = flight.worn >= 5 ? left / flight.worn * flight.seconds : null;
    const short = lasts !== null && scan.progress.etaSeconds && lasts < scan.progress.etaSeconds;
    facts.push(['Totem_Of_Undying', 'Elytra left', many(left, 'point', 'points'), [`${Math.round(on / ELYTRA_POINTS * 100)}% on, ${many(spares, 'spare', 'spares')}`, lasts === null ? '' : `about ${formatDurationMs(lasts * 1000)} of flight`, short ? 'not enough for the rest' : ''].filter(Boolean).join(', '), left < 60 || short ? 'warn' : '']);
  }
  if (flight.chunks) facts.push(['Filled_Map', 'Chunks', `${formatNumber(flight.chunks.done)} / ${formatNumber(flight.chunks.total)}`, flight.chunks.skipped ? `${formatNumber(flight.chunks.skipped)} left out` : 'seen']);
  facts.push(['Feather', 'Flown', flight.blocks >= 10_000 ? `${(flight.blocks / 1000).toFixed(1)}k blocks` : many(flight.blocks, 'block', 'blocks'), `in ${formatDurationMs(flight.seconds * 1000)}`]);
  if (running && online && flight.speed !== undefined) {
    facts.push(['Firework_Rocket', 'Speed', `${flight.speed} blocks/s`, flight.seconds ? `${Math.round(flight.blocks / flight.seconds)} on average` : '']);
    facts.push(['Golden_Apple', 'Health', `${flight.health} / 20`, `food ${flight.food} / 20`, flight.health < 14 ? 'warn' : '']);
    if (x !== undefined) facts.push(['Compass', 'Where', `${x} ${z}`, `${formatNumber(Math.round(Math.hypot(x - scan.x, z - scan.z)))} blocks from the middle`]);
  }
  // How often it was cut off, and what the server said the last time
  if (flight.drops) facts.push(['Redstone_Torch', 'Connection lost', many(flight.drops.count, 'time', 'times'), `${formatDurationMs(Math.max(0, Date.now() - flight.drops.at))} ago: ${flight.drops.reason}`, 'warn', true]);
  return facts;
}

function renderVandoraFlight(scan) {
  const facts = scan ? vandoraFacts(scan) : [];
  $('#vandoraFlight').hidden = !facts.length;
  const html = facts.map(([item, title, value, more, tone, wide]) => `<div${tone ? ` data-tone="${tone}"` : ''}${wide ? ' class="is-wide"' : ''}><dt><img src="/items/${item}.png" alt="" width="18" height="18">${title}</dt><dd>${escapeHtml(value)}</dd>${more ? `<small>${escapeHtml(more)}</small>` : ''}</div>`).join('');
  if ($('#vandoraFacts').innerHTML !== html) $('#vandoraFacts').innerHTML = html;

  const flying = scan?.state === 'running' && scan.progress.phase !== 'HOME' && scan.progress.flight;
  $('#vandoraControls').hidden = !flying;
  // What was just picked stays until the bot has answered
  if (flying && Date.now() - (vandora.changedAt || 0) > 6_000) {
    if (document.activeElement !== $('#vandoraSpeed')) $('#vandoraSpeed').value = flying.maxSpeed ? String(flying.maxSpeed) : '';
    $('#vandoraLeaveAfter').checked = flying.leaveAfter;
  }

  const sections = flying ? scan.progress.sections : null;
  const cell = sections?.cells[vandora.section];
  $('#vandoraSection').hidden = !cell;
  if (!cell) { vandora.section = -1; return; }
  const state = { a: 'being flown', n: 'next', c: 'done', d: 'some chunks did not load', s: 'skipped', o: 'to do' }[cell];
  $('#vandoraSectionTitle').textContent = `Section ${vandora.section % sections.cols + 1}-${Math.floor(vandora.section / sections.cols) + 1}: ${state}`;
  $('#vandoraSectionFly').hidden = cell === 'a';
  $('#vandoraSectionFly').textContent = cell === 'c' ? 'Scan again now' : 'Fly here now';
  $('#vandoraSectionSkip').hidden = cell === 'c' || cell === 's';
}

/** The scan's ground in blocks, the far sides just past it. */
const vandoraBox = ({ area }) => ({ x1: area.minCX * 16, z1: area.minCZ * 16, x2: (area.maxCX + 1) * 16, z2: (area.maxCZ + 1) * 16 });
function vandoraInArea(scan, x, z) {
  const box = vandoraBox(scan);
  return x >= box.x1 && x < box.x2 && z >= box.z1 && z < box.z2;
}

/** The section at a place in the world, or -1. */
function vandoraSectionAt(x, z) {
  const { scan } = vandora.data;
  const sections = scan?.state === 'running' && scan.progress.sections;
  if (!sections || !vandoraInArea(scan, x, z)) return -1;
  const at = (value, origin, count) => Math.min(count - 1, Math.max(0, Math.floor((Math.floor(value / 16) - origin) / sections.size)));
  return at(z, sections.originZ, sections.rows) * sections.cols + at(x, sections.originX, sections.cols);
}

// ---------- The scan

function vandoraStateText(data) {
  const { scan } = data;
  if (!scan) return { state: 'idle', title: 'No scan yet', text: 'Enter the middle of the place and how far around it to look.' };
  const box = vandoraBox(scan);
  const outside = (value, from, to) => Math.max(0, from - value, value - to);
  const left = scan.progress.x === undefined ? null : Math.hypot(outside(scan.progress.x, box.x1, box.x2), outside(scan.progress.z, box.z1, box.z2));
  const bot = data.accounts.find(account => account.id === data.accountId)?.username || 'The bot';
  if (scan.state === 'requested') {
    return Date.now() - Date.parse(scan.requestedAt) > 30_000
      ? { state: 'waiting', title: 'Waiting for the bot', text: `${bot} has not answered yet. It starts as soon as the bots' process is running.` }
      : { state: 'waiting', title: 'Sent', text: `${bot} takes it up in a few seconds.` };
  }
  if (scan.state === 'running') {
    const { phase, paused, online } = scan.progress;
    if (paused) return { state: 'paused', title: 'Paused', text: 'The bot holds its place in the air.' };
    if (!online) return { state: 'waiting', title: 'Joining the server', text: scan.message };
    if (phase === 'HOME') return { state: 'running', title: 'Flying back to land', text: scan.message };
    if (phase === 'SCAN') return { state: 'running', title: 'Getting ready to fly', text: scan.message };
    if (left > 256) return { state: 'running', title: 'On the way', text: `${formatNumber(Math.round(left))} blocks left to the place.` };
    const { etaSeconds, sections } = scan.progress;
    const section = sections && phase !== 'CLEANUP' ? `Section ${formatNumber(Math.min(sections.done + sections.deferred + sections.skipped + 1, sections.count))} of ${formatNumber(sections.count)}.` : '';
    return {
      state: 'running', title: phase === 'CLEANUP' ? 'Going over what was missed' : 'Scanning',
      text: [section, etaSeconds ? `About ${formatDurationMs(etaSeconds * 1000)} left.` : ''].filter(Boolean).join(' ')
    };
  }
  const title = { completed: 'Scanned', stopped: 'Stopped', rejected: 'The bot could not do it' }[scan.state];
  return { state: scan.state, title, text: `${scan.message} ${formatDurationMs(Date.now() - Date.parse(scan.updatedAt))} ago.`.trim() };
}

function renderVandora() {
  const { data } = vandora;
  if (!data) return;
  const { scan } = data;
  const status = vandoraStateText(data);
  const running = vandoraScanning();
  $('#vandoraState').dataset.state = status.state;
  $('#vandoraStateTitle').textContent = status.title;
  $('#vandoraStateText').textContent = status.text;
  const percent = Math.round((scan?.progress?.percent || 0) * 10) / 10;
  const bar = $('#vandoraProgress');
  bar.hidden = !scan || scan.state === 'requested' || scan.state === 'rejected';
  bar.value = percent;
  $('#vandoraPercent').textContent = bar.hidden ? '' : `${percent}%`;
  const picker = $('#vandoraBot');
  const options = data.accounts.map(account => `<option value="${escapeHtml(account.id)}">${escapeHtml(account.username)}${account.isDefault ? ' (main bot)' : ''}</option>`).join('');
  if (picker.dataset.options !== options) { picker.innerHTML = options; picker.dataset.options = options; }
  picker.value = data.accountId;
  const going = scan?.state === 'running' && scan.progress.phase !== 'HOME';
  $('#vandoraPause').hidden = !going || !scan.progress.online;
  $('#vandoraPause').textContent = scan?.progress.paused ? 'Resume' : 'Pause';
  $('#vandoraStop').hidden = !running || scan.progress.phase === 'HOME';
  $('#vandoraStop').textContent = scan?.state === 'requested' ? 'Cancel' : 'Stop';
  $('#vandoraStart').textContent = running ? 'Scan this instead' : 'Scan';
  // Out of the way while a scan goes; opened by hand, it stays so
  if (vandora.wasRunning !== running) { vandora.wasRunning = running; $('#vandoraNew').open = !running; }
  $('#vandoraNew').dataset.folds = String(running);
  const box = scan && vandoraBox(scan);
  $('#vandoraStateWhere').textContent = !scan ? '' : `X ${formatNumber(scan.x)}  Z ${formatNumber(scan.z)}, ${scan.marked ? `${formatNumber(box.x2 - box.x1)} × ${formatNumber(box.z2 - box.z1)} blocks` : `${formatNumber(scan.radius)} blocks around`}`;
  renderVandoraSelection();
  renderVandoraPcs();
  for (const button of $$('#vandoraView [data-vandora-action]')) button.disabled = vandora.busy;
  $('#vandoraErase').hidden = running || !(data.finds.length || vandora.tiles.size);
  renderVandoraFlight(scan);
  renderVandoraFinds();
  drawVandoraSoon();
}

function renderVandoraPcs() {
  const pcs = vandora.data.pcs || [];
  $('#vandoraPcs').hidden = !pcs.length;
  if (!vandora.pcsShown && pcs.length) { vandora.pcsShown = true; $('#vandoraPcs').open = !pcs.some(pc => pc.on); }
  const html = pcs.map(pc => `<label class="vandora-check"><input type="checkbox" data-vandora-pc="${escapeHtml(pc.id)}"${pc.on ? ' checked' : ''}><span>${escapeHtml(pc.name)}<small>${pc.lastUsedAt ? `seen ${formatDurationMs(Math.max(0, Date.now() - Date.parse(pc.lastUsedAt)))} ago` : 'not seen yet'}</small></span></label>`).join('');
  const list = $('#vandoraPcList');
  if (list.vandoraHtml !== html && !vandora.pcBusy) { list.vandoraHtml = html; list.innerHTML = html; }
}

/** Whether a PC gets the private map into its Xaero. */
async function pickVandoraPc(box) {
  const message = $('#vandoraMessage');
  delete message.dataset.tone;
  vandora.pcBusy = true;
  try {
    await postJson('/api/vandora/pc', { id: box.dataset.vandoraPc, on: box.checked });
    message.textContent = box.checked ? 'On: it goes into Xaero the next time that PC is off the server.' : 'Off for that PC. What its Xaero has already stays there.';
  } catch (error) {
    box.checked = !box.checked;
    message.textContent = error.message;
    message.dataset.tone = 'error';
  } finally {
    vandora.pcBusy = false;
    await vandora.loading;
    loadVandora();
  }
}

async function vandoraAction(action) {
  const message = $('#vandoraMessage');
  message.textContent = '';
  delete message.dataset.tone;
  const { scan } = vandora.data || {};
  vandora.busy = true;
  renderVandora();
  try {
    if (action === 'start') {
      const value = id => ($(id).value.trim() === '' ? null : Number($(id).value));
      await postJson('/api/vandora/scan', { accountId: vandora.accountId || null, x: value('#vandoraX'), z: value('#vandoraZ'), radius: value('#vandoraRadius') });
    } else if (action === 'start-area') {
      await postJson('/api/vandora/scan', { accountId: vandora.accountId || null, area: vandoraSelectionArea() });
      vandora.selection = null;
    } else if (action === 'stop' && scan?.state === 'requested') {
      await deleteJson(`/api/vandora/scan?accountId=${encodeURIComponent(vandora.accountId)}`);
    } else if (action === 'erase') {
      if (!window.confirm('Erase the whole private map and every find in it?')) return;
      await deleteJson(`/api/vandora/data?accountId=${encodeURIComponent(vandora.accountId)}`);
      vandora.tiles.clear();
      vandora.now = 0;
    } else {
      const command = action === 'stop' ? 'stop' : scan?.progress.paused ? 'resume' : 'pause';
      await postJson('/api/admin/bot-command', { commandType: `area_explorer_${command}`, payload: {}, accountId: vandora.accountId });
      message.textContent = command === 'stop' ? 'Sent: the bot flies back to where it took off and lands.' : 'Sent.';
    }
    await vandora.loading;
    await loadVandora();
  } catch (error) {
    message.textContent = error.message;
    message.dataset.tone = 'error';
  } finally {
    vandora.busy = false;
    renderVandora();
  }
}

/** A change for the run under way: how fast, what after, which section. */
async function controlVandora(commandType, payload) {
  const message = $('#vandoraMessage');
  delete message.dataset.tone;
  try {
    await postJson('/api/admin/bot-command', { commandType, payload, accountId: vandora.accountId });
    message.textContent = 'Sent.';
    vandora.changedAt = Date.now();
  } catch (error) {
    message.textContent = error.message;
    message.dataset.tone = 'error';
    renderVandora();
  }
}

// ---------- The finds

function renderVandoraFinds() {
  const { finds } = vandora.data;
  const counts = {};
  for (const find of finds) counts[find.kind] = (counts[find.kind] || 0) + 1;
  const chip = (kind, label, count) => `<button class="chart-range-button${vandora.kind === kind ? ' active' : ''}" type="button" data-vandora-kind="${kind}" aria-pressed="${vandora.kind === kind}">${label} ${formatNumber(count)}</button>`;
  $('#vandoraKinds').innerHTML = chip('', 'All', finds.length) + Object.entries(VANDORA_KINDS).map(([kind, [label]]) => chip(kind, label, counts[kind] || 0)).join('');
  const wanted = finds.filter(find => !vandora.kind || find.kind === vandora.kind);
  const html = wanted.slice(0, vandora.shown).map(find => {
    const icon = areaExplorerFindIcon(find);
    const text = find.kind === 'SIGN' ? [find.details, find.label].filter(Boolean).join('\n') : find.details;
    return `<li class="area-explorer-find kind-${find.kind.toLowerCase()}${find.id === vandora.selected ? ' is-selected' : ''}" data-vandora-find="${escapeHtml(find.id)}">
      <span class="area-explorer-find-icon" aria-hidden="true"><img src="${escapeHtml(icon.src)}" data-fallback="${escapeHtml(icon.fallback)}" alt="" loading="lazy" width="32" height="32">${find.count > 1 ? `<span class="area-explorer-find-count">${formatNumber(find.count)}</span>` : ''}</span>
      <div class="area-explorer-find-main">
        <button class="area-explorer-find-title area-explorer-find-name" type="button">${escapeHtml(find.name)}${find.label && find.kind !== 'SIGN' ? ` <span class="area-explorer-find-label">“${escapeHtml(find.label)}”</span>` : ''}</button>
        ${text ? `<p class="area-explorer-details vandora-details">${escapeHtml(text)}</p>` : ''}
        <div class="area-explorer-find-meta"><span>${find.x} ${find.y} ${find.z}</span><time datetime="${escapeHtml(find.foundAt)}">${escapeHtml(areaExplorerFoundAgo(find.foundAt))}</time></div>
      </div>
    </li>`;
  }).join('');
  const list = $('#vandoraFinds');
  const next = html || `<li class="vandora-empty">${finds.length ? 'None of this kind.' : 'What the bot finds shows here: bases, chests and shulkers, signs, pets.'}</li>`;
  // Left alone when nothing is new, so it neither blinks nor jumps
  if (list.vandoraHtml !== next) { list.vandoraHtml = next; list.innerHTML = next; }
  $('#vandoraMore').hidden = wanted.length <= vandora.shown;
}

// ---------- The map

function vandoraColor(name) { return getComputedStyle(document.documentElement).getPropertyValue(name).trim(); }

/** The scanned area whole on the map; or, before any scan, whatever there is of a map. */
function showVandoraArea() {
  const canvas = $('#vandoraMap');
  const width = canvas.clientWidth || 800;
  const height = canvas.clientHeight || 480;
  const { scan, finds } = vandora.data || {};
  if (scan) {
    const box = vandoraBox(scan);
    const scale = Math.min(width / (box.x2 - box.x1), height / (box.z2 - box.z1)) / 1.15;
    vandora.view = { x: scan.x, z: scan.z, scale: Math.min(4, scale) };
  } else {
    const region = [...vandora.tiles.keys()].map(key => key.split(',').map(Number)).find(([level]) => level === 0);
    vandora.view = { x: region ? region[1] * 512 + 256 : finds?.[0]?.x || 0, z: region ? region[2] * 512 + 256 : finds?.[0]?.z || 0, scale: 0.5 };
  }
  drawVandoraSoon();
}

function drawVandoraSoon() {
  if (!vandora.frame) vandora.frame = requestAnimationFrame(() => { vandora.frame = 0; drawVandora(); });
}

function vandoraTile(key) {
  const tile = vandora.tiles.get(key);
  if (!tile) return null;
  if (tile.loading !== tile.version && tile.failed !== tile.version) {
    const { version } = tile;
    tile.loading = version;
    const image = new Image();
    image.onload = () => { if (tile.loading === version) { tile.image = image; drawVandoraSoon(); } };
    image.onerror = () => { tile.failed = version; tile.loading = 0; };
    image.src = `/api/vandora/tiles/${key.replaceAll(',', '/')}.webp?server=${encodeURIComponent(vandora.server)}&v=${version}`;
  }
  return tile.image;
}

/** The map goes on a canvas of its own, so that only the bot is drawn anew while nothing else changes. */
function drawVandora() {
  const canvas = $('#vandoraMap');
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  if (!width || !vandora.view || !vandora.data) return;
  const ratio = Math.min(2, window.devicePixelRatio || 1);
  if (canvas.width !== Math.round(width * ratio) || canvas.height !== Math.round(height * ratio)) {
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
  }
  const base = vandora.base ||= document.createElement('canvas');
  if (base.width !== canvas.width || base.height !== canvas.height) { base.width = canvas.width; base.height = canvas.height; }
  const ctx = base.getContext('2d');
  const { view } = vandora;
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.fillStyle = vandoraColor('--area-map-bg');
  ctx.fillRect(0, 0, width, height);
  const sx = x => (x - view.x) * view.scale + width / 2;
  const sz = z => (z - view.z) * view.scale + height / 2;
  ctx.imageSmoothingEnabled = view.scale * ratio < 1;

  // One tile pixel to a screen pixel, or a little more
  const level = Math.max(0, Math.min(VANDORA_MAX_LEVEL, Math.floor(Math.log2(1 / (view.scale * ratio)) + 0.5)));
  const draw = (at, tx, tz) => {
    const span = VANDORA_TILE * 2 ** at;
    const left = Math.round(sx(tx * span));
    const top = Math.round(sz(tz * span));
    if (left > width || top > height || sx((tx + 1) * span) < 0 || sz((tz + 1) * span) < 0) return;
    const image = vandoraTile(`${at},${tx},${tz}`);
    if (image) { ctx.drawImage(image, left, top, Math.round(sx((tx + 1) * span)) - left, Math.round(sz((tz + 1) * span)) - top); return; }
    // Not made yet, or still coming: the ones it is made of do meanwhile
    if (at > 0 && level - at < 3) for (const [dx, dz] of [[0, 0], [1, 0], [0, 1], [1, 1]]) draw(at - 1, tx * 2 + dx, tz * 2 + dz);
  };
  const span = VANDORA_TILE * 2 ** level;
  for (let tx = Math.floor((view.x - width / 2 / view.scale) / span); tx * span < view.x + width / 2 / view.scale; tx += 1) {
    for (let tz = Math.floor((view.z - height / 2 / view.scale) / span); tz * span < view.z + height / 2 / view.scale; tz += 1) draw(level, tx, tz);
  }

  const { scan, finds } = vandora.data;
  if (scan?.state === 'running' && scan.progress.sections) drawVandoraSections(ctx, scan.progress.sections, sx, sz);
  if (scan) {
    ctx.strokeStyle = vandoraColor('--accent');
    ctx.lineWidth = 2;
    ctx.setLineDash([8, 6]);
    const box = vandoraBox(scan);
    ctx.strokeRect(sx(box.x1), sz(box.z1), (box.x2 - box.x1) * view.scale, (box.z2 - box.z1) * view.scale);
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.moveTo(sx(scan.x) - 7, sz(scan.z)); ctx.lineTo(sx(scan.x) + 7, sz(scan.z));
    ctx.moveTo(sx(scan.x), sz(scan.z) - 7); ctx.lineTo(sx(scan.x), sz(scan.z) + 7);
    ctx.stroke();
  }
  const outline = vandoraColor('--panel');
  ctx.lineWidth = 1.5;
  for (const find of [...finds].reverse()) {
    if (vandora.kind && find.kind !== vandora.kind) continue;
    const chosen = find.id === vandora.selected;
    ctx.beginPath();
    ctx.arc(sx(find.x + 0.5), sz(find.z + 0.5), chosen ? 9 : find.kind === 'BASE' ? 6 : 4, 0, Math.PI * 2);
    ctx.fillStyle = vandoraColor((VANDORA_KINDS[find.kind] || VANDORA_KINDS.MARKER)[1]);
    ctx.fill();
    ctx.strokeStyle = outline;
    ctx.stroke();
  }
  drawVandoraSelection(ctx, sx, sz);
  drawVandoraBot();
}

// ---------- An area marked on the map

/** Its chunks, both ends in it, or null. */
function vandoraSelectionArea() {
  const { selection } = vandora;
  if (!selection) return null;
  const chunks = (a, b) => [Math.floor(Math.min(a, b) / 16), Math.floor(Math.max(a, b) / 16)];
  const [minCX, maxCX] = chunks(selection.x1, selection.x2);
  const [minCZ, maxCZ] = chunks(selection.z1, selection.z2);
  return { minCX, minCZ, maxCX, maxCZ };
}

function renderVandoraSelection() {
  const area = vandora.selection?.drawing ? null : vandoraSelectionArea();
  const bar = $('#vandoraSelection');
  bar.hidden = !area;
  $('#vandoraSelect').setAttribute('aria-pressed', String(vandora.selecting));
  $('#vandoraMap').classList?.toggle('is-selecting', vandora.selecting);
  if (!area) return;
  $('#vandoraSelectionTitle').textContent = `${formatNumber((area.maxCX - area.minCX + 1) * 16)} × ${formatNumber((area.maxCZ - area.minCZ + 1) * 16)}`;
  $('#vandoraSelectionScan').textContent = vandoraScanning() ? 'Scan this instead' : 'Scan this area';
}

function clearVandoraSelection() {
  vandora.selection = null;
  vandora.selecting = false;
  renderVandoraSelection();
  drawVandoraSoon();
}

function drawVandoraSelection(ctx, sx, sz) {
  const area = vandoraSelectionArea();
  if (!area) return;
  const { x1, z1, x2, z2 } = vandoraBox({ area });
  const [left, top, width, height] = [sx(x1), sz(z1), sx(x2) - sx(x1), sz(z2) - sz(z1)];
  ctx.save();
  ctx.fillStyle = ctx.strokeStyle = vandoraColor('--gold');
  ctx.globalAlpha = 0.2;
  ctx.fillRect(left, top, width, height);
  ctx.globalAlpha = 1;
  ctx.lineWidth = 2;
  ctx.strokeRect(left, top, width, height);
  const label = `${formatNumber(x2 - x1)} × ${formatNumber(z2 - z1)}`;
  ctx.font = '700 12px system-ui, sans-serif';
  const room = ctx.measureText(label).width + 12;
  const above = top > 24 ? top - 22 : top + 4;
  ctx.fillStyle = 'rgba(0, 0, 0, 0.7)';
  ctx.fillRect(left, above, room, 19);
  ctx.fillStyle = '#fff';
  ctx.fillText(label, left + 6, above + 14);
  ctx.restore();
}

/** The bot over the map, again and again for as long as it moves. */
function drawVandoraBot() {
  const canvas = $('#vandoraMap');
  const { view, base } = vandora;
  const { scan } = vandora.data || {};
  if (!base || !view || !canvas.clientWidth) return;
  const ctx = canvas.getContext('2d');
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.drawImage(base, 0, 0);
  const mark = scan?.state === 'running' ? vandora.mover.at() : null;
  if (!mark) return;
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  const ratio = canvas.width / width;
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  drawMapMover(ctx, mark, (x, z) => [(x - view.x) * view.scale + width / 2, (z - view.z) * view.scale + height / 2], { color: vandoraColor('--area-player'), outline: vandoraColor('--panel') });
  if (mark.active && !vandora.moverTimer && vandoraActive()) {
    vandora.moverTimer = setTimeout(() => requestAnimationFrame(() => { vandora.moverTimer = 0; if (!vandora.frame && vandoraActive()) drawVandoraBot(); }), mapMoverFrameMs());
  }
}

/** The sections of the scan: the one being flown outlined, the one after it dashed, the ones to come under a thin veil. */
function drawVandoraSections(ctx, sections, sx, sz) {
  const { scan } = vandora.data;
  const box = vandoraBox(scan);
  const last = { x: box.x2, z: box.z2 };
  const start = (axis, origin, n, count) => (n === count ? last[axis] : (origin + n * sections.size) * 16);
  ctx.save();
  ctx.lineWidth = 2;
  [...sections.cells].forEach((cell, index) => {
    if (cell === 'c' && index !== vandora.section) return;
    const col = index % sections.cols;
    const row = Math.floor(index / sections.cols);
    const left = sx(start('x', sections.originX, col, sections.cols));
    const top = sz(start('z', sections.originZ, row, sections.rows));
    const width = sx(start('x', sections.originX, col + 1, sections.cols)) - left;
    const height = sz(start('z', sections.originZ, row + 1, sections.rows)) - top;
    const current = cell === 'a';
    if (index === vandora.section) {
      ctx.globalAlpha = 0.25;
      ctx.fillStyle = vandoraColor('--accent');
      ctx.fillRect(left, top, width, height);
    }
    ctx.globalAlpha = current || cell === 'n' ? 1 : 0.45;
    ctx.strokeStyle = vandoraColor(current || cell === 'n' ? '--area-base' : '--muted');
    ctx.setLineDash(current ? [] : [4, 6]);
    ctx.strokeRect(left + 2, top + 2, width - 4, height - 4);
  });
  ctx.restore();
}

function zoomVandora(factor, px = null, pz = null) {
  const canvas = $('#vandoraMap');
  const { view } = vandora;
  if (!view) return;
  const dx = (px ?? canvas.clientWidth / 2) - canvas.clientWidth / 2;
  const dz = (pz ?? canvas.clientHeight / 2) - canvas.clientHeight / 2;
  const scale = Math.min(16, Math.max(0.002, view.scale * factor));
  // What is under the pointer stays there
  view.x += dx / view.scale - dx / scale;
  view.z += dz / view.scale - dz / scale;
  view.scale = scale;
  drawVandoraSoon();
}

function selectVandoraFind(id, { center = false } = {}) {
  const find = vandora.data.finds.find(item => item.id === id);
  vandora.selected = find && vandora.selected !== id ? id : '';
  if (find && center && vandora.view) Object.assign(vandora.view, { x: find.x, z: find.z, scale: Math.max(vandora.view.scale, 1) });
  renderVandoraFinds();
  drawVandoraSoon();
}

function initializeVandora() {
  $('#vandoraForm').addEventListener('submit', event => { event.preventDefault(); vandoraAction('start'); });
  for (const button of $$('#vandoraView [data-vandora-action]')) if (button.type !== 'submit') button.addEventListener('click', () => vandoraAction(button.dataset.vandoraAction));
  $('#vandoraBot').addEventListener('change', event => {
    Object.assign(vandora, { accountId: event.target.value, now: 0, data: null, selected: '' });
    vandora.tiles.clear();
    Promise.resolve(vandora.loading).then(loadVandora);
  });
  $('#vandoraKinds').addEventListener('click', event => {
    const button = event.target.closest('[data-vandora-kind]');
    if (button) { Object.assign(vandora, { kind: button.dataset.vandoraKind, shown: VANDORA_LIST_STEP }); renderVandoraFinds(); drawVandoraSoon(); }
  });
  $('#vandoraFinds').addEventListener('click', event => {
    const item = event.target.closest('[data-vandora-find]');
    if (item) selectVandoraFind(item.dataset.vandoraFind, { center: true });
  });
  $('#vandoraMore').addEventListener('click', () => { vandora.shown += VANDORA_LIST_STEP; renderVandoraFinds(); });
  $('#vandoraPcList').addEventListener('change', event => { if (event.target.dataset.vandoraPc) pickVandoraPc(event.target); });
  $('#vandoraSpeed').addEventListener('change', event => controlVandora('area_explorer_configure', { maxSpeed: event.target.value ? Number(event.target.value) : null }));
  $('#vandoraLeaveAfter').addEventListener('change', event => controlVandora('area_explorer_configure', { leaveAfter: event.target.checked }));
  $('#vandoraSection').addEventListener('click', event => {
    const action = event.target.closest('[data-vandora-section]')?.dataset.vandoraSection;
    if (!action) return;
    const { section } = vandora;
    vandora.section = -1;
    renderVandora();
    if (action !== 'close') controlVandora('area_explorer_section', { section, action });
  });
  $('#vandoraSelect').addEventListener('click', () => {
    const on = !vandora.selecting;
    clearVandoraSelection();
    vandora.selecting = on;
    renderVandoraSelection();
  });
  $('#vandoraSelectionClear').addEventListener('click', clearVandoraSelection);
  $('#vandoraZoomIn').addEventListener('click', () => zoomVandora(2));
  $('#vandoraZoomOut').addEventListener('click', () => zoomVandora(0.5));
  $('#vandoraWhole').addEventListener('click', showVandoraArea);

  const canvas = $('#vandoraMap');
  const pointers = new Map();
  let moved = 0;
  const at = event => { const box = canvas.getBoundingClientRect(); return { x: event.clientX - box.left, z: event.clientY - box.top }; };
  const show = point => {
    const { view } = vandora;
    if (view) $('#vandoraCoords').textContent = `X ${Math.floor(view.x + (point.x - canvas.clientWidth / 2) / view.scale)}  Z ${Math.floor(view.z + (point.z - canvas.clientHeight / 2) / view.scale)}`;
  };
  const world = point => ({ x: vandora.view.x + (point.x - canvas.clientWidth / 2) / vandora.view.scale, z: vandora.view.z + (point.z - canvas.clientHeight / 2) / vandora.view.scale });
  // The right button marks an area; by touch, or with the left one, the button on the map does first
  canvas.addEventListener('contextmenu', event => event.preventDefault());
  canvas.addEventListener('pointerdown', event => {
    canvas.setPointerCapture(event.pointerId);
    pointers.set(event.pointerId, at(event));
    if (pointers.size === 1) moved = 0;
    if (vandora.selection?.drawing) { clearVandoraSelection(); return; } // a second finger: zooming after all
    if (pointers.size > 1 || !vandora.view || !vandora.data || !(event.button === 2 || event.button === 0 && vandora.selecting)) return;
    const { x, z } = world(at(event));
    vandora.section = -1;
    renderVandoraFlight(vandora.data.scan);
    vandora.selection = { x1: x, z1: z, x2: x, z2: z, drawing: true };
    renderVandoraSelection();
  });
  canvas.addEventListener('pointermove', event => {
    const now = at(event);
    show(now);
    const was = pointers.get(event.pointerId);
    if (!was || !vandora.view) return;
    if (vandora.selection?.drawing) {
      const { x, z } = world(now);
      Object.assign(vandora.selection, { x2: x, z2: z });
      moved += Math.abs(now.x - was.x) + Math.abs(now.z - was.z);
      pointers.set(event.pointerId, now);
      drawVandoraSoon();
      return;
    }
    const other = [...pointers].find(([id]) => id !== event.pointerId)?.[1];
    if (other) {
      const factor = Math.hypot(now.x - other.x, now.z - other.z) / Math.max(1, Math.hypot(was.x - other.x, was.z - other.z));
      zoomVandora(factor, other.x, other.z);
      moved = 100;
    } else {
      vandora.view.x -= (now.x - was.x) / vandora.view.scale;
      vandora.view.z -= (now.z - was.z) / vandora.view.scale;
      moved += Math.abs(now.x - was.x) + Math.abs(now.z - was.z);
      drawVandoraSoon();
    }
    pointers.set(event.pointerId, now);
  });
  const up = event => {
    const point = pointers.get(event.pointerId);
    pointers.delete(event.pointerId);
    if (vandora.selection?.drawing) {
      // Only a click: none, and one there was is gone
      if (event.type !== 'pointerup' || moved <= 6) { clearVandoraSelection(); return; }
      vandora.selection.drawing = false;
      vandora.selecting = false;
      renderVandoraSelection();
      drawVandoraSoon();
      return;
    }
    if (event.button === 2) return;
    if (event.type !== 'pointerup' || !point || moved > 6 || !vandora.data || !vandora.view) return;
    const { view } = vandora;
    const near = vandora.data.finds.filter(find => !vandora.kind || find.kind === vandora.kind)
      .map(find => ({ find, away: Math.hypot((find.x - view.x) * view.scale + canvas.clientWidth / 2 - point.x, (find.z - view.z) * view.scale + canvas.clientHeight / 2 - point.z) }))
      .filter(item => item.away < 14).sort((a, b) => a.away - b.away)[0];
    if (!near) {
      const section = vandoraSectionAt(view.x + (point.x - canvas.clientWidth / 2) / view.scale, view.z + (point.z - canvas.clientHeight / 2) / view.scale);
      vandora.section = section === vandora.section ? -1 : section;
      if (vandora.section >= 0) { vandora.selection = null; renderVandoraSelection(); }
      renderVandoraFlight(vandora.data.scan);
      drawVandoraSoon();
      return;
    }
    selectVandoraFind(near.find.id);
    $(`[data-vandora-find="${near.find.id}"]`)?.scrollIntoView({ block: 'nearest' });
  };
  canvas.addEventListener('pointerup', up);
  canvas.addEventListener('pointercancel', up);
  canvas.addEventListener('wheel', event => { event.preventDefault(); const point = at(event); zoomVandora(2 ** (-event.deltaY / 300), point.x, point.z); }, { passive: false });
  canvas.addEventListener('keydown', event => {
    const step = { ArrowLeft: [-80, 0], ArrowRight: [80, 0], ArrowUp: [0, -80], ArrowDown: [0, 80] }[event.key];
    if (step && vandora.view) { vandora.view.x += step[0] / vandora.view.scale; vandora.view.z += step[1] / vandora.view.scale; drawVandoraSoon(); }
    else if (event.key === '+' || event.key === '=') zoomVandora(2);
    else if (event.key === '-') zoomVandora(0.5);
    else if (event.key === 'Escape' && (vandora.selection || vandora.selecting)) clearVandoraSelection();
    else return;
    event.preventDefault();
  });
  new ResizeObserver(drawVandoraSoon).observe(canvas);
  document.addEventListener('visibilitychange', () => { if (vandoraActive()) loadVandora(); });
}
