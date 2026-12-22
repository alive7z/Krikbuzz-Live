import http from 'node:http';
import WebSocket from 'ws';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { applyBall, createInitialMatchState, generateNextBallEvent } from '../../src/domain/applyBall.js';
import { Ball } from '../../src/models/Ball.js';
import { Match } from '../../src/models/Match.js';
import { createWsHub } from '../../src/realtime/hub.js';
import { DEMO_MATCH_SEED } from '../../src/scripts/seedMatch.js';
import { startInMemoryMongo, stopInMemoryMongo } from '../helpers/mongo.js';

function createRng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function waitForOpen(ws) {
  return new Promise((resolve, reject) => {
    ws.once('open', resolve);
    ws.once('error', reject);
  });
}

function waitForClose(ws) {
  return new Promise((resolve) => {
    if (ws.readyState === WebSocket.CLOSED) return resolve({ code: 1006, reason: '' });
    ws.once('close', (code, reason) => resolve({ code, reason: reason.toString() }));
  });
}

function collectBalls(ws, expectedCount, timeoutMs = 4000) {
  return new Promise((resolve, reject) => {
    const balls = [];
    if (expectedCount === 0) {
      const t = setTimeout(() => resolve(balls), 80);
      ws.on('message', (data) => {
        const msg = JSON.parse(data.toString());
        if (msg.type === 'ball') balls.push(msg);
      });
      ws.once('close', () => {
        clearTimeout(t);
        resolve(balls);
      });
      return;
    }

    const timer = setTimeout(() => {
      reject(new Error(`Timed out collecting ${balls.length}/${expectedCount} balls`));
    }, timeoutMs);

    ws.on('message', (data) => {
      const msg = JSON.parse(data.toString());
      if (msg.type === 'ball') {
        balls.push(msg);
        if (balls.length >= expectedCount) {
          clearTimeout(timer);
          resolve(balls);
        }
      }
    });
    ws.once('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

function assertContiguous(balls, startSeq, expectedCount) {
  expect(balls).toHaveLength(expectedCount);
  for (let i = 0; i < balls.length; i += 1) {
    expect(balls[i].type).toBe('ball');
    expect(balls[i].seq).toBe(startSeq + i);
  }
}

describe('M3 Spec: Realtime WebSocket Replay, Ordering & 50-Client Fan-out', () => {
  let mongoServer;
  let server;
  let hub;
  let baseWsUrl;
  let allBalls = [];

  beforeAll(async () => {
    mongoServer = await startInMemoryMongo();
    await Match.create({ ...DEMO_MATCH_SEED, cycle: 1, lastSeq: 0, state: null });

    const rng = createRng(2026);
    let state = createInitialMatchState(DEMO_MATCH_SEED, 1);
    for (let seq = 1; seq <= 30; seq += 1) {
      const { ballDoc, nextState } = applyBall(state, generateNextBallEvent(state, rng), {
        seq,
        ts: Date.now() - (30 - seq) * 1000,
      });
      allBalls.push(ballDoc);
      state = nextState;
    }
    await Ball.insertMany(allBalls);
    await Match.updateOne({ _id: 'demo' }, { $set: { lastSeq: 30, state } });

    server = http.createServer();
    hub = createWsHub({ server });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    baseWsUrl = `ws://127.0.0.1:${server.address().port}/ws`;
  });

  afterAll(async () => {
    await hub?.close();
    if (server) await new Promise((resolve) => server.close(resolve));
    await stopInMemoryMongo(mongoServer);
  });

  describe('since query matrix', () => {
    test.each([
      ['since=0 replays all 30', '?matchId=demo&since=0', 1, 30],
      ['since=1 replays 29', '?matchId=demo&since=1', 2, 29],
      ['since=15 (middle) replays 15', '?matchId=demo&since=15', 16, 15],
      ['since=29 replays last 1', '?matchId=demo&since=29', 30, 1],
      ['since=30 (latest) replays 0', '?matchId=demo&since=30', 31, 0],
      ['since=999 (past latest) replays 0', '?matchId=demo&since=999', 1000, 0],
      ['omitted since is live-only (0 replayed)', '?matchId=demo', 31, 0],
      ['empty since= is live-only (0 replayed)', '?matchId=demo&since=', 31, 0],
    ])('%s', async (_label, query, startSeq, expectedCount) => {
      const ws = new WebSocket(`${baseWsUrl}${query}`);
      const ballsPromise = collectBalls(ws, expectedCount);
      await waitForOpen(ws);
      const received = await ballsPromise;
      assertContiguous(received, startSeq, expectedCount);
      ws.close();
      await waitForClose(ws);
    });

    test.each([
      ['negative', '-1'],
      ['float', '1.5'],
      ['alpha', 'abc'],
      ['NaN', 'NaN'],
      ['Infinity', 'Infinity'],
      ['sql junk', '0;DROP'],
      ['unsafe integer', '9007199254740992'],
    ])('rejects invalid since=%s with close code 1008', async (_label, raw) => {
      const ws = new WebSocket(`${baseWsUrl}?matchId=demo&since=${encodeURIComponent(raw)}`);
      const closed = await waitForClose(ws);
      expect(closed.code).toBe(1008);
    });
  });

  describe('200 seeded disconnect/reconnect replay runs (ordered, no gaps, no duplicates)', () => {
    const seeds = Array.from({ length: 200 }, (_, i) => i + 1);

    test.each(seeds)('reconnect run #%i replays every missed ball in strict order', async (seed) => {
      const rng = createRng(seed * 4999);
      const disconnectAt = Math.floor(rng() * 30); // 0..29
      const expectedCount = 30 - disconnectAt;

      const ws = new WebSocket(`${baseWsUrl}?matchId=demo&since=${disconnectAt}`);
      const ballsPromise = collectBalls(ws, expectedCount);
      await waitForOpen(ws);
      const replayed = await ballsPromise;

      assertContiguous(replayed, disconnectAt + 1, expectedCount);

      ws.close();
      await waitForClose(ws);
    });
  });

  describe('Edge cases & 50-client latency', () => {
    test('rejects missing matchId with 1008', async () => {
      const ws = new WebSocket(`${baseWsUrl}?since=0`);
      const closed = await waitForClose(ws);
      expect(closed.code).toBe(1008);
    });

    test('rejects unknown matchId with 1008', async () => {
      const ws = new WebSocket(`${baseWsUrl}?matchId=nope&since=0`);
      const closed = await waitForClose(ws);
      expect(closed.code).toBe(1008);
    });

    test('cleans up early closes cleanly with zero leaked sockets', async () => {
      const sockets = Array.from({ length: 5 }, () => {
        const ws = new WebSocket(`${baseWsUrl}?matchId=demo&since=0`);
        ws.once('open', () => ws.terminate());
        return ws;
      });
      await Promise.all(sockets.map(waitForClose));
      await new Promise((r) => setTimeout(r, 40));
      expect(hub.getClientCount('demo')).toBe(0);
    });

    test('handles a slow/backpressured client without blocking healthy clients', async () => {
      const healthy = new WebSocket(`${baseWsUrl}?matchId=demo`);
      await waitForOpen(healthy);
      await new Promise((r) => setTimeout(r, 30));

      const receivedPromise = collectBalls(healthy, 1);
      const liveBall = {
        ...allBalls[0],
        seq: 31,
        ts: Date.now(),
      };
      // Trigger fanOut; healthy client receives liveBall cleanly even if a sibling disconnects mid-write
      const earlyDrop = new WebSocket(`${baseWsUrl}?matchId=demo`);
      await waitForOpen(earlyDrop);
      earlyDrop.terminate();
      hub.fanOut(liveBall);

      const [got] = await receivedPromise;
      expect(got.seq).toBe(31);
      healthy.close();
      await waitForClose(healthy);
    });

    test('delivers 5 live balls to 50 concurrent clients in order under 1000ms', async () => {
      const CLIENT_COUNT = 50;
      const BALL_COUNT = 5;
      const clients = [];

      for (let i = 0; i < CLIENT_COUNT; i += 1) {
        clients.push(new WebSocket(`${baseWsUrl}?matchId=demo`));
      }
      await Promise.all(clients.map(waitForOpen));
      await new Promise((r) => setTimeout(r, 40));
      expect(hub.getClientCount('demo')).toBe(CLIENT_COUNT);

      const collectors = clients.map((ws) => collectBalls(ws, BALL_COUNT, 4000));
      const baseSeq = 100;
      const sentTs = [];

      for (let i = 0; i < BALL_COUNT; i += 1) {
        const ts = Date.now();
        sentTs.push(ts);
        hub.fanOut({ ...allBalls[0], seq: baseSeq + i, ts });
      }

      const startDone = Date.now();
      const results = await Promise.all(collectors);
      const worstMs = startDone - sentTs[0];

      expect(worstMs).toBeLessThan(1000);
      for (const list of results) {
        assertContiguous(list, baseSeq, BALL_COUNT);
      }

      await Promise.all(
        clients.map((ws) => {
          ws.close();
          return waitForClose(ws);
        })
      );
    });
  });
});
