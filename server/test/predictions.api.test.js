import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { Ball } from '../src/models/Ball.js';
import { Match } from '../src/models/Match.js';
import { Prediction } from '../src/models/Prediction.js';
import { User } from '../src/models/User.js';
import { seedMatch } from '../src/scripts/seedMatch.js';
import { createSimulator } from '../src/sim/simulator.js';
import { startInMemoryMongo, stopInMemoryMongo } from './helpers/mongo.js';

const TEST_JWT_SECRET = 'test-jwt-secret-for-predictions-api';

let mongoServer;
let app;
let simulator;
let fan1Token;
let fan2Token;
let fan1Id;

function normal(batRuns) {
  return { extraType: null, batRuns, runningExtras: 0, wicket: null };
}

describe('Predictions and Leaderboard REST API', () => {
  beforeAll(async () => {
    mongoServer = await startInMemoryMongo();
    await Promise.all([User.init(), Match.init(), Ball.init(), Prediction.init()]);
  });

  afterAll(async () => {
    await stopInMemoryMongo(mongoServer);
  });

  beforeEach(async () => {
    await Promise.all([
      User.deleteMany({}),
      Match.deleteMany({}),
      Ball.deleteMany({}),
      Prediction.deleteMany({}),
    ]);
    await seedMatch();

    simulator = createSimulator({ matchId: 'demo' });
    await simulator.init();
    app = createApp({ jwtSecret: TEST_JWT_SECRET, simulator });

    const s1 = await request(app).post('/api/auth/signup').send({
      email: 'fan1@example.com',
      password: 'password123',
      name: 'Fan One',
    });
    fan1Token = s1.body.token;
    fan1Id = s1.body.user.id;

    const s2 = await request(app).post('/api/auth/signup').send({
      email: 'fan2@example.com',
      password: 'password123',
      name: 'Fan Two',
    });
    fan2Token = s2.body.token;
  });

  it('sets Content-Security-Policy connect-src allowing self, ws:, and wss:', async () => {
    const res = await request(app).get('/api/health');
    const csp = res.headers['content-security-policy'] || '';
    expect(csp).toMatch(/connect-src[^;]*'self'/);
    expect(csp).toMatch(/connect-src[^;]*ws:/);
    expect(csp).toMatch(/connect-src[^;]*wss:/);
  });

  it('GET /api/matches returns nextPredictOver (1 -> 2 -> null) and never leaks overLocks', async () => {
    const before = await request(app).get('/api/matches');
    expect(before.status).toBe(200);
    expect(before.body.matches[0].lockedOver).toBeNull();
    expect(before.body.matches[0].nextPredictOver).toBe(1);
    expect('overLocks' in before.body.matches[0]).toBe(false);

    await simulator.bowlOnce(normal(1));
    const afterBall1 = await request(app).get('/api/matches');
    expect(afterBall1.body.matches[0].lockedOver).toBe(1);
    expect(afterBall1.body.matches[0].nextPredictOver).toBe(2);
    expect('overLocks' in afterBall1.body.matches[0]).toBe(false);

    await Match.updateOne({ _id: 'demo' }, { $set: { lockedOver: 20 } });
    const atOver20 = await request(app).get('/api/matches');
    expect(atOver20.body.matches[0].lockedOver).toBe(20);
    expect(atOver20.body.matches[0].nextPredictOver).toBeNull();
  });

  describe('POST /api/matches/:id/predictions', () => {
    it('returns 401 without token, 404 for unknown match, and 400 on bad input', async () => {
      const noToken = await request(app)
        .post('/api/matches/demo/predictions')
        .send({ over: 1, bucket: '6-10' });
      expect(noToken.status).toBe(401);

      const unknown = await request(app)
        .post('/api/matches/unknown/predictions')
        .set('Authorization', `Bearer ${fan1Token}`)
        .send({ over: 1, bucket: '6-10' });
      expect(unknown.status).toBe(404);

      const badPayloads = [
        undefined,
        { over: 1, bucket: '11-15' },
        { over: 1, bucket: '16+' },
        { over: 1, bucket: '99+' },
        { over: 0, bucket: '0-5' },
        { over: 21, bucket: '0-5' },
        { over: 1.5, bucket: '0-5' },
        { over: '1', bucket: '0-5' },
        { over: 1, bucket: '0-5', innings: 3 },
      ];
      for (const payload of badPayloads) {
        const res = await request(app)
          .post('/api/matches/demo/predictions')
          .set('Authorization', `Bearer ${fan1Token}`)
          .send(payload);
        expect(res.status, `payload=${JSON.stringify(payload)}`).toBe(400);
      }
    });

    it('accepts valid predictions (with and without innings), allows a second user, and rejects locked/future/wrong-innings/duplicate with 409', async () => {
      // Before ball 1, over 1 is nextPredictOver (without innings field)
      const p1 = await request(app)
        .post('/api/matches/demo/predictions')
        .set('Authorization', `Bearer ${fan1Token}`)
        .send({ over: 1, bucket: '6-10' });
      expect(p1.status).toBe(201);
      expect(p1.body).toMatchObject({
        matchId: 'demo',
        cycle: 1,
        innings: 1,
        over: 1,
        bucket: '6-10',
        points: null,
        status: 'pending',
      });
      expect('userId' in p1.body).toBe(false);
      expect('_id' in p1.body).toBe(false);

      // Second user CAN predict the same over
      const p2 = await request(app)
        .post('/api/matches/demo/predictions')
        .set('Authorization', `Bearer ${fan2Token}`)
        .send({ over: 1, bucket: '11+', innings: 1 });
      expect(p2.status).toBe(201);

      // Duplicate by same user -> 409
      const dup = await request(app)
        .post('/api/matches/demo/predictions')
        .set('Authorization', `Bearer ${fan1Token}`)
        .send({ over: 1, bucket: '0-5' });
      expect(dup.status).toBe(409);

      // Bowl ball 1 -> locks over 1, nextPredictOver becomes 2
      await simulator.bowlOnce(normal(1));

      const locked = await request(app)
        .post('/api/matches/demo/predictions')
        .set('Authorization', `Bearer ${fan2Token}`)
        .send({ over: 1, bucket: '0-5' });
      expect(locked.status).toBe(409);
      expect(locked.body.error).toMatch(/already locked/i);

      // Too far ahead (over 4 when over 2 is next)
      const tooFar = await request(app)
        .post('/api/matches/demo/predictions')
        .set('Authorization', `Bearer ${fan1Token}`)
        .send({ over: 4, bucket: '6-10' });
      expect(tooFar.status).toBe(409);
      expect(tooFar.body.error).toMatch(/Only over 2/);

      // Wrong innings
      const wrongInnings = await request(app)
        .post('/api/matches/demo/predictions')
        .set('Authorization', `Bearer ${fan1Token}`)
        .send({ over: 2, innings: 2, bucket: '6-10' });
      expect(wrongInnings.status).toBe(409);
      expect(wrongInnings.body.error).toMatch(/closed for that innings/i);
    });

    it('handles concurrent duplicate POSTs with exactly one 201 and one 409 (never 500)', async () => {
      const [a, b] = await Promise.all([
        request(app)
          .post('/api/matches/demo/predictions')
          .set('Authorization', `Bearer ${fan1Token}`)
          .send({ over: 1, bucket: '6-10' }),
        request(app)
          .post('/api/matches/demo/predictions')
          .set('Authorization', `Bearer ${fan1Token}`)
          .send({ over: 1, bucket: '11+' }),
      ]);

      const statuses = [a.status, b.status].sort();
      expect(statuses).toEqual([201, 409]);
    });

    it('allows predicting over 1 of innings 2 after innings 1 ends, and rejects over 21 when over 20 is locked', async () => {
      // All out in 10 balls -> transitions to innings 2 with lockedOver = null
      for (let w = 0; w < 10; w++) {
        const st = simulator.getSnapshot().state;
        await simulator.bowlOnce({
          extraType: null,
          batRuns: 0,
          runningExtras: 0,
          wicket: { kind: 'bowled', playerOut: st.squads[st.battingSide][st.strikerIdx] },
        });
      }

      const inn2 = await request(app)
        .post('/api/matches/demo/predictions')
        .set('Authorization', `Bearer ${fan1Token}`)
        .send({ innings: 2, over: 1, bucket: '6-10' });
      expect(inn2.status).toBe(201);
      expect(inn2.body.innings).toBe(2);
      expect(inn2.body.over).toBe(1);

      await Match.updateOne({ _id: 'demo' }, { $set: { lockedOver: 20 } });
      const over21 = await request(app)
        .post('/api/matches/demo/predictions')
        .set('Authorization', `Bearer ${fan2Token}`)
        .send({ innings: 2, over: 21, bucket: '6-10' });
      expect(over21.status).toBe(400);

      const over20 = await request(app)
        .post('/api/matches/demo/predictions')
        .set('Authorization', `Bearer ${fan2Token}`)
        .send({ innings: 2, over: 20, bucket: '6-10' });
      expect(over20.status).toBe(409);
      expect(over20.body.error).toMatch(/No more overs left/i);
    });
  });

  describe('GET /predictions/me and GET /leaderboard', () => {
    it('returns 401 without token on /predictions/me and only the caller picks when authenticated', async () => {
      const noToken = await request(app).get('/api/matches/demo/predictions/me');
      expect(noToken.status).toBe(401);

      await request(app)
        .post('/api/matches/demo/predictions')
        .set('Authorization', `Bearer ${fan1Token}`)
        .send({ over: 1, bucket: '6-10' });
      await request(app)
        .post('/api/matches/demo/predictions')
        .set('Authorization', `Bearer ${fan2Token}`)
        .send({ over: 1, bucket: '11+' });

      const mine = await request(app)
        .get('/api/matches/demo/predictions/me')
        .set('Authorization', `Bearer ${fan1Token}`);
      expect(mine.status).toBe(200);
      expect(mine.body.predictions).toHaveLength(1);
      expect(mine.body.predictions[0].bucket).toBe('6-10');
    });

    it('serves GET /leaderboard publicly with exact ranks and no email or passwordHash', async () => {
      await Prediction.create({
        matchId: 'demo',
        cycle: 1,
        userId: fan1Id,
        innings: 1,
        over: 1,
        bucket: '6-10',
        points: 10,
        status: 'scored',
      });

      const res = await request(app).get('/api/matches/demo/leaderboard');
      expect(res.status).toBe(200);
      expect(res.body.leaderboard).toEqual([
        {
          rank: 1,
          userId: fan1Id,
          name: 'Fan One',
          points: 10,
          correctCount: 1,
          predictionsCount: 1,
          currentStreak: 1,
          bestStreak: 1,
          badges: [],
        },
      ]);
      expect('email' in res.body.leaderboard[0]).toBe(false);
      expect('passwordHash' in res.body.leaderboard[0]).toBe(false);

      const missing = await request(app).get('/api/matches/nope/leaderboard');
      expect(missing.status).toBe(404);
    });
  });
});
