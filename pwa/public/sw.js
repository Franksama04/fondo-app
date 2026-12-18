const CACHE = 'fondo-shell-v18';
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
    // Arranque instantáneo: la shell guardada se sirve sin tocar la
    // red. Una versión nueva llega con su service worker nuevo
    // (caché versionada) y se ve al reabrir la app; re-descargar la
    // shell en cada apertura solo gastaba datos con mala señal.
    event.respondWith(
      caches.match(`${BASE}index.html`).then(
        (cached) => cached || fetch(request).catch(() => caches.match(BASE))
      )
    );
    return;
  }

  if (!isShellAsset(url)) return;

  // Assets versionados por la caché del service worker: cache-first
  // SIN revalidar en segundo plano. Antes cada apertura re-descargaba
  // app.js entero (~139 KB gzip) aunque nada hubiera cambiado.
  event.respondWith(
    caches.match(request).then((cached) => {
      if (cached) return cached;
      return fetch(request).then((response) => {
        if (response && response.ok) {
          const copy = response.clone();
          caches.open(CACHE).then((cache) => cache.put(request, copy)).catch(() => {});
        }
        return response;
      });
    })
  );
});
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
