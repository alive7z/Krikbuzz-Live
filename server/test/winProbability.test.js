import { describe, expect, it } from 'vitest';
import { computeWinProbability } from '../src/domain/winProbability.js';

describe('computeWinProbability (pure deterministic T20 model)', () => {
  it('returns 50/50 at 0/0 (0.0) in Innings 1 with sum === 100', () => {
    const res = computeWinProbability({
      format: 't20',
      innings: 1,
      runs: 0,
      wickets: 0,
      legalBalls: 0,
      homeTeam: 'MM',
      awayTeam: 'JT',
      battingSide: 'home',
    });
    expect(res).toEqual({
      homeTeam: 'MM',
      awayTeam: 'JT',
      homePct: 50,
      awayPct: 50,
      label: 'Model estimate',
      isFinal: false,
    });
  });

  it('drops sharply after 3 early wickets in Innings 1', () => {
    const calm = computeWinProbability({
      format: 't20',
      innings: 1,
      runs: 20,
      wickets: 0,
      legalBalls: 18,
      homeTeam: 'MM',
      awayTeam: 'JT',
      battingSide: 'home',
    });
    const collapse = computeWinProbability({
      format: 't20',
      innings: 1,
      runs: 20,
      wickets: 3,
      legalBalls: 18,
      homeTeam: 'MM',
      awayTeam: 'JT',
      battingSide: 'home',
    });
    expect(collapse.homePct).toBeLessThan(calm.homePct - 15);
    expect(collapse.homePct + collapse.awayPct).toBe(100);
    expect(collapse.homePct).toBeGreaterThanOrEqual(5);
    expect(collapse.homePct).toBeLessThanOrEqual(95);
  });

  it('keeps Innings 1 end NOT final', () => {
    const allOut = computeWinProbability({
      format: 't20',
      innings: 1,
      runs: 140,
      wickets: 10,
      legalBalls: 112,
      homeTeam: 'MM',
      awayTeam: 'JT',
      battingSide: 'home',
    });
    const fullOvers = computeWinProbability({
      format: 't20',
      innings: 1,
      runs: 180,
      wickets: 4,
      legalBalls: 120,
      homeTeam: 'MM',
      awayTeam: 'JT',
      battingSide: 'home',
    });
    expect(allOut.isFinal).toBe(false);
    expect(allOut.label).toBe('Model estimate');
    expect(fullOvers.isFinal).toBe(false);
    expect(fullOvers.label).toBe('Model estimate');
  });

  it('pins homeTeam LEFT and awayTeam RIGHT across innings break and handles easy chase', () => {
    const easyChase = computeWinProbability({
      format: 't20',
      innings: 2,
      runs: 164,
      wickets: 2,
      legalBalls: 102,
      target: 166, // need 2 off 18 with 8 wkts in hand
      homeTeam: 'MM',
      awayTeam: 'JT',
      battingSide: 'away',
    });
    expect(easyChase.homeTeam).toBe('MM');
    expect(easyChase.awayTeam).toBe('JT');
    expect(easyChase.awayPct).toBeGreaterThanOrEqual(95);
    expect(easyChase.homePct + easyChase.awayPct).toBe(100);
    expect(easyChase.isFinal).toBe(false);
  });

  it('returns exact final results: chase win = 100/0, tie = 50/50, loss = 0/100', () => {
    const chaseWin = computeWinProbability({
      format: 't20',
      innings: 2,
      runs: 151,
      wickets: 4,
      legalBalls: 110,
      target: 151,
      homeTeam: 'MM',
      awayTeam: 'JT',
      battingSide: 'away',
    });
    expect(chaseWin).toEqual({
      homeTeam: 'MM',
      awayTeam: 'JT',
      homePct: 0,
      awayPct: 100,
      label: 'Result',
      isFinal: true,
    });

    const tie = computeWinProbability({
      format: 't20',
      innings: 2,
      runs: 150,
      wickets: 6,
      legalBalls: 120,
      target: 151,
      homeTeam: 'MM',
      awayTeam: 'JT',
      battingSide: 'away',
    });
    expect(tie).toEqual({
      homeTeam: 'MM',
      awayTeam: 'JT',
      homePct: 50,
      awayPct: 50,
      label: 'Result',
      isFinal: true,
    });

    const chaseLoss = computeWinProbability({
      format: 't20',
      innings: 2,
      runs: 130,
      wickets: 10,
      legalBalls: 108,
      target: 151,
      homeTeam: 'MM',
      awayTeam: 'JT',
      battingSide: 'away',
    });
    expect(chaseLoss).toEqual({
      homeTeam: 'MM',
      awayTeam: 'JT',
      homePct: 100,
      awayPct: 0,
      label: 'Result',
      isFinal: true,
    });
  });

  it('returns null for non-T20 formats, upcoming matches, or missing fields', () => {
    expect(
      computeWinProbability({ format: 'odi', innings: 1, runs: 50, wickets: 1, legalBalls: 60 })
    ).toBeNull();
    expect(
      computeWinProbability({ format: 'test', innings: 1, runs: 100, wickets: 2, legalBalls: 120 })
    ).toBeNull();
    expect(
      computeWinProbability({
        format: 't20',
        status: 'upcoming',
        innings: 1,
        runs: 0,
        wickets: 0,
        legalBalls: 0,
      })
    ).toBeNull();
    expect(
      computeWinProbability({ format: 't20', innings: 2, runs: 40, wickets: 2, legalBalls: 30 })
    ).toBeNull();
  });
});
