/* Shows NAGeo chat alerts, including when no NAGeo page is open. */
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

const pages = () => self.clients.matchAll({ type: 'window', includeUncontrolled: true })
  .then((list) => list.filter((c) => c.url.startsWith(self.location.origin) && !/\/(video|guest)\.html/.test(c.url)));

self.addEventListener('push', (event) => {
  let d = {};
  try { d = event.data.json(); } catch (e) {}
  event.waitUntil(pages().then((list) =>
    self.registration.showNotification(d.title || 'NAGeo chat', {
      body: d.body || 'New message',
      tag: 'nageo-' + (d.id || Date.now()),
      icon: 'icons/icons/icon-192.png',
      // A page in front of the person already pings, so the system sound is skipped.
      silent: list.some((c) => c.focused),
      data: { thread: d.thread || 'all' },
    })));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const thread = event.notification.data.thread;
  event.waitUntil(pages().then((list) => {
    const page = list.find((c) => c.url.includes('/nageo-hub/')) || list[0];
    if (!page) return self.clients.openWindow('./?chat=' + encodeURIComponent(thread));
    page.postMessage({ type: 'nageo-chat-open', thread });
    return page.focus();
  }));
});
