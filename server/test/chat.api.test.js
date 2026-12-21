import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { Match } from '../src/models/Match.js';
import { Message } from '../src/models/Message.js';
import { User } from '../src/models/User.js';
import { createSlidingWindowStore } from '../src/middleware/rateLimit.js';
import { ABUSE_TERMS_EN } from '../src/ai/localFilter.js';
import {
  startInMemoryMongo,
  stopInMemoryMongo,
} from './helpers/mongo.js';

const JWT_SECRET = 'test-jwt-secret-for-chat-api-tests';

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

async function signupUser(app, { email, name, password = 'password123' }) {
  const res = await request(app)
    .post('/api/auth/signup')
    .send({ email, name, password });
  expect(res.status).toBe(201);
  return { token: res.body.token, user: res.body.user };
}

function buildTestApp({ aiGateway, hub } = {}) {
  const chatRateLimitStore = createSlidingWindowStore({ sweepIntervalMs: 60_000 });
  const app = createApp({
    jwtSecret: JWT_SECRET,
    hub: hub ?? { broadcast: vi.fn() },
    chatRateLimitStore,
    aiGateway: aiGateway ?? {
      callAI: vi.fn(async () => ({
        ok: true,
        text: JSON.stringify({ flagged: false, reason: '' }),
        provider: 'gemini',
      })),
    },
  });
  return { app, chatRateLimitStore };
}

