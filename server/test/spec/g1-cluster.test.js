import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test, vi } from 'vitest';
import {
  SLIDING_WINDOW_LUA,
  createRedisSlidingWindowStore,
} from '../../src/middleware/rateLimit.js';
import {
  CHANNEL_BALL,
  CHANNEL_CMD_SIMULATE,
  CHANNEL_EVENT,
  MAX_BACKFILL_BALLS,
  createPubSub,
} from '../../src/realtime/pubsub.js';
import {
  RELEASE_LUA,
  RENEW_LUA,
  createLeaderElection,
} from '../../src/sim/leader.js';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

function createFakeRedisBus() {
  const channels = new Map();
  const kv = new Map();
  const zsets = new Map();

  function makeClient() {
    const emitter = new EventEmitter();
    const subscribed = new Set();

    return Object.assign(emitter, {
      status: 'ready',
      async set(key, value, ...args) {
        const hasNx = args.includes('NX');
        if (hasNx && kv.has(key)) return null;
        kv.set(key, String(value));
        return 'OK';
      },
      async get(key) {
        return kv.get(key) ?? null;
      },
      async eval(script, numKeys, key, ...args) {
        if (script === RENEW_LUA) {
          return kv.get(key) === String(args[0]) ? 1 : 0;
        }
        if (script === RELEASE_LUA) {
          if (kv.get(key) === String(args[0])) {
            kv.delete(key);
            return 1;
          }
          return 0;
        }
        if (script === SLIDING_WINDOW_LUA) {
          const now = Number(args[0]);
          const windowMs = Number(args[1]);
          const limit = Number(args[2]);
          const member = String(args[3]);
          const cutoff = now - windowMs;

          let entries = (zsets.get(key) ?? []).filter((e) => e.score > cutoff);
          if (entries.length >= limit) {
            const oldest = entries[0]?.score ?? now;
            zsets.set(key, entries);
            return [0, 0, Math.max(1, oldest + windowMs - now)];
          }
          entries.push({ score: now, member });
          zsets.set(key, entries);
          return [1, limit - entries.length, 0];
        }
        throw new Error('Unknown Lua script');
      },
      async subscribe(...chs) {
        for (const channel of chs) {
          subscribed.add(channel);
          if (!channels.has(channel)) channels.set(channel, new Set());
          channels.get(channel).add(emitter);
        }
      },
      async publish(channel, message) {
        const listeners = channels.get(channel) ?? new Set();
        for (const sub of listeners) {
          queueMicrotask(() => sub.emit('message', channel, message));
        }
        return listeners.size;
      },
      async quit() {
        for (const ch of subscribed) {
          channels.get(ch)?.delete(emitter);
        }
        subscribed.clear();
        emitter.status = 'end';
      },
    });
  }

  return { makeClient, kv, zsets };
}

