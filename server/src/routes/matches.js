import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGzip } from 'node:zlib';
import { Router } from 'express';
import { Ball, toPublicBallMessage } from '../models/Ball.js';
import { Match } from '../models/Match.js';
import {
  computeFullScorecard,
  computeMatchAnalytics,
  computeScorecard,
  getScoreSummary,
} from '../domain/stats.js';
import { computeWinProbability } from '../domain/winProbability.js';
import { fetchScorecardForMatch } from '../live/cricketDataSync.js';

const STRICT_NON_NEG_INT = /^\d+$/;

function acceptsGzip(req) {
  const header = String(req.headers['accept-encoding'] ?? '');
  if (!/\bgzip\b/i.test(header)) return false;
  if (/\bgzip\s*;\s*q\s*=\s*0(?:\.0+)?\b/i.test(header)) return false;
  return true;
}

async function* streamBallsJson(cursor) {
  try {
    yield '{"balls":[';
    let first = true;
    for await (const doc of cursor) {
      const chunk = JSON.stringify(toPublicBallMessage(doc));
      yield first ? chunk : `,${chunk}`;
      first = false;
    }
    yield ']}';
  } finally {
    await cursor.close().catch(() => {});
  }
}

function parseSince(rawSince) {
  if (rawSince === undefined || rawSince === '') {
    return 0;
  }

  if (typeof rawSince !== 'string' || !STRICT_NON_NEG_INT.test(rawSince)) {
    return null;
  }

  const parsed = Number(rawSince);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    return null;
  }

  return parsed;
}

function getNextPredictOver(lockedOver) {
  if (lockedOver === null || lockedOver === undefined) {
    return 1;
  }
  return lockedOver < 20 ? lockedOver + 1 : null;
}

function toPublicMatch(match) {
  const st = match.state;
  const lockedOver = match.lockedOver ?? null;
  const source = match.source === 'cricketdata' ? 'cricketdata' : 'simulator';
  const status = st?.status ?? 'live';
  const matchEnded = status === 'ended' ? true : Boolean(st?.matchEnded);
  const matchStarted = status === 'upcoming' ? false : Boolean(st?.matchStarted ?? true);
  const nextPredictOver =
    source === 'cricketdata' && status !== 'live'
      ? null
      : getNextPredictOver(lockedOver);
  const score = getScoreSummary(st);
  const format = match.matchType || 't20';
  const winProbability = computeWinProbability({
    format,
    innings: st?.innings ?? 1,
    runs: score.runs,
    wickets: score.wickets,
    legalBalls: st?.legalBalls ?? 0,
    target: st?.target ?? null,
    status,
    matchEnded,
    homeTeam: match.teams?.home?.shortName || match.teams?.home?.name || 'HOME',
    awayTeam: match.teams?.away?.shortName || match.teams?.away?.name || 'AWAY',
    battingSide: st?.battingSide ?? ((st?.innings ?? 1) === 2 ? 'away' : 'home'),
  });

  return {
    id: match._id,
    externalId: match.externalId ?? null,
    teams: {
      home: { ...match.teams.home },
      away: { ...match.teams.away },
    },
    squads: {
      home: [...match.squads.home],
      away: [...match.squads.away],
    },
    cycle: match.cycle ?? 1,
    lastSeq: match.lastSeq ?? 0,
    innings: st?.innings ?? 1,
    target: st?.target ?? null,
    status,
    matchStarted,
    matchEnded,
    source,
    matchType: match.matchType ?? '',
    venue: match.venue ?? '',
    statusText: match.statusText ?? '',
    apiScores: Array.isArray(st?.apiScores) ? st.apiScores : [],
    lastSyncedAt: match.lastSyncedAt ? new Date(match.lastSyncedAt).toISOString() : null,
    lockedOver,
    nextPredictOver,
    score,
    winProbability,
    lastSummary: match.lastSummary ?? null,
  };
}

const ANALYTICS_CACHE_TTL_MS = 2000;

