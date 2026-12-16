/*
 * Kino's service worker: makes the app installable and quick to open.
 *
 * It caches only the app's own static files:
 * - hashed `/assets/*` files, cache-first, since their names change with
 *   their content;
 * - the page shell, network-first, falling back to the cached copy when the
 *   server can't be reached, so the app still opens and says so.
 * It never touches `/api/*` (accounts, video, artwork, subtitles), other
 * origins, or anything but GET, so no private data is ever cached, and range
 * requests for video go straight to the server.
 */
const CACHE = 'kino-shell-v1';
const SHELL = ['/', '/manifest.webmanifest', '/icons/icon-192.png'];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(key => key !== CACHE).map(key => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin || url.pathname.startsWith('/api/') || request.headers.has('range')) return;

  if (url.pathname.startsWith('/assets/')) {
    event.respondWith(
      caches.match(request).then(cached => cached || fetch(request).then(response => {
        if (response.ok) {
          const copy = response.clone();
          caches.open(CACHE).then(cache => cache.put(request, copy));
        }
        return response;
      })),
    );
    return;
  }

  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then(response => {
          if (response.ok) {
            const copy = response.clone();
            caches.open(CACHE).then(cache => cache.put('/', copy));
          }
          return response;
        })
        .catch(() => caches.match('/')),
    );
  }
});

// Push notifications: a recording finished, or a new episode of a show you watch.
self.addEventListener('push', event => {
  let message = { title: 'Kino', body: '', url: '/' };
  try {
    message = { ...message, ...event.data.json() };
  } catch {
    // Not one of Kino's; show it plainly.
  }
  event.waitUntil(self.registration.showNotification(message.title, {
    body: message.body,
    icon: '/icons/icon-192.png',
    badge: '/icons/icon-192.png',
    tag: message.tag,
    data: { url: message.url },
  }));
});

// Clicking one opens Kino at the right page, in a window already open if there is one.
self.addEventListener('notificationclick', event => {
  event.notification.close();
  const url = new URL(event.notification.data?.url || '/', self.location.origin).href;
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(windows => {
      const open = windows.find(client => new URL(client.url).origin === self.location.origin);
      if (open) return open.focus().then(client => client.navigate(url));
      return self.clients.openWindow(url);
    }),
  );
});
