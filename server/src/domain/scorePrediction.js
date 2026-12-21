// Pure prediction scoring helpers — zero DB, Express, WebSocket, or AI imports.

export const BUCKETS = Object.freeze(['0-5', '6-10', '11+']);

export function getBucketIndex(runs) {
  if (typeof runs !== 'number' || !Number.isInteger(runs) || runs < 0) {
    throw new RangeError(`Expected a non-negative integer for runs, got: ${runs}`);
  }

  if (runs <= 5) return 0;
  if (runs <= 10) return 1;
  return 2;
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

function getCreatedAtMs(value) {
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  const parsed = Date.parse(value ?? '');
  return Number.isFinite(parsed) ? parsed : 0;
}

export function computeStreakAndBadges(scoredPredictions = []) {
  if (!Array.isArray(scoredPredictions) || scoredPredictions.length === 0) {
    return {
      currentStreak: 0,
      bestStreak: 0,
      exactCount: 0,
      totalScored: 0,
      totalPoints: 0,
      badges: [],
    };
  }

  // Strictly ignore voided/pending picks so voids never break a streak.
  const valid = scoredPredictions
    .filter((p) => p && p.status === 'scored' && p.points !== null && p.points !== undefined)
    .slice()
    .sort((a, b) => {
      if ((a.cycle ?? 0) !== (b.cycle ?? 0)) return (a.cycle ?? 0) - (b.cycle ?? 0);
      if ((a.innings ?? 0) !== (b.innings ?? 0)) return (a.innings ?? 0) - (b.innings ?? 0);
      if ((a.over ?? 0) !== (b.over ?? 0)) return (a.over ?? 0) - (b.over ?? 0);
      return getCreatedAtMs(a.createdAt) - getCreatedAtMs(b.createdAt);
    });

  let currentStreak = 0;
  let bestStreak = 0;
  let exactCount = 0;
  let totalPoints = 0;

  for (const pred of valid) {
    const pts = Number(pred.points);
    if (!Number.isFinite(pts)) continue;
    totalPoints += pts;
    if (pts === 10) exactCount += 1;

    if (pts >= 3) {
      currentStreak += 1;
      if (currentStreak > bestStreak) {
        bestStreak = currentStreak;
      }
    } else {
      currentStreak = 0;
    }
  }

  // Exact display priority order.
  const badges = [];
  if (totalPoints >= 100) {
    badges.push('Century Club');
  } else if (totalPoints >= 50) {
    badges.push('Half-Century');
  }
  if (bestStreak >= 5) {
    badges.push('Consistent');
  }
  if (exactCount >= 3) {
    badges.push('Sharpshooter');
  }
  if (currentStreak >= 3) {
    badges.push('On Fire');
  }

  return {
    currentStreak,
    bestStreak,
    exactCount,
    totalScored: valid.length,
    totalPoints,
    badges,
  };
}
