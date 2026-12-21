// Pure T20 scoring engine — zero DB, Express, WebSocket, or AI imports.
import { calcRunRate, formatOvers, getScoreSummary } from './stats.js';

const MAX_LEGAL_BALLS = 120; // 20 overs
const MAX_WICKETS = 10;

const WICKET_KINDS = ['bowled', 'caught', 'lbw', 'run_out', 'stumped'];

export function createInitialMatchState(match, cycle = match.cycle ?? 1) {
  return {
    matchId: match._id ?? match.matchId ?? 'demo',
    cycle,
    innings: 1,
    teams: {
      home: { ...match.teams.home },
      away: { ...match.teams.away },
    },
    squads: {
      home: [...match.squads.home],
      away: [...match.squads.away],
    },
    battingSide: 'home',
    bowlingSide: 'away',
    strikerIdx: 0,
    nonStrikerIdx: 1,
    nextBatterIdx: 2,
    bowlerIdx: 0,
    target: null,
    status: 'live',
    runs: 0,
    wickets: 0,
    legalBalls: 0,
    extras: 0,
    inningsHistory: [],
  };
}

export function startInnings2(state, innings1Summary) {
  const summary = innings1Summary ?? {
    innings: 1,
    battingSide: state.battingSide,
    bowlingSide: state.bowlingSide,
    ...getScoreSummary(state),
    extras: state.extras,
  };

  return {
    matchId: state.matchId,
    cycle: state.cycle,
    innings: 2,
    teams: {
      home: { ...state.teams.home },
      away: { ...state.teams.away },
    },
    squads: {
      home: [...state.squads.home],
      away: [...state.squads.away],
    },
    battingSide: state.bowlingSide,
    bowlingSide: state.battingSide,
    strikerIdx: 0,
    nonStrikerIdx: 1,
    nextBatterIdx: 2,
    bowlerIdx: 0,
    target: summary.runs + 1,
    status: 'live',
    runs: 0,
    wickets: 0,
    legalBalls: 0,
    extras: 0,
    inningsHistory: [...state.inningsHistory, summary],
  };
}

function pickFrom(list, roll) {
  const index = Math.min(list.length - 1, Math.floor(roll * list.length));
  return list[index];
}

export function generateNextBallEvent(state, rng = Math.random) {
  const battingSquad = state.squads[state.battingSide];
  const roll = rng();

  // Keep extraType and wicket mutually exclusive on every generated event.
  // Tuned for realistic T20 pace: ~8.3-8.5 runs/over and ~6-7 wickets/innings.
  if (roll < 0.052) {
    const kind = pickFrom(WICKET_KINDS, rng());
    let playerOut = battingSquad[state.strikerIdx];
    let batRuns = 0;

    if (kind === 'run_out') {
      if (rng() < 0.35) {
        playerOut = battingSquad[state.nonStrikerIdx];
      }
      if (rng() < 0.25) {
        batRuns = 1;
      }
    }

    return {
      extraType: null,
      batRuns,
      runningExtras: 0,
      wicket: { kind, playerOut },
    };
  }

  if (roll < 0.08) {
    const wideExtras = pickFrom([0, 0, 0, 0, 0, 0, 1], rng());
    return {
      extraType: 'wide',
      batRuns: 0,
      runningExtras: wideExtras,
      wicket: null,
    };
  }

  if (roll < 0.09) {
    const nbRuns = pickFrom([0, 0, 1, 1, 2, 4], rng());
    return {
      extraType: 'noball',
      batRuns: nbRuns,
      runningExtras: 0,
      wicket: null,
    };
  }

  if (roll < 0.115) {
    const extraType = rng() < 0.45 ? 'bye' : 'legbye';
    const runningExtras = pickFrom([1, 1, 1, 1, 2], rng());
    return {
      extraType,
      batRuns: 0,
      runningExtras,
      wicket: null,
    };
  }

  const batRuns = pickFrom(
    [0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1, 2, 2, 4, 4, 6],
    rng()
  );
  return {
    extraType: null,
    batRuns,
    runningExtras: 0,
    wicket: null,
  };
}

