import { describe, expect, it } from 'vitest';
import {
  calcRunRate,
  formatOvers,
  getScoreSummary,
} from '../src/domain/stats.js';
import {
  applyBall,
  createInitialMatchState,
  eventFromBall,
  formatTemplateCommentary,
  generateNextBallEvent,
} from '../src/domain/applyBall.js';

function makeMatch() {
  return {
    _id: 'demo',
    teams: {
      home: { name: 'Mumbai Meteors', shortName: 'MM' },
      away: { name: 'Jaipur Thunder', shortName: 'JT' },
    },
    squads: {
      home: Array.from({ length: 11 }, (_, i) => `H${i + 1}`),
      away: Array.from({ length: 11 }, (_, i) => `A${i + 1}`),
    },
    cycle: 1,
  };
}

function normal(batRuns) {
  return { extraType: null, batRuns, runningExtras: 0, wicket: null };
}

function deepFreeze(obj) {
  if (obj && typeof obj === 'object' && !Object.isFrozen(obj)) {
    Object.freeze(obj);
    for (const value of Object.values(obj)) {
      deepFreeze(value);
    }
  }
  return obj;
}

describe('Domain stats helpers', () => {
  it('formats overs accurately', () => {
    expect(formatOvers(0)).toBe('0.0');
    expect(formatOvers(1)).toBe('0.1');
    expect(formatOvers(6)).toBe('1.0');
    expect(formatOvers(7)).toBe('1.1');
    expect(formatOvers(21)).toBe('3.3');
    expect(formatOvers(120)).toBe('20.0');
  });

  it('calcRunRate returns 0 when legalBalls is 0 and rounds to 2 decimals', () => {
    expect(calcRunRate(0, 0)).toBe(0);
    expect(calcRunRate(12, 0)).toBe(0);
    expect(formatOvers(21)).toBe('3.3');
    expect(calcRunRate(38, 21)).toBe(10.86);
    expect(getScoreSummary({ runs: 38, wickets: 1, legalBalls: 21 })).toEqual({
      runs: 38,
      wickets: 1,
      overs: '3.3',
      runRate: 10.86,
    });
  });
});

