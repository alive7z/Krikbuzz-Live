import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { MongoMemoryServer } from 'mongodb-memory-server';
import mongoose from 'mongoose';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { Match } from '../src/models/Match.js';
import { createSlidingWindowStore } from '../src/middleware/rateLimit.js';
import { REACTION_KEYS, createReactionBatcher } from '../src/realtime/reactions.js';

const TEST_JWT_SECRET = 'reactions-test-jwt-secret-key-32-chars-minimum!';

describe('createReactionBatcher (fake timers unit tests)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('batches 10 taps inside 500ms into 1 flush with exact counts and clears Map key', () => {
    const flushes = [];
    const batcher = createReactionBatcher({
      flushMs: 500,
      onFlush: (matchId, payload) => flushes.push({ matchId, payload }),
    });

    // 10 taps inside one 500ms window
    batcher.add('demo', 'four');
    batcher.add('demo', 'four');
    batcher.add('demo', 'four');
    batcher.add('demo', 'six');
    batcher.add('demo', 'six');
    batcher.add('demo', 'wicket');
    batcher.add('demo', 'fire');
    batcher.add('demo', 'fire');
    batcher.add('demo', 'fire');
    batcher.add('demo', 'fire');

    expect(batcher.pendingSize()).toBe(1);
    expect(flushes).toHaveLength(0);

    vi.advanceTimersByTime(499);
    expect(flushes).toHaveLength(0);

    vi.advanceTimersByTime(1);
    expect(flushes).toHaveLength(1);
    expect(flushes[0].matchId).toBe('demo');
    expect(flushes[0].payload).toMatchObject({
      type: 'reactions',
      counts: { four: 3, six: 2, wicket: 1, fire: 4 },
      windowMs: 500,
    });
    expect(typeof flushes[0].payload.ts).toBe('number');
    // Map key MUST be deleted after flush so idle matches don't leak memory.
    expect(batcher.pendingSize()).toBe(0);

    batcher.stop();
  });

  it('emits nothing during idle windows and leaves zero active timers on stop()', () => {
    const onFlush = vi.fn();
    const batcher = createReactionBatcher({ flushMs: 500, onFlush });

    expect(REACTION_KEYS).toEqual(['four', 'six', 'wicket', 'fire']);
    expect(vi.getTimerCount()).toBe(1);

    vi.advanceTimersByTime(2500);
    expect(onFlush).not.toHaveBeenCalled();
    expect(batcher.pendingSize()).toBe(0);

    batcher.stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('rejects invalid reaction keys and empty matchId', () => {
    const batcher = createReactionBatcher({ flushMs: 500 });

    expect(() => batcher.add('demo', 'clap')).toThrow(RangeError);
    expect(() => batcher.add('demo', '')).toThrow(RangeError);
    expect(() => batcher.add('', 'four')).toThrow(RangeError);
    expect(batcher.pendingSize()).toBe(0);

    batcher.stop();
  });
});

describe('POST /api/matches/:id/reactions contract', () => {
  let mongod;
  let app;
  let batcher;
  let flushed;
  let fanToken;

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
    flushed = [];
    batcher = createReactionBatcher({
      flushMs: 60_000,
      onFlush: (matchId, payload) => flushed.push({ matchId, payload }),
    });

    await Match.create({
      _id: 'demo',
      title: 'MM vs JT',
      status: 'live',
      cycle: 1,
      lastSeq: 0,
      teams: {
        home: { name: 'Mumbai Meteors', shortName: 'MM' },
        away: { name: 'Jaipur Thunder', shortName: 'JT' },
      },
      squads: { home: ['A. Rao'], away: ['K. Singh'] },
    });

    app = createApp({
      jwtSecret: TEST_JWT_SECRET,
      reactionRateLimitStore: createSlidingWindowStore(),
      reactionBatcher: batcher,
    });

    const signup = await request(app)
      .post('/api/auth/signup')
      .send({ name: 'Fan One', email: 'fan@example.com', password: 'Password123!' });
    expect(signup.status).toBe(201);
    fanToken = signup.body.token;
  });

  afterEach(() => {
    batcher?.stop();
  });

  it('enforces 401 no token, 404 unknown/real match, 400 invalid/empty body, 202 accepted, and 429 on 13th tap in 5s', async () => {
    // 401 without token
    const noAuth = await request(app)
      .post('/api/matches/demo/reactions')
      .send({ type: 'six' });
    expect(noAuth.status).toBe(401);

    // 404 unknown match
    const unknown = await request(app)
      .post('/api/matches/missing-id/reactions')
      .set('Authorization', `Bearer ${fanToken}`)
      .send({ type: 'six' });
    expect(unknown.status).toBe(404);

    // 404 external CricketData match ID (even if a Match doc somehow existed)
    await Match.create({
      _id: 'ext-uuid-123',
      title: 'Real Match',
      status: 'live',
      cycle: 1,
      lastSeq: 0,
      source: 'cricketdata',
      teams: {
        home: { name: 'Team A', shortName: 'TA' },
        away: { name: 'Team B', shortName: 'TB' },
      },
    });
    const external = await request(app)
      .post('/api/matches/ext-uuid-123/reactions')
      .set('Authorization', `Bearer ${fanToken}`)
      .send({ type: 'four' });
    expect(external.status).toBe(404);

    // 400 invalid type
    const badType = await request(app)
      .post('/api/matches/demo/reactions')
      .set('Authorization', `Bearer ${fanToken}`)
      .send({ type: 'trophy' });
    expect(badType.status).toBe(400);

    // 400 empty body & undefined body (no Content-Type)
    const emptyBody = await request(app)
      .post('/api/matches/demo/reactions')
      .set('Authorization', `Bearer ${fanToken}`)
      .send({});
    expect(emptyBody.status).toBe(400);

    const noBody = await request(app)
      .post('/api/matches/demo/reactions')
      .set('Authorization', `Bearer ${fanToken}`);
    expect(noBody.status).toBe(400);

    // 12 valid taps return 202 { accepted: true }
    for (let i = 0; i < 12; i += 1) {
      const ok = await request(app)
        .post('/api/matches/demo/reactions')
        .set('Authorization', `Bearer ${fanToken}`)
        .send({ type: REACTION_KEYS[i % REACTION_KEYS.length] });
      expect(ok.status).toBe(202);
      expect(ok.body).toEqual({ accepted: true });
    }

    // 13th tap in 5s returns 429 with Retry-After
    const limited = await request(app)
      .post('/api/matches/demo/reactions')
      .set('Authorization', `Bearer ${fanToken}`)
      .send({ type: 'fire' });
    expect(limited.status).toBe(429);
    expect(Number(limited.headers['retry-after'])).toBeGreaterThanOrEqual(1);

    // Flushing emits the exact 12 accepted taps (3 of each key)
    batcher.flush();
    expect(flushed).toHaveLength(1);
    expect(flushed[0].matchId).toBe('demo');
    expect(flushed[0].payload.counts).toEqual({
      four: 3,
      six: 3,
      wicket: 3,
      fire: 3,
    });
    expect(batcher.pendingSize()).toBe(0);
  });
});
