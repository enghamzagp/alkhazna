const CACHE_NAME = 'khaznaty-offline-v18';
const ASSETS = [
  './',
  './index.html',
  './styles.css',
  './icons.js',
  './icons/app-icon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-192.png',
  './icons/icon-maskable-512.png',
  './crypto-engine.js',
  './default-data.js',
  './sync-engine.js',
  './app.js',
  './manifest.json'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(ASSETS))
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys.map((key) => {
          if (key !== CACHE_NAME) {
            return caches.delete(key);
          }
        })
      )
    )
  );
  self.clients.claim();
});

/* استراتيجية "الشبكة أولاً": يجلب أحدث نسخة دائماً عند توفر الاتصال،
   ويعمل من الكاش بالكامل عند عدم وجود إنترنت */
self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  // استثناء طلبات قواعد بيانات Firebase أو أي واجهة خارجية
  if (url.origin !== self.location.origin) return;
  if (url.pathname.includes('/sync/')) return;

  event.respondWith(
    fetch(event.request)
      .then((networkResponse) => {
        const copy = networkResponse.clone();
        caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy));
        return networkResponse;
      })
      .catch(() =>
        caches.match(event.request).then((r) => r || caches.match('./index.html'))
      )
  );
});
