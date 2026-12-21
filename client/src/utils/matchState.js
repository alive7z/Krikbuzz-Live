// Pure client match-state helpers — zero React or network imports.

export const MAX_BALLS_IN_MEMORY = 120;
export const MAX_CHAT_MESSAGES_IN_MEMORY = 100;

export function getInitialSince(lastSeq) {
  return Math.max(0, (Number(lastSeq) || 0) - 30);
}

export function mergeBalls(existingBalls, incomingBall, maxCount = MAX_BALLS_IN_MEMORY) {
  if (
    !incomingBall ||
    typeof incomingBall.seq !== 'number' ||
    !Number.isFinite(incomingBall.seq)
  ) {
    return existingBalls;
  }

  const list = Array.isArray(existingBalls) ? existingBalls : [];
  if (list.some((b) => b.seq === incomingBall.seq)) {
    return list;
  }

  return [...list, incomingBall]
    .sort((a, b) => b.seq - a.seq)
    .slice(0, maxCount);
}

export function patchBallCommentary(existingBalls, update) {
  if (!Array.isArray(existingBalls) || !update || typeof update.seq !== 'number') {
    return existingBalls;
  }

  const hasEn = typeof update.commentary === 'string' && update.commentary.length > 0;
  const hasHi =
    typeof update.commentaryHinglish === 'string' && update.commentaryHinglish.length > 0;
  if (!hasEn && !hasHi) {
    return existingBalls;
  }

  const idx = existingBalls.findIndex((b) => b.seq === update.seq);
  if (idx === -1) return existingBalls;

  const current = existingBalls[idx];
  const enChanged = hasEn && current.commentary !== update.commentary;
  const hiChanged = hasHi && current.commentaryHinglish !== update.commentaryHinglish;
  if (!enChanged && !hiChanged) {
    return existingBalls;
  }

  const next = existingBalls.slice();
  next[idx] = {
    ...current,
    ...(enChanged ? { commentary: update.commentary } : {}),
    ...(hiChanged ? { commentaryHinglish: update.commentaryHinglish } : {}),
  };
  return next;
}

export function mergeChatMessage(
  existingMessages,
  incomingMessage,
  maxCount = MAX_CHAT_MESSAGES_IN_MEMORY
) {
  if (
    !incomingMessage ||
    typeof incomingMessage.id !== 'string' ||
    !incomingMessage.id
  ) {
    return existingMessages;
  }

  const list = Array.isArray(existingMessages) ? existingMessages : [];
  if (list.some((m) => m.id === incomingMessage.id)) {
    return list;
  }

  const next = [...list, incomingMessage];
  return next.length > maxCount ? next.slice(-maxCount) : next;
}

export function getCurrentOverBalls(balls, fallbackInnings = 1) {
  if (!Array.isArray(balls) || balls.length === 0) {
    return [];
  }

  let latest = balls[0];
  for (let i = 1; i < balls.length; i++) {
    if (balls[i].seq > latest.seq) {
      latest = balls[i];
    }
  }

  const targetInnings = latest.innings ?? fallbackInnings;
  const targetOver = latest.over;

  return balls
    .filter((b) => (b.innings ?? fallbackInnings) === targetInnings && b.over === targetOver)
    .sort((a, b) => a.seq - b.seq);
}

export function computeReconnectDelay(attempt, rng = Math.random) {
  const base = Math.min(15_000, 500 * Math.pow(2, Math.max(0, attempt)));
  return Math.round(base * (0.7 + 0.6 * rng()));
}

/**
 * Group deliveries by innings + over, newest over first and newest ball first inside each over.
 */
export function groupBallsByOver(balls, fallbackInnings = 1) {
  if (!Array.isArray(balls) || balls.length === 0) {
    return [];
  }

  const ordered = [...balls].sort((a, b) => b.seq - a.seq);
  const groups = new Map();

  for (const ball of ordered) {
    const innings = ball.innings ?? fallbackInnings;
    const over = ball.over;
    const key = `${innings}:${over}`;
    let group = groups.get(key);
    if (!group) {
      group = {
        key,
        innings,
        over,
        runs: 0,
        wickets: 0,
        balls: [],
      };
      groups.set(key, group);
    }
    group.runs += Number(ball.runs) || 0;
    if (ball.wicket) group.wickets += 1;
    group.balls.push(ball);
  }

  return Array.from(groups.values());
}

function isRealDelivery(ball) {
  return Boolean(
    ball &&
      typeof ball === 'object' &&
      ball.kind !== 'snapshot' &&
      ball.batter !== '—' &&
      ball.bowler !== '—'
  );
}

// Single shared predicate map so filter results and chip counts can never drift.
const BALL_FILTER_PREDICATES = Object.freeze({
  all: () => true,
  wickets: (b) => b.wicket != null,
  boundaries: (b) => b.batRuns === 4 || b.batRuns === 6,
  extras: (b) => b.extraType != null || (b.extraRuns ?? 0) > 0,
});

