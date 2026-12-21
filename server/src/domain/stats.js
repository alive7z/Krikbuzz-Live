// Pure cricket statistics helpers — zero DB, Express, WebSocket, or AI imports.

export const ASK_FALLBACK = "I can't answer that from this match's data.";

export const ASK_INTENTS = Object.freeze([
  'score',
  'target',
  'run_rate',
  'top_scorer',
  'top_wicket_taker',
  'player_runs',
  'player_wickets',
  'fours',
  'sixes',
  'extras',
  'last_over',
  'partnership',
  'strike_rate',
  'economy',
]);

function round2(value) {
  if (!Number.isFinite(value)) return 0;
  return Math.round(value * 100) / 100;
}

function plural(count, singular, pluralForm = `${singular}s`) {
  return count === 1 ? singular : pluralForm;
}

function normalizeName(raw) {
  return String(raw ?? '')
    .toLowerCase()
    .replace(/\./g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function collectSquadPlayers(squads, balls = []) {
  const seen = new Set();
  const players = [];

  const add = (name) => {
    if (typeof name !== 'string') return;
    const trimmed = name.trim();
    if (!trimmed || seen.has(trimmed)) return;
    seen.add(trimmed);
    players.push(trimmed);
  };

  if (Array.isArray(squads?.home)) squads.home.forEach(add);
  if (Array.isArray(squads?.away)) squads.away.forEach(add);

  // Fallback to names seen in deliveries only if squads are absent.
  if (players.length === 0 && Array.isArray(balls)) {
    for (const b of balls) {
      add(b?.batter);
      add(b?.bowler);
    }
  }

  return players;
}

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
  return round2((runs * 6) / legalBalls);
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

/**
 * Resolve a free-text player query against the deduplicated union of home/away squads.
 * Normalizes case, dots, and extra spaces ("a rao", "A. Rao", "rao" all work).
 */
export function resolvePlayerName(query, squads) {
  const normalizedQuery = normalizeName(query);
  if (!normalizedQuery) {
    return { name: null, ambiguous: false };
  }

  const players = collectSquadPlayers(squads);

  // Exact normalized match wins immediately.
  for (const player of players) {
    if (normalizeName(player) === normalizedQuery) {
      return { name: player, ambiguous: false };
    }
  }

  const queryTokens = normalizedQuery.split(' ');
  const matches = players.filter((player) => {
    const playerTokens = normalizeName(player).split(' ');
    return queryTokens.every((token) => playerTokens.includes(token));
  });

  if (matches.length === 1) {
    return { name: matches[0], ambiguous: false };
  }
  if (matches.length > 1) {
    return { name: null, ambiguous: true };
  }
  return { name: null, ambiguous: false };
}

function computeInningsStats(inningsBalls, { innings = 1, target = null } = {}) {
  let runs = 0;
  let wickets = 0;
  let legalBalls = 0;
  let fours = 0;
  let sixes = 0;

  const extras = {
    total: 0,
    wide: 0,
    noball: 0,
    bye: 0,
    legbye: 0,
  };

  const batterMap = new Map();
  const bowlerMap = new Map();
  const overMap = new Map();
  let lastWicketIdx = -1;

  for (let i = 0; i < inningsBalls.length; i += 1) {
    const b = inningsBalls[i];
    const totalRuns = Number(b.runs) || 0;
    const batRuns = Number(b.batRuns) || 0;
    const extraRuns = Number(b.extraRuns) || 0;
    const extraType = b.extraType ?? null;
    const isLegal = b.legal === true;
    const hasWicket = b.wicket != null;

    runs += totalRuns;
    if (hasWicket) {
      wickets += 1;
      lastWicketIdx = i;
    }
    if (isLegal) {
      legalBalls += 1;
    }

    if (batRuns === 4) fours += 1;
    if (batRuns === 6) sixes += 1;

    extras.total += extraRuns;
    if (extraType && Object.prototype.hasOwnProperty.call(extras, extraType)) {
      extras[extraType] += extraRuns;
    }

    // Batter stats: wides do NOT count as balls faced; no-balls DO count.
    if (b.batter) {
      let batter = batterMap.get(b.batter);
      if (!batter) {
        batter = { name: b.batter, runs: 0, ballsFaced: 0, fours: 0, sixes: 0, strikeRate: 0 };
        batterMap.set(b.batter, batter);
      }
      batter.runs += batRuns;
      if (extraType !== 'wide') {
        batter.ballsFaced += 1;
      }
      if (batRuns === 4) batter.fours += 1;
      if (batRuns === 6) batter.sixes += 1;
    }

    // Bowler stats: run-outs do NOT count as bowler wickets; byes/leg-byes do NOT count against economy.
    if (b.bowler) {
      let bowler = bowlerMap.get(b.bowler);
      if (!bowler) {
        bowler = {
          name: b.bowler,
          wickets: 0,
          runsConceded: 0,
          legalBalls: 0,
          overs: '0.0',
          economy: 0,
        };
        bowlerMap.set(b.bowler, bowler);
      }
      if (hasWicket && b.wicket.kind !== 'run_out') {
        bowler.wickets += 1;
      }
      bowler.runsConceded += batRuns;
      if (extraType === 'wide' || extraType === 'noball') {
        bowler.runsConceded += extraRuns;
      }
      if (isLegal) {
        bowler.legalBalls += 1;
      }
    }

    // Over summary grouping (1-indexed over numbers).
    const overNum = Number(b.over) || 1;
    let overEntry = overMap.get(overNum);
    if (!overEntry) {
      overEntry = { over: overNum, runs: 0, wickets: 0, legalBalls: 0 };
      overMap.set(overNum, overEntry);
    }
    overEntry.runs += totalRuns;
    if (hasWicket) overEntry.wickets += 1;
    if (isLegal) overEntry.legalBalls += 1;
  }

  const batters = {};
  for (const [name, entry] of batterMap) {
    entry.strikeRate = entry.ballsFaced === 0 ? 0 : round2((entry.runs * 100) / entry.ballsFaced);
    batters[name] = entry;
  }

  const bowlers = {};
  for (const [name, entry] of bowlerMap) {
    entry.overs = formatOvers(entry.legalBalls);
    entry.economy = entry.legalBalls === 0 ? 0 : round2((entry.runsConceded * 6) / entry.legalBalls);
    bowlers[name] = entry;
  }

  const batterList = Object.values(batters);
  batterList.sort((a, b) => b.runs - a.runs || a.ballsFaced - b.ballsFaced);
  const topScorer = batterList.length > 0 && batterList[0].runs > 0 ? batterList[0] : null;

  const bowlerList = Object.values(bowlers).filter((bw) => bw.wickets > 0);
  bowlerList.sort((a, b) => b.wickets - a.wickets || a.runsConceded - b.runsConceded);
  const topWicketTaker = bowlerList.length > 0 ? bowlerList[0] : null;

  // Last over: prefer highest completed over (6 legal balls), else latest in-progress over.
  const oversList = Array.from(overMap.values()).sort((a, b) => a.over - b.over);
  const completedOvers = oversList.filter((o) => o.legalBalls >= 6);
  let lastOver = null;
  if (completedOvers.length > 0) {
    const o = completedOvers[completedOvers.length - 1];
    lastOver = { complete: true, over: o.over, runs: o.runs, wickets: o.wickets, balls: o.legalBalls };
  } else if (oversList.length > 0) {
    const o = oversList[oversList.length - 1];
    lastOver = { complete: false, over: o.over, runs: o.runs, wickets: o.wickets, balls: o.legalBalls };
  }

  // Partnership: deliveries after the most recent wicket in this innings.
  const partnershipBalls = inningsBalls.slice(lastWicketIdx + 1);
  let partnershipRuns = 0;
  let partnershipLegalBalls = 0;
  const activeBatters = [];
  const activeSeen = new Set();
  for (const b of partnershipBalls) {
    partnershipRuns += Number(b.runs) || 0;
    if (b.legal === true) partnershipLegalBalls += 1;
    if (b.batter && !activeSeen.has(b.batter)) {
      activeSeen.add(b.batter);
      activeBatters.push(b.batter);
    }
  }

  const partnership = {
    runs: partnershipRuns,
    legalBalls: partnershipLegalBalls,
    balls: partnershipLegalBalls,
    batters: activeBatters,
  };

  let targetInfo = null;
  if (innings === 2 && Number.isFinite(target) && target > 0) {
    targetInfo = {
      target,
      runsNeeded: Math.max(0, target - runs),
      ballsRemaining: Math.max(0, 120 - legalBalls),
    };
  }

  return {
    innings,
    score: {
      runs,
      wickets,
      overs: formatOvers(legalBalls),
      runRate: calcRunRate(runs, legalBalls),
    },
    batters,
    bowlers,
    topScorer,
    topWicketTaker,
    fours,
    sixes,
    extras,
    lastOver,
    partnership,
    targetInfo,
    ballCount: inningsBalls.length,
  };
}

/**
 * Compute full Ask-the-match metrics from current-cycle balls.
 */
export function computeMatchStats(balls = [], matchMeta = {}, { innings = null } = {}) {
  const safeBalls = Array.isArray(balls) ? balls : [];
  const lastBall = safeBalls.length > 0 ? safeBalls[safeBalls.length - 1] : null;
  const stateInnings = matchMeta?.state?.innings;
  const currentInnings =
    stateInnings === 1 || stateInnings === 2
      ? stateInnings
      : lastBall?.innings === 1 || lastBall?.innings === 2
        ? lastBall.innings
        : 1;

  const targetInnings = innings === 1 || innings === 2 ? innings : currentInnings;
  const inningsBalls = safeBalls.filter((b) => b.innings === targetInnings);

  let target = null;
  if (targetInnings === 2) {
    if (currentInnings === 2 && Number.isFinite(matchMeta?.state?.target)) {
      target = matchMeta.state.target;
    } else {
      const inn1Balls = safeBalls.filter((b) => b.innings === 1);
      if (inn1Balls.length > 0) {
        target = inn1Balls.reduce((sum, b) => sum + (Number(b.runs) || 0), 0) + 1;
      }
    }
  }

  const stats = computeInningsStats(inningsBalls, { innings: targetInnings, target });
  return {
    ...stats,
    currentInnings,
  };
}

/**
 * Compute live crease scorecard: current two batters (runs, balls, 4s, 6s)
 * and current bowler (overs, runs, wickets) from this cycle's balls.
 */
export function computeScorecard(balls = [], matchMeta = {}) {
  const safeBalls = (Array.isArray(balls) ? balls : []).filter(
    (b) =>
      b &&
      b.kind !== 'snapshot' &&
      b.batter &&
      b.batter !== '—' &&
      b.bowler &&
      b.bowler !== '—'
  );
  if (safeBalls.length === 0) {
    return {
      innings: matchMeta?.state?.innings ?? 1,
      batters: [],
      bowler: null,
    };
  }
  const st = matchMeta?.state;
  const stats = computeMatchStats(safeBalls, matchMeta);
  const currentInnings = stats.currentInnings;

  const battingSquad =
    st?.squads && st?.battingSide ? st.squads[st.battingSide] : null;
  const bowlingSquad =
    st?.squads && st?.bowlingSide ? st.squads[st.bowlingSide] : null;

  let strikerName =
    Array.isArray(battingSquad) && typeof st?.strikerIdx === 'number'
      ? battingSquad[st.strikerIdx] ?? null
      : null;
  let nonStrikerName =
    Array.isArray(battingSquad) && typeof st?.nonStrikerIdx === 'number'
      ? battingSquad[st.nonStrikerIdx] ?? null
      : null;

  // Fallback to partnership batters when state indices are absent.
  if (!strikerName && stats.partnership?.batters?.length > 0) {
    strikerName = stats.partnership.batters[0] ?? null;
    nonStrikerName = stats.partnership.batters[1] ?? null;
  }

  const formatBatter = (name, onStrike) => {
    if (!name) return null;
    const entry = stats.batters[name];
    return {
      name,
      runs: entry?.runs ?? 0,
      balls: entry?.ballsFaced ?? 0,
      fours: entry?.fours ?? 0,
      sixes: entry?.sixes ?? 0,
      strikeRate: entry?.strikeRate ?? 0,
      onStrike,
    };
  };

  const batters = [];
  const b1 = formatBatter(strikerName, true);
  if (b1) batters.push(b1);
  if (nonStrikerName && nonStrikerName !== strikerName) {
    const b2 = formatBatter(nonStrikerName, false);
    if (b2) batters.push(b2);
  }

  let bowlerName =
    Array.isArray(bowlingSquad) && typeof st?.bowlerIdx === 'number'
      ? bowlingSquad[st.bowlerIdx] ?? null
      : null;
  if (!bowlerName) {
    const inningsBalls = safeBalls.filter((b) => b.innings === currentInnings);
    bowlerName = inningsBalls.length > 0 ? inningsBalls.at(-1).bowler : null;
  }

  const bowlerEntry = bowlerName ? stats.bowlers[bowlerName] : null;
  const bowler = bowlerName
    ? {
        name: bowlerName,
        overs: bowlerEntry?.overs ?? '0.0',
        runs: bowlerEntry?.runsConceded ?? 0,
        wickets: bowlerEntry?.wickets ?? 0,
        economy: bowlerEntry?.economy ?? 0,
      }
    : null;

  return {
    innings: currentInnings,
    batters,
    bowler,
  };
}

/**
 * Retrieve a player's batting and bowling stats, checking currentInnings first
 * and falling back to innings 1 when innings 2 is live.
 */
export function getPlayerStats(balls = [], playerName, currentInnings = 1) {
  const safeBalls = Array.isArray(balls) ? balls : [];
  const currentStats = computeInningsStats(
    safeBalls.filter((b) => b.innings === currentInnings),
    { innings: currentInnings }
  );
  const inn1Stats =
    currentInnings === 2
      ? computeInningsStats(
          safeBalls.filter((b) => b.innings === 1),
          { innings: 1 }
        )
      : null;

  const currentBatting = currentStats.batters[playerName] ?? null;
  const currentBowling = currentStats.bowlers[playerName] ?? null;
  const inn1Batting = inn1Stats?.batters[playerName] ?? null;
  const inn1Bowling = inn1Stats?.bowlers[playerName] ?? null;

  return {
    player: playerName,
    batting: currentBatting ?? inn1Batting,
    battingInnings: currentBatting ? currentInnings : inn1Batting ? 1 : null,
    bowling: currentBowling ?? inn1Bowling,
    bowlingInnings: currentBowling ? currentInnings : inn1Bowling ? 1 : null,
  };
}

function inningsLabel(statInnings, currentInnings) {
  if (currentInnings === 2 && statInnings === 1) {
    return ' (1st innings)';
  }
  return '';
}

/**
 * Produce a deterministic, factual answer sentence for one of the 14 supported intents.
 */
export function answerFromIntent(intentObj, balls = [], matchMeta = {}) {
  if (!intentObj || typeof intentObj !== 'object') {
    return ASK_FALLBACK;
  }

  const { intent, player } = intentObj;
  if (!ASK_INTENTS.includes(intent)) {
    return ASK_FALLBACK;
  }

  const requestedInnings =
    intentObj.innings === 1 || intentObj.innings === 2 ? intentObj.innings : null;
  const stats = computeMatchStats(balls, matchMeta, { innings: requestedInnings });
  const squads = matchMeta?.squads;
  const playersPool = squads?.home?.length || squads?.away?.length
    ? squads
    : { home: collectSquadPlayers(null, balls), away: [] };

  const resolvePlayerOrReply = () => {
    const resolved = resolvePlayerName(player, playersPool);
    if (resolved.ambiguous) {
      return {
        error: `More than one player matches "${String(player).trim()}". Please specify the player's full name.`,
      };
    }
    if (!resolved.name) {
      return { error: ASK_FALLBACK };
    }
    return { name: resolved.name };
  };

  switch (intent) {
    case 'score':
      return `${stats.score.runs}/${stats.score.wickets} in ${stats.score.overs} overs (RR ${stats.score.runRate}).`;

    case 'target': {
      if (stats.innings !== 2 || !stats.targetInfo) {
        return 'No target is set yet — 1st innings is in progress.';
      }
      const { target, runsNeeded, ballsRemaining } = stats.targetInfo;
      if (runsNeeded === 0) {
        return `Target ${target} achieved.`;
      }
      return `Target is ${target}. Need ${runsNeeded} ${plural(runsNeeded, 'run')} off ${ballsRemaining} ${plural(ballsRemaining, 'ball')}.`;
    }

    case 'run_rate':
      return `Current run rate is ${stats.score.runRate} (${stats.score.runs}/${stats.score.wickets} in ${stats.score.overs} overs).`;

    case 'top_scorer': {
      if (!stats.topScorer) {
        return 'No top scorer yet.';
      }
      const ts = stats.topScorer;
      return `Top scorer is ${ts.name} with ${ts.runs} ${plural(ts.runs, 'run')} (${ts.ballsFaced} ${plural(ts.ballsFaced, 'ball')}, SR ${ts.strikeRate}).`;
    }

    case 'top_wicket_taker': {
      if (!stats.topWicketTaker) {
        return 'No bowler wickets taken yet.';
      }
      const tw = stats.topWicketTaker;
      return `Top wicket-taker is ${tw.name} with ${tw.wickets} ${plural(tw.wickets, 'wicket')} for ${tw.runsConceded} ${plural(tw.runsConceded, 'run')} (${tw.overs} ov, Econ ${tw.economy}).`;
    }

    case 'player_runs': {
      const resolved = resolvePlayerOrReply();
      if (resolved.error) return resolved.error;
      const pStats = getPlayerStats(balls, resolved.name, stats.innings);
      if (!pStats.batting) return ASK_FALLBACK;
      const b = pStats.batting;
      const suffix = inningsLabel(pStats.battingInnings, stats.innings);
      return `${resolved.name} has scored ${b.runs} ${plural(b.runs, 'run')} off ${b.ballsFaced} ${plural(b.ballsFaced, 'ball')}${suffix}.`;
    }

    case 'player_wickets': {
      const resolved = resolvePlayerOrReply();
      if (resolved.error) return resolved.error;
      const pStats = getPlayerStats(balls, resolved.name, stats.innings);
      if (!pStats.bowling) return ASK_FALLBACK;
      const bw = pStats.bowling;
      const suffix = inningsLabel(pStats.bowlingInnings, stats.innings);
      return `${resolved.name} has taken ${bw.wickets} ${plural(bw.wickets, 'wicket')} for ${bw.runsConceded} ${plural(bw.runsConceded, 'run')} in ${bw.overs} overs${suffix}.`;
    }

    case 'fours': {
      if (player) {
        const resolved = resolvePlayerOrReply();
        if (resolved.error) return resolved.error;
        const pStats = getPlayerStats(balls, resolved.name, stats.innings);
        if (!pStats.batting) return ASK_FALLBACK;
        const suffix = inningsLabel(pStats.battingInnings, stats.innings);
        return `${resolved.name} has hit ${pStats.batting.fours} ${plural(pStats.batting.fours, 'four')}${suffix}.`;
      }
      return `${stats.fours} ${plural(stats.fours, 'four')} hit in the innings so far.`;
    }

    case 'sixes': {
      if (player) {
        const resolved = resolvePlayerOrReply();
        if (resolved.error) return resolved.error;
        const pStats = getPlayerStats(balls, resolved.name, stats.innings);
        if (!pStats.batting) return ASK_FALLBACK;
        const suffix = inningsLabel(pStats.battingInnings, stats.innings);
        return `${resolved.name} has hit ${pStats.batting.sixes} ${plural(pStats.batting.sixes, 'six', 'sixes')}${suffix}.`;
      }
      return `${stats.sixes} ${plural(stats.sixes, 'six', 'sixes')} hit in the innings so far.`;
    }

    case 'extras': {
      const ex = stats.extras;
      return `Extras: ${ex.total} (w ${ex.wide}, nb ${ex.noball}, b ${ex.bye}, lb ${ex.legbye}).`;
    }

    case 'last_over': {
      if (!stats.lastOver) {
        return 'No deliveries bowled in this innings yet.';
      }
      const lo = stats.lastOver;
      if (lo.complete) {
        return `Last completed over (Over ${lo.over}): ${lo.runs} ${plural(lo.runs, 'run')}, ${lo.wickets} ${plural(lo.wickets, 'wicket')}.`;
      }
      return `Over ${lo.over} in progress (${lo.balls} ${plural(lo.balls, 'ball')}): ${lo.runs} ${plural(lo.runs, 'run')}, ${lo.wickets} ${plural(lo.wickets, 'wicket')}.`;
    }

    case 'partnership': {
      const p = stats.partnership;
      const battersPart = p.batters.length > 0 ? ` (${p.batters.join(' & ')})` : '';
      return `Current partnership: ${p.runs} ${plural(p.runs, 'run')} off ${p.legalBalls} ${plural(p.legalBalls, 'ball')}${battersPart}.`;
    }

    case 'strike_rate': {
      const resolved = resolvePlayerOrReply();
      if (resolved.error) return resolved.error;
      const pStats = getPlayerStats(balls, resolved.name, stats.innings);
      if (!pStats.batting) return ASK_FALLBACK;
      const b = pStats.batting;
      const suffix = inningsLabel(pStats.battingInnings, stats.innings);
      return `${resolved.name}'s strike rate is ${b.strikeRate} (${b.runs} off ${b.ballsFaced} ${plural(b.ballsFaced, 'ball')})${suffix}.`;
    }

    case 'economy': {
      const resolved = resolvePlayerOrReply();
      if (resolved.error) return resolved.error;
      const pStats = getPlayerStats(balls, resolved.name, stats.innings);
      if (!pStats.bowling) return ASK_FALLBACK;
      const bw = pStats.bowling;
      const suffix = inningsLabel(pStats.bowlingInnings, stats.innings);
      return `${resolved.name}'s economy rate is ${bw.economy} (${bw.runsConceded} ${plural(bw.runsConceded, 'run')} in ${bw.overs} overs)${suffix}.`;
    }

    default:
      return ASK_FALLBACK;
  }
}

/**
 * Pure per-innings analytics (Manhattan overs, cumulative Worm, CRR, projected score, RRR).
 * Filters strictly to matchMeta.cycle, sorted ascending by seq, excluding snapshot/"—" rows.
 */
export function computeMatchAnalytics(balls = [], matchMeta = {}) {
  const targetCycle = matchMeta?.cycle ?? 1;
  const st = matchMeta?.state ?? {};
  const matchStatus = st?.status ?? 'live';
  const activeInnings = st?.innings ?? 1;

  const cleanBalls = (Array.isArray(balls) ? balls : [])
    .filter((b) => {
      if (!b || typeof b !== 'object') return false;
      if (b.kind === 'snapshot') return false;
      if (b.batter === '—' || b.bowler === '—') return false;
      if (typeof b.cycle === 'number' && b.cycle !== targetCycle) return false;
      return b.innings === 1 || b.innings === 2;
    })
    .sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));

  const byInnings = { 1: [], 2: [] };
  for (const b of cleanBalls) {
    byInnings[b.innings].push(b);
  }

  function buildInningsAnalytics(inn, innBalls, innTarget) {
    const overMap = new Map();
    let totalRuns = 0;
    let totalWickets = 0;
    let totalLegalBalls = 0;

    for (const b of innBalls) {
      const overNum = Number(b.over);
      if (!Number.isInteger(overNum) || overNum < 1 || overNum > 20) continue;

      let entry = overMap.get(overNum);
      if (!entry) {
        entry = {
          over: overNum,
          runs: 0,
          wickets: 0,
          legalBalls: 0,
          cumulativeRuns: 0,
        };
        overMap.set(overNum, entry);
      }

      const ballRuns = Number(b.runs) || 0;
      entry.runs += ballRuns;
      totalRuns += ballRuns;
      if (b.wicket) {
        entry.wickets += 1;
        totalWickets += 1;
      }
      if (b.legal) {
        entry.legalBalls += 1;
        totalLegalBalls += 1;
      }
    }

    const sortedOvers = Array.from(overMap.values()).sort((a, b) => a.over - b.over);
    const maxOver = sortedOvers.length > 0 ? sortedOvers[sortedOvers.length - 1].over : 0;

    // Fill intermediate overs cleanly only up to the last bowled over (never past it).
    const overs = [];
    const worm = [{ over: 0, runs: 0 }];
    let running = 0;
    for (let o = 1; o <= maxOver; o += 1) {
      const row = overMap.get(o) ?? {
        over: o,
        runs: 0,
        wickets: 0,
        legalBalls: 0,
        cumulativeRuns: running,
      };
      running += row.runs;
      const finalRow = { ...row, cumulativeRuns: running };
      overs.push(finalRow);
      worm.push({ over: o, runs: running });
    }

    const currentRunRate = calcRunRate(totalRuns, totalLegalBalls);
    const isInningsLive = matchStatus === 'live' && activeInnings === inn;

    const projectedScore =
      inn === 1 && isInningsLive && totalLegalBalls > 0
        ? Math.round(currentRunRate * 20)
        : null;

    const ballsRemaining = 120 - totalLegalBalls;
    const requiredRunRate =
      inn === 2 &&
      isInningsLive &&
      innTarget !== null &&
      ballsRemaining > 0 &&
      totalRuns < innTarget
        ? round2(((innTarget - totalRuns) * 6) / ballsRemaining)
        : null;

    return {
      runs: totalRuns,
      wickets: totalWickets,
      legalBalls: totalLegalBalls,
      currentRunRate,
      projectedScore,
      target: inn === 2 ? innTarget : null,
      requiredRunRate,
      overs,
      worm,
    };
  }

  const innings = {};
  const inn1 = buildInningsAnalytics(1, byInnings[1], null);
  if (byInnings[1].length > 0 || activeInnings === 1) {
    innings[1] = inn1;
  }

  const hasInn2 = byInnings[2].length > 0 || activeInnings === 2;
  if (hasInn2) {
    const derivedTarget =
      typeof st?.target === 'number' && Number.isFinite(st.target)
        ? st.target
        : byInnings[1].length > 0
          ? inn1.runs + 1
          : null;
    innings[2] = buildInningsAnalytics(2, byInnings[2], derivedTarget);
  }

  return {
    currentInnings: activeInnings,
    status: matchStatus,
    innings,
  };
}

