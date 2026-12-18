const CACHE_NAME = 'owrt-ui-v7';
const PRECACHE_URLS = [
  '/',
  '/index.html',
  '/owrt-ui/manifest.webmanifest',
  '/owrt-ui/icons/icon.svg',
  '/owrt-ui/fonts/Geist-Variable.woff2',
  '/owrt-ui/fonts/GeistMono-Variable.woff2',
  '/owrt-ui/css/tokens.css',
  '/owrt-ui/css/base.css',
  '/owrt-ui/css/components.css',
  '/owrt-ui/js/app.js',
  '/owrt-ui/js/ubus.js',
  '/owrt-ui/js/state.js',
  '/owrt-ui/js/icons.js',
  '/owrt-ui/js/menu.js',
  '/owrt-ui/js/utils.js'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(PRECACHE_URLS).catch(() => {}))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/ubus') || url.pathname.startsWith('/cgi-bin/')) return;

  const isAppAsset = url.pathname === '/' || url.pathname === '/index.html' || url.pathname.startsWith('/owrt-ui/');
  if (!isAppAsset) return;

  event.respondWith(
    fetch(request)
      .then((response) => {
        if (response && response.ok) {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(request, copy)).catch(() => {});
        }
        return response;
      })
      .catch(() => caches.match(request))
  );
});
