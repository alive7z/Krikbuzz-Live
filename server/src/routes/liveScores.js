import { Router } from 'express';
import { ExternalCache } from '../models/ExternalCache.js';
import { EXTERNAL_CACHE_ID } from '../live/cricketDataSync.js';

const CRICAPI_BASE = 'https://api.cricapi.com/v1/currentMatches';
const DEFAULT_CACHE_SECONDS = 900;
const DEFAULT_TIMEOUT_MS = 4000;

function parseCacheSeconds(raw) {
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return DEFAULT_CACHE_SECONDS;
  }
  const num = Number(raw);
  if (!Number.isFinite(num) || num <= 0) {
    return DEFAULT_CACHE_SECONDS;
  }
  return Math.floor(num);
}

function sanitizeLogText(text, apiKey) {
  let clean = String(text || '');
  if (apiKey) {
    clean = clean.replaceAll(apiKey, '[REDACTED]');
  }
  return clean.replace(/https?:\/\/\S+/gi, '[URL]');
}

function normalizeMatch(raw) {
  const teams = Array.isArray(raw?.teams)
    ? raw.teams.filter((t) => typeof t === 'string' && t.trim()).slice(0, 2)
    : [];

  const shortNames = Array.isArray(raw?.teamInfo)
    ? raw.teamInfo
        .map((info) => info?.shortname || info?.name)
        .filter((s) => typeof s === 'string' && s.trim())
        .slice(0, 2)
    : [];

  const score = Array.isArray(raw?.score)
    ? raw.score
        .filter((s) => s && typeof s === 'object')
        .map((s) => {
          const runsVal = s.r ?? s.runs;
          const wicketsVal = s.w ?? s.wickets;
          const oversVal = s.o ?? s.overs;
          return {
            inning: typeof s.inning === 'string' ? s.inning : '',
            runs: Number.isFinite(Number(runsVal)) ? Number(runsVal) : 0,
            wickets: Number.isFinite(Number(wicketsVal)) ? Number(wicketsVal) : 0,
            overs: oversVal !== undefined && oversVal !== null ? String(oversVal) : '0',
          };
        })
    : [];

  return {
    id: String(raw?.id ?? ''),
    name: typeof raw?.name === 'string' ? raw.name : teams.join(' vs '),
    matchType: typeof raw?.matchType === 'string' ? raw.matchType : '',
    venue: typeof raw?.venue === 'string' ? raw.venue : '',
    dateTimeGMT:
      typeof raw?.dateTimeGMT === 'string'
        ? raw.dateTimeGMT
        : typeof raw?.date === 'string'
          ? raw.date
          : '',
    teams: teams.length > 0 ? teams : shortNames,
    shortNames,
    score,
    status: typeof raw?.status === 'string' ? raw.status : '',
    matchStarted: Boolean(raw?.matchStarted),
    matchEnded: Boolean(raw?.matchEnded),
  };
}

function getMatchSortRank(m) {
  if (m.matchStarted && !m.matchEnded) return 0; // Live first
  if (!m.matchStarted && !m.matchEnded) return 1; // Upcoming second
  return 2; // Ended last
}

function sortMatchesLiveFirst(matches) {
  return [...matches].sort((a, b) => getMatchSortRank(a) - getMatchSortRank(b));
}

function fetchWithTimeout(fetchImpl, url, timeoutMs) {
  const controller = new AbortController();
  let timer;
  let timedOut = false;

  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      const err = new Error('Live scores request timed out');
      err.name = 'AbortError';
      controller.abort(err);
      reject(err);
    }, Math.max(1, timeoutMs));
  });

  const requestPromise = Promise.resolve().then(() =>
    fetchImpl(url, { method: 'GET', signal: controller.signal })
  );
  requestPromise.catch(() => {});

  return Promise.race([requestPromise, timeoutPromise])
    .catch((err) => {
      const reason = timedOut || err?.name === 'AbortError' ? 'timeout' : 'network_error';
      throw new Error(reason);
    })
    .finally(() => {
      clearTimeout(timer);
    });
}

export function createLiveScoresRouter({
  env = process.env,
  fetchImpl = globalThis.fetch,
  clockFn = () => Date.now(),
  timeoutMs = DEFAULT_TIMEOUT_MS,
  logger = console,
  useDbCache = false,
} = {}) {
  const router = Router();
  const cacheTtlMs = parseCacheSeconds(env.LIVE_CACHE_SECONDS) * 1000;

  let cached = null; // { matches, updatedAt, fetchedAtMs }
  let inFlight = null;

  function safeWarn(detail, apiKey) {
    logger?.warn?.(`[live-scores] ${sanitizeLogText(detail, apiKey)}`);
  }

  async function refreshFromProvider(apiKey) {
    const url = `${CRICAPI_BASE}?apikey=${encodeURIComponent(apiKey)}&offset=0`;

    try {
      const res = await fetchWithTimeout(fetchImpl, url, timeoutMs);
      if (!res?.ok) {
        safeWarn(`upstream failed (http_${res?.status ?? 'error'})`, apiKey);
        return false;
      }

      const json = await res.json();
      if (json?.status !== 'success' || !Array.isArray(json?.data)) {
        safeWarn('upstream returned non-success status', apiKey);
        return false;
      }

      const now = clockFn();
      cached = {
        matches: sortMatchesLiveFirst(
          json.data.map(normalizeMatch).filter((m) => m.id)
        ),
        updatedAt: new Date(now).toISOString(),
        fetchedAtMs: now,
      };
      return true;
    } catch (err) {
      safeWarn(err?.message || 'upstream_error', apiKey);
      return false;
    }
  }

  router.get('/', async (_req, res) => {
    // In real-data mode, always serve strictly from MongoDB (never hit CricketData per user request).
    if (useDbCache) {
      try {
        const doc = await ExternalCache.findById(EXTERNAL_CACHE_ID).lean();
        if (!doc) {
          return res.status(200).json({ matches: [], updatedAt: null, stale: false });
        }
        return res.status(200).json({
          matches: Array.isArray(doc.matches) ? doc.matches : [],
          updatedAt: doc.updatedAt ? new Date(doc.updatedAt).toISOString() : null,
          stale: Boolean(doc.stale),
        });
      } catch {
        return res.status(200).json({ matches: [], updatedAt: null, stale: true });
      }
    }

    const apiKey = String(env.CRICKETDATA_API_KEY ?? '').trim();
    if (!apiKey) {
      return res.status(200).json({ matches: [], updatedAt: null, stale: false });
    }

    const now = clockFn();
    if (cached && now - cached.fetchedAtMs < cacheTtlMs) {
      return res.status(200).json({
        matches: cached.matches,
        updatedAt: cached.updatedAt,
        stale: false,
      });
    }

    if (!inFlight) {
      inFlight = refreshFromProvider(apiKey).finally(() => {
        inFlight = null;
      });
    }

    const refreshed = await inFlight;
    if (cached) {
      return res.status(200).json({
        matches: cached.matches,
        updatedAt: cached.updatedAt,
        stale: !refreshed,
      });
    }

    return res.status(200).json({ matches: [], updatedAt: null, stale: false });
  });

  return router;
}
