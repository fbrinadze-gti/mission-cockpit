// The service worker behind phone alerts (v1.14.0). It shows what scripts/push.js sent and opens the session on a tap.
// It caches nothing and has no fetch handler, so the page always comes from the server.
'use strict';

// The home page or a session on our own address; anything else is the home page.
function own(url) {
  try {
    const u = new URL(typeof url === 'string' ? url : '/', self.location.origin);
    if (u.origin === self.location.origin && /^\/s\/[^/]+$/.test(u.pathname)) return u.pathname;
  } catch (_) { /* not an address */ }
  return '/';
}

self.addEventListener('install', e => e.waitUntil(self.skipWaiting()));
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));

// Every push shows something, also one that can't be read: a browser takes the permission away from a site that stays silent.
self.addEventListener('push', e => {
  let m = null;
  try { m = e.data.json(); } catch (_) { /* no data, or not JSON */ }
  m = m || {};
  const url = own(m.url), on = m.project && typeof m.project === 'string' ? ' in ' + m.project : '';
  const body = m.kind === 'question' ? 'A question is waiting' + on : m.kind === 'plan' ? 'A plan is waiting for your review' + on
    : m.kind === 'test' ? 'This is a test' : 'Open the cockpit to see what is waiting';
  // One alert per session: a newer one replaces it, and sounds again.
  e.waitUntil(self.registration.showNotification(typeof m.title === 'string' ? m.title : 'Claude needs you',
    { body, tag: url, renotify: true, data: url, icon: '/icon-180.png' }));
});

self.addEventListener('notificationclick', e => {
  e.notification.close();
  e.waitUntil(open(own(e.notification.data)));
});
async function open(url) {
  const pages = (await self.clients.matchAll({ type: 'window', includeUncontrolled: true }))
    .filter(c => !/[?&]demo\b/.test(new URL(c.url).search)); // the demo listens to nothing
  const there = pages.find(c => new URL(c.url).pathname === url), page = there || pages[0];
  if (page) {
    try {
      await page.focus();
      // The page goes there itself: it knows whether an answer is still unsent. navigate() here could lose it.
      // Always: client.url is where it was loaded, not where it has moved to since.
      page.postMessage({ type: 'open', url });
      return;
    } catch (_) { /* it can't be focused: open a new one */ }
  }
  return self.clients.openWindow(self.location.origin + url);
}
