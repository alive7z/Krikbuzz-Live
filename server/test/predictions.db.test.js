import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Ball } from '../src/models/Ball.js';
import { Match } from '../src/models/Match.js';
import {
  Prediction,
  getLeaderboard,
  scoreOverPredictions,
  toPublicPrediction,
  voidUnstartedOvers,
} from '../src/models/Prediction.js';
import { User } from '../src/models/User.js';
import { startInMemoryMongo, stopInMemoryMongo } from './helpers/mongo.js';

let mongoServer;

async function makeUser(idx, name = `Fan ${idx}`) {
  return User.create({
    email: `fan${idx}@example.com`,
    passwordHash: 'hashed-not-used-here',
    name,
    role: 'fan',
  });
}

async function makeBall({ seq, cycle = 1, innings = 1, over = 2, ball = 1, runs = 1, extraType = null, extraRuns = 0 }) {
  return Ball.create({
    matchId: 'demo',
    seq,
    cycle,
    innings,
    over,
    ball,
    batter: 'A. Rao',
    bowler: 'K. Singh',
    runs,
    batRuns: extraType ? 0 : runs,
    extraRuns,
    extraType,
    legal: extraType !== 'wide' && extraType !== 'noball',
    wicket: null,
    score: { runs, wickets: 0, overs: '0.1', runRate: 6 },
    commentary: 'Sample delivery.',
    ts: 1797830000000 + seq,
    createdAt: new Date(),
  });
}

