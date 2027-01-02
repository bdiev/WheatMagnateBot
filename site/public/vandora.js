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
  view: null, frame: 0, timer: 0, loading: null, busy: false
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
    try {
      const query = new URLSearchParams({ since: String(vandora.now) });
      if (vandora.accountId) query.set('accountId', vandora.accountId);
      const asked = vandora.accountId;
      const data = await fetchJson(`/api/vandora?${query}`);
      if (asked !== vandora.accountId) return; // another bot was picked meanwhile
      takeVandora(data);
      await ensureItemIcons().catch(() => null);
      renderVandora();
    } catch (error) {
      $('#vandoraMessage').textContent = `Could not load: ${error.message}`;
      $('#vandoraMessage').dataset.tone = 'error';
    } finally {
      vandora.loading = null;
      clearTimeout(vandora.timer);
      if (vandoraActive()) vandora.timer = setTimeout(loadVandora, vandoraScanning() ? 2_000 : 15_000);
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
  vandora.now = data.now;
  vandora.data = data;
  vandora.accountId = data.accountId;
  if (first || other) {
    if (data.scan) {
      // The last scan's numbers, unless others are being typed in
      const untouched = !$('#vandoraX').value && !$('#vandoraZ').value;
      for (const [id, value] of [['#vandoraX', data.scan.x], ['#vandoraZ', data.scan.z], ['#vandoraRadius', data.scan.radius]]) {
        if (untouched || !$(id).value || !first) $(id).value = value;
      }
    }
    showVandoraArea();
  }
}

// ---------- The scan

function vandoraStateText(data) {
  const { scan } = data;
  if (!scan) return { state: 'idle', title: 'No scan yet', text: 'Enter the middle of the place and how far around it to look.' };
  const left = scan.progress.x === undefined ? null : Math.hypot(scan.progress.x - scan.x, scan.progress.z - scan.z) - scan.radius;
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
    const eta = scan.progress.etaSeconds;
    return { state: 'running', title: phase === 'CLEANUP' ? 'Going over what was missed' : 'Scanning', text: eta ? `About ${formatDurationMs(eta * 1000)} left.` : '' };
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
  for (const button of $$('#vandoraView [data-vandora-action]')) button.disabled = vandora.busy;
  $('#vandoraErase').hidden = running || !(data.finds.length || vandora.tiles.size);
  renderVandoraFinds();
  drawVandoraSoon();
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
    const scale = Math.min(width, height) / (scan.radius * 2 * 1.15);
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
  const ctx = canvas.getContext('2d');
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
  if (scan) {
    ctx.strokeStyle = vandoraColor('--accent');
    ctx.lineWidth = 2;
    ctx.setLineDash([8, 6]);
    ctx.strokeRect(sx(scan.x - scan.radius), sz(scan.z - scan.radius), scan.radius * 2 * view.scale, scan.radius * 2 * view.scale);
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
  if (scan?.state === 'running' && scan.progress.x !== undefined) {
    const x = sx(scan.progress.x);
    const z = sz(scan.progress.z);
    ctx.beginPath();
    ctx.moveTo(x, z - 10); ctx.lineTo(x + 8, z + 7); ctx.lineTo(x - 8, z + 7);
    ctx.closePath();
    ctx.fillStyle = vandoraColor('--area-player');
    ctx.fill();
    ctx.stroke();
  }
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
  canvas.addEventListener('pointerdown', event => { canvas.setPointerCapture(event.pointerId); pointers.set(event.pointerId, at(event)); if (pointers.size === 1) moved = 0; });
  canvas.addEventListener('pointermove', event => {
    const now = at(event);
    show(now);
    const was = pointers.get(event.pointerId);
    if (!was || !vandora.view) return;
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
    if (event.type !== 'pointerup' || !point || moved > 6 || !vandora.data || !vandora.view) return;
    const { view } = vandora;
    const near = vandora.data.finds.filter(find => !vandora.kind || find.kind === vandora.kind)
      .map(find => ({ find, away: Math.hypot((find.x - view.x) * view.scale + canvas.clientWidth / 2 - point.x, (find.z - view.z) * view.scale + canvas.clientHeight / 2 - point.z) }))
      .filter(item => item.away < 14).sort((a, b) => a.away - b.away)[0];
    if (!near) return;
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
    else return;
    event.preventDefault();
  });
  new ResizeObserver(drawVandoraSoon).observe(canvas);
  document.addEventListener('visibilitychange', () => { if (vandoraActive()) loadVandora(); });
}
