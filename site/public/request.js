'use strict';

const state = {
  session: null,
  csrfToken: null,
  requests: [],
  adminRequests: [],
  items: [],
  itemMatches: [],
  itemSuggestionIndex: 0,
  selectedRequestItem: null,
  adminModalRestoreFocus: null,
  adminModalCloseTimer: null
};
const $ = selector => document.querySelector(selector);

const STATUS_LABELS = {
  pending: 'Pending', preparing: 'Preparing', ready: 'Waiting for player',
  notified: 'Coordinates sent', completed: 'Completed', cancelled: 'Cancelled'
};

function applyTheme(theme) {
  const nextTheme = theme === 'dark' ? 'dark' : 'light';
  document.documentElement.dataset.theme = nextTheme;
  localStorage.setItem('wm-theme', nextTheme);
  const toggle = $('#themeToggle');
  toggle?.setAttribute('aria-pressed', String(nextTheme === 'dark'));
  toggle?.setAttribute('aria-label', nextTheme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme');
}

function toggleTheme() {
  applyTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');
}

function updateTopbarStuck() {
  $('.request-topbar')?.classList.toggle('topbar-stuck', window.scrollY > 20);
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>'"]/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' })[char]);
}

function formatDate(value) {
  if (!value) return '—';
  return new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value));
}

async function api(path, options = {}) {
  const headers = { ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...(state.csrfToken ? { 'X-CSRF-Token': state.csrfToken } : {}), ...(options.headers || {}) };
  const response = await fetch(path, { credentials: 'same-origin', ...options, headers });
  let payload = {};
  try { payload = await response.json(); } catch { /* Empty response. */ }
  if (!response.ok) throw new Error(payload.error || `Request failed (${response.status})`);
  return payload;
}

function showMessage(message, error = false) {
  const target = $('#pageMessage');
  target.textContent = message;
  target.classList.toggle('error', error);
  target.hidden = false;
  window.clearTimeout(showMessage.timer);
  showMessage.timer = window.setTimeout(() => { target.hidden = true; }, 6500);
}

function hideItemSuggestions() {
  const suggestions = $('#requestItemSuggestions');
  suggestions.hidden = true;
  suggestions.innerHTML = '';
  $('#requestItemSearch').setAttribute('aria-expanded', 'false');
}

function itemMatchScore(item, query) {
  const name = item.name.toLowerCase();
  if (name === query) return 0;
  if (name.startsWith(query)) return 1;
  if (name.split(/\s+/).some(word => word.startsWith(query))) return 2;
  return name.includes(query) ? 3 : 99;
}

function renderItemSuggestions() {
  const input = $('#requestItemSearch');
  const query = input.value.trim().toLowerCase();
  if (!query || !state.items.length) {
    hideItemSuggestions();
    return;
  }
  state.itemMatches = state.items
    .map(item => ({ item, score: itemMatchScore(item, query) }))
    .filter(match => match.score < 99)
    .sort((first, second) => first.score - second.score || first.item.name.length - second.item.name.length || first.item.name.localeCompare(second.item.name))
    .slice(0, 8)
    .map(match => match.item);
  if (!state.itemMatches.length) {
    hideItemSuggestions();
    return;
  }
  state.itemSuggestionIndex = Math.min(state.itemSuggestionIndex, state.itemMatches.length - 1);
  const suggestions = $('#requestItemSuggestions');
  suggestions.innerHTML = state.itemMatches.map((item, index) => `
    <button class="request-item-option${index === state.itemSuggestionIndex ? ' active' : ''}" type="button" role="option" aria-selected="${index === state.itemSuggestionIndex}" data-item-index="${index}">
      <img src="${escapeHtml(item.iconUrl)}" alt="">
      <span>${escapeHtml(item.name)}</span>
    </button>
  `).join('');
  suggestions.hidden = false;
  input.setAttribute('aria-expanded', 'true');
}

function chooseRequestItem(index) {
  const item = state.itemMatches[index];
  if (!item) return;
  state.selectedRequestItem = item;
  $('#requestItemSearch').value = item.name;
  $('#requestItemHint').textContent = `${item.name} selected. Choose an amount and unit.`;
  hideItemSuggestions();
  $('#requestItemAmount').focus();
  $('#requestItemAmount').select();
}