describe('Prediction persistence, scoring, voiding, and leaderboard', () => {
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
  });

  it('enforces unique {matchId, cycle, userId, innings, over} with 11000 and allows same over in cycle + 1', async () => {
    const user = await makeUser(1);

    const first = await Prediction.create({
      matchId: 'demo',
      cycle: 1,
      userId: user._id,
      innings: 1,
      over: 3,
      bucket: '6-10',
    });

    const pub = toPublicPrediction(first);
    expect(Object.keys(pub).sort()).toEqual([
      'bucket',
      'createdAt',
      'cycle',
      'id',
      'innings',
      'matchId',
      'over',
      'points',
      'status',
    ]);
    expect('userId' in pub).toBe(false);
    expect('_id' in pub).toBe(false);
    expect('__v' in pub).toBe(false);

    await expect(
      Prediction.create({
        matchId: 'demo',
        cycle: 1,
        userId: user._id,
        innings: 1,
        over: 3,
        bucket: '11+',
      })
    ).rejects.toMatchObject({ code: 11000 });

    // Next cycle allows predicting the exact same innings + over again
    const nextCycle = await Prediction.create({
      matchId: 'demo',
      cycle: 2,
      userId: user._id,
      innings: 1,
      over: 3,
      bucket: '11+',
    });
    expect(nextCycle.cycle).toBe(2);
  });

  it('scores 10, 3, and 0 including extras, and is idempotent when run twice', async () => {
    const [u1, u2, u3] = await Promise.all([makeUser(1), makeUser(2), makeUser(3)]);
    const beforeLock = new Date(1_700_000_000_000);
    const lockedAtMs = 1_700_000_010_000;

    // Total runs in over 2: 4 + 2 (wide) + 1 (noball) + 1 (bye) = 8 -> bucket "6-10"
    await Promise.all([
      makeBall({ seq: 1, over: 2, ball: 1, runs: 4 }),
      makeBall({ seq: 2, over: 2, ball: 2, runs: 2, extraType: 'wide', extraRuns: 2 }),
      makeBall({ seq: 3, over: 2, ball: 2, runs: 1, extraType: 'noball', extraRuns: 1 }),
      makeBall({ seq: 4, over: 2, ball: 2, runs: 1, extraType: 'bye', extraRuns: 1 }),
    ]);

    await Prediction.insertMany([
      { matchId: 'demo', cycle: 1, userId: u1._id, innings: 1, over: 2, bucket: '6-10', createdAt: beforeLock },
      { matchId: 'demo', cycle: 1, userId: u2._id, innings: 1, over: 2, bucket: '11+', createdAt: beforeLock },
      { matchId: 'demo', cycle: 1, userId: u3._id, innings: 1, over: 2, bucket: '0-5', createdAt: beforeLock },
    ]);

    const run1 = await scoreOverPredictions({
      matchId: 'demo',
      cycle: 1,
      innings: 1,
      over: 2,
      lockedAtMs,
    });
    expect(run1).toEqual({
      actualRuns: 8,
      actualBucket: '6-10',
      scored: 3,
      voided: 0,
    });

    const p1 = await Prediction.findOne({ userId: u1._id }).lean();
    const p2 = await Prediction.findOne({ userId: u2._id }).lean();
    const p3 = await Prediction.findOne({ userId: u3._id }).lean();
    expect(p1.points).toBe(10);
    expect(p2.points).toBe(3);
    expect(p3.points).toBe(3);
    expect(p1.status).toBe('scored');

    // Second run must update 0 rows and preserve exact points
    const run2 = await scoreOverPredictions({
      matchId: 'demo',
      cycle: 1,
      innings: 1,
      over: 2,
      lockedAtMs,
    });
    expect(run2).toEqual({
      actualRuns: 8,
      actualBucket: '6-10',
      scored: 0,
      voided: 0,
    });
  });

  it('voids late predictions (createdAt >= lockedAtMs) and excludes them from leaderboard', async () => {
    const [early, lateExact, lateAfter] = await Promise.all([
      makeUser(1, 'Early'),
      makeUser(2, 'LateExact'),
      makeUser(3, 'LateAfter'),
    ]);
    const lockedAtMs = 1_700_000_010_000;

    await makeBall({ seq: 1, over: 2, ball: 1, runs: 6 });

    await Prediction.insertMany([
      { matchId: 'demo', cycle: 1, userId: early._id, innings: 1, over: 2, bucket: '6-10', createdAt: new Date(lockedAtMs - 1) },
      { matchId: 'demo', cycle: 1, userId: lateExact._id, innings: 1, over: 2, bucket: '6-10', createdAt: new Date(lockedAtMs) },
      { matchId: 'demo', cycle: 1, userId: lateAfter._id, innings: 1, over: 2, bucket: '6-10', createdAt: new Date(lockedAtMs + 500) },
    ]);

    const res = await scoreOverPredictions({
      matchId: 'demo',
      cycle: 1,
      innings: 1,
      over: 2,
      lockedAtMs,
    });
    expect(res).toEqual({
      actualRuns: 6,
      actualBucket: '6-10',
      scored: 1,
      voided: 2,
    });

    const lateDoc = await Prediction.findOne({ userId: lateExact._id }).lean();
    expect(lateDoc.status).toBe('voided');
    expect(lateDoc.points).toBeNull();

    const board = await getLeaderboard('demo');
    expect(board.map((r) => r.name)).toEqual(['Early']);
  });

  it('voids pending predictions when an over has 0 balls, and scores partial overs on runs made so far', async () => {
    const u1 = await makeUser(1);

    // Over 5 never started (0 balls)
    await Prediction.create({
      matchId: 'demo',
      cycle: 1,
      userId: u1._id,
      innings: 1,
      over: 5,
      bucket: '0-5',
    });

    const emptyOver = await scoreOverPredictions({
      matchId: 'demo',
      cycle: 1,
      innings: 1,
      over: 5,
      lockedAtMs: Date.now() + 10_000,
    });
    expect(emptyOver).toEqual({
      actualRuns: null,
      actualBucket: null,
      scored: 0,
      voided: 1,
    });
    const voidedDoc = await Prediction.findOne({ userId: u1._id, over: 5 }).lean();
    expect(voidedDoc.status).toBe('voided');

    // Partial over 4 (3 balls bowled totaling 12 runs -> bucket "11+")
    await Promise.all([
      makeBall({ seq: 10, over: 4, ball: 1, runs: 4 }),
      makeBall({ seq: 11, over: 4, ball: 2, runs: 2 }),
      makeBall({ seq: 12, over: 4, ball: 3, runs: 6 }),
    ]);
    await Prediction.create({
      matchId: 'demo',
      cycle: 1,
      userId: u1._id,
      innings: 1,
      over: 4,
      bucket: '11+',
      createdAt: new Date(1_700_000_000_000),
    });

    const partial = await scoreOverPredictions({
      matchId: 'demo',
      cycle: 1,
      innings: 1,
      over: 4,
      lockedAtMs: 1_700_000_010_000,
    });
    expect(partial).toEqual({
      actualRuns: 12,
      actualBucket: '11+',
      scored: 1,
      voided: 0,
    });
  });

  it('voidUnstartedOvers voids only overs > afterOver in the matching cycle and innings', async () => {
    const u1 = await makeUser(1);
    await Prediction.insertMany([
      { matchId: 'demo', cycle: 1, userId: u1._id, innings: 1, over: 3, bucket: '0-5' }, // keep (<= 3)
      { matchId: 'demo', cycle: 1, userId: u1._id, innings: 1, over: 4, bucket: '0-5' }, // void
      { matchId: 'demo', cycle: 1, userId: u1._id, innings: 1, over: 5, bucket: '0-5' }, // void
      { matchId: 'demo', cycle: 1, userId: u1._id, innings: 2, over: 4, bucket: '0-5' }, // different innings -> keep
      { matchId: 'demo', cycle: 2, userId: u1._id, innings: 1, over: 4, bucket: '0-5' }, // different cycle -> keep
    ]);

    const modified = await voidUnstartedOvers({
      matchId: 'demo',
      cycle: 1,
      innings: 1,
      afterOver: 3,
    });
    expect(modified).toBe(2);

    const rows = await Prediction.find({}).sort({ cycle: 1, innings: 1, over: 1 }).lean();
    expect(rows.map((r) => `${r.cycle}-${r.innings}-${r.over}:${r.status}`)).toEqual([
      '1-1-3:pending',
      '1-1-4:voided',
      '1-1-5:voided',
      '1-2-4:pending',
      '2-1-4:pending',
    ]);
  });

  it('getLeaderboard sums across cycles, sorts with tie-breaker, caps at 50, omits secrets, and drops deleted users', async () => {
    const users = [];
    for (let i = 1; i <= 55; i++) {
      users.push(await makeUser(i, `Player ${i}`));
    }

    // Create deleted user with high score — must NOT appear in leaderboard
    const deleted = await makeUser(999, 'Ghost');

    const preds = [];
    // Users 1..55 get 3 pts each in cycle 1
    for (const u of users) {
      preds.push({
        matchId: 'demo',
        cycle: 1,
        userId: u._id,
        innings: 1,
        over: 2,
        bucket: '6-10',
        points: 3,
        status: 'scored',
      });
    }
    // User 1 gets +10 in cycle 2 (total 13, 1 exact)
    preds.push({
      matchId: 'demo',
      cycle: 2,
      userId: users[0]._id,
      innings: 1,
      over: 2,
      bucket: '6-10',
      points: 10,
      status: 'scored',
    });
    // User 2 gets +10 in cycle 2 AND +3 in cycle 1 over 3 (total 16, 1 exact) -> #1
    preds.push(
      {
        matchId: 'demo',
        cycle: 1,
        userId: users[1]._id,
        innings: 1,
        over: 3,
        bucket: '6-10',
        points: 3,
        status: 'scored',
      },
      {
        matchId: 'demo',
        cycle: 2,
        userId: users[1]._id,
        innings: 1,
        over: 2,
        bucket: '6-10',
        points: 10,
        status: 'scored',
      }
    );
    // User 3 ties User 1 at 13 points (3+10? No, 3+3+3+4 not allowed; make 3+3+3+3=12, wait: give User 3 10+3=13 via exact 10 vs User 4 3+3+3+3=12 -> actually test tie-breaker directly: User 4 gets 0 exacts + 13? Use User 5 = 3+3=6, 0 exacts vs User 6 = 0+6? Better: give User 5 three 3s = 9, 0 exacts vs User 6 = 10 -> higher! Give User 7 two 3s = 6 -> tie User 5=6? Let's make User 3 total 10 (1 exact) vs User 4 total 10? Wait: 3+3+3=9 vs 10; 10+3+3=16!)
    // Exact tie-breaker: User 3 has 10+3=13 (1 exact), User 1 has 10+3=13 (1 exact) -> sorted by _id ascending
    preds.push({
      matchId: 'demo',
      cycle: 2,
      userId: users[2]._id,
      innings: 1,
      over: 2,
      bucket: '6-10',
      points: 10,
      status: 'scored',
    });
    // User 4 has 3+3+3+3+3=15 -> 0 exacts vs User 1/3 at 13
    for (let o = 3; o <= 6; o++) {
      preds.push({
        matchId: 'demo',
        cycle: 1,
        userId: users[3]._id,
        innings: 1,
        over: o,
        bucket: '6-10',
        points: 3,
        status: 'scored',
      });
    }
    // Deleted user has 50 pts (must be dropped by $unwind)
    preds.push({
      matchId: 'demo',
      cycle: 1,
      userId: deleted._id,
      innings: 1,
      over: 2,
      bucket: '6-10',
      points: 50,
      status: 'scored',
    });

    await Prediction.insertMany(preds);
    await User.deleteOne({ _id: deleted._id });

    const board = await getLeaderboard('demo', 50);
    expect(board).toHaveLength(50);
    expect(board[0].rank).toBe(1);
    expect(board[0].name).toBe('Player 2');
    expect(board[0].points).toBe(16);
    expect(board[0].correctCount).toBe(1);
    expect(board[0].predictionsCount).toBe(3);

    expect(board[1].name).toBe('Player 4');
    expect(board[1].points).toBe(15);
    expect(board[1].correctCount).toBe(0);

    // Tied players at 13 pts ordered deterministically by _id asc
    expect(board[2].points).toBe(13);
    expect(board[3].points).toBe(13);
    expect(board[2].userId < board[3].userId).toBe(true);

    // Deleted user excluded and secrets never returned
    expect(board.some((r) => r.name === 'Ghost')).toBe(false);
    for (const row of board) {
      expect(Object.keys(row).sort()).toEqual([
        'badges',
        'bestStreak',
        'correctCount',
        'currentStreak',
        'name',
        'points',
        'predictionsCount',
        'rank',
        'userId',
      ]);
      expect('email' in row).toBe(false);
      expect('passwordHash' in row).toBe(false);
    }
  });
});
