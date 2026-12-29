// Works offline after the first visit. The network wins when it is there, so updates arrive at once.
const CACHE = 'dheere-1';
const FILES = ['./', 'style.css', 'icon.svg', 'manifest.webmanifest', 'fonts/InstrumentSans.woff2', ...['app', 'analyse', 'demo', 'fft', 'store', 'stretch', 'wav', 'wave', 'worker', 'worklet'].map((f) => `js/${f}.js`)];
addEventListener('install', (e) => e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)).then(() => skipWaiting())));
addEventListener('activate', (e) => e.waitUntil(caches.keys().then((k) => Promise.all(k.filter((n) => n !== CACHE && n.startsWith('dheere-')).map((n) => caches.delete(n)))).then(() => clients.claim())));
addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET' || !e.request.url.startsWith(self.registration.scope)) return;
  e.respondWith(fetch(e.request).then((r) => { if (r.ok) { const copy = r.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); } return r; }).catch(() => caches.match(e.request, { ignoreSearch: true })));
});