function handleItemSearchInput() {
  const value = $('#requestItemSearch').value.trim();
  if (state.selectedRequestItem?.name !== value) state.selectedRequestItem = null;
  state.itemSuggestionIndex = 0;
  renderItemSuggestions();
}

function handleItemSearchKeydown(event) {
  if ($('#requestItemSuggestions').hidden && ['ArrowDown', 'ArrowUp'].includes(event.key)) renderItemSuggestions();
  if (!state.itemMatches.length || $('#requestItemSuggestions').hidden) return;
  if (event.key === 'ArrowDown') {
    event.preventDefault();
    state.itemSuggestionIndex = (state.itemSuggestionIndex + 1) % state.itemMatches.length;
    renderItemSuggestions();
  } else if (event.key === 'ArrowUp') {
    event.preventDefault();
    state.itemSuggestionIndex = (state.itemSuggestionIndex - 1 + state.itemMatches.length) % state.itemMatches.length;
    renderItemSuggestions();
  } else if (event.key === 'Enter' || event.key === 'Tab') {
    event.preventDefault();
    chooseRequestItem(state.itemSuggestionIndex);
  } else if (event.key === 'Escape') {
    hideItemSuggestions();
  }
}

function addRequestItem() {
  const typedName = $('#requestItemSearch').value.trim().toLowerCase();
  const item = state.selectedRequestItem?.name.toLowerCase() === typedName
    ? state.selectedRequestItem
    : state.items.find(candidate => candidate.name.toLowerCase() === typedName);
  if (!item) {
    showMessage('Choose an item from the suggestions first.', true);
    $('#requestItemSearch').focus();
    return;
  }
  const amount = Number($('#requestItemAmount').value);
  if (!Number.isInteger(amount) || amount < 1 || amount > 999) {
    showMessage('Amount must be a whole number between 1 and 999.', true);
    $('#requestItemAmount').focus();
    return;
  }
  const unit = $('#requestItemUnit').value;
  const unitLabels = {
    item: amount === 1 ? 'item' : 'items',
    stack: amount === 1 ? 'stack' : 'stacks',
    shulker: amount === 1 ? 'shulker box' : 'shulker boxes'
  };
  const line = `${amount} ${unitLabels[unit] || 'items'} of ${item.name}`;
  const resources = $('#resources');
  const nextValue = resources.value.trim() ? `${resources.value.trimEnd()}\n${line}` : line;
  if (nextValue.length > resources.maxLength) {
    showMessage('The order details are too long.', true);
    return;
  }
  resources.value = nextValue;
  resources.dispatchEvent(new Event('input', { bubbles: true }));
  state.selectedRequestItem = null;
  $('#requestItemSearch').value = '';
  $('#requestItemAmount').value = '1';
  $('#requestItemHint').textContent = `${line} added. Add another item or edit the details below.`;
  hideItemSuggestions();
  $('#requestItemSearch').focus();
}

async function loadItemCatalog() {
  try {
    const payload = await api('/api/request/items');
    state.items = Array.isArray(payload.items) ? payload.items : [];
    $('#requestItemHint').textContent = state.items.length
      ? `${state.items.length.toLocaleString('en-US')} Minecraft items available. Start typing to search.`
      : 'Enter your order details manually below.';
  } catch {
    $('#requestItemSearch').disabled = true;
    $('#requestItemAdd').disabled = true;
    $('#requestItemHint').textContent = 'The item catalog is unavailable. Enter your order details manually below.';
  }
}

