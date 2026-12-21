import { describe, expect, it } from 'vitest';
import {
  BUCKETS,
  getBucketForRuns,
  getBucketIndex,
  scorePrediction,
} from '../src/domain/scorePrediction.js';

describe('scorePrediction domain rules', () => {
  it('defines the fixed prediction buckets', () => {
    expect(BUCKETS).toEqual(['0-5', '6-10', '11+']);
  });

  it('maps exact boundary run totals to the right bucket', () => {
    expect(getBucketForRuns(0)).toBe('0-5');
    expect(getBucketForRuns(5)).toBe('0-5');
    expect(getBucketForRuns(6)).toBe('6-10');
    expect(getBucketForRuns(10)).toBe('6-10');
    expect(getBucketForRuns(11)).toBe('11+');
    expect(getBucketForRuns(15)).toBe('11+');
    expect(getBucketForRuns(36)).toBe('11+');

    expect(getBucketIndex(0)).toBe(0);
    expect(getBucketIndex(6)).toBe(1);
    expect(getBucketIndex(11)).toBe(2);
  });

  it('returns 10 points for an exact match across every bucket', () => {
    expect(scorePrediction('0-5', 3)).toBe(10);
    expect(scorePrediction('6-10', 8)).toBe(10);
    expect(scorePrediction('11+', 11)).toBe(10);
    expect(scorePrediction('11+', 22)).toBe(10);
  });

  it('returns 3 points for a neighbouring bucket in both directions', () => {
    expect(scorePrediction('0-5', 8)).toBe(3);
    expect(scorePrediction('11+', 8)).toBe(3);
    expect(scorePrediction('6-10', 0)).toBe(3);
    expect(scorePrediction('6-10', 11)).toBe(3);
    expect(scorePrediction('6-10', 20)).toBe(3);
  });

  it('returns 0 points for non-neighbouring buckets', () => {
    expect(scorePrediction('0-5', 11)).toBe(0);
    expect(scorePrediction('0-5', 20)).toBe(0);
    expect(scorePrediction('11+', 5)).toBe(0);
    expect(scorePrediction('11+', 0)).toBe(0);
  });

  it('throws RangeError for invalid buckets and negative/NaN/float runs', () => {
    expect(() => scorePrediction('11-15', 12)).toThrow(RangeError);
    expect(() => scorePrediction('16+', 18)).toThrow(RangeError);
    expect(() => scorePrediction('99+', 8)).toThrow(RangeError);
    expect(() => scorePrediction('0-4', 4)).toThrow(RangeError);
    expect(() => scorePrediction('', 0)).toThrow(RangeError);
    expect(() => scorePrediction(null, 0)).toThrow(RangeError);

    expect(() => getBucketIndex(-1)).toThrow(RangeError);
    expect(() => getBucketIndex(Number.NaN)).toThrow(RangeError);
    expect(() => getBucketIndex(2.5)).toThrow(RangeError);
    expect(() => getBucketIndex(Infinity)).toThrow(RangeError);
    expect(() => getBucketIndex('6')).toThrow(RangeError);

    expect(() => scorePrediction('6-10', -3)).toThrow(RangeError);
    expect(() => scorePrediction('6-10', Number.NaN)).toThrow(RangeError);
    expect(() => scorePrediction('6-10', 7.5)).toThrow(RangeError);
  });
});
