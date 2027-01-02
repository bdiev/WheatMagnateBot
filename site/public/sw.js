'use strict';

const CACHE_VERSION = '493';
const CACHE_NAME = `wheatmagnatebot-v${CACHE_VERSION}`;
const APP_SHELL = [
  '/',
  '/index.html',
  '/request',
  '/request.html',
  '/request.css',
  '/request.js',
  '/pwa-update.js',
  '/page-transitions.js',
  '/player-accent.js',
  '/vendor/skinview3d/skinview3d.bundle.js',
  '/minecraft-skin-viewer.js',
  '/styles.css',
  '/public-player.css',
  '/theme-init.js',
  '/map-mover.js',
  '/vandora.js',
  '/app.js',
  '/manifest.webmanifest',
  '/backgrounds/player-skin-scene-01.webp',
  '/backgrounds/player-skin-scene-02.webp',
  '/backgrounds/player-skin-scene-03.webp',
  '/backgrounds/player-skin-scene-04.webp',
  '/backgrounds/player-skin-scene-05.webp',
  '/backgrounds/player-skin-scene-06.webp',
  '/backgrounds/player-skin-scene-07.webp',
  '/backgrounds/player-skin-scene-08.webp',
  '/items/Wheat.png',
  '/items/Writable_Book.png',
  '/items/Icon_Search.png',
  '/items/Sunflower.png',
  '/items/Moon.png',
  '/items/Firework_Rocket.png',
  '/items/Lead.png',
  '/items/Muted.png',
  '/items/Unmuted.png',
  '/items/Netherite_Sword.png',
  '/items/Lever.png',
  '/items/Clock.png',
  '/items/Iron_Sword.png',
  '/items/Target.png',
  '/items/Blaze_Powder.png',
  '/logos/namemc_dark.png',
  '/logos/reply.png'
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(cache => Promise.all(APP_SHELL.map(async url => {
        // A versioned URL cannot be satisfied by an older service worker's
        // canonical cache entry. Store the fresh response under its canonical
        // key so normal page requests still resolve instantly.
        const separator = url.includes('?') ? '&' : '?';
        const response = await fetch(`${url}${separator}app-shell=${CACHE_VERSION}`, { cache: 'reload' });
        if (!response.ok) throw new Error(`Could not refresh ${url}: HTTP ${response.status}`);
        await cache.put(url, response);
      })))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(
        keys
          .filter(key => key !== CACHE_NAME)
          .map(key => caches.delete(key))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('message', event => {
  if (event.data?.type === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('fetch', event => {
  const request = event.request;
  const url = new URL(request.url);

  if (url.origin !== self.location.origin || url.pathname.startsWith('/api/')) {
    return;
  }

  if (request.mode === 'navigate') {
    const fallbackPath = url.pathname === '/request' || url.pathname === '/request/' || url.pathname === '/request.html'
      ? '/request.html'
      : '/index.html';
    event.respondWith(
      fetch(request).then(response => {
        const copy = response.clone();
        caches.open(CACHE_NAME).then(cache => cache.put(fallbackPath, copy));
        return response;
      }).catch(() => caches.match(fallbackPath)).then(response => {
        if (response) return response;
        return new Response('Dashboard is unavailable offline.', {
          status: 503,
          headers: { 'Content-Type': 'text/plain; charset=utf-8' }
        });
      })
    );
    return;
  }

  if (request.method !== 'GET') return;

  if (['script', 'style', 'worker'].includes(request.destination)) {
    event.respondWith(
      fetch(request).then(response => {
        const copy = response.clone();
        caches.open(CACHE_NAME).then(cache => cache.put(request, copy));
        return response;
      }).catch(() => caches.match(request))
    );
    return;
  }

  event.respondWith(
    caches.match(request).then(cached => {
      if (cached) return cached;
      return fetch(request).then(response => {
        const copy = response.clone();
        caches.open(CACHE_NAME).then(cache => cache.put(request, copy));
        return response;
      });
    })
  );
});

self.addEventListener('push', event => {
  let payload = {};
  try { payload = event.data?.json() || {}; } catch { payload = {}; }
  const title = String(payload.title || 'WheatMagnateBot alert').slice(0, 80);
  const options = {
    // Keep a defensive cap, but retain enough text for expanded daily reports
    // and per-account supply estimates in Notification Center.
    body: String(payload.body || 'Open the dashboard for details.').slice(0, 2000),
    icon: payload.icon || '/items/Wheat.png',
    badge: payload.badge || '/items/Wheat.png',
    tag: String(payload.tag || 'wheatmagnate-alert').slice(0, 128),
    data: { url: String(payload.data?.url || '/').startsWith('/') ? payload.data.url : '/' },
    requireInteraction: Boolean(payload.requireInteraction)
  };
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('pushsubscriptionchange', event => {
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(clients => {
    for (const client of clients) client.postMessage({ type: 'push_subscription_changed' });
  }));
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const url = new URL(event.notification.data?.url || '/', self.location.origin);
  const destination = url.searchParams.get('push') || 'settings';
  const player = url.searchParams.get('player') || null;
  const accountId = url.searchParams.get('accountId') || null;
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(async clients => {
    const sameOriginClients = clients.filter(item => new URL(item.url).origin === self.location.origin);
    const client = sameOriginClients.find(item => item.visibilityState === 'visible') || sameOriginClients[0];
    if (client) {
      await client.focus();
      client.postMessage({ type: 'open_push_destination', destination, player, accountId });
      return;
    }
    return self.clients.openWindow(url.href);
  }));
});