// Converts a stored Ball doc back into an applyBall event without double-counting penalties.
export function eventFromBall(ballDoc) {
  const extraType = ballDoc.extraType ?? null;

  if (extraType === 'wide') {
    return {
      extraType: 'wide',
      batRuns: 0,
      runningExtras: Math.max(0, (ballDoc.extraRuns ?? 0) - 1),
      wicket: null,
    };
  }

  if (extraType === 'noball') {
    return {
      extraType: 'noball',
      batRuns: ballDoc.batRuns ?? 0,
      runningExtras: 0,
      wicket: null,
    };
  }

  if (extraType === 'bye' || extraType === 'legbye') {
    return {
      extraType,
      batRuns: 0,
      runningExtras: ballDoc.extraRuns ?? 0,
      wicket: null,
    };
  }

  return {
    extraType: null,
    batRuns: ballDoc.batRuns ?? 0,
    runningExtras: 0,
    wicket: ballDoc.wicket ? { ...ballDoc.wicket } : null,
  };
}

export function formatTemplateCommentary(ball) {
  const { batter, bowler, runs, batRuns, extraType, wicket } = ball;

  if (wicket) {
    const playerOut = wicket.playerOut || batter;
    switch (wicket.kind) {
      case 'bowled':
        return `WICKET! ${bowler} crashes through and bowls ${playerOut}.`;
      case 'caught':
        return `WICKET! ${playerOut} is caught off ${bowler}.`;
      case 'lbw':
        return `WICKET! Trapped in front — ${playerOut} is out LBW to ${bowler}.`;
      case 'run_out':
        return `WICKET! Direct hit and ${playerOut} is run out.`;
      case 'stumped':
        return `WICKET! Quick glovework — ${playerOut} is stumped off ${bowler}.`;
      default:
        return `WICKET! ${playerOut} is out (${wicket.kind}) off ${bowler}.`;
    }
  }

  if (extraType === 'wide') {
    return runs === 1
      ? `Wide from ${bowler}, 1 extra run to the total.`
      : `Wide from ${bowler}, ${runs} extra runs added.`;
  }

  if (extraType === 'noball') {
    return batRuns === 0
      ? `No-ball by ${bowler}, 1 penalty run added.`
      : `No-ball by ${bowler} and ${batter} takes ${batRuns} off it (${runs} total).`;
  }

  if (extraType === 'bye') {
    return `${runs} ${runs === 1 ? 'bye' : 'byes'} taken off ${bowler}.`;
  }

  if (extraType === 'legbye') {
    return `${runs} ${runs === 1 ? 'leg bye' : 'leg byes'} off ${bowler}.`;
  }

  if (batRuns === 0) return `Dot ball from ${bowler}, defended solidly by ${batter}.`;
  if (batRuns === 1) return `${batter} works ${bowler} away for a single.`;
  if (batRuns === 2) return `${batter} places it into the gap for two runs.`;
  if (batRuns === 3) return `Good running by ${batter} to collect three runs.`;
  if (batRuns === 4) return `${batter} drives ${bowler} to the rope for four.`;
  if (batRuns === 6) return `${batter} launches ${bowler} high for a massive six!`;

  return `${batter} scores ${runs} off ${bowler}.`;
}

