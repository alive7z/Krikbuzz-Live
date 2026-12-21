/// <reference lib="webworker" />
import {
  cleanupOutdatedCaches,
  createHandlerBoundToURL,
  precacheAndRoute,
} from 'workbox-precaching';
import { NavigationRoute, registerRoute } from 'workbox-routing';
import { NetworkFirst } from 'workbox-strategies';

// Precache built app shell emitted by Vite.
precacheAndRoute(self.__WB_MANIFEST);
cleanupOutdatedCaches();

// Navigation fallback to index.html, strictly excluding /api/ and /ws upgrades.
registerRoute(
  new NavigationRoute(createHandlerBoundToURL('/index.html'), {
    denylist: [/^\/api\//, /^\/ws(?:\/|\?|$)/],
  })
);

const MATCHES_PATH_RE = /^\/api\/matches\/?$/;
const SCORECARD_PATH_RE = /^\/api\/matches\/[^/]+\/scorecard(?:\?.*)?$/;

// Runtime NetworkFirst cache ONLY for safe public GET endpoints.
// Never caches /api/auth/*, mutations (/predictions, /chat, /ask, /reactions, /simulate, /push), or /ws.
registerRoute(
  ({ request, url }) => {
    if (request.method !== 'GET') return false;
    if (url.origin !== self.location.origin) return false;
    const pathAndSearch = `${url.pathname}${url.search}`;
    return MATCHES_PATH_RE.test(url.pathname) || SCORECARD_PATH_RE.test(pathAndSearch);
  },
  new NetworkFirst({
    cacheName: 'krikbuzz-scorecard-v1',
    networkTimeoutSeconds: 4,
  })
);

// Support explicit "Update available · Reload" flow from the app toast.
self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

// Web Push alerts (wickets, 50/100 milestones, innings end).
self.addEventListener('push', (event) => {
  let payload = {
    title: 'Krikbuzz Live',
    body: 'Match update available.',
    tag: 'kb-match-alert',
  };

  if (event.data) {
    try {
      const parsed = event.data.json();
      if (parsed && typeof parsed === 'object') {
        payload = {
          title: typeof parsed.title === 'string' ? parsed.title : payload.title,
          body: typeof parsed.body === 'string' ? parsed.body : payload.body,
          tag: typeof parsed.tag === 'string' ? parsed.tag : payload.tag,
        };
      }
    } catch {
      payload.body = event.data.text() || payload.body;
    }
  }

  event.waitUntil(
    self.registration.showNotification(payload.title, {
      body: payload.body,
      tag: payload.tag,
      icon: '/icons/icon-192.png',
      badge: '/icons/icon-192.png',
      data: { url: '/' },
    })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windowClients) => {
      for (const client of windowClients) {
        if (client.url.startsWith(self.location.origin) && 'focus' in client) {
          return client.focus();
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow('/');
      }
      return undefined;
    })
  );
});