describe('G1 Spec: Multi-Instance Scaling, Failover & Distributed Rate Limiting', () => {
  describe('Leader election & fail-closed behavior (12 cases)', () => {
    test('acquires lock with NX and blocks competing instance', async () => {
      const bus = createFakeRedisBus();
      const acquired = [];
      const l1 = createLeaderElection({
        redis: bus.makeClient(),
        instanceId: 'api-1',
        renewMs: 60_000,
        onAcquire: async () => acquired.push('api-1'),
      });
      const l2 = createLeaderElection({
        redis: bus.makeClient(),
        instanceId: 'api-2',
        renewMs: 60_000,
        onAcquire: async () => acquired.push('api-2'),
      });

      await l1.tick();
      await l2.tick();
      expect(l1.isLeader()).toBe(true);
      expect(l2.isLeader()).toBe(false);
      expect(acquired).toEqual(['api-1']);
      await l1.stop();
      await l2.stop();
    });

    test('second instance takes over immediately after leader releases lock', async () => {
      const bus = createFakeRedisBus();
      const l1 = createLeaderElection({ redis: bus.makeClient(), instanceId: 'api-1', renewMs: 60_000 });
      const l2 = createLeaderElection({ redis: bus.makeClient(), instanceId: 'api-2', renewMs: 60_000 });
      await l1.tick();
      expect(l1.isLeader()).toBe(true);
      await l1.stop();
      expect(l1.isLeader()).toBe(false);
      await l2.tick();
      expect(l2.isLeader()).toBe(true);
      await l2.stop();
    });

    test('Lua RENEW rejects non-owner and succeeds for owner', async () => {
      const bus = createFakeRedisBus();
      const client = bus.makeClient();
      await client.set('krikbuzz:leader:demo', 'api-1', 'NX', 'PX', 10_000);
      expect(await client.eval(RENEW_LUA, 1, 'krikbuzz:leader:demo', 'api-2', 10_000)).toBe(0);
      expect(await client.eval(RENEW_LUA, 1, 'krikbuzz:leader:demo', 'api-1', 10_000)).toBe(1);
    });

    test('Lua RELEASE refuses non-owner and deletes for owner', async () => {
      const bus = createFakeRedisBus();
      const client = bus.makeClient();
      await client.set('krikbuzz:leader:demo', 'api-1', 'NX', 'PX', 10_000);
      expect(await client.eval(RELEASE_LUA, 1, 'krikbuzz:leader:demo', 'api-2')).toBe(0);
      expect(await client.get('krikbuzz:leader:demo')).toBe('api-1');
      expect(await client.eval(RELEASE_LUA, 1, 'krikbuzz:leader:demo', 'api-1')).toBe(1);
      expect(await client.get('krikbuzz:leader:demo')).toBeNull();
    });

    test.each(['error', 'end', 'close', 'reconnecting'])(
      'fails closed (calls onLose) on Redis "%s" event',
      async (eventName) => {
        const bus = createFakeRedisBus();
        const redis = bus.makeClient();
        const onLose = vi.fn(async () => {});
        const leader = createLeaderElection({ redis, instanceId: 'api-1', renewMs: 60_000, onLose });
        await leader.tick();
        expect(leader.isLeader()).toBe(true);

        redis.emit(eventName, new Error('simulated drop'));
        await new Promise((r) => setTimeout(r, 20));
        expect(leader.isLeader()).toBe(false);
        expect(onLose).toHaveBeenCalledTimes(1);
        await leader.stop();
      }
    );

    test('loses leadership when renewal sees lock stolen by another instance', async () => {
      const bus = createFakeRedisBus();
      const redis = bus.makeClient();
      const onLose = vi.fn(async () => {});
      const leader = createLeaderElection({ redis, instanceId: 'api-1', renewMs: 60_000, onLose });
      await leader.tick();
      bus.kv.set('krikbuzz:leader:demo', 'api-2');
      await leader.tick();
      expect(leader.isLeader()).toBe(false);
      expect(onLose).toHaveBeenCalledTimes(1);
      await leader.stop();
    });

    test('re-checks lock ownership if stop() runs during async onAcquire', async () => {
      const bus = createFakeRedisBus();
      let resolveAcquire;
      const leader = createLeaderElection({
        redis: bus.makeClient(),
        instanceId: 'api-1',
        renewMs: 60_000,
        onAcquire: () => new Promise((r) => { resolveAcquire = r; }),
      });
      const tickP = leader.tick();
      await new Promise((r) => setTimeout(r, 10));
      bus.kv.set('krikbuzz:leader:demo', 'api-2');
      resolveAcquire();
      await tickP;
      await leader.stop();
      expect(leader.isLeader()).toBe(false);
    });

    test('Lua scripts contain atomic GET ownership checks', () => {
      expect(RENEW_LUA).toContain('redis.call("GET", KEYS[1]) == ARGV[1]');
      expect(RELEASE_LUA).toContain('redis.call("GET", KEYS[1]) == ARGV[1]');
    });

    test('non-owner stop() never removes another leader lock', async () => {
      const bus = createFakeRedisBus();
      const l1 = createLeaderElection({ redis: bus.makeClient(), instanceId: 'api-1', renewMs: 60_000 });
      const l2 = createLeaderElection({ redis: bus.makeClient(), instanceId: 'api-2', renewMs: 60_000 });
      await l1.tick();
      await l2.tick();
      await l2.stop();
      expect(bus.kv.get('krikbuzz:leader:demo')).toBe('api-1');
      await l1.stop();
    });
  });

  describe('Distributed Redis sliding-window rate limiter (25 cases)', () => {
    test('Lua script enforces unique members and atomic ZREMRANGEBYSCORE/ZCARD/ZADD/PEXPIRE', () => {
      expect(SLIDING_WINDOW_LUA).toContain('ZREMRANGEBYSCORE');
      expect(SLIDING_WINDOW_LUA).toContain('ZCARD');
      expect(SLIDING_WINDOW_LUA).toContain('ZADD');
      expect(SLIDING_WINDOW_LUA).toContain('PEXPIRE');
    });

    test.each(Array.from({ length: 12 }, (_, i) => i + 1))(
      'same-ms burst request #%i enforces limit=5 accurately',
      async (count) => {
        const bus = createFakeRedisBus();
        const store = createRedisSlidingWindowStore(bus.makeClient());
        const now = 1_700_000_000_000;
        const results = [];
        for (let i = 0; i < count; i += 1) {
          results.push(await store.check('same-ms', { limit: 5, windowMs: 10_000, now }));
        }
        const allowed = results.filter((r) => r.allowed).length;
        expect(allowed).toBe(Math.min(count, 5));
        const members = bus.zsets.get('kb:rl:same-ms').map((e) => e.member);
        expect(new Set(members).size).toBe(members.length);
      }
    );

    test.each(Array.from({ length: 10 }, (_, i) => i * 1500))(
      'window expiry check at delta=%ims',
      async (delta) => {
        const bus = createFakeRedisBus();
        const store = createRedisSlidingWindowStore(bus.makeClient());
        for (let i = 0; i < 5; i += 1) {
          await store.check('exp', { limit: 5, windowMs: 10_000, now: 100_000 });
        }
        const probe = await store.check('exp', { limit: 5, windowMs: 10_000, now: 100_000 + delta });
        expect(probe.allowed).toBe(delta >= 10_000);
      }
    );

    test('shared store enforces limit across two separate Node instances', async () => {
      const bus = createFakeRedisBus();
      const s1 = createRedisSlidingWindowStore(bus.makeClient());
      const s2 = createRedisSlidingWindowStore(bus.makeClient());
      expect((await s1.check('demo:u1', { limit: 2, windowMs: 10_000, now: 1000 })).allowed).toBe(true);
      expect((await s2.check('demo:u1', { limit: 2, windowMs: 10_000, now: 1001 })).allowed).toBe(true);
      expect((await s1.check('demo:u1', { limit: 2, windowMs: 10_000, now: 1002 })).allowed).toBe(false);
    });

    test('isolates separate user keys cleanly', async () => {
      const bus = createFakeRedisBus();
      const store = createRedisSlidingWindowStore(bus.makeClient());
      for (let i = 0; i < 5; i += 1) {
        await store.check('demo:a', { limit: 5, windowMs: 10_000, now: 1000 });
      }
      expect((await store.check('demo:b', { limit: 5, windowMs: 10_000, now: 1000 })).allowed).toBe(true);
    });
  });

  describe('Cross-instance pub/sub & gap backfill (20 cases)', () => {
    const makeFakeBallModel = (dbBalls) => ({
      find: ({ seq }) => ({
        sort: () => ({
          limit: (lim) => ({
            lean: async () =>
              dbBalls
                .filter((b) => b.seq > seq.$gt && b.seq < seq.$lt)
                .sort((a, b) => a.seq - b.seq)
                .slice(0, lim),
          }),
        }),
      }),
    });

    test('first ball sets baseline immediately with zero seq=0 flood', async () => {
      const bus = createFakeRedisBus();
      const got = [];
      const ps = createPubSub({
        redisUrl: 'redis://fake',
        instanceId: 'api-2',
        createClient: bus.makeClient,
        onBall: (b) => got.push(b.seq),
        BallModel: makeFakeBallModel([]),
      });
      await ps.init();
      await ps.publishBall({ matchId: 'demo', seq: 50 });
      await new Promise((r) => setTimeout(r, 20));
      expect(got).toEqual([50]);
      await ps.close();
    });

    test.each([1, 2, 5, 10, 25, 50, 100])(
      'backfills gap of %i missing balls strictly in order',
      async (gap) => {
        const bus = createFakeRedisBus();
        const dbBalls = Array.from({ length: gap + 5 }, (_, i) => ({ matchId: 'demo', seq: 1 + i }));
        const got = [];
        const ps = createPubSub({
          redisUrl: 'redis://fake',
          instanceId: 'api-2',
          createClient: bus.makeClient,
          onBall: (b) => got.push(b.seq),
          BallModel: makeFakeBallModel(dbBalls),
        });
        await ps.init();
        await ps.publishBall({ matchId: 'demo', seq: 1 });
        await new Promise((r) => setTimeout(r, 15));
        await ps.publishBall({ matchId: 'demo', seq: 2 + gap });
        await new Promise((r) => setTimeout(r, 40));

        expect(got[0]).toBe(1);
        expect(got.at(-1)).toBe(2 + gap);
        expect(got).toHaveLength(2 + gap);
        for (let i = 1; i < got.length; i += 1) {
          expect(got[i]).toBe(got[i - 1] + 1);
        }
        await ps.close();
      }
    );

    test('caps backfill at MAX_BACKFILL_BALLS (100) for huge gaps', async () => {
      const bus = createFakeRedisBus();
      const dbBalls = Array.from({ length: 150 }, (_, i) => ({ matchId: 'demo', seq: 1 + i }));
      const got = [];
      const ps = createPubSub({
        redisUrl: 'redis://fake',
        instanceId: 'api-2',
        createClient: bus.makeClient,
        onBall: (b) => got.push(b.seq),
        BallModel: makeFakeBallModel(dbBalls),
      });
      await ps.init();
      await ps.publishBall({ matchId: 'demo', seq: 1 });
      await new Promise((r) => setTimeout(r, 15));
      await ps.publishBall({ matchId: 'demo', seq: 151 });
      await new Promise((r) => setTimeout(r, 40));
      expect(got.length).toBeLessThanOrEqual(MAX_BACKFILL_BALLS + 2);
      expect(got.at(-1)).toBe(151);
      await ps.close();
    });

    test('ignores duplicate and stale seqs', async () => {
      const bus = createFakeRedisBus();
      const got = [];
      const ps = createPubSub({
        redisUrl: 'redis://fake',
        instanceId: 'api-2',
        createClient: bus.makeClient,
        onBall: (b) => got.push(b.seq),
        BallModel: makeFakeBallModel([]),
      });
      await ps.init();
      await ps.publishBall({ matchId: 'demo', seq: 10 });
      await ps.publishBall({ matchId: 'demo', seq: 10 });
      await ps.publishBall({ matchId: 'demo', seq: 9 });
      await ps.publishBall({ matchId: 'demo', seq: 11 });
      await new Promise((r) => setTimeout(r, 25));
      expect(got).toEqual([10, 11]);
      await ps.close();
    });

    test.each([
      'chat',
      'commentary',
      'over_lock',
      'over_complete',
      'leaderboard',
      'reactions',
      'innings_summary',
      'win_prob',
    ])('delivers "%s" event across instances', async (evType) => {
      const bus = createFakeRedisBus();
      const events = [];
      const leaderPs = createPubSub({
        redisUrl: 'redis://fake',
        instanceId: 'api-1',
        createClient: bus.makeClient,
        BallModel: makeFakeBallModel([]),
      });
      const followerPs = createPubSub({
        redisUrl: 'redis://fake',
        instanceId: 'api-2',
        createClient: bus.makeClient,
        onEvent: (id, payload) => events.push({ id, payload }),
        BallModel: makeFakeBallModel([]),
      });
      await leaderPs.init();
      await followerPs.init();
      await leaderPs.publishEvent('demo', { type: evType });
      await new Promise((r) => setTimeout(r, 20));
      expect(events).toEqual([{ id: 'demo', payload: { type: evType } }]);
      await leaderPs.close();
      await followerPs.close();
    });

    test('forwards /simulate command from follower to leader and returns ball', async () => {
      const bus = createFakeRedisBus();
      const leaderPs = createPubSub({
        redisUrl: 'redis://fake',
        instanceId: 'api-1',
        createClient: bus.makeClient,
        onSimulateCommand: async (cmd) => ({ status: 201, ball: { type: 'ball', seq: 77, matchId: cmd.matchId } }),
        BallModel: makeFakeBallModel([]),
      });
      const followerPs = createPubSub({
        redisUrl: 'redis://fake',
        instanceId: 'api-2',
        createClient: bus.makeClient,
        BallModel: makeFakeBallModel([]),
      });
      await leaderPs.init();
      await followerPs.init();
      const ball = await followerPs.sendSimulateCommand('demo');
      expect(ball).toEqual({ type: 'ball', seq: 77, matchId: 'demo' });
      await leaderPs.close();
      await followerPs.close();
    });

    test('exports expected Redis pub/sub channel names', () => {
      expect(CHANNEL_BALL).toBe('krikbuzz:ball');
      expect(CHANNEL_EVENT).toBe('krikbuzz:event');
      expect(CHANNEL_CMD_SIMULATE).toBe('krikbuzz:cmd:simulate');
    });
  });

  describe('Docker Compose & Caddy configuration invariants (5 cases)', () => {
    const compose = fs.readFileSync(path.join(ROOT_DIR, 'docker-compose.yml'), 'utf8');
    const caddy = fs.readFileSync(path.join(ROOT_DIR, 'Caddyfile'), 'utf8');

    test('redis port 6379 is NOT exposed to host', () => {
      expect(compose).not.toMatch(/["']?6379:6379["']?/);
    });

    test('defines two distinct api instances (api-1 and api-2)', () => {
      expect(compose).toContain('api-1:');
      expect(compose).toContain('api-2:');
    });

    test('contains no hardcoded API keys or passwords', () => {
      expect(compose).not.toMatch(/AIza[0-9A-Za-z_-]{20,}|gsk_[0-9A-Za-z]{20,}/);
    });

    test('Caddy proxies both api-1 and api-2', () => {
      expect(caddy).toContain('api-1');
      expect(caddy).toContain('api-2');
    });

    test('Caddy performs active /api/health check', () => {
      expect(caddy).toContain('/api/health');
    });
  });
});
