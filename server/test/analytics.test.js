import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { computeMatchAnalytics } from '../src/domain/stats.js';
import { Ball } from '../src/models/Ball.js';
import { Match } from '../src/models/Match.js';
import { startInMemoryMongo, stopInMemoryMongo } from './helpers/mongo.js';

function makeBall(overrides) {
  const ts = Date.now();
  return {
    matchId: 'demo',
    seq: 1,
    cycle: 1,
    innings: 1,
    over: 1,
    ball: 1,
    batter: 'A. Rao',
    bowler: 'K. Singh',
    runs: 0,
    batRuns: 0,
    extraRuns: 0,
    extraType: null,
    legal: true,
    wicket: null,
    score: { runs: 0, wickets: 0, overs: '0.1', runRate: 0 },
    commentary: 'Line',
    ts,
    createdAt: new Date(ts),
    ...overrides,
  };
}

describe('computeMatchAnalytics (pure)', () => {
  it('counts wides and no-balls in the right over, tracks wickets, and stops worm at final bowled over', () => {
    const balls = [
      // Over 1: 4 + wide(2) + noball(5) + W(0) + 1 = 12 runs, 1 wkt, 3 legal balls
      makeBall({ seq: 1, over: 1, ball: 1, runs: 4, batRuns: 4, legal: true }),
      makeBall({ seq: 2, over: 1, ball: 2, runs: 2, extraRuns: 2, extraType: 'wide', legal: false }),
      makeBall({ seq: 3, over: 1, ball: 2, runs: 5, batRuns: 4, extraRuns: 1, extraType: 'noball', legal: false }),
      makeBall({ seq: 4, over: 1, ball: 2, runs: 0, wicket: { kind: 'caught', playerOut: 'A. Rao' }, legal: true }),
      makeBall({ seq: 5, over: 1, ball: 3, runs: 1, batRuns: 1, legal: true }),
      // Over 2: 6 + 0 = 6 runs, 2 legal balls
      makeBall({ seq: 6, over: 2, ball: 1, runs: 6, batRuns: 6, legal: true }),
      makeBall({ seq: 7, over: 2, ball: 2, runs: 0, legal: true }),
      // Old cycle & snapshot rows must be ignored completely
      makeBall({ seq: 8, cycle: 99, over: 3, runs: 20, legal: true }),
      makeBall({ seq: 9, over: 4, kind: 'snapshot', batter: '—', bowler: '—', runs: 10, legal: false }),
    ];

    const res = computeMatchAnalytics(balls, {
      cycle: 1,
      state: { innings: 1, status: 'live' },
    });

    const inn1 = res.innings[1];
    expect(inn1.overs).toEqual([
      { over: 1, runs: 12, wickets: 1, legalBalls: 3, cumulativeRuns: 12 },
      { over: 2, runs: 6, wickets: 0, legalBalls: 2, cumulativeRuns: 18 },
    ]);
    // Worm starts at (0,0) and does NOT flatline past over 2
    expect(inn1.worm).toEqual([
      { over: 0, runs: 0 },
      { over: 1, runs: 12 },
      { over: 2, runs: 18 },
    ]);
    // 18 runs in 5 legal balls -> CRR 21.6 -> projectedScore 432
    expect(inn1.currentRunRate).toBe(21.6);
    expect(inn1.projectedScore).toBe(432);
    expect(inn1.target).toBeNull();
    expect(inn1.requiredRunRate).toBeNull();
  });

  it('returns projectedScore null at 0 legal balls and once innings 1 finishes', () => {
    const onlyWide = [
      makeBall({ seq: 1, over: 1, runs: 1, extraRuns: 1, extraType: 'wide', legal: false }),
    ];
    const atZeroLegal = computeMatchAnalytics(onlyWide, {
      cycle: 1,
      state: { innings: 1, status: 'live' },
    });
    expect(atZeroLegal.innings[1].currentRunRate).toBe(0);
    expect(atZeroLegal.innings[1].projectedScore).toBeNull();

    const bothInnings = [
      makeBall({ seq: 1, innings: 1, over: 1, runs: 10, legal: true }),
      makeBall({ seq: 2, innings: 2, over: 1, runs: 4, legal: true }),
    ];
    const inn2Live = computeMatchAnalytics(bothInnings, {
      cycle: 1,
      state: { innings: 2, status: 'live', target: 11 },
    });
    expect(inn2Live.innings[1].projectedScore).toBeNull();
    expect(inn2Live.innings[2].target).toBe(11);
    // Need 7 off 119 balls -> round2(7 * 6 / 119) = 0.35
    expect(inn2Live.innings[2].requiredRunRate).toBe(0.35);
  });

  it('returns requiredRunRate null when target is passed or 0 balls remain', () => {
    const chased = [
      makeBall({ seq: 1, innings: 2, over: 1, runs: 12, legal: true }),
    ];
    expect(
      computeMatchAnalytics(chased, {
        cycle: 1,
        state: { innings: 2, status: 'live', target: 11 },
      }).innings[2].requiredRunRate
    ).toBeNull();

    const finalBalls = [];
    for (let i = 1; i <= 120; i += 1) {
      finalBalls.push(
        makeBall({
          seq: i,
          innings: 2,
          over: Math.ceil(i / 6),
          ball: ((i - 1) % 6) + 1,
          runs: 1,
          legal: true,
        })
      );
    }
    expect(
      computeMatchAnalytics(finalBalls, {
        cycle: 1,
        state: { innings: 2, status: 'live', target: 150 },
      }).innings[2].requiredRunRate
    ).toBeNull();
  });
});