function renderAccount() {
  const session = state.session;
  if (session?.requester) {
    const avatar = session.requester.avatarUrl
      ? `<img src="${escapeHtml(session.requester.avatarUrl)}" data-fallback="" alt="">`
      : '<span class="account-avatar"></span>';
    $('#accountArea').innerHTML = `<div class="account-chip">${avatar}<span>${escapeHtml(session.requester.displayName)}</span></div><button id="requestLogout" class="ghost-button" type="button">Log out</button>`;
    $('#requestLogout').addEventListener('click', logout);
  } else if (session?.admin) {
    $('#accountArea').innerHTML = `<div class="account-chip"><span>Administrator: ${escapeHtml(session.admin.username)}</span></div>`;
  } else {
    $('#accountArea').innerHTML = `
      <a class="ghost-button request-nav-link account-sign-in" href="/api/request/auth/start">
        <svg class="discord-icon" viewBox="0 0 24 24" aria-hidden="true">
          <path fill="currentColor" d="M19.54 5.34A17.3 17.3 0 0 0 15.3 4c-.2.36-.44.84-.6 1.22a16.1 16.1 0 0 0-4.72 0A12 12 0 0 0 9.36 4c-1.5.26-2.92.72-4.24 1.34C2.44 9.3 1.72 13.16 2.08 16.96a17.1 17.1 0 0 0 5.2 2.62c.42-.56.8-1.16 1.12-1.78-.62-.24-1.22-.52-1.78-.86l.44-.34c3.44 1.58 7.18 1.58 10.58 0l.46.34c-.58.34-1.18.62-1.8.86.32.62.7 1.22 1.12 1.78a17 17 0 0 0 5.2-2.62c.44-4.4-.74-8.22-3.08-11.62ZM8.86 14.66c-1.04 0-1.9-.96-1.9-2.14s.84-2.14 1.9-2.14c1.06 0 1.92.98 1.9 2.14 0 1.18-.84 2.14-1.9 2.14Zm6.98 0c-1.04 0-1.9-.96-1.9-2.14s.84-2.14 1.9-2.14c1.06 0 1.92.98 1.9 2.14 0 1.18-.84 2.14-1.9 2.14Z"/>
        </svg>
        <span>Sign in</span>
      </a>`;
  }
}

function requestCard(request) {
  const delivery = request.deliveryCoordinates
    ? `<div class="delivery-result"><small>DELIVERY COORDINATES</small><strong>${escapeHtml(request.deliveryCoordinates)}</strong></div>`
    : '';
  const note = request.adminNote ? `<div class="request-meta"><span>Note: ${escapeHtml(request.adminNote)}</span></div>` : '';
  return `<article class="request-card">
    <div class="request-card-head"><span class="request-id">Request #${escapeHtml(request.id)}</span><span class="status status-${escapeHtml(request.status)}">${escapeHtml(STATUS_LABELS[request.status] || request.status)}</span></div>
    <p class="request-resources">${escapeHtml(request.resources)}</p>
    ${delivery}${note}
    <div class="request-meta"><span>Player: ${escapeHtml(request.minecraftUsername)}</span><span>${escapeHtml(formatDate(request.createdAt))}</span></div>
  </article>`;
}

function renderRequests() {
  const activeCount = state.requests.filter(request => ['pending', 'preparing', 'ready', 'notified'].includes(request.status)).length;
  const quota = $('#requestQuota');
  const historyCount = $('#requestHistoryCount');
  if (quota) quota.textContent = `${activeCount} / 3`;
  if (historyCount) historyCount.textContent = state.requests.length
    ? `${state.requests.length} ${state.requests.length === 1 ? 'request' : 'requests'}`
    : 'No requests';
  $('#requestList').innerHTML = state.requests.length
    ? state.requests.map(requestCard).join('')
    : '<div class="empty-state">Your requests will appear here.</div>';
}

function parseDeliveryCoordinates(value) {
  const raw = String(value || '').trim();
  const lower = raw.toLowerCase();
  const dimension = lower.includes('nether') ? 'Nether' : lower.includes('end') ? 'The End' : 'Overworld';
  const byAxis = axis => raw.match(new RegExp(`\\b${axis}\\s*[:=]?\\s*(-?\\d+)`, 'i'))?.[1] || '';
  let x = byAxis('x');
  let y = byAxis('y');
  let z = byAxis('z');
  if (!x || !y || !z) {
    const values = raw.match(/-?\d+/g) || [];
    if (values.length === 3) [x, y, z] = values;
  }
  return { dimension, x, y, z };
}

function coordinateOption(value, selected) {
  return `<option value="${escapeHtml(value)}"${value === selected ? ' selected' : ''}>${escapeHtml(value)}</option>`;
}

