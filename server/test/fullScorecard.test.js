import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { computeFullScorecard } from '../src/domain/stats.js';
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

const matchMeta = {
  cycle: 1,
  squads: {
    home: ['A. Rao', 'R. Sharma', 'V. Nair', 'S. Iyer'],
    away: ['K. Singh', 'Y. Rathore'],
  },
  state: {
    innings: 1,
    status: 'live',
    battingSide: 'home',
    bowlingSide: 'away',
    strikerIdx: 0,
  },
};

describe('computeFullScorecard (pure)', () => {
  it('handles wides/no-balls/byes/leg-byes, maidens (byes do not spoil, partial over excluded), and diamond-duck run_out', () => {
    const balls = [
      // Over 1 by K. Singh: 6 legal balls with 1 bye -> STILL a maiden for K. Singh!
      makeBall({ seq: 1, over: 1, ball: 1, batter: 'A. Rao', bowler: 'K. Singh', runs: 0, legal: true, score: { runs: 0, wickets: 0, overs: '0.1', runRate: 0 } }),
      makeBall({ seq: 2, over: 1, ball: 2, batter: 'A. Rao', bowler: 'K. Singh', runs: 1, extraRuns: 1, extraType: 'bye', legal: true, score: { runs: 1, wickets: 0, overs: '0.2', runRate: 3 } }),
      makeBall({ seq: 3, over: 1, ball: 3, batter: 'A. Rao', bowler: 'K. Singh', runs: 0, legal: true, score: { runs: 1, wickets: 0, overs: '0.3', runRate: 2 } }),
      makeBall({ seq: 4, over: 1, ball: 4, batter: 'A. Rao', bowler: 'K. Singh', runs: 0, legal: true, score: { runs: 1, wickets: 0, overs: '0.4', runRate: 1.5 } }),
      makeBall({ seq: 5, over: 1, ball: 5, batter: 'A. Rao', bowler: 'K. Singh', runs: 0, legal: true, score: { runs: 1, wickets: 0, overs: '0.5', runRate: 1.2 } }),
      makeBall({ seq: 6, over: 1, ball: 6, batter: 'A. Rao', bowler: 'K. Singh', runs: 0, legal: true, score: { runs: 1, wickets: 0, overs: '1.0', runRate: 1 } }),

      // Over 2 by Y. Rathore: wide(1) + noball(5: 4 batRuns + 1 penalty) + legbye(2) + caught wicket
      makeBall({ seq: 7, over: 2, ball: 1, batter: 'A. Rao', bowler: 'Y. Rathore', runs: 1, extraRuns: 1, extraType: 'wide', legal: false, score: { runs: 2, wickets: 0, overs: '1.0', runRate: 2 } }),
      makeBall({ seq: 8, over: 2, ball: 1, batter: 'A. Rao', bowler: 'Y. Rathore', runs: 5, batRuns: 4, extraRuns: 1, extraType: 'noball', legal: false, score: { runs: 7, wickets: 0, overs: '1.0', runRate: 7 } }),
      makeBall({ seq: 9, over: 2, ball: 1, batter: 'A. Rao', bowler: 'Y. Rathore', runs: 2, extraRuns: 2, extraType: 'legbye', legal: true, score: { runs: 9, wickets: 0, overs: '1.1', runRate: 7.71 } }),
      // Non-striker R. Sharma run out with 0 balls faced (diamond duck)! NOT credited to bowler.
      makeBall({ seq: 10, over: 2, ball: 2, batter: 'A. Rao', bowler: 'Y. Rathore', runs: 0, legal: true, wicket: { kind: 'run_out', playerOut: 'R. Sharma' }, score: { runs: 9, wickets: 1, overs: '1.2', runRate: 6.75 } }),
      // Caught wicket on ball 3 of over 3 -> FoW overLabel MUST be "2.3" (from ball.score.overs)
      makeBall({ seq: 11, over: 3, ball: 3, batter: 'V. Nair', bowler: 'K. Singh', runs: 0, legal: true, wicket: { kind: 'caught', playerOut: 'V. Nair' }, score: { runs: 9, wickets: 2, overs: '2.3', runRate: 3.6 } }),
      // Stale cycle & snapshot must be ignored
      makeBall({ seq: 12, cycle: 99, over: 4, batter: 'X. Old', runs: 50 }),
      makeBall({ seq: 13, over: 4, kind: 'snapshot', batter: '—', bowler: '—', runs: 10 }),
    ];

    const res = computeFullScorecard(balls, matchMeta, 1);

    // Arrival order seeded with opening pair; R. Sharma has 0 balls + "run out"
    expect(res.batting.map((b) => [b.name, b.runs, b.balls, b.dismissal])).toEqual([
      ['A. Rao', 4, 9, 'not out'],
      ['R. Sharma', 0, 0, 'run out'],
      ['V. Nair', 0, 1, 'c (b K. Singh)'],
    ]);
    // No ugly "—" anywhere in dismissal strings
    for (const b of res.batting) {
      expect(b.dismissal).not.toContain('—');
    }

    // K. Singh: 1 maiden (over 1 despite 1 bye!), partial over 3 is NOT a maiden
    const kSingh = res.bowling.find((bw) => bw.name === 'K. Singh');
    expect(kSingh).toMatchObject({
      overs: '1.1',
      legalBalls: 7,
      maidens: 1,
      runs: 0,
      wickets: 1,
    });

    // Y. Rathore: concedes wide(1) + noball(5) = 6 (legbye excluded!), run_out NOT credited
    const yRathore = res.bowling.find((bw) => bw.name === 'Y. Rathore');
    expect(yRathore).toMatchObject({
      overs: '0.2',
      legalBalls: 2,
      maidens: 0,
      runs: 6,
      wickets: 0,
    });

    expect(res.extras).toEqual({ total: 5, wide: 1, noball: 1, bye: 1, legbye: 2 });
    expect(res.fow).toEqual([
      { wicketNumber: 1, teamRuns: 9, playerOut: 'R. Sharma', overLabel: '1.2' },
      { wicketNumber: 2, teamRuns: 9, playerOut: 'V. Nair', overLabel: '2.3' },
    ]);
    expect(res.yetToBat).toEqual(['S. Iyer']);
    expect(res.total).toEqual({ runs: 9, wickets: 2, overs: '1.3', runRate: 6 });
  });
});

