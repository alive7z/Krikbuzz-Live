const SNAPSHOT_KEY = 'krikbuzz.offlineScorecard.v1';

export function saveOfflineSnapshot({
  matchId,
  isSimulated,
  match,
  scorecard = null,
  savedAt = new Date().toISOString(),
}) {
  if (typeof window === 'undefined' || !window.localStorage) return false;
  if (!matchId || !match) return false;

  try {
    // Store strictly public score snapshot fields — never auth tokens, users, chat, or predictions.
    const publicMatch = {
      id: match.id ?? matchId,
      externalId: match.externalId ?? null,
      source: match.source ?? (isSimulated ? 'simulated' : 'cricketdata'),
      teams: match.teams ?? null,
      innings: match.innings ?? 1,
      target: match.target ?? null,
      status: match.status ?? (match.matchEnded ? 'ended' : 'live'),
      matchStarted: match.matchStarted,
      matchEnded: match.matchEnded,
      matchType: match.matchType ?? '',
      venue: match.venue ?? '',
      statusText: match.statusText ?? '',
      apiScores: Array.isArray(match.apiScores) ? match.apiScores : [],
      score: match.score ?? { runs: 0, wickets: 0, overs: '0.0', runRate: 0 },
      cycle: match.cycle ?? null,
      lastSeq: match.lastSeq ?? 0,
      lockedOver: match.lockedOver ?? null,
      nextPredictOver: match.nextPredictOver ?? null,
      winProbability: match.winProbability ?? null,
    };

    const payload = {
      matchId: String(matchId),
      isSimulated: Boolean(isSimulated),
      match: publicMatch,
      scorecard: scorecard ?? null,
      savedAt,
    };

    window.localStorage.setItem(SNAPSHOT_KEY, JSON.stringify(payload));
    return true;
  } catch {
    return false;
  }
}

export function loadOfflineSnapshot() {
  if (typeof window === 'undefined' || !window.localStorage) return null;
  try {
    const raw = window.localStorage.getItem(SNAPSHOT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || !parsed.match || !parsed.savedAt) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function formatSnapshotTime(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'earlier';
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}
