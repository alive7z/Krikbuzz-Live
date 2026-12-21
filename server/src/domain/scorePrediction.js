// Pure prediction scoring helpers — zero DB, Express, WebSocket, or AI imports.

export const BUCKETS = Object.freeze(['0-5', '6-10', '11-15', '16+']);

export function getBucketIndex(runs) {
  if (typeof runs !== 'number' || !Number.isInteger(runs) || runs < 0) {
    throw new RangeError(`Expected a non-negative integer for runs, got: ${runs}`);
  }

  if (runs <= 5) return 0;
  if (runs <= 10) return 1;
  if (runs <= 15) return 2;
  return 3;
}

export function getBucketForRuns(runs) {
  return BUCKETS[getBucketIndex(runs)];
}

export function scorePrediction(predictedBucket, actualRuns) {
  const predictedIndex = BUCKETS.indexOf(predictedBucket);
  if (predictedIndex === -1) {
    throw new RangeError(
      `Invalid prediction bucket "${predictedBucket}". Must be one of: ${BUCKETS.join(', ')}`
    );
  }

  const actualIndex = getBucketIndex(actualRuns);
  const diff = Math.abs(predictedIndex - actualIndex);

  if (diff === 0) return 10;
  if (diff === 1) return 3;
  return 0;
}
