import { describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { createSlidingWindowStore } from '../src/middleware/rateLimit.js';

describe('Google Gemini TTS endpoint (/api/tts)', () => {
  it('validates body, sends x-goog-api-key header (never query param), caches audio, enforces budget, and hides secrets', async () => {
    const fakeWav = Buffer.from('RIFFFAKEWAVDATA');
    const fetchImpl = vi.fn(async (url, init) => {
      expect(url).not.toContain('TEST_GEMINI_TTS_KEY');
      expect(init.headers['x-goog-api-key']).toBe('TEST_GEMINI_TTS_KEY');
      const sentBody = JSON.parse(init.body);
      const sentText = sentBody.contents[0].parts[0].text;
      // Never prepend instruction words that TTS might speak aloud.
      expect(sentText).not.toMatch(/speak|commentator|energetic|indian/i);
      return {
        ok: true,
        status: 200,
        json: async () => ({
          candidates: [
            {
              content: {
                parts: [
                  {
                    inlineData: {
                      mimeType: 'audio/wav',
                      data: fakeWav.toString('base64'),
                    },
                  },
                ],
              },
            },
          ],
        }),
      };
    });

    const app = createApp({
      jwtSecret: 'tts-test-jwt-secret-key-32-chars-min!!',
      ttsOptions: {
        env: {
          AI_ENABLED: 'true',
          GEMINI_API_KEY: 'TEST_GEMINI_TTS_KEY',
          AI_BUDGET_TTS: '2',
        },
        fetchImpl,
        ttsRateLimitStore: createSlidingWindowStore(),
      },
    });

    // Status exposes only enabled + remaining
    const status = await request(app).get('/api/tts/status');
    expect(status.status).toBe(200);
    expect(status.body).toEqual({ enabled: true, remaining: 2 });

    // 400 on empty body or bad lang
    expect((await request(app).post('/api/tts').send({})).status).toBe(400);
    expect((await request(app).post('/api/tts').send({ text: 'Hi', lang: 'fr' })).status).toBe(400);

    // First call hits upstream (MISS)
    const first = await request(app).post('/api/tts').send({ text: 'Four runs!', lang: 'en' });
    expect(first.status).toBe(200);
    expect(first.headers['content-type']).toContain('audio/wav');
    expect(first.headers['x-tts-cache']).toBe('MISS');
    expect(Buffer.compare(first.body, fakeWav)).toBe(0);
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    // Second identical call returns cached audio (HIT, zero extra upstream call!)
    const second = await request(app).post('/api/tts').send({ text: 'Four runs!', lang: 'en' });
    expect(second.status).toBe(200);
    expect(second.headers['x-tts-cache']).toBe('HIT');
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    // Second unique call succeeds (budget used = 2/2)
    const third = await request(app).post('/api/tts').send({ text: 'Shaandaar chauka!', lang: 'hi' });
    expect(third.status).toBe(200);
    expect(fetchImpl).toHaveBeenCalledTimes(2);

    // Third unique call hits daily budget -> 429
    const limited = await request(app).post('/api/tts').send({ text: 'Out bowled!', lang: 'en' });
    expect(limited.status).toBe(429);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('returns 503 cleanly when GEMINI_API_KEY is missing', async () => {
    const app = createApp({
      jwtSecret: 'tts-test-jwt-secret-key-32-chars-min!!',
      ttsOptions: {
        env: { AI_ENABLED: 'true', GEMINI_API_KEY: '' },
        ttsRateLimitStore: createSlidingWindowStore(),
      },
    });
    const status = await request(app).get('/api/tts/status');
    expect(status.body).toEqual({ enabled: false, remaining: 0 });
    const res = await request(app).post('/api/tts').send({ text: 'Four!', lang: 'en' });
    expect(res.status).toBe(503);
  });
});
