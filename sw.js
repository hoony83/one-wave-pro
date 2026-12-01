// ONE WAVE PRO offline copy. It only handles this app's own files and never sends data anywhere.
// Other apps on the same github.io address share the browser's cache list, so only caches with our own prefix are removed.
const PREFIX = 'one-wave-pro-', CACHE = PREFIX + '2.2.1';
const FILES = ['./', './manifest.webmanifest', './icon-192.png', './icon-512.png'];
const own = (p) => new URL(p, self.registration.scope).href;

self.addEventListener('install', (e) => e.waitUntil(
  caches.open(CACHE).then((c) => c.addAll(FILES.map((f) => new Request(own(f), { cache: 'reload' })))).then(() => self.skipWaiting())));

self.addEventListener('activate', (e) => e.waitUntil(
  caches.keys().then((keys) => Promise.all(keys.filter((k) => k.startsWith(PREFIX) && k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())));

// The page: the newest version when the network answers within 4 seconds, otherwise the saved copy.
async function page(e) {
  const cache = await caches.open(CACHE);
  const net = fetch(e.request).then(async (r) => {
    if (r.ok && !r.redirected && (r.headers.get('Content-Type') || '').includes('text/html')) await cache.put(own('./'), r.clone());
    return r;
  });
  e.waitUntil(net.catch(() => {}));
  const kept = await cache.match(own('./'));
  if (!kept) return net;
  const late = new Promise((ok) => setTimeout(() => ok(kept), 4000));
  return Promise.race([net.then((r) => (r.ok || r.type === 'opaqueredirect' ? r : kept), () => kept), late]);
}

self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url), plain = u.origin + u.pathname;
  if (e.request.method !== 'GET' || u.origin !== self.location.origin) return;
  if (e.request.mode === 'navigate') { if (plain === own('./') || plain === own('./index.html')) e.respondWith(page(e)); return; }
  if (FILES.slice(1).some((f) => own(f) === plain)) e.respondWith(caches.open(CACHE).then((c) => c.match(plain)).then((r) => r || fetch(e.request)));
});
