import EventEmitter from 'node:events';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { MongoMemoryServer } from 'mongodb-memory-server';
import mongoose from 'mongoose';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { Ball } from '../src/models/Ball.js';
import { Match } from '../src/models/Match.js';
import { createRedisSlidingWindowStore, SLIDING_WINDOW_LUA } from '../src/middleware/rateLimit.js';
import {
  CHANNEL_BALL,
  CHANNEL_CMD_SIMULATE,
  CHANNEL_EVENT,
  MAX_BACKFILL_BALLS,
  createPubSub,
} from '../src/realtime/pubsub.js';
import { RELEASE_LUA, RENEW_LUA, createLeaderElection } from '../src/sim/leader.js';
import { createSimulator } from '../src/sim/simulator.js';
import { DEMO_MATCH_SEED } from '../src/scripts/seedMatch.js';

const TEST_JWT_SECRET = 'cluster-test-jwt-secret-key-32-chars-min!!';

// Minimal in-memory fake Redis supporting pub/sub, NX PX locks, Lua evals, and ZSET rate limiting.
function createFakeRedisBus() {
  const kv = new Map(); // key -> value
  const zsets = new Map(); // key -> Map<member, score>
  const subscribers = new Set();

  function createClient() {
    const emitter = new EventEmitter();
    const subscribed = new Set();

    emitter.set = async (key, value, ...args) => {
      const hasNx = args.includes('NX');
      if (hasNx && kv.has(key)) return null;
      kv.set(key, value);
      return 'OK';
    };

    emitter.get = async (key) => kv.get(key) ?? null;

    emitter.eval = async (script, numKeys, ...rest) => {
      const keys = rest.slice(0, numKeys);
      const argv = rest.slice(numKeys);

      if (script === RENEW_LUA) {
        return kv.get(keys[0]) === argv[0] ? 1 : 0;
      }
      if (script === RELEASE_LUA) {
        if (kv.get(keys[0]) === argv[0]) {
          kv.delete(keys[0]);
          return 1;
        }
        return 0;
      }
      if (script === SLIDING_WINDOW_LUA) {
        const key = keys[0];
        const now = Number(argv[0]);
        const windowMs = Number(argv[1]);
        const limit = Number(argv[2]);
        const member = argv[3];
        const cutoff = now - windowMs;

        let map = zsets.get(key);
        if (!map) {
          map = new Map();
          zsets.set(key, map);
        }
        for (const [m, score] of map.entries()) {
          if (score <= cutoff) map.delete(m);
        }
        if (map.size >= limit) {
          const scores = Array.from(map.values()).sort((a, b) => a - b);
          const oldest = scores[0] ?? now;
          return [0, 0, Math.max(1, oldest + windowMs - now)];
        }
        map.set(member, now);
        return [1, limit - map.size, 0];
      }
      throw new Error('Unknown Lua script in fake Redis');
    };

    emitter.subscribe = async (...channels) => {
      for (const ch of channels) subscribed.add(ch);
      subscribers.add(emitter);
    };

    emitter.publish = async (channel, message) => {
      let count = 0;
      for (const sub of subscribers) {
        if (sub._subscribed.has(channel)) {
          count += 1;
          sub.emit('message', channel, message);
        }
      }
      return count;
    };

    emitter.quit = async () => {
      subscribers.delete(emitter);
    };

    emitter._subscribed = subscribed;
    return emitter;
  }

  return { kv, zsets, createClient };
}

function makeBallDoc(seq, innings = 1, over = 1, ball = 1) {
  return {
    matchId: 'demo',
    cycle: 1,
    seq,
    ts: 1_700_000_000_000 + seq * 1000,
    innings,
    over,
    ball,
    legal: true,
    runs: 1,
    batRuns: 1,
    extraType: null,
    extraRuns: 0,
    wicket: null,
    batter: 'A. Rao',
    bowler: 'K. Singh',
    commentary: `Ball ${seq}`,
    score: { runs: seq, wickets: 0, overs: `${over - 1}.${ball}`, runRate: 6 },
    createdAt: new Date(1_700_000_000_000 + seq * 1000),
  };
}