export function formatTemplateCommentaryHinglish(ball) {
  const { batter, bowler, runs, batRuns, extraType, wicket } = ball;

  if (wicket) {
    const playerOut = wicket.playerOut || batter;
    switch (wicket.kind) {
      case 'bowled':
        return `WICKET! ${bowler} ki shaandaar ball aur ${playerOut} seedhe bowled!`;
      case 'caught':
        return `WICKET! ${playerOut} catch out, ${bowler} ko mili badi safalta!`;
      case 'lbw':
        return `WICKET! Seedha pad pe lagi — ${playerOut} LBW out, ${bowler} ki jeet!`;
      case 'run_out':
        return `WICKET! Direct hit aur ${playerOut} run out!`;
      case 'stumped':
        return `WICKET! Tej stumping — ${playerOut} wapas laut rahe hain, ${bowler} khush!`;
      default:
        return `WICKET! ${playerOut} out (${wicket.kind}), ${bowler} ki kamyaabi!`;
    }
  }

  if (extraType === 'wide') {
    return runs === 1
      ? `${bowler} ki wide ball, 1 extra run mila.`
      : `${bowler} ki wide ball, total ${runs} extra runs.`;
  }

  if (extraType === 'noball') {
    return batRuns === 0
      ? `${bowler} ki no-ball, 1 penalty run juda.`
      : `${bowler} ki no-ball aur ${batter} ne liye ${batRuns} run (total ${runs}).`;
  }

  if (extraType === 'bye') {
    return `${bowler} ki ball par ${runs} bye ${runs === 1 ? 'run' : 'runs'}.`;
  }

  if (extraType === 'legbye') {
    return `${bowler} ki ball par ${runs} leg bye ${runs === 1 ? 'run' : 'runs'}.`;
  }

  if (batRuns === 0) return `Dot ball! ${bowler} ki acchi ball, ${batter} ne sambhal kar khela.`;
  if (batRuns === 1) return `${batter} ne ${bowler} ko khel kar 1 run liya.`;
  if (batRuns === 2) return `${batter} ne gap mein khel kar 2 run bator liye.`;
  if (batRuns === 3) return `Badiya daud! ${batter} ne 3 run poore kiye.`;
  if (batRuns === 4) return `Shaandaar chauka! ${batter} ne ${bowler} par 4 run maare.`;
  if (batRuns === 6) return `Zabardast chhakka! ${batter} ne ${bowler} ko 6 run ke liye bheja!`;

  return `${batter} ne ${bowler} ke khilaaf ${runs} run banaye.`;
}

