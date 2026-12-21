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
  if (
    !Array.isArray(existingBalls) ||
    !update ||
    typeof update.seq !== 'number' ||
    typeof update.commentary !== 'string'
  ) {
    return existingBalls;
  }

  const idx = existingBalls.findIndex((b) => b.seq === update.seq);
  if (idx === -1 || existingBalls[idx].commentary === update.commentary) {
    return existingBalls;
  }

  const next = existingBalls.slice();
  next[idx] = { ...next[idx], commentary: update.commentary };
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
