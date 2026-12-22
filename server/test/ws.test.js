import http from 'node:http';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import { createApp } from '../src/app.js';
import { Ball } from '../src/models/Ball.js';
import { Match } from '../src/models/Match.js';
import { createWsHub } from '../src/realtime/hub.js';
import { seedMatch } from '../src/scripts/seedMatch.js';
import { createSimulator } from '../src/sim/simulator.js';
import { startInMemoryMongo, stopInMemoryMongo } from './helpers/mongo.js';

let mongoServer;
let server;
let hub;
let baseWsUrl;

function connectWs(query = '') {
  return new WebSocket(`${baseWsUrl}/ws${query}`);
}

function waitForClose(ws) {
  return new Promise((resolve) => {
    ws.once('close', (code, reason) => resolve({ code, reason: reason.toString() }));
  });
}

function waitForOpen(ws) {
  return new Promise((resolve, reject) => {
    ws.once('open', () => resolve());
    ws.once('error', (err) => reject(err));
  });
}

function collectMessages(ws, count, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const messages = [];
    const timer = setTimeout(() => {
      reject(new Error(`Timed out after ${messages.length}/${count} messages`));
    }, timeoutMs);

    ws.on('message', (data) => {
      messages.push(JSON.parse(data.toString()));
      if (messages.length >= count) {
        clearTimeout(timer);
        resolve(messages);
      }
    });
    ws.once('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

function makeBallDoc(matchId, seq, runs = 1) {
  const zeroIdx = seq - 1;
  const cycle = Math.floor(zeroIdx / 240) + 1;
  const cycleIdx = zeroIdx % 240;
  const innings = Math.floor(cycleIdx / 120) + 1;
  const inningsIdx = cycleIdx % 120;
  const over = Math.floor(inningsIdx / 6) + 1;
  const ball = (inningsIdx % 6) + 1;
  const legalSoFar = inningsIdx + 1;

  return {
    matchId,
    seq,
    cycle,
    innings,
    over,
    ball,
    batter: 'A. Rao',
    bowler: 'K. Singh',
    runs,
    batRuns: runs,
    extraRuns: 0,
    extraType: null,
    legal: true,
    wicket: null,
    score: {
      runs: legalSoFar * runs,
      wickets: 0,
      overs: `${Math.floor(legalSoFar / 6)}.${legalSoFar % 6}`,
      runRate: 6,
    },
    commentary: `Ball ${seq} commentary.`,
    ts: 1797830000000 + seq,
    createdAt: new Date(),
  };
}

function assertStrictlySequential(messages, startSeq = 1) {
  const seqs = messages.map((m) => m.seq);
  for (let i = 0; i < seqs.length; i++) {
    expect(seqs[i]).toBe(startSeq + i);
  }
}

describe('WebSocket live feed and replay hub', () => {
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

    const app = createApp({ jwtSecret: 'ws-test-secret' });
    server = http.createServer(app);
    hub = createWsHub({ server, heartbeatMs: 60_000 });

    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    baseWsUrl = `ws://127.0.0.1:${port}`;
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await hub.close();
    await new Promise((resolve) => server.close(resolve));
  });

  it('closes with code 1008 for missing/empty/unknown matchId and invalid since values', async () => {
    const badQueries = [
      '',
      '?matchId=',
      '?matchId=does-not-exist',
      '?matchId=demo&since=abc',
      '?matchId=demo&since=-5',
      '?matchId=demo&since=1.5',
      '?matchId=demo&since=%205%20',
    ];

    for (const q of badQueries) {
      const ws = connectWs(q);
      const closed = await waitForClose(ws);
      expect(closed.code, `query="${q}"`).toBe(1008);
    }

    expect(hub.getClientCount('demo')).toBe(0);
  });

  it('treats empty ?since= as live-only and does not replay historical balls', async () => {
    await Ball.insertMany([makeBallDoc('demo', 1), makeBallDoc('demo', 2)]);

    const ws = connectWs('?matchId=demo&since=');
    const received = [];
    ws.on('message', (data) => received.push(JSON.parse(data.toString())));

    await waitForOpen(ws);
    await new Promise((r) => setTimeout(r, 80));
    expect(received).toHaveLength(0);

    hub.fanOut(makeBallDoc('demo', 3, 4));
    await new Promise((r) => setTimeout(r, 80));
    expect(received.map((m) => m.seq)).toEqual([3]);

    ws.close();
    await waitForClose(ws);
  });

  it('replays 250 historical balls across multiple 200-ball batches with 0 gaps and 0 duplicates', async () => {
    const docs = Array.from({ length: 250 }, (_, i) => makeBallDoc('demo', i + 1));
    await Ball.insertMany(docs);

    const ws = connectWs('?matchId=demo&since=0');
    const messages = await collectMessages(ws, 250);

    expect(messages).toHaveLength(250);
    assertStrictlySequential(messages, 1);

    ws.close();
    await waitForClose(ws);
  });

  it('buffers live balls pushed during a delayed DB replay with 0 gaps and 0 duplicates', async () => {
    const initial = Array.from({ length: 5 }, (_, i) => makeBallDoc('demo', i + 1));
    await Ball.insertMany(initial);

    let releaseReplay;
    const replayGate = new Promise((resolve) => {
      releaseReplay = resolve;
    });
    let notifyReplayStarted;
    const replayStarted = new Promise((resolve) => {
      notifyReplayStarted = resolve;
    });

    const realFind = Ball.find.bind(Ball);
    let interceptedFirstBatch = false;
    vi.spyOn(Ball, 'find').mockImplementation((...args) => {
      const query = realFind(...args);
      if (!interceptedFirstBatch) {
        interceptedFirstBatch = true;
        const realLean = query.lean.bind(query);
        query.lean = async () => {
          const rows = await realLean();
          notifyReplayStarted();
          await replayGate;
          return rows;
        };
      }
      return query;
    });

    const ws = connectWs('?matchId=demo&since=0');
    const allPromise = collectMessages(ws, 8);

    // Wait until socket has joined room and DB replay batch is paused
    await replayStarted;

    // Push 3 live balls (seq 6, 7, 8 — including overlapping seq 5 to test dedupe!)
    hub.fanOut(makeBallDoc('demo', 5));
    hub.fanOut(makeBallDoc('demo', 6));
    hub.fanOut(makeBallDoc('demo', 7));
    hub.fanOut(makeBallDoc('demo', 8));

    // Now let replay finish and drain ws.pending
    releaseReplay();

    const messages = await allPromise;
    expect(messages).toHaveLength(8);
    assertStrictlySequential(messages, 1);

    ws.close();
    await waitForClose(ws);
  });

  it('delivers exact clean payload end-to-end from simulator.bowlOnce() through hub.fanOut', async () => {
    const sim = createSimulator({
      matchId: 'demo',
      onBall: (ball) => hub.fanOut(ball),
    });
    await sim.init();

    const ws = connectWs('?matchId=demo');
    await waitForOpen(ws);
    await new Promise((r) => setTimeout(r, 50));

    const msgPromise = collectMessages(ws, 1);
    const returned = await sim.bowlOnce({
      extraType: null,
      batRuns: 4,
      runningExtras: 0,
      wicket: null,
    });

    const [received] = await msgPromise;
    expect(received).toEqual(returned);
    expect(received.type).toBe('ball');
    expect(received.seq).toBe(1);
    expect(received.runs).toBe(4);
    expect('_id' in received).toBe(false);
    expect('__v' in received).toBe(false);
    expect('createdAt' in received).toBe(false);
    expect('matchId' in received).toBe(false);

    ws.close();
    await waitForClose(ws);
  });

  it('cleans up closed sockets and drops getClientCount(matchId) back to 0', async () => {
    const ws1 = connectWs('?matchId=demo');
    const ws2 = connectWs('?matchId=demo');
    await Promise.all([waitForOpen(ws1), waitForOpen(ws2)]);
    await new Promise((r) => setTimeout(r, 50));
    expect(hub.getClientCount('demo')).toBe(2);

    ws1.close();
    ws2.close();
    await Promise.all([waitForClose(ws1), waitForClose(ws2)]);
    await new Promise((r) => setTimeout(r, 50));

    expect(hub.getClientCount('demo')).toBe(0);
  });

  it('accepts valid WS reactions and ignores oversized (>200B), invalid, unknown, or >5/s messages', async () => {
    const received = [];
    const customServer = http.createServer();
    let nowMs = 10_000;
    const customHub = createWsHub({
      server: customServer,
      onReaction: (matchId, type) => received.push({ matchId, type }),
      clockFn: () => nowMs,
    });

    await new Promise((resolve) => customServer.listen(0, '127.0.0.1', resolve));
    const port = customServer.address().port;
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=demo`);

    try {
      await waitForOpen(ws);
      await new Promise((r) => setTimeout(r, 50));

      // Ignored: invalid JSON, binary, unknown type, oversized >200 bytes
      ws.send('not json');
      ws.send(Buffer.from('{"type":"four"}'), { binary: true });
      ws.send(JSON.stringify({ type: 'cheat' }));
      ws.send(JSON.stringify({ type: 'four', pad: 'x'.repeat(220) }));

      // Accepted: 5 valid reactions in the same second
      ws.send(JSON.stringify({ type: 'four' }));
      ws.send(JSON.stringify({ type: 'six' }));
      ws.send(JSON.stringify({ type: 'wicket' }));
      ws.send(JSON.stringify({ type: 'fire' }));
      ws.send(JSON.stringify({ type: 'four' }));

      // Ignored: 6th valid reaction inside 1000ms window
      ws.send(JSON.stringify({ type: 'six' }));

      await new Promise((r) => setTimeout(r, 80));
      expect(received).toEqual([
        { matchId: 'demo', type: 'four' },
        { matchId: 'demo', type: 'six' },
        { matchId: 'demo', type: 'wicket' },
        { matchId: 'demo', type: 'fire' },
        { matchId: 'demo', type: 'four' },
      ]);

      // Advance past 1s window -> next reaction accepted again
      nowMs += 1_001;
      ws.send(JSON.stringify({ type: 'six' }));
      await new Promise((r) => setTimeout(r, 50));
      expect(received).toHaveLength(6);
      expect(received[5]).toEqual({ matchId: 'demo', type: 'six' });
    } finally {
      ws.close();
      await waitForClose(ws).catch(() => {});
      await customHub.close();
      await new Promise((resolve) => customServer.close(resolve));
    }
  });
});
