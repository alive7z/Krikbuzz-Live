import { Router } from 'express';
import { requireRole } from '../middleware/auth.js';

export function createSimulateRouter({ requireAuth }) {
  const router = Router();

  router.post('/:id/simulate', requireAuth, requireRole('admin'), (req, res) => {
    return res.status(501).json({ error: 'not built yet' });
  });

  return router;
}