describe('GET /api/matches/:id/analytics contract & 2s cache', () => {
  beforeAll(async () => {
    await startInMemoryMongo();
  });

  afterAll(async () => {
    await stopInMemoryMongo();
  });

  beforeEach(async () => {
    await Promise.all([Match.deleteMany({}), Ball.deleteMany({})]);
  });

  it('returns 404 for unknown match and available:false for real CricketData matches', async () => {
    const app = createApp({ jwtSecret: 'test-secret' });
    const missing = await request(app).get('/api/matches/nope/analytics');
    expect(missing.status).toBe(404);

    await Match.create({
      _id: 'demo',
      teams: {
        home: { name: 'Mumbai Meteors', shortName: 'MM' },
        away: { name: 'Jaipur Thunder', shortName: 'JT' },
      },
      squads: { home: ['A. Rao'], away: ['K. Singh'] },
      cycle: 1,
      source: 'simulator',
      state: { innings: 1, status: 'live' },
    });

    const realQuery = await request(app).get('/api/matches/demo/analytics?externalId=ext-1');
    expect(realQuery.status).toBe(200);
    expect(realQuery.body).toEqual({
      available: false,
      reason: 'Charts require ball-by-ball data',
      innings: {},
    });
  });

  it('caches analytics for 2 seconds per matchId and isolates by cycle', async () => {
    let now = 1_700_000_000_000;
    const app = createApp({ jwtSecret: 'test-secret' });
    // Build dedicated router test app using custom clockFn
    const { default: express } = await import('express');
    const { createMatchesRouter } = await import('../src/routes/matches.js');
    const timedApp = express();
    timedApp.use('/api/matches', createMatchesRouter({ clockFn: () => now }));

    await Match.create({
      _id: 'demo',
      teams: {
        home: { name: 'Mumbai Meteors', shortName: 'MM' },
        away: { name: 'Jaipur Thunder', shortName: 'JT' },
      },
      squads: { home: ['A. Rao'], away: ['K. Singh'] },
      cycle: 2,
      source: 'simulator',
      state: { innings: 1, status: 'live' },
    });

    await Ball.create([
      makeBall({ seq: 1, cycle: 1, over: 1, runs: 50 }), // old cycle -> excluded
      makeBall({ seq: 2, cycle: 2, over: 1, runs: 6, batRuns: 6 }),
    ]);

    const r1 = await request(timedApp).get('/api/matches/demo/analytics');
    expect(r1.status).toBe(200);
    expect(r1.body.available).toBe(true);
    expect(r1.body.cycle).toBe(2);
    expect(r1.body.innings[1].runs).toBe(6);
    expect('_id' in r1.body).toBe(false);
    expect('__v' in r1.body).toBe(false);

    // Insert another ball inside 2s window -> must return cached response
    await Ball.create(makeBall({ seq: 3, cycle: 2, over: 1, runs: 4, batRuns: 4 }));
    now += 1500;
    const r2 = await request(timedApp).get('/api/matches/demo/analytics');
    expect(r2.body.innings[1].runs).toBe(6);

    // Advance past 2s TTL -> picks up fresh ball total
    now += 600;
    const r3 = await request(timedApp).get('/api/matches/demo/analytics');
    expect(r3.body.innings[1].runs).toBe(10);

    // Sanity check default app route exists too
    const ok = await request(app).get('/api/matches/demo/analytics');
    expect(ok.status).toBe(200);
    expect(ok.body.innings[1].runs).toBe(10);
  });
});
