import { describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { createSlidingWindowStore } from '../src/middleware/rateLimit.js';

describe('Online Google female TTS endpoint (/api/tts)', () => {
  it('proxies translate.google.com/translate_tts without AI keys, uses en-IN/hi, caches audio, and validates input', async () => {
    const fakeMp3 = Buffer.from('ID3FAKEMP3DATA');
    const seenUrls = [];
    const fetchImpl = vi.fn(async (url, init) => {
      seenUrls.push(url);
      expect(url).toContain('https://translate.google.com/translate_tts');
      expect(url).not.toContain('generativelanguage.googleapis.com');
      expect(init.headers['x-goog-api-key']).toBeUndefined();
      return {
        ok: true,
        status: 200,
        headers: { get: () => 'audio/mpeg' },
        arrayBuffer: async () => fakeMp3,
      };
    });

    const app = createApp({
      jwtSecret: 'tts-test-jwt-secret-key-32-chars-min!!',
      ttsOptions: {
        fetchImpl,
        ttsRateLimitStore: createSlidingWindowStore(),
      },
    });

    const status = await request(app).get('/api/tts/status');
    expect(status.status).toBe(200);
    expect(status.body).toEqual({ enabled: true, engine: 'google-translate-tts' });

    expect((await request(app).post('/api/tts').send({})).status).toBe(400);
    expect((await request(app).post('/api/tts').send({ text: 'Hi', lang: 'fr' })).status).toBe(400);

    // English -> tl=en-IN (MISS)
    const first = await request(app).post('/api/tts').send({ text: 'Four runs!', lang: 'en' });
    expect(first.status).toBe(200);
    expect(first.headers['content-type']).toContain('audio/mpeg');
    expect(first.headers['x-tts-cache']).toBe('MISS');
    expect(Buffer.compare(first.body, fakeMp3)).toBe(0);
    expect(seenUrls[0]).toContain('tl=en-IN');
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    // Cache HIT (no duplicate upstream fetch)
    const second = await request(app).post('/api/tts').send({ text: 'Four runs!', lang: 'en' });
    expect(second.status).toBe(200);
    expect(second.headers['x-tts-cache']).toBe('HIT');
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    // Hinglish -> tl=hi
    const third = await request(app).post('/api/tts').send({ text: 'Shaandaar chauka!', lang: 'hi' });
    expect(third.status).toBe(200);
    expect(seenUrls[1]).toContain('tl=hi');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('returns 503 cleanly on upstream failure', async () => {
    const app = createApp({
      jwtSecret: 'tts-test-jwt-secret-key-32-chars-min!!',
      ttsOptions: {
        fetchImpl: vi.fn(async () => ({ ok: false, status: 502 })),
        ttsRateLimitStore: createSlidingWindowStore(),
      },
    });
    const res = await request(app).post('/api/tts').send({ text: 'Four!', lang: 'en' });
    expect(res.status).toBe(503);
  });
});
