import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { MongoMemoryServer } from 'mongodb-memory-server';
import mongoose from 'mongoose';
import request from 'supertest';
import * as webPush from 'web-push';
import { createApp } from '../src/app.js';
import { Ball } from '../src/models/Ball.js';
import { PushSubscription } from '../src/models/PushSubscription.js';
import { createPushService } from '../src/push/pushService.js';
import { createSlidingWindowStore } from '../src/middleware/rateLimit.js';

const TEST_JWT_SECRET = 'push-test-jwt-secret-key-32-chars-minimum!!!!';
const VAPID = webPush.generateVAPIDKeys();
const VALID_ENV = {
  VAPID_PUBLIC_KEY: VAPID.publicKey,
  VAPID_PRIVATE_KEY: VAPID.privateKey,
  VAPID_SUBJECT: 'mailto:admin@example.com',
};

function makeWebPushMock(impl = async () => ({ statusCode: 201 })) {
  return {
    setVapidDetails: vi.fn(),
    sendNotification: vi.fn(impl),
  };
}

function validSub(endpoint, prefs) {
  return {
    endpoint,
    keys: { p256dh: 'B'.repeat(87), auth: 'A'.repeat(22) },
    ...(prefs ? { prefs } : {}),
  };
}

describe('Push alerts REST routes & SSRF protection', () => {
  let mongod;
  let app;
  let pushService;
  let tokenA;
  let tokenB;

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
    pushService = createPushService({
      env: VALID_ENV,
      webPushImpl: makeWebPushMock(),
    });
    app = createApp({
      jwtSecret: TEST_JWT_SECRET,
      pushService,
      pushRateLimitStore: createSlidingWindowStore(),
    });

    const a = await request(app)
      .post('/api/auth/signup')
      .send({ name: 'Fan A', email: 'a@example.com', password: 'Password123!' });
    const b = await request(app)
      .post('/api/auth/signup')
      .send({ name: 'Fan B', email: 'b@example.com', password: 'Password123!' });
    tokenA = a.body.token;
    tokenB = b.body.token;
  });

  it('serves GET /api/push/public-key and gracefully disables when keys missing/invalid', async () => {
    const ok = await request(app).get('/api/push/public-key');
    expect(ok.status).toBe(200);
    expect(ok.body).toEqual({ enabled: true, publicKey: VAPID.publicKey });

    const disabledSvc = createPushService({ env: {}, webPushImpl: makeWebPushMock() });
    expect(disabledSvc.getPublicKeyInfo()).toEqual({ enabled: false, publicKey: null });

    const badSubjectSvc = createPushService({
      env: { ...VALID_ENV, VAPID_SUBJECT: 'ftp://bad.example' },
      webPushImpl: makeWebPushMock(),
    });
    expect(badSubjectSvc.isEnabled()).toBe(false);
  });

  it('enforces 401 auth and rejects SSRF endpoints (http, localhost, 169.254.169.254, evil.com)', async () => {
    const noAuthSub = await request(app)
      .post('/api/push/subscribe')
      .send(validSub('https://fcm.googleapis.com/fcm/send/1'));
    expect(noAuthSub.status).toBe(401);

    const noAuthUnsub = await request(app)
      .delete('/api/push/unsubscribe')
      .send({ endpoint: 'https://fcm.googleapis.com/fcm/send/1' });
    expect(noAuthUnsub.status).toBe(401);

    const badEndpoints = [
      'http://fcm.googleapis.com/fcm/send/insecure',
      'https://localhost/push',
      'https://169.254.169.254/latest/meta-data',
      'https://evil.com/push/123',
      'https://fcm.googleapis.com.evil.com/send/1',
    ];

    for (const ep of badEndpoints) {
      const res = await request(app)
        .post('/api/push/subscribe')
        .set('Authorization', `Bearer ${tokenA}`)
        .send(validSub(ep));
      expect(res.status).toBe(400);
    }
  });

  it('caps subscriptions at 5 per user and blocks cross-user unsubscribe', async () => {
    for (let i = 1; i <= 5; i += 1) {
      const res = await request(app)
        .post('/api/push/subscribe')
        .set('Authorization', `Bearer ${tokenA}`)
        .send(validSub(`https://fcm.googleapis.com/fcm/send/dev-${i}`));
      expect(res.status).toBe(201);
      expect(res.body).toEqual({ subscribed: true });
    }

    // 6th new endpoint rejected with 409
    const sixth = await request(app)
      .post('/api/push/subscribe')
      .set('Authorization', `Bearer ${tokenA}`)
      .send(validSub('https://web.push.apple.com/dev-6'));
    expect(sixth.status).toBe(409);

    // Re-subscribing an existing endpoint still succeeds (upsert)
    const refresh = await request(app)
      .post('/api/push/subscribe')
      .set('Authorization', `Bearer ${tokenA}`)
      .send(validSub('https://fcm.googleapis.com/fcm/send/dev-1', { wickets: false }));
    expect(refresh.status).toBe(201);

    // Cross-user unsubscribe MUST NOT delete Fan A's subscription
    const crossUnsub = await request(app)
      .delete('/api/push/unsubscribe')
      .set('Authorization', `Bearer ${tokenB}`)
      .send({ endpoint: 'https://fcm.googleapis.com/fcm/send/dev-1' });
    expect(crossUnsub.status).toBe(200);
    const stillExists = await PushSubscription.exists({
      endpoint: 'https://fcm.googleapis.com/fcm/send/dev-1',
    });
    expect(stillExists).not.toBeNull();

    // Owner unsubscribe deletes cleanly
    const ownerUnsub = await request(app)
      .delete('/api/push/unsubscribe')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ endpoint: 'https://fcm.googleapis.com/fcm/send/dev-1' });
    expect(ownerUnsub.status).toBe(200);
    const deleted = await PushSubscription.exists({
      endpoint: 'https://fcm.googleapis.com/fcm/send/dev-1',
    });
    expect(deleted).toBeNull();
  });
});