export function applyBall(state, event, { seq, ts = Date.now() }) {
  const extraType = event.extraType ?? null;
  const rawWicket = event.wicket ?? null;

  if (extraType !== null && rawWicket !== null) {
    throw new Error('Invalid ball event: extraType and wicket cannot both be set.');
  }

  const battingSquad = state.squads[state.battingSide];
  const bowlingSquad = state.squads[state.bowlingSide];
  const batter = battingSquad[state.strikerIdx];
  const nonStriker = battingSquad[state.nonStrikerIdx];
  const bowler = bowlingSquad[state.bowlerIdx];

  // Position uses legal balls bowled BEFORE this delivery (1-indexed overs & balls)
  const prevLegalBalls = state.legalBalls;
  const over = Math.floor(prevLegalBalls / 6) + 1;
  const ball = (prevLegalBalls % 6) + 1;

  let batRuns = 0;
  let extraRuns = 0;
  let runs = 0;
  let legal = true;
  let shouldSwapForRuns = false;
  let wicket = null;

  if (extraType === 'wide') {
    extraRuns = 1 + (event.runningExtras || 0);
    batRuns = 0;
    runs = extraRuns;
    legal = false;
    shouldSwapForRuns = (runs - 1) % 2 === 1;
  } else if (extraType === 'noball') {
    extraRuns = 1;
    batRuns = event.batRuns || 0;
    runs = 1 + batRuns;
    legal = false;
    shouldSwapForRuns = batRuns % 2 === 1;
  } else if (extraType === 'bye' || extraType === 'legbye') {
    extraRuns = event.runningExtras || 0;
    batRuns = 0;
    runs = extraRuns;
    legal = true;
    shouldSwapForRuns = runs % 2 === 1;
  } else {
    extraRuns = 0;
    batRuns = event.batRuns || 0;
    runs = batRuns;
    legal = true;
    if (rawWicket) {
      wicket = {
        kind: rawWicket.kind,
        playerOut: rawWicket.playerOut || batter,
      };
    } else {
      shouldSwapForRuns = runs % 2 === 1;
    }
  }

  // 1. Update score totals and compute point-in-time snapshot
  const nextRuns = state.runs + runs;
  const nextExtras = state.extras + extraRuns;
  const nextLegalBalls = state.legalBalls + (legal ? 1 : 0);
  const nextWickets = state.wickets + (wicket ? 1 : 0);

  const score = {
    runs: nextRuns,
    wickets: nextWickets,
    overs: formatOvers(nextLegalBalls),
    runRate: calcRunRate(nextRuns, nextLegalBalls),
  };

  // 2. Build ballDoc using the CURRENT cycle, innings, over, ball, and score
  const ballDocBase = {
    matchId: state.matchId,
    seq,
    cycle: state.cycle,
    innings: state.innings,
    over,
    ball,
    batter,
    bowler,
    runs,
    batRuns,
    extraRuns,
    extraType,
    legal,
    wicket,
    score,
    ts,
  };

  const ballDoc = {
    ...ballDocBase,
    commentary: formatTemplateCommentary(ballDocBase),
    commentaryHinglish: formatTemplateCommentaryHinglish(ballDocBase),
  };

  // 3. Check innings end FIRST (never index squad[nextBatterIdx] after the 10th wicket)
  const overCompleted = legal && nextLegalBalls % 6 === 0;
  const targetReached = state.innings === 2 && state.target !== null && nextRuns >= state.target;
  const inningsEnded =
    nextLegalBalls === MAX_LEGAL_BALLS || nextWickets === MAX_WICKETS || targetReached;

  if (inningsEnded) {
    if (state.innings === 1) {
      const innings1Summary = {
        innings: 1,
        battingSide: state.battingSide,
        bowlingSide: state.bowlingSide,
        ...score,
        extras: nextExtras,
      };
      return {
        nextState: startInnings2(state, innings1Summary),
        ballDoc,
        meta: { overCompleted, inningsEnded: true, cycleEnded: false },
      };
    }

    // Innings 2 ended -> roll cleanly into cycle + 1, innings 1
    const nextState = createInitialMatchState(
      {
        _id: state.matchId,
        teams: state.teams,
        squads: state.squads,
      },
      state.cycle + 1
    );
    return {
      nextState,
      ballDoc,
      meta: { overCompleted, inningsEnded: true, cycleEnded: true },
    };
  }

  // 4. Advance batter / strike / bowler when innings continues
  let strikerIdx = state.strikerIdx;
  let nonStrikerIdx = state.nonStrikerIdx;
  let nextBatterIdx = state.nextBatterIdx;
  let bowlerIdx = state.bowlerIdx;

  if (wicket) {
    const outIsNonStriker =
      wicket.kind === 'run_out' && wicket.playerOut === nonStriker;
    if (outIsNonStriker) {
      nonStrikerIdx = nextBatterIdx;
    } else {
      strikerIdx = nextBatterIdx;
    }
    nextBatterIdx += 1;
  } else if (shouldSwapForRuns) {
    [strikerIdx, nonStrikerIdx] = [nonStrikerIdx, strikerIdx];
  }

  if (overCompleted) {
    [strikerIdx, nonStrikerIdx] = [nonStrikerIdx, strikerIdx];
    bowlerIdx = (bowlerIdx + 1) % bowlingSquad.length;
  }

  const nextState = {
    ...state,
    teams: {
      home: { ...state.teams.home },
      away: { ...state.teams.away },
    },
    squads: {
      home: [...state.squads.home],
      away: [...state.squads.away],
    },
    inningsHistory: [...state.inningsHistory],
    strikerIdx,
    nonStrikerIdx,
    nextBatterIdx,
    bowlerIdx,
    runs: nextRuns,
    wickets: nextWickets,
    legalBalls: nextLegalBalls,
    extras: nextExtras,
  };

  return {
    nextState,
    ballDoc,
    meta: { overCompleted, inningsEnded: false, cycleEnded: false },
  };
}