describe('Leader election (atomic ownership & fail-closed)', () => {
  it('acquires, renews only for owner, steps down on lock loss, and fails closed on Redis error/disconnect', async () => {
    const bus = createFakeRedisBus();
    const r1 = bus.createClient();
    const r2 = bus.createClient();

    const onAcquire1 = vi.fn(async () => {});
    const onLose1 = vi.fn(async () => {});
    const onAcquire2 = vi.fn(async () => {});

    const l1 = createLeaderElection({
      redis: r1,
      instanceId: 'api-1',
      onAcquire: onAcquire1,
      onLose: onLose1,
    });
    const l2 = createLeaderElection({
      redis: r2,
      instanceId: 'api-2',
      onAcquire: onAcquire2,
    });

    await l1.tick();
    await l2.tick();
    expect(l1.isLeader()).toBe(true);
    expect(l2.isLeader()).toBe(false);
    expect(onAcquire1).toHaveBeenCalledTimes(1);
    expect(onAcquire2).not.toHaveBeenCalled();

    // Renewal succeeds for owner
    await l1.tick();
    expect(l1.isLeader()).toBe(true);

    // If another instance hijacks the lock key, renewal returns 0 and l1 loses leadership immediately.
    bus.kv.set('krikbuzz:leader:demo', 'api-2');
    await l1.tick();
    expect(l1.isLeader()).toBe(false);
    expect(onLose1).toHaveBeenCalledTimes(1);

    // l1.stop() MUST NOT delete api-2's lock (atomic owner check in RELEASE_LUA)
    await l1.stop();
    expect(bus.kv.get('krikbuzz:leader:demo')).toBe('api-2');

    // Redis disconnect/error triggers fail-closed stop immediately
    const onLose2 = vi.fn(async () => {});
    bus.kv.delete('krikbuzz:leader:demo');
    const l3 = createLeaderElection({
      redis: r2,
      instanceId: 'api-2',
      onLose: onLose2,
    });
    await l3.tick();
    expect(l3.isLeader()).toBe(true);
    r2.emit('reconnecting');
    await new Promise((r) => setImmediate(r));
    expect(l3.isLeader()).toBe(false);
    expect(onLose2).toHaveBeenCalledTimes(1);
  });

  it('aborts startup cleanly if lock lapses during async simulator init', async () => {
    const bus = createFakeRedisBus();
    const r = bus.createClient();
    const started = vi.fn();
    const stopped = vi.fn();

    let elect;
    elect = createLeaderElection({
      redis: r,
      instanceId: 'api-1',
      onAcquire: async ({ isLeader }) => {
        // Simulate lock loss while awaiting DB init
        r.emit('close');
        await new Promise((res) => setImmediate(res));
        if (!isLeader()) return;
        started();
      },
      onLose: stopped,
    });

    await elect.tick();
    expect(started).not.toHaveBeenCalled();
    expect(stopped).toHaveBeenCalledTimes(1);
    expect(elect.isLeader()).toBe(false);
  });
});

describe('Distributed Redis sliding-window rate limiter', () => {
  it('assigns unique Lua members so same-millisecond requests are never collapsed', async () => {
    const bus = createFakeRedisBus();
    const redis = bus.createClient();
    const store = createRedisSlidingWindowStore(redis);
    const sameTs = 1_700_000_000_000;

    // 5 identical-millisecond calls with limit 5 must all be allowed (5 distinct ZSET members).
    for (let i = 0; i < 5; i += 1) {
      const res = await store.check('chat:demo:user1', {
        limit: 5,
        windowMs: 10_000,
        now: sameTs,
      });
      expect(res.allowed).toBe(true);
      expect(res.remaining).toBe(4 - i);
    }

    expect(bus.zsets.get('kb:rl:chat:demo:user1').size).toBe(5);

    // 6th call at same timestamp must be rejected
    const blocked = await store.check('chat:demo:user1', {
      limit: 5,
      windowMs: 10_000,
      now: sameTs,
    });
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterMs).toBeGreaterThanOrEqual(1);
  });
});

