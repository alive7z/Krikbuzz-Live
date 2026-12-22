import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  buildAllowedNumbersForSummary,
  formatTemplateSummary,
  generateInningsSummary,
  pickInningsHighlights,
} from '../../src/ai/summary.js';
import { hasInvalidNumber } from '../../src/ai/numberCheck.js';
import { applyBall, createInitialMatchState, generateNextBallEvent } from '../../src/domain/applyBall.js';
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

function buildSeededInnings(seed, cycle = 1) {
  const rng = createRng(seed * 6151);
  let state = createInitialMatchState(DEMO_MATCH_SEED, cycle);
  const balls = [];
  let seq = 0;
  while (state.innings === 1 && state.status === 'live' && balls.length < 220) {
    seq += 1;
    const { ballDoc, nextState, meta } = applyBall(state, generateNextBallEvent(state, rng), {
      seq,
      ts: 1_700_000_000_000 + seq * 2500,
    });
    balls.push(ballDoc);
    state = nextState;
    if (meta.inningsEnded) break;
  }
  return balls;
}

describe('G2 Spec: AI Innings Summary (100 Seeded Innings + Number Check + Fallback)', () => {
  describe('100 seeded innings highlight picking & template verification', () => {
    const seeds = Array.from({ length: 100 }, (_, i) => i + 1);

    test.each(seeds)('innings #%i picks accurate top scorer, best bowler, biggest over', (seed) => {
      const balls = buildSeededInnings(seed, 1);
      const facts = pickInningsHighlights(balls, { ...DEMO_MATCH_SEED, cycle: 1 }, 1);
      expect(facts).not.toBeNull();

      // Independent verification
      const batterRuns = new Map();
      const bowlerWkts = new Map();
      const overRuns = new Map();
      let totalRuns = 0;
      let totalWkts = 0;

      for (const b of balls) {
        totalRuns += b.runs;
        if (b.wicket) {
          totalWkts += 1;
          if (b.wicket.kind !== 'run_out') {
            bowlerWkts.set(b.bowler, (bowlerWkts.get(b.bowler) ?? 0) + 1);
          }
        }
        batterRuns.set(b.batter, (batterRuns.get(b.batter) ?? 0) + b.batRuns);
        overRuns.set(b.over, (overRuns.get(b.over) ?? 0) + b.runs);
      }

      expect(facts.score.runs).toBe(totalRuns);
      expect(facts.score.wickets).toBe(totalWkts);

      if (facts.topScorer) {
        const maxBatterRuns = Math.max(...batterRuns.values());
        expect(facts.topScorer.runs).toBe(maxBatterRuns);
      }

      if (facts.bestBowler) {
        const maxWkts = bowlerWkts.size > 0 ? Math.max(...bowlerWkts.values()) : 0;
        expect(facts.bestBowler.wickets).toBe(maxWkts);
      }

      if (facts.biggestOver) {
        const maxOverRuns = Math.max(...overRuns.values());
        expect(facts.biggestOver.runs).toBe(maxOverRuns);
      }

      const allowed = buildAllowedNumbersForSummary(facts);
      const tpl = formatTemplateSummary(facts);
      const topRuns = facts.topScorer?.runs ?? 0;
      const ctx = { isHalfCentury: topRuns >= 50 && topRuns < 100, isCentury: topRuns >= 100 };

      expect(hasInvalidNumber(tpl.headline, allowed, ctx)).toBe(false);
      expect(tpl.highlights).toHaveLength(3);
      for (const line of tpl.highlights) {
        expect(hasInvalidNumber(line, allowed, ctx)).toBe(false);
      }
    });
  });

  describe('Edge cases, per-line number check, template fallback & race-safe save (14 cases)', () => {
    let mongoServer;

    beforeAll(async () => {
      mongoServer = await startInMemoryMongo();
    });

    afterAll(async () => {
      await stopInMemoryMongo(mongoServer);
    });

    beforeEach(async () => {
      await Match.deleteMany({});
    });

    test('returns null on 0-ball innings', () => {
      expect(pickInningsHighlights([], { ...DEMO_MATCH_SEED, cycle: 1 }, 1)).toBeNull();
    });

    test('returns null on snapshot-only rows', () => {
      const snaps = [{ kind: 'snapshot', cycle: 1, innings: 1, batter: '—', bowler: '—', runs: 0, legal: false }];
      expect(pickInningsHighlights(snaps, { ...DEMO_MATCH_SEED, cycle: 1 }, 1)).toBeNull();
    });

    test('isolates highlights strictly by exact cycle', () => {
      const c1 = buildSeededInnings(11, 1);
      const c2 = buildSeededInnings(22, 2);
      const facts = pickInningsHighlights([...c1, ...c2], { ...DEMO_MATCH_SEED, cycle: 2 }, 1);
      const c2Runs = c2.reduce((s, b) => s + b.runs, 0);
      expect(facts.score.runs).toBe(c2Runs);
    });

    test('0-wicket innings prefers >=6-legal-ball economical spell over 1-ball 0/0', () => {
      const balls = [];
      for (let i = 1; i <= 6; i += 1) {
        balls.push({
          seq: i, cycle: 1, innings: 1, over: 1, ball: i, batter: 'A. Mehta', bowler: 'Z. Qureshi',
          runs: 1, batRuns: 1, extraRuns: 0, extraType: null, legal: true, wicket: null,
          score: { runs: i, wickets: 0, overs: `0.${i}`, runRate: 6 },
        });
      }
      balls.push({
        seq: 7, cycle: 1, innings: 1, over: 2, ball: 1, batter: 'A. Mehta', bowler: 'F. Siddiqui',
        runs: 0, batRuns: 0, extraRuns: 0, extraType: null, legal: true, wicket: null,
        score: { runs: 6, wickets: 0, overs: '1.1', runRate: 5.14 },
      });
      const facts = pickInningsHighlights(balls, { ...DEMO_MATCH_SEED, cycle: 1 }, 1);
      expect(facts.bestBowler.name).toBe('Z. Qureshi');
    });

    test('excludes run_out from best bowler wickets', () => {
      const balls = [
        {
          seq: 1, cycle: 1, innings: 1, over: 1, ball: 1, batter: 'A. Mehta', bowler: 'Z. Qureshi',
          runs: 0, batRuns: 0, extraRuns: 0, extraType: null, legal: true,
          wicket: { kind: 'run_out', playerOut: 'A. Mehta' },
          score: { runs: 0, wickets: 1, overs: '0.1', runRate: 0 },
        },
      ];
      const facts = pickInningsHighlights(balls, { ...DEMO_MATCH_SEED, cycle: 1 }, 1);
      expect(facts.bestBowler.wickets).toBe(0);
    });

    test('excludes seq, cycle, and ts from allowed summary whitelist', () => {
      const balls = [{
        seq: 9876, cycle: 42, ts: 1799999999, innings: 1, over: 1, ball: 1,
        batter: 'A. Mehta', bowler: 'Z. Qureshi', runs: 4, batRuns: 4, extraRuns: 0,
        extraType: null, legal: true, wicket: null,
        score: { runs: 4, wickets: 0, overs: '0.1', runRate: 24 },
      }];
      const facts = pickInningsHighlights(balls, { ...DEMO_MATCH_SEED, cycle: 42 }, 1);
      const allowed = buildAllowedNumbersForSummary(facts);
      expect(allowed.has('9876')).toBe(false);
      expect(allowed.has('42')).toBe(false);
      expect(allowed.has('1799999999')).toBe(false);
    });

    test.each([
      ['AI disabled', { ok: false, reason: 'disabled' }],
      ['AI timeout', { ok: false, reason: 'timeout' }],
      ['AI bad JSON', { ok: true, text: 'not-json', provider: 'mock' }],
    ])('falls back cleanly to template when %s', async (_label, aiRes) => {
      const balls = buildSeededInnings(3, 1);
      const saved = [];
      const summary = await generateInningsSummary({
        matchId: 'demo',
        cycle: 1,
        innings: 1,
        matchMeta: DEMO_MATCH_SEED,
        gateway: { callAI: vi.fn(async () => aiRes) },
        loadInningsBalls: async () => balls,
        saveSummary: async (s) => saved.push(s),
        logger: { warn: vi.fn() },
      });
      expect(summary.source).toBe('template');
      expect(summary.highlights).toHaveLength(3);
      expect(saved).toHaveLength(1);
    });

    test('rejects ONLY the highlight line with an invented number, keeping valid sibling lines', async () => {
      const balls = buildSeededInnings(5, 1);
      const facts = pickInningsHighlights(balls, { ...DEMO_MATCH_SEED, cycle: 1 }, 1);
      const tpl = formatTemplateSummary(facts);
      const callAI = vi.fn(async () => ({
        ok: true,
        provider: 'mock',
        text: JSON.stringify({
          headline: `India posted ${facts.score.runs}/${facts.score.wickets}!`,
          highlights: [
            `${facts.topScorer.name} smashed ${facts.topScorer.runs}.`,
            'Bowler took 99 imaginary wickets!',
            `Over ${facts.biggestOver.over} delivered ${facts.biggestOver.runs} runs.`,
          ],
        }),
      }));

      const summary = await generateInningsSummary({
        matchId: 'demo',
        cycle: 1,
        innings: 1,
        matchMeta: DEMO_MATCH_SEED,
        gateway: { callAI },
        loadInningsBalls: async () => balls,
        saveSummary: async () => {},
        logger: { warn: vi.fn() },
      });

      expect(summary.headline).toBe(`India posted ${facts.score.runs}/${facts.score.wickets}!`);
      expect(summary.highlights[0]).toBe(`${facts.topScorer.name} smashed ${facts.topScorer.runs}.`);
      expect(summary.highlights[1]).toBe(tpl.highlights[1]);
      expect(summary.highlights[2]).toBe(`Over ${facts.biggestOver.over} delivered ${facts.biggestOver.runs} runs.`);
    });

    test('rejects invented century when top scorer < 100', async () => {
      const balls = [{
        seq: 1, cycle: 1, innings: 1, over: 1, ball: 1, batter: 'A. Mehta', bowler: 'Z. Qureshi',
        runs: 4, batRuns: 4, extraRuns: 0, extraType: null, legal: true, wicket: null,
        score: { runs: 4, wickets: 0, overs: '0.1', runRate: 24 },
      }];
      const facts = pickInningsHighlights(balls, { ...DEMO_MATCH_SEED, cycle: 1 }, 1);
      const tpl = formatTemplateSummary(facts);
      const summary = await generateInningsSummary({
        matchId: 'demo',
        cycle: 1,
        innings: 1,
        matchMeta: DEMO_MATCH_SEED,
        gateway: {
          callAI: vi.fn(async () => ({
            ok: true,
            provider: 'mock',
            text: JSON.stringify({ headline: 'Brilliant century!', highlights: ['<b>bad</b>', 'x'.repeat(200), tpl.highlights[2]] }),
          })),
        },
        loadInningsBalls: async () => balls,
        saveSummary: async () => {},
        logger: { warn: vi.fn() },
      });
      expect(summary.headline).toBe(tpl.headline);
      expect(summary.highlights[0]).toBe(tpl.highlights[0]);
      expect(summary.highlights[1]).toBe(tpl.highlights[1]);
    });

    test('saves summary at top-level Match.lastSummary without overwriting Match.state', async () => {
      await Match.create({
        ...DEMO_MATCH_SEED,
        cycle: 1,
        lastSeq: 50,
        state: { innings: 2, runs: 22, wickets: 1, legalBalls: 12, status: 'live' },
      });
      const balls = buildSeededInnings(7, 1);
      await generateInningsSummary({
        matchId: 'demo',
        cycle: 1,
        innings: 1,
        matchMeta: DEMO_MATCH_SEED,
        gateway: { callAI: vi.fn(async () => ({ ok: false, reason: 'disabled' })) },
        loadInningsBalls: async () => balls,
        logger: { warn: vi.fn() },
      });

      const doc = await Match.findById('demo').lean();
      expect(doc.state).toEqual({ innings: 2, runs: 22, wickets: 1, legalBalls: 12, status: 'live' });
      expect(doc.lastSummary?.innings).toBe(1);
    });

    test('handles gateway exception safely without throwing', async () => {
      const balls = buildSeededInnings(9, 1);
      const summary = await generateInningsSummary({
        matchId: 'demo',
        cycle: 1,
        innings: 1,
        matchMeta: DEMO_MATCH_SEED,
        gateway: { callAI: vi.fn(async () => { throw new Error('boom'); }) },
        loadInningsBalls: async () => balls,
        saveSummary: async () => {},
        logger: { warn: vi.fn() },
      });
      expect(summary.source).toBe('template');
    });

    test('broadcasts innings_summary only after saving to Match', async () => {
      const order = [];
      const balls = buildSeededInnings(12, 1);
      await generateInningsSummary({
        matchId: 'demo',
        cycle: 1,
        innings: 1,
        matchMeta: DEMO_MATCH_SEED,
        gateway: { callAI: vi.fn(async () => ({ ok: false, reason: 'disabled' })) },
        loadInningsBalls: async () => balls,
        saveSummary: async () => order.push('save'),
        onSummary: () => order.push('broadcast'),
        logger: { warn: vi.fn() },
      });
      expect(order).toEqual(['save', 'broadcast']);
    });
  });
});
