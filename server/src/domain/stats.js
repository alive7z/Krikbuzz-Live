// Pure cricket statistics helpers — zero DB, Express, WebSocket, or AI imports.

export function formatOvers(legalBalls) {
  const safeBalls = Math.max(0, Math.floor(legalBalls || 0));
  const completedOvers = Math.floor(safeBalls / 6);
  const ballsInCurrentOver = safeBalls % 6;
  return `${completedOvers}.${ballsInCurrentOver}`;
}

export function calcRunRate(runs, legalBalls) {
  if (!legalBalls || legalBalls <= 0) {
    return 0;
  }
  return Math.round(((runs * 6) / legalBalls) * 100) / 100;
}

export function getScoreSummary(inningsState) {
  const runs = inningsState?.runs ?? 0;
  const wickets = inningsState?.wickets ?? 0;
  const legalBalls = inningsState?.legalBalls ?? 0;

  return {
    runs,
    wickets,
    overs: formatOvers(legalBalls),
    runRate: calcRunRate(runs, legalBalls),
  };
}
