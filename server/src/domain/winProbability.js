// Pure deterministic T20 win-probability estimate — zero DB, Express, WS, or AI imports.

const PAR_T20_SCORE = 165;
const MAX_LEGAL_BALLS = 120;
const MAX_WICKETS = 10;

function clamp(val, min, max) {
  return Math.min(max, Math.max(min, val));
}

function logistic(x) {
  return 1 / (1 + Math.exp(-x));
}

function makeOutput({ homeTeam, awayTeam, battingSide, battingPct, label, isFinal }) {
  const clampedBat = clamp(Math.round(battingPct), 0, 100);
  const homePct = battingSide === 'home' ? clampedBat : 100 - clampedBat;
  const awayPct = 100 - homePct;
  return {
    homeTeam: homeTeam || 'HOME',
    awayTeam: awayTeam || 'AWAY',
    homePct,
    awayPct,
    label,
    isFinal: Boolean(isFinal),
  };
}

/**
 * Deterministic T20 win probability model.
 * Pins homeTeam on the left and awayTeam on the right across both innings.
 * Returns null for non-T20 formats, upcoming matches, or incomplete live fields.
 */
export function computeWinProbability({
  format = 't20',
  innings,
  runs,
  wickets,
  legalBalls,
  target = null,
  status = 'live',
  matchEnded = false,
  homeTeam = 'HOME',
  awayTeam = 'AWAY',
  battingSide = null,
} = {}) {
  const fmt = String(format ?? '').trim().toLowerCase();
  // Never apply a 120-ball T20 formula to ODI, Test, or unknown formats.
  if (fmt !== 't20' && fmt !== 't20i') {
    return null;
  }

  if (status === 'upcoming') {
    return null;
  }

  if (
    (innings !== 1 && innings !== 2) ||
    typeof runs !== 'number' ||
    !Number.isFinite(runs) ||
    runs < 0 ||
    typeof wickets !== 'number' ||
    !Number.isFinite(wickets) ||
    wickets < 0 ||
    typeof legalBalls !== 'number' ||
    !Number.isFinite(legalBalls) ||
    legalBalls < 0
  ) {
    return null;
  }

  const side =
    battingSide === 'home' || battingSide === 'away'
      ? battingSide
      : innings === 2
        ? 'away'
        : 'home';

  const safeWickets = clamp(wickets, 0, MAX_WICKETS);
  const safeBalls = clamp(legalBalls, 0, MAX_LEGAL_BALLS);
  const hasValidTarget = typeof target === 'number' && Number.isFinite(target) && target > 0;

  // Innings 2: check final result strictly (NEVER treat end of Innings 1 as final!).
  if (innings === 2) {
    if (!hasValidTarget) {
      return null;
    }

    const ballsLeft = Math.max(0, MAX_LEGAL_BALLS - safeBalls);
    const isInnings2Ended =
      Boolean(matchEnded) ||
      status === 'ended' ||
      runs >= target ||
      ballsLeft === 0 ||
      safeWickets >= MAX_WICKETS;

    if (isInnings2Ended) {
      let battingPct = 0;
      if (runs >= target) {
        battingPct = 100;
      } else if (runs === target - 1) {
        battingPct = 50; // Exact tie
      } else {
        battingPct = 0;
      }
      return makeOutput({
        homeTeam,
        awayTeam,
        battingSide: side,
        battingPct,
        label: 'Result',
        isFinal: true,
      });
    }

    // Innings 2 live: compare expected scoring rate (from wickets in hand) vs required run rate.
    const runsNeeded = target - runs;
    const reqRate = (runsNeeded * 6) / ballsLeft;
    const wicketsInHand = MAX_WICKETS - safeWickets;
    const wicketsRatio = wicketsInHand / MAX_WICKETS;
    const expectedRate = 4.2 + 5.2 * Math.pow(wicketsRatio, 0.65);

    const rateDiff = expectedRate - reqRate;
    const scale = Math.max(0.85, Math.min(2.6, 2.2 * Math.sqrt(ballsLeft / MAX_LEGAL_BALLS) + 0.55));
    const rawPct = logistic(rateDiff / scale) * 100;
    const clampedPct = clamp(Math.round(rawPct), 1, 99);

    return makeOutput({
      homeTeam,
      awayTeam,
      battingSide: side,
      battingPct: clampedPct,
      label: 'Model estimate',
      isFinal: false,
    });
  }

  // Innings 1 (always NOT final — chase has not happened yet!).
  if (runs === 0 && safeWickets === 0 && safeBalls === 0) {
    return makeOutput({
      homeTeam,
      awayTeam,
      battingSide: side,
      battingPct: 50,
      label: 'Model estimate',
      isFinal: false,
    });
  }

  const wicketsInHand = MAX_WICKETS - safeWickets;
  const wicketsRatio = wicketsInHand / MAX_WICKETS;
  const ballsLeft = Math.max(0, MAX_LEGAL_BALLS - safeBalls);
  const ballsRatio = ballsLeft / MAX_LEGAL_BALLS;

  // Resource-based remaining runs estimate blended with observed scoring pace.
  const baseRemaining = PAR_T20_SCORE * ballsRatio * Math.pow(wicketsRatio, 0.72);
  const currentRate = safeBalls > 0 ? (runs * 6) / safeBalls : 0;
  const paceWeight = clamp(safeBalls / 48, 0, 0.6);
  const paceAdjustedRate =
    paceWeight * clamp(currentRate, 3.5, 13) + (1 - paceWeight) * (PAR_T20_SCORE / 20);
  const remainingFromPace = (paceAdjustedRate * ballsLeft) / 6 * Math.pow(wicketsRatio, 0.55);

  const expectedRemaining =
    wicketsInHand === 0 || ballsLeft === 0
      ? 0
      : baseRemaining * 0.55 + remainingFromPace * 0.45;

  const projectedTotal = runs + expectedRemaining;
  const rawPct = logistic((projectedTotal - PAR_T20_SCORE) / 22) * 100;
  const clampedPct = clamp(Math.round(rawPct), 5, 95);

  return makeOutput({
    homeTeam,
    awayTeam,
    battingSide: side,
    battingPct: clampedPct,
    label: 'Model estimate',
    isFinal: false,
  });
}
