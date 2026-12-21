import { Router } from 'express';
import { z } from 'zod';
import { createRateLimiter, createSlidingWindowStore } from '../middleware/rateLimit.js';

const GOOGLE_TTS_BASE = 'https://translate.google.com/translate_tts';
const DEFAULT_TIMEOUT_MS = 6_000;
const MAX_CACHE_ENTRIES = 60;
const TTS_RATE_LIMIT_MAX = 30;
const TTS_RATE_LIMIT_WINDOW_MS = 60_000;

const ttsSchema = z.object({
  text: z
    .string({ message: 'Text is required' })
    .trim()
    .min(1, 'Text cannot be empty')
    .max(200, 'Text cannot exceed 200 characters'),
  lang: z.enum(['en', 'hi']).optional().default('en'),
});

export function createTtsRouter({
  fetchImpl = globalThis.fetch,
  ttsRateLimitStore,
  timeoutMs = DEFAULT_TIMEOUT_MS,
} = {}) {
  const router = Router();
  const store = ttsRateLimitStore ?? createSlidingWindowStore();
  const audioCache = new Map(); // key -> { contentType, buffer }

  const limiter = createRateLimiter({
    store,
    limit: TTS_RATE_LIMIT_MAX,
    windowMs: TTS_RATE_LIMIT_WINDOW_MS,
    keyFn: (req) => `tts:${req.ip || 'anon'}`,
    message: 'Too many voice requests. Please slow down.',
  });

  router.get('/status', (_req, res) => {
    return res.status(200).json({
      enabled: true,
      engine: 'google-translate-tts',
    });
  });

  router.post('/', limiter, async (req, res) => {
    const parsed = ttsSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      const message = parsed.error.issues[0]?.message || 'Invalid TTS input';
      return res.status(400).json({ error: message });
    }

    const { text, lang } = parsed.data;
    const tl = lang === 'hi' ? 'hi' : 'en-IN';
    const cacheKey = `${tl}:${text.toLowerCase()}`;
    const cached = audioCache.get(cacheKey);
    if (cached) {
      res.set('Content-Type', cached.contentType);
      res.set('Cache-Control', 'private, max-age=300');
      res.set('X-TTS-Cache', 'HIT');
      return res.status(200).send(cached.buffer);
    }

    const url = `${GOOGLE_TTS_BASE}?ie=UTF-8&client=tw-ob&tl=${encodeURIComponent(tl)}&q=${encodeURIComponent(text)}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    timer.unref?.();

    try {
      const upstream = await fetchImpl(url, {
        method: 'GET',
        headers: {
          'User-Agent': 'Mozilla/5.0',
        },
        signal: controller.signal,
      });

      if (!upstream?.ok) {
        return res.status(503).json({ error: 'Online Google TTS unavailable' });
      }

      const contentType = String(upstream.headers?.get?.('content-type') || 'audio/mpeg')
        .split(';')[0]
        .trim();
      const buffer = Buffer.from(await upstream.arrayBuffer());
      if (buffer.length === 0) {
        return res.status(503).json({ error: 'Empty audio response' });
      }

      // Bounded in-memory cache so repeated commentary lines play instantly.
      if (audioCache.size >= MAX_CACHE_ENTRIES) {
        const oldestKey = audioCache.keys().next().value;
        if (oldestKey !== undefined) {
          audioCache.delete(oldestKey);
        }
      }
      audioCache.set(cacheKey, { contentType, buffer });

      res.set('Content-Type', contentType);
      res.set('Cache-Control', 'private, max-age=300');
      res.set('X-TTS-Cache', 'MISS');
      return res.status(200).send(buffer);
    } catch {
      return res.status(503).json({ error: 'Online Google TTS request failed' });
    } finally {
      clearTimeout(timer);
    }
  });

  return router;
}