export function filterBalls(balls, filterKey = 'all') {
  if (!Array.isArray(balls) || balls.length === 0) {
    return [];
  }
  const predicate = BALL_FILTER_PREDICATES[filterKey] ?? BALL_FILTER_PREDICATES.all;
  return balls
    .filter((b) => isRealDelivery(b) && predicate(b))
    .sort((a, b) => (b.seq ?? 0) - (a.seq ?? 0));
}

export function countBallFilters(balls) {
  const counts = { all: 0, wickets: 0, boundaries: 0, extras: 0 };
  if (!Array.isArray(balls) || balls.length === 0) {
    return counts;
  }
  for (const b of balls) {
    if (!isRealDelivery(b)) continue;
    counts.all += 1;
    if (BALL_FILTER_PREDICATES.wickets(b)) counts.wickets += 1;
    if (BALL_FILTER_PREDICATES.boundaries(b)) counts.boundaries += 1;
    if (BALL_FILTER_PREDICATES.extras(b)) counts.extras += 1;
  }
  return counts;
}

function round2(value) {
  if (!Number.isFinite(value)) return 0;
  return Math.round(value * 100) / 100;
}

/**
 * Incrementally fold a live WS "ball" message into cached /analytics state
 * without refetching HTTP on every delivery.
 */
export function applyBallToAnalytics(analytics, ball, matchMeta = {}) {
  if (
    !analytics ||
    analytics.available !== true ||
    !ball ||
    ball.kind === 'snapshot' ||
    ball.batter === '—' ||
    ball.bowler === '—'
  ) {
    return analytics;
  }

  const inn = ball.innings;
  const overNum = Number(ball.over);
  if ((inn !== 1 && inn !== 2) || !Number.isInteger(overNum) || overNum < 1 || overNum > 20) {
    return analytics;
  }

  const status = matchMeta?.status ?? analytics.status ?? 'live';
  const prevInnings = analytics.innings ?? {};
  const existing = prevInnings[inn] ?? {
    runs: 0,
    wickets: 0,
    legalBalls: 0,
    currentRunRate: 0,
    projectedScore: null,
    target: inn === 2 ? (matchMeta?.target ?? null) : null,
    requiredRunRate: null,
    overs: [],
    worm: [{ over: 0, runs: 0 }],
  };

  const runsAdded = Number(ball.runs) || 0;
  const wicketsAdded = ball.wicket ? 1 : 0;
  const legalAdded = ball.legal ? 1 : 0;

  const totalRuns = existing.runs + runsAdded;
  const totalWickets = existing.wickets + wicketsAdded;
  const totalLegalBalls = existing.legalBalls + legalAdded;

  const oversMap = new Map((existing.overs || []).map((o) => [o.over, { ...o }]));
  const prevMaxOver = existing.overs?.length ? existing.overs[existing.overs.length - 1].over : 0;
  const maxOver = Math.max(prevMaxOver, overNum);

  const cur = oversMap.get(overNum) ?? {
    over: overNum,
    runs: 0,
    wickets: 0,
    legalBalls: 0,
    cumulativeRuns: 0,
  };
  cur.runs += runsAdded;
  cur.wickets += wicketsAdded;
  cur.legalBalls += legalAdded;
  oversMap.set(overNum, cur);

  const overs = [];
  const worm = [{ over: 0, runs: 0 }];
  let cumulative = 0;
  for (let o = 1; o <= maxOver; o += 1) {
    const row = oversMap.get(o) ?? {
      over: o,
      runs: 0,
      wickets: 0,
      legalBalls: 0,
      cumulativeRuns: cumulative,
    };
    cumulative += row.runs;
    overs.push({ ...row, cumulativeRuns: cumulative });
    worm.push({ over: o, runs: cumulative });
  }

  const currentRunRate = totalLegalBalls === 0 ? 0 : round2((totalRuns * 6) / totalLegalBalls);
  const projectedScore =
    inn === 1 && status === 'live' && totalLegalBalls > 0
      ? Math.round(currentRunRate * 20)
      : null;

  const target = inn === 2 ? (matchMeta?.target ?? existing.target ?? null) : null;
  const ballsRemaining = 120 - totalLegalBalls;
  const requiredRunRate =
    inn === 2 && status === 'live' && target !== null && ballsRemaining > 0 && totalRuns < target
      ? round2(((target - totalRuns) * 6) / ballsRemaining)
      : null;

  return {
    ...analytics,
    currentInnings: inn,
    status,
    innings: {
      ...prevInnings,
      ...(inn === 2 && prevInnings[1] ? { 1: { ...prevInnings[1], projectedScore: null } } : {}),
      [inn]: {
        runs: totalRuns,
        wickets: totalWickets,
        legalBalls: totalLegalBalls,
        currentRunRate,
        projectedScore,
        target,
        requiredRunRate,
        overs,
        worm,
      },
    },
  };
}
