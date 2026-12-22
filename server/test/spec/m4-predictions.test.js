import jwt from 'jsonwebtoken';
import bcrypt from 'bcrypt';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { createApp } from '../../src/app.js';
import {
  BUCKETS,
  computeStreakAndBadges,
  getBucketForRuns,
  scorePrediction,
} from '../../src/domain/scorePrediction.js';
import { Match } from '../../src/models/Match.js';
import {
  Prediction,
  getLeaderboard,
  scoreOverPredictions,
  voidUnstartedOvers,
} from '../../src/models/Prediction.js';
import { User } from '../../src/models/User.js';
import { DEMO_MATCH_SEED } from '../../src/scripts/seedMatch.js';
import { createSimulator } from '../../src/sim/simulator.js';
import { startInMemoryMongo, stopInMemoryMongo } from '../helpers/mongo.js';

const JWT_SECRET = 'spec-m4-jwt-secret-key-at-least-32-chars!!';

function expectedScore(bucket, runs) {
  const bIdx = BUCKETS.indexOf(bucket);
  const aIdx = runs <= 5 ? 0 : runs <= 10 ? 1 : 2;
  const diff = Math.abs(bIdx - aIdx);
  return diff === 0 ? 10 : diff === 1 ? 3 : 0;
}

describe('M4 Spec: Predictions, Locking, Scoring & Leaderboard', () => {
  describe('Exhaustive scoring matrix (3 buckets x runs 0..40 = 123 cases)', () => {
    const runsList = Array.from({ length: 41 }, (_, r) => r);

    describe.each(BUCKETS)('bucket %s', (bucket) => {
      test.each(runsList)('scores runs=%i accurately', (runs) => {
        expect(scorePrediction(bucket, runs)).toBe(expectedScore(bucket, runs));
        const actualBucket = getBucketForRuns(runs);
        expect(BUCKETS).toContain(actualBucket);
      });
    });

    test.each([
      ['negative runs', '0-5', -1],
      ['float runs', '0-5', 2.5],
      ['NaN runs', '0-5', Number.NaN],
      ['string runs', '0-5', '4'],
      ['null runs', '0-5', null],
      ['legacy bucket 0-6', '0-6', 4],
      ['legacy bucket 7-12', '7-12', 8],
      ['legacy bucket 13+', '13+', 14],
      ['unknown bucket 11-15', '11-15', 12],
      ['empty bucket', '', 4],
    ])('rejects invalid scoring input (%s)', (_label, bucket, runs) => {
      expect(() => scorePrediction(bucket, runs)).toThrow(RangeError);
    });
  });

  describe('Streak and badge boundary matrix', () => {
    const makePick = (cycle, innings, over, points, status = 'scored', ts = 1000) => ({
      cycle,
      innings,
      over,
      points,
      status,
      createdAt: new Date(ts),
    });

    test.each([
      ['empty list', [], { currentStreak: 0, bestStreak: 0, exactCount: 0, totalPoints: 0, badges: [] }],
      ['single miss', [makePick(1, 1, 1, 0)], { currentStreak: 0, bestStreak: 0, exactCount: 0, totalPoints: 0, badges: [] }],
      ['single neighbor hit (3)', [makePick(1, 1, 1, 3)], { currentStreak: 1, bestStreak: 1, exactCount: 0, totalPoints: 3, badges: [] }],
      ['single exact hit (10)', [makePick(1, 1, 1, 10)], { currentStreak: 1, bestStreak: 1, exactCount: 1, totalPoints: 10, badges: [] }],
      ['3 exact hits -> Sharpshooter + On Fire', [makePick(1, 1, 1, 10), makePick(1, 1, 2, 10), makePick(1, 1, 3, 10)], { currentStreak: 3, bestStreak: 3, exactCount: 3, totalPoints: 30, badges: ['Sharpshooter', 'On Fire'] }],
      ['voided between hits keeps streak', [makePick(1, 1, 1, 10), makePick(1, 1, 2, null, 'voided'), makePick(1, 1, 3, 3), makePick(1, 1, 4, 10)], { currentStreak: 3, bestStreak: 3, exactCount: 2, totalPoints: 23, badges: ['On Fire'] }],
      ['pending ignored completely', [makePick(1, 1, 1, 3), makePick(1, 1, 2, null, 'pending'), makePick(1, 1, 3, 3), makePick(1, 1, 4, 3)], { currentStreak: 3, bestStreak: 3, exactCount: 0, totalPoints: 9, badges: ['On Fire'] }],
      ['miss resets currentStreak only', [makePick(1, 1, 1, 3), makePick(1, 1, 2, 3), makePick(1, 1, 3, 3), makePick(1, 1, 4, 3), makePick(1, 1, 5, 3), makePick(1, 1, 6, 0), makePick(1, 1, 7, 3)], { currentStreak: 1, bestStreak: 5, exactCount: 0, totalPoints: 18, badges: ['Consistent'] }],
      ['49 pts -> no Half-Century badge', [makePick(1, 1, 1, 10), makePick(1, 1, 2, 10), makePick(1, 1, 3, 10), makePick(1, 1, 4, 10), makePick(1, 1, 5, 3), makePick(1, 1, 6, 3), makePick(1, 1, 7, 3)], { currentStreak: 7, bestStreak: 7, exactCount: 4, totalPoints: 49, badges: ['Consistent', 'Sharpshooter', 'On Fire'] }],
      ['50 pts -> Half-Century badge', [makePick(1, 1, 1, 10), makePick(1, 1, 2, 10), makePick(1, 1, 3, 10), makePick(1, 1, 4, 10), makePick(1, 1, 5, 10)], { currentStreak: 5, bestStreak: 5, exactCount: 5, totalPoints: 50, badges: ['Half-Century', 'Consistent', 'Sharpshooter', 'On Fire'] }],
      ['99 pts -> Half-Century (not Century Club)', Array.from({ length: 9 }, (_, i) => makePick(1, 1, i + 1, 10)).concat([makePick(1, 1, 10, 3), makePick(1, 1, 11, 3), makePick(1, 1, 12, 3)]), { currentStreak: 12, bestStreak: 12, exactCount: 9, totalPoints: 99, badges: ['Half-Century', 'Consistent', 'Sharpshooter', 'On Fire'] }],
      ['100 pts -> Century Club (replaces Half-Century)', Array.from({ length: 10 }, (_, i) => makePick(1, 1, i + 1, 10)), { currentStreak: 10, bestStreak: 10, exactCount: 10, totalPoints: 100, badges: ['Century Club', 'Consistent', 'Sharpshooter', 'On Fire'] }],
      ['cycle rollover sorted chronologically', [makePick(2, 1, 1, 0), makePick(1, 2, 20, 10), makePick(1, 1, 1, 10), makePick(1, 1, 2, 10)], { currentStreak: 0, bestStreak: 3, exactCount: 3, totalPoints: 30, badges: ['Sharpshooter'] }],
    ])('%s', (_label, picks, expected) => {
      const out = computeStreakAndBadges(picks);
      expect(out.currentStreak).toBe(expected.currentStreak);
      expect(out.bestStreak).toBe(expected.bestStreak);
      expect(out.exactCount).toBe(expected.exactCount);
      expect(out.totalPoints).toBe(expected.totalPoints);
      expect(out.badges).toEqual(expected.badges);
    });
  });

  describe('API validation matrix & lifecycle rules', () => {
    let mongoServer;
    let app;
    let users = [];
    let tokens = [];

    beforeAll(async () => {
      mongoServer = await startInMemoryMongo();
      await Prediction.init();
      const hash = await bcrypt.hash('password123', 4);
      for (let i = 0; i < 4; i += 1) {
        const u = await User.create({
          email: `m4user${i}@example.com`,
          name: `Fan ${i}`,
          passwordHash: hash,
          role: 'fan',
        });
        users.push(u);
        tokens.push(jwt.sign({ id: u._id.toString(), role: 'fan' }, JWT_SECRET, { expiresIn: '1h' }));
      }
      app = createApp({ jwtSecret: JWT_SECRET });
    });

    afterAll(async () => {
      await stopInMemoryMongo(mongoServer);
    });

    beforeEach(async () => {
      await Promise.all([Match.deleteMany({}), Prediction.deleteMany({})]);
      await Match.create({
        ...DEMO_MATCH_SEED,
        cycle: 1,
        lastSeq: 0,
        lockedOver: null,
        state: { innings: 1, runs: 0, wickets: 0, legalBalls: 0, status: 'live' },
      });
    });

    test.each([
      ['missing body', undefined, 400],
      ['empty object', {}, 400],
      ['missing over', { innings: 1, bucket: '0-5' }, 400],
      ['over 0', { innings: 1, over: 0, bucket: '0-5' }, 400],
      ['over -1', { innings: 1, over: -1, bucket: '0-5' }, 400],
      ['over 21', { innings: 1, over: 21, bucket: '0-5' }, 400],
      ['float over', { innings: 1, over: 1.5, bucket: '0-5' }, 400],
      ['string over', { innings: 1, over: '1', bucket: '0-5' }, 400],
      ['null over', { innings: 1, over: null, bucket: '0-5' }, 400],
      ['missing bucket', { innings: 1, over: 1 }, 400],
      ['legacy bucket 0-6', { innings: 1, over: 1, bucket: '0-6' }, 400],
      ['legacy bucket 7-12', { innings: 1, over: 1, bucket: '7-12' }, 400],
      ['legacy bucket 13+', { innings: 1, over: 1, bucket: '13+' }, 400],
      ['bad bucket 11-15', { innings: 1, over: 1, bucket: '11-15' }, 400],
      ['trailing space bucket', { innings: 1, over: 1, bucket: '0-5 ' }, 400],
      ['numeric bucket', { innings: 1, over: 1, bucket: 5 }, 400],
      ['innings 0', { innings: 0, over: 1, bucket: '0-5' }, 400],
      ['innings 3', { innings: 3, over: 1, bucket: '0-5' }, 400],
      ['string innings', { innings: '1', over: 1, bucket: '0-5' }, 400],
      ['wrong innings (2 while in 1)', { innings: 2, over: 1, bucket: '0-5' }, 409],
      ['skipping ahead to over 2', { innings: 1, over: 2, bucket: '0-5' }, 409],
      ['skipping ahead to over 5', { innings: 1, over: 5, bucket: '6-10' }, 409],
      ['valid bucket 0-5', { innings: 1, over: 1, bucket: '0-5' }, 201],
      ['valid bucket 6-10', { innings: 1, over: 1, bucket: '6-10' }, 201],
      ['valid bucket 11+', { innings: 1, over: 1, bucket: '11+' }, 201],
      ['omitted innings defaults to current', { over: 1, bucket: '6-10' }, 201],
    ])('POST prediction: %s -> %i', async (_label, body, expectedStatus) => {
      const res = await request(app)
        .post('/api/matches/demo/predictions')
        .set('Authorization', `Bearer ${tokens[0]}`)
        .send(body);
      expect(res.status).toBe(expectedStatus);
    });

    test('locks over 1 immediately on a WIDE first delivery (ball 1)', async () => {
      const sim = createSimulator({ matchId: 'demo', intervalMs: 5000 });
      await sim.init();

      const beforeWide = await request(app)
        .post('/api/matches/demo/predictions')
        .set('Authorization', `Bearer ${tokens[0]}`)
        .send({ innings: 1, over: 1, bucket: '6-10' });
      expect(beforeWide.status).toBe(201);

      // Bowl a wide as the very first delivery of over 1
      await sim.bowlOnce({ extraType: 'wide', batRuns: 0, runningExtras: 0, wicket: null });

      const afterWide = await request(app)
        .post('/api/matches/demo/predictions')
        .set('Authorization', `Bearer ${tokens[1]}`)
        .send({ innings: 1, over: 1, bucket: '6-10' });
      expect(afterWide.status).toBe(409);

      // Over 2 is now open
      const over2 = await request(app)
        .post('/api/matches/demo/predictions')
        .set('Authorization', `Bearer ${tokens[1]}`)
        .send({ innings: 1, over: 2, bucket: '6-10' });
      expect(over2.status).toBe(201);
    });

    test('allows only one prediction per fan per over under concurrent requests', async () => {
      const attempts = await Promise.all(
        Array.from({ length: 6 }, () =>
          request(app)
            .post('/api/matches/demo/predictions')
            .set('Authorization', `Bearer ${tokens[0]}`)
            .send({ innings: 1, over: 1, bucket: '6-10' })
        )
      );
      const statuses = attempts.map((r) => r.status);
      expect(statuses.filter((s) => s === 201)).toHaveLength(1);
      expect(statuses.filter((s) => s === 409)).toHaveLength(5);
    });

    test('scores exact (10), neighbour (3), and miss (0), then voids unstarted overs cleanly', async () => {
      await Prediction.create([
        { matchId: 'demo', cycle: 1, userId: users[0]._id, innings: 1, over: 1, bucket: '6-10', status: 'pending' },
        { matchId: 'demo', cycle: 1, userId: users[1]._id, innings: 1, over: 1, bucket: '0-5', status: 'pending' },
        { matchId: 'demo', cycle: 1, userId: users[2]._id, innings: 1, over: 1, bucket: '11+', status: 'pending' },
        { matchId: 'demo', cycle: 1, userId: users[0]._id, innings: 1, over: 2, bucket: '0-5', status: 'pending' },
      ]);

      await scoreOverPredictions({ matchId: 'demo', cycle: 1, innings: 1, over: 1, actualRuns: 4 });
      const rows = await Prediction.find({ matchId: 'demo', over: 1 }).lean();
      const byUser = new Map(rows.map((r) => [r.userId.toString(), r.points]));
      expect(byUser.get(users[1]._id.toString())).toBe(10); // 0-5 exact for 4
      expect(byUser.get(users[0]._id.toString())).toBe(3);  // 6-10 neighbor
      expect(byUser.get(users[2]._id.toString())).toBe(0);  // 11+ miss

      await voidUnstartedOvers({ matchId: 'demo', cycle: 1, innings: 1, afterOver: 1 });
      const voided = await Prediction.findOne({ matchId: 'demo', over: 2 }).lean();
      expect(voided.status).toBe('voided');
      expect(voided.points).toBeNull();
    });

    test('cycle rollover allows fresh over 1 predictions without colliding with prior cycle', async () => {
      const c1 = await request(app)
        .post('/api/matches/demo/predictions')
        .set('Authorization', `Bearer ${tokens[0]}`)
        .send({ innings: 1, over: 1, bucket: '0-5' });
      expect(c1.status).toBe(201);

      await Match.updateOne(
        { _id: 'demo' },
        { $set: { cycle: 2, lockedOver: null, state: { innings: 1, runs: 0, wickets: 0, legalBalls: 0, status: 'live' } } }
      );

      const c2 = await request(app)
        .post('/api/matches/demo/predictions')
        .set('Authorization', `Bearer ${tokens[0]}`)
        .send({ innings: 1, over: 1, bucket: '11+' });
      expect(c2.status).toBe(201);
      expect(c2.body.cycle).toBe(2);
    });

    test('leaderboard handles ties deterministically and never leaks email or passwordHash', async () => {
      await Prediction.create([
        { matchId: 'demo', cycle: 1, userId: users[0]._id, innings: 1, over: 1, bucket: '6-10', status: 'scored', points: 10 },
        { matchId: 'demo', cycle: 1, userId: users[1]._id, innings: 1, over: 1, bucket: '6-10', status: 'scored', points: 10 },
        { matchId: 'demo', cycle: 1, userId: users[2]._id, innings: 1, over: 1, bucket: '0-5', status: 'scored', points: 3 },
      ]);

      const lb = await getLeaderboard('demo', 50);
      expect(lb).toHaveLength(3);
      expect(lb[0].points).toBe(10);
      expect(lb[1].points).toBe(10);
      expect(lb[2].points).toBe(3);

      const raw = JSON.stringify(lb);
      expect(raw).not.toContain('passwordHash');
      expect(raw).not.toContain('m4user0@example.com');
    });

    test.each([
      ['scope=all', 'all', 2],
      ['scope=current', 'current', 1],
    ])('GET /predictions/me respects %s while keeping all-time stats', async (_label, scope, expectedLen) => {
      await Prediction.create([
        { matchId: 'demo', cycle: 1, userId: users[0]._id, innings: 1, over: 1, bucket: '6-10', status: 'scored', points: 10 },
        { matchId: 'demo', cycle: 2, userId: users[0]._id, innings: 1, over: 1, bucket: '0-5', status: 'scored', points: 10 },
      ]);
      await Match.updateOne({ _id: 'demo' }, { $set: { cycle: 2 } });

      const res = await request(app)
        .get(`/api/matches/demo/predictions/me?scope=${scope}`)
        .set('Authorization', `Bearer ${tokens[0]}`);
      expect(res.status).toBe(200);
      expect(res.body.predictions).toHaveLength(expectedLen);
      expect(res.body.stats.totalPoints).toBe(20);
      expect(res.body.stats.exactCount).toBe(2);
    });

    test('rejects unauthenticated and unknown match predictions cleanly', async () => {
      const noAuth = await request(app)
        .post('/api/matches/demo/predictions')
        .send({ innings: 1, over: 1, bucket: '0-5' });
      expect(noAuth.status).toBe(401);

      const missingMatch = await request(app)
        .post('/api/matches/nope/predictions')
        .set('Authorization', `Bearer ${tokens[0]}`)
        .send({ innings: 1, over: 1, bucket: '0-5' });
      expect(missingMatch.status).toBe(404);
    });

    describe('Rejects every over 1..20 once lockedOver=20', () => {
      const allOvers = Array.from({ length: 20 }, (_, i) => i + 1);

      test.each(allOvers)('over %i returns 409 when innings is fully locked', async (over) => {
        await Match.updateOne({ _id: 'demo' }, { $set: { lockedOver: 20 } });
        const res = await request(app)
          .post('/api/matches/demo/predictions')
          .set('Authorization', `Bearer ${tokens[0]}`)
          .send({ innings: 1, over, bucket: '6-10' });
        expect(res.status).toBe(409);
      });
    });

    test.each([
      [5, '0-5', 10],
      [6, '0-5', 3],
      [6, '6-10', 10],
      [10, '6-10', 10],
      [11, '6-10', 3],
      [11, '11+', 10],
    ])('boundary runs=%i with bucket=%s -> %i points', (runs, bucket, expected) => {
      expect(scorePrediction(bucket, runs)).toBe(expected);
    });
  });
});
