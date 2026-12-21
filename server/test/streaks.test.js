import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { MongoMemoryServer } from 'mongodb-memory-server';
import mongoose from 'mongoose';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { computeStreakAndBadges } from '../src/domain/scorePrediction.js';
import { Match } from '../src/models/Match.js';
import { Prediction, getLeaderboard } from '../src/models/Prediction.js';

const TEST_JWT_SECRET = 'streaks-test-jwt-secret-key-32-chars-minimum!!';

function scored(cycle, innings, over, points, status = 'scored', createdAt = over) {
  return {
    cycle,
    innings,
    over,
    points,
    status,
    createdAt: new Date(1_700_000_000_000 + createdAt * 1000),
  };
}

describe('computeStreakAndBadges (pure unit tests)', () => {
  it('returns zeros and empty badges for an empty list', () => {
    expect(computeStreakAndBadges([])).toEqual({
      currentStreak: 0,
      bestStreak: 0,
      exactCount: 0,
      totalScored: 0,
      totalPoints: 0,
      badges: [],
    });
  });

  it('ignores voided and pending picks so voids never break a streak', () => {
    const picks = [
      scored(1, 1, 1, 10),
      scored(1, 1, 2, null, 'voided'),
      scored(1, 1, 3, null, 'pending'),
      scored(1, 1, 4, 3),
      scored(1, 1, 5, 10),
    ];

    expect(computeStreakAndBadges(picks)).toEqual({
      currentStreak: 3,
      bestStreak: 3,
      exactCount: 2,
      totalScored: 3,
      totalPoints: 23,
      badges: ['On Fire'],
    });
  });

  it('resets only currentStreak on 0 points while keeping bestStreak', () => {
    const picks = [
      scored(1, 1, 1, 10),
      scored(1, 1, 2, 10),
      scored(1, 1, 3, 10),
      scored(1, 1, 4, 3),
      scored(1, 1, 5, 3),
      scored(1, 1, 6, 0),
      scored(1, 1, 7, 3),
    ];

    expect(computeStreakAndBadges(picks)).toEqual({
      currentStreak: 1,
      bestStreak: 5,
      exactCount: 3,
      totalScored: 7,
      totalPoints: 39,
      badges: ['Consistent', 'Sharpshooter'],
    });
  });

  it('enforces exact Half-Century vs Century Club boundaries (49/50/99/100)', () => {
    const makeWithTotal = (target) => {
      const list = [];
      let remaining = target;
      let over = 1;
      while (remaining >= 10) {
        list.push(scored(1, 1, over++, 10));
        remaining -= 10;
      }
      while (remaining >= 3) {
        list.push(scored(1, 1, over++, 3));
        remaining -= 3;
      }
      // Adjust with exact combos for 49 and 99 (4*10 + 3*3 = 49, 9*10 + 3*3 = 99)
      return list;
    };

    const p49 = [
      scored(1, 1, 1, 10),
      scored(1, 1, 2, 10),
      scored(1, 1, 3, 10),
      scored(1, 1, 4, 10),
      scored(1, 1, 5, 3),
      scored(1, 1, 6, 3),
      scored(1, 1, 7, 3),
    ];
    expect(computeStreakAndBadges(p49).totalPoints).toBe(49);
    expect(computeStreakAndBadges(p49).badges).not.toContain('Half-Century');
    expect(computeStreakAndBadges(p49).badges).not.toContain('Century Club');

    const p50 = makeWithTotal(50);
    expect(computeStreakAndBadges(p50).totalPoints).toBe(50);
    expect(computeStreakAndBadges(p50).badges).toEqual([
      'Half-Century',
      'Consistent',
      'Sharpshooter',
      'On Fire',
    ]);

    const p99 = [
      ...makeWithTotal(90),
      scored(1, 2, 1, 3),
      scored(1, 2, 2, 3),
      scored(1, 2, 3, 3),
    ];
    expect(computeStreakAndBadges(p99).totalPoints).toBe(99);
    expect(computeStreakAndBadges(p99).badges).toContain('Half-Century');
    expect(computeStreakAndBadges(p99).badges).not.toContain('Century Club');

    const p100 = makeWithTotal(100);
    expect(computeStreakAndBadges(p100).totalPoints).toBe(100);
    expect(computeStreakAndBadges(p100).badges).toEqual([
      'Century Club',
      'Consistent',
      'Sharpshooter',
      'On Fire',
    ]);
  });

  it('sorts chronologically across cycle rollovers even when input is shuffled', () => {
    const shuffled = [
      scored(2, 1, 2, 3, 'scored', 100),
      scored(1, 2, 1, 0, 'scored', 200), // miss at end of cycle 1
      scored(1, 1, 2, 10, 'scored', 300),
      scored(2, 1, 1, 10, 'scored', 400),
      scored(1, 1, 1, 10, 'scored', 500),
    ];

    // Order is: (1,1,1:10), (1,1,2:10), (1,2,1:0), (2,1,1:10), (2,1,2:3)
    expect(computeStreakAndBadges(shuffled)).toEqual({
      currentStreak: 2,
      bestStreak: 2,
      exactCount: 3,
      totalScored: 5,
      totalPoints: 33,
      badges: ['Sharpshooter'],
    });
  });
});

