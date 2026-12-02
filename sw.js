// Offline-Unterstützung: App-Dateien aus dem Netz, bei Offline aus dem Cache.
const CACHE = 'hk-v19';
const SHELL = ['./', 'index.html', 'styles.css', 'app.js', 'store.js', 'calc.js', 'fx.js', 'tricount.js', 'maint.js', 'fuel.js', 'config.js', 'manifest.webmanifest', 'icon.svg', 'icon-192.png'];
self.addEventListener('install', (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', (e) => { e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET') return;
  const sameOrigin = url.origin === location.origin;
  const isLib = url.hostname === 'cdn.jsdelivr.net';
  if (!sameOrigin && !isLib) return; // Wechselkurse & Datenbank immer live
  // App-Dateien immer beim Server nachfragen (kein veralteter Browser-Cache), offline aus dem Cache
  e.respondWith(fetch(sameOrigin ? new Request(e.request, { cache: 'no-cache' }) : e.request).then((r) => {
    if (r.ok) { const copy = r.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); }
    return r;
  }).catch(() => caches.match(e.request).then((r) => r || caches.match('index.html'))));
});
// Push vom Server (Wartungs-Erinnerung)
self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data.json(); } catch { d = { body: e.data ? e.data.text() : '' }; }
  e.waitUntil(self.registration.showNotification(d.title || 'Haushaltskasse', { body: d.body || '', tag: d.tag, icon: 'icon-192.png', badge: 'icon-192.png' }));
});
// Tipp auf eine Erinnerung öffnet die App
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((cs) => (cs[0] ? cs[0].focus() : self.clients.openWindow('./'))));
});