function deliveryCoordinatesFromCard(card, required) {
  const picker = card.querySelector('.admin-coordinate-picker');
  const dimension = picker.querySelector('[name="deliveryDimension"]').value;
  const values = ['X', 'Y', 'Z'].map(axis => picker.querySelector(`[name="delivery${axis}"]`).value.trim());
  const original = picker.dataset.originalCoordinates || '';
  if (values.every(value => !value)) {
    if (original) return original;
    if (!required) return '';
    throw new Error('Enter the X, Y and Z delivery coordinates.');
  }
  if (values.some(value => !/^-?\d+$/.test(value))) {
    throw new Error('X, Y and Z must be whole numbers.');
  }
  return `${dimension}: X ${values[0]}, Y ${values[1]}, Z ${values[2]}`;
}

function adminRequestCard(request) {
  const requester = request.requester || {};
  // Discord addresses die once the person changes their picture: the Minecraft head stands in
  const head = `/api/minecraft-avatar?username=${encodeURIComponent(request.minecraftUsername || 'Steve')}`;
  const avatar = `<img src="${escapeHtml(requester.avatarUrl || head)}" data-fallback="${escapeHtml(head)}" alt="">`;
  const locked = ['ready', 'notified', 'completed', 'cancelled'].includes(request.status);
  const coordinates = parseDeliveryCoordinates(request.deliveryCoordinates);
  const coordinateLock = locked ? ' disabled' : '';
  const coordinateReadonly = locked ? ' readonly' : '';
  return `<article class="admin-request" data-request-id="${escapeHtml(request.id)}">
    <button class="admin-request-summary" type="button" data-admin-open aria-haspopup="dialog" aria-controls="adminRequestModal">
      <span class="admin-summary-player">${avatar}<span class="admin-summary-copy"><strong>${escapeHtml(request.minecraftUsername)}</strong><small><span>Request #${escapeHtml(request.id)}</span><span>Created ${escapeHtml(formatDate(request.createdAt))}</span></small></span></span>
      <span class="status status-${escapeHtml(request.status)}">${escapeHtml(STATUS_LABELS[request.status] || request.status)}</span>
    </button>
    <div class="admin-request-details" hidden>
      <div class="admin-request-order">
        <p class="eyebrow">Order details</p>
        <p class="request-resources">${escapeHtml(request.resources)}</p>
        <div class="request-meta"><span>Discord: ${escapeHtml(requester.displayName || requester.discordUsername || 'Unknown')}</span>${request.notifiedAt ? `<span>Sent ${escapeHtml(formatDate(request.notifiedAt))}</span>` : ''}</div>
      </div>
      <form class="admin-form">
        <fieldset class="admin-coordinate-picker" data-original-coordinates="${escapeHtml(request.deliveryCoordinates || '')}">
          <legend>Delivery coordinates</legend>
          <label><span>Dimension</span><select name="deliveryDimension"${coordinateLock}>${coordinateOption('Overworld', coordinates.dimension)}${coordinateOption('Nether', coordinates.dimension)}${coordinateOption('The End', coordinates.dimension)}</select></label>
          <div class="admin-coordinate-grid">
            <label><span>X</span><input name="deliveryX" inputmode="numeric" maxlength="10" placeholder="120" value="${escapeHtml(coordinates.x)}"${coordinateReadonly}></label>
            <label><span>Y</span><input name="deliveryY" inputmode="numeric" maxlength="10" placeholder="64" value="${escapeHtml(coordinates.y)}"${coordinateReadonly}></label>
            <label><span>Z</span><input name="deliveryZ" inputmode="numeric" maxlength="10" placeholder="-840" value="${escapeHtml(coordinates.z)}"${coordinateReadonly}></label>
          </div>
        </fieldset>
        <label><span>Note for the player</span><textarea name="adminNote" maxlength="500" ${locked ? 'readonly' : ''}>${escapeHtml(request.adminNote || '')}</textarea></label>
        <div class="admin-actions">
          ${request.status === 'pending' ? '<button class="small-action" type="button" data-status="preparing">Start preparing</button>' : ''}
          ${['pending', 'preparing'].includes(request.status) ? '<button class="small-action ready" type="button" data-status="ready">Ready &amp; Queue</button><button class="small-action danger" type="button" data-status="cancelled">Cancel</button>' : ''}
          ${request.status === 'ready' && !request.deliveryQueued ? '<button class="small-action ready" type="button" data-status="ready">Retry queueing</button>' : ''}
          ${request.status === 'notified' ? '<button class="small-action ready" type="button" data-status="completed">Complete</button>' : ''}
        </div>
      </form>
    </div>
  </article>`;
}

