// OnSite service worker: offline app shell, cached static files and push notifications.
// API calls are never cached — check-ins always need a live connection to the server.
const CACHE = 'onsite-v2';

const isHtml = (res) => (res.headers.get('content-type') ?? '').startsWith('text/html');

/** Keeps a copy for later, without holding up the answer or failing it when the phone's storage is full. */
function save(event, key, res) {
  const copy = res.clone();
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.put(key, copy))
      .catch(() => undefined),
  );
}

self.addEventListener('install', () => self.skipWaiting());

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys()) if (key !== CACHE) await caches.delete(key);
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;

  if (req.mode === 'navigate') {
    // Network first so updates show up right away; the cached shell only helps when offline.
    event.respondWith(
      (async () => {
        try {
          const res = await fetch(req);
          // Only the app itself: a saved error page would show up instead of the app when offline.
          if (res.ok && isHtml(res)) save(event, '/', res);
          return res;
        } catch {
          return (await caches.match('/')) ?? Response.error();
        }
      })(),
    );
    return;
  }

  if (url.pathname.startsWith('/assets/') || url.pathname.startsWith('/icons/')) {
    event.respondWith(
      (async () => {
        const cached = await caches.match(req).catch(() => undefined);
        if (cached) return cached;
        let res = await fetch(req);
        // A page instead of a script: the file was not there (yet), during an update. Ask again, past the browser's own
        // copy, and never save it: the app would stay broken.
        if (isHtml(res)) res = await fetch(req, { cache: 'reload' });
        if (res.ok && !isHtml(res)) save(event, req, res);
        return res;
      })(),
    );
  }
});

self.addEventListener('push', (event) => {
  let data = { title: 'OnSite', body: '', url: '/', tag: undefined };
  try {
    data = { ...data, ...event.data.json() };
  } catch {
    if (event.data) data.body = event.data.text();
  }
  event.waitUntil(
    self.registration.showNotification(data.title, {
      body: data.body,
      tag: data.tag,
      renotify: !!data.tag,
      icon: '/icons/icon-192.png',
      badge: '/icons/badge-72.png',
      data: { url: data.url },
      vibrate: [80, 40, 80],
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = new URL(event.notification.data?.url ?? '/', self.location.origin).href;
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const client of windows) {
        if (new URL(client.url).origin === self.location.origin) {
          await client.focus();
          if ('navigate' in client) await client.navigate(target).catch(() => undefined);
          return;
        }
      }
      await self.clients.openWindow(target);
    })(),
  );
});
