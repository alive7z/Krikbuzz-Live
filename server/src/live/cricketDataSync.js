import { ExternalCache } from '../models/ExternalCache.js';
import { Match } from '../models/Match.js';
import { calcRunRate } from '../domain/stats.js';

export const EXTERNAL_CACHE_ID = 'cricketdata_current_matches';
const CRICAPI_BASE = 'https://api.cricapi.com/v1/currentMatches';
const CRICAPI_SCORECARD_BASE = 'https://api.cricapi.com/v1/match_scorecard';
const DEFAULT_POLL_INTERVAL_MS = 1_800_000; // 30 min -> max 48 hits/day on 100/day free tier
const DEFAULT_MAX_DAILY_HITS = 90;
const DEFAULT_TIMEOUT_MS = 8000;
const PAGE_SIZE = 25;

// In-memory scorecard cache per external matchId (prevents repeated upstream hits).
const scorecardCache = new Map();
const SCORECARD_TTL_MS = 5 * 60_000;

function parsePositiveInt(raw, fallback) {
  if (raw === undefined || raw === null || String(raw).trim() === '') return fallback;
  const num = Number(raw);
  if (!Number.isFinite(num) || num <= 0) return fallback;
  return Math.floor(num);
}

function sanitizeLogText(text, apiKey) {
  let clean = String(text || '');
  if (apiKey) {
    clean = clean.replaceAll(apiKey, '[REDACTED]');
  }
  return clean.replace(/https?:\/\/\S+/gi, '[URL]');
}

