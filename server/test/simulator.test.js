import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Ball } from '../src/models/Ball.js';
import { Match } from '../src/models/Match.js';
import { seedMatch } from '../src/scripts/seedMatch.js';
import { createSimulator } from '../src/sim/simulator.js';
import { startInMemoryMongo, stopInMemoryMongo } from './helpers/mongo.js';

let mongoServer;

describe('Simulator (single writer, save-first, self-healing)', () => {
  beforeAll(async () => {
    mongoServer = await startInMemoryMongo();
    await Promise.all([Match.init(), Ball.init()]);
  });

  afterAll(async () => {
    await stopInMemoryMongo(mongoServer);
  });

  beforeEach(async () => {
    await Promise.all([Match.deleteMany({}), Ball.deleteMany({})]);
    await seedMatch();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('throws a clear message on init() when the match is missing', async () => {
    await Match.deleteMany({});
    const sim = createSimulator({ matchId: 'demo' });
    await expect(sim.init()).rejects.toThrow(/npm run seed:match/);
  });

  it('serializes concurrent bowlOnce() calls into strictly sequential unique seq numbers', async () => {
    const broadcast = [];
    const sim = createSimulator({
      matchId: 'demo',
      onBall: (b) => broadcast.push(b),
    });
    await sim.init();

    const results = await Promise.all([
      sim.bowlOnce({ extraType: null, batRuns: 1, runningExtras: 0, wicket: null }),
      sim.bowlOnce({ extraType: null, batRuns: 2, runningExtras: 0, wicket: null }),
      sim.bowlOnce({ extraType: null, batRuns: 4, runningExtras: 0, wicket: null }),
    ]);

    expect(results.map((r) => r.seq)).toEqual([1, 2, 3]);
    expect(broadcast.map((b) => b.seq)).toEqual([1, 2, 3]);

    const stored = await Ball.find({ matchId: 'demo' }).sort({ seq: 1 }).lean();
    expect(stored.map((b) => b.seq)).toEqual([1, 2, 3]);

    const match = await Match.findById('demo').lean();
    expect(match.lastSeq).toBe(3);
  });

  it('does not broadcast or advance in-memory seq when Ball.create fails', async () => {
    const onBall = vi.fn();
    const sim = createSimulator({ matchId: 'demo', onBall });
    await sim.init();

    vi.spyOn(Ball, 'create').mockRejectedValueOnce(new Error('DB write failed'));

    await expect(
      sim.bowlOnce({ extraType: null, batRuns: 4, runningExtras: 0, wicket: null })
    ).rejects.toThrow(/DB write failed/);

    expect(onBall).not.toHaveBeenCalled();
    expect(sim.getSnapshot().lastSeq).toBe(0);
    expect(sim.getSnapshot().state.runs).toBe(0);

    // Next ball still succeeds cleanly with seq 1
    const ok = await sim.bowlOnce({ extraType: null, batRuns: 1, runningExtras: 0, wicket: null });
    expect(ok.seq).toBe(1);
    expect(onBall).toHaveBeenCalledTimes(1);
  });

  it('self-heals after partial failure (Ball.create succeeds, Match.updateOne fails once) with no E11000', async () => {
    const onBall = vi.fn();
    const sim = createSimulator({ matchId: 'demo', onBall });
    await sim.init();

    // Bowl ball 1 first so over 1 is already locked before installing the mock
    await sim.bowlOnce({ extraType: null, batRuns: 0, runningExtras: 0, wicket: null });
    onBall.mockClear();

    const realUpdateOne = Match.updateOne.bind(Match);
    const updateSpy = vi
      .spyOn(Match, 'updateOne')
      .mockRejectedValueOnce(new Error('Transient match update failure'));

    await expect(
      sim.bowlOnce({ extraType: null, batRuns: 4, runningExtras: 0, wicket: null })
    ).rejects.toThrow(/Transient match update failure/);

    // Must NOT broadcast or mutate in-memory state on partial failure
    expect(onBall).not.toHaveBeenCalled();
    expect(sim.getSnapshot().lastSeq).toBe(1);
    expect(sim.getSnapshot().needsResync).toBe(true);

    // Ball 2 IS persisted in MongoDB even though Match.updateOne failed
    const persistedAfterFail = await Ball.find({ matchId: 'demo' }).sort({ seq: 1 }).lean();
    expect(persistedAfterFail.map((b) => b.seq)).toEqual([1, 2]);

    // Restore updateOne and bowl again — must resync and write seq 3 (no E11000!)
    updateSpy.mockImplementation(realUpdateOne);

    const next = await sim.bowlOnce({ extraType: null, batRuns: 2, runningExtras: 0, wicket: null });
    expect(next.seq).toBe(3);
    expect(next.score.runs).toBe(6); // 4 from seq 2 + 2 from seq 3
    expect(sim.getSnapshot().needsResync).toBe(false);
    expect(onBall).toHaveBeenCalledTimes(1);
    expect(onBall.mock.calls[0][0].seq).toBe(3);

    const match = await Match.findById('demo').lean();
    expect(match.lastSeq).toBe(3);
  });

  it('rebuilds exact score, strike, cycle, and lastSeq on restart after wides and no-balls', async () => {
    const events = [
      { extraType: null, batRuns: 4, runningExtras: 0, wicket: null },
      { extraType: 'wide', batRuns: 0, runningExtras: 1, wicket: null }, // 2 extras, swaps strike
      { extraType: null, batRuns: 1, runningExtras: 0, wicket: null }, // swaps back
      { extraType: 'noball', batRuns: 4, runningExtras: 0, wicket: null }, // 1 penalty + 4 bat, keeps strike
      { extraType: 'noball', batRuns: 1, runningExtras: 0, wicket: null }, // 1 penalty + 1 bat, swaps strike
      { extraType: 'bye', batRuns: 0, runningExtras: 1, wicket: null }, // swaps strike
      { extraType: null, batRuns: 2, runningExtras: 0, wicket: null },
      { extraType: null, batRuns: 6, runningExtras: 0, wicket: null },
    ];

    const sim1 = createSimulator({ matchId: 'demo' });
    await sim1.init();

    for (const ev of events) {
      await sim1.bowlOnce(ev);
    }
    const snap1 = sim1.getSnapshot();
    expect(snap1.lastSeq).toBe(8);

    // Brand-new simulator instance simulating a server restart
    const sim2 = createSimulator({ matchId: 'demo' });
    await sim2.init();
    const snap2 = sim2.getSnapshot();

    expect(snap2.lastSeq).toBe(snap1.lastSeq);
    expect(snap2.state.cycle).toBe(snap1.state.cycle);
    expect(snap2.state.runs).toBe(snap1.state.runs);
    expect(snap2.state.extras).toBe(snap1.state.extras);
    expect(snap2.state.wickets).toBe(snap1.state.wickets);
    expect(snap2.state.legalBalls).toBe(snap1.state.legalBalls);
    expect(snap2.state.strikerIdx).toBe(snap1.state.strikerIdx);
    expect(snap2.state.nonStrikerIdx).toBe(snap1.state.nonStrikerIdx);
    expect(snap2.state.bowlerIdx).toBe(snap1.state.bowlerIdx);

    const ninth = await sim2.bowlOnce({
      extraType: null,
      batRuns: 1,
      runningExtras: 0,
      wicket: null,
    });
    expect(ninth.seq).toBe(9);
  });

  it('passes matchId to onBall while keeping the returned message clean', async () => {
    const received = [];
    const sim = createSimulator({
      matchId: 'demo',
      onBall: (ball) => received.push(ball),
    });
    await sim.init();

    const returned = await sim.bowlOnce({
      extraType: null,
      batRuns: 6,
      runningExtras: 0,
      wicket: null,
    });

    expect(received).toHaveLength(1);
    expect(received[0].matchId).toBe('demo');
    expect(received[0].type).toBe('ball');
    expect(received[0].seq).toBe(1);

    expect('matchId' in returned).toBe(false);
    expect('_id' in returned).toBe(false);
    expect('__v' in returned).toBe(false);
    expect('createdAt' in returned).toBe(false);
  });

  it('rolls into cycle + 1 on match completion while seq keeps incrementing forever', async () => {
    const cycles = [];
    const sim = createSimulator({
      matchId: 'demo',
      onCycle: (c) => cycles.push(c),
    });
    await sim.init();

    // Score 4 runs, then lose 10 wickets in innings 1 -> target is 5
    await sim.bowlOnce({ extraType: null, batRuns: 4, runningExtras: 0, wicket: null });
    for (let w = 0; w < 10; w++) {
      const snap = sim.getSnapshot();
      const playerOut = snap.state.squads[snap.state.battingSide][snap.state.strikerIdx];
      await sim.bowlOnce({
        extraType: null,
        batRuns: 0,
        runningExtras: 0,
        wicket: { kind: 'bowled', playerOut },
      });
    }

    expect(sim.getSnapshot().state.innings).toBe(2);
    expect(sim.getSnapshot().state.target).toBe(5);
    expect(sim.getSnapshot().lastSeq).toBe(11);

    // Hit a 6 to win innings 2 and trigger cycle rollover
    const winBall = await sim.bowlOnce({
      extraType: null,
      batRuns: 6,
      runningExtras: 0,
      wicket: null,
    });
    expect(winBall.seq).toBe(12);
    expect(cycles).toEqual([2]);
    expect(sim.getSnapshot().state.cycle).toBe(2);
    expect(sim.getSnapshot().state.innings).toBe(1);
    expect(sim.getSnapshot().lastSeq).toBe(12);

    // First ball of cycle 2 continues at seq 13
    const nextCycleBall = await sim.bowlOnce({
      extraType: null,
      batRuns: 1,
      runningExtras: 0,
      wicket: null,
    });
    expect(nextCycleBall.seq).toBe(13);

    const stored = await Ball.findOne({ matchId: 'demo', seq: 13 }).lean();
    expect(stored.cycle).toBe(2);
  });

  function createFakeClock() {
    let currentMs = 1_000_000;
    let nextId = 1;
    const pending = new Map(); // id -> { fn, delayMs, runAt }
    const scheduledDelays = [];

    return {
      now: () => currentMs,
      advance: (ms) => {
        currentMs += ms;
      },
      pendingCount: () => pending.size,
      scheduledDelays,
      setTimeoutFn: (fn, delayMs) => {
        const id = nextId++;
        pending.set(id, { fn, delayMs, runAt: currentMs + delayMs });
        scheduledDelays.push(delayMs);
        return id;
      },
      clearTimeoutFn: (id) => {
        pending.delete(id);
      },
      async runNext() {
        if (pending.size === 0) return false;
        const [id, task] = pending.entries().next().value;
        pending.delete(id);
        currentMs = task.runAt;
        await task.fn();
        return true;
      },
    };
  }

  it('start() is idempotent and stop() cleans up the timer safely', async () => {
    const clock = createFakeClock();
    const onBall = vi.fn();
    const sim = createSimulator({
      matchId: 'demo',
      intervalMs: 40,
      onBall,
      now: clock.now,
      setTimeoutFn: clock.setTimeoutFn,
      clearTimeoutFn: clock.clearTimeoutFn,
    });
    await sim.init();

    sim.start();
    sim.start(); // second call must be a no-op
    expect(clock.pendingCount()).toBe(1);
    expect(clock.scheduledDelays).toEqual([40]);

    expect(await clock.runNext()).toBe(true);
    expect(onBall).toHaveBeenCalledTimes(1);
    expect(clock.pendingCount()).toBe(1);

    await sim.stop();
    expect(clock.pendingCount()).toBe(0);

    // Ensure no further bowls fire after stop()
    expect(await clock.runNext()).toBe(false);
    expect(onBall).toHaveBeenCalledTimes(1);
  });

  it('supports random intervalMinMs/intervalMaxMs pacing without overlapping ticks', async () => {
    const clock = createFakeClock();
    const startedAt = [];
    const sim = createSimulator({
      matchId: 'demo',
      intervalMinMs: 40,
      intervalMaxMs: 60,
      rng: () => 0.5, // deterministically picks 50ms
      now: clock.now,
      setTimeoutFn: clock.setTimeoutFn,
      clearTimeoutFn: clock.clearTimeoutFn,
      onBall: () => {
        startedAt.push(clock.now());
        // Simulate 20ms spent persisting/broadcasting inside tick 1 only.
        if (startedAt.length === 1) {
          clock.advance(20);
        }
      },
    });
    expect(sim.intervalMinMs).toBe(40);
    expect(sim.intervalMaxMs).toBe(60);
    await sim.init();

    sim.start();
    expect(clock.scheduledDelays).toEqual([50]);

    await clock.runNext(); // fires at 1_000_050, advances 20ms -> schedules next in 30ms
    await clock.runNext(); // fires at 1_000_100, elapsed 0ms -> schedules next in 50ms
    await clock.runNext(); // fires at 1_000_150
    await sim.stop();

    expect(clock.pendingCount()).toBe(0);
    expect(clock.scheduledDelays).toEqual([50, 30, 50, 50]);
    expect(startedAt).toEqual([1_000_050, 1_000_100, 1_000_150]);
  });
});
