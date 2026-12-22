import jwt from 'jsonwebtoken';
import { describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { createSlidingWindowStore } from '../src/middleware/rateLimit.js';

const JWT_SECRET = 'tts-test-jwt-secret-key-32-chars-min!!';

function makeAuthHeader(userId = 'user-1', role = 'fan') {
  const token = jwt.sign({ id: userId, role }, JWT_SECRET, { expiresIn: '1h' });
  return `Bearer ${token}`;
}

function makeFakeFetch(fakeWav = Buffer.from('RIFFFAKEWAVDATA')) {
  return vi.fn(async (url, init) => {
    expect(url).toContain('generativelanguage.googleapis.com');
    expect(url).not.toContain('translate.google.com');
    expect(url).not.toContain('TEST_GEMINI_TTS_KEY');
    expect(init.headers['x-goog-api-key']).toBe('TEST_GEMINI_TTS_KEY');
    const sentBody = JSON.parse(init.body);
    const sentText = sentBody.contents[0].parts[0].text;
    // Only raw commentary text — never extra instruction words.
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
}

describe('Gemini AI TTS endpoint (/api/tts)', () => {
  it('requires login (401), enforces daily budget, caches audio, and sends raw text via x-goog-api-key', async () => {
    const fakeWav = Buffer.from('RIFFFAKEWAVDATA');
    const fetchImpl = makeFakeFetch(fakeWav);
    const auth = makeAuthHeader('user-budget');

    const app = createApp({
      jwtSecret: JWT_SECRET,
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

    const unauth = await request(app).post('/api/tts').send({ text: 'Four runs!', lang: 'en' });
    expect(unauth.status).toBe(401);
    expect(fetchImpl).not.toHaveBeenCalled();

    const status = await request(app).get('/api/tts/status');
    expect(status.status).toBe(200);
    expect(status.body).toEqual({ enabled: true, remaining: 2 });

    expect((await request(app).post('/api/tts').set('Authorization', auth).send({})).status).toBe(400);
    expect((await request(app).post('/api/tts').set('Authorization', auth).send({ text: 'Hi', lang: 'fr' })).status).toBe(400);

    const first = await request(app).post('/api/tts').set('Authorization', auth).send({ text: 'Four runs!', lang: 'en' });
    expect(first.status).toBe(200);
    expect(first.headers['content-type']).toContain('audio/wav');
    expect(first.headers['x-tts-cache']).toBe('MISS');
    expect(Buffer.compare(first.body, fakeWav)).toBe(0);
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    const second = await request(app).post('/api/tts').set('Authorization', auth).send({ text: 'Four runs!', lang: 'en' });
    expect(second.status).toBe(200);
    expect(second.headers['x-tts-cache']).toBe('HIT');
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    const third = await request(app).post('/api/tts').set('Authorization', auth).send({ text: 'Shaandaar chauka!', lang: 'hi' });
    expect(third.status).toBe(200);
    expect(fetchImpl).toHaveBeenCalledTimes(2);

    const limited = await request(app).post('/api/tts').set('Authorization', auth).send({ text: 'Out bowled!', lang: 'en' });
    expect(limited.status).toBe(429);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('allows max 5 requests per minute per user (429 on 6th, separate user unaffected)', async () => {
    const fetchImpl = makeFakeFetch();
    const app = createApp({
      jwtSecret: JWT_SECRET,
      ttsOptions: {
        env: {
          AI_ENABLED: 'true',
          GEMINI_API_KEY: 'TEST_GEMINI_TTS_KEY',
          AI_BUDGET_TTS: '100',
        },
        fetchImpl,
        ttsRateLimitStore: createSlidingWindowStore(),
      },
    });

    const userA = makeAuthHeader('user-rate-a');
    const userB = makeAuthHeader('user-rate-b');

    for (let i = 1; i <= 5; i += 1) {
      const res = await request(app)
        .post('/api/tts')
        .set('Authorization', userA)
        .send({ text: `Ball ${i}!`, lang: 'en' });
      expect(res.status).toBe(200);
    }

    const sixth = await request(app)
      .post('/api/tts')
      .set('Authorization', userA)
      .send({ text: 'Ball 6!', lang: 'en' });
    expect(sixth.status).toBe(429);

    const otherUser = await request(app)
      .post('/api/tts')
      .set('Authorization', userB)
      .send({ text: 'Ball 1!', lang: 'en' });
    expect(otherUser.status).toBe(200);
  });

  it('falls back to the next Gemini TTS model when the primary returns 429', async () => {
    const fakeWav = Buffer.from('RIFFBACKUPWAV');
    const seenModels = [];
    const fetchImpl = vi.fn(async (url) => {
      const m = url.match(/models\/([^:]+):generateContent/);
      seenModels.push(m?.[1]);
      if (m?.[1] === 'gemini-3.8-flash-tts') {
        return { ok: false, status: 429 };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          candidates: [
            {
              content: {
                parts: [{ inlineData: { mimeType: 'audio/wav', data: fakeWav.toString('base64') } }],
              },
            },
          ],
        }),
      };
    });

    const app = createApp({
      jwtSecret: JWT_SECRET,
      ttsOptions: {
        env: { AI_ENABLED: 'true', GEMINI_API_KEY: 'TEST_GEMINI_TTS_KEY' },
        fetchImpl,
        ttsRateLimitStore: createSlidingWindowStore(),
      },
    });

    const res = await request(app)
      .post('/api/tts')
      .set('Authorization', makeAuthHeader('user-fallback'))
      .send({ text: 'Six runs!', lang: 'en' });
    expect(res.status).toBe(200);
    expect(res.headers['x-tts-model']).toBe('gemini-3.1-flash-tts-preview');
    expect(seenModels).toEqual(['gemini-3.8-flash-tts', 'gemini-3.1-flash-tts-preview']);
  });

  it('returns 503 cleanly when GEMINI_API_KEY is missing', async () => {
    const app = createApp({
      jwtSecret: JWT_SECRET,
      ttsOptions: {
        env: { AI_ENABLED: 'true', GEMINI_API_KEY: '' },
        ttsRateLimitStore: createSlidingWindowStore(),
      },
    });
    const status = await request(app).get('/api/tts/status');
    expect(status.body).toEqual({ enabled: false, remaining: 0 });
    const res = await request(app)
      .post('/api/tts')
      .set('Authorization', makeAuthHeader('user-nokey'))
      .send({ text: 'Four!', lang: 'en' });
    expect(res.status).toBe(503);
  });
});
