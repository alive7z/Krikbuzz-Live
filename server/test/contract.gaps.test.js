import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { Match } from '../src/models/Match.js';
import { Message } from '../src/models/Message.js';
import { User } from '../src/models/User.js';
import { createSlidingWindowStore } from '../src/middleware/rateLimit.js';
import { ABUSE_TERMS_HI, ABUSE_TERMS_HINGLISH } from '../src/ai/localFilter.js';
import { startInMemoryMongo, stopInMemoryMongo } from './helpers/mongo.js';

const JWT_SECRET = 'test-jwt-secret-for-contract-gaps';

async function seedDemoMatch() {
  await Match.create({
    _id: 'demo',
    teams: {
      home: { name: 'Mumbai Meteors', shortName: 'MM' },
      away: { name: 'Jaipur Titans', shortName: 'JT' },
    },
    squads: { home: ['A. Rao'], away: ['K. Singh'] },
    cycle: 1,
    lastSeq: 0,
    state: { innings: 1, runs: 0, wickets: 0, legalBalls: 0, status: 'live' },
  });
}

describe('Contract gap coverage', () => {
  let mongoServer;

  beforeAll(async () => {
    mongoServer = await startInMemoryMongo();
  });

  afterAll(async () => {
    await stopInMemoryMongo(mongoServer);
  });

  beforeEach(async () => {
    await Promise.all([
      Match.deleteMany({}),
      Message.deleteMany({}),
      User.deleteMany({}),
    ]);
    await seedDemoMatch();
  });

  it('POST /api/matches/:id/chat blocks local Hindi (Devanagari) and Hinglish abuse with 422 and zero AI calls', async () => {
    const callAI = vi.fn();
    const chatRateLimitStore = createSlidingWindowStore({ sweepIntervalMs: 60_000 });
    const app = createApp({
      jwtSecret: JWT_SECRET,
      chatRateLimitStore,
      aiGateway: { callAI },
    });

    try {
      const signup = await request(app)
        .post('/api/auth/signup')
        .send({ email: 'gapfan@example.com', name: 'Gap Fan', password: 'password123' });
      expect(signup.status).toBe(201);
      const token = signup.body.token;

      const hiRes = await request(app)
        .post('/api/matches/demo/chat')
        .set('Authorization', `Bearer ${token}`)
        .send({ text: `तुम ${ABUSE_TERMS_HI[0]} हो` });
      expect(hiRes.status).toBe(422);
      expect(hiRes.body).toEqual({ error: 'Message blocked by moderation' });

      const hinglishRes = await request(app)
        .post('/api/matches/demo/chat')
        .set('Authorization', `Bearer ${token}`)
        .send({ text: `oye ${ABUSE_TERMS_HINGLISH[0]}` });
      expect(hinglishRes.status).toBe(422);
      expect(hinglishRes.body).toEqual({ error: 'Message blocked by moderation' });

      expect(callAI).not.toHaveBeenCalled();
      expect(await Message.countDocuments({ matchId: 'demo' })).toBe(0);
    } finally {
      chatRateLimitStore.destroy();
    }
  });

  it('GET /api/matches/:id/chat returns 200 { messages: [] } on an empty match room', async () => {
    const app = createApp({ jwtSecret: JWT_SECRET });
    const res = await request(app).get('/api/matches/demo/chat');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ messages: [] });
  });
});
