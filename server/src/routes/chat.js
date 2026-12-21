import { Router } from 'express';
import { z } from 'zod';
import { Match } from '../models/Match.js';
import { Message, toPublicMessage } from '../models/Message.js';
import { User } from '../models/User.js';
import { moderateMessage } from '../ai/moderate.js';
import { createRateLimiter, createSlidingWindowStore } from '../middleware/rateLimit.js';

const DEFAULT_CHAT_LIMIT = 50;
const MAX_CHAT_LIMIT = 100;
const CHAT_RATE_LIMIT_MAX = 5;
const CHAT_RATE_LIMIT_WINDOW_MS = 10_000;

const chatMessageSchema = z.object({
  text: z
    .string({ message: 'Message text is required' })
    .trim()
    .min(1, 'Message cannot be empty')
    .max(280, 'Message cannot exceed 280 characters'),
});

function parseLimitParam(rawLimit) {
  if (rawLimit === undefined || rawLimit === '') {
    return { ok: true, value: DEFAULT_CHAT_LIMIT };
  }
  if (typeof rawLimit !== 'string' || !/^\d+$/.test(rawLimit)) {
    return { ok: false, error: 'Invalid limit parameter' };
  }
  const value = Number(rawLimit);
  if (!Number.isSafeInteger(value) || value < 1 || value > MAX_CHAT_LIMIT) {
    return { ok: false, error: 'Invalid limit parameter' };
  }
  return { ok: true, value };
}

export function createChatRouter({
  requireAuth,
  chatRateLimitStore,
  aiGateway,
} = {}) {
  const router = Router();
  const store = chatRateLimitStore ?? createSlidingWindowStore();

  const chatRateLimiter = createRateLimiter({
    store,
    limit: CHAT_RATE_LIMIT_MAX,
    windowMs: CHAT_RATE_LIMIT_WINDOW_MS,
    keyFn: (req) => `${req.params.id}:${req.user.id}`,
    message: 'Too many messages. Please wait a moment.',
  });

  router.get('/:id/chat', async (req, res, next) => {
    try {
      const matchId = req.params.id;
      const exists = await Match.exists({ _id: matchId });
      if (!exists) {
        return res.status(404).json({ error: 'Match not found' });
      }

      const parsedLimit = parseLimitParam(req.query.limit);
      if (!parsedLimit.ok) {
        return res.status(400).json({ error: parsedLimit.error });
      }

      const rows = await Message.find({ matchId })
        .sort({ createdAt: -1, _id: -1 })
        .limit(parsedLimit.value)
        .lean();

      rows.reverse();
      return res.status(200).json({ messages: rows.map(toPublicMessage) });
    } catch (err) {
      return next(err);
    }
  });

  async function validateMatchAndBody(req, res, next) {
    try {
      const matchId = req.params.id;
      const exists = await Match.exists({ _id: matchId });
      if (!exists) {
        return res.status(404).json({ error: 'Match not found' });
      }

      const parsed = chatMessageSchema.safeParse(req.body);
      if (!parsed.success) {
        const message = parsed.error.issues[0]?.message || 'Invalid message input';
        return res.status(400).json({ error: message });
      }

      req.validatedChatText = parsed.data.text;
      return next();
    } catch (err) {
      return next(err);
    }
  }

  // Strict order:
  // 1. requireAuth  2. match exists  3. validate body  4. rate limit
  // 5. moderate     6. save (loading real name from User)  7. broadcast  8. 201
  router.post(
    '/:id/chat',
    requireAuth,
    validateMatchAndBody,
    chatRateLimiter,
    async (req, res, next) => {
      try {
        const matchId = req.params.id;
        const text = req.validatedChatText;
        const gateway = req.app.locals.aiGateway ?? aiGateway;

        const moderation = await moderateMessage(
          text,
          gateway ? { gateway } : undefined
        );
        if (moderation.flagged) {
          return res.status(422).json({ error: 'Message blocked by moderation' });
        }

        // JWT carries { id, role } only, so always load the real name from MongoDB.
        const userDoc = await User.findById(req.user.id).select('name').lean();
        if (!userDoc) {
          return res.status(401).json({ error: 'Authentication required' });
        }

        const created = await Message.create({
          matchId,
          userId: req.user.id,
          name: userDoc.name,
          text,
          createdAt: new Date(),
        });

        const publicMsg = toPublicMessage(created);

        try {
          const payload = { type: 'chat', message: publicMsg };
          if (typeof req.app.locals.publishEvent === 'function') {
            req.app.locals.publishEvent(matchId, payload);
          } else {
            req.app.locals.hub?.broadcast(matchId, payload);
          }
        } catch (err) {
          console.warn('[chat] broadcast failed:', err?.message || 'unknown error');
        }

        return res.status(201).json({ message: publicMsg });
      } catch (err) {
        return next(err);
      }
    }
  );

  return router;
}
