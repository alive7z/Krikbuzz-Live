import { Router } from 'express';
import { z } from 'zod';
import { Match } from '../models/Match.js';
import { createRateLimiter, createSlidingWindowStore } from '../middleware/rateLimit.js';
import { REACTION_KEYS } from '../realtime/reactions.js';

const REACTION_RATE_LIMIT_MAX = 12;
const REACTION_RATE_LIMIT_WINDOW_MS = 5_000;

const reactionBodySchema = z.object({
  type: z.enum(REACTION_KEYS, {
    message: `Reaction type must be one of: ${REACTION_KEYS.join(', ')}`,
  }),
});

export function createReactionsRouter({
  requireAuth,
  reactionRateLimitStore,
  reactionBatcher,
} = {}) {
  const router = Router();
  const store = reactionRateLimitStore ?? createSlidingWindowStore();

  const reactionRateLimiter = createRateLimiter({
    store,
    limit: REACTION_RATE_LIMIT_MAX,
    windowMs: REACTION_RATE_LIMIT_WINDOW_MS,
    keyFn: (req) => `${req.params.id}:${req.user.id}`,
    message: 'Too many reactions. Slow down for a moment.',
  });

  async function validateDemoMatchAndBody(req, res, next) {
    try {
      const matchId = req.params.id;
      // Reactions are strictly limited to the simulated live "demo" match.
      if (matchId !== 'demo') {
        return res.status(404).json({ error: 'Match not found' });
      }

      const exists = await Match.exists({ _id: matchId });
      if (!exists) {
        return res.status(404).json({ error: 'Match not found' });
      }

      // Guard Express 5 undefined req.body when Content-Type/body is omitted.
      const parsed = reactionBodySchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        const message = parsed.error.issues[0]?.message || 'Invalid reaction type';
        return res.status(400).json({ error: message });
      }

      req.validatedReactionType = parsed.data.type;
      return next();
    } catch (err) {
      return next(err);
    }
  }

  // Strict order:
  // 1. requireAuth  2. demo match exists  3. zod validate body
  // 4. sliding-window rate limit (12 / 5s)  5. enqueue in batcher  6. 202
  router.post(
    '/:id/reactions',
    requireAuth,
    validateDemoMatchAndBody,
    reactionRateLimiter,
    (req, res) => {
      const batcher = req.app.locals.reactionBatcher ?? reactionBatcher;
      if (!batcher) {
        return res.status(503).json({ error: 'Reactions unavailable' });
      }

      batcher.add(req.params.id, req.validatedReactionType);
      return res.status(202).json({ accepted: true });
    }
  );

  return router;
}
