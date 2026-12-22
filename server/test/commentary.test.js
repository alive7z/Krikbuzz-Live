import { describe, it, expect, vi } from 'vitest';
import { createCommentaryBatcher } from '../src/ai/commentary.js';
import {
  buildAllowedNumbersForBall,
  buildBallValidationContext,
  hasInvalidNumber,
} from '../src/ai/numberCheck.js';
import { formatTemplateCommentaryHinglish } from '../src/domain/applyBall.js';

function makeBall(seq, overrides = {}) {
  const runs = overrides.runs ?? 4;
  return {
    matchId: 'demo',
    seq,
    innings: 1,
    over: 1,
    ball: ((seq - 1) % 6) + 1,
    batter: 'A. Rao',
    bowler: 'K. Singh',
    runs,
    batRuns: runs,
    extraRuns: 0,
    extraType: null,
    legal: true,
    wicket: null,
    score: {
      runs: 20 + seq,
      wickets: 1,
      overs: `0.${((seq - 1) % 6) + 1}`,
      runRate: 10.5,
    },
    commentary: `Template line ${seq}`,
    ...overrides,
  };
}

describe('Commentary batcher', () => {
  it('enqueues 5 balls with 0 AI calls and triggers exactly 1 AI call on the 6th ball', async () => {
    const callAI = vi.fn(async () => ({
      ok: true,
      text: JSON.stringify({ lines: [] }),
      provider: 'gemini',
    }));

    const batcher = createCommentaryBatcher({
      gateway: { callAI },
      getClientCount: () => 2,
      logger: { warn: vi.fn() },
    });

    for (let seq = 1; seq <= 5; seq += 1) {
      batcher.enqueue(makeBall(seq));
    }
    await batcher.flushWait();
    expect(callAI).toHaveBeenCalledTimes(0);

    batcher.enqueue(makeBall(6));
    await batcher.flushWait();
    expect(callAI).toHaveBeenCalledTimes(1);
  });

  it('triggers 0 AI calls when getClientCount() === 0', async () => {
    const callAI = vi.fn(async () => ({
      ok: true,
      text: JSON.stringify({ lines: [] }),
      provider: 'gemini',
    }));

    const batcher = createCommentaryBatcher({
      gateway: { callAI },
      getClientCount: () => 0,
      logger: { warn: vi.fn() },
    });

    for (let seq = 1; seq <= 6; seq += 1) {
      batcher.enqueue(makeBall(seq));
    }
    await batcher.flushWait();
    expect(callAI).not.toHaveBeenCalled();
  });

  it('skips AI call if viewer count drops to 0 before drain processes the batch', async () => {
    let clients = 3;
    let releaseFirst;
    const firstGate = new Promise((resolve) => {
      releaseFirst = resolve;
    });

    const callAI = vi.fn(async () => {
      await firstGate;
      return { ok: true, text: JSON.stringify({ lines: [] }), provider: 'gemini' };
    });

    const batcher = createCommentaryBatcher({
      gateway: { callAI },
      getClientCount: () => clients,
      logger: { warn: vi.fn() },
    });

    for (let seq = 1; seq <= 12; seq += 1) {
      batcher.enqueue(makeBall(seq));
    }
    // Batch 1 is now in flight; drop viewers to 0 before batch 2 drains.
    clients = 0;
    releaseFirst();
    await batcher.flushWait();

    expect(callAI).toHaveBeenCalledTimes(1);
  });

  it('calls updateBallCommentary BEFORE emitting commentary WS payload', async () => {
    const order = [];
    const callAI = vi.fn(async () => ({
      ok: true,
      text: JSON.stringify({
        lines: [
          { seq: 1, commentary: 'Crisp drive for 4 by A. Rao!' },
          { seq: 2, commentary: 'Another cracking 4!\nCleanly timed.' },
        ],
      }),
      provider: 'gemini',
    }));

    const updateBallCommentary = vi.fn(async ({ matchId, seq, commentary }) => {
      order.push(`db:${matchId}:${seq}:${commentary}`);
    });
    const onCommentary = vi.fn(({ matchId, payload }) => {
      order.push(`ws:${matchId}:${payload.seq}:${payload.commentary}`);
    });

    const batcher = createCommentaryBatcher({
      gateway: { callAI },
      getClientCount: () => 1,
      updateBallCommentary,
      onCommentary,
      logger: { warn: vi.fn() },
    });

    for (let seq = 1; seq <= 6; seq += 1) {
      batcher.enqueue(makeBall(seq));
    }
    await batcher.flushWait();

    expect(order).toEqual([
      'db:demo:1:Crisp drive for 4 by A. Rao!',
      'ws:demo:1:Crisp drive for 4 by A. Rao!',
      'db:demo:2:Another cracking 4! Cleanly timed.',
      'ws:demo:2:Another cracking 4! Cleanly timed.',
    ]);
    expect(onCommentary).toHaveBeenCalledWith({
      matchId: 'demo',
      payload: {
        type: 'commentary',
        seq: 1,
        commentary: 'Crisp drive for 4 by A. Rao!',
      },
    });
  });

  it('rejects invented numbers and unknown seqs while keeping valid siblings', async () => {
    const callAI = vi.fn(async () => ({
      ok: true,
      text: JSON.stringify({
        lines: [
          { seq: 1, commentary: 'Massive 12 runs smashed over long-on!' }, // invalid number
          { seq: 2, commentary: 'Rao drives smoothly for 4!' }, // valid
          { seq: 999, commentary: 'Mystery ball for 4!' }, // unknown seq
        ],
      }),
      provider: 'gemini',
    }));

    const updateBallCommentary = vi.fn(async () => {});
    const onCommentary = vi.fn();

    const batcher = createCommentaryBatcher({
      gateway: { callAI },
      getClientCount: () => 5,
      updateBallCommentary,
      onCommentary,
      logger: { warn: vi.fn() },
    });

    for (let seq = 1; seq <= 6; seq += 1) {
      batcher.enqueue(makeBall(seq));
    }
    await batcher.flushWait();

    expect(updateBallCommentary).toHaveBeenCalledTimes(1);
    expect(updateBallCommentary).toHaveBeenCalledWith({
      matchId: 'demo',
      seq: 2,
      commentary: 'Rao drives smoothly for 4!',
    });
    expect(onCommentary).toHaveBeenCalledTimes(1);
    expect(onCommentary.mock.calls[0][0].payload.seq).toBe(2);
  });

  it('leaves template lines untouched and never throws on gateway failure or bad JSON', async () => {
    const updateBallCommentary = vi.fn(async () => {});
    const onCommentary = vi.fn();
    const warn = vi.fn();

    const failBatcher = createCommentaryBatcher({
      gateway: {
        callAI: vi.fn(async () => ({ ok: false, text: null, provider: null, reason: 'timeout' })),
      },
      getClientCount: () => 1,
      updateBallCommentary,
      onCommentary,
      logger: { warn },
    });

    for (let seq = 1; seq <= 6; seq += 1) {
      expect(() => failBatcher.enqueue(makeBall(seq))).not.toThrow();
    }
    await failBatcher.flushWait();

    const badJsonBatcher = createCommentaryBatcher({
      gateway: {
        callAI: vi.fn(async () => ({ ok: true, text: 'not-json{{{', provider: 'gemini' })),
      },
      getClientCount: () => 1,
      updateBallCommentary,
      onCommentary,
      logger: { warn },
    });

    for (let seq = 7; seq <= 12; seq += 1) {
      expect(() => badJsonBatcher.enqueue(makeBall(seq))).not.toThrow();
    }
    await badJsonBatcher.flushWait();

    expect(updateBallCommentary).not.toHaveBeenCalled();
    expect(onCommentary).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalled();
  });

  it('drops oldest stale batches under backpressure when AI is slow', async () => {
    const seenFirstSeqs = [];
    const resolvers = [];

    const callAI = vi.fn(({ userPrompt }) => {
      const parsed = JSON.parse(userPrompt.slice(userPrompt.indexOf('{')));
      seenFirstSeqs.push(parsed.balls[0].seq);
      return new Promise((resolve) => {
        resolvers.push(() =>
          resolve({ ok: true, text: JSON.stringify({ lines: [] }), provider: 'gemini' })
        );
      });
    });

    const batcher = createCommentaryBatcher({
      gateway: { callAI },
      getClientCount: () => 4,
      maxPendingBatches: 2,
      logger: { warn: vi.fn() },
    });

    // 24 balls = 4 batches: [1..6] starts immediately in flight,
    // pending queue holds [7..12], [13..18], then drops [7..12] when [19..24] arrives.
    for (let seq = 1; seq <= 24; seq += 1) {
      batcher.enqueue(makeBall(seq));
    }

    // Drain each in-flight call as it resolves.
    while (resolvers.length > 0) {
      const resolve = resolvers.shift();
      resolve();
      await Promise.resolve();
      await Promise.resolve();
    }
    await batcher.flushWait();

    // Only 3 calls total (batch 1 in-flight + 2 freshest pending batches: 13..18 and 19..24).
    expect(callAI).toHaveBeenCalledTimes(3);
    expect(seenFirstSeqs).toEqual([1, 13, 19]);
  });

  it('produces Hinglish templates accurately for every ball outcome', () => {
    const base = { batter: 'A. Rao', bowler: 'K. Singh', runs: 0, batRuns: 0, extraType: null, wicket: null };
    expect(formatTemplateCommentaryHinglish(base)).toMatch(/A\. Rao.*|K\. Singh.*/);
    expect(formatTemplateCommentaryHinglish({ ...base, runs: 1, batRuns: 1 })).toContain('1 run');
    expect(formatTemplateCommentaryHinglish({ ...base, runs: 2, batRuns: 2 })).toContain('2 run');
    expect(formatTemplateCommentaryHinglish({ ...base, runs: 3, batRuns: 3 })).toContain('3 run');
    expect(formatTemplateCommentaryHinglish({ ...base, runs: 4, batRuns: 4 })).toContain('4 run');
    expect(formatTemplateCommentaryHinglish({ ...base, runs: 6, batRuns: 6 })).toContain('6 run');
    expect(formatTemplateCommentaryHinglish({ ...base, extraType: 'wide', runs: 1 })).toContain('wide');
    expect(formatTemplateCommentaryHinglish({ ...base, extraType: 'noball', runs: 5, batRuns: 4 })).toContain('no-ball');
    expect(formatTemplateCommentaryHinglish({ ...base, extraType: 'bye', runs: 2 })).toContain('bye');
    expect(formatTemplateCommentaryHinglish({ ...base, extraType: 'legbye', runs: 1 })).toContain('leg bye');
    expect(
      formatTemplateCommentaryHinglish({ ...base, wicket: { kind: 'bowled', playerOut: 'A. Rao' } })
    ).toContain('bowled');
    expect(
      formatTemplateCommentaryHinglish({ ...base, wicket: { kind: 'caught', playerOut: 'A. Rao' } })
    ).toContain('catch');
    expect(
      formatTemplateCommentaryHinglish({ ...base, wicket: { kind: 'lbw', playerOut: 'A. Rao' } })
    ).toContain('LBW');
    expect(
      formatTemplateCommentaryHinglish({ ...base, wicket: { kind: 'run_out', playerOut: 'A. Rao' } })
    ).toContain('run out');
    expect(
      formatTemplateCommentaryHinglish({ ...base, wicket: { kind: 'stumped', playerOut: 'A. Rao' } })
    ).toContain('stumping');
  });

  it('validates EN and Hinglish independently in ONE AI call without clobbering the failing template', async () => {
    const callAI = vi.fn(async () => ({
      ok: true,
      text: JSON.stringify({
        lines: [
          {
            seq: 1,
            en: 'Crisp drive for 4 by A. Rao!',
            hi: 'Zabardast shaandaar chauka A. Rao ne 4 run maare!',
          },
          {
            seq: 2,
            en: 'Smooth boundary for 4!',
            hi: 'A. Rao ka shatak poora hua!', // false shatak -> drop ONLY hi!
          },
          {
            seq: 3,
            en: 'Smashed 88 runs cleanly!', // false number -> drop ONLY en!
            hi: 'Shaandaar shot, 4 run mile!',
          },
        ],
      }),
      provider: 'gemini',
    }));

    const updateBallCommentary = vi.fn(async () => {});
    const onCommentary = vi.fn();

    const batcher = createCommentaryBatcher({
      gateway: { callAI },
      getClientCount: () => 2,
      updateBallCommentary,
      onCommentary,
      logger: { warn: vi.fn() },
    });

    for (let seq = 1; seq <= 6; seq += 1) {
      batcher.enqueue(makeBall(seq));
    }
    await batcher.flushWait();

    expect(callAI).toHaveBeenCalledTimes(1);
    expect(updateBallCommentary).toHaveBeenCalledTimes(3);
    expect(updateBallCommentary).toHaveBeenNthCalledWith(1, {
      matchId: 'demo',
      seq: 1,
      commentary: 'Crisp drive for 4 by A. Rao!',
      commentaryHinglish: 'Zabardast shaandaar chauka A. Rao ne 4 run maare!',
    });
    expect(updateBallCommentary).toHaveBeenNthCalledWith(2, {
      matchId: 'demo',
      seq: 2,
      commentary: 'Smooth boundary for 4!',
    });
    expect(updateBallCommentary).toHaveBeenNthCalledWith(3, {
      matchId: 'demo',
      seq: 3,
      commentaryHinglish: 'Shaandaar shot, 4 run mile!',
    });
  });

  it('rejects Hinglish false milestones/numbers while avoiding false positives on English "do"', () => {
    const fourBall = makeBall(1, { runs: 4, batRuns: 4 });
    const allowed = buildAllowedNumbersForBall(fourBall);
    const ctx = buildBallValidationContext(fourBall);

    expect(hasInvalidNumber('A. Rao ka shatak!', allowed, ctx, { hinglish: true })).toBe(true);
    expect(hasInvalidNumber('Pachaas run poore hue!', allowed, ctx, { hinglish: true })).toBe(true);
    expect(hasInvalidNumber('Kya chhe run maare hain!', allowed, ctx, { hinglish: true })).toBe(true);
    expect(hasInvalidNumber('Shaandaar chaar run!', allowed, ctx, { hinglish: true })).toBe(false);
    expect(hasInvalidNumber('Kya shot hai, do not miss this 4!', allowed, ctx, { hinglish: true })).toBe(false);
    expect(hasInvalidNumber('Just do it, boundary for 4!', allowed, ctx, { hinglish: true })).toBe(false);

    // Ambiguous words next to run/runs/ball/balls/over/wicket must be validated
    expect(hasInvalidNumber('Yahan do run mile!', allowed, ctx, { hinglish: true })).toBe(true);
    expect(hasInvalidNumber('Do ball mein out!', allowed, ctx, { hinglish: true })).toBe(true);
    expect(hasInvalidNumber('Teen over baaki hain!', allowed, ctx, { hinglish: true })).toBe(true);
    expect(hasInvalidNumber('Paanch wicket gir gaye!', allowed, ctx, { hinglish: true })).toBe(true);
    expect(hasInvalidNumber('Gyarah run aaye hain!', allowed, ctx, { hinglish: true })).toBe(true);
    expect(hasInvalidNumber('Pandrah run ban gaye!', allowed, ctx, { hinglish: true })).toBe(true);

    // Devanagari digits & Hindi number words
    expect(hasInvalidNumber('शानदार १२ रन!', allowed, ctx, { hinglish: true })).toBe(true);
    expect(hasInvalidNumber('शानदार ४ रन!', allowed, ctx, { hinglish: true })).toBe(false);
    expect(hasInvalidNumber('दो रन लिए!', allowed, ctx, { hinglish: true })).toBe(true);
    expect(hasInvalidNumber('दो बॉल बची हैं!', allowed, ctx, { hinglish: true })).toBe(true);
    expect(hasInvalidNumber('चार रन का शॉट!', allowed, ctx, { hinglish: true })).toBe(false);
    expect(hasInvalidNumber('अर्धशतक पूरा हुआ!', allowed, ctx, { hinglish: true })).toBe(true);
    expect(hasInvalidNumber('शानदार छक्का!', allowed, ctx, { hinglish: true })).toBe(true);
    expect(hasInvalidNumber('शानदार चौका!', allowed, ctx, { hinglish: true })).toBe(false);
  });

  it('generates AI commentary strictly ONCE per ball seq even if enqueued twice', async () => {
    const callAI = vi.fn(async () => ({
      ok: true,
      text: JSON.stringify({ lines: [] }),
      provider: 'gemini',
    }));

    const batcher = createCommentaryBatcher({
      gateway: { callAI },
      getClientCount: () => 2,
      logger: { warn: vi.fn() },
    });

    // Enqueue seq 1..5, then repeat seq 1..5 (must be ignored!), then seq 6 -> only 1 call!
    for (let seq = 1; seq <= 5; seq += 1) batcher.enqueue(makeBall(seq));
    for (let seq = 1; seq <= 5; seq += 1) batcher.enqueue(makeBall(seq));
    await batcher.flushWait();
    expect(callAI).toHaveBeenCalledTimes(0);

    batcher.enqueue(makeBall(6));
    await batcher.flushWait();
    expect(callAI).toHaveBeenCalledTimes(1);
  });
});