describe('Chat API and AI moderation', () => {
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

  it('GET /api/matches/:id/chat returns messages in chronological order and 404 for unknown match', async () => {
    const { app, chatRateLimitStore } = buildTestApp();
    try {
      const fan = await signupUser(app, { email: 'fan@example.com', name: 'Riya' });
      const baseTime = Date.parse('2026-12-21T12:00:00.000Z');
      await Message.create([
        { matchId: 'demo', userId: fan.user.id, name: 'Riya', text: 'First!', createdAt: new Date(baseTime) },
        { matchId: 'demo', userId: fan.user.id, name: 'Riya', text: 'Second!', createdAt: new Date(baseTime + 1000) },
        { matchId: 'demo', userId: fan.user.id, name: 'Riya', text: 'Third!', createdAt: new Date(baseTime + 2000) },
      ]);

      const res = await request(app).get('/api/matches/demo/chat?limit=2');
      expect(res.status).toBe(200);
      expect(res.body.messages.map((m) => m.text)).toEqual(['Second!', 'Third!']);

      const badLimit = await request(app).get('/api/matches/demo/chat?limit=abc');
      expect(badLimit.status).toBe(400);

      const missing = await request(app).get('/api/matches/nope/chat');
      expect(missing.status).toBe(404);
      expect(missing.body).toEqual({ error: 'Match not found' });
    } finally {
      chatRateLimitStore.destroy();
    }
  });

  it('POST /api/matches/:id/chat requires auth and validates body', async () => {
    const { app, chatRateLimitStore } = buildTestApp();
    try {
      const unauth = await request(app).post('/api/matches/demo/chat').send({ text: 'Hi' });
      expect(unauth.status).toBe(401);

      const fan = await signupUser(app, { email: 'fan@example.com', name: 'Arjun' });

      const noBody = await request(app)
        .post('/api/matches/demo/chat')
        .set('Authorization', `Bearer ${fan.token}`);
      expect(noBody.status).toBe(400);

      const emptyText = await request(app)
        .post('/api/matches/demo/chat')
        .set('Authorization', `Bearer ${fan.token}`)
        .send({ text: '    ' });
      expect(emptyText.status).toBe(400);

      const tooLong = await request(app)
        .post('/api/matches/demo/chat')
        .set('Authorization', `Bearer ${fan.token}`)
        .send({ text: 'a'.repeat(281) });
      expect(tooLong.status).toBe(400);
    } finally {
      chatRateLimitStore.destroy();
    }
  });

  it('rate limits the 6th message within 10s with 429 and Retry-After', async () => {
    const { app, chatRateLimitStore } = buildTestApp();
    try {
      const fan = await signupUser(app, { email: 'fan@example.com', name: 'Dev' });

      for (let i = 1; i <= 5; i += 1) {
        const res = await request(app)
          .post('/api/matches/demo/chat')
          .set('Authorization', `Bearer ${fan.token}`)
          .send({ text: `Cheer ${i}` });
        expect(res.status).toBe(201);
      }

      const sixth = await request(app)
        .post('/api/matches/demo/chat')
        .set('Authorization', `Bearer ${fan.token}`)
        .send({ text: 'Cheer 6' });
      expect(sixth.status).toBe(429);
      expect(Number(sixth.headers['retry-after'])).toBeGreaterThanOrEqual(1);

      expect(await Message.countDocuments({ matchId: 'demo' })).toBe(5);
    } finally {
      chatRateLimitStore.destroy();
    }
  });

  it('blocks local abuse with 422 without calling AI gateway or saving to DB', async () => {
    const callAI = vi.fn(async () => ({
      ok: true,
      text: JSON.stringify({ flagged: false, reason: '' }),
      provider: 'gemini',
    }));
    const { app, chatRateLimitStore } = buildTestApp({ aiGateway: { callAI } });
    try {
      const fan = await signupUser(app, { email: 'fan@example.com', name: 'Neha' });
      const res = await request(app)
        .post('/api/matches/demo/chat')
        .set('Authorization', `Bearer ${fan.token}`)
        .send({ text: `You are ${ABUSE_TERMS_EN[0]}` });

      expect(res.status).toBe(422);
      expect(res.body).toEqual({ error: 'Message blocked by moderation' });
      expect(callAI).not.toHaveBeenCalled();
      expect(await Message.countDocuments({ matchId: 'demo' })).toBe(0);
    } finally {
      chatRateLimitStore.destroy();
    }
  });

  it('blocks clean text flagged by AI moderation with 422 and does not save', async () => {
    const callAI = vi.fn(async () => ({
      ok: true,
      text: JSON.stringify({ flagged: true, reason: 'harassment' }),
      provider: 'gemini',
    }));
    const { app, chatRateLimitStore } = buildTestApp({ aiGateway: { callAI } });
    try {
      const fan = await signupUser(app, { email: 'fan@example.com', name: 'Kabir' });
      const res = await request(app)
        .post('/api/matches/demo/chat')
        .set('Authorization', `Bearer ${fan.token}`)
        .send({ text: 'subtle veiled threat here' });

      expect(res.status).toBe(422);
      expect(res.body).toEqual({ error: 'Message blocked by moderation' });
      expect(callAI).toHaveBeenCalledTimes(1);
      expect(await Message.countDocuments({ matchId: 'demo' })).toBe(0);
    } finally {
      chatRateLimitStore.destroy();
    }
  });

  it('falls back cleanly when AI fails: allows clean message and still blocks local abuse', async () => {
    const callAI = vi.fn(async () => ({
      ok: false,
      text: null,
      provider: null,
      reason: 'timeout',
    }));
    const { app, chatRateLimitStore } = buildTestApp({ aiGateway: { callAI } });
    try {
      const fan = await signupUser(app, { email: 'fan@example.com', name: 'Tara' });

      const cleanRes = await request(app)
        .post('/api/matches/demo/chat')
        .set('Authorization', `Bearer ${fan.token}`)
        .send({ text: 'What a shot!' });
      expect(cleanRes.status).toBe(201);

      const abuseRes = await request(app)
        .post('/api/matches/demo/chat')
        .set('Authorization', `Bearer ${fan.token}`)
        .send({ text: `stop being a ${ABUSE_TERMS_EN[2]}` });
      expect(abuseRes.status).toBe(422);
    } finally {
      chatRateLimitStore.destroy();
    }
  });

  it('applies rate limit before moderation on rapid abusive floods (422 x5, then 429)', async () => {
    const callAI = vi.fn(async () => ({
      ok: true,
      text: JSON.stringify({ flagged: true, reason: 'abuse' }),
      provider: 'gemini',
    }));
    const { app, chatRateLimitStore } = buildTestApp({ aiGateway: { callAI } });
    try {
      const fan = await signupUser(app, { email: 'flood@example.com', name: 'Spammer' });

      for (let i = 1; i <= 5; i += 1) {
        const res = await request(app)
          .post('/api/matches/demo/chat')
          .set('Authorization', `Bearer ${fan.token}`)
          .send({ text: `mean message ${i}` });
        expect(res.status).toBe(422);
      }

      const sixth = await request(app)
        .post('/api/matches/demo/chat')
        .set('Authorization', `Bearer ${fan.token}`)
        .send({ text: 'mean message 6' });
      expect(sixth.status).toBe(429);
      expect(callAI).toHaveBeenCalledTimes(5);
    } finally {
      chatRateLimitStore.destroy();
    }
  });

  it('saves valid message with real user.name, omits secrets, persists, and broadcasts via hub', async () => {
    const hub = { broadcast: vi.fn() };
    const { app, chatRateLimitStore } = buildTestApp({ hub });
    try {
      const fan = await signupUser(app, { email: 'secret@example.com', name: 'Ananya Verma' });

      const res = await request(app)
        .post('/api/matches/demo/chat')
        .set('Authorization', `Bearer ${fan.token}`)
        .send({ text: 'Come on Meteors!' });

      expect(res.status).toBe(201);
      const msg = res.body.message;
      expect(msg.name).toBe('Ananya Verma');
      expect(msg.text).toBe('Come on Meteors!');
      expect(msg.matchId).toBe('demo');
      expect(msg.userId).toBe(fan.user.id);
      expect(msg.email).toBeUndefined();
      expect(msg.passwordHash).toBeUndefined();
      expect(msg._id).toBeUndefined();
      expect(msg.__v).toBeUndefined();

      expect(hub.broadcast).toHaveBeenCalledTimes(1);
      expect(hub.broadcast).toHaveBeenCalledWith('demo', {
        type: 'chat',
        message: msg,
      });

      const listRes = await request(app).get('/api/matches/demo/chat');
      expect(listRes.status).toBe(200);
      expect(listRes.body.messages).toEqual([msg]);

      // Deleted user cannot post even with a still-valid JWT.
      await User.deleteOne({ _id: fan.user.id });
      const deletedRes = await request(app)
        .post('/api/matches/demo/chat')
        .set('Authorization', `Bearer ${fan.token}`)
        .send({ text: 'Still here?' });
      expect(deletedRes.status).toBe(401);
    } finally {
      chatRateLimitStore.destroy();
    }
  });
});