describe('Domain applyBall scoring engine', () => {
  it('1. handles legal balls 0, 1, 2, 3, 4, 6 accurately', () => {
    let state = createInitialMatchState(makeMatch(), 1);
    const deliveries = [0, 1, 2, 3, 4, 6];
    let expectedRuns = 0;

    deliveries.forEach((runs, idx) => {
      const { nextState, ballDoc } = applyBall(state, normal(runs), {
        seq: idx + 1,
        ts: 1000 + idx,
      });
      expectedRuns += runs;

      expect(ballDoc.runs).toBe(runs);
      expect(ballDoc.batRuns).toBe(runs);
      expect(ballDoc.extraRuns).toBe(0);
      expect(ballDoc.extraType).toBeNull();
      expect(ballDoc.legal).toBe(true);
      expect(nextState.runs).toBe(expectedRuns);
      expect(nextState.legalBalls).toBe(idx + 1);
      expect(ballDoc.score.overs).toBe(formatOvers(idx + 1));
      expect(ballDoc.score.runRate).toBe(calcRunRate(expectedRuns, idx + 1));
      state = nextState;
    });

    expect(state.runs).toBe(16);
    expect(state.legalBalls).toBe(6);
    expect(state.extras).toBe(0);
  });

  it('3. wide on ball 1 stays at over 1, ball 1 with overs "0.0", then next legal ball is also over 1, ball 1 with overs "0.1"', () => {
    const s0 = createInitialMatchState(makeMatch(), 1);

    const wide = applyBall(
      s0,
      { extraType: 'wide', batRuns: 0, runningExtras: 0, wicket: null },
      { seq: 1, ts: 100 }
    );
    expect(wide.ballDoc.over).toBe(1);
    expect(wide.ballDoc.ball).toBe(1);
    expect(wide.ballDoc.legal).toBe(false);
    expect(wide.ballDoc.score.overs).toBe('0.0');

    const firstLegal = applyBall(wide.nextState, normal(2), { seq: 2, ts: 200 });
    expect(firstLegal.ballDoc.over).toBe(1);
    expect(firstLegal.ballDoc.ball).toBe(1);
    expect(firstLegal.ballDoc.legal).toBe(true);
    expect(firstLegal.ballDoc.score.overs).toBe('0.1');
  });

  it('4. wide with 0 vs 1 running extra handles runs & strike, and wide on ball 5 leaves ball 6 to bowl', () => {
    const s0 = createInitialMatchState(makeMatch(), 1);

    const w0 = applyBall(
      s0,
      { extraType: 'wide', batRuns: 0, runningExtras: 0, wicket: null },
      { seq: 1, ts: 1 }
    );
    expect(w0.ballDoc.runs).toBe(1);
    expect(w0.ballDoc.batRuns).toBe(0);
    expect(w0.ballDoc.extraRuns).toBe(1);
    expect(w0.nextState.extras).toBe(1);
    expect(w0.nextState.strikerIdx).toBe(0);

    const w1 = applyBall(
      w0.nextState,
      { extraType: 'wide', batRuns: 0, runningExtras: 1, wicket: null },
      { seq: 2, ts: 2 }
    );
    expect(w1.ballDoc.runs).toBe(2);
    expect(w1.ballDoc.batRuns).toBe(0);
    expect(w1.ballDoc.extraRuns).toBe(2);
    expect(w1.nextState.runs).toBe(3);
    expect(w1.nextState.extras).toBe(3);
    expect(w1.nextState.strikerIdx).toBe(1);
    expect(w1.nextState.nonStrikerIdx).toBe(0);

    // Advance to 4 legal balls bowled, then bowl a wide on ball 5 slot
    let st = createInitialMatchState(makeMatch(), 1);
    for (let i = 0; i < 4; i++) {
      st = applyBall(st, normal(0), { seq: i + 1, ts: i + 1 }).nextState;
    }
    const wideBall5 = applyBall(
      st,
      { extraType: 'wide', batRuns: 0, runningExtras: 0, wicket: null },
      { seq: 5, ts: 5 }
    );
    expect(wideBall5.ballDoc.over).toBe(1);
    expect(wideBall5.ballDoc.ball).toBe(5);
    expect(wideBall5.nextState.legalBalls).toBe(4);

    const legalBall5 = applyBall(wideBall5.nextState, normal(0), { seq: 6, ts: 6 });
    expect(legalBall5.ballDoc.over).toBe(1);
    expect(legalBall5.ballDoc.ball).toBe(5);
    expect(legalBall5.meta.overCompleted).toBe(false);

    const legalBall6 = applyBall(legalBall5.nextState, normal(0), { seq: 7, ts: 7 });
    expect(legalBall6.ballDoc.over).toBe(1);
    expect(legalBall6.ballDoc.ball).toBe(6);
    expect(legalBall6.meta.overCompleted).toBe(true);
  });

  it('5. no-ball adds 1 penalty + batRuns, legal=false, swaps strike only on odd batRuns', () => {
    const s0 = createInitialMatchState(makeMatch(), 1);

    const nbEven = applyBall(
      s0,
      { extraType: 'noball', batRuns: 4, runningExtras: 0, wicket: null },
      { seq: 1, ts: 1 }
    );
    expect(nbEven.ballDoc.legal).toBe(false);
    expect(nbEven.ballDoc.extraRuns).toBe(1);
    expect(nbEven.ballDoc.batRuns).toBe(4);
    expect(nbEven.ballDoc.runs).toBe(5);
    expect(nbEven.nextState.extras).toBe(1);
    expect(nbEven.nextState.legalBalls).toBe(0);
    expect(nbEven.nextState.strikerIdx).toBe(0);

    const nbOdd = applyBall(
      nbEven.nextState,
      { extraType: 'noball', batRuns: 1, runningExtras: 0, wicket: null },
      { seq: 2, ts: 2 }
    );
    expect(nbOdd.ballDoc.legal).toBe(false);
    expect(nbOdd.ballDoc.extraRuns).toBe(1);
    expect(nbOdd.ballDoc.batRuns).toBe(1);
    expect(nbOdd.ballDoc.runs).toBe(2);
    expect(nbOdd.nextState.runs).toBe(7);
    expect(nbOdd.nextState.extras).toBe(2);
    expect(nbOdd.nextState.strikerIdx).toBe(1);
  });

  it('6. byes and leg-byes are legal, add to runs & extras, batRuns=0, rotate strike on odd runs', () => {
    const s0 = createInitialMatchState(makeMatch(), 1);

    const bye1 = applyBall(
      s0,
      { extraType: 'bye', batRuns: 0, runningExtras: 1, wicket: null },
      { seq: 1, ts: 1 }
    );
    expect(bye1.ballDoc.legal).toBe(true);
    expect(bye1.ballDoc.batRuns).toBe(0);
    expect(bye1.ballDoc.extraRuns).toBe(1);
    expect(bye1.ballDoc.runs).toBe(1);
    expect(bye1.nextState.extras).toBe(1);
    expect(bye1.nextState.legalBalls).toBe(1);
    expect(bye1.nextState.strikerIdx).toBe(1);

    const lb2 = applyBall(
      bye1.nextState,
      { extraType: 'legbye', batRuns: 0, runningExtras: 2, wicket: null },
      { seq: 2, ts: 2 }
    );
    expect(lb2.ballDoc.legal).toBe(true);
    expect(lb2.ballDoc.batRuns).toBe(0);
    expect(lb2.ballDoc.extraRuns).toBe(2);
    expect(lb2.ballDoc.runs).toBe(2);
    expect(lb2.nextState.runs).toBe(3);
    expect(lb2.nextState.extras).toBe(3);
    expect(lb2.nextState.legalBalls).toBe(2);
    expect(lb2.nextState.strikerIdx).toBe(1);
  });

  it('7. rotates strike on odd runs, keeps on even, swaps at end of over (odd on ball 6 swaps twice), and changes bowler', () => {
    let state = createInitialMatchState(makeMatch(), 1);
    const initialBowler = state.bowlerIdx;

    // Odd run swaps (0 -> 1)
    state = applyBall(state, normal(1), { seq: 1, ts: 1 }).nextState;
    expect(state.strikerIdx).toBe(1);
    expect(state.nonStrikerIdx).toBe(0);

    // Even run keeps (still 1)
    state = applyBall(state, normal(2), { seq: 2, ts: 2 }).nextState;
    expect(state.strikerIdx).toBe(1);

    // Balls 3, 4, 5 dots
    for (let i = 3; i <= 5; i++) {
      state = applyBall(state, normal(0), { seq: i, ts: i }).nextState;
    }
    expect(state.strikerIdx).toBe(1);
    expect(state.bowlerIdx).toBe(initialBowler);

    // Ball 6: odd run swaps once (1 -> 0), end-of-over swaps back (0 -> 1)
    const ball6 = applyBall(state, normal(1), { seq: 6, ts: 6 });
    expect(ball6.meta.overCompleted).toBe(true);
    expect(ball6.nextState.strikerIdx).toBe(1);
    expect(ball6.nextState.nonStrikerIdx).toBe(0);
    expect(ball6.nextState.bowlerIdx).toBe(initialBowler + 1);
  });

  it('8. wicket on ball 6 replaces dismissed batter first then swaps strike for end of over; also handles non-striker run_out', () => {
    // Advance to 5 legal balls bowled: H1 on strike (idx 0), H2 non-striker (idx 1)
    let state = createInitialMatchState(makeMatch(), 1);
    for (let i = 1; i <= 5; i++) {
      state = applyBall(state, normal(0), { seq: i, ts: i }).nextState;
    }

    // Striker H1 out on ball 6 -> H3 (idx 2) enters striker slot, then end-of-over swaps -> H2 faces over 2 ball 1
    const wicketBall6 = applyBall(
      state,
      { extraType: null, batRuns: 0, runningExtras: 0, wicket: { kind: 'caught', playerOut: 'H1' } },
      { seq: 6, ts: 6 }
    );
    expect(wicketBall6.meta.overCompleted).toBe(true);
    expect(wicketBall6.nextState.wickets).toBe(1);
    expect(wicketBall6.nextState.strikerIdx).toBe(1); // H2 surviving batter faces ball 1 of over 2
    expect(wicketBall6.nextState.nonStrikerIdx).toBe(2); // H3 incoming batter at non-striker end
    expect(wicketBall6.nextState.nextBatterIdx).toBe(3);

    // Non-striker run_out mid-over replaces non-striker slot and keeps striker
    const s0 = createInitialMatchState(makeMatch(), 1);
    const runOutNonStriker = applyBall(
      s0,
      { extraType: null, batRuns: 0, runningExtras: 0, wicket: { kind: 'run_out', playerOut: 'H2' } },
      { seq: 1, ts: 1 }
    );
    expect(runOutNonStriker.nextState.strikerIdx).toBe(0); // H1 remains on strike
    expect(runOutNonStriker.nextState.nonStrikerIdx).toBe(2); // H3 replaces H2
    expect(runOutNonStriker.nextState.nextBatterIdx).toBe(3);
  });

  it('9. 10th wicket ends innings 1 cleanly without out-of-bounds access and starts innings 2 with target = runs + 1', () => {
    let state = createInitialMatchState(makeMatch(), 1);
    state = applyBall(state, normal(4), { seq: 1, ts: 1 }).nextState;
    state = applyBall(state, normal(6), { seq: 2, ts: 2 }).nextState;

    let finalInnings1;
    for (let w = 1; w <= 10; w++) {
      const playerOut = state.squads[state.battingSide][state.strikerIdx];
      expect(playerOut).toBeDefined();
      const step = applyBall(
        state,
        { extraType: null, batRuns: 0, runningExtras: 0, wicket: { kind: 'bowled', playerOut } },
        { seq: 2 + w, ts: 2 + w }
      );
      finalInnings1 = step;
      state = step.nextState;
    }

    expect(finalInnings1.meta.inningsEnded).toBe(true);
    expect(finalInnings1.meta.cycleEnded).toBe(false);
    expect(finalInnings1.ballDoc.innings).toBe(1);
    expect(finalInnings1.ballDoc.score.runs).toBe(10);
    expect(finalInnings1.ballDoc.score.wickets).toBe(10);

    expect(state.innings).toBe(2);
    expect(state.target).toBe(11);
    expect(state.runs).toBe(0);
    expect(state.wickets).toBe(0);
    expect(state.legalBalls).toBe(0);
    expect(state.battingSide).toBe('away');
    expect(state.bowlingSide).toBe('home');
    expect(state.inningsHistory).toHaveLength(1);
    expect(state.inningsHistory[0].runs).toBe(10);
  });

  it('10. innings 1 ends at exactly 20 overs (120 legal balls) even with < 10 wickets', () => {
    let state = createInitialMatchState(makeMatch(), 1);
    let last;

    for (let i = 1; i <= 120; i++) {
      last = applyBall(state, normal(1), { seq: i, ts: i });
      state = last.nextState;
      if (i < 120) {
        expect(last.meta.inningsEnded).toBe(false);
      }
    }

    expect(last.ballDoc.over).toBe(20);
    expect(last.ballDoc.ball).toBe(6);
    expect(last.ballDoc.score.overs).toBe('20.0');
    expect(last.ballDoc.score.runs).toBe(120);
    expect(last.ballDoc.score.wickets).toBe(0);
    expect(last.meta.inningsEnded).toBe(true);
    expect(last.meta.overCompleted).toBe(true);
    expect(state.innings).toBe(2);
    expect(state.target).toBe(121);
  });

  it('11. innings 2 ends immediately when runs >= target (mid-over) and rolls to cycle + 1', () => {
    let state = createInitialMatchState(makeMatch(), 3);
    state = applyBall(state, normal(6), { seq: 500, ts: 500 }).nextState;

    // All out for 6 in innings 1 -> target is 7
    for (let w = 1; w <= 10; w++) {
      const playerOut = state.squads[state.battingSide][state.strikerIdx];
      state = applyBall(
        state,
        { extraType: null, batRuns: 0, runningExtras: 0, wicket: { kind: 'lbw', playerOut } },
        { seq: 500 + w, ts: 500 + w }
      ).nextState;
    }

    expect(state.innings).toBe(2);
    expect(state.target).toBe(7);

    // Ball 1: 4 runs (not won yet)
    const b1 = applyBall(state, normal(4), { seq: 511, ts: 511 });
    expect(b1.meta.inningsEnded).toBe(false);
    expect(b1.meta.cycleEnded).toBe(false);

    // Ball 2: 4 runs -> total 8 >= 7 (wins mid-over on 0.2!)
    const b2 = applyBall(b1.nextState, normal(4), { seq: 512, ts: 512 });
    expect(b2.meta.inningsEnded).toBe(true);
    expect(b2.meta.cycleEnded).toBe(true);
    expect(b2.ballDoc.seq).toBe(512);
    expect(b2.ballDoc.cycle).toBe(3);
    expect(b2.ballDoc.innings).toBe(2);
    expect(b2.ballDoc.score.overs).toBe('0.2');
    expect(b2.ballDoc.score.runs).toBe(8);

    expect(b2.nextState.cycle).toBe(4);
    expect(b2.nextState.innings).toBe(1);
    expect(b2.nextState.runs).toBe(0);
    expect(b2.nextState.wickets).toBe(0);
    expect(b2.nextState.legalBalls).toBe(0);
    expect(b2.nextState.target).toBeNull();
    expect(b2.nextState.inningsHistory).toEqual([]);
  });

  it('12. uses 1-indexed over and ball numbering consistently', () => {
    let state = createInitialMatchState(makeMatch(), 1);
    const seen = new Map();

    for (let i = 1; i <= 21; i++) {
      const step = applyBall(state, normal(1), { seq: i, ts: i });
      seen.set(i, {
        over: step.ballDoc.over,
        ball: step.ballDoc.ball,
        overs: step.ballDoc.score.overs,
      });
      state = step.nextState;
    }

    expect(seen.get(1)).toEqual({ over: 1, ball: 1, overs: '0.1' });
    expect(seen.get(6)).toEqual({ over: 1, ball: 6, overs: '1.0' });
    expect(seen.get(7)).toEqual({ over: 2, ball: 1, overs: '1.1' });
    expect(seen.get(21)).toEqual({ over: 4, ball: 3, overs: '3.3' });
  });

  it('13. does NOT mutate the input state object', () => {
    const state = deepFreeze(createInitialMatchState(makeMatch(), 1));
    const snapshot = JSON.stringify(state);

    const step1 = applyBall(state, normal(1), { seq: 1, ts: 1 });
    expect(JSON.stringify(state)).toBe(snapshot);
    expect(step1.nextState.runs).toBe(1);
    expect(step1.nextState.strikerIdx).toBe(1);
  });

  it('14. eventFromBall round-trips wides, no-balls, byes, leg-byes, wickets, and innings-1 end identically', () => {
    const events = [
      { extraType: 'wide', batRuns: 0, runningExtras: 0, wicket: null },
      { extraType: 'wide', batRuns: 0, runningExtras: 1, wicket: null },
      { extraType: 'noball', batRuns: 4, runningExtras: 0, wicket: null },
      { extraType: 'noball', batRuns: 1, runningExtras: 0, wicket: null },
      { extraType: 'bye', batRuns: 0, runningExtras: 1, wicket: null },
      { extraType: 'legbye', batRuns: 0, runningExtras: 2, wicket: null },
      { extraType: null, batRuns: 0, runningExtras: 0, wicket: { kind: 'caught', playerOut: null } },
      normal(3),
      normal(4),
      normal(1),
      normal(0),
      normal(2),
    ];

    let liveState = createInitialMatchState(makeMatch(), 1);
    const storedBalls = [];

    events.forEach((ev, idx) => {
      const event = ev.wicket
        ? { ...ev, wicket: { ...ev.wicket, playerOut: liveState.squads[liveState.battingSide][liveState.strikerIdx] } }
        : ev;
      const step = applyBall(liveState, event, { seq: idx + 1, ts: 1000 + idx });
      storedBalls.push(step.ballDoc);
      liveState = step.nextState;
    });

    // Finish innings 1 via remaining wickets so we also round-trip an innings-ending ball
    while (liveState.innings === 1) {
      const playerOut = liveState.squads[liveState.battingSide][liveState.strikerIdx];
      const step = applyBall(
        liveState,
        { extraType: null, batRuns: 0, runningExtras: 0, wicket: { kind: 'bowled', playerOut } },
        { seq: storedBalls.length + 1, ts: 2000 + storedBalls.length }
      );
      storedBalls.push(step.ballDoc);
      liveState = step.nextState;
    }

    // Replay purely from stored ballDocs via eventFromBall
    let rebuilt = createInitialMatchState(makeMatch(), 1);
    for (const ballDoc of storedBalls) {
      const step = applyBall(rebuilt, eventFromBall(ballDoc), {
        seq: ballDoc.seq,
        ts: ballDoc.ts,
      });
      expect(step.ballDoc.score).toEqual(ballDoc.score);
      expect(step.ballDoc.runs).toBe(ballDoc.runs);
      expect(step.ballDoc.extraRuns).toBe(ballDoc.extraRuns);
      expect(step.ballDoc.batRuns).toBe(ballDoc.batRuns);
      rebuilt = step.nextState;
    }

    expect(rebuilt).toEqual(liveState);
  });

  it('15. formatTemplateCommentary returns a non-empty line for runs, extras, and wickets', () => {
    const base = { batter: 'A. Rao', bowler: 'K. Singh' };
    const samples = [
      { ...base, runs: 0, batRuns: 0, extraType: null, wicket: null },
      { ...base, runs: 1, batRuns: 1, extraType: null, wicket: null },
      { ...base, runs: 4, batRuns: 4, extraType: null, wicket: null },
      { ...base, runs: 6, batRuns: 6, extraType: null, wicket: null },
      { ...base, runs: 1, batRuns: 0, extraType: 'wide', wicket: null },
      { ...base, runs: 2, batRuns: 1, extraType: 'noball', wicket: null },
      { ...base, runs: 2, batRuns: 0, extraType: 'bye', wicket: null },
      { ...base, runs: 1, batRuns: 0, extraType: 'legbye', wicket: null },
      { ...base, runs: 0, batRuns: 0, extraType: null, wicket: { kind: 'bowled', playerOut: 'A. Rao' } },
      { ...base, runs: 0, batRuns: 0, extraType: null, wicket: { kind: 'caught', playerOut: 'A. Rao' } },
      { ...base, runs: 0, batRuns: 0, extraType: null, wicket: { kind: 'run_out', playerOut: 'A. Rao' } },
    ];

    for (const ball of samples) {
      const line = formatTemplateCommentary(ball);
      expect(typeof line).toBe('string');
      expect(line.trim().length).toBeGreaterThan(0);
    }
  });

  it('generateNextBallEvent never produces both extraType and wicket', () => {
    const state = createInitialMatchState(makeMatch(), 1);
    let seed = 42;
    const rng = () => {
      seed = (seed * 1664525 + 1013904223) % 4294967296;
      return seed / 4294967296;
    };

    for (let i = 0; i < 500; i++) {
      const event = generateNextBallEvent(state, rng);
      expect(event.extraType !== null && event.wicket !== null).toBe(false);
    }
  });
});
