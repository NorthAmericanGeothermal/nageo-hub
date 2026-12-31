/* Shows NAGeo chat alerts, including when no NAGeo page is open. */
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

const pages = () => self.clients.matchAll({ type: 'window', includeUncontrolled: true })
  .then((list) => list.filter((c) => c.url.startsWith(self.location.origin) && !/\/(video|guest)\.html/.test(c.url)));

const iPhone = /iPhone|iPad|iPod/.test(self.navigator.userAgent);

// The computer's own sound plays at most once in 15 seconds; every message still pops up.
let sounded = 0;

self.addEventListener('push', (event) => {
  let d = {};
  try { d = event.data.json(); } catch (e) {}
  // An incoming video call: stays on screen and alerts again each time until it is answered.
  if (d.type === 'ring') {
    event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) =>
      self.registration.showNotification(d.title || 'NAGeo meeting invite', {
        body: d.body || 'Tap to join',
        // iPhone does not alert again when a notification is replaced, so each repeat is its own there.
        tag: 'nageo-ring-' + d.id + (iPhone ? '-' + d.round : ''),
        renotify: true,
        requireInteraction: true,
        vibrate: [400, 200, 400, 200, 400],
        icon: 'icons/icons/icon-192.png',
        // A page in front of the person is already ringing.
        silent: list.some((c) => c.focused),
        data: { ring: d.id, room: d.room },
      })));
    return;
  }
  event.waitUntil(pages().then((list) => {
    // A page in front of the person already pings, so the system sound is skipped.
    const quiet = list.some((c) => c.focused) || Date.now() - sounded < 15000;
    if (!quiet) sounded = Date.now();
    return self.registration.showNotification(d.title || 'NAGeo chat', {
      body: d.body || 'New message',
      tag: 'nageo-' + (d.id || Date.now()),
      icon: 'icons/icons/icon-192.png',
      silent: quiet,
      data: { thread: d.thread || 'all' },
    });
  }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const call = event.notification.data;
  if (call.room) {
    const url = './video.html?join=' + encodeURIComponent(call.room) + '&ring=' + encodeURIComponent(call.ring);
    event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
      // An open Video Calls page answers without reloading; otherwise open one.
      const page = list.find((c) => c.url.includes('/nageo-hub/video.html'));
      // On iPhone the open app is the only window, so whatever page it is on takes the call.
      const open = page || (iPhone && list.find((c) => c.url.includes('/nageo-hub/')));
      if (!open) return self.clients.openWindow(url);
      open.postMessage({ type: 'nageo-call-answer', room: call.room, ring: call.ring });
      return open.focus();
    }));
    return;
  }
  const thread = event.notification.data.thread;
  event.waitUntil(pages().then((list) => {
    const page = list.find((c) => c.url.includes('/nageo-hub/')) || list[0];
    if (!page) return self.clients.openWindow('./?chat=' + encodeURIComponent(thread));
    page.postMessage({ type: 'nageo-chat-open', thread });
    return page.focus();
  }));
});
