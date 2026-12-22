import { Router } from 'express';
import { z } from 'zod';
import { createRateLimiter, createSlidingWindowStore } from '../middleware/rateLimit.js';

const DEFAULT_TTS_MODEL = 'gemini-3.8-flash-tts';
const FALLBACK_TTS_MODELS = Object.freeze([
  'gemini-3.8-flash-tts',
  'gemini-3.1-flash-tts-preview',
  'gemini-3.8-flash-lite-tts',
]);
const MODEL_COOLDOWN_MS = 10 * 60_000;
const DEFAULT_TTS_VOICE = 'Aoede';
const DEFAULT_TTS_BUDGET = 300;
const DEFAULT_TIMEOUT_MS = 8_000;
const MAX_CACHE_ENTRIES = 60;
const TTS_RATE_LIMIT_MAX = 5;
const TTS_RATE_LIMIT_WINDOW_MS = 60_000;

const ttsSchema = z.object({
  text: z
    .string({ message: 'Text is required' })
    .trim()
    .min(1, 'Text cannot be empty')
    .max(200, 'Text cannot exceed 200 characters'),
  lang: z.enum(['en', 'hi']).optional().default('en'),
});

function getUtcDay(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

function parsePositiveInt(raw, fallback) {
  if (raw === undefined || raw === null || String(raw).trim() === '') return fallback;
  const num = Number(raw);
  if (!Number.isFinite(num) || num < 0) return fallback;
  return Math.floor(num);
}

function wrapPcmToWav(pcmBuffer, sampleRate = 24_000, channels = 1, bitDepth = 16) {
  const byteRate = (sampleRate * channels * bitDepth) / 8;
  const blockAlign = (channels * bitDepth) / 8;
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + pcmBuffer.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitDepth, 34);
  header.write('data', 36);
  header.writeUInt32LE(pcmBuffer.length, 40);
  return Buffer.concat([header, pcmBuffer]);
}

function parseAudioMime(rawMime) {
  const lower = String(rawMime || 'audio/wav').toLowerCase();
  if (lower.includes('pcm') || lower.includes('l16')) {
    const rateMatch = lower.match(/rate=(\d+)/);
    return { isPcm: true, rate: rateMatch ? Number(rateMatch[1]) : 24_000, contentType: 'audio/wav' };
  }
  const cleanMime = lower.split(';')[0].trim();
  return { isPcm: false, rate: 24_000, contentType: cleanMime || 'audio/wav' };
}

export function createTtsRouter({
  env = process.env,
  fetchImpl = globalThis.fetch,
  clockFn = Date.now,
  ttsRateLimitStore,
  requireAuth = null,
  timeoutMs = DEFAULT_TIMEOUT_MS,
} = {}) {
  const router = Router();
  const store = ttsRateLimitStore ?? createSlidingWindowStore();
  const audioCache = new Map(); // key -> { contentType, buffer }
  const modelCooldownUntil = new Map(); // model -> epoch ms after 429

  let budgetDay = getUtcDay(clockFn());
  let usedToday = 0;

  function getConfig(req) {
    const activeEnv = req?.app?.locals?.ttsEnv ?? env;
    const apiKey = String(activeEnv.GEMINI_API_KEY ?? '').trim();
    const enabled = activeEnv.AI_ENABLED !== 'false' && Boolean(apiKey);
    const model = String(activeEnv.GEMINI_TTS_MODEL ?? '').trim() || DEFAULT_TTS_MODEL;
    const voice = String(activeEnv.GEMINI_TTS_VOICE ?? '').trim() || DEFAULT_TTS_VOICE;
    const limit = parsePositiveInt(activeEnv.AI_BUDGET_TTS, DEFAULT_TTS_BUDGET);
    return { apiKey, enabled, model, voice, limit };
  }

  function syncDay() {
    const today = getUtcDay(clockFn());
    if (today !== budgetDay) {
      budgetDay = today;
      usedToday = 0;
    }
  }

  const limiter = createRateLimiter({
    store,
    limit: TTS_RATE_LIMIT_MAX,
    windowMs: TTS_RATE_LIMIT_WINDOW_MS,
    keyFn: (req) => `tts:${req.user?.id || req.ip || 'anon'}`,
    message: 'Too many voice requests. Please slow down.',
  });

  const authGuards = requireAuth ? [requireAuth] : [];

  router.get('/status', (req, res) => {
    syncDay();
    const cfg = getConfig(req);
    return res.status(200).json({
      enabled: cfg.enabled,
      remaining: cfg.enabled ? Math.max(0, cfg.limit - usedToday) : 0,
    });
  });

  router.post('/', ...authGuards, limiter, async (req, res) => {
    const parsed = ttsSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      const message = parsed.error.issues[0]?.message || 'Invalid TTS input';
      return res.status(400).json({ error: message });
    }

    syncDay();
    const cfg = getConfig(req);
    if (!cfg.enabled) {
      return res.status(503).json({ error: 'Gemini TTS is not configured' });
    }

    const { text, lang } = parsed.data;
    const cacheKey = `${lang}:${text.toLowerCase()}`;
    const cached = audioCache.get(cacheKey);
    if (cached) {
      res.set('Content-Type', cached.contentType);
      res.set('Cache-Control', 'private, max-age=300');
      res.set('X-TTS-Cache', 'HIT');
      return res.status(200).send(cached.buffer);
    }

    if (usedToday >= cfg.limit) {
      return res.status(429).json({ error: 'Daily Gemini TTS budget reached' });
    }
    usedToday += 1;

    const candidates = Array.from(new Set([cfg.model, ...FALLBACK_TTS_MODELS]));
    const nowMs = clockFn();
    const availableModels = candidates.filter(
      (m) => (modelCooldownUntil.get(m) ?? 0) <= nowMs
    );
    const modelsToTry = availableModels.length > 0 ? availableModels : candidates;

    let sawRateLimit = false;
    for (const model of modelsToTry) {
      const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      timer.unref?.();

      try {
        const upstream = await fetchImpl(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            // Never put API keys in URL query strings.
            'x-goog-api-key': cfg.apiKey,
          },
          body: JSON.stringify({
            // Raw commentary text ONLY — zero extra instruction words spoken aloud.
            contents: [{ parts: [{ text }] }],
            generationConfig: {
              responseModalities: ['AUDIO'],
              speechConfig: {
                voiceConfig: {
                  prebuiltVoiceConfig: { voiceName: cfg.voice },
                },
              },
            },
          }),
          signal: controller.signal,
        });

        if (upstream?.status === 429) {
          sawRateLimit = true;
          modelCooldownUntil.set(model, clockFn() + MODEL_COOLDOWN_MS);
          continue;
        }
        if (!upstream?.ok) {
          continue;
        }

        const data = await upstream.json();
        const inline = data?.candidates?.[0]?.content?.parts?.[0]?.inlineData;
        if (!inline?.data) {
          continue;
        }

        const { isPcm, rate, contentType } = parseAudioMime(inline.mimeType);
        const rawBuffer = Buffer.from(inline.data, 'base64');
        const buffer = isPcm ? wrapPcmToWav(rawBuffer, rate) : rawBuffer;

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
        res.set('X-TTS-Model', model);
        return res.status(200).send(buffer);
      } catch {
        continue;
      } finally {
        clearTimeout(timer);
      }
    }

    if (sawRateLimit) {
      return res.status(429).json({
        error: 'Gemini Free Tier TTS quota reached for today across available models',
      });
    }
    return res.status(503).json({ error: 'Gemini TTS temporarily unavailable' });
  });

  return router;
}