function renderAdminRequests() {
  $('#adminRequestList').innerHTML = state.adminRequests.length
    ? state.adminRequests.map(adminRequestCard).join('')
    : '<div class="empty-state">No requests match this status.</div>';
}

function openAdminRequestModal(card, trigger) {
  const modal = $('#adminRequestModal');
  const details = card.querySelector('.admin-request-details');
  if (!details || typeof modal.showModal !== 'function') return;
  window.clearTimeout(state.adminModalCloseTimer);
  state.adminModalRestoreFocus = trigger;
  modal.classList.remove('closing');
  modal.dataset.requestId = card.dataset.requestId;
  $('#adminRequestModalTitle').textContent = `Request #${card.dataset.requestId}`;
  $('#adminRequestModalContent').innerHTML = details.innerHTML;
  document.body.classList.add('request-modal-open');
  modal.showModal();
  $('#adminRequestModalClose').focus();
}

function closeAdminRequestModal() {
  const modal = $('#adminRequestModal');
  if (!modal.open || modal.classList.contains('closing')) return;
  modal.classList.add('closing');
  state.adminModalCloseTimer = window.setTimeout(() => {
    modal.close();
    modal.classList.remove('closing');
    modal.removeAttribute('data-request-id');
    $('#adminRequestModalContent').innerHTML = '';
    document.body.classList.remove('request-modal-open');
    if (state.adminModalRestoreFocus?.isConnected) state.adminModalRestoreFocus.focus();
    state.adminModalRestoreFocus = null;
  }, 190);
}

async function loadRequests() {
  if (!state.session?.requester) return;
  const payload = await api('/api/request/requests');
  state.requests = payload.requests || [];
  renderRequests();
}

async function loadAdminRequests() {
  if (!state.session?.admin) return;
  const filter = $('#adminStatusFilter').value;
  const payload = await api(`/api/request/requests${filter ? `?status=${encodeURIComponent(filter)}` : ''}`);
  state.adminRequests = payload.requests || [];
  renderAdminRequests();
}

async function submitRequest(event) {
  event.preventDefault();
  const button = $('#requestSubmit');
  button.disabled = true;
  try {
    const payload = await api('/api/request/requests', {
      method: 'POST',
      body: JSON.stringify({ minecraftUsername: $('#minecraftUsername').value, resources: $('#resources').value })
    });
    $('#resources').value = '';
    state.selectedRequestItem = null;
    $('#requestItemSearch').value = '';
    $('#requestItemAmount').value = '1';
    state.requests.unshift(payload.request);
    renderRequests();
    showMessage(`Request #${payload.request.id} was submitted.`);
  } catch (error) { showMessage(error.message, true); }
  finally { button.disabled = false; }
}

async function updateAdminRequest(card, status) {
  const requestId = card.dataset.requestId;
  const button = card.querySelector(`[data-status="${status}"]`);
  let deliveryCoordinates;
  try {
    deliveryCoordinates = deliveryCoordinatesFromCard(card, status === 'ready');
  } catch (error) {
    showMessage(error.message, true);
    return;
  }
  if (button) button.disabled = true;
  try {
    await api(`/api/request/requests/${encodeURIComponent(requestId)}`, {
      method: 'PATCH',
      body: JSON.stringify({
        status,
        deliveryCoordinates,
        adminNote: card.querySelector('[name="adminNote"]').value
      })
    });
    closeAdminRequestModal();
    await loadAdminRequests();
    showMessage(status === 'ready' ? `Coordinates for request #${requestId} were queued.` : `Request #${requestId} was updated.`);
  } catch (error) {
    await loadAdminRequests().catch(() => {});
    showMessage(error.message, true);
    if (button?.isConnected) button.disabled = false;
  }
}

async function logout() {
  try { await api('/api/request/auth/logout', { method: 'POST' }); }
  catch (error) { showMessage(error.message, true); return; }
  if (typeof window.navigateWithPageTransition === 'function') window.navigateWithPageTransition('/request');
  else window.location.assign('/request');
}