describe('GET /api/matches/:id/scorecard backward compatibility + ?full=true', () => {
  beforeAll(async () => {
    await startInMemoryMongo();
  });

  afterAll(async () => {
    await stopInMemoryMongo();
  });

  beforeEach(async () => {
    await Promise.all([Match.deleteMany({}), Ball.deleteMany({})]);
  });

  it('keeps default response intact, returns full scorecard for ?full=true&innings=1, and handles unstarted innings 2', async () => {
    const app = createApp({ jwtSecret: 'test-secret' });
    await Match.create({
      _id: 'demo',
      teams: {
        home: { name: 'Mumbai Meteors', shortName: 'MM' },
        away: { name: 'Jaipur Thunder', shortName: 'JT' },
      },
      squads: matchMeta.squads,
      cycle: 1,
      lastSeq: 2,
      source: 'simulator',
      state: matchMeta.state,
    });

    await Ball.create([
      makeBall({ seq: 1, over: 1, ball: 1, runs: 4, batRuns: 4, score: { runs: 4, wickets: 0, overs: '0.1', runRate: 24 } }),
      makeBall({ seq: 2, over: 1, ball: 2, runs: 0, wicket: { kind: 'bowled', playerOut: 'A. Rao' }, score: { runs: 4, wickets: 1, overs: '0.2', runRate: 12 } }),
    ]);

    // Existing compact contract unchanged
    const compact = await request(app).get('/api/matches/demo/scorecard');
    expect(compact.status).toBe(200);
    expect(compact.body).toHaveProperty('batters');
    expect(compact.body).toHaveProperty('bowler');

    // Full scorecard for innings 1
    const full1 = await request(app).get('/api/matches/demo/scorecard?full=true&innings=1');
    expect(full1.status).toBe(200);
    expect(full1.body.available).toBe(true);
    expect(full1.body.innings).toBe(1);
    expect(full1.body.batting[0]).toMatchObject({ name: 'A. Rao', runs: 4, balls: 2, dismissal: 'b K. Singh' });
    expect(full1.body.fow).toEqual([{ wicketNumber: 1, teamRuns: 4, playerOut: 'A. Rao', overLabel: '0.2' }]);
    expect(full1.body.yetToBat).toEqual(['V. Nair', 'S. Iyer']);

    // Unstarted innings 2 returns honest unavailable message
    const full2 = await request(app).get('/api/matches/demo/scorecard?full=true&innings=2');
    expect(full2.status).toBe(200);
    expect(full2.body).toEqual({
      available: false,
      reason: 'Innings 2 has not started yet',
      innings: 2,
    });
  });
});
