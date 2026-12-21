import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Ball } from '../src/models/Ball.js';
import { Match } from '../src/models/Match.js';
import { Prediction } from '../src/models/Prediction.js';
import { User } from '../src/models/User.js';
import { seedMatch } from '../src/scripts/seedMatch.js';
import { createSimulator } from '../src/sim/simulator.js';
import { startInMemoryMongo, stopInMemoryMongo } from './helpers/mongo.js';

let mongoServer;

function normal(batRuns) {
  return { extraType: null, batRuns, runningExtras: 0, wicket: null };
}

async function makeUser(idx, name = `Fan ${idx}`) {
  return User.create({
    email: `simfan${idx}@example.com`,
    passwordHash: 'hashed',
    name,
    role: 'fan',
  });
}

describe('Simulator over locking, prediction scoring, and broadcasts', () => {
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
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('locks over 1 and emits over_lock BEFORE ball 1 arrives via onBall', async () => {
    const order = [];
    const sim = createSimulator({
      matchId: 'demo',
      onBall: (ball) => order.push({ kind: 'ball', seq: ball.seq }),
      onEvent: ({ matchId, payload }) => order.push({ kind: payload.type, matchId, payload }),
    });
    await sim.init();

    await sim.bowlOnce(normal(1));

    expect(order[0].kind).toBe('over_lock');
    expect(order[0].matchId).toBe('demo');
    expect(order[0].payload.cycle).toBe(1);
    expect(order[0].payload.innings).toBe(1);
    expect(order[0].payload.lockedOver).toBe(1);
    expect(order[0].payload.nextPredictOver).toBe(2);
    expect(typeof order[0].payload.lockedAt).toBe('string');
    expect(order[1]).toEqual({ kind: 'ball', seq: 1 });

    const match = await Match.findById('demo').lean();
    expect(match.lockedOver).toBe(1);
    expect(match.lockedAt).toBeInstanceOf(Date);
    expect(typeof match.overLocks['1_1']).toBe('number');
  });

  it('wide on ball 1 of over 1 does NOT overwrite lockedAt or emit a second over_lock', async () => {
    const events = [];
    const sim = createSimulator({
      matchId: 'demo',
      onEvent: ({ payload }) => events.push(payload),
    });
    await sim.init();

    await sim.bowlOnce({ extraType: 'wide', batRuns: 0, runningExtras: 0, wicket: null });
    const firstLockMs = sim.getSnapshot().overLocks['1_1'];
    const firstLockIso = events[0].lockedAt;

    await new Promise((r) => setTimeout(r, 15));
    await sim.bowlOnce(normal(2));

    expect(events.filter((e) => e.type === 'over_lock')).toHaveLength(1);
    expect(sim.getSnapshot().overLocks['1_1']).toBe(firstLockMs);
    expect(events[0].lockedAt).toBe(firstLockIso);
  });

  it('restarting the simulator mid-over preserves lockedOver and overLocks', async () => {
    const sim1 = createSimulator({ matchId: 'demo' });
    await sim1.init();
    await sim1.bowlOnce(normal(1));
    await sim1.bowlOnce(normal(2));

    const snap1 = sim1.getSnapshot();
    expect(snap1.lockedOver).toBe(1);
    const lockTs = snap1.overLocks['1_1'];

    const events = [];
    const sim2 = createSimulator({
      matchId: 'demo',
      onEvent: ({ payload }) => events.push(payload),
    });
    await sim2.init();

    const snap2 = sim2.getSnapshot();
    expect(snap2.lockedOver).toBe(1);
    expect(snap2.overLocks['1_1']).toBe(lockTs);

    // Next ball in same over must NOT re-emit over_lock
    await sim2.bowlOnce(normal(0));
    expect(events.filter((e) => e.type === 'over_lock')).toHaveLength(0);
    expect(sim2.getSnapshot().overLocks['1_1']).toBe(lockTs);
  });

  it('fires onBall FIRST on ball 6, then scores predictions, emits over_complete, and emits leaderboard', async () => {
    const user = await makeUser(1, 'Scorer');
    await Prediction.create({
      matchId: 'demo',
      cycle: 1,
      userId: user._id,
      innings: 1,
      over: 1,
      bucket: '6-10',
      createdAt: new Date(Date.now() - 5000),
    });

    const timeline = [];
    const sim = createSimulator({
      matchId: 'demo',
      onBall: (b) => timeline.push({ kind: 'ball', seq: b.seq }),
      onEvent: ({ payload }) => timeline.push({ kind: payload.type, payload }),
    });
    await sim.init();

    // Bowl 5 balls (total 6 runs)
    await sim.bowlOnce(normal(2));
    await sim.bowlOnce(normal(1));
    await sim.bowlOnce(normal(1));
    await sim.bowlOnce(normal(2));
    await sim.bowlOnce(normal(0));

    timeline.length = 0;

    // Ball 6: 2 runs -> over 1 total = 8 -> bucket "6-10" (10 pts)
    await sim.bowlOnce(normal(2));
    await sim.flushScoring();

    expect(timeline.map((t) => t.kind)).toEqual(['ball', 'over_complete', 'leaderboard']);
    expect(timeline[0].seq).toBe(6);
    expect(timeline[1].payload).toEqual({
      type: 'over_complete',
      cycle: 1,
      innings: 1,
      over: 1,
      actualRuns: 8,
      actualBucket: '6-10',
    });
    expect(timeline[2].payload.leaderboard[0]).toMatchObject({
      rank: 1,
      name: 'Scorer',
      points: 10,
      correctCount: 1,
      predictionsCount: 1,
    });
  });

  it('scores mid-over 10th wicket in over 2, voids over 3, and resets lockedOver to null for innings 2', async () => {
    const user = await makeUser(1, 'MidWicketFan');
    const past = new Date(Date.now() - 5000);

    await Prediction.insertMany([
      { matchId: 'demo', cycle: 1, userId: user._id, innings: 1, over: 2, bucket: '0-5', createdAt: past },
      { matchId: 'demo', cycle: 1, userId: user._id, innings: 1, over: 3, bucket: '6-10', createdAt: past },
    ]);

    const events = [];
    const sim = createSimulator({
      matchId: 'demo',
      onEvent: ({ payload }) => events.push(payload),
    });
    await sim.init();

    // 6 wickets in over 1
    for (let i = 0; i < 6; i++) {
      const st = sim.getSnapshot().state;
      await sim.bowlOnce({
        extraType: null,
        batRuns: 0,
        runningExtras: 0,
        wicket: { kind: 'bowled', playerOut: st.squads[st.battingSide][st.strikerIdx] },
      });
    }

    // Over 2: ball 1 -> 2 runs, ball 2 -> 1 run, then 4 wickets (10th wicket on ball 6 of over 2? Use 1 ball of 4 runs? No: 2 runs + 4 wickets = 5 balls!)
    await sim.bowlOnce(normal(2));
    for (let w = 0; w < 4; w++) {
      const st = sim.getSnapshot().state;
      await sim.bowlOnce({
        extraType: null,
        batRuns: 0,
        runningExtras: 0,
        wicket: { kind: 'caught', playerOut: st.squads[st.battingSide][st.strikerIdx] },
      });
    }

    // Now in innings 2; lockedOver reset to null
    await sim.flushScoring();
    expect(sim.getSnapshot().state.innings).toBe(2);
    expect(sim.getSnapshot().lockedOver).toBeNull();
    const match = await Match.findById('demo').lean();
    expect(match.lockedOver).toBeNull();
    expect(match.lockedAt).toBeNull();

    const over2Pred = await Prediction.findOne({ over: 2 }).lean();
    const over3Pred = await Prediction.findOne({ over: 3 }).lean();
    expect(over2Pred.status).toBe('scored');
    expect(over2Pred.points).toBe(10); // 2 runs -> "0-5"
    expect(over3Pred.status).toBe('voided');
  });

  it('winning chase mid-over in innings 2 scores ballDoc.cycle (not cycle+1), voids later overs, and clears overLocks', async () => {
    const user = await makeUser(1, 'Chaser');
    const past = new Date(Date.now() - 5000);

    await Prediction.insertMany([
      { matchId: 'demo', cycle: 1, userId: user._id, innings: 2, over: 1, bucket: '6-10', createdAt: past },
      { matchId: 'demo', cycle: 1, userId: user._id, innings: 2, over: 2, bucket: '11-15', createdAt: past },
    ]);

    const events = [];
    const sim = createSimulator({
      matchId: 'demo',
      onEvent: ({ payload }) => events.push(payload),
    });
    await sim.init();

    // Score 4 runs in innings 1, then lose 10 wickets -> target = 5
    await sim.bowlOnce(normal(4));
    for (let w = 0; w < 10; w++) {
      const st = sim.getSnapshot().state;
      await sim.bowlOnce({
        extraType: null,
        batRuns: 0,
        runningExtras: 0,
        wicket: { kind: 'lbw', playerOut: st.squads[st.battingSide][st.strikerIdx] },
      });
    }

    expect(sim.getSnapshot().state.innings).toBe(2);
    expect(sim.getSnapshot().state.target).toBe(5);

    // Hit 6 on ball 1 of innings 2 over 1 -> wins mid-over, rolls to cycle 2
    await sim.bowlOnce(normal(6));
    await sim.flushScoring();

    expect(sim.getSnapshot().state.cycle).toBe(2);
    expect(sim.getSnapshot().lockedOver).toBeNull();
    expect(sim.getSnapshot().overLocks).toEqual({});

    const match = await Match.findById('demo').lean();
    expect(match.cycle).toBe(2);
    expect(match.overLocks).toEqual({});

    const c1o1 = await Prediction.findOne({ cycle: 1, innings: 2, over: 1 }).lean();
    const c1o2 = await Prediction.findOne({ cycle: 1, innings: 2, over: 2 }).lean();
    expect(c1o1.status).toBe('scored');
    expect(c1o1.points).toBe(10); // 6 runs -> "6-10"
    expect(c1o2.status).toBe('voided');

    const overComplete = events.filter((e) => e.type === 'over_complete').at(-1);
    expect(overComplete).toEqual({
      type: 'over_complete',
      cycle: 1,
      innings: 2,
      over: 1,
      actualRuns: 6,
      actualBucket: '6-10',
    });
  });

  it('Prediction.find failure during over completion does NOT block onBall or future bowlOnce()', async () => {
    const balls = [];
    const sim = createSimulator({
      matchId: 'demo',
      onBall: (b) => balls.push(b),
    });
    await sim.init();

    for (let i = 0; i < 5; i++) {
      await sim.bowlOnce(normal(1));
    }

    vi.spyOn(Prediction, 'find').mockImplementationOnce(() => {
      throw new Error('Prediction DB glitch');
    });

    const ball6 = await sim.bowlOnce(normal(1));
    expect(ball6.seq).toBe(6);
    expect(balls.map((b) => b.seq)).toEqual([1, 2, 3, 4, 5, 6]);

    const ball7 = await sim.bowlOnce(normal(4));
    await sim.flushScoring();
    expect(ball7.seq).toBe(7);
    expect(balls).toHaveLength(7);
  });

  it('keeps next ball on time when end-of-over scoring is slowed to 4s', async () => {
    const ballTimes = [];
    const events = [];
    const sim = createSimulator({
      matchId: 'demo',
      intervalMs: 250,
      onBall: (b) => ballTimes.push({ seq: b.seq, at: Date.now() }),
      onEvent: ({ payload }) => events.push({ type: payload.type, at: Date.now() }),
    });
    await sim.init();

    // Bowl first 5 balls before starting the timed loop
    for (let i = 0; i < 5; i++) {
      await sim.bowlOnce(normal(1));
    }

    // Slow scoring down to 4 full seconds
    vi.spyOn(Prediction, 'find').mockImplementationOnce(() => ({
      lean: async () => {
        await new Promise((resolve) => setTimeout(resolve, 4000));
        return [];
      },
    }));

    sim.start();

    // Wait for ball 7 (one ball AFTER the slow over-1 completion on ball 6)
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(
        () => reject(new Error('Ball 7 did not arrive on time')),
        2000
      );
      const check = setInterval(() => {
        if (ballTimes.some((b) => b.seq === 7)) {
          clearInterval(check);
          clearTimeout(timeout);
          resolve();
        }
      }, 25);
    });

    const b6 = ballTimes.find((b) => b.seq === 6);
    const b7 = ballTimes.find((b) => b.seq === 7);
    expect(b7.at - b6.at).toBeLessThan(1000);
    // Scoring is still running in the background queue when ball 7 arrives
    expect(events.some((e) => e.type === 'over_complete')).toBe(false);

    // Graceful shutdown waits for the queued scoring job to finish cleanly
    await sim.stop();
    expect(events.some((e) => e.type === 'over_complete')).toBe(true);
  });
});