function deriveShortName(teamName) {
  const words = String(teamName || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (words.length === 0) return 'TBC';
  if (words.length === 1) return words[0].slice(0, 4).toUpperCase();
  return words
    .map((w) => w[0])
    .join('')
    .slice(0, 4)
    .toUpperCase();
}

export function cleanInningLabel(rawLabel) {
  const cleaned = String(rawLabel ?? '').trim();
  if (!cleaned) return '';
  // Normalize labels like "Philippines,Singapore Inning 1" or "singapore Inning 1"
  const match = cleaned.match(/^(.*?)\s+Inning\s*(\d+)$/i);
  const teamPart = (match ? match[1] : cleaned).trim();
  const innPart = match ? `Innings ${match[2]}` : '';
  const titledTeams = teamPart
    .split(',')
    .map((part) =>
      part
        .trim()
        .replace(/\b[a-z]/g, (ch) => ch.toUpperCase())
    )
    .filter(Boolean)
    .join(' / ');
  return innPart ? `${titledTeams} ${innPart}` : titledTeams;
}

export function oversToLegalBalls(oversVal) {
  const str = String(oversVal ?? '0');
  const [oversStr, ballsStr] = str.split('.');
  const overs = Number(oversStr);
  const balls = Number(ballsStr ?? 0);
  if (!Number.isFinite(overs) || overs < 0) return 0;
  const safeBalls = Number.isFinite(balls) && balls >= 0 && balls < 6 ? Math.floor(balls) : 0;
  return Math.floor(overs) * 6 + safeBalls;
}

export function normalizeCricketDataMatch(raw) {
  const teamInfoList = Array.isArray(raw?.teamInfo) ? raw.teamInfo : [];
  const teamInfoByName = new Map();
  for (const info of teamInfoList) {
    if (info && typeof info.name === 'string' && info.name.trim()) {
      teamInfoByName.set(info.name.trim().toLowerCase(), info);
    }
  }

  const rawTeams = Array.isArray(raw?.teams)
    ? raw.teams.filter((t) => typeof t === 'string' && t.trim()).slice(0, 2)
    : [];

  const fallbackTeams =
    rawTeams.length > 0
      ? rawTeams
      : teamInfoList
          .map((info) => info?.name || info?.shortname)
          .filter((s) => typeof s === 'string' && s.trim())
          .slice(0, 2);

  // Match teamInfo shortnames by team name because CricketData does not guarantee teamInfo order.
  const shortNames = fallbackTeams.map((teamName) => {
    const matched = teamInfoByName.get(teamName.trim().toLowerCase());
    if (matched?.shortname && typeof matched.shortname === 'string' && matched.shortname.trim()) {
      return matched.shortname.trim().toUpperCase();
    }
    return deriveShortName(teamName);
  });

  const score = Array.isArray(raw?.score)
    ? raw.score
        .filter((s) => s && typeof s === 'object')
        .map((s) => {
          const runsVal = s.r ?? s.runs;
          const wicketsVal = s.w ?? s.wickets;
          const oversVal = s.o ?? s.overs;
          const runs = Number.isFinite(Number(runsVal)) ? Number(runsVal) : 0;
          const wickets = Number.isFinite(Number(wicketsVal)) ? Number(wicketsVal) : 0;
          const overs = oversVal !== undefined && oversVal !== null ? String(oversVal) : '0';
          const legalBalls = oversToLegalBalls(overs);
          return {
            inning: cleanInningLabel(s.inning),
            runs,
            wickets,
            overs,
            runRate: calcRunRate(runs, legalBalls),
          };
        })
    : [];

  return {
    id: String(raw?.id ?? '').trim(),
    name: typeof raw?.name === 'string' ? raw.name : fallbackTeams.join(' vs '),
    matchType: typeof raw?.matchType === 'string' ? raw.matchType : '',
    venue: typeof raw?.venue === 'string' ? raw.venue : '',
    dateTimeGMT:
      typeof raw?.dateTimeGMT === 'string'
        ? raw.dateTimeGMT
        : typeof raw?.date === 'string'
          ? raw.date
          : '',
    teams: fallbackTeams,
    shortNames,
    score,
    status: typeof raw?.status === 'string' ? raw.status : '',
    matchStarted: Boolean(raw?.matchStarted),
    matchEnded: Boolean(raw?.matchEnded),
  };
}

const MAJOR_TEAMS = new Set([
  'india',
  'australia',
  'england',
  'pakistan',
  'south africa',
  'new zealand',
  'sri lanka',
  'west indies',
  'bangladesh',
  'afghanistan',
  'ireland',
  'zimbabwe',
]);

const MAJOR_EVENT_RE =
  /\b(?:world\s*cup|t20\s*wc|champions\s*trophy|asia\s*cup|ashes|world\s*test\s*championship|wtc)\b/i;
const PREMIER_LEAGUE_RE =
  /\b(?:ipl|indian\s*premier\s*league|wpl|bbl|big\s*bash|psl|cpl|sa20|ilt20|the\s*hundred|mlc)\b/i;
const KNOCKOUT_RE =
  /\b(?:final|semi[-\s]?final|qualifier|eliminator|super\s*eight|super\s*8|knockout)\b/i;

function getPhaseRank(m) {
  if (m.matchStarted && !m.matchEnded) return 0; // Live first
  if (!m.matchStarted && !m.matchEnded) return 1; // Upcoming after live
  return 2; // Ended last
}

function getFormatWeight(matchType) {
  const t = String(matchType ?? '').toLowerCase();
  if (t === 'test') return 15;
  if (t === 'odi') return 10;
  if (t === 't20i') return 8;
  if (t === 't20') return 5;
  return 0;
}

export function getMatchImportance(m) {
  let score = 0;
  const name = String(m?.name ?? '');

  if (KNOCKOUT_RE.test(name)) score += 40;
  if (MAJOR_EVENT_RE.test(name)) score += 35;
  if (PREMIER_LEAGUE_RE.test(name)) score += 25;

  if (Array.isArray(m?.teams)) {
    let majorCount = 0;
    for (const team of m.teams) {
      if (MAJOR_TEAMS.has(String(team || '').trim().toLowerCase())) {
        majorCount += 1;
      }
    }
    score += Math.min(2, majorCount) * 15;
  }

  score += getFormatWeight(m?.matchType);
  if (Array.isArray(m?.score) && m.score.length > 0) score += 10;
  return score;
}

function toTimestampMs(dateStr) {
  if (!dateStr) return 0;
  const ts = Date.parse(dateStr);
  return Number.isFinite(ts) ? ts : 0;
}

function compareMatches(a, b) {
  const rankDiff = getPhaseRank(a) - getPhaseRank(b);
  if (rankDiff !== 0) return rankDiff;

  const importanceDiff = getMatchImportance(b) - getMatchImportance(a);
  if (importanceDiff !== 0) return importanceDiff;

  const tsA = toTimestampMs(a.dateTimeGMT);
  const tsB = toTimestampMs(b.dateTimeGMT);
  if (getPhaseRank(a) === 1) {
    // Upcoming: soonest first.
    return (tsA || Infinity) - (tsB || Infinity);
  }
  // Live / ended: newest first.
  return tsB - tsA;
}

export function sortExternalMatches(matches) {
  if (!Array.isArray(matches)) return [];
  return [...matches].sort(compareMatches);
}

export function pickFeaturedMatch(matches) {
  if (!Array.isArray(matches) || matches.length === 0) return null;
  const candidates = matches.filter((m) => m && m.id && m.teams.length > 0);
  if (candidates.length === 0) return null;
  return [...candidates].sort(compareMatches)[0];
}

function getUtcDay(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

function fetchWithTimeout(fetchImpl, url, timeoutMs) {
  const controller = new AbortController();
  let timer;
  let timedOut = false;

  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      const err = new Error('CricketData request timed out');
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

export async function fetchScorecardForMatch({
  externalId,
  env = process.env,
  fetchImpl = globalThis.fetch,
  clockFn = () => Date.now(),
  timeoutMs = DEFAULT_TIMEOUT_MS,
  logger = console,
} = {}) {
  const id = String(externalId ?? '').trim();
  if (!id) {
    return { available: false, reason: 'No external match selected', batters: [], bowler: null, inningsData: [] };
  }

  const now = clockFn();
  const cached = scorecardCache.get(id);
  if (cached && now - cached.fetchedAtMs < SCORECARD_TTL_MS) {
    return cached.payload;
  }

  const apiKey = String(env.CRICKETDATA_API_KEY ?? '').trim();
  if (!apiKey) {
    return { available: false, reason: 'API key missing', batters: [], bowler: null, inningsData: [] };
  }

  const url = `${CRICAPI_SCORECARD_BASE}?apikey=${encodeURIComponent(apiKey)}&id=${encodeURIComponent(id)}`;
  try {
    const res = await fetchWithTimeout(fetchImpl, url, timeoutMs);
    if (!res?.ok) {
      logger?.warn?.(`[cricketdata] scorecard failed (http_${res?.status ?? 'error'})`);
      return { available: false, reason: 'Scorecard unavailable right now', batters: [], bowler: null, inningsData: [] };
    }
    const json = await res.json();
    if (json && typeof json === 'object' && 'apikey' in json) {
      delete json.apikey;
    }
    const cards = Array.isArray(json?.data?.scorecard) ? json.data.scorecard : [];
    if (json?.status !== 'success' || cards.length === 0) {
      const payload = {
        available: false,
        reason: 'Detailed scorecard not provided by API for this match',
        batters: [],
        bowler: null,
        inningsData: [],
      };
      scorecardCache.set(id, { fetchedAtMs: now, payload });
      return payload;
    }

    const latest = cards[cards.length - 1];
    const batters = (Array.isArray(latest?.batting) ? latest.batting : [])
      .filter((b) => b && (b.batsman?.name || b.name))
      .map((b) => ({
        name: b.batsman?.name || b.name,
        runs: Number(b.r ?? 0),
        balls: Number(b.b ?? 0),
        fours: Number(b['4s'] ?? 0),
        sixes: Number(b['6s'] ?? 0),
        strikeRate: Number(b.sr ?? 0),
        onStrike: false,
      }));
    const bowlingList = Array.isArray(latest?.bowling) ? latest.bowling : [];
    const topBowler = bowlingList[0]
      ? {
          name: bowlingList[0].bowler?.name || bowlingList[0].name || '',
          overs: String(bowlingList[0].o ?? '0'),
          runs: Number(bowlingList[0].r ?? 0),
          wickets: Number(bowlingList[0].w ?? 0),
          economy: Number(bowlingList[0].eco ?? 0),
        }
      : null;

    const payload = {
      available: true,
      reason: null,
      batters: batters.slice(0, 2),
      bowler: topBowler?.name ? topBowler : null,
      inningsData: cards.map((c) => ({
        inning: cleanInningLabel(c.inning),
        battingCount: Array.isArray(c.batting) ? c.batting.length : 0,
        bowlingCount: Array.isArray(c.bowling) ? c.bowling.length : 0,
      })),
    };
    scorecardCache.set(id, { fetchedAtMs: now, payload });
    return payload;
  } catch (err) {
    logger?.warn?.(`[cricketdata] scorecard error: ${sanitizeLogText(err?.message, apiKey)}`);
    return { available: false, reason: 'Scorecard unavailable right now', batters: [], bowler: null, inningsData: [] };
  }
}

export function createCricketDataSync({
  matchId = 'demo',
  env = process.env,
  fetchImpl = globalThis.fetch,
  clockFn = () => Date.now(),
  onEvent = () => {},
  logger = console,
} = {}) {
  const pollIntervalMs = parsePositiveInt(env.CRICKET_POLL_INTERVAL_MS, DEFAULT_POLL_INTERVAL_MS);
  const maxDailyHits = parsePositiveInt(env.CRICKET_MAX_DAILY_HITS, DEFAULT_MAX_DAILY_HITS);
  const timeoutMs = parsePositiveInt(env.CRICKET_TIMEOUT_MS, DEFAULT_TIMEOUT_MS);

  let timer = null;
  let queue = Promise.resolve();
  let stopped = false;

  let lastKnownHitsToday = 0;
  let lastKnownUtcDay = '';

  function safeLog(detail, apiKey) {
    logger?.log?.(`[cricketdata] ${sanitizeLogText(detail, apiKey)}`);
  }

  function safeWarn(detail, apiKey) {
    logger?.warn?.(`[cricketdata] ${sanitizeLogText(detail, apiKey)}`);
  }

  async function init() {
    const cacheDoc = await ExternalCache.findById(EXTERNAL_CACHE_ID).lean();
    if (cacheDoc) {
      lastKnownHitsToday = Number(cacheDoc.hitsToday ?? 0);
      lastKnownUtcDay = String(cacheDoc.utcDay ?? '');
    }
  }

  async function fetchPage(apiKey, offset) {
    const url = `${CRICAPI_BASE}?apikey=${encodeURIComponent(apiKey)}&offset=${offset}`;
    const res = await fetchWithTimeout(fetchImpl, url, timeoutMs);
    if (!res?.ok) {
      throw new Error(`http_${res?.status ?? 'error'}`);
    }
    const json = await res.json();
    if (json && typeof json === 'object' && 'apikey' in json) {
      delete json.apikey;
    }
    if (json?.status !== 'success' || !Array.isArray(json?.data)) {
      throw new Error('invalid_response');
    }
    return json;
  }

  async function performSync() {
    const apiKey = String(env.CRICKETDATA_API_KEY ?? '').trim();
    if (!apiKey) {
      safeWarn('CRICKETDATA_API_KEY missing; skipping sync', '');
      return { synced: false, changed: false, reason: 'missing_api_key' };
    }

    const nowMs = clockFn();
    const today = getUtcDay(nowMs);
    if (lastKnownUtcDay !== today) {
      lastKnownHitsToday = 0;
      lastKnownUtcDay = today;
    }

    if (lastKnownHitsToday >= maxDailyHits) {
      safeWarn(`daily quota guard reached (${lastKnownHitsToday}/${maxDailyHits})`, apiKey);
      return { synced: false, changed: false, reason: 'daily_quota_reached' };
    }

    let rawList = [];
    let totalRows = 0;
    let hitsLimit = 100;
    let pagesFetched = 0;

    try {
      const page1 = await fetchPage(apiKey, 0);
      pagesFetched += 1;
      rawList = [...page1.data];
      totalRows = Number(page1.info?.totalRows ?? rawList.length);
      hitsLimit = Number(page1.info?.hitsLimit ?? 100);
      if (Number.isFinite(Number(page1.info?.hitsToday))) {
        lastKnownHitsToday = Number(page1.info.hitsToday);
      } else {
        lastKnownHitsToday += 1;
      }

      // Safe bounded pagination: fetch page 2 only when page 1 has no live matches and quota allows.
      const hasLiveOnPage1 = rawList.some((m) => m?.matchStarted && !m?.matchEnded);
      if (!hasLiveOnPage1 && totalRows > PAGE_SIZE && lastKnownHitsToday < Math.max(0, maxDailyHits - 20)) {
        const page2 = await fetchPage(apiKey, PAGE_SIZE);
        pagesFetched += 1;
        rawList.push(...page2.data);
        if (Number.isFinite(Number(page2.info?.hitsToday))) {
          lastKnownHitsToday = Number(page2.info.hitsToday);
        } else {
          lastKnownHitsToday += 1;
        }
      }
    } catch (err) {
      safeWarn(err?.message || 'network_error', apiKey);
      await ExternalCache.updateOne(
        { _id: EXTERNAL_CACHE_ID },
        { $set: { stale: true } }
      ).catch(() => {});
      return { synced: false, changed: false, reason: 'upstream_error' };
    }

    // Deduplicate matches by id across pages.
    const byId = new Map();
    for (const raw of rawList) {
      const norm = normalizeCricketDataMatch(raw);
      if (norm.id && !byId.has(norm.id)) {
        byId.set(norm.id, norm);
      }
    }
    const sortedMatches = sortExternalMatches([...byId.values()]);
    const liveCount = sortedMatches.filter((m) => m.matchStarted && !m.matchEnded).length;
    const upcomingCount = sortedMatches.filter((m) => !m.matchStarted && !m.matchEnded).length;
    const endedCount = sortedMatches.filter((m) => m.matchEnded).length;

    safeLog(
      `quota ${lastKnownHitsToday}/${hitsLimit} totalRows=${totalRows} pages=${pagesFetched} live=${liveCount} upcoming=${upcomingCount} ended=${endedCount}`,
      apiKey
    );

    await ExternalCache.updateOne(
      { _id: EXTERNAL_CACHE_ID },
      {
        $set: {
          matches: sortedMatches,
          updatedAt: new Date(nowMs),
          hitsToday: lastKnownHitsToday,
          hitsLimit,
          utcDay: today,
          stale: false,
        },
      },
      { upsert: true }
    );

    const featured = pickFeaturedMatch(sortedMatches);
    if (!featured) {
      return { synced: true, changed: false, reason: 'no_matches', hitsToday: lastKnownHitsToday };
    }

    const existing = await Match.findById(matchId).lean();
    const inningsCount = featured.score.length;
    const innings = inningsCount >= 2 ? 2 : 1;
    const latestScore = inningsCount > 0 ? featured.score[inningsCount - 1] : null;
    const firstScore = inningsCount > 0 ? featured.score[0] : null;

    const runs = latestScore?.runs ?? 0;
    const wickets = latestScore?.wickets ?? 0;
    const overs = latestScore?.overs ?? '0';
    const legalBalls = oversToLegalBalls(overs);
    const target = innings === 2 && firstScore ? firstScore.runs + 1 : null;
    const status = featured.matchEnded
      ? 'ended'
      : !featured.matchStarted
        ? 'upcoming'
        : 'live';

    const snapshotKey = `${featured.id}:${innings}:${runs}:${wickets}:${overs}:${featured.status}:${status}`;
    const sameExternalMatch =
      existing?.source === 'cricketdata' && existing?.externalId === featured.id;

    if (sameExternalMatch && existing?.lastSnapshotKey === snapshotKey) {
      await Match.updateOne(
        { _id: matchId },
        { $set: { lastSyncedAt: new Date(nowMs) } }
      );
      return {
        synced: true,
        changed: false,
        externalId: featured.id,
        hitsToday: lastKnownHitsToday,
      };
    }

    const cycle = sameExternalMatch
      ? Number(existing?.cycle ?? 1)
      : Number(existing?.cycle ?? 0) + 1;
    const homeName = featured.teams[0] || 'Team A';
    const awayName = featured.teams[1] || 'Team B';
    const homeShort = featured.shortNames[0] || deriveShortName(homeName);
    const awayShort = featured.shortNames[1] || deriveShortName(awayName);
    const lockedOver =
      status === 'live'
        ? Math.max(1, Math.floor(legalBalls / 6) + 1)
        : status === 'ended'
          ? Math.max(1, Math.floor(legalBalls / 6))
          : null;

    const createdAt = new Date(nowMs);
    const nextState = {
      cycle,
      innings,
      runs,
      wickets,
      legalBalls,
      extras: 0,
      target,
      status,
      matchStarted: featured.matchStarted,
      matchEnded: featured.matchEnded,
      apiScores: featured.score,
      teams: {
        home: { name: homeName, shortName: homeShort },
        away: { name: awayName, shortName: awayShort },
      },
      squads: { home: [], away: [] },
    };

    // SAVE FIRST into Match state only — NEVER insert score snapshots as fake 20.6 Ball rows.
    await Match.updateOne(
      { _id: matchId },
      {
        $set: {
          teams: {
            home: { name: homeName, shortName: homeShort },
            away: { name: awayName, shortName: awayShort },
          },
          squads: { home: [], away: [] },
          lastSummary: null,
          cycle,
          state: nextState,
          lockedOver,
          lockedAt: createdAt,
          source: 'cricketdata',
          externalId: featured.id,
          matchType: featured.matchType,
          venue: featured.venue,
          statusText: featured.status,
          lastSnapshotKey: snapshotKey,
          lastSyncedAt: createdAt,
        },
      },
      { upsert: true }
    );

    try {
      onEvent({
        matchId,
        payload: {
          type: 'match_update',
          externalId: featured.id,
          status,
          statusText: featured.status,
          scores: featured.score,
        },
      });
    } catch (err) {
      safeWarn(`onEvent callback failed: ${err?.message || err}`, apiKey);
    }

    return {
      synced: true,
      changed: true,
      externalId: featured.id,
      hitsToday: lastKnownHitsToday,
    };
  }

  function syncOnce() {
    const run = queue.then(() => performSync(), () => performSync());
    queue = run.catch(() => {});
    return run;
  }

  function start() {
    if (timer) return;
    stopped = false;
    ExternalCache.findById(EXTERNAL_CACHE_ID)
      .select({ updatedAt: 1 })
      .lean()
      .then((doc) => {
        if (stopped) return;
        const lastMs = doc?.updatedAt ? new Date(doc.updatedAt).getTime() : 0;
        if (lastMs && clockFn() - lastMs < pollIntervalMs) {
          return;
        }
        return syncOnce();
      })
      .catch(() => {});
    timer = setInterval(() => {
      if (stopped) return;
      syncOnce().catch(() => {});
    }, pollIntervalMs);
    if (typeof timer.unref === 'function') {
      timer.unref();
    }
  }

  async function stop() {
    stopped = true;
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
    await queue.catch(() => {});
  }

  return {
    matchId,
    pollIntervalMs,
    maxDailyHits,
    init,
    syncOnce,
    start,
    stop,
  };
}
