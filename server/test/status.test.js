import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { MongoMemoryServer } from 'mongodb-memory-server';
import mongoose from 'mongoose';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { EXTERNAL_CACHE_ID } from '../src/live/cricketDataSync.js';
import { ExternalCache } from '../src/models/ExternalCache.js';
import { Match } from '../src/models/Match.js';

describe('GET /api/status (public-safe telemetry)', () => {
  let mongod;

  beforeAll(async () => {
    mongod = await MongoMemoryServer.create();
    await mongoose.connect(mongod.getUri());
  });

  afterAll(async () => {
    await mongoose.disconnect();
    await mongod.stop();
  });

  beforeEach(async () => {
    await mongoose.connection.dropDatabase();
    await Match.create({
      _id: 'demo',
      title: 'MM vs JT',
      status: 'live',
      cycle: 3,
      lastSeq: 45,
      teams: {
        home: { name: 'Mumbai Meteors', shortName: 'MM' },
        away: { name: 'Jaipur Thunder', shortName: 'JT' },
      },
      state: { innings: 1, status: 'live' },
    });
    await ExternalCache.create({
      _id: EXTERNAL_CACHE_ID,
      matches: [],
      hitsToday: 70,
      hitsLimit: 100,
      updatedAt: new Date(Date.now() - 120_000),
    });
  });

  it('returns safe telemetry metrics, NEVER leaks secrets/forbidden keys, never calls fetch, and caches for 2s', async () => {
    const dummyEnv = {
      GEMINI_API_KEY: 'TEST_GEMINI_SECRET_999',
      GROQ_API_KEY: 'TEST_GROQ_SECRET_555',
      MONGODB_URI: 'mongodb://user:TEST_MONGO_PASS_888@host/db',
      JWT_SECRET: 'TEST_JWT_SECRET_777',
      REDIS_URL: 'redis://:TEST_REDIS_PASS_666@redis:6379',
      CRICKETDATA_API_KEY: 'TEST_CRICKET_KEY_444',
      AI_ENABLED: 'true',
      CRICKET_DATA_ENABLED: 'true',
      INSTANCE_ID: 'api-1',
    };

    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const findMatchSpy = vi.spyOn(Match, 'findById');

    const app = createApp({
      jwtSecret: dummyEnv.JWT_SECRET,
      statusEnv: dummyEnv,
      instanceId: 'api-1',
      hub: { getClientCount: (id) => (id === 'demo' ? 4 : 5) },
      simulator: {
        getSnapshot: () => ({
          ballIntervalRangeMs: { minMs: 8000, maxMs: 15000 },
        }),
      },
      aiGateway: {
        getBudgetStatus: () => ({
          date: '2026-12-21',
          features: {
            commentary: { used: 12, limit: 2000, remaining: 1988 },
          },
        }),
      },
    });

    const res = await request(app).get('/api/status');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      status: 'ok',
      mode: 'cluster',
      instanceId: 'api-1',
      wsClients: { demo: 4, total: 5, scope: 'instance' },
      match: {
        id: 'demo',
        cycle: 3,
        lastSeq: 45,
        innings: 1,
        status: 'live',
        ballIntervalRangeMs: { minMs: 8000, maxMs: 15000 },
      },
      ai: {
        enabled: true,
        providersConfigured: { gemini: true, groq: true },
      },
      cricketData: {
        enabled: true,
        hitsToday: 70,
        hitsLimit: 100,
      },
    });
    expect(typeof res.body.serverTs).toBe('number');
    expect(res.body.cricketData.cacheAgeSec).toBeGreaterThanOrEqual(115);

    const rawText = JSON.stringify(res.body);
    for (const secret of [
      'TEST_GEMINI_SECRET_999',
      'TEST_GROQ_SECRET_555',
      'TEST_MONGO_PASS_888',
      'TEST_JWT_SECRET_777',
      'TEST_REDIS_PASS_666',
      'TEST_CRICKET_KEY_444',
    ]) {
      expect(rawText).not.toContain(secret);
    }

    for (const forbidden of [
      'passwordHash',
      'email',
      'apiKey',
      'mongodbUri',
      'redisUrl',
      'GEMINI_API_KEY',
      'GROQ_API_KEY',
      'JWT_SECRET',
    ]) {
      expect(rawText).not.toContain(`"${forbidden}"`);
    }

    // Must never trigger any external HTTP request (0 CricketData quota hits!)
    expect(fetchSpy).not.toHaveBeenCalled();

    // Second call inside 2s hits in-memory cache (Match.findById called only once!)
    const res2 = await request(app).get('/api/status');
    expect(res2.status).toBe(200);
    expect(findMatchSpy).toHaveBeenCalledTimes(1);

    fetchSpy.mockRestore();
    findMatchSpy.mockRestore();
  });
});
