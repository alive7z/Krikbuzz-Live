import { Router } from 'express';
import { z } from 'zod';
import { PushSubscription } from '../models/PushSubscription.js';
import { createRateLimiter, createSlidingWindowStore } from '../middleware/rateLimit.js';

const MAX_SUBSCRIPTIONS_PER_USER = 5;
const SUBSCRIBE_RATE_LIMIT_MAX = 10;
const SUBSCRIBE_RATE_LIMIT_WINDOW_MS = 60_000;

function isAllowedPushEndpoint(rawUrl) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }

  if (parsed.protocol !== 'https:') return false;
  const host = parsed.hostname.toLowerCase();

  // Explicit SSRF allowlist of known browser push service hosts.
  return (
    host === 'fcm.googleapis.com' ||
    host === 'web.push.apple.com' ||
    host.endsWith('.push.services.mozilla.com') ||
    host.endsWith('.notify.windows.com')
  );
}

const subscribeSchema = z.object({
  endpoint: z
    .string({ message: 'Push endpoint is required' })
    .min(1)
    .max(2048)
    .refine(isAllowedPushEndpoint, {
      message: 'Push endpoint must use HTTPS on a supported browser push host',
    }),
  keys: z.object({
    p256dh: z.string().min(1).max(200),
    auth: z.string().min(1).max(100),
  }),
  prefs: z
    .object({
      wickets: z.boolean().optional(),
      milestones: z.boolean().optional(),
      inningsEnd: z.boolean().optional(),
    })
    .optional(),
});

const unsubscribeSchema = z.object({
  endpoint: z.string({ message: 'Push endpoint is required' }).min(1).max(2048),
});

export function createPushRouter({
  requireAuth,
  pushService = null,
  pushRateLimitStore,
} = {}) {
  const router = Router();
  const store = pushRateLimitStore ?? createSlidingWindowStore();

  const subscribeLimiter = createRateLimiter({
    store,
    limit: SUBSCRIBE_RATE_LIMIT_MAX,
    windowMs: SUBSCRIBE_RATE_LIMIT_WINDOW_MS,
    keyFn: (req) => `push-sub:${req.user.id}`,
    message: 'Too many subscription requests. Please wait a minute.',
  });

  router.get('/public-key', (req, res) => {
    const svc = req.app.locals.pushService ?? pushService;
    if (!svc) {
      return res.status(200).json({ enabled: false, publicKey: null });
    }
    return res.status(200).json(svc.getPublicKeyInfo());
  });

  router.post('/subscribe', requireAuth, subscribeLimiter, async (req, res, next) => {
    try {
      const parsed = subscribeSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        const message = parsed.error.issues[0]?.message || 'Invalid push subscription';
        return res.status(400).json({ error: message });
      }

      const { endpoint, keys, prefs } = parsed.data;
      const existing = await PushSubscription.findOne({ endpoint })
        .select('_id userId')
        .lean();

      if (!existing) {
        const count = await PushSubscription.countDocuments({ userId: req.user.id });
        if (count >= MAX_SUBSCRIPTIONS_PER_USER) {
          return res
            .status(409)
            .json({ error: `Maximum of ${MAX_SUBSCRIPTIONS_PER_USER} devices reached` });
        }
      }

      // Upsert by endpoint so shared devices re-bind safely to the current user.
      await PushSubscription.updateOne(
        { endpoint },
        {
          $set: {
            userId: req.user.id,
            keys: { p256dh: keys.p256dh, auth: keys.auth },
            prefs: {
              wickets: prefs?.wickets ?? true,
              milestones: prefs?.milestones ?? true,
              inningsEnd: prefs?.inningsEnd ?? true,
            },
          },
          $setOnInsert: { createdAt: new Date() },
        },
        { upsert: true }
      );

      return res.status(201).json({ subscribed: true });
    } catch (err) {
      return next(err);
    }
  });

  router.delete('/unsubscribe', requireAuth, async (req, res, next) => {
    try {
      const parsed = unsubscribeSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        const message = parsed.error.issues[0]?.message || 'Invalid unsubscribe request';
        return res.status(400).json({ error: message });
      }

      // Only allow deleting the signed-in user's own subscription.
      await PushSubscription.deleteOne({
        endpoint: parsed.data.endpoint,
        userId: req.user.id,
      });

      return res.status(200).json({ unsubscribed: true });
    } catch (err) {
      return next(err);
    }
  });

  return router;
}
