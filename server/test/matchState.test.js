import { describe, expect, it } from 'vitest';
import {
  MAX_BALLS_IN_MEMORY,
  MAX_CHAT_MESSAGES_IN_MEMORY,
  computeReconnectDelay,
  countBallFilters,
  filterBalls,
  getCurrentOverBalls,
  getInitialSince,
  groupBallsByOver,
  mergeBalls,
  mergeChatMessage,
  patchBallCommentary,
} from '../../client/src/utils/matchState.js';

function ball(seq, innings = 1, over = 1, runs = 1, extraType = null) {
  return {
    type: 'ball',
    seq,
    innings,
    over,
    ball: ((seq - 1) % 6) + 1,
    runs,
    extraType,
    legal: extraType !== 'wide' && extraType !== 'noball',
  };
}

describe('client matchState helpers', () => {
  it('computes safe initial since offset', () => {
    expect(getInitialSince(100)).toBe(70);
    expect(getInitialSince(30)).toBe(0);
    expect(getInitialSince(10)).toBe(0);
    expect(getInitialSince(0)).toBe(0);
    expect(getInitialSince(null)).toBe(0);
    expect(getInitialSince(undefined)).toBe(0);
  });

  it('mergeBalls deduplicates same seq, sorts descending, ignores invalid balls, and caps memory', () => {
    let list = [];
    list = mergeBalls(list, ball(2));
    list = mergeBalls(list, ball(5));
    list = mergeBalls(list, ball(3));
    expect(list.map((b) => b.seq)).toEqual([5, 3, 2]);

    // Duplicate returns same array unchanged
    const afterDup = mergeBalls(list, ball(3));
    expect(afterDup).toBe(list);
    expect(afterDup.map((b) => b.seq)).toEqual([5, 3, 2]);

    // Invalid balls ignored
    expect(mergeBalls(list, null)).toBe(list);
    expect(mergeBalls(list, { type: 'ball' })).toBe(list);

    // Cap at maxCount keeping newest (highest seq) balls
    let big = [];
    for (let i = 1; i <= MAX_BALLS_IN_MEMORY + 25; i++) {
      big = mergeBalls(big, ball(i));
    }
    expect(big).toHaveLength(MAX_BALLS_IN_MEMORY);
    expect(big[0].seq).toBe(MAX_BALLS_IN_MEMORY + 25);
    expect(big.at(-1).seq).toBe(26);
  });

  it('getCurrentOverBalls isolates latest innings+over ascending (including wides) and switches on new over', () => {
    expect(getCurrentOverBalls([])).toEqual([]);

    const over1Completed = [
      ball(1, 1, 1, 1),
      ball(2, 1, 1, 1, 'wide'),
      ball(3, 1, 1, 4),
      ball(4, 1, 1, 0),
      ball(5, 1, 1, 2),
      ball(6, 1, 1, 1),
      ball(7, 1, 1, 0),
    ].reverse(); // descending like BallFeed

    const o1 = getCurrentOverBalls(over1Completed);
    expect(o1.map((b) => b.seq)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(o1.some((b) => b.extraType === 'wide')).toBe(true);

    // Once ball 1 of over 2 arrives, over strip switches to over 2 only
    const withOver2 = mergeBalls(over1Completed, ball(8, 1, 2, 6));
    expect(getCurrentOverBalls(withOver2).map((b) => b.seq)).toEqual([8]);

    // Innings 2 over 1 separates cleanly from innings 1 over 1
    const withInnings2 = mergeBalls(withOver2, ball(9, 2, 1, 4));
    const inn2 = getCurrentOverBalls(withInnings2);
    expect(inn2).toHaveLength(1);
    expect(inn2[0].innings).toBe(2);
    expect(inn2[0].seq).toBe(9);
  });

  it('computeReconnectDelay stays within jittered bounds and caps below 24000 ms', () => {
    expect(computeReconnectDelay(0, () => 0)).toBe(350); // 500 * 0.7
    expect(computeReconnectDelay(0, () => 1)).toBe(650); // 500 * 1.3
    expect(computeReconnectDelay(1, () => 0.5)).toBe(1000); // 1000 * 1.0

    for (let attempt = 0; attempt <= 12; attempt++) {
      const low = computeReconnectDelay(attempt, () => 0);
      const high = computeReconnectDelay(attempt, () => 1);
      expect(low).toBeGreaterThanOrEqual(350);
      expect(high).toBeLessThan(24_000);
      expect(high).toBeLessThanOrEqual(19_500);
    }
  });

  it('patchBallCommentary updates matching ball in place without duplicating rows', () => {
    const initial = [
      { ...ball(2), commentary: 'Template 2' },
      { ...ball(1), commentary: 'Template 1' },
    ];

    const updated = patchBallCommentary(initial, { seq: 1, commentary: 'AI line 1' });
    expect(updated).toHaveLength(2);
    expect(updated[0].commentary).toBe('Template 2');
    expect(updated[1].commentary).toBe('AI line 1');

    // No-op when seq missing or commentary unchanged
    expect(patchBallCommentary(updated, { seq: 99, commentary: 'No match' })).toBe(updated);
    expect(patchBallCommentary(updated, { seq: 1, commentary: 'AI line 1' })).toBe(updated);
  });

  it('mergeChatMessage deduplicates by id and caps list length', () => {
    let list = [];
    const m1 = { id: 'm1', name: 'A', text: 'Hi' };
    const m2 = { id: 'm2', name: 'B', text: 'Hello' };

    list = mergeChatMessage(list, m1);
    list = mergeChatMessage(list, m2);
    expect(list.map((m) => m.id)).toEqual(['m1', 'm2']);

    // Duplicate id returns same reference unchanged
    expect(mergeChatMessage(list, { ...m1 })).toBe(list);

    let big = [];
    for (let i = 1; i <= MAX_CHAT_MESSAGES_IN_MEMORY + 10; i += 1) {
      big = mergeChatMessage(big, { id: `id-${i}`, text: `msg ${i}` });
    }
    expect(big).toHaveLength(MAX_CHAT_MESSAGES_IN_MEMORY);
    expect(big[0].id).toBe('id-11');
    expect(big.at(-1).id).toBe(`id-${MAX_CHAT_MESSAGES_IN_MEMORY + 10}`);
  });

  it('groupBallsByOver groups newest over first with accurate runs and wickets', () => {
    expect(groupBallsByOver([])).toEqual([]);

    const sample = [
      { ...ball(1, 1, 1, 4), wicket: null },
      { ...ball(2, 1, 1, 0), wicket: { kind: 'bowled', playerOut: 'A. Rao' } },
      { ...ball(3, 1, 2, 6), wicket: null },
      { ...ball(4, 1, 2, 1), wicket: null },
    ];

    const grouped = groupBallsByOver(sample);
    expect(grouped).toHaveLength(2);
    expect(grouped[0]).toMatchObject({ key: '1:2', over: 2, runs: 7, wickets: 0 });
    expect(grouped[0].balls.map((b) => b.seq)).toEqual([4, 3]);
    expect(grouped[1]).toMatchObject({ key: '1:1', over: 1, runs: 4, wickets: 1 });
    expect(grouped[1].balls.map((b) => b.seq)).toEqual([2, 1]);
  });

  it('filterBalls and countBallFilters share predicates, handle wide/noball+4/wicket, ignore snapshots, and stay immutable', () => {
    expect(filterBalls([], 'all')).toEqual([]);
    expect(countBallFilters([])).toEqual({ all: 0, wickets: 0, boundaries: 0, extras: 0 });

    const sample = [
      { ...ball(1, 1, 1, 0), batRuns: 0, extraRuns: 0, wicket: null },
      { ...ball(2, 1, 1, 1, 'wide'), batRuns: 0, extraRuns: 1, wicket: null },
      // No-ball with batRuns 4 must appear in BOTH boundaries and extras!
      { ...ball(3, 1, 1, 5, 'noball'), batRuns: 4, extraRuns: 1, wicket: null },
      { ...ball(4, 1, 1, 6), batRuns: 6, extraRuns: 0, wicket: null },
      { ...ball(5, 1, 1, 0), batRuns: 0, extraRuns: 0, wicket: { kind: 'bowled', playerOut: 'A. Rao' } },
      // Snapshots and placeholders must be excluded from all counts & filters
      { ...ball(6, 1, 2, 4), kind: 'snapshot', batter: '—', bowler: '—', batRuns: 4, extraRuns: 0 },
    ];
    const snapshot = JSON.stringify(sample);

    expect(countBallFilters(sample)).toEqual({
      all: 5,
      wickets: 1,
      boundaries: 2,
      extras: 2,
    });
    expect(filterBalls(sample, 'all').map((b) => b.seq)).toEqual([5, 4, 3, 2, 1]);
    expect(filterBalls(sample, 'wickets').map((b) => b.seq)).toEqual([5]);
    expect(filterBalls(sample, 'boundaries').map((b) => b.seq)).toEqual([4, 3]);
    expect(filterBalls(sample, 'extras').map((b) => b.seq)).toEqual([3, 2]);
    // Immutability check
    expect(JSON.stringify(sample)).toBe(snapshot);
  });
});
