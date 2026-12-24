import request from 'supertest';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createApp } from '../../src/app.js';
import {
  applyBall,
  createInitialMatchState,
  eventFromBall,
  generateNextBallEvent,
} from '../../src/domain/applyBall.js';
import { Ball } from '../../src/models/Ball.js';
import { Match } from '../../src/models/Match.js';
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

function round2(n) {
  return Math.round(n * 100) / 100;
}

describe('M2 Spec: Live Feed Engine, Replay Parity & /balls Edge Cases', () => {
  const seeds = Array.from({ length: 200 }, (_, i) => i + 1);

  test.each(seeds)(
    'seeded innings #%i maintains all invariants per ball, never mutates state, and rebuilds identically',
    (seed) => {
      const rng = createRng(seed * 7919);
      let state = createInitialMatchState(DEMO_MATCH_SEED, 1);
      const balls = [];

      let expectedSeq = 0;
      let expectedRuns = 0;
      let expectedWickets = 0;
      let expectedLegal = 0;
      let expectedExtras = 0;
      let endedAtBall = null;

      while (state.innings === 1 && state.status === 'live' && balls.length < 220) {
        const prevSnapshot = structuredClone(state);
        const event = generateNextBallEvent(state, rng);
        expectedSeq += 1;

        const { ballDoc, nextState, meta } = applyBall(state, event, {
          seq: expectedSeq,
          ts: 1_700_000_000_000 + expectedSeq * 2500,
        });

        // No mutation of previous state object
        expect(state).toEqual(prevSnapshot);

        // Contiguous sequence
        expect(ballDoc.seq).toBe(expectedSeq);
        expect(ballDoc.innings).toBe(1);

        // Legal ball rule: wides and no-balls do not increment legalBalls
        const isLegal = event.extraType !== 'wide' && event.extraType !== 'noball';
        expect(ballDoc.legal).toBe(isLegal);
        if (isLegal) expectedLegal += 1;

        // Runs, extras & wickets
        expectedRuns += ballDoc.runs;
        expectedExtras += ballDoc.extraRuns;
        if (ballDoc.wicket) expectedWickets += 1;

        expect(ballDoc.runs).toBe(ballDoc.batRuns + ballDoc.extraRuns);
        expect(ballDoc.score.runs).toBe(expectedRuns);
        expect(ballDoc.score.wickets).toBe(expectedWickets);
        expect(ballDoc.score.overs).toBe(
          `${Math.floor(expectedLegal / 6)}.${expectedLegal % 6}`
        );

        const expectedRR =
          expectedLegal === 0 ? 0 : round2((expectedRuns * 6) / expectedLegal);
        expect(ballDoc.score.runRate).toBe(expectedRR);

        balls.push(ballDoc);
        state = nextState;

        if (meta.inningsEnded) {
          endedAtBall = expectedSeq;
          expect(expectedLegal === 120 || expectedWickets === 10).toBe(true);
          expect(state.innings).toBe(2);
          expect(state.legalBalls).toBe(0);
          expect(state.target).toBe(expectedRuns + 1);
          break;
        }

        // Valid distinct crease indices while innings is still live
        expect(state.strikerIdx).toBeGreaterThanOrEqual(0);
        expect(state.nonStrikerIdx).toBeGreaterThanOrEqual(0);
        expect(state.strikerIdx).not.toBe(state.nonStrikerIdx);
        expect(state.legalBalls).toBe(expectedLegal);
        expect(state.runs).toBe(expectedRuns);
        expect(state.wickets).toBe(expectedWickets);
        expect(state.extras).toBe(expectedExtras);
      }

      // Innings must terminate cleanly at 120 legal balls or 10 wickets
      expect(endedAtBall).not.toBeNull();
      expect(expectedLegal <= 120).toBe(true);
      expect(expectedWickets <= 10).toBe(true);

      // Rebuild strictly from stored ballDocs and assert exact parity with live state
      let rebuilt = createInitialMatchState(DEMO_MATCH_SEED, 1);
      for (const doc of balls) {
        const { nextState } = applyBall(rebuilt, eventFromBall(doc), {
          seq: doc.seq,
          ts: doc.ts,
        });
        rebuilt = nextState;
      }

      expect(rebuilt.innings).toBe(state.innings);
      expect(rebuilt.runs).toBe(state.runs);
      expect(rebuilt.wickets).toBe(state.wickets);
      expect(rebuilt.legalBalls).toBe(state.legalBalls);
      expect(rebuilt.extras).toBe(state.extras);
      expect(rebuilt.strikerIdx).toBe(state.strikerIdx);
      expect(rebuilt.nonStrikerIdx).toBe(state.nonStrikerIdx);
      expect(rebuilt.bowlerIdx).toBe(state.bowlerIdx);
    }
  );

  describe('GET /api/matches/:id/balls?since= edge cases', () => {
    let mongoServer;
    let app;
    let storedCount = 0;

    beforeAll(async () => {
      mongoServer = await startInMemoryMongo();
      await Match.create({ ...DEMO_MATCH_SEED, cycle: 1, lastSeq: 0, state: null });

      const rng = createRng(99999);
      let state = createInitialMatchState(DEMO_MATCH_SEED, 1);
      const docs = [];
      let seq = 0;
      while (state.innings === 1 && state.legalBalls < 30) {
        seq += 1;
        const { ballDoc, nextState } = applyBall(state, generateNextBallEvent(state, rng), {
          seq,
          ts: 1_700_000_000_000 + seq * 2500,
        });
        docs.push(ballDoc);
        state = nextState;
      }
      await Ball.insertMany(docs);
      await Match.updateOne({ _id: 'demo' }, { $set: { lastSeq: seq, state } });
      storedCount = seq;
      app = createApp({ jwtSecret: 'spec-m2-jwt-secret-key-32-chars!!' });
    });

    afterAll(async () => {
      await stopInMemoryMongo(mongoServer);
    });

    test.each([
      ['omitted since', '/api/matches/demo/balls', 200, (c) => c],
      ['empty since', '/api/matches/demo/balls?since=', 200, (c) => c],
      ['since=0', '/api/matches/demo/balls?since=0', 200, (c) => c],
      ['since=000', '/api/matches/demo/balls?since=000', 200, (c) => c],
      ['since=1', '/api/matches/demo/balls?since=1', 200, (c) => c - 1],
      ['since=10', '/api/matches/demo/balls?since=10', 200, (c) => Math.max(0, c - 10)],
      ['since=20', '/api/matches/demo/balls?since=20', 200, (c) => Math.max(0, c - 20)],
      ['since=latest', '/api/matches/demo/balls?since=999', 200, () => 0],
      ['since=max safe int', '/api/matches/demo/balls?since=9007199254740991', 200, () => 0],
      ['since=negative', '/api/matches/demo/balls?since=-1', 400, null],
      ['since=float', '/api/matches/demo/balls?since=1.5', 400, null],
      ['since=scientific', '/api/matches/demo/balls?since=1e2', 400, null],
      ['since=hex', '/api/matches/demo/balls?since=0x10', 400, null],
      ['since=alpha', '/api/matches/demo/balls?since=abc', 400, null],
      ['since=null text', '/api/matches/demo/balls?since=null', 400, null],
      ['since=NaN', '/api/matches/demo/balls?since=NaN', 400, null],
      ['since=Infinity', '/api/matches/demo/balls?since=Infinity', 400, null],
      ['since=leading space', '/api/matches/demo/balls?since=%201', 400, null],
      ['since=trailing space', '/api/matches/demo/balls?since=1%20', 400, null],
      ['since=plus sign', '/api/matches/demo/balls?since=+1', 400, null],
      ['since=sql junk', '/api/matches/demo/balls?since=0;DROP', 400, null],
      ['since=mongo op', '/api/matches/demo/balls?since={"$gt":0}', 400, null],
      ['since=unsafe int', '/api/matches/demo/balls?since=9007199254740992', 400, null],
      ['unknown match 404', '/api/matches/does-not-exist/balls?since=0', 404, null],
    ])('%s -> %i', async (_label, url, status, expectedLenFn) => {
      const res = await request(app).get(url);
      expect(res.status).toBe(status);
      if (status === 200) {
        expect(Array.isArray(res.body.balls)).toBe(true);
        expect(res.body.balls).toHaveLength(expectedLenFn(storedCount));
        for (let i = 1; i < res.body.balls.length; i += 1) {
          expect(res.body.balls[i].seq).toBe(res.body.balls[i - 1].seq + 1);
        }
      }
    });

    test('supports gzip Accept-Encoding and returns identical ascending balls', async () => {
      const res = await request(app)
        .get('/api/matches/demo/balls?since=0')
        .set('Accept-Encoding', 'gzip');
      expect(res.status).toBe(200);
      expect(res.body.balls).toHaveLength(storedCount);
      expect(res.body.balls[0].seq).toBe(1);
      expect(res.body.balls.at(-1).seq).toBe(storedCount);
    });
  });

  describe('GET /api/matches filtering and snapshot exclusion', () => {
    let mongoServer;
    let app;

    beforeAll(async () => {
      mongoServer = await startInMemoryMongo();
      await Match.insertMany([
        { ...DEMO_MATCH_SEED, _id: 'aaa-sim', cycle: 1, lastSeq: 0, state: null, source: 'simulator' },
        { ...DEMO_MATCH_SEED, _id: 'real-1', cycle: 1, lastSeq: 0, state: null, source: 'cricketdata', externalId: 'ext-1' },
        { ...DEMO_MATCH_SEED, _id: 'demo', cycle: 1, lastSeq: 2, state: null, source: 'simulator' },
      ]);
      await Ball.insertMany([
        {
          matchId: 'demo',
          seq: 1,
          cycle: 1,
          innings: 1,
          over: 1,
          ball: 1,
          kind: 'ball',
          batter: 'A. Sharma',
          bowler: 'R. Khan',
          runs: 1,
          batRuns: 1,
          extraRuns: 0,
          extraType: null,
          legal: true,
          wicket: null,
          score: { runs: 1, wickets: 0, overs: '0.1', runRate: 6 },
          commentary: 'Single to start.',
          ts: 1_700_000_000_000,
        },
        {
          matchId: 'demo',
          seq: 2,
          cycle: 1,
          innings: 1,
          over: 1,
          ball: 1,
          kind: 'snapshot',
          batter: '—',
          bowler: '—',
          runs: 0,
          batRuns: 0,
          extraRuns: 0,
          extraType: null,
          legal: false,
          wicket: null,
          score: { runs: 1, wickets: 0, overs: '0.1', runRate: 6 },
          commentary: 'Score snapshot.',
          ts: 1_700_000_001_000,
        },
        {
          matchId: 'demo',
          seq: 3,
          cycle: 1,
          innings: 1,
          over: 1,
          ball: 2,
          kind: 'ball',
          batter: 'A. Sharma',
          bowler: 'R. Khan',
          runs: 4,
          batRuns: 4,
          extraRuns: 0,
          extraType: null,
          legal: true,
          wicket: null,
          score: { runs: 5, wickets: 0, overs: '0.2', runRate: 15 },
          commentary: 'Driven for four.',
          ts: 1_700_000_002_500,
        },
      ]);
      app = createApp({ jwtSecret: 'spec-m2-jwt-secret-key-32-chars!!' });
    });

    afterAll(async () => {
      await stopInMemoryMongo(mongoServer);
    });

    test('GET /api/matches excludes cricketdata matches and puts demo first', async () => {
      const res = await request(app).get('/api/matches');
      expect(res.status).toBe(200);
      expect(Array.isArray(res.body.matches)).toBe(true);
      expect(res.body.matches.every((m) => m.source !== 'cricketdata')).toBe(true);
      expect(res.body.matches.map((m) => m.id)).toEqual(['demo', 'aaa-sim']);
    });

    test('GET /api/matches/demo/balls never contains snapshot rows', async () => {
      const res = await request(app).get('/api/matches/demo/balls?since=0');
      expect(res.status).toBe(200);
      expect(Array.isArray(res.body.balls)).toBe(true);
      expect(res.body.balls.some((b) => b.kind === 'snapshot')).toBe(false);
      expect(res.body.balls.map((b) => b.seq)).toEqual([1, 3]);
    });
  });
});
