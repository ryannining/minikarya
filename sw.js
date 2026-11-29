'use strict';
// MiniSketch Offline-First Service Worker
// Caches core shell + all lazy bundles (KaryaCNC CAM, Nesting, Boolean, Trace, Fonts, Docs)
// so desktop and mobile PWA installations work 100% offline.

const CACHE_VERSION = 'minisketch-v1';
const CACHE_NAME = 'minisketch-cache-' + CACHE_VERSION;

const CORE_ASSETS = [
  '/',
  '/index.html',
  '/styles.css',
  '/manifest.webmanifest',
  '/icon.svg',
  '/pwa-192x192.png',
  '/pwa-512x512.png',
  '/pwa-maskable-512x512.png',
  '/apple-touch-icon.png',
  '/loader.js',
  '/fonts/fonts.js',
  '/tools/registry.js',
  '/ui-i18n.js',
  '/core.js',
  '/app.js',
  '/app/pwa-ui.js',
  '/ui/modals.js',
  '/help.js',
  '/tools/clipper.js',
  '/tools/karyacnc-lib.js',
  '/app/karyacnc-cam.js',
  '/tools/nest.js',
  '/tools/nest_io.js',
  '/tools/nest_worker.js',
  '/app/nesting-ui.js',
  '/tools/path-bool.js',
  '/app/boolean-engine.js',
  '/tools/imagetracer.js',
  '/tools/subpixel_trace.js',
  '/tools/trace.js',
  '/tools/trace_worker.js',
  '/app/image-trace-ui.js',
  '/app/cnc-cost.js',
  '/app/svg-import.js',
  '/app/pdf-cdr-import.js',
  '/app/settings-ui.js',
  '/app/docs-help.js',
  '/extensions/manager.js',
  '/cloud/sync.js',
  '/fonts/hershey-data.js',
  '/fonts/hershey.js',
  '/fonts/catalog.json',
  '/ai/skills.js',
  '/ai/ui-strings.js',
  '/ai/prompt.js',
  '/ai/chat.js'
];

const OPTIONAL_ASSETS = [
  '/favicon.ico',
  '/tools/box.js',
  '/tools/finger.js',
  '/tools/flex.js',
  '/tools/gear.js',
  '/tools/hinge.js',
  '/tools/paintrack.js',
  '/tools/paneliklan.js',
  '/tools/pulltop.js',
  '/tools/sashiko.js',
  '/tools/slidetop.js',
  '/tools/slot.js',
  '/tools/spiral.js',
  '/tools/textweld.js',
  '/tools/wall.js',
  '/docs/index.html',
  '/docs/help.css',
  '/docs/help.js',
  '/docs/search-data.js',
  '/docs/karyacnc.html',
  '/docs/draw.html',
  '/docs/edit.html',
  '/docs/arrange.html',
  '/docs/constrain.html',
  '/docs/files.html',
  '/docs/import.html',
  '/docs/layers.html',
  '/docs/nesting.html',
  '/docs/parts.html',
  '/docs/settings.html',
  '/docs/shortcuts.html',
  '/docs/solver.html',
  '/docs/text.html',
  '/docs/tools.html',
  '/docs/trace.html',
  '/docs/extensions.html',
  '/docs/ai.html'
];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    // Precache core assets cleanly; bypass HTTP cache so upgrades stay fresh.
    await Promise.allSettled(
      CORE_ASSETS.map((url) =>
        fetch(new Request(url, { cache: 'reload' })).then((resp) => {
          if (resp && resp.ok) return cache.put(url, resp);
        })
      )
    );
    await Promise.allSettled(
      OPTIONAL_ASSETS.map((url) =>
        fetch(new Request(url, { cache: 'reload' })).then((resp) => {
          if (resp && resp.ok) return cache.put(url, resp);
        })
      )
    );
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(
      keys
        .filter((k) => k.startsWith('minisketch-cache-') && k !== CACHE_NAME)
        .map((k) => caches.delete(k))
    );
    await self.clients.claim();
  })());
});

self.addEventListener('message', (event) => {
  if (event && event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

function isBypassPath(pathname) {
  return (
    pathname === '/health' ||
    pathname.startsWith('/api/') ||
    pathname === '/sw.js'
  );
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (!req || req.method !== 'GET') return;

  let url;
  try {
    url = new URL(req.url);
  } catch (err) {
    return;
  }

  // Only handle same-origin HTTP(S) static assets; leave APIs and external LAN/ESP requests untouched.
  if (url.origin !== self.location.origin) return;
  if (isBypassPath(url.pathname)) return;

  // Navigation requests (app shell & docs): Network-First with timeout -> cached fallback
  if (req.mode === 'navigate') {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE_NAME);
      try {
        const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
        const timer = ctrl ? setTimeout(() => ctrl.abort(), 2500) : null;
        const netResp = await fetch(req, ctrl ? { signal: ctrl.signal } : undefined);
        if (timer) clearTimeout(timer);
        if (netResp && netResp.ok) {
          cache.put(req, netResp.clone()).catch(() => {});
          return netResp;
        }
      } catch (err) {
        /* offline or slow network -> fall through to cache */
      }
      const cached =
        (await cache.match(req, { ignoreSearch: true })) ||
        (await cache.match('/index.html')) ||
        (await cache.match('/'));
      if (cached) return cached;
      return new Response('Offline — open MiniSketch once online to cache assets.', {
        status: 503,
        headers: { 'Content-Type': 'text/plain; charset=utf-8' }
      });
    })());
    return;
  }

  // Static app & bundle assets: Stale-While-Revalidate (instant offline + silent refresh)
  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME);
    const cached = await cache.match(req, { ignoreSearch: url.pathname.startsWith('/docs/') });
    const netPromise = fetch(req)
      .then((netResp) => {
        if (netResp && netResp.ok && netResp.type === 'basic') {
          cache.put(req, netResp.clone()).catch(() => {});
        }
        return netResp;
      })
      .catch(() => null);

    if (cached) {
      event.waitUntil(netPromise);
      return cached;
    }

    const netResp = await netPromise;
    if (netResp) return netResp;

    return new Response('Offline asset unavailable', {
      status: 504,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' }
    });
  })());
});
