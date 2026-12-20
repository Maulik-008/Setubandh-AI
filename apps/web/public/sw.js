// Setubandh AI service worker (M1-29): shows browser push notifications and opens the app on a
// click. It caches nothing. A push carries what happened and a same-origin path, never message
// text (see pushPayloadFor in @setubandh/shared).

/** @param {unknown} data */
function toNotification(data) {
  const payload = data && typeof data === 'object' ? data : {};
  const text = (value, fallback) => (typeof value === 'string' && value ? value : fallback);
  const url = text(payload.url, '/');
  return {
    title: text(payload.title, 'Setubandh AI'),
    options: {
      body: text(payload.body, ''),
      tag: text(payload.tag, 'setubandh'),
      // Same-origin paths only: anything else opens the app's start page.
      data: { url: url.startsWith('/') && !url.startsWith('//') ? url : '/' },
    },
  };
}

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('push', (event) => {
  let data;
  try {
    data = event.data ? event.data.json() : null;
  } catch {
    data = null;
  }
  const { title, options } = toNotification(data);
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = new URL(event.notification.data?.url ?? '/', self.location.origin).href;
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const client of windows) {
        if (new URL(client.url).origin === self.location.origin && 'focus' in client) {
          await client.focus();
          if ('navigate' in client) await client.navigate(target);
          return;
        }
      }
      await self.clients.openWindow(target);
    })(),
  );
});
