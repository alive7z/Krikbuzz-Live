import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcrypt';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  getSpeechRecognitionCtor,
  mapSpeechError,
  normalizeTranscript,
} from '../../../client/src/utils/voiceAsk.js';
import {
  formatVoiceLine,
  getBallCommentaryText,
  isVoiceCommentarySupported,
} from '../../../client/src/utils/voiceCommentary.js';
import { createApp } from '../../src/app.js';
import { PushSubscription } from '../../src/models/PushSubscription.js';
import { User } from '../../src/models/User.js';
import { createSlidingWindowStore } from '../../src/middleware/rateLimit.js';
import { createPushService } from '../../src/push/pushService.js';
import { startInMemoryMongo, stopInMemoryMongo } from '../helpers/mongo.js';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const JWT_SECRET = 'spec-bonus-jwt-secret-key-at-least-32-chars!';

describe('Bonus Spec: Voice Ask/Commentary, Service Worker & Web Push', () => {
  describe('Voice Ask & Voice Commentary helpers (17 cases)', () => {
    test.each([
      ['missing window', undefined, null],
      ['insecure context false', { isSecureContext: false, SpeechRecognition: function S() {} }, null],
      ['standard SpeechRecognition', { isSecureContext: true, SpeechRecognition: function S() {} }, 'S'],
      ['webkit prefix', { isSecureContext: true, webkitSpeechRecognition: function W() {} }, 'W'],
      ['no API present', { isSecureContext: true }, null],
    ])('getSpeechRecognitionCtor(%s)', (_label, win, expectedName) => {
      const ctor = getSpeechRecognitionCtor(win);
      if (expectedName === null) expect(ctor).toBeNull();
      else expect(ctor.name).toBe(expectedName);
    });

    test.each([
      ['null input', null, ''],
      ['undefined input', undefined, ''],
      ['collapses whitespace', '  what   is   the score?  ', 'what is the score?'],
      ['truncates at maxLen', 'a '.repeat(250), 300],
    ])('normalizeTranscript(%s)', (_label, raw, expected) => {
      const out = normalizeTranscript(raw);
      if (typeof expected === 'number') expect(out.length).toBeLessThanOrEqual(expected);
      else expect(out).toBe(expected);
    });

    test.each([
      ['not-allowed', /denied/i],
      ['service-not-allowed', /denied/i],
      ['no-speech', /catch/i],
      ['audio-capture', /microphone/i],
      ['network', /unavailable/i],
      ['unknown-code', /could not finish/i],
    ])('mapSpeechError(%s)', (code, re) => {
      expect(mapSpeechError(code)).toMatch(re);
    });

    test('mapSpeechError(aborted) returns null', () => {
      expect(mapSpeechError('aborted')).toBeNull();
    });

    test('voice commentary truncates cleanly, picks Hinglish/EN, and checks Audio support', () => {
      expect(formatVoiceLine('Four runs! '.repeat(30)).length).toBeLessThanOrEqual(179);
      expect(getBallCommentaryText({ commentary: 'Four!', commentaryHinglish: 'Chauka!' }, 'hi')).toBe('Chauka!');
      expect(isVoiceCommentarySupported({})).toBe(false);
    });
  });

  describe('Service worker never caches /api, /ws or POST requests (10 cases)', () => {
    const swSrc = fs.readFileSync(path.join(ROOT_DIR, 'client/src/sw.js'), 'utf8');
    const viteCfg = fs.readFileSync(path.join(ROOT_DIR, 'client/vite.config.js'), 'utf8');
    const appSrc = fs.readFileSync(path.join(ROOT_DIR, 'server/src/app.js'), 'utf8');

    test.each([
      ['denylists /api/ from navigation fallback', swSrc, /\/\^\\\/api\\\//],
      ['denylists /ws from navigation fallback', swSrc, /\/\^\\\/ws/],
      ['does NOT use NetworkFirst runtime cache', swSrc, /^(?!.*NetworkFirst)/s],
      ['does NOT use CacheFirst runtime cache', swSrc, /^(?!.*CacheFirst)/s],
      ['does NOT use StaleWhileRevalidate', swSrc, /^(?!.*StaleWhileRevalidate)/s],
      ['does NOT define krikbuzz-scorecard cache', swSrc, /^(?!.*krikbuzz-scorecard)/s],
      ['handles SKIP_WAITING toast upgrade', swSrc, /SKIP_WAITING/],
      ['handles push and notificationclick events', swSrc, /addEventListener\('push'[\s\S]*addEventListener\('notificationclick'/],
      ['vite config uses injectManifest without runtimeCaching', viteCfg, /^(?=.*injectManifest)(?!.*runtimeCaching)/s],
      ['server sends no-cache headers for sw.js and CSP directives', appSrc, /worker-src[\s\S]*no-cache, no-store, must-revalidate/],
    ])('%s', (_label, src, re) => {
      expect(re.test(src)).toBe(true);
    });
  });

  describe('Push subscription SSRF protection, validation & device cap (27 cases)', () => {
    let mongoServer;
    let app;
    let userA;
    let userB;
    let tokenA;
    let tokenB;
    let pushStore;
    let pushNowMs = 1_000_000;

    beforeAll(async () => {
      mongoServer = await startInMemoryMongo();
      await PushSubscription.init();
      const hash = await bcrypt.hash('password123', 4);
      userA = await User.create({ email: 'pusha@example.com', name: 'Push A', passwordHash: hash, role: 'fan' });
      userB = await User.create({ email: 'pushb@example.com', name: 'Push B', passwordHash: hash, role: 'fan' });
      tokenA = jwt.sign({ id: userA._id.toString(), role: 'fan' }, JWT_SECRET, { expiresIn: '1h' });
      tokenB = jwt.sign({ id: userB._id.toString(), role: 'fan' }, JWT_SECRET, { expiresIn: '1h' });
      pushStore = createSlidingWindowStore({ now: () => pushNowMs, sweepIntervalMs: 60_000 });
      app = createApp({
        jwtSecret: JWT_SECRET,
        pushRateLimitStore: pushStore,
        pushService: { getPublicKeyInfo: () => ({ enabled: true, publicKey: 'PUB_KEY' }) },
      });
    });

    afterAll(async () => {
      pushStore?.destroy();
      await stopInMemoryMongo(mongoServer);
    });

    beforeEach(async () => {
      pushNowMs += 61_000;
      await PushSubscription.deleteMany({});
    });

    const validKeys = { p256dh: 'p'.repeat(24), auth: 'a'.repeat(16) };

    test.each([
      ['fcm.googleapis.com', 'https://fcm.googleapis.com/fcm/send/abc', 201],
      ['web.push.apple.com', 'https://web.push.apple.com/token123', 201],
      ['mozilla push subdomain', 'https://updates.push.services.mozilla.com/wpush/v2/abc', 201],
      ['windows notify subdomain', 'https://wns2-bl2p.notify.windows.com/w/abc', 201],
    ])('allows valid host %s -> %i', async (_label, endpoint, status) => {
      const res = await request(app)
        .post('/api/push/subscribe')
        .set('Authorization', `Bearer ${tokenA}`)
        .send({ endpoint, keys: validKeys });
      expect(res.status).toBe(status);
    });

    test.each([
      ['http instead of https', 'http://fcm.googleapis.com/fcm/send/abc'],
      ['localhost http', 'http://localhost:3000/hook'],
      ['localhost https', 'https://localhost/hook'],
      ['127.0.0.1 loopback', 'https://127.0.0.1/hook'],
      ['AWS metadata IP', 'https://169.254.169.254/latest/meta-data'],
      ['private 10.x IP', 'https://10.0.0.1/hook'],
      ['arbitrary evil host', 'https://evil.com/push'],
      ['spoofed fcm suffix', 'https://fcm.googleapis.com.evil.com/send'],
      ['spoofed mozilla suffix', 'https://updates.push.services.mozilla.com.evil.com/push'],
      ['spoofed windows suffix', 'https://wns.notify.windows.com.evil.com/push'],
      ['ftp scheme', 'ftp://fcm.googleapis.com/send'],
      ['javascript scheme', 'javascript:alert(1)'],
      ['empty endpoint', ''],
      ['malformed URL', 'not-a-url'],
    ])('blocks SSRF/invalid endpoint (%s) -> 400', async (_label, endpoint) => {
      const res = await request(app)
        .post('/api/push/subscribe')
        .set('Authorization', `Bearer ${tokenA}`)
        .send({ endpoint, keys: validKeys });
      expect(res.status).toBe(400);
    });

    test.each([
      ['oversized p256dh', { endpoint: 'https://fcm.googleapis.com/fcm/send/k1', keys: { p256dh: 'p'.repeat(201), auth: 'a'.repeat(16) } }],
      ['oversized auth', { endpoint: 'https://fcm.googleapis.com/fcm/send/k2', keys: { p256dh: 'p'.repeat(24), auth: 'a'.repeat(101) } }],
      ['missing keys', { endpoint: 'https://fcm.googleapis.com/fcm/send/k3' }],
    ])('rejects invalid key payload (%s) -> 400', async (_label, body) => {
      const res = await request(app)
        .post('/api/push/subscribe')
        .set('Authorization', `Bearer ${tokenA}`)
        .send(body);
      expect(res.status).toBe(400);
    });

    test('rejects unauthenticated subscribe with 401', async () => {
      const res = await request(app)
        .post('/api/push/subscribe')
        .send({ endpoint: 'https://fcm.googleapis.com/fcm/send/noauth', keys: validKeys });
      expect(res.status).toBe(401);
    });

    test('enforces max 5 subscriptions per user (6th -> 409)', async () => {
      for (let i = 1; i <= 5; i += 1) {
        const res = await request(app)
          .post('/api/push/subscribe')
          .set('Authorization', `Bearer ${tokenB}`)
          .send({ endpoint: `https://fcm.googleapis.com/fcm/send/dev-${i}`, keys: validKeys });
        expect(res.status).toBe(201);
      }
      const sixth = await request(app)
        .post('/api/push/subscribe')
        .set('Authorization', `Bearer ${tokenB}`)
        .send({ endpoint: 'https://fcm.googleapis.com/fcm/send/dev-6', keys: validKeys });
      expect(sixth.status).toBe(409);
    });

    test('blocks cross-user unsubscribe from deleting another user subscription', async () => {
      const endpoint = 'https://fcm.googleapis.com/fcm/send/owner-only';
      await request(app)
        .post('/api/push/subscribe')
        .set('Authorization', `Bearer ${tokenA}`)
        .send({ endpoint, keys: validKeys });

      await request(app)
        .delete('/api/push/unsubscribe')
        .set('Authorization', `Bearer ${tokenB}`)
        .send({ endpoint });

      const stillThere = await PushSubscription.findOne({ endpoint }).lean();
      expect(stillThere).not.toBeNull();
    });

    test('getPublicKeyInfo returns enabled=false when unconfigured', async () => {
      const app2 = createApp({ jwtSecret: JWT_SECRET });
      const res = await request(app2).get('/api/push/public-key');
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ enabled: false, publicKey: null });
    });

    test('unsubscribe deletes owner subscription cleanly', async () => {
      const endpoint = 'https://fcm.googleapis.com/fcm/send/delete-me';
      await request(app)
        .post('/api/push/subscribe')
        .set('Authorization', `Bearer ${tokenA}`)
        .send({ endpoint, keys: validKeys });
      const del = await request(app)
        .delete('/api/push/unsubscribe')
        .set('Authorization', `Bearer ${tokenA}`)
        .send({ endpoint });
      expect(del.status).toBe(200);
      expect(await PushSubscription.findOne({ endpoint }).lean()).toBeNull();
    });

    test('rate limits subscribe at 10 requests per minute per user (11th -> 429)', async () => {
      for (let i = 0; i < 10; i += 1) {
        const res = await request(app)
          .post('/api/push/subscribe')
          .set('Authorization', `Bearer ${tokenA}`)
          .send({ endpoint: 'https://fcm.googleapis.com/fcm/send/rl-same', keys: validKeys });
        expect(res.status).toBe(201);
      }
      const blocked = await request(app)
        .post('/api/push/subscribe')
        .set('Authorization', `Bearer ${tokenA}`)
        .send({ endpoint: 'https://fcm.googleapis.com/fcm/send/rl-same', keys: validKeys });
      expect(blocked.status).toBe(429);
      expect(blocked.headers['retry-after']).toBeDefined();
    });
  });

  describe('Push service delivery, milestones, cooldown & 410 cleanup (8 cases)', () => {
    const validEnv = {
      VAPID_PUBLIC_KEY: 'B' + 'A'.repeat(86),
      VAPID_PRIVATE_KEY: 'A'.repeat(43),
      VAPID_SUBJECT: 'mailto:test@example.com',
    };

    function makeSubscriptionModel(subs, deleteOne = vi.fn(async () => ({ deletedCount: 1 }))) {
      return {
        find: vi.fn(() => ({ lean: async () => subs })),
        deleteOne,
      };
    }

    function makeBallModel(priorBalls = []) {
      return {
        find: vi.fn(() => ({
          select: () => ({ lean: async () => priorBalls }),
        })),
      };
    }

    test('disables gracefully when VAPID keys are missing', () => {
      const svc = createPushService({ env: {} });
      expect(svc.getPublicKeyInfo()).toEqual({ enabled: false, publicKey: null });
    });

    test('disables gracefully when VAPID_SUBJECT is invalid scheme', () => {
      const svc = createPushService({
        env: { ...validEnv, VAPID_SUBJECT: 'http://insecure.example.com' },
      });
      expect(svc.getPublicKeyInfo().enabled).toBe(false);
    });

    test('ignores wides/byes so extras never false-trigger 50 milestone', async () => {
      const sendNotification = vi.fn(async () => ({}));
      const nowMs = 1_000_000;
      const svc = createPushService({
        env: validEnv,
        webPushImpl: { setVapidDetails: vi.fn(), sendNotification },
        SubscriptionModel: makeSubscriptionModel([{ _id: '1', endpoint: 'https://fcm.googleapis.com/x', keys: { p256dh: 'p', auth: 'a' } }]),
        BallModel: makeBallModel(),
        clockFn: () => nowMs,
      });

      await svc.handleBall({
        matchId: 'demo', cycle: 1, innings: 1, seq: 1, batter: 'A. Mehta',
        batRuns: 49, runs: 49, extraType: null, wicket: null,
        score: { runs: 49, wickets: 0, overs: '3.0' },
      });
      expect(sendNotification).toHaveBeenCalledTimes(0);

      await svc.handleBall({
        matchId: 'demo', cycle: 1, innings: 1, seq: 2, batter: 'A. Mehta',
        batRuns: 0, runs: 1, extraType: 'wide', wicket: null,
        score: { runs: 50, wickets: 0, overs: '3.0' },
      });
      expect(sendNotification).toHaveBeenCalledTimes(0);
    });

    test('triggers 50 milestone once and dedupes repeat notifications', async () => {
      const sendNotification = vi.fn(async () => ({}));
      const svc = createPushService({
        env: validEnv,
        webPushImpl: { setVapidDetails: vi.fn(), sendNotification },
        SubscriptionModel: makeSubscriptionModel([{ _id: '1', endpoint: 'https://fcm.googleapis.com/x', keys: { p256dh: 'p', auth: 'a' } }]),
        BallModel: makeBallModel(),
        clockFn: () => 1_000_000,
      });

      await svc.handleBall({ matchId: 'demo', cycle: 1, innings: 1, seq: 1, batter: 'A. Mehta', batRuns: 50, runs: 50, wicket: null, score: { runs: 50, wickets: 0, overs: '4.0' } });
      await svc.handleBall({ matchId: 'demo', cycle: 1, innings: 1, seq: 2, batter: 'A. Mehta', batRuns: 2, runs: 2, wicket: null, score: { runs: 52, wickets: 0, overs: '4.1' } });
      expect(sendNotification).toHaveBeenCalledTimes(1);
    });

    test('enforces 10s cooldown on back-to-back wickets', async () => {
      const sendNotification = vi.fn(async () => ({}));
      let nowMs = 1_000_000;
      const svc = createPushService({
        env: validEnv,
        webPushImpl: { setVapidDetails: vi.fn(), sendNotification },
        SubscriptionModel: makeSubscriptionModel([{ _id: '1', endpoint: 'https://fcm.googleapis.com/x', keys: { p256dh: 'p', auth: 'a' } }]),
        BallModel: makeBallModel(),
        clockFn: () => nowMs,
      });

      await svc.handleBall({ matchId: 'demo', cycle: 1, innings: 1, seq: 1, batter: 'A. Mehta', batRuns: 0, runs: 0, wicket: { kind: 'bowled', playerOut: 'A. Mehta' }, score: { runs: 10, wickets: 1, overs: '1.1' } });
      nowMs += 4_000;
      await svc.handleBall({ matchId: 'demo', cycle: 1, innings: 1, seq: 2, batter: 'R. Deshpande', batRuns: 0, runs: 0, wicket: { kind: 'caught', playerOut: 'R. Deshpande' }, score: { runs: 10, wickets: 2, overs: '1.2' } });
      expect(sendNotification).toHaveBeenCalledTimes(1);
    });

    test('inningsEnd is exempt from the 10s cooldown', async () => {
      const sendNotification = vi.fn(async () => ({}));
      let nowMs = 1_000_000;
      const svc = createPushService({
        env: validEnv,
        webPushImpl: { setVapidDetails: vi.fn(), sendNotification },
        SubscriptionModel: makeSubscriptionModel([{ _id: '1', endpoint: 'https://fcm.googleapis.com/x', keys: { p256dh: 'p', auth: 'a' } }]),
        BallModel: makeBallModel(),
        clockFn: () => nowMs,
      });

      await svc.handleBall({ matchId: 'demo', cycle: 1, innings: 1, seq: 1, batter: 'A. Mehta', batRuns: 0, runs: 0, wicket: { kind: 'bowled', playerOut: 'A. Mehta' }, score: { runs: 100, wickets: 10, overs: '18.2' } });
      nowMs += 1_000;
      await svc.handleInningsEnd({ matchId: 'demo', cycle: 1, innings: 1 });
      expect(sendNotification).toHaveBeenCalledTimes(2);
    });

    test('auto-deletes stale subscriptions on HTTP 410 Gone', async () => {
      const deleteOne = vi.fn(async () => ({ deletedCount: 1 }));
      const sendNotification = vi.fn(async () => {
        const err = new Error('Gone');
        err.statusCode = 410;
        throw err;
      });
      const svc = createPushService({
        env: validEnv,
        webPushImpl: { setVapidDetails: vi.fn(), sendNotification },
        SubscriptionModel: makeSubscriptionModel([{ _id: 'stale-1', endpoint: 'https://fcm.googleapis.com/stale', keys: { p256dh: 'p', auth: 'a' } }], deleteOne),
        BallModel: makeBallModel(),
        clockFn: () => 1_000_000,
      });

      await svc.handleBall({ matchId: 'demo', cycle: 1, innings: 1, seq: 1, batter: 'A. Mehta', batRuns: 0, runs: 0, wicket: { kind: 'lbw', playerOut: 'A. Mehta' }, score: { runs: 5, wickets: 1, overs: '0.3' } });
      expect(deleteOne).toHaveBeenCalledWith({ _id: 'stale-1' });
    });

    test('resetCycle clears dedupe so next cycle fires 50 milestone again', async () => {
      const sendNotification = vi.fn(async () => ({}));
      let nowMs = 1_000_000;
      const svc = createPushService({
        env: validEnv,
        webPushImpl: { setVapidDetails: vi.fn(), sendNotification },
        SubscriptionModel: makeSubscriptionModel([{ _id: '1', endpoint: 'https://fcm.googleapis.com/x', keys: { p256dh: 'p', auth: 'a' } }]),
        BallModel: makeBallModel(),
        clockFn: () => nowMs,
      });

      await svc.handleBall({ matchId: 'demo', cycle: 1, innings: 1, seq: 1, batter: 'A. Mehta', batRuns: 50, runs: 50, wicket: null, score: { runs: 50, wickets: 0, overs: '4.0' } });
      svc.resetCycle('demo');
      nowMs += 20_000;
      await svc.handleBall({ matchId: 'demo', cycle: 2, innings: 1, seq: 2, batter: 'A. Mehta', batRuns: 50, runs: 50, wicket: null, score: { runs: 50, wickets: 0, overs: '4.0' } });
      expect(sendNotification).toHaveBeenCalledTimes(2);
    });
  });
});
