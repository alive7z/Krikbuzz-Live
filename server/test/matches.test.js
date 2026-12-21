import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { Ball } from '../src/models/Ball.js';
import { Match } from '../src/models/Match.js';
import { User } from '../src/models/User.js';
import { seedAdmin } from '../src/scripts/seedAdmin.js';
import { seedMatch } from '../src/scripts/seedMatch.js';
import { createSimulator } from '../src/sim/simulator.js';
import { startInMemoryMongo, stopInMemoryMongo } from './helpers/mongo.js';

const TEST_JWT_SECRET = 'test-jwt-secret-for-matches-tests';

let mongoServer;
let app;
let simulator;
let adminToken;
let fanToken;

describe('Matches and simulate REST API', () => {
  beforeAll(async () => {
    mongoServer = await startInMemoryMongo();
    await Promise.all([User.init(), Match.init(), Ball.init()]);
  });

  afterAll(async () => {
    await stopInMemoryMongo(mongoServer);
  });

  beforeEach(async () => {
    await Promise.all([User.deleteMany({}), Match.deleteMany({}), Ball.deleteMany({})]);
    await seedMatch();

    simulator = createSimulator({ matchId: 'demo' });
    await simulator.init();
    app = createApp({ jwtSecret: TEST_JWT_SECRET, simulator });

    await seedAdmin({
      adminEmail: 'admin@example.com',
      adminPassword: 'adminpassword123',
    });
    const adminLogin = await request(app).post('/api/auth/login').send({
      email: 'admin@example.com',
      password: 'adminpassword123',
    });
    adminToken = adminLogin.body.token;

    const fanSignup = await request(app).post('/api/auth/signup').send({
      email: 'fan@example.com',
      password: 'fanpassword123',
      name: 'Demo Fan',
    });
    fanToken = fanSignup.body.token;
  });

  describe('GET /api/matches', () => {
    it('returns demo match with lastSeq, cycle, safe default score, and no internal fields', async () => {
      const res = await request(app).get('/api/matches');
      expect(res.status).toBe(200);
      expect(Array.isArray(res.body.matches)).toBe(true);
      expect(res.body.matches).toHaveLength(1);

      const m = res.body.matches[0];
      expect(m.id).toBe('demo');
      expect(m.cycle).toBe(1);
      expect(m.lastSeq).toBe(0);
      expect(m.innings).toBe(1);
      expect(m.target).toBeNull();
      expect(m.status).toBe('live');
      expect(m.lockedOver).toBeNull();
      expect(m.score).toEqual({ runs: 0, wickets: 0, overs: '0.0', runRate: 0 });
      expect(m.teams.home.shortName).toBe('IND');
      expect(m.teams.away.shortName).toBe('PAK');
      expect(m.squads.home).toHaveLength(11);
      expect(m.squads.away).toHaveLength(11);

      expect('__v' in m).toBe(false);
      expect('strikerIdx' in m).toBe(false);
      expect('bowlerIdx' in m).toBe(false);
    });

    it('GET /api/matches/:id/scorecard returns active batters and bowler, caches until lastSeq changes, and 404s unknown match', async () => {
      const missing = await request(app).get('/api/matches/nope/scorecard');
      expect(missing.status).toBe(404);
      expect(missing.body).toEqual({ error: 'Match not found' });

      await simulator.bowlOnce({ extraType: null, batRuns: 4, runningExtras: 0, wicket: null });
      await simulator.bowlOnce({ extraType: null, batRuns: 6, runningExtras: 0, wicket: null });

      const first = await request(app).get('/api/matches/demo/scorecard');
      expect(first.status).toBe(200);
      expect(first.body.innings).toBe(1);
      expect(first.body.lastSeq).toBe(2);
      expect(first.body.batters).toHaveLength(2);
      expect(first.body.batters[0]).toMatchObject({
        runs: 10,
        balls: 2,
        fours: 1,
        sixes: 1,
        onStrike: true,
      });
      expect(first.body.bowler).toMatchObject({
        overs: '0.2',
        runs: 10,
        wickets: 0,
      });

      // Caching check: repeating the same lastSeq skips querying Ball collection again
      const cached = await request(app).get('/api/matches/demo/scorecard');
      expect(cached.status).toBe(200);
      expect(cached.body).toEqual(first.body);

      // Next ball invalidates cache cleanly
      await simulator.bowlOnce({ extraType: null, batRuns: 1, runningExtras: 0, wicket: null });
      const updated = await request(app).get('/api/matches/demo/scorecard');
      expect(updated.status).toBe(200);
      expect(updated.body.lastSeq).toBe(3);
      expect(updated.body.bowler).toMatchObject({
        overs: '0.3',
        runs: 11,
        wickets: 0,
      });
    });
  });

  describe('GET /api/matches/:id/balls', () => {
    it('returns ordered public balls with seq > since and handles omitted or empty since', async () => {
      await simulator.bowlOnce({ extraType: null, batRuns: 1, runningExtras: 0, wicket: null });
      await simulator.bowlOnce({ extraType: null, batRuns: 4, runningExtras: 0, wicket: null });
      await simulator.bowlOnce({ extraType: null, batRuns: 2, runningExtras: 0, wicket: null });

      const omitted = await request(app).get('/api/matches/demo/balls');
      expect(omitted.status).toBe(200);
      expect(omitted.body.balls.map((b) => b.seq)).toEqual([1, 2, 3]);

      const empty = await request(app).get('/api/matches/demo/balls?since=');
      expect(empty.status).toBe(200);
      expect(empty.body.balls.map((b) => b.seq)).toEqual([1, 2, 3]);

      const after1 = await request(app).get('/api/matches/demo/balls?since=1');
      expect(after1.status).toBe(200);
      expect(after1.body.balls.map((b) => b.seq)).toEqual([2, 3]);

      const first = after1.body.balls[0];
      expect(first.type).toBe('ball');
      expect('_id' in first).toBe(false);
      expect('__v' in first).toBe(false);
      expect('createdAt' in first).toBe(false);
      expect('matchId' in first).toBe(false);
    });

    it('rejects invalid since values with 400 and unknown match with 404', async () => {
      const badValues = ['abc', '-1', '1.5', ' 5 ', '+5', '1e2'];
      for (const value of badValues) {
        const res = await request(app)
          .get('/api/matches/demo/balls')
          .query({ since: value });
        expect(res.status, `since="${value}"`).toBe(400);
        expect(res.body).toEqual({ error: 'Invalid since parameter' });
      }

      const missing = await request(app).get('/api/matches/unknown-match/balls?since=0');
      expect(missing.status).toBe(404);
      expect(missing.body).toEqual({ error: 'Match not found' });
    });

    it('streams and gzip-compresses all 1500 balls in ascending seq order when since=0', async () => {
      const baseTs = Date.now() - 1500 * 1000;
      const bulkBalls = Array.from({ length: 1500 }, (_, i) => {
        const seq = i + 1;
        const cycle = Math.floor(i / 240) + 1;
        const posInCycle = i % 240;
        const innings = Math.floor(posInCycle / 120) + 1;
        const posInInnings = posInCycle % 120;
        const over = Math.floor(posInInnings / 6) + 1;
        const ball = (posInInnings % 6) + 1;
        const ts = baseTs + i * 1000;
        return {
          matchId: 'demo',
          seq,
          cycle,
          innings,
          over,
          ball,
          batter: 'A. Rao',
          bowler: 'K. Singh',
          runs: 1,
          batRuns: 1,
          extraRuns: 0,
          extraType: null,
          legal: true,
          wicket: null,
          score: {
            runs: posInInnings + 1,
            wickets: 0,
            overs: `${Math.floor((posInInnings + 1) / 6)}.${(posInInnings + 1) % 6}`,
            runRate: 6,
          },
          commentary: `Ball ${seq}`,
          ts,
          createdAt: new Date(ts),
        };
      });

      await Ball.insertMany(bulkBalls);

      const gzipRes = await request(app)
        .get('/api/matches/demo/balls?since=0')
        .set('Accept-Encoding', 'gzip');

      expect(gzipRes.status).toBe(200);
      expect(gzipRes.headers['content-encoding']).toBe('gzip');
      expect(gzipRes.headers.vary).toMatch(/Accept-Encoding/i);
      expect(gzipRes.body.balls).toHaveLength(1500);
      expect(gzipRes.body.balls[0].seq).toBe(1);
      expect(gzipRes.body.balls[1499].seq).toBe(1500);
      for (let i = 0; i < 1500; i += 1) {
        expect(gzipRes.body.balls[i].seq).toBe(i + 1);
      }

      const plainRes = await request(app)
        .get('/api/matches/demo/balls?since=1498')
        .set('Accept-Encoding', 'identity');
      expect(plainRes.status).toBe(200);
      expect(plainRes.headers['content-encoding']).toBeUndefined();
      expect(plainRes.body.balls.map((b) => b.seq)).toEqual([1499, 1500]);
    });
  });

  describe('POST /api/matches/:id/simulate', () => {
    it('works for admin with no body or empty {}, ignores rogue fields, and persists ball for /balls?since=', async () => {
      const r1 = await request(app)
        .post('/api/matches/demo/simulate')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(r1.status).toBe(201);
      expect(r1.body.seq).toBe(1);

      const r2 = await request(app)
        .post('/api/matches/demo/simulate')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({});
      expect(r2.status).toBe(201);
      expect(r2.body.seq).toBe(2);

      // Rogue body fields must be completely ignored
      const r3 = await request(app)
        .post('/api/matches/demo/simulate')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ runs: 99, batRuns: 99, seq: 999 });
      expect(r3.status).toBe(201);
      expect(r3.body.seq).toBe(3);
      expect(r3.body.runs).toBeLessThan(99);

      const matchesRes = await request(app).get('/api/matches');
      expect(matchesRes.body.matches[0].lastSeq).toBe(3);

      const sinceRes = await request(app).get('/api/matches/demo/balls?since=2');
      expect(sinceRes.status).toBe(200);
      expect(sinceRes.body.balls).toEqual([r3.body]);
    });

    it('returns 401 without token, 403 for fan, 404 for unknown match, and 503 if simulator missing', async () => {
      const noToken = await request(app).post('/api/matches/demo/simulate');
      expect(noToken.status).toBe(401);

      const asFan = await request(app)
        .post('/api/matches/demo/simulate')
        .set('Authorization', `Bearer ${fanToken}`);
      expect(asFan.status).toBe(403);

      const unknownMatch = await request(app)
        .post('/api/matches/does-not-exist/simulate')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(unknownMatch.status).toBe(404);
      expect(unknownMatch.body).toEqual({ error: 'Match not found' });

      const appWithoutSim = createApp({ jwtSecret: TEST_JWT_SECRET, simulator: null });
      const noSim = await request(appWithoutSim)
        .post('/api/matches/demo/simulate')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(noSim.status).toBe(503);
      expect(noSim.body).toEqual({ error: 'Simulator unavailable' });
    });
  });
});
