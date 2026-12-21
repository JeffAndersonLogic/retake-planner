/* Retake Planner, the offline copy (1.8.2, 2026-12-21).
 *
 * This service worker lets the installed app open with no internet. It keeps a copy of
 * the site's own files, the ones listed in FILES, and nothing else. Student files never
 * pass through it: the page reads a Canvas export or a question map with FileReader, in
 * the tab, and never requests one, so there is nothing of a student's for it to see.
 *
 * Network first: when the computer is online every file comes fresh from the site, so an
 * update reaches the app on its next open. The copy is used only when the site cannot be
 * reached. It answers this site's own GET requests and leaves every other request alone.
 *
 * VERSION must match package.json, and FILES must match what index.html asks for:
 * test/app.test.js fails on either. */
'use strict';
const VERSION = '1.8.2';
const CACHE = 'retake-planner-' + VERSION;
const FILES = [
  './',
  'index.html',
  'manifest.webmanifest',
  'retake-planner.css?v=' + VERSION,
  'retake-planner-engine.js?v=' + VERSION,
  'retake-planner-app.js?v=' + VERSION,
  'assets/fonts/andersonlogic/cormorant-garamond-latin-wght-normal.woff2',
  'assets/fonts/andersonlogic/cormorant-garamond-latin-wght-italic.woff2',
  'assets/fonts/andersonlogic/eb-garamond-latin-wght-normal.woff2',
  'assets/fonts/andersonlogic/eb-garamond-latin-wght-italic.woff2',
  'assets/fonts/andersonlogic/cinzel-latin-wght-normal.woff2',
  'assets/images/brand/andersonlogic/al-favicon.png',
  'assets/images/brand/andersonlogic/al-logo-mark.png',
  'assets/images/brand/andersonlogic/al-logo-wordmark.png',
  'assets/images/partners/magicschool-logo.png',
  'assets/images/app/retake-planner-192.png',
  'assets/images/app/retake-planner-512.png',
  'assets/images/app/retake-planner-maskable-512.png',
  'assets/images/app/retake-planner-apple-180.png'
];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(FILES)).then(() => self.skipWaiting()));
});

// A new version drops the old copy, so the app never keeps two.
self.addEventListener('activate', event => {
  event.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k.startsWith('retake-planner-') && k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  event.respondWith(fetch(req).then(res => {
    if (res.ok && FILES.some(f => new URL(f, self.registration.scope).href === req.url)) {
      const copy = res.clone();
      caches.open(CACHE).then(cache => cache.put(req, copy));
    }
    return res;
  }).catch(() => caches.match(req).then(hit => hit || (req.mode === 'navigate' ? caches.match('./') : Response.error()))));
});
