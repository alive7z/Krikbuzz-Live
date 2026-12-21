import { Router } from 'express';
import { z } from 'zod';
import { Match } from '../models/Match.js';
import {
  Prediction,
  getLeaderboard,
  toPublicPrediction,
} from '../models/Prediction.js';
import { BUCKETS, computeStreakAndBadges } from '../domain/scorePrediction.js';

const predictionSchema = z.object({
  over: z
    .number({ message: 'Over must be an integer between 1 and 20' })
    .int('Over must be an integer between 1 and 20')
    .min(1, 'Over must be between 1 and 20')
    .max(20, 'Over must be between 1 and 20'),
  bucket: z.enum(BUCKETS, {
    message: `Bucket must be one of: ${BUCKETS.join(', ')}`,
  }),
  innings: z.union([z.literal(1), z.literal(2)]).optional(),
});

function getNextPredictOver(lockedOver) {
  if (lockedOver === null || lockedOver === undefined) {
    return 1;
  }
  return lockedOver < 20 ? lockedOver + 1 : null;
}

export function createPredictionsRouter({ requireAuth }) {
  const router = Router();

  router.post('/:id/predictions', requireAuth, async (req, res, next) => {
    try {
      const parsed = predictionSchema.safeParse(req.body);
      if (!parsed.success) {
        const message = parsed.error.issues[0]?.message || 'Invalid prediction input';
        return res.status(400).json({ error: message });
      }

      const matchId = req.params.id;
      const match = await Match.findById(matchId).lean();
      if (!match) {
        return res.status(404).json({ error: 'Match not found' });
      }

      const currentInnings = match.state?.innings ?? 1;
      const requestedInnings = parsed.data.innings ?? currentInnings;
      const { over, bucket } = parsed.data;
      const nextPredictOver = getNextPredictOver(match.lockedOver);

      if (requestedInnings !== currentInnings) {
        return res.status(409).json({ error: 'Predictions are closed for that innings' });
      }

      if (nextPredictOver === null) {
        return res
          .status(409)
          .json({ error: 'No more overs left to predict in this innings' });
      }

      if (over <= (match.lockedOver ?? 0)) {
        return res.status(409).json({ error: `Over ${over} is already locked` });
      }

      if (over !== nextPredictOver) {
        return res
          .status(409)
          .json({ error: `Only over ${nextPredictOver} can be predicted right now` });
      }

      const created = await Prediction.create({
        matchId,
        cycle: match.cycle ?? 1,
        userId: req.user.id,
        innings: requestedInnings,
        over,
        bucket,
        points: null,
        status: 'pending',
        createdAt: new Date(),
      });

      return res.status(201).json(toPublicPrediction(created));
    } catch (err) {
      if (err?.code === 11000) {
        return res.status(409).json({ error: 'You already predicted this over' });
      }
      return next(err);
    }
  });

  router.get('/:id/predictions/me', requireAuth, async (req, res, next) => {
    try {
      const matchId = req.params.id;
      const scope = req.query.scope === undefined ? 'all' : String(req.query.scope);
      if (scope !== 'current' && scope !== 'all') {
        return res.status(400).json({ error: 'Scope must be "current" or "all"' });
      }

      const match = await Match.findById(matchId).select('cycle').lean();
      if (!match) {
        return res.status(404).json({ error: 'Match not found' });
      }

      const listFilter = { matchId, userId: req.user.id };
      if (scope === 'current') {
        listFilter.cycle = match.cycle ?? 1;
      }

      const [rows, allScored] = await Promise.all([
        Prediction.find(listFilter).sort({ createdAt: -1 }).limit(40).lean(),
        // Compute stats across ALL scored predictions so >40 picks never drop streaks/badges.
        Prediction.find({
          matchId,
          userId: req.user.id,
          status: 'scored',
          points: { $ne: null },
        })
          .select('cycle innings over points status createdAt')
          .sort({ cycle: 1, innings: 1, over: 1, createdAt: 1 })
          .lean(),
      ]);

      const stats = computeStreakAndBadges(allScored);

      return res.status(200).json({
        predictions: rows.map(toPublicPrediction),
        stats,
        scope,
      });
    } catch (err) {
      return next(err);
    }
  });

  router.get('/:id/leaderboard', async (req, res, next) => {
    try {
      const matchId = req.params.id;
      const exists = await Match.exists({ _id: matchId });
      if (!exists) {
        return res.status(404).json({ error: 'Match not found' });
      }

      const leaderboard = await getLeaderboard(matchId, 50);
      return res.status(200).json({ leaderboard });
    } catch (err) {
      return next(err);
    }
  });

  return router;
}
