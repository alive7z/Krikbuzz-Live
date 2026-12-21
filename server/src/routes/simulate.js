import { Router } from 'express';
import { Match } from '../models/Match.js';
import { requireRole } from '../middleware/auth.js';

export function createSimulateRouter({ requireAuth }) {
  const router = Router();

  router.post('/:id/simulate', requireAuth, requireRole('admin'), async (req, res, next) => {
    try {
      // Safely ignore undefined or client-supplied req.body so nobody can rig the match.
      const matchId = req.params.id;

      const exists = await Match.exists({ _id: matchId });
      if (!exists) {
        return res.status(404).json({ error: 'Match not found' });
      }

      const leader = req.app.locals.leader;
      const pubsub = req.app.locals.pubsub;

      // Non-leader forwards /simulate command to the current leader via Redis.
      if (leader && !leader.isLeader()) {
        if (!pubsub) {
          return res.status(503).json({ error: 'Cluster command bus unavailable' });
        }
        try {
          const ball = await pubsub.sendSimulateCommand(matchId);
          return res.status(201).json(ball);
        } catch (err) {
          const status = Number(err?.status) || 503;
          return res.status(status).json({
            error: err?.message || 'Leader simulate command failed',
          });
        }
      }

      const simulator = req.app.locals.simulator;
      if (!simulator) {
        return res.status(503).json({ error: 'Simulator unavailable' });
      }

      if (matchId !== simulator.matchId) {
        return res.status(404).json({ error: 'Simulator not running for this match' });
      }

      const ball = await simulator.bowlOnce();
      return res.status(201).json(ball);
    } catch (err) {
      return next(err);
    }
  });

  return router;
}
