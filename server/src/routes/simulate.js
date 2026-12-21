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

      const cricketDataSync = req.app.locals.cricketDataSync;
      if (cricketDataSync) {
        if (matchId !== cricketDataSync.matchId) {
          return res.status(404).json({ error: 'Sync not running for this match' });
        }
        const result = await cricketDataSync.syncOnce();
        if (result.changed && result.ball) {
          return res.status(201).json(result.ball);
        }
        return res.status(200).json({
          synced: result.synced,
          changed: false,
          reason: result.reason ?? null,
        });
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
