import { Ball, toPublicBallMessage } from '../models/Ball.js';
import { ExternalCache } from '../models/ExternalCache.js';
import { Match } from '../models/Match.js';
import { calcRunRate } from '../domain/stats.js';

export const EXTERNAL_CACHE_ID = 'cricketdata_current_matches';
const CRICAPI_BASE = 'https://api.cricapi.com/v1/currentMatches';
const DEFAULT_POLL_INTERVAL_MS = 1_800_000; // 30 min -> max 48 hits/day on 100/day free tier
const DEFAULT_MAX_DAILY_HITS = 90;
const DEFAULT_TIMEOUT_MS = 8000;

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
          return {
            inning: typeof s.inning === 'string' ? s.inning : '',
            runs: Number.isFinite(Number(runsVal)) ? Number(runsVal) : 0,
            wickets: Number.isFinite(Number(wicketsVal)) ? Number(wicketsVal) : 0,
            overs: oversVal !== undefined && oversVal !== null ? String(oversVal) : '0',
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

export function getMatchImportance(m) {
  let score = 0;
  const name = String(m?.name ?? '');
  const type = String(m?.matchType ?? '').toLowerCase();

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

  if (type === 'test' || type === 'odi' || type === 't20i') score += 10;
  else if (type === 't20') score += 5;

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
  // Live / ended: most recent first.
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

function buildSnapshotSummary(match, latestScore) {
  const homeShort = match.shortNames?.[0] || deriveShortName(match.teams?.[0]);
  const awayShort = match.shortNames?.[1] || deriveShortName(match.teams?.[1]);

  if (!latestScore) {
    return match.status || `${homeShort} vs ${awayShort} — waiting for score update.`;
  }

  const parts = match.score.slice(0, 2).map((s) => {
    const label = s.inning ? s.inning.replace(/\s+Inning\s+\d+$/i, '') : `${homeShort}`;
    return `${label} ${s.runs}/${s.wickets} (${s.overs} ov)`;
  });

  const scoreLine = parts.join(' vs ');
  return match.status ? `${scoreLine} — ${match.status}` : scoreLine;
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

export function createCricketDataSync({
  matchId = 'demo',
  env = process.env,
  fetchImpl = globalThis.fetch,
  clockFn = () => Date.now(),
  onBall = () => {},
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

    const url = `${CRICAPI_BASE}?apikey=${encodeURIComponent(apiKey)}&offset=0`;
    let payload;
    try {
      const res = await fetchWithTimeout(fetchImpl, url, timeoutMs);
      if (!res?.ok) {
        safeWarn(`upstream failed (http_${res?.status ?? 'error'})`, apiKey);
        await ExternalCache.updateOne(
          { _id: EXTERNAL_CACHE_ID },
          { $set: { stale: true } }
        ).catch(() => {});
        return { synced: false, changed: false, reason: `http_${res?.status ?? 'error'}` };
      }

      const json = await res.json();
      // Immediately discard echoed apikey so it can never be logged or leaked.
      if (json && typeof json === 'object' && 'apikey' in json) {
        delete json.apikey;
      }

      if (json?.status !== 'success' || !Array.isArray(json?.data)) {
        safeWarn('upstream returned non-success status', apiKey);
        await ExternalCache.updateOne(
          { _id: EXTERNAL_CACHE_ID },
          { $set: { stale: true } }
        ).catch(() => {});
        return { synced: false, changed: false, reason: 'invalid_response' };
      }

      payload = json;
    } catch (err) {
      safeWarn(err?.message || 'network_error', apiKey);
      await ExternalCache.updateOne(
        { _id: EXTERNAL_CACHE_ID },
        { $set: { stale: true } }
      ).catch(() => {});
      return { synced: false, changed: false, reason: 'upstream_error' };
    }

    const hitsToday = Number(payload.info?.hitsToday);
    const hitsLimit = Number(payload.info?.hitsLimit);
    if (Number.isFinite(hitsToday)) {
      lastKnownHitsToday = hitsToday;
    } else {
      lastKnownHitsToday += 1;
    }

    const normalized = payload.data
      .map(normalizeCricketDataMatch)
      .filter((m) => m.id);
    const sortedForRow = sortExternalMatches(normalized);

    await ExternalCache.updateOne(
      { _id: EXTERNAL_CACHE_ID },
      {
        $set: {
          matches: sortedForRow,
          updatedAt: new Date(nowMs),
          hitsToday: lastKnownHitsToday,
          hitsLimit: Number.isFinite(hitsLimit) ? hitsLimit : 100,
          utcDay: today,
          stale: false,
        },
      },
      { upsert: true }
    );

    const featured = pickFeaturedMatch(normalized);
    if (!featured) {
      return { synced: true, changed: false, reason: 'no_matches', hitsToday: lastKnownHitsToday };
    }

    const existing = await Match.findById(matchId).lean();
    const highestBall = await Ball.findOne({ matchId })
      .sort({ seq: -1 })
      .select({ seq: 1 })
      .lean();

    const inningsCount = featured.score.length;
    const innings = inningsCount >= 2 ? 2 : 1;
    const latestScore = inningsCount > 0 ? featured.score[inningsCount - 1] : null;
    const firstScore = inningsCount > 0 ? featured.score[0] : null;

    const runs = latestScore?.runs ?? 0;
    const wickets = latestScore?.wickets ?? 0;
    const overs = latestScore?.overs ?? '0';
    const legalBalls = oversToLegalBalls(overs);
    const runRate = calcRunRate(runs, legalBalls);
    const target = innings === 2 && firstScore ? firstScore.runs + 1 : null;
    const status = featured.matchStarted && !featured.matchEnded
      ? 'live'
      : featured.matchEnded
        ? 'ended'
        : 'upcoming';

    const snapshotKey = `${featured.id}:${innings}:${runs}:${wickets}:${overs}:${featured.status}`;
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

    const prevState = existing?.state ?? {};
    const sameInnings = sameExternalMatch && prevState?.innings === innings;
    const prevRuns = sameInnings ? Number(prevState?.runs ?? 0) : 0;
    const prevWickets = sameInnings ? Number(prevState?.wickets ?? 0) : 0;
    const runsDelta = sameInnings ? Math.max(0, runs - prevRuns) : 0;
    const wicketFell = sameInnings && wickets > prevWickets;

    const seq = Math.max(Number(existing?.lastSeq ?? 0), Number(highestBall?.seq ?? 0)) + 1;
    const cycle = sameExternalMatch
      ? Number(existing?.cycle ?? 1)
      : Number(existing?.cycle ?? 0) + 1;

    const homeName = featured.teams[0] || 'Team A';
    const awayName = featured.teams[1] || 'Team B';
    const homeShort = featured.shortNames[0] || deriveShortName(homeName);
    const awayShort = featured.shortNames[1] || deriveShortName(awayName);

    const overCompletedBalls = legalBalls % 6;
    const overNum = Math.max(
      1,
      Math.floor(legalBalls / 6) + (overCompletedBalls > 0 ? 1 : 0)
    );
    const ballSlot = legalBalls === 0 ? 1 : (overCompletedBalls === 0 ? 6 : overCompletedBalls);

    const lockedOver =
      status === 'live'
        ? Math.max(1, Math.floor(legalBalls / 6) + 1)
        : Math.max(1, Math.floor(legalBalls / 6));

    const commentary = buildSnapshotSummary(featured, latestScore);
    const createdAt = new Date(nowMs);
    const ballFields = {
      matchId,
      seq,
      cycle,
      innings,
      over: overNum,
      ball: ballSlot,
      kind: 'snapshot',
      batter: '—',
      bowler: '—',
      runs: runsDelta,
      batRuns: 0,
      extraRuns: 0,
      extraType: null,
      legal: false,
      wicket: wicketFell
        ? { kind: 'out', playerOut: innings === 2 ? awayShort : homeShort }
        : null,
      score: { runs, wickets, overs: String(overs), runRate },
      commentary,
      ts: nowMs,
      createdAt,
    };

    const nextState = {
      cycle,
      innings,
      runs,
      wickets,
      legalBalls,
      extras: 0,
      target,
      status,
      teams: {
        home: { name: homeName, shortName: homeShort },
        away: { name: awayName, shortName: awayShort },
      },
      squads: { home: [], away: [] },
    };

    // SAVE FIRST: persist Ball snapshot and Match snapshot before broadcasting.
    await Ball.create(ballFields);
    await Match.updateOne(
      { _id: matchId },
      {
        $set: {
          teams: {
            home: { name: homeName, shortName: homeShort },
            away: { name: awayName, shortName: awayShort },
          },
          squads: sameExternalMatch ? (existing?.squads ?? { home: [], away: [] }) : { home: [], away: [] },
          lastSummary: sameExternalMatch ? (existing?.lastSummary ?? null) : null,
          cycle,
          lastSeq: seq,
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

    const publicBall = toPublicBallMessage(ballFields);
    try {
      onBall({ ...publicBall, matchId });
    } catch (err) {
      safeWarn(`onBall callback failed: ${err?.message || err}`, apiKey);
    }

    if (existing?.lockedOver !== lockedOver || !sameExternalMatch) {
      try {
        onEvent({
          matchId,
          payload: {
            type: 'over_lock',
            cycle,
            innings,
            lockedOver,
            nextPredictOver: status === 'live' && lockedOver < 20 ? lockedOver + 1 : null,
            lockedAt: createdAt.toISOString(),
          },
        });
      } catch (err) {
        safeWarn(`onEvent callback failed: ${err?.message || err}`, apiKey);
      }
    }

    return {
      synced: true,
      changed: true,
      externalId: featured.id,
      ball: publicBall,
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
    // Skip immediate upstream hit if MongoDB cache is already fresh (prevents burning quota on restarts).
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
