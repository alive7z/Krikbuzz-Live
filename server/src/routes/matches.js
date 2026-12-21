import { Router } from 'express';
import { Ball, toPublicBallMessage } from '../models/Ball.js';
import { Match } from '../models/Match.js';
import { getScoreSummary } from '../domain/stats.js';

const BALLS_LIMIT = 1000;
const STRICT_NON_NEG_INT = /^\d+$/;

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
  return {
    id: match._id,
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
    status: st?.status ?? 'live',
    lockedOver,
    nextPredictOver: getNextPredictOver(lockedOver),
    score: getScoreSummary(st),
  };
}

export function createMatchesRouter() {
  const router = Router();

  router.get('/', async (req, res, next) => {
    try {
      const docs = await Match.find({}).sort({ _id: 1 }).lean();
      return res.status(200).json({ matches: docs.map(toPublicMatch) });
    } catch (err) {
      return next(err);
    }
  });

  router.get('/:id/balls', async (req, res, next) => {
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

      const docs = await Ball.find({ matchId, seq: { $gt: since } })
        .sort({ seq: 1 })
        .limit(BALLS_LIMIT)
        .lean();

      return res.status(200).json({ balls: docs.map(toPublicBallMessage) });
    } catch (err) {
      return next(err);
    }
  });

  return router;
}
