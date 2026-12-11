// Name auch in src/updateCheck.ts verwendet
const CACHE = 'catriver-cost-v3';

// So lange wartet der Start höchstens aufs Netz, danach startet die gespeicherte Fassung
const NAV_TIMEOUT_MS = 2000;

// Cache the app shell on install
self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE).then(cache =>
      cache.addAll(['/', '/manifest.webmanifest'])
    )
  );
  self.skipWaiting();
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys().then(keys =>
      Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))
    )
  );
  self.clients.claim();
});

// Network-first for API calls, cache-first for assets
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);

  // Always fetch Supabase calls live — never cache them
  if (url.hostname.includes('supabase')) return;
  // Eigener Server: API (Daten, Dateien, Anmeldung, Live-Abgleich) nie zwischenspeichern
  if (url.origin === self.location.origin && (url.pathname.startsWith('/api/') || url.pathname === '/gesundheit')) return;
  // Versionsprüfung immer live (sonst sähe die App nie einen neuen Build)
  if (url.pathname === '/version.json') return;

  // Navigation: Netz zuerst, damit eine neue Version sofort erscheint — aber
  // höchstens NAV_TIMEOUT_MS warten, dann die gespeicherte Fassung zeigen.
  // Die Netzantwort aktualisiert den Speicher trotzdem im Hintergrund; die App
  // erkennt den neuen Build dann per version.json und lädt neu (updateCheck.ts).
  if (event.request.mode === 'navigate') {
    const network = fetch(event.request).then(response => {
      if (response.ok) {
        const clone = response.clone();
        event.waitUntil(caches.open(CACHE).then(cache => cache.put('/', clone)));
      }
      return response;
    });
    event.respondWith((async () => {
      const cached = await caches.match('/');
      if (!cached) return network;                      // erster Start: kein Fallback
      const timeout = new Promise(resolve => setTimeout(() => resolve(null), NAV_TIMEOUT_MS));
      try {
        const winner = await Promise.race([network, timeout]);
        return winner ?? cached;
      } catch {
        return cached;                                  // offline
      }
    })());
    event.waitUntil(network.catch(() => undefined));
    return;
  }

  // Static assets: cache first, then network
  event.respondWith(
    caches.match(event.request).then(cached => {
      const network = fetch(event.request).then(response => {
        if (response.ok) {
          const clone = response.clone();
          caches.open(CACHE).then(cache => cache.put(event.request, clone));
        }
        return response;
      });
      return cached ?? network;
    })
  );
});

// Push: show notification
self.addEventListener('push', event => {
  const data = event.data?.json() ?? {};
  event.waitUntil(
    self.registration.showNotification(data.title ?? 'Catriver', {
      body: data.body ?? '',
      icon: '/icon-192.png',
      badge: '/icon-192.png',
      tag: data.tag ?? 'catriver-reminder',
      // Ersetzt eine Nachricht mit gleichem tag eine ältere (z. B. Entwarnung
      // nach Ausfall), soll sie trotzdem Ton und Vibration auslösen.
      renotify: Boolean(data.tag),
      vibrate: [200, 100, 200],
      data: { url: '/' },
    })
  );
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  event.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
      if (list.length > 0) return list[0].focus();
      return clients.openWindow('/');
    })
  );
});