describe('Leaderboard streaks/badges and /predictions/me scope contract', () => {
  let mongod;
  let app;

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
      cycle: 4,
      lastSeq: 0,
      teams: {
        home: { name: 'Mumbai Meteors', shortName: 'MM' },
        away: { name: 'Jaipur Thunder', shortName: 'JT' },
      },
      squads: { home: ['A. Rao'], away: ['K. Singh'] },
    });
    app = createApp({ jwtSecret: TEST_JWT_SECRET });
  });

  it('keeps Day 3 leaderboard keys, hides email/passwordHash, avoids N+1 queries, and preserves stats past 40 picks', async () => {
    const u1 = await request(app)
      .post('/api/auth/signup')
      .send({ name: 'Alpha', email: 'alpha@example.com', password: 'Password123!' });
    const u2 = await request(app)
      .post('/api/auth/signup')
      .send({ name: 'Beta', email: 'beta@example.com', password: 'Password123!' });

    const alphaId = new mongoose.Types.ObjectId(u1.body.user.id);
    const betaId = new mongoose.Types.ObjectId(u2.body.user.id);

    // Seed 45 predictions for Alpha across cycles 1..4 so oldest scored picks fall outside limit(40)
    const docs = [];
    for (let i = 0; i < 45; i += 1) {
      const cycle = i < 12 ? 1 : i < 24 ? 2 : i < 40 ? 3 : 4;
      const over = (i % 16) + 1;
      const innings = 1;
      // First 10 picks are 10-pt exact hits (100 pts -> Century Club, bestStreak >= 10!)
      const isOldExact = i < 10;
      docs.push({
        matchId: 'demo',
        cycle,
        userId: alphaId,
        innings,
        over,
        bucket: '6-10',
        points: isOldExact ? 10 : cycle === 4 ? null : 0,
        status: isOldExact ? 'scored' : cycle === 4 ? 'pending' : 'scored',
        createdAt: new Date(1_700_000_000_000 + i * 60_000),
      });
    }
    // Add 3 exact picks for Beta so we test multi-user single batched query
    for (let over = 1; over <= 3; over += 1) {
      docs.push({
        matchId: 'demo',
        cycle: 4,
        userId: betaId,
        innings: 1,
        over,
        bucket: '0-5',
        points: 10,
        status: 'scored',
        createdAt: new Date(1_700_005_000_000 + over * 1000),
      });
    }
    await Prediction.insertMany(docs);

    // Verify NO N+1: getLeaderboard must execute ONLY 1 Prediction.find query regardless of user count.
    const findSpy = vi.spyOn(Prediction, 'find');
    const lb = await getLeaderboard('demo', 50);
    expect(findSpy).toHaveBeenCalledTimes(1);
    findSpy.mockRestore();

    expect(lb).toHaveLength(2);
    expect(lb[0]).toMatchObject({
      rank: 1,
      userId: u1.body.user.id,
      name: 'Alpha',
      points: 100,
      correctCount: 10,
      currentStreak: 0,
      bestStreak: 10,
      badges: ['Century Club', 'Consistent', 'Sharpshooter'],
    });
    expect(lb[0].email).toBeUndefined();
    expect(lb[0].passwordHash).toBeUndefined();

    expect(lb[1]).toMatchObject({
      rank: 2,
      userId: u2.body.user.id,
      name: 'Beta',
      points: 30,
      correctCount: 3,
      currentStreak: 3,
      bestStreak: 3,
      badges: ['Sharpshooter', 'On Fire'],
    });

    // HTTP /leaderboard contract
    const httpLb = await request(app).get('/api/matches/demo/leaderboard');
    expect(httpLb.status).toBe(200);
    expect(httpLb.body.leaderboard).toEqual(lb);

    // /predictions/me?scope=current filters list to cycle 4 (5 picks) while stats cover all 45 picks!
    const currentRes = await request(app)
      .get('/api/matches/demo/predictions/me?scope=current')
      .set('Authorization', `Bearer ${u1.body.token}`);
    expect(currentRes.status).toBe(200);
    expect(currentRes.body.scope).toBe('current');
    expect(currentRes.body.predictions).toHaveLength(5);
    expect(currentRes.body.predictions.every((p) => p.cycle === 4)).toBe(true);
    expect(currentRes.body.stats).toMatchObject({
      currentStreak: 0,
      bestStreak: 10,
      exactCount: 10,
      totalPoints: 100,
      badges: ['Century Club', 'Consistent', 'Sharpshooter'],
    });

    // /predictions/me?scope=all caps recent list at 40 while stats STILL preserve Century Club!
    const allRes = await request(app)
      .get('/api/matches/demo/predictions/me?scope=all')
      .set('Authorization', `Bearer ${u1.body.token}`);
    expect(allRes.status).toBe(200);
    expect(allRes.body.scope).toBe('all');
    expect(allRes.body.predictions).toHaveLength(40);
    expect(allRes.body.stats.badges).toContain('Century Club');
    expect(allRes.body.stats.bestStreak).toBe(10);

    // Invalid scope returns 400
    const badScope = await request(app)
      .get('/api/matches/demo/predictions/me?scope=invalid')
      .set('Authorization', `Bearer ${u1.body.token}`);
    expect(badScope.status).toBe(400);
  });
});
