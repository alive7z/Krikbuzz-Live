import { describe, it, expect } from 'vitest';
import {
  ASK_FALLBACK,
  resolvePlayerName,
  computeMatchStats,
  getPlayerStats,
  answerFromIntent,
} from '../src/domain/stats.js';

const matchMeta = {
  squads: {
    home: ['A. Rao', 'R. Singh', 'V. Patel'],
    away: ['K. Singh', 'M. Khan', 'J. Sharma'],
  },
  state: { innings: 1, target: null },
};

function ball(seq, overrides = {}) {
  return {
    seq,
    innings: 1,
    over: 1,
    ball: 1,
    batter: 'A. Rao',
    bowler: 'K. Singh',
    runs: 0,
    batRuns: 0,
    extraRuns: 0,
    extraType: null,
    legal: true,
    wicket: null,
    ...overrides,
  };
}

describe('Ask-the-match pure cricket stats', () => {
  it('resolvePlayerName normalizes case, dots, spaces, and handles ambiguity', () => {
    expect(resolvePlayerName('a rao', matchMeta.squads)).toEqual({
      name: 'A. Rao',
      ambiguous: false,
    });
    expect(resolvePlayerName('A. Rao', matchMeta.squads)).toEqual({
      name: 'A. Rao',
      ambiguous: false,
    });
    expect(resolvePlayerName('rao', matchMeta.squads)).toEqual({
      name: 'A. Rao',
      ambiguous: false,
    });
    expect(resolvePlayerName('Singh', matchMeta.squads)).toEqual({
      name: null,
      ambiguous: true,
    });
    expect(resolvePlayerName('Unknown', matchMeta.squads)).toEqual({
      name: null,
      ambiguous: false,
    });
  });

  it('handles wides, no-balls, byes, and leg-byes accurately under cricket rules', () => {
    const balls = [
      // Wide + 1 running extra = 2 team runs, 2 extras, 2 bowler conceded, NOT ball faced
      ball(1, { over: 1, ball: 1, runs: 2, batRuns: 0, extraRuns: 2, extraType: 'wide', legal: false }),
      // No-ball + 4 batRuns = 5 team runs, 4 batRuns, 1 extra, 5 bowler conceded, counts as ball faced, NOT legal
      ball(2, { over: 1, ball: 1, runs: 5, batRuns: 4, extraRuns: 1, extraType: 'noball', legal: false }),
      // Bye 2 = 2 team runs, 2 extras, 0 batRuns, 0 bowler conceded, legal
      ball(3, { over: 1, ball: 1, runs: 2, batRuns: 0, extraRuns: 2, extraType: 'bye', legal: true }),
      // Leg-bye 1 = 1 team run, 1 extra, 0 batRuns, 0 bowler conceded, legal
      ball(4, { over: 1, ball: 2, runs: 1, batRuns: 0, extraRuns: 1, extraType: 'legbye', legal: true }),
    ];

    const stats = computeMatchStats(balls, matchMeta);
    expect(stats.score).toEqual({ runs: 10, wickets: 0, overs: '0.2', runRate: 30 });
    expect(stats.extras).toEqual({ total: 6, wide: 2, noball: 1, bye: 2, legbye: 1 });
    expect(stats.fours).toBe(1);
    expect(stats.sixes).toBe(0);

    // Batter faced no-ball + bye + legbye = 3 balls (wide excluded), 4 batRuns.
    expect(stats.batters['A. Rao']).toEqual({
      name: 'A. Rao',
      runs: 4,
      ballsFaced: 3,
      fours: 1,
      sixes: 0,
      strikeRate: 133.33,
    });

    // Bowler conceded wide (2) + noball (1+4=5) = 7; bye/legbye excluded; 2 legal balls.
    expect(stats.bowlers['K. Singh']).toEqual({
      name: 'K. Singh',
      wickets: 0,
      runsConceded: 7,
      legalBalls: 2,
      overs: '0.2',
      economy: 21,
    });
  });

  it('run-out does NOT credit bowler wickets or top_wicket_taker', () => {
    const balls = [
      ball(1, {
        over: 1,
        ball: 1,
        runs: 0,
        wicket: { kind: 'run_out', playerOut: 'A. Rao' },
      }),
    ];

    const stats = computeMatchStats(balls, matchMeta);
    expect(stats.score.wickets).toBe(1);
    expect(stats.bowlers['K. Singh'].wickets).toBe(0);
    expect(stats.topWicketTaker).toBeNull();
    expect(answerFromIntent({ intent: 'top_wicket_taker' }, balls, matchMeta)).toBe(
      'No bowler wickets taken yet.'
    );
  });

  it('handles 0 balls cleanly for strike rate and economy (never NaN or Infinity)', () => {
    const balls = [
      // Only a wide bowled: batter has 0 balls faced, bowler has 0 legal balls.
      ball(1, { runs: 1, batRuns: 0, extraRuns: 1, extraType: 'wide', legal: false }),
    ];

    const stats = computeMatchStats(balls, matchMeta);
    expect(stats.batters['A. Rao'].strikeRate).toBe(0);
    expect(stats.bowlers['K. Singh'].economy).toBe(0);
    expect(Number.isFinite(stats.batters['A. Rao'].strikeRate)).toBe(true);
    expect(Number.isFinite(stats.bowlers['K. Singh'].economy)).toBe(true);
  });

  it('resets partnership strictly after a wicket and includes post-wicket extras', () => {
    const balls = [
      ball(1, { over: 1, ball: 1, runs: 6, batRuns: 6, batter: 'A. Rao' }),
      ball(2, {
        over: 1,
        ball: 2,
        runs: 0,
        batter: 'A. Rao',
        wicket: { kind: 'caught', playerOut: 'A. Rao' },
      }),
      ball(3, { over: 1, ball: 3, runs: 1, batRuns: 0, extraRuns: 1, extraType: 'wide', legal: false, batter: 'R. Singh' }),
      ball(4, { over: 1, ball: 3, runs: 2, batRuns: 2, batter: 'R. Singh' }),
    ];

    const stats = computeMatchStats(balls, matchMeta);
    expect(stats.partnership.runs).toBe(3);
    expect(stats.partnership.legalBalls).toBe(1);
    expect(answerFromIntent({ intent: 'partnership' }, balls, matchMeta)).toContain('3 runs off 1 ball');
  });

  it('reports completed last over or falls back to in-progress over 1', () => {
    const inProgressBalls = [
      ball(1, { over: 1, ball: 1, runs: 4, batRuns: 4 }),
      ball(2, { over: 1, ball: 2, runs: 1, batRuns: 1 }),
    ];
    expect(computeMatchStats(inProgressBalls, matchMeta).lastOver).toEqual({
      complete: false,
      over: 1,
      runs: 5,
      wickets: 0,
      balls: 2,
    });
    expect(answerFromIntent({ intent: 'last_over' }, inProgressBalls, matchMeta)).toContain(
      'Over 1 in progress'
    );

    const completedPlusPartial = [
      ball(1, { over: 1, ball: 1, runs: 4, batRuns: 4 }),
      ball(2, { over: 1, ball: 2, runs: 0 }),
      ball(3, { over: 1, ball: 3, runs: 6, batRuns: 6 }),
      ball(4, { over: 1, ball: 4, runs: 0, wicket: { kind: 'bowled', playerOut: 'A. Rao' } }),
      ball(5, { over: 1, ball: 5, runs: 1, batRuns: 1, batter: 'R. Singh' }),
      ball(6, { over: 1, ball: 6, runs: 0, batter: 'R. Singh' }),
      ball(7, { over: 2, ball: 1, runs: 2, batRuns: 2, batter: 'R. Singh' }),
    ];
    expect(computeMatchStats(completedPlusPartial, matchMeta).lastOver).toEqual({
      complete: true,
      over: 1,
      runs: 11,
      wickets: 1,
      balls: 6,
    });
  });

  it('handles target in innings 1 vs innings 2 and preserves innings-1 player stats', () => {
    const inn1Balls = [
      ball(1, { innings: 1, over: 1, ball: 1, batter: 'A. Rao', bowler: 'K. Singh', runs: 6, batRuns: 6 }),
      ball(2, { innings: 1, over: 1, ball: 2, batter: 'A. Rao', bowler: 'K. Singh', runs: 4, batRuns: 4 }),
    ];
    expect(answerFromIntent({ intent: 'target' }, inn1Balls, matchMeta)).toContain(
      'No target is set yet'
    );

    const inn2Meta = {
      squads: matchMeta.squads,
      state: { innings: 2, target: 11 },
    };
    const bothBalls = [
      ...inn1Balls,
      ball(3, { innings: 2, over: 1, ball: 1, batter: 'M. Khan', bowler: 'V. Patel', runs: 4, batRuns: 4 }),
    ];

    expect(answerFromIntent({ intent: 'target' }, bothBalls, inn2Meta)).toBe(
      'Target is 11. Need 7 runs off 119 balls.'
    );

    // Player who batted only in innings 1 still returns real innings-1 runs labelled clearly.
    const raoStats = getPlayerStats(bothBalls, 'A. Rao', 2);
    expect(raoStats.battingInnings).toBe(1);
    expect(raoStats.batting.runs).toBe(10);
    expect(answerFromIntent({ intent: 'player_runs', player: 'a rao' }, bothBalls, inn2Meta)).toBe(
      'A. Rao has scored 10 runs off 2 balls (1st innings).'
    );
  });

  it('returns answers for all 14 intents, clarifies ambiguity, and refuses unknown intents/players', () => {
    const balls = [
      ball(1, { over: 1, ball: 1, batter: 'A. Rao', bowler: 'K. Singh', runs: 4, batRuns: 4 }),
      ball(2, { over: 1, ball: 2, batter: 'A. Rao', bowler: 'K. Singh', runs: 6, batRuns: 6 }),
      ball(3, {
        over: 1,
        ball: 3,
        batter: 'A. Rao',
        bowler: 'K. Singh',
        runs: 0,
        wicket: { kind: 'bowled', playerOut: 'A. Rao' },
      }),
      ball(4, { over: 1, ball: 4, batter: 'V. Patel', bowler: 'K. Singh', runs: 1, extraRuns: 1, extraType: 'wide', legal: false }),
    ];

    expect(answerFromIntent({ intent: 'score' }, balls, matchMeta)).toContain('11/1');
    expect(answerFromIntent({ intent: 'run_rate' }, balls, matchMeta)).toContain('22');
    expect(answerFromIntent({ intent: 'top_scorer' }, balls, matchMeta)).toContain('A. Rao');
    expect(answerFromIntent({ intent: 'top_wicket_taker' }, balls, matchMeta)).toContain('K. Singh');
    expect(answerFromIntent({ intent: 'player_runs', player: 'Rao' }, balls, matchMeta)).toContain('10 runs');
    expect(answerFromIntent({ intent: 'player_wickets', player: 'K. Singh' }, balls, matchMeta)).toContain('1 wicket');
    expect(answerFromIntent({ intent: 'fours' }, balls, matchMeta)).toContain('1 four');
    expect(answerFromIntent({ intent: 'sixes' }, balls, matchMeta)).toContain('1 six');
    expect(answerFromIntent({ intent: 'extras' }, balls, matchMeta)).toContain('Extras: 1');
    expect(answerFromIntent({ intent: 'strike_rate', player: 'A. Rao' }, balls, matchMeta)).toContain('333.33');
    expect(answerFromIntent({ intent: 'economy', player: 'K. Singh' }, balls, matchMeta)).toContain('22');

    // Ambiguous surname asks for clarification instead of guessing.
    const ambiguousReply = answerFromIntent({ intent: 'player_runs', player: 'Singh' }, balls, matchMeta);
    expect(ambiguousReply).toContain('More than one player matches');

    // Unknown player or unknown intent returns exact fallback string.
    expect(answerFromIntent({ intent: 'player_runs', player: 'Ghost' }, balls, matchMeta)).toBe(
      ASK_FALLBACK
    );
    expect(answerFromIntent({ intent: 'weather' }, balls, matchMeta)).toBe(ASK_FALLBACK);
    expect(answerFromIntent(null, balls, matchMeta)).toBe(ASK_FALLBACK);
  });
});
