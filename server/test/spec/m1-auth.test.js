import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcrypt';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { createApp } from '../../src/app.js';
import { Match } from '../../src/models/Match.js';
import { User } from '../../src/models/User.js';
import { createSlidingWindowStore } from '../../src/middleware/rateLimit.js';
import { createReactionBatcher } from '../../src/realtime/reactions.js';
import { DEMO_MATCH_SEED } from '../../src/scripts/seedMatch.js';
import { startInMemoryMongo, stopInMemoryMongo } from '../helpers/mongo.js';

const JWT_SECRET = 'spec-m1-jwt-secret-key-at-least-32-chars!!';
const WRONG_SECRET = 'spec-m1-wrong-secret-key-at-least-32-chars';

function b64url(obj) {
  return Buffer.from(JSON.stringify(obj)).toString('base64url');
}

function makeAlgNoneToken(alg, payload) {
  return `${b64url({ alg, typ: 'JWT' })}.${b64url(payload)}.`;
}

function makeTamperedRoleToken(validToken) {
  const [header, payload, sig] = validToken.split('.');
  const decoded = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  decoded.role = 'admin';
  return `${header}.${b64url(decoded)}.${sig}`;
}

function makeTamperedSigToken(validToken) {
  const last = validToken.at(-1);
  const replacement = last === 'A' ? 'B' : 'A';
  return `${validToken.slice(0, -1)}${replacement}`;
}

