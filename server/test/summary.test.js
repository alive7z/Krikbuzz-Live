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

describe('AI innings summary (G2 hardened)', () => {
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

  it('returns null on 0 legal balls / 0 runs and filters out snapshot rows and wrong cycles', () => {
    expect(pickInningsHighlights([], { cycle: 1, innings: 1 })).toBeNull();
    expect(
      pickInningsHighlights(
        [makeBall(1, { kind: 'snapshot', batter: '—', bowler: '—', runs: 10 })],
        { cycle: 1, innings: 1 }
      )
    ).toBeNull();
    expect(
      pickInningsHighlights(
        [makeBall(1, { cycle: 2, innings: 1, runs: 6, batRuns: 6 })],
        { cycle: 1, innings: 1 }
      )
    ).toBeNull();
  });

  it('pickInningsHighlights excludes run-outs from best bowler and prefers >=6-ball spell on 0 wickets', () => {
    // Run-out excluded
    const ballsWithRunOut = [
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

    const facts = pickInningsHighlights(ballsWithRunOut, { cycle: 1, innings: 1 });
    expect(facts.score).toEqual({ runs: 10, wickets: 2, overs: '0.4', runRate: 15 });
    expect(facts.topScorer).toMatchObject({ name: 'A. Rao', runs: 10, ballsFaced: 3 });
    expect(facts.bestBowler).toMatchObject({ name: 'D. Chahar', wickets: 1, runsConceded: 0 });
    expect(facts.biggestOver).toEqual({ over: 1, runs: 10, wickets: 1 });

    // 0-wicket innings: 0/0 off 1 ball must NOT beat 0/4 off 6 legal balls
    const zeroWicketBalls = [
      makeBall(1, { over: 1, ball: 1, bowler: 'Full Spell', runs: 1, batRuns: 1 }),
      makeBall(2, { over: 1, ball: 2, bowler: 'Full Spell', runs: 1, batRuns: 1 }),
      makeBall(3, { over: 1, ball: 3, bowler: 'Full Spell', runs: 1, batRuns: 1 }),
      makeBall(4, { over: 1, ball: 4, bowler: 'Full Spell', runs: 1, batRuns: 1 }),
      makeBall(5, { over: 1, ball: 5, bowler: 'Full Spell', runs: 0, batRuns: 0 }),
      makeBall(6, { over: 1, ball: 6, bowler: 'Full Spell', runs: 0, batRuns: 0 }),
      makeBall(7, { over: 2, ball: 1, bowler: 'One Ball', runs: 0, batRuns: 0 }),
    ];
    const zeroFacts = pickInningsHighlights(zeroWicketBalls, { cycle: 1, innings: 1 });
    expect(zeroFacts.bestBowler).toMatchObject({
      name: 'Full Spell',
      wickets: 0,
      legalBalls: 6,
      overs: '1.0',
    });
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
    expect(summary.total).toBe('10/1');
    expect(summary.overs).toBe('0.2');
    expect(summary.highlights).toHaveLength(3);
    expect(order).toEqual(['db:ai', 'ws:innings_summary:ai']);
  });

  it('rejects ONLY failing lines (invented number, false century, HTML) while preserving passing sibling lines', async () => {
    const callAI = vi.fn(async () => ({
      ok: true,
      provider: 'gemini',
      text: JSON.stringify({
        headline: 'A commanding century display!', // false century -> template fallback!
        highlights: [
          'A. Rao smashed 88 runs!', // hallucinated number -> template fallback!
          'K. Singh bowled <b>brilliantly</b>.', // HTML tag -> template fallback!
          'Over 1 produced 10 runs.', // valid -> kept!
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

    expect(summary.source).toBe('ai');
    expect(summary.headline).toBe(expectedTemplate.headline);
    expect(summary.highlights[0]).toBe(expectedTemplate.highlights[0]);
    expect(summary.highlights[1]).toBe(expectedTemplate.highlights[1]);
    expect(summary.highlights[2]).toBe('Over 1 produced 10 runs.');
  });

  it('falls back cleanly when AI is disabled and never overwrites Match.state on async save', async () => {
    // Seed live innings 2 state in MongoDB before summary finishes saving.
    await Match.updateOne(
      { _id: 'demo' },
      { $set: { state: { innings: 2, runs: 18, wickets: 1 } } }
    );

    const summary = await generateInningsSummary({
      matchId: 'demo',
      cycle: 1,
      innings: 1,
      gateway: {
        callAI: vi.fn(async () => ({ ok: false, text: null, provider: null, reason: 'disabled' })),
      },
      loadInningsBalls: async () => [
        makeBall(1, { runs: 6, batRuns: 6 }),
        makeBall(2, { runs: 4, batRuns: 4 }),
      ],
      onSummary: () => {},
      logger: { warn: vi.fn() },
    });

    expect(summary.source).toBe('template');

    const stored = await Match.findById('demo').lean();
    // Live Match.state MUST be completely untouched by top-level $set: { lastSummary }!
    expect(stored.state.innings).toBe(2);
    expect(stored.state.runs).toBe(18);
    expect(stored.state.wickets).toBe(1);
    expect(stored.lastSummary.innings).toBe(1);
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
