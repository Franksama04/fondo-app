const CACHE = 'fondo-shell-v16';
const BASE = '/fondo-app/';
const SHELL = [
  BASE,
  `${BASE}index.html`,
  `${BASE}manifest.webmanifest`,
  `${BASE}icon.svg`,
  `${BASE}assets/app.js`,
  `${BASE}assets/index.css`,
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(SHELL))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key)))
      )
      .then(() => self.clients.claim())
  );
});

function isShellAsset(url) {
  if (url.origin !== self.location.origin) return false;
  if (!url.pathname.startsWith(BASE)) return false;
  return /\.(?:js|css|html|webmanifest|svg|png|ico|woff2?)$/.test(url.pathname) || url.pathname === BASE;
}

self.addEventListener('fetch', (event) => {
  const { request } = event;

  if (request.method !== 'GET') return;

  const url = new URL(request.url);

  // Nunca cachear respuestas de Supabase u orígenes externos.
  if (url.origin !== self.location.origin) return;

  if (request.mode === 'navigate') {
    // Arranque instantáneo con y sin conexión: se sirve la shell
    // guardada al momento y se actualiza en segundo plano. Una versión
    // nueva entra con el service worker nuevo (caché versionada) y se
    // ve al reabrir la app.
    event.respondWith(
      caches.match(`${BASE}index.html`).then((cached) => {
        const network = fetch(request)
          .then((response) => {
            if (response && response.ok) {
              const copy = response.clone();
              caches
                .open(CACHE)
                .then((cache) => cache.put(`${BASE}index.html`, copy))
                .catch(() => {});
            }
            return response;
          })
          .catch(() => cached || caches.match(BASE));
        if (cached) {
          event.waitUntil(network.catch(() => null));
          return cached;
        }
        return network;
      })
    );
    return;
  }

  if (!isShellAsset(url)) return;

  event.respondWith(
    caches.match(request).then((cached) => {
      const network = fetch(request)
        .then((response) => {
          if (response && response.ok) {
            const copy = response.clone();
            caches.open(CACHE).then((cache) => cache.put(request, copy)).catch(() => {});
          }
          return response;
        })
        .catch(() => cached);

      // Cache-first para shell, pero actualiza en segundo plano.
      if (cached) {
        event.waitUntil(network.catch(() => null));
        return cached;
      }
      return network;
    })
  );
});
