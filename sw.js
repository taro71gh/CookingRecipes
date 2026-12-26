// 電波が悪い台所でも開けるように、アプリ本体をキャッシュする。
// 通信できるときは常に最新を使う(ネットワーク優先)。
const CACHE = 'cooking-recipes-app';
const FILES = ['./', 'app.js', 'store.js', 'style.css', 'icon.svg', 'manifest.webmanifest'];

self.addEventListener('install', (e) => {
  self.skipWaiting();
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)));
});
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('fetch', (e) => {
  // GitHub API など外部への通信には関わらない
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(
    (async () => {
      const cache = await caches.open(CACHE);
      try {
        const res = await fetch(e.request, { cache: 'no-cache' });
        if (res.ok) e.waitUntil(cache.put(e.request, res.clone()));
        return res;
      } catch (err) {
        const hit = await cache.match(e.request, { ignoreSearch: true });
        if (hit) return hit;
        throw err;
      }
    })(),
  );
});
