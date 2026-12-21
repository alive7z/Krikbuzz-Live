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

// Shared service worker ready for Web Push handlers in the next step.
