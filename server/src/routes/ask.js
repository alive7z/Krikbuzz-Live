import { Router } from 'express';
import { z } from 'zod';
import { Match } from '../models/Match.js';
import { askMatch } from '../ai/ask.js';
import { createRateLimiter, createSlidingWindowStore } from '../middleware/rateLimit.js';

const ASK_RATE_LIMIT_MAX = 10;
const ASK_RATE_LIMIT_WINDOW_MS = 60_000;

const askSchema = z.object({
  question: z
    .string({ message: 'Question is required' })
    .trim()
    .min(1, 'Question cannot be empty')
    .max(300, 'Question cannot exceed 300 characters'),
  externalId: z.string().trim().max(120).optional().nullable(),
});

export function createAskRouter({
  requireAuth,
  askRateLimitStore,
  aiGateway,
} = {}) {
  const router = Router();
  const store = askRateLimitStore ?? createSlidingWindowStore();

  const askRateLimiter = createRateLimiter({
    store,
    limit: ASK_RATE_LIMIT_MAX,
    windowMs: ASK_RATE_LIMIT_WINDOW_MS,
    keyFn: (req) => `${req.params.id}:${req.user.id}`,
    message: 'Too many questions. Please wait a minute.',
  });

  async function validateMatchAndBody(req, res, next) {
    try {
      const matchId = req.params.id;
      const exists = await Match.exists({ _id: matchId });
      if (!exists) {
        return res.status(404).json({ error: 'Match not found' });
      }

      const parsed = askSchema.safeParse(req.body);
      if (!parsed.success) {
        const message = parsed.error.issues[0]?.message || 'Invalid question input';
        return res.status(400).json({ error: message });
      }

      req.validatedQuestion = parsed.data.question;
      req.validatedExternalId = parsed.data.externalId ?? null;
      return next();
    } catch (err) {
      return next(err);
    }
  }

  // Strict order:
  // 1. requireAuth  2. match exists  3. validate body  4. rate limit (10/60s)
  // 5. askMatch     6. return strictly 200 { answer }
  router.post(
    '/:id/ask',
    requireAuth,
    validateMatchAndBody,
    askRateLimiter,
    async (req, res, next) => {
      try {
        const matchId = req.params.id;
        const gateway = req.app.locals.aiGateway ?? aiGateway;

        const result = await askMatch({
          matchId,
          externalId: req.validatedExternalId,
          question: req.validatedQuestion,
          ...(gateway ? { gateway } : {}),
        });

        if (result.notFound) {
          return res.status(404).json({ error: 'Match not found' });
        }

        return res.status(200).json({ answer: result.answer });
      } catch (err) {
        return next(err);
      }
    }
  );

  return router;
}