describe('M1 Spec: Auth, Roles & Access Matrix', () => {
  let mongoServer;
  let app;
  let fanUser;
  let adminUser;
  let fanToken;
  let adminToken;
  let reactionBatcher;
  let chatStore;
  let askStore;
  let reactionStore;
  let pushStore;
  let ttsStore;
  let simBowlMock;

  beforeAll(async () => {
    mongoServer = await startInMemoryMongo();
    await Match.create({ ...DEMO_MATCH_SEED, state: { innings: 1, runs: 0, wickets: 0, legalBalls: 0, status: 'live' } });

    const hash = await bcrypt.hash('password123', 4);
    fanUser = await User.create({
      email: 'm1fan@example.com',
      name: 'M1 Fan',
      passwordHash: hash,
      role: 'fan',
    });
    adminUser = await User.create({
      email: 'm1admin@example.com',
      name: 'M1 Admin',
      passwordHash: hash,
      role: 'admin',
    });

    fanToken = jwt.sign({ id: fanUser._id.toString(), role: 'fan' }, JWT_SECRET, { expiresIn: '1h' });
    adminToken = jwt.sign({ id: adminUser._id.toString(), role: 'admin' }, JWT_SECRET, { expiresIn: '1h' });

    chatStore = createSlidingWindowStore({ sweepIntervalMs: 60_000 });
    askStore = createSlidingWindowStore({ sweepIntervalMs: 60_000 });
    reactionStore = createSlidingWindowStore({ sweepIntervalMs: 60_000 });
    pushStore = createSlidingWindowStore({ sweepIntervalMs: 60_000 });
    ttsStore = createSlidingWindowStore({ sweepIntervalMs: 60_000 });
    reactionBatcher = createReactionBatcher({ flushMs: 60_000, onFlush: () => {} });

    simBowlMock = vi.fn(async () => ({
      type: 'ball',
      seq: 1,
      over: 1,
      ball: 1,
      runs: 0,
      batRuns: 0,
      extraRuns: 0,
      extraType: null,
      legal: true,
      wicket: null,
      commentary: 'Dot ball.',
    }));

    const fakeWav = Buffer.from('RIFFSPECWAV');
    const mockTtsFetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        candidates: [{ content: { parts: [{ inlineData: { mimeType: 'audio/wav', data: fakeWav.toString('base64') } }] } }],
      }),
    }));

    app = createApp({
      jwtSecret: JWT_SECRET,
      chatRateLimitStore: chatStore,
      askRateLimitStore: askStore,
      reactionRateLimitStore: reactionStore,
      pushRateLimitStore: pushStore,
      reactionBatcher,
      simulator: { matchId: 'demo', bowlOnce: simBowlMock, getSnapshot: () => ({ ballIntervalRangeMs: { minMs: 2500, maxMs: 2500 } }) },
      aiGateway: {
        callAI: vi.fn(async () => ({ ok: true, text: '{"abusive":false}', provider: 'mock' })),
        getBudgetStatus: () => ({ date: '2026-12-22', features: {} }),
      },
      pushService: { getPublicKeyInfo: () => ({ enabled: true, publicKey: 'TEST_PUBLIC_VAPID' }) },
      ttsOptions: {
        env: { AI_ENABLED: 'true', GEMINI_API_KEY: 'MOCK_KEY', AI_BUDGET_TTS: '100' },
        fetchImpl: mockTtsFetch,
        ttsRateLimitStore: ttsStore,
      },
      liveScoresOptions: { env: { CRICKETDATA_API_KEY: '' } },
    });
  });

  afterAll(async () => {
    reactionBatcher?.stop();
    chatStore?.destroy();
    askStore?.destroy();
    reactionStore?.destroy();
    pushStore?.destroy();
    ttsStore?.destroy();
    await stopInMemoryMongo(mongoServer);
  });

  describe('Signup validation matrix', () => {
    test.each([
      ['missing body', undefined, 400],
      ['empty object', {}, 400],
      ['missing email', { password: 'password123', name: 'A' }, 400],
      ['empty email', { email: '', password: 'password123', name: 'A' }, 400],
      ['whitespace email', { email: '   ', password: 'password123', name: 'A' }, 400],
      ['plain text email', { email: 'plain', password: 'password123', name: 'A' }, 400],
      ['email missing domain', { email: 'a@', password: 'password123', name: 'A' }, 400],
      ['email missing local', { email: '@b.com', password: 'password123', name: 'A' }, 400],
      ['email missing tld', { email: 'a@b', password: 'password123', name: 'A' }, 400],
      ['email with space', { email: 'a b@c.com', password: 'password123', name: 'A' }, 400],
      ['email double at', { email: 'a@@b.com', password: 'password123', name: 'A' }, 400],
      ['email trailing dot', { email: 'a@b.com.', password: 'password123', name: 'A' }, 400],
      ['non-string email', { email: 12345, password: 'password123', name: 'A' }, 400],
      ['array email', { email: ['a@b.com'], password: 'password123', name: 'A' }, 400],
      ['missing password', { email: 'p0@example.com', name: 'A' }, 400],
      ['empty password', { email: 'p1@example.com', password: '', name: 'A' }, 400],
      ['1-char password', { email: 'p2@example.com', password: 'a', name: 'A' }, 400],
      ['2-char password', { email: 'p3@example.com', password: 'ab', name: 'A' }, 400],
      ['3-char password', { email: 'p4@example.com', password: 'abc', name: 'A' }, 400],
      ['4-char password', { email: 'p5@example.com', password: 'abcd', name: 'A' }, 400],
      ['5-char password', { email: 'p6@example.com', password: 'abcde', name: 'A' }, 400],
      ['numeric password', { email: 'p7@example.com', password: 123456, name: 'A' }, 400],
      ['missing name', { email: 'n0@example.com', password: 'password123' }, 400],
      ['empty name', { email: 'n1@example.com', password: 'password123', name: '' }, 400],
      ['whitespace name', { email: 'n2@example.com', password: 'password123', name: '    ' }, 400],
      ['41-char name', { email: 'n3@example.com', password: 'password123', name: 'x'.repeat(41) }, 400],
      ['100-char name', { email: 'n4@example.com', password: 'password123', name: 'x'.repeat(100) }, 400],
      ['non-string name', { email: 'n5@example.com', password: 'password123', name: 99 }, 400],
      ['min valid 6-char password', { email: 'ok1@example.com', password: 'abcdef', name: 'Ok One' }, 201],
      ['max valid 40-char name', { email: 'ok2@example.com', password: 'password123', name: 'z'.repeat(40) }, 201],
      ['uppercase email normalized', { email: 'OK3@EXAMPLE.COM', password: 'password123', name: 'Ok Three' }, 201],
      ['trimmed name and email', { email: '  ok4@example.com  ', password: 'password123', name: '  Ok Four  ' }, 201],
    ])('signup: %s -> %i', async (_label, body, expectedStatus) => {
      const res = await request(app).post('/api/auth/signup').send(body);
      expect(res.status).toBe(expectedStatus);
      if (expectedStatus === 201) {
        expect(typeof res.body.token).toBe('string');
        expect(res.body.user.role).toBe('fan');
        expect(res.body.user.email).toBe(body.email.trim().toLowerCase());
        expect(res.body.user.name).toBe(body.name.trim());
        expect('passwordHash' in res.body.user).toBe(false);
      } else {
        expect(typeof res.body.error).toBe('string');
      }
    });
  });

  describe('Login validation matrix', () => {
    test.each([
      ['missing body', undefined, 400],
      ['empty object', {}, 400],
      ['missing email', { password: 'password123' }, 400],
      ['empty email', { email: '', password: 'password123' }, 400],
      ['malformed email', { email: 'not-an-email', password: 'password123' }, 400],
      ['non-string email', { email: 42, password: 'password123' }, 400],
      ['object email (NoSQL op)', { email: { $ne: '' }, password: 'password123' }, 400],
      ['missing password', { email: 'm1fan@example.com' }, 400],
      ['empty password', { email: 'm1fan@example.com', password: '' }, 400],
      ['non-string password', { email: 'm1fan@example.com', password: 123456 }, 400],
      ['object password (NoSQL op)', { email: 'm1fan@example.com', password: { $ne: '' } }, 400],
      ['unknown user', { email: 'ghost-login@example.com', password: 'password123' }, 401],
      ['wrong password', { email: 'm1fan@example.com', password: 'wrongpassword' }, 401],
      ['case mismatch password', { email: 'm1fan@example.com', password: 'PASSWORD123' }, 401],
      ['valid fan login', { email: 'm1fan@example.com', password: 'password123' }, 200],
      ['uppercase email fan login', { email: 'M1FAN@EXAMPLE.COM', password: 'password123' }, 200],
      ['padded email fan login', { email: '  m1fan@example.com  ', password: 'password123' }, 200],
      ['valid admin login', { email: 'm1admin@example.com', password: 'password123' }, 200],
    ])('login: %s -> %i', async (_label, body, expectedStatus) => {
      const res = await request(app).post('/api/auth/login').send(body);
      expect(res.status).toBe(expectedStatus);
      if (expectedStatus === 200) {
        expect(typeof res.body.token).toBe('string');
        expect(res.body.user.email).toBe(body.email.trim().toLowerCase());
        expect('passwordHash' in res.body.user).toBe(false);
      } else {
        expect(typeof res.body.error).toBe('string');
      }
    });
  });

  describe('Role-injection & mass-assignment variants', () => {
    const variants = [
      ['role: admin', { role: 'admin' }],
      ['role: ADMIN', { role: 'ADMIN' }],
      ['role: superadmin', { role: 'superadmin' }],
      ['role: moderator', { role: 'moderator' }],
      ['role: array admin', { role: ['admin'] }],
      ['role: mongo $ne', { role: { $ne: 'fan' } }],
      ['isAdmin: true', { isAdmin: true }],
      ['permissions array', { permissions: ['simulate', 'admin'] }],
      ['roles array', { roles: ['admin'] }],
      ['access root', { access: 'root' }],
      ['nested user.role', { user: { role: 'admin' } }],
      ['injected _id', { _id: '000000000000000000000001' }],
      ['injected passwordHash', { passwordHash: 'fakehash' }],
      ['injected createdAt', { createdAt: '1999-01-01T00:00:00.000Z' }],
      ['proto JSON key', JSON.parse('{"__proto__":{"role":"admin"}}')],
      ['constructor prototype', { constructor: { prototype: { role: 'admin' } } }],
    ];

    test.each(variants)('forces fan role on signup with %s', async (_label, extra) => {
      const email = `inject-${crypto.randomUUID().slice(0, 8)}@example.com`;
      const res = await request(app)
        .post('/api/auth/signup')
        .send({ email, name: 'Inject Test', password: 'password123', ...extra });

      expect(res.status).toBe(201);
      expect(res.body.user.role).toBe('fan');

      const stored = await User.findOne({ email }).lean();
      expect(stored.role).toBe('fan');
      expect(stored.passwordHash).not.toBe('fakehash');

      const simRes = await request(app)
        .post('/api/matches/demo/simulate')
        .set('Authorization', `Bearer ${res.body.token}`)
        .send({});
      expect(simRes.status).toBe(403);
    });
  });

  describe('Bad token parsing & signature matrix', () => {
    const tokenBuilders = [
      ['missing header', () => undefined],
      ['empty header', () => ''],
      ['bare Bearer', () => 'Bearer'],
      ['Bearer with spaces', () => 'Bearer   '],
      ['Basic scheme', () => 'Basic dXNlcjpwYXNz'],
      ['Token scheme', () => `Token ${fanToken}`],
      ['double space Bearer', () => `Bearer  ${fanToken}`],
      ['random junk', () => 'Bearer not.a.jwt'],
      ['two-part token', () => `Bearer ${b64url({ alg: 'HS256' })}.${b64url({ id: 'x', role: 'admin' })}`],
      ['four-part token', () => `Bearer ${fanToken}.extra`],
      ['invalid base64 JSON', () => 'Bearer !!!.@@@.###'],
      ['expired 1s ago', () => `Bearer ${jwt.sign({ id: fanUser._id.toString(), role: 'fan', exp: Math.floor(Date.now() / 1000) - 1 }, JWT_SECRET)}`],
      ['expired 1h ago', () => `Bearer ${jwt.sign({ id: fanUser._id.toString(), role: 'fan', exp: Math.floor(Date.now() / 1000) - 3600 }, JWT_SECRET)}`],
      ['expired 7d ago', () => `Bearer ${jwt.sign({ id: fanUser._id.toString(), role: 'fan', exp: Math.floor(Date.now() / 1000) - 86400 * 7 }, JWT_SECRET)}`],
      ['wrong secret', () => `Bearer ${jwt.sign({ id: fanUser._id.toString(), role: 'admin' }, WRONG_SECRET)}`],
      ['tampered role payload', () => `Bearer ${makeTamperedRoleToken(fanToken)}`],
      ['tampered signature char', () => `Bearer ${makeTamperedSigToken(fanToken)}`],
      ['alg: none lowercase', () => `Bearer ${makeAlgNoneToken('none', { id: adminUser._id.toString(), role: 'admin' })}`],
      ['alg: NONE uppercase', () => `Bearer ${makeAlgNoneToken('NONE', { id: adminUser._id.toString(), role: 'admin' })}`],
      ['alg: None mixed', () => `Bearer ${makeAlgNoneToken('None', { id: adminUser._id.toString(), role: 'admin' })}`],
      ['missing id claim', () => `Bearer ${jwt.sign({ role: 'admin' }, JWT_SECRET)}`],
      ['numeric id claim', () => `Bearer ${jwt.sign({ id: 123, role: 'admin' }, JWT_SECRET)}`],
      ['missing role claim', () => `Bearer ${jwt.sign({ id: adminUser._id.toString() }, JWT_SECRET)}`],
      ['array role claim', () => `Bearer ${jwt.sign({ id: adminUser._id.toString(), role: ['admin'] }, JWT_SECRET)}`],
    ];

    test.each(tokenBuilders)('GET /api/auth/me rejects %s with 401', async (_label, buildAuthHeader) => {
      const authHeader = buildAuthHeader();
      const req = request(app).get('/api/auth/me');
      if (authHeader !== undefined) {
        req.set('Authorization', authHeader);
      }
      const res = await req;
      expect(res.status).toBe(401);
    });
  });

  describe('Every endpoint x (no token, fan, admin)', () => {
    const endpoints = [
      { label: 'GET /api/health', method: 'get', path: '/api/health', expectStatus: [200, 200, 200] },
      { label: 'GET /api/status', method: 'get', path: '/api/status', expectStatus: [200, 200, 200] },
      { label: 'GET /api/live-scores', method: 'get', path: '/api/live-scores', expectStatus: [200, 200, 200] },
      { label: 'GET /api/tts/status', method: 'get', path: '/api/tts/status', expectStatus: [200, 200, 200] },
      { label: 'POST /api/tts', method: 'post', path: '/api/tts', body: { text: 'Four runs!', lang: 'en' }, expectStatus: [401, 200, 200] },
      { label: 'POST /api/auth/signup', method: 'post', path: '/api/auth/signup', body: {}, expectStatus: [400, 400, 400] },
      { label: 'POST /api/auth/login', method: 'post', path: '/api/auth/login', body: {}, expectStatus: [400, 400, 400] },
      { label: 'GET /api/auth/me', method: 'get', path: '/api/auth/me', expectStatus: [401, 200, 200] },
      { label: 'GET /api/push/public-key', method: 'get', path: '/api/push/public-key', expectStatus: [200, 200, 200] },
      {
        label: 'POST /api/push/subscribe',
        method: 'post',
        path: '/api/push/subscribe',
        body: {
          endpoint: 'https://fcm.googleapis.com/fcm/send/spec-endpoint',
          keys: { p256dh: 'p'.repeat(20), auth: 'a'.repeat(16) },
        },
        expectStatus: [401, 201, 201],
      },
      {
        label: 'DELETE /api/push/unsubscribe',
        method: 'delete',
        path: '/api/push/unsubscribe',
        body: { endpoint: 'https://fcm.googleapis.com/fcm/send/spec-endpoint' },
        expectStatus: [401, 200, 200],
      },
      { label: 'GET /api/matches', method: 'get', path: '/api/matches', expectStatus: [200, 200, 200] },
      { label: 'GET /api/matches/demo/scorecard', method: 'get', path: '/api/matches/demo/scorecard', expectStatus: [200, 200, 200] },
      { label: 'GET /api/matches/demo/analytics', method: 'get', path: '/api/matches/demo/analytics', expectStatus: [200, 200, 200] },
      { label: 'GET /api/matches/demo/balls', method: 'get', path: '/api/matches/demo/balls?since=0', expectStatus: [200, 200, 200] },
      {
        label: 'POST /api/matches/demo/predictions',
        method: 'post',
        path: '/api/matches/demo/predictions',
        body: { innings: 1, over: 1, bucket: '6-10' },
        expectStatus: [401, 201, 201],
      },
      { label: 'GET /api/matches/demo/predictions/me', method: 'get', path: '/api/matches/demo/predictions/me', expectStatus: [401, 200, 200] },
      { label: 'GET /api/matches/demo/leaderboard', method: 'get', path: '/api/matches/demo/leaderboard', expectStatus: [200, 200, 200] },
      { label: 'GET /api/matches/demo/chat', method: 'get', path: '/api/matches/demo/chat', expectStatus: [200, 200, 200] },
      { label: 'POST /api/matches/demo/chat', method: 'post', path: '/api/matches/demo/chat', body: { text: 'Great match!' }, expectStatus: [401, 201, 201] },
      { label: 'POST /api/matches/demo/ask', method: 'post', path: '/api/matches/demo/ask', body: { question: 'What is the score?' }, expectStatus: [401, 200, 200] },
      { label: 'POST /api/matches/demo/reactions', method: 'post', path: '/api/matches/demo/reactions', body: { type: 'four' }, expectStatus: [401, 202, 202] },
      { label: 'POST /api/matches/demo/simulate', method: 'post', path: '/api/matches/demo/simulate', body: {}, expectStatus: [401, 403, 201] },
    ];

    const actors = [
      ['no token', 0],
      ['fan', 1],
      ['admin', 2],
    ];

    describe.each(endpoints)('$label', (ep) => {
      test.each(actors)('as %s', async (_actor, idx) => {
        const req = request(app)[ep.method](ep.path);
        const token = idx === 1 ? fanToken : idx === 2 ? adminToken : null;
        if (token) req.set('Authorization', `Bearer ${token}`);
        if (ep.body !== undefined) req.send(ep.body);
        const res = await req;
        expect(res.status).toBe(ep.expectStatus[idx]);
        if (ep.label !== 'POST /api/tts') {
          const text = JSON.stringify(res.body);
          expect(text).not.toContain('passwordHash');
          expect(text).not.toContain(JWT_SECRET);
        }
      });
    });
  });

  describe('Protected endpoints reject every bad token class with 401', () => {
    const protectedEndpoints = [
      ['GET /api/auth/me', 'get', '/api/auth/me', undefined],
      ['POST /api/tts', 'post', '/api/tts', { text: 'Hi', lang: 'en' }],
      ['POST /api/push/subscribe', 'post', '/api/push/subscribe', { endpoint: 'https://fcm.googleapis.com/fcm/send/x', keys: { p256dh: 'p'.repeat(20), auth: 'a'.repeat(16) } }],
      ['DELETE /api/push/unsubscribe', 'delete', '/api/push/unsubscribe', { endpoint: 'https://fcm.googleapis.com/fcm/send/x' }],
      ['POST /api/matches/demo/predictions', 'post', '/api/matches/demo/predictions', { innings: 1, over: 1, bucket: '0-5' }],
      ['GET /api/matches/demo/predictions/me', 'get', '/api/matches/demo/predictions/me', undefined],
      ['POST /api/matches/demo/chat', 'post', '/api/matches/demo/chat', { text: 'Nice shot' }],
      ['POST /api/matches/demo/ask', 'post', '/api/matches/demo/ask', { question: 'Score?' }],
      ['POST /api/matches/demo/reactions', 'post', '/api/matches/demo/reactions', { type: 'six' }],
      ['POST /api/matches/demo/simulate', 'post', '/api/matches/demo/simulate', {}],
    ];

    const badTokenBuilders = [
      ['missing', () => undefined],
      ['malformed', () => 'Bearer abc'],
      ['wrong secret', () => `Bearer ${jwt.sign({ id: 'u1', role: 'admin' }, WRONG_SECRET)}`],
      ['expired', () => `Bearer ${jwt.sign({ id: 'u1', role: 'admin', exp: Math.floor(Date.now() / 1000) - 60 }, JWT_SECRET)}`],
      ['tampered role', () => `Bearer ${makeTamperedRoleToken(fanToken)}`],
      ['alg none', () => `Bearer ${makeAlgNoneToken('none', { id: 'u1', role: 'admin' })}`],
      ['non-string id', () => `Bearer ${jwt.sign({ id: 99, role: 'admin' }, JWT_SECRET)}`],
      ['missing role', () => `Bearer ${jwt.sign({ id: 'u1' }, JWT_SECRET)}`],
    ];

    describe.each(protectedEndpoints)('%s', (_label, method, path, body) => {
      test.each(badTokenBuilders)('rejects %s token -> 401', async (_tokLabel, buildAuthHeader) => {
        const authHeader = buildAuthHeader();
        const req = request(app)[method](path);
        if (authHeader !== undefined) req.set('Authorization', authHeader);
        if (body !== undefined) req.send(body);
        const res = await req;
        expect(res.status).toBe(401);
      });
    });
  });
});
