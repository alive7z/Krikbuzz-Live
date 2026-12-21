import { describe, expect, it } from 'vitest';
import { getSoundEventForBall, playMatchSound } from '../../client/src/utils/soundEffects.js';

describe('soundEffects pure helpers', () => {
  const baseOpts = {
    enabled: true,
    isDemoActive: true,
    isFreshLive: true,
    lastPlayedAtMs: 0,
    nowMs: 10_000,
    cooldownMs: 1500,
  };

  it('returns null when disabled, viewing real match, or handling replay balls', () => {
    const four = { batRuns: 4, runs: 4, wicket: null };
    expect(getSoundEventForBall(four, { ...baseOpts, enabled: false })).toBeNull();
    expect(getSoundEventForBall(four, { ...baseOpts, isDemoActive: false })).toBeNull();
    expect(getSoundEventForBall(four, { ...baseOpts, isFreshLive: false })).toBeNull();
    expect(getSoundEventForBall(null, baseOpts)).toBeNull();
  });

  it('blocks rapid bursts inside cooldown window', () => {
    const six = { batRuns: 6, runs: 6, wicket: null };
    expect(
      getSoundEventForBall(six, { ...baseOpts, lastPlayedAtMs: 9_000, nowMs: 10_000 })
    ).toBeNull();
    expect(
      getSoundEventForBall(six, { ...baseOpts, lastPlayedAtMs: 8_500, nowMs: 10_000 })
    ).toBe('six');
  });

  it('maps dot, wide+4 extras, no-ball+6, four, and wicket priority accurately', () => {
    // Dot ball
    expect(getSoundEventForBall({ batRuns: 0, runs: 0, wicket: null }, baseOpts)).toBeNull();
    // Wide with 4 running extras has batRuns === 0 -> MUST NOT trigger "four"!
    expect(
      getSoundEventForBall({ extraType: 'wide', batRuns: 0, extraRuns: 5, runs: 5, wicket: null }, baseOpts)
    ).toBeNull();
    // No-ball with batRuns === 6 -> "six"
    expect(
      getSoundEventForBall({ extraType: 'noball', batRuns: 6, extraRuns: 1, runs: 7, wicket: null }, baseOpts)
    ).toBe('six');
    // Four
    expect(getSoundEventForBall({ batRuns: 4, runs: 4, wicket: null }, baseOpts)).toBe('four');
    // Wicket beats batRuns 4/6
    expect(
      getSoundEventForBall({ batRuns: 6, runs: 6, wicket: { kind: 'caught', playerOut: 'A. Rao' } }, baseOpts)
    ).toBe('wicket');
  });

  it('never throws when AudioContext and navigator.vibrate are absent', () => {
    expect(() => playMatchSound('four')).not.toThrow();
    expect(() => playMatchSound('six')).not.toThrow();
    expect(() => playMatchSound('wicket')).not.toThrow();
    expect(() => playMatchSound('innings_end')).not.toThrow();
  });
});