describe('PushService milestone math, cooldown, dedupe, prefs, reset, and 410 cleanup', () => {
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
  });

  it('tracks 50/100 crossings ignoring wides/byes, enforces 10s cooldown (inningsEnd exempt), filters prefs, clears sentKeys on cycle reset, and deletes 410 subs', async () => {
    let now = 1_000_000;
    const mockWp = makeWebPushMock(async (sub) => {
      if (sub.endpoint.includes('stale-410')) {
        const err = new Error('Gone');
        err.statusCode = 410;
        throw err;
      }
      return { statusCode: 201 };
    });

    const userId = new mongoose.Types.ObjectId();
    await PushSubscription.insertMany([
      {
        userId,
        endpoint: 'https://fcm.googleapis.com/fcm/send/wickets-only',
        keys: { p256dh: 'P1', auth: 'A1' },
        prefs: { wickets: true, milestones: false, inningsEnd: false },
      },
      {
        userId,
        endpoint: 'https://updates.push.services.mozilla.com/milestones-and-end',
        keys: { p256dh: 'P2', auth: 'A2' },
        prefs: { wickets: false, milestones: true, inningsEnd: true },
      },
      {
        userId,
        endpoint: 'https://wns2-bl2p.notify.windows.com/stale-410',
        keys: { p256dh: 'P3', auth: 'A3' },
        prefs: { wickets: true, milestones: true, inningsEnd: true },
      },
    ]);

    const svc = createPushService({
      env: VALID_ENV,
      webPushImpl: mockWp,
      clockFn: () => now,
      cooldownMs: 10_000,
      SubscriptionModel: PushSubscription,
      BallModel: Ball,
    });

    // Bring A. Rao to 48 runs
    await svc.handleBall({
      matchId: 'demo',
      cycle: 1,
      innings: 1,
      seq: 1,
      batter: 'A. Rao',
      batRuns: 48,
      wicket: null,
    });
    expect(mockWp.sendNotification).not.toHaveBeenCalled();

    // Wide (batRuns: 0, runs: 2) must NOT false-trigger 50!
    await svc.handleBall({
      matchId: 'demo',
      cycle: 1,
      innings: 1,
      seq: 2,
      batter: 'A. Rao',
      batRuns: 0,
      extraType: 'wide',
      runs: 2,
      wicket: null,
    });
    expect(mockWp.sendNotification).not.toHaveBeenCalled();

    // Boundary (batRuns: 4) crosses 50 -> sends ONLY to milestones opted-in (2 subs, 1 is 410 -> auto-deleted!)
    await svc.handleBall({
      matchId: 'demo',
      cycle: 1,
      innings: 1,
      seq: 3,
      batter: 'A. Rao',
      batRuns: 4,
      wicket: null,
    });
    expect(mockWp.sendNotification).toHaveBeenCalledTimes(2);
    expect(
      await PushSubscription.exists({ endpoint: 'https://wns2-bl2p.notify.windows.com/stale-410' })
    ).toBeNull();

    // Wicket 5s later is throttled by 10s cooldown
    now += 5_000;
    const throttled = await svc.handleBall({
      matchId: 'demo',
      cycle: 1,
      innings: 1,
      seq: 4,
      batter: 'A. Rao',
      batRuns: 0,
      wicket: { kind: 'bowled', playerOut: 'A. Rao' },
      score: { runs: 54, wickets: 1 },
    });
    expect(throttled[0]).toEqual({ sent: false, reason: 'cooldown' });

    // inningsEnd right inside the 10s cooldown IS EXEMPT and sends to inningsEnd sub only!
    mockWp.sendNotification.mockClear();
    const innEnd = await svc.handleInningsEnd({ matchId: 'demo', cycle: 1, innings: 1 });
    expect(innEnd).toEqual({ sent: true, delivered: 1 });
    expect(mockWp.sendNotification).toHaveBeenCalledTimes(1);
    expect(mockWp.sendNotification.mock.calls[0][0].endpoint).toContain('milestones-and-end');

    // Wicket after 10s cooldown sends ONLY to wickets-only sub
    now += 10_000;
    mockWp.sendNotification.mockClear();
    await svc.handleBall({
      matchId: 'demo',
      cycle: 1,
      innings: 1,
      seq: 5,
      batter: 'B. Patel',
      batRuns: 0,
      wicket: { kind: 'caught', playerOut: 'B. Patel' },
      score: { runs: 55, wickets: 2 },
    });
    expect(mockWp.sendNotification).toHaveBeenCalledTimes(1);
    expect(mockWp.sendNotification.mock.calls[0][0].endpoint).toContain('wickets-only');

    // Duplicate seq wicket is deduped
    now += 15_000;
    const dup = await svc.handleBall({
      matchId: 'demo',
      cycle: 1,
      innings: 1,
      seq: 5,
      batter: 'B. Patel',
      batRuns: 0,
      wicket: { kind: 'caught', playerOut: 'B. Patel' },
      score: { runs: 55, wickets: 2 },
    });
    expect(dup[0]).toEqual({ sent: false, reason: 'duplicate' });

    // Cycle rollover clears sentKeys cleanly (zero memory leak)
    expect(svc.sentKeysCount('demo')).toBeGreaterThan(0);
    svc.resetCycle('demo');
    expect(svc.sentKeysCount('demo')).toBe(0);
  });
});