async function init() {
  applyTheme(localStorage.getItem('wm-theme') || 'light');
  const query = new URLSearchParams(window.location.search);
  if (query.has('auth_error')) showMessage('Discord sign-in failed. Please try again.', true);
  try {
    state.session = await api('/api/request/session');
    state.csrfToken = state.session.csrfToken || null;
  } catch (error) {
    showMessage(error.message, true);
    return;
  }
  renderAccount();
  const requester = state.session.requester;
  $('#requesterApp').hidden = !requester;
  $('#loginPrompt').hidden = Boolean(requester) || Boolean(state.session.admin);
  $('#adminApp').hidden = !state.session.admin;
  if (requester) {
    $('#minecraftUsername').value = requester.minecraftUsername || '';
    $('#heroAction').textContent = 'Create a request';
    $('#heroAction').href = '#requesterApp';
    $('#authHint').textContent = `Signed in as ${requester.displayName}.`;
    await Promise.all([
      loadRequests().catch(error => showMessage(error.message, true)),
      loadItemCatalog()
    ]);
  } else if (!state.session.discordConfigured) {
    $('#heroAction').classList.add('disabled');
    $('#heroAction').href = '#';
    $('#authHint').textContent = 'Discord sign-in has not been configured yet.';
  }
  if (state.session.admin) await loadAdminRequests().catch(error => showMessage(error.message, true));
  if (query.has('auth') || query.has('auth_error')) window.history.replaceState({}, '', '/request');
}

$('#requestForm').addEventListener('submit', submitRequest);
$('#requestItemSearch').addEventListener('input', handleItemSearchInput);
$('#requestItemSearch').addEventListener('focus', renderItemSuggestions);
$('#requestItemSearch').addEventListener('keydown', handleItemSearchKeydown);
$('#requestItemAdd').addEventListener('click', addRequestItem);
[$('#requestItemAmount'), $('#requestItemUnit')].forEach(control => control.addEventListener('keydown', event => {
  if (event.key !== 'Enter') return;
  event.preventDefault();
  addRequestItem();
}));
$('#requestItemSuggestions').addEventListener('pointerdown', event => {
  const option = event.target.closest('[data-item-index]');
  if (!option) return;
  event.preventDefault();
  chooseRequestItem(Number(option.dataset.itemIndex));
});
document.addEventListener('pointerdown', event => {
  if (!event.target.closest('.request-item-search')) hideItemSuggestions();
});
$('#themeToggle').addEventListener('click', toggleTheme);
window.addEventListener('scroll', updateTopbarStuck, { passive: true });
updateTopbarStuck();
$('#refreshRequests').addEventListener('click', () => loadRequests().catch(error => showMessage(error.message, true)));
$('#refreshAdmin').addEventListener('click', () => loadAdminRequests().catch(error => showMessage(error.message, true)));
$('#adminStatusFilter').addEventListener('change', () => loadAdminRequests().catch(error => showMessage(error.message, true)));
// Image errors do not bubble: caught on the way down, for the list and the dialog alike
document.addEventListener('error', event => {
  const image = event.target;
  if (image.tagName !== 'IMG' || image.dataset.fallback == null) return;
  const { fallback } = image.dataset;
  delete image.dataset.fallback;
  if (!fallback || image.getAttribute('src') === fallback) image.remove();
  else image.src = fallback;
}, true);
$('#adminRequestList').addEventListener('click', event => {
  const opener = event.target.closest('[data-admin-open]');
  if (!opener) return;
  openAdminRequestModal(opener.closest('[data-request-id]'), opener);
});
$('#adminRequestModal').addEventListener('click', event => {
  if (event.target === event.currentTarget || event.target.closest('[data-admin-modal-close]')) {
    closeAdminRequestModal();
    return;
  }
  const button = event.target.closest('[data-status]');
  if (!button) return;
  const card = button.closest('[data-request-id]');
  updateAdminRequest(card, button.dataset.status);
});
$('#adminRequestModal').addEventListener('cancel', event => {
  event.preventDefault();
  closeAdminRequestModal();
});

init();