function formatDismissal(wicket, bowler) {
  if (!wicket) return 'not out';
  const kind = String(wicket.kind ?? '').toLowerCase();
  const safeBowler = bowler && bowler !== '—' ? bowler : '';
  if (kind === 'run_out') return 'run out';
  if (kind === 'bowled') return safeBowler ? `b ${safeBowler}` : 'bowled';
  if (kind === 'caught') return safeBowler ? `c (b ${safeBowler})` : 'caught';
  if (kind === 'lbw') return safeBowler ? `lbw b ${safeBowler}` : 'lbw';
  if (kind === 'stumped') return safeBowler ? `st (b ${safeBowler})` : 'stumped';
  return safeBowler ? `out (b ${safeBowler})` : 'out';
}

/**
 * Compute full per-innings batting, bowling (with maidens), extras, FoW, and yetToBat.
 * Pure function — zero DB, Express, WS, or AI imports.
 */
export function computeFullScorecard(balls = [], matchMeta = {}, innings = null) {
  const targetCycle = matchMeta?.cycle ?? 1;
  const st = matchMeta?.state ?? {};
  const targetInnings =
    innings === 1 || innings === 2 ? innings : (st?.innings ?? 1);

  const inningsBalls = (Array.isArray(balls) ? balls : [])
    .filter((b) => {
      if (!b || typeof b !== 'object') return false;
      if (b.kind === 'snapshot') return false;
      if (b.batter === '—' || b.bowler === '—') return false;
      if (typeof b.cycle === 'number' && b.cycle !== targetCycle) return false;
      return b.innings === targetInnings;
    })
    .sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));

  // Determine batting squad side for the requested innings.
  const squads = matchMeta?.squads ?? st?.squads ?? {};
  let battingSide = targetInnings === 2 ? 'away' : 'home';
  if (st?.innings === targetInnings && (st?.battingSide === 'home' || st?.battingSide === 'away')) {
    battingSide = st.battingSide;
  } else if (st?.innings && st.innings !== targetInnings && (st?.bowlingSide === 'home' || st?.bowlingSide === 'away')) {
    battingSide = st.bowlingSide;
  }
  const battingSquad = Array.isArray(squads?.[battingSide])
    ? squads[battingSide].filter((n) => typeof n === 'string' && n.trim() && n !== '—')
    : [];

  const isLiveThisInnings =
    (st?.status ?? 'live') === 'live' && (st?.innings ?? 1) === targetInnings;
  const activeStrikerName =
    isLiveThisInnings &&
    Array.isArray(battingSquad) &&
    typeof st?.strikerIdx === 'number'
      ? battingSquad[st.strikerIdx] ?? null
      : null;

  const battingMap = new Map();
  const ensureBatter = (name) => {
    if (!name || name === '—') return null;
    let entry = battingMap.get(name);
    if (!entry) {
      entry = {
        name,
        dismissal: 'not out',
        runs: 0,
        balls: 0,
        fours: 0,
        sixes: 0,
        strikeRate: 0,
        onStrike: false,
      };
      battingMap.set(name, entry);
    }
    return entry;
  };

  // Seed opening pair even before a ball is faced (matches real scorecards).
  if (battingSquad.length >= 1) ensureBatter(battingSquad[0]);
  if (battingSquad.length >= 2) ensureBatter(battingSquad[1]);

  const bowlingMap = new Map();
  const bowlerOverStats = new Map(); // `${bowler}::${over}` -> { bowler, legalBalls, conceded }
  const ensureBowler = (name) => {
    if (!name || name === '—') return null;
    let entry = bowlingMap.get(name);
    if (!entry) {
      entry = {
        name,
        overs: '0.0',
        legalBalls: 0,
        maidens: 0,
        runs: 0,
        wickets: 0,
        economy: 0,
      };
      bowlingMap.set(name, entry);
    }
    return entry;
  };

  const extras = { total: 0, wide: 0, noball: 0, bye: 0, legbye: 0 };
  const fow = [];
  let totalRuns = 0;
  let totalWickets = 0;
  let totalLegalBalls = 0;

  for (const b of inningsBalls) {
    const batRuns = Number(b.batRuns) || 0;
    const extraRuns = Number(b.extraRuns) || 0;
    const teamRuns = Number(b.runs) || 0;
    const extraType = b.extraType ?? null;
    const isLegal = Boolean(b.legal);

    totalRuns += teamRuns;
    if (isLegal) totalLegalBalls += 1;

    if (extraRuns > 0) {
      extras.total += extraRuns;
      if (extraType === 'wide') extras.wide += extraRuns;
      else if (extraType === 'noball') extras.noball += extraRuns;
      else if (extraType === 'bye') extras.bye += extraRuns;
      else if (extraType === 'legbye') extras.legbye += extraRuns;
    }

    const batter = ensureBatter(b.batter);
    if (batter) {
      batter.runs += batRuns;
      // Wides do NOT count as balls faced; no-balls DO count.
      if (extraType !== 'wide') {
        batter.balls += 1;
      }
      if (batRuns === 4) batter.fours += 1;
      if (batRuns === 6) batter.sixes += 1;
    }

    const bowler = ensureBowler(b.bowler);
    // Byes and leg-byes do NOT count against bowler runs or spoil maidens.
    const bowlerConceded =
      batRuns + (extraType === 'wide' || extraType === 'noball' ? extraRuns : 0);

    if (bowler) {
      bowler.runs += bowlerConceded;
      if (isLegal) bowler.legalBalls += 1;
      if (b.wicket && b.wicket.kind !== 'run_out') {
        bowler.wickets += 1;
      }

      const overKey = `${b.bowler}::${b.over}`;
      let ov = bowlerOverStats.get(overKey);
      if (!ov) {
        ov = { bowler: b.bowler, legalBalls: 0, conceded: 0 };
        bowlerOverStats.set(overKey, ov);
      }
      if (isLegal) ov.legalBalls += 1;
      ov.conceded += bowlerConceded;
    }

    if (b.wicket) {
      totalWickets += 1;
      const outName = b.wicket.playerOut || b.batter;
      // Ensure dismissed non-striker appears even with 0 balls faced (diamond duck).
      const dismissedBatter = ensureBatter(outName);
      if (dismissedBatter) {
        dismissedBatter.dismissal = formatDismissal(b.wicket, b.bowler);
      }
      fow.push({
        wicketNumber: totalWickets,
        teamRuns: typeof b.score?.runs === 'number' ? b.score.runs : totalRuns,
        playerOut: outName || 'Unknown',
        // Use ball.score.overs directly (NEVER 1-indexed `${ball.over}.${ball.ball}`).
        overLabel:
          typeof b.score?.overs === 'string' && b.score.overs
            ? b.score.overs
            : formatOvers(totalLegalBalls),
      });
    }
  }

  // Maiden rule: ONLY completed 6-legal-ball overs by that bowler with 0 bowler-conceded runs.
  for (const ov of bowlerOverStats.values()) {
    if (ov.legalBalls === 6 && ov.conceded === 0) {
      const bw = bowlingMap.get(ov.bowler);
      if (bw) bw.maidens += 1;
    }
  }

  const batting = Array.from(battingMap.values()).map((b) => ({
    ...b,
    strikeRate: b.balls === 0 ? 0 : round2((b.runs * 100) / b.balls),
    onStrike: Boolean(
      isLiveThisInnings && activeStrikerName && b.name === activeStrikerName && b.dismissal === 'not out'
    ),
  }));

  const bowling = Array.from(bowlingMap.values()).map((bw) => ({
    ...bw,
    overs: formatOvers(bw.legalBalls),
    economy: bw.legalBalls === 0 ? 0 : round2((bw.runs * 6) / bw.legalBalls),
  }));

  const battedSet = new Set(batting.map((b) => b.name));
  const yetToBat = battingSquad.filter((name) => !battedSet.has(name));

  return {
    available: true,
    innings: targetInnings,
    batting,
    bowling,
    extras,
    fow,
    yetToBat,
    total: {
      runs: totalRuns,
      wickets: totalWickets,
      overs: formatOvers(totalLegalBalls),
      runRate: calcRunRate(totalRuns, totalLegalBalls),
    },
  };
}
