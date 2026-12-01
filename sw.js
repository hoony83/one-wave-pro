// The offline copy ended in version '2.2.2'. Keep this file at this address: devices that still have the old helper load it,
// and it removes itself and this calculator's caches. Other apps on the same github.io address and the saved stocks (localStorage) stay.
// It has no fetch handler, so it never answers a request, and it does not reload open pages, so nothing being typed is lost.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil((async () => {
  try { for (const k of await caches.keys()) if (k.startsWith('one-wave-pro-')) await caches.delete(k); } finally { await self.registration.unregister(); }
})()));