export function createMatchesRouter({ clockFn = () => Date.now() } = {}) {
  const router = Router();
  // Cache scorecard per matchId until lastSeq or cycle changes.
  const scorecardCache = new Map();
  // Short 2s TTL cache for analytics so a live crowd never storms MongoDB per ball.
  const analyticsCache = new Map();

  router.get('/', async (req, res, next) => {
    try {
      const docs = await Match.find({ source: { $ne: 'cricketdata' } })
        .sort({ _id: 1 })
        .lean();
      docs.sort((a, b) => {
        if (a._id === 'demo') return -1;
        if (b._id === 'demo') return 1;
        return 0;
      });
      return res.status(200).json({ matches: docs.map(toPublicMatch) });
    } catch (err) {
      return next(err);
    }
  });

  router.get('/:id/scorecard', async (req, res, next) => {
    try {
      const matchId = req.params.id;
      const match = await Match.findById(matchId).lean();
      if (!match) {
        return res.status(404).json({ error: 'Match not found' });
      }

      const requestedExternalId =
        typeof req.query.externalId === 'string' && req.query.externalId.trim()
          ? req.query.externalId.trim()
          : null;
      const wantFull = req.query.full === 'true' || req.query.full === '1';
      const rawInnings = req.query.innings;
      const requestedInnings =
        rawInnings === '1' ? 1 : rawInnings === '2' ? 2 : null;

      if (requestedExternalId || match.source === 'cricketdata') {
        const externalId = requestedExternalId || match.externalId;
        const apiScorecard = await fetchScorecardForMatch({ externalId });
        if (wantFull) {
          const cards = Array.isArray(apiScorecard.inningsData)
            ? apiScorecard.inningsData
            : [];
          if (!apiScorecard.available || cards.length === 0) {
            return res.status(200).json({
              available: false,
              reason: apiScorecard.reason || 'Detailed scorecard not provided by API for this match',
              innings: requestedInnings ?? 1,
              batting: [],
              bowling: [],
              extras: null,
              fow: [],
              yetToBat: [],
              total: null,
            });
          }
          const idx = requestedInnings ? requestedInnings - 1 : cards.length - 1;
          const card = cards[idx];
          if (!card) {
            return res.status(200).json({
              available: false,
              reason: `Innings ${requestedInnings ?? idx + 1} has not started yet`,
              innings: requestedInnings ?? idx + 1,
              batting: [],
              bowling: [],
              extras: null,
              fow: [],
              yetToBat: [],
              total: null,
            });
          }
          return res.status(200).json({
            available: true,
            innings: card.innings ?? idx + 1,
            inningsAvailable: cards.map((c, i) => c.innings ?? i + 1),
            batting: card.batting ?? [],
            bowling: card.bowling ?? [],
            extras: card.extras ?? { total: 0, wide: 0, noball: 0, bye: 0, legbye: 0 },
            fow: [],
            yetToBat: [],
            total: card.total ?? null,
          });
        }
        return res.status(200).json({
          innings: match.state?.innings ?? 1,
          available: apiScorecard.available,
          reason: apiScorecard.reason,
          batters: apiScorecard.batters,
          bowler: apiScorecard.bowler,
          lastSeq: match.lastSeq ?? 0,
        });
      }

      const lastSeq = match.lastSeq ?? 0;
      const cycle = match.cycle ?? 1;

      if (wantFull) {
        const cycleBalls = await Ball.find({ matchId, cycle })
          .sort({ seq: 1 })
          .lean();
        const currentInnings = match.state?.innings ?? 1;
        const targetInnings = requestedInnings ?? currentInnings;
        const hasInn2 =
          currentInnings >= 2 || cycleBalls.some((b) => b.innings === 2);

        if (targetInnings === 2 && !hasInn2) {
          return res.status(200).json({
            available: false,
            reason: 'Innings 2 has not started yet',
            innings: 2,
          });
        }

        return res.status(200).json({
          ...computeFullScorecard(cycleBalls, match, targetInnings),
          inningsAvailable: hasInn2 ? [1, 2] : [1],
          lastSeq,
        });
      }

      const cached = scorecardCache.get(matchId);
      if (cached && cached.lastSeq === lastSeq && cached.cycle === cycle) {
        return res.status(200).json(cached.payload);
      }

      const cycleBalls = await Ball.find({ matchId, cycle })
        .sort({ seq: 1 })
        .lean();

      const payload = {
        ...computeScorecard(cycleBalls, match),
        lastSeq,
      };
      scorecardCache.set(matchId, { lastSeq, cycle, payload });
      return res.status(200).json(payload);
    } catch (err) {
      return next(err);
    }
  });

  router.get('/:id/analytics', async (req, res, next) => {
    try {
      const matchId = req.params.id;
      const requestedExternalId =
        typeof req.query.externalId === 'string' && req.query.externalId.trim()
          ? req.query.externalId.trim()
          : null;

      const match = await Match.findById(matchId).lean();
      if (!match) {
        return res.status(404).json({ error: 'Match not found' });
      }

      if (requestedExternalId || match.source === 'cricketdata') {
        return res.status(200).json({
          available: false,
          reason: 'Charts require ball-by-ball data',
          innings: {},
        });
      }

      const cycle = match.cycle ?? 1;
      const now = clockFn();
      const cached = analyticsCache.get(matchId);
      if (
        cached &&
        cached.cycle === cycle &&
        now - cached.fetchedAtMs < ANALYTICS_CACHE_TTL_MS
      ) {
        return res.status(200).json(cached.payload);
      }

      const cycleBalls = await Ball.find({ matchId, cycle })
        .sort({ seq: 1 })
        .lean();

      const payload = {
        available: true,
        cycle,
        ...computeMatchAnalytics(cycleBalls, match),
      };
      analyticsCache.set(matchId, { cycle, fetchedAtMs: now, payload });
      return res.status(200).json(payload);
    } catch (err) {
      return next(err);
    }
  });

  router.get('/:id/balls', async (req, res, next) => {
    let cursor = null;
    try {
      const matchId = req.params.id;
      const since = parseSince(req.query.since);
      if (since === null) {
        return res.status(400).json({ error: 'Invalid since parameter' });
      }

      const exists = await Match.exists({ _id: matchId });
      if (!exists) {
        return res.status(404).json({ error: 'Match not found' });
      }

      cursor = Ball.find({ matchId, seq: { $gt: since }, kind: { $ne: 'snapshot' } })
        .sort({ seq: 1 })
        .lean()
        .cursor();

      const useGzip = acceptsGzip(req);
      res.status(200);
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Vary', 'Accept-Encoding');
      if (useGzip) {
        res.setHeader('Content-Encoding', 'gzip');
      }

      const source = Readable.from(streamBallsJson(cursor));
      await pipeline(...(useGzip ? [source, createGzip(), res] : [source, res]));
    } catch (err) {
      if (cursor) {
        await cursor.close().catch(() => {});
      }
      if (!res.headersSent) {
        return next(err);
      }
      // Headers already sent: abort safely so clients do not accept truncated JSON.
      if (!res.destroyed) {
        res.destroy();
      }
    }
  });

  return router;
}
