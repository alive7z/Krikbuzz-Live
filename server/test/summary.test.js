import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';
import {
  formatTemplateSummary,
  generateInningsSummary,
  pickInningsHighlights,
} from '../src/ai/summary.js';
import { Ball } from '../src/models/Ball.js';
import { Match } from '../src/models/Match.js';
import { seedMatch } from '../src/scripts/seedMatch.js';
import { createSimulator } from '../src/sim/simulator.js';
import { startInMemoryMongo, stopInMemoryMongo } from './helpers/mongo.js';

function makeBall(seq, overrides = {}) {
  return {
    matchId: 'demo',
    seq,
    cycle: 1,
    innings: 1,
    over: 1,
    ball: ((seq - 1) % 6) + 1,
    batter: 'A. Rao',
    bowler: 'K. Singh',
    runs: 0,
    batRuns: 0,
    extraRuns: 0,
    extraType: null,
    legal: true,
    wicket: null,
    score: { runs: 0, wickets: 0, overs: '0.1', runRate: 0 },
    commentary: 'dot ball',
    ts: Date.now() + seq * 1000,
    createdAt: new Date(),
    ...overrides,
  };
}

describe('AI innings summary', () => {
  let mongoServer;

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

  it('pickInningsHighlights selects top scorer, best bowler (excluding run-outs), and biggest over', () => {
    const balls = [
      makeBall(1, { over: 1, ball: 1, batter: 'A. Rao', bowler: 'K. Singh', runs: 4, batRuns: 4 }),
      makeBall(2, { over: 1, ball: 2, batter: 'A. Rao', bowler: 'K. Singh', runs: 6, batRuns: 6 }),
      makeBall(3, {
        over: 1, ball: 3, batter: 'A. Rao', bowler: 'K. Singh', runs: 0,
        wicket: { kind: 'run_out', playerOut: 'A. Rao' },
      }),
      makeBall(4, {
        over: 2, ball: 1, batter: 'R. Sharma', bowler: 'D. Chahar', runs: 0,
        wicket: { kind: 'bowled', playerOut: 'R. Sharma' },
      }),
    ];

    const facts = pickInningsHighlights(balls, { cycle: 1, innings: 1 });
    expect(facts.score).toEqual({ runs: 10, wickets: 2, overs: '0.4', runRate: 15 });
    expect(facts.topScorer).toMatchObject({ name: 'A. Rao', runs: 10, ballsFaced: 3 });
    expect(facts.bestBowler).toMatchObject({ name: 'D. Chahar', wickets: 1, runsConceded: 0 });
    expect(facts.biggestOver).toEqual({ over: 1, runs: 10, wickets: 1 });
  });

  it('uses AI wording on valid numbers with feature="summary", saves first, then broadcasts', async () => {
    const order = [];
    const callAI = vi.fn(async (args) => {
      expect(args.feature).toBe('summary');
      return {
        ok: true,
        provider: 'gemini',
        text: JSON.stringify({
          headline: 'Innings 1 wraps up at 10/1 in 0.2 overs.',
          highlights: [
            'A. Rao led the charge with 10 runs off 2 balls.',
            'K. Singh took 1 wicket conceding 10 runs.',
            'Over 1 yielded 10 runs and 1 wicket.',
          ],
        }),
      };
    });

    const summary = await generateInningsSummary({
      matchId: 'demo',
      cycle: 1,
      innings: 1,
      gateway: { callAI },
      loadInningsBalls: async () => [
        makeBall(1, { runs: 6, batRuns: 6 }),
        makeBall(2, { runs: 4, batRuns: 4, wicket: { kind: 'caught', playerOut: 'A. Rao' } }),
      ],
      saveSummary: async ({ summary: s }) => {
        order.push(`db:${s.source}`);
      },
      onSummary: ({ payload }) => {
        order.push(`ws:${payload.type}:${payload.summary.source}`);
      },
      logger: { warn: vi.fn() },
    });

    expect(summary.source).toBe('ai');
    expect(summary.highlights).toHaveLength(3);
    expect(order).toEqual(['db:ai', 'ws:innings_summary:ai']);
  });

  it('rejects invented numbers in AI summary and falls back to the deterministic template', async () => {
    const callAI = vi.fn(async () => ({
      ok: true,
      provider: 'gemini',
      text: JSON.stringify({
        headline: 'A commanding display!',
        highlights: [
          'A. Rao smashed 88 runs!', // hallucinated number!
          'K. Singh conceded 10 runs.',
          'Over 1 produced 10 runs.',
        ],
      }),
    }));

    const balls = [
      makeBall(1, { runs: 6, batRuns: 6 }),
      makeBall(2, { runs: 4, batRuns: 4 }),
    ];
    const facts = pickInningsHighlights(balls, { cycle: 1, innings: 1 });
    const expectedTemplate = formatTemplateSummary(facts);

    const summary = await generateInningsSummary({
      matchId: 'demo',
      cycle: 1,
      innings: 1,
      gateway: { callAI },
      loadInningsBalls: async () => balls,
      saveSummary: async () => {},
      onSummary: () => {},
      logger: { warn: vi.fn() },
    });

    expect(summary.source).toBe('template');
    expect(summary.headline).toBe(expectedTemplate.headline);
    expect(summary.highlights).toEqual(expectedTemplate.highlights);
  });

  it('persists summary on innings end via simulator and exposes lastSummary in GET /api/matches', async () => {
    const broadcasts = [];
    const sim = createSimulator({
      matchId: 'demo',
      onInningsEnd: ({ matchId, cycle, innings }) =>
        generateInningsSummary({
          matchId,
          cycle,
          innings,
          gateway: { callAI: vi.fn(async () => ({ ok: false, text: null, provider: null, reason: 'disabled' })) },
          onSummary: ({ payload }) => broadcasts.push(payload),
          logger: { warn: vi.fn() },
        }),
    });
    await sim.init();

    // Score 4 runs, then take 10 wickets to end innings 1 cleanly
    await sim.bowlOnce({ extraType: null, batRuns: 4, runningExtras: 0, wicket: null });
    for (let w = 0; w < 10; w += 1) {
      const st = sim.getSnapshot().state;
      await sim.bowlOnce({
        extraType: null,
        batRuns: 0,
        runningExtras: 0,
        wicket: { kind: 'bowled', playerOut: st.squads[st.battingSide][st.strikerIdx] },
      });
    }
    await sim.flushScoring();

    expect(broadcasts).toHaveLength(1);
    expect(broadcasts[0].type).toBe('innings_summary');
    expect(broadcasts[0].summary.innings).toBe(1);
    expect(broadcasts[0].summary.highlights).toHaveLength(3);

    const app = createApp({ jwtSecret: 'test-secret-summary' });
    const res = await request(app).get('/api/matches');
    expect(res.status).toBe(200);
    expect(res.body.matches[0].lastSummary).toEqual(broadcasts[0].summary);
  });
});
