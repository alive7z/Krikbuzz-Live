import { describe, expect, it } from 'vitest';
import express from 'express';
import request from 'supertest';
import {
  createRateLimiter,
  createSlidingWindowStore,
} from '../src/middleware/rateLimit.js';
import {
  ABUSE_TERMS_EN,
  ABUSE_TERMS_HI,
  ABUSE_TERMS_HINGLISH,
  checkLocalAbuse,
} from '../src/ai/localFilter.js';

function spaceOut(term) {
  return [...term].join(' ');
}

function punctuate(term) {
  return [...term].join('.');
}

function toLeet(term) {
  return term
    .replace(/o/gi, '0')
    .replace(/i/gi, '1')
    .replace(/e/gi, '3')
    .replace(/a/gi, '4')
    .replace(/s/gi, '5')
    .replace(/t/gi, '7');
}

function repeatThird(term) {
  if (term.length < 3) return term;
  return term[0] + term[1].repeat(4) + term.slice(2);
}

describe('Sliding-window rate limiter', () => {
  it('allows 5 calls in 10s, blocks the 6th with retryAfterMs, and slides open 1 slot at a time', async () => {
    const store = createSlidingWindowStore({ sweepIntervalMs: 60_000 });
    try {
      const opts = { limit: 5, windowMs: 10_000 };

      // Requests at t = 0, 1000, 2000, 3000, 4000
      for (let i = 0; i < 5; i++) {
        const res = await store.check('user-1', { ...opts, now: i * 1000 });
        expect(res.allowed).toBe(true);
        expect(res.remaining).toBe(5 - (i + 1));
      }

      // 6th call at t = 5000 is blocked; oldest is at t = 0 -> retryAfterMs = 5000
      const blocked = await store.check('user-1', { ...opts, now: 5000 });
      expect(blocked.allowed).toBe(false);
      expect(blocked.remaining).toBe(0);
      expect(blocked.retryAfterMs).toBe(5000);

      // Repeated blocked calls must NOT push extra timestamps or extend lockout
      for (let i = 0; i < 5; i++) {
        const again = await store.check('user-1', { ...opts, now: 6000 + i * 100 });
        expect(again.allowed).toBe(false);
      }

      // At t = 10001 (past oldest t=0, still inside t=1000..4000): EXACTLY 1 slot opens
      const oneSlot = await store.check('user-1', { ...opts, now: 10_001 });
      expect(oneSlot.allowed).toBe(true);
      expect(oneSlot.remaining).toBe(0);

      // Immediately after at t = 10002: blocked again (NOT a fixed-window reset!)
      const blockedAgain = await store.check('user-1', { ...opts, now: 10_002 });
      expect(blockedAgain.allowed).toBe(false);
      expect(blockedAgain.retryAfterMs).toBe(998); // t=1000 + 10000 - 10002
    } finally {
      store.destroy();
    }
  });

  it('isolates sliding-window keys per userId', async () => {
    const store = createSlidingWindowStore();
    try {
      for (let i = 0; i < 5; i++) {
        expect((await store.check('user-A', { limit: 5, windowMs: 10_000, now: 1000 })).allowed).toBe(true);
      }
      expect((await store.check('user-A', { limit: 5, windowMs: 10_000, now: 1000 })).allowed).toBe(false);
      expect((await store.check('user-B', { limit: 5, windowMs: 10_000, now: 1000 })).allowed).toBe(true);
    } finally {
      store.destroy();
    }
  });

  it('returns 429 JSON with Retry-After header from createRateLimiter middleware', async () => {
    const store = createSlidingWindowStore();
    try {
      const app = express();
      app.use(
        createRateLimiter({
          store,
          limit: 2,
          windowMs: 10_000,
          keyFn: (req) => req.headers['x-test-user'] || 'anon',
          message: 'Slow down!',
        })
      );
      app.post('/msg', (req, res) => res.status(201).json({ ok: true }));

      expect((await request(app).post('/msg').set('x-test-user', 'u1')).status).toBe(201);
      expect((await request(app).post('/msg').set('x-test-user', 'u1')).status).toBe(201);

      const third = await request(app).post('/msg').set('x-test-user', 'u1');
      expect(third.status).toBe(429);
      expect(third.body).toEqual({ error: 'Slow down!' });
      expect(Number(third.headers['retry-after'])).toBeGreaterThanOrEqual(1);
    } finally {
      store.destroy();
    }
  });
});

describe('Local EN/HI/Hinglish abuse filter', () => {
  it('catches plain, uppercase, spaced-out, punctuated, leetspeak, and repeated variants', () => {
    const enTerm = ABUSE_TERMS_EN[0]; // e.g. "fuck"
    const enLong = ABUSE_TERMS_EN[3]; // e.g. "bastard"
    const hiTerm = ABUSE_TERMS_HI[3]; // e.g. "चूतिया"
    const hinglishTerm = ABUSE_TERMS_HINGLISH[0]; // e.g. "madarchod"
    const hinglishShort = ABUSE_TERMS_HINGLISH.find((t) => t === 'bc') || ABUSE_TERMS_HINGLISH[1];

    const samples = [
      enTerm,
      enTerm.toUpperCase(),
      `hey ${spaceOut(enTerm)} you`,
      punctuate(enTerm),
      toLeet(enLong),
      repeatThird(enLong),
      hiTerm,
      `अरे ${hiTerm} कहीं के`,
      hinglishTerm,
      hinglishTerm.toUpperCase(),
      spaceOut(hinglishShort),
      punctuate(hinglishTerm),
      toLeet(hinglishTerm),
      repeatThird(hinglishTerm),
    ];

    for (const sample of samples) {
      const result = checkLocalAbuse(sample);
      expect(result.flagged, `Expected flagged for "${sample}"`).toBe(true);
      expect(typeof result.reason).toBe('string');
    }
  });

  it('allows normal cricket sentences with zero false positives', () => {
    const cleanSentences = [
      'what a classic shot!',
      'pass the ball',
      'hell of a catch',
      'match is heating up',
      'assist from the keeper',
      'assess the pitch',
      'bahut badhiya khela',
      'yaar kya six',
      '',
      '   ',
    ];

    for (const sentence of cleanSentences) {
      const result = checkLocalAbuse(sentence);
      expect(result, `Expected clean for "${sentence}"`).toEqual({
        flagged: false,
        reason: null,
      });
    }
  });
});