describe('Redis Pub/Sub gap backfill, single fan-out, and follower /simulate forwarding', () => {
  let mongod;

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
      cycle: 1,
      lastSeq: 0,
      teams: {
        home: { name: 'Mumbai Meteors', shortName: 'MM' },
        away: { name: 'Jaipur Thunder', shortName: 'JT' },
      },
      squads: { home: ['A. Rao'], away: ['K. Singh'] },
    });
  });

  it('skips boot-time flood on first ball, serializes gap backfill in order, ignores dupes, and caps at 100', async () => {
    const bus = createFakeRedisBus();
    const docs = [];
    for (let seq = 1; seq <= 12; seq += 1) {
      docs.push(makeBallDoc(seq, 1, Math.floor((seq - 1) / 6) + 1, ((seq - 1) % 6) + 1));
    }
    await Ball.insertMany(docs);

    const delivered = [];
    const ps = createPubSub({
      redisUrl: 'redis://fake',
      instanceId: 'api-1',
      createClient: bus.createClient,
      onBall: (b) => delivered.push(b.seq),
      BallModel: Ball,
    });
    await ps.init();

    // First ball arrives at seq 10 -> MUST NOT backfill 1..9 on boot!
    await ps.processMessage(CHANNEL_BALL, JSON.stringify({ matchId: 'demo', seq: 10 }));
    expect(delivered).toEqual([10]);

    // Stale/duplicate seq 9 and 10 -> ignored
    await ps.processMessage(CHANNEL_BALL, JSON.stringify({ matchId: 'demo', seq: 9 }));
    await ps.processMessage(CHANNEL_BALL, JSON.stringify({ matchId: 'demo', seq: 10 }));
    expect(delivered).toEqual([10]);

    // Gap arrives at seq 13 -> backfills 11, 12 from MongoDB then emits 13 in strict order!
    const p1 = ps.processMessage(CHANNEL_BALL, JSON.stringify({ matchId: 'demo', seq: 13 }));
    const p2 = ps.processMessage(CHANNEL_BALL, JSON.stringify({ matchId: 'demo', seq: 14 }));
    await Promise.all([p1, p2]);
    expect(delivered).toEqual([10, 11, 12, 13, 14]);

    // Huge gap (>100) logs warning and caps backfill
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await ps.processMessage(
      CHANNEL_BALL,
      JSON.stringify({ matchId: 'demo', seq: 14 + MAX_BACKFILL_BALLS + 5 })
    );
    expect(warnSpy).toHaveBeenCalled();
    warnSpy.mockRestore();

    await ps.close();
  });

  it('forwards /simulate from follower to leader, propagates 404 errors, times out with 503, and avoids double fanOut', async () => {
    const bus = createFakeRedisBus();
    const leaderBalls = [];
    const followerBalls = [];

    const leaderPs = createPubSub({
      redisUrl: 'redis://fake',
      instanceId: 'api-1',
      createClient: bus.createClient,
      onBall: (b) => leaderBalls.push(b.seq),
      onSimulateCommand: async (cmd) => {
        if (cmd.matchId === 'unknown') {
          const err = new Error('Match not found');
          err.status = 404;
          throw err;
        }
        const ball = { type: 'ball', matchId: 'demo', seq: 42 };
        // Publish solely to Redis — subscriber delivers ONCE on leader and follower.
        await leaderPs.publishBall(ball);
        return { handled: true, status: 201, ball };
      },
    });
    const followerPs = createPubSub({
      redisUrl: 'redis://fake',
      instanceId: 'api-2',
      createClient: bus.createClient,
      onBall: (b) => followerBalls.push(b.seq),
      onSimulateCommand: async () => ({ handled: false }),
    });

    await leaderPs.init();
    await followerPs.init();

    const fakeFollowerLeader = { isLeader: () => false };
    const app = createApp({
      jwtSecret: TEST_JWT_SECRET,
      leader: fakeFollowerLeader,
      pubsub: followerPs,
    });

    const adminSignup = await request(app)
      .post('/api/auth/signup')
      .send({ name: 'Admin', email: 'admin@example.com', password: 'Password123!' });
    await mongoose.connection.collection('users').updateOne(
      { _id: new mongoose.Types.ObjectId(adminSignup.body.user.id) },
      { $set: { role: 'admin' } }
    );
    const adminLogin = await request(app)
      .post('/api/auth/login')
      .send({ email: 'admin@example.com', password: 'Password123!' });
    const adminToken = adminLogin.body.token;

    // 201 forwarded ball arrives on both leader and follower ONCE each (no double fanOut)
    const ok = await request(app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(ok.status).toBe(201);
    expect(ok.body).toEqual({ type: 'ball', matchId: 'demo', seq: 42 });

    await new Promise((r) => setImmediate(r));
    expect(leaderBalls).toEqual([42]);
    expect(followerBalls).toEqual([42]);

    // Propagated 404 from leader
    await expect(followerPs.sendSimulateCommand('unknown')).rejects.toMatchObject({
      status: 404,
      message: 'Match not found',
    });

    // Timeout returns 503 when no leader responds
    await leaderPs.close();
    await expect(
      followerPs.sendSimulateCommand('demo', { timeoutMs: 30 })
    ).rejects.toMatchObject({ status: 503 });

    // Confirm event channel fan-out works cleanly
    const evts = [];
    const sub2 = createPubSub({
      redisUrl: 'redis://fake',
      instanceId: 'api-3',
      createClient: bus.createClient,
      onEvent: (mId, p) => evts.push({ mId, p }),
    });
    await sub2.init();
    await followerPs.publishEvent('demo', { type: 'chat', message: { id: '1', text: 'hi' } });
    expect(evts).toEqual([{ mId: 'demo', p: { type: 'chat', message: { id: '1', text: 'hi' } } }]);

    await sub2.close();
    await followerPs.close();
  });

  it('guards E11000 duplicate ball insert in simulator cleanly without crashing or broadcasting', async () => {
    const onBall = vi.fn();
    const onDuplicateKey = vi.fn();

    const sim = createSimulator({
      matchId: 'demo',
      onBall,
      onDuplicateKey,
    });
    await sim.init();
    await Ball.init();

    // Another writer sneaks in seq 1 before our bowlOnce() writes!
    await Ball.create(makeBallDoc(1, 1, 1, 1));

    await expect(sim.bowlOnce()).rejects.toMatchObject({ code: 11000 });
    expect(onBall).not.toHaveBeenCalled();
    expect(onDuplicateKey).toHaveBeenCalledTimes(1);
    await sim.stop();
  });

  it('auto-resyncs and keeps running after E11000 in single-instance mode (rolling deploys)', async () => {
    await Match.deleteMany({});
    await Match.create(DEMO_MATCH_SEED);
    const onBall = vi.fn();
    const oldSim = createSimulator({
      matchId: 'demo',
      intervalMs: 60_000,
    });
    const newSim = createSimulator({
      matchId: 'demo',
      intervalMs: 60_000,
      onBall,
    });
    await oldSim.init();
    await newSim.init();
    await Ball.init();
    newSim.start();

    // Another overlapping container writes seq 1 first during a rolling deploy.
    const first = await oldSim.bowlOnce();
    expect(first.seq).toBe(1);

    await expect(newSim.bowlOnce()).rejects.toMatchObject({ code: 11000 });
    expect(onBall).not.toHaveBeenCalled();
    expect(newSim.getSnapshot().needsResync).toBe(true);
    expect(newSim.getSnapshot().running).toBe(true);

    // Next tick resyncs cleanly from MongoDB and continues bowling seq 2.
    const next = await newSim.bowlOnce();
    expect(next.seq).toBe(2);
    expect(newSim.getSnapshot().needsResync).toBe(false);
    expect(newSim.getSnapshot().running).toBe(true);
    expect(onBall).toHaveBeenCalledTimes(1);
    await oldSim.stop();
    await newSim.stop();
  });
});
