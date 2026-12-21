import { z } from 'zod';
import defaultGateway, { parseJsonSafe } from './gateway.js';
import { hasInvalidNumber } from './numberCheck.js';
import { computeMatchStats } from '../domain/stats.js';
import { Ball } from '../models/Ball.js';
import { Match } from '../models/Match.js';

const MAX_HEADLINE_LEN = 180;
const MAX_HIGHLIGHT_LEN = 180;
const HTML_TAG_RE = /<[^>]*>/;

const summaryResponseSchema = z.object({
  headline: z.string().min(1),
  highlights: z.array(z.string().min(1)).length(3),
});

const SUMMARY_SYSTEM_PROMPT = [
  'You are a concise T20 cricket commentator summarizing a completed innings in English only.',
  'Given ONLY 3 verified highlight facts (top scorer, best bowler, biggest over) plus the innings score, write a short headline and exactly 3 punchy highlight sentences.',
  'ONLY use numbers present in the supplied facts. NEVER invent stats, averages, milestones, streaks, or player names.',
  'Do NOT include HTML tags. Keep each line under 180 characters.',
  'Reply ONLY with strict JSON: {"headline":"...","highlights":["...","...","..."]}.',
].join(' ');

function isRealDelivery(ball) {
  return Boolean(
    ball &&
      typeof ball === 'object' &&
      ball.kind !== 'snapshot' &&
      ball.batter !== '—' &&
      ball.bowler !== '—'
  );
}

function addNum(set, value) {
  if (value === null || value === undefined || value === '') return;
  const num = Number(value);
  if (Number.isFinite(num)) {
    set.add(String(num));
  }
}

function addOvers(set, oversStr) {
  if (typeof oversStr !== 'string' || !oversStr.trim()) return;
  const trimmed = oversStr.trim();
  addNum(set, trimmed);
  addNum(set, trimmed.split('.')[0]);
}

function pickBiggestOver(inningsBalls) {
  const overMap = new Map();
  for (const b of inningsBalls) {
    const over = Number(b.over) || 1;
    let entry = overMap.get(over);
    if (!entry) {
      entry = { over, runs: 0, wickets: 0 };
      overMap.set(over, entry);
    }
    entry.runs += Number(b.runs) || 0;
    if (b.wicket != null) entry.wickets += 1;
  }

  const list = Array.from(overMap.values());
  if (list.length === 0) return null;
  list.sort((a, b) => b.runs - a.runs || a.over - b.over);
  return list[0];
}

function pickBestBowler(stats) {
  if (stats.topWicketTaker) {
    const bw = stats.topWicketTaker;
    return {
      name: bw.name,
      wickets: bw.wickets,
      runsConceded: bw.runsConceded,
      legalBalls: bw.legalBalls,
      overs: bw.overs,
      economy: bw.economy,
    };
  }

  // On 0-wicket spells, prefer spells with >= 6 legal balls so 0/0 off 1 ball never beats a full spell.
  const candidates = Object.values(stats.bowlers || {}).filter((bw) => bw.legalBalls > 0);
  if (candidates.length === 0) return null;
  candidates.sort((a, b) => {
    const aFull = a.legalBalls >= 6 ? 1 : 0;
    const bFull = b.legalBalls >= 6 ? 1 : 0;
    if (aFull !== bFull) return bFull - aFull;
    if (a.economy !== b.economy) return a.economy - b.economy;
    if (a.legalBalls !== b.legalBalls) return b.legalBalls - a.legalBalls;
    return a.runsConceded - b.runsConceded;
  });
  const bw = candidates[0];
  return {
    name: bw.name,
    wickets: bw.wickets,
    runsConceded: bw.runsConceded,
    legalBalls: bw.legalBalls,
    overs: bw.overs,
    economy: bw.economy,
  };
}

function resolveBattingTeamName(matchMeta, innings) {
  if (!matchMeta || !matchMeta.teams) return null;
  const side =
    matchMeta.state?.innings === innings && matchMeta.state?.battingSide
      ? matchMeta.state.battingSide
      : innings === 2
        ? 'away'
        : 'home';
  const team = matchMeta.teams[side];
  return team?.name || team?.shortName || null;
}

/**
 * Pure helper: extract up to 3 verified highlights from one completed innings' balls.
 * Filters strictly to { cycle, innings }, ignores snapshot/placeholder rows, and
 * returns null if 0 legal balls and 0 runs were bowled.
 */
export function pickInningsHighlights(balls = [], matchMetaOrOpts = {}, inningsArg = null) {
  const isLegacyOpts =
    inningsArg === null &&
    matchMetaOrOpts &&
    !matchMetaOrOpts.state &&
    !matchMetaOrOpts.teams &&
    (matchMetaOrOpts.cycle !== undefined || matchMetaOrOpts.innings !== undefined);

  const cycle = isLegacyOpts
    ? matchMetaOrOpts.cycle ?? 1
    : matchMetaOrOpts?.cycle ?? matchMetaOrOpts?.state?.cycle ?? 1;
  const innings =
    inningsArg !== null
      ? inningsArg
      : isLegacyOpts
        ? matchMetaOrOpts.innings ?? 1
        : matchMetaOrOpts?.state?.innings ?? 1;

  const inningsBalls = (Array.isArray(balls) ? balls : []).filter(
    (b) =>
      isRealDelivery(b) &&
      (b.cycle ?? cycle) === cycle &&
      b.innings === innings
  );

  if (inningsBalls.length === 0) {
    return null;
  }

  const legalBallsCount = inningsBalls.filter((b) => b.legal === true).length;
  const totalRuns = inningsBalls.reduce((sum, b) => sum + (Number(b.runs) || 0), 0);
  if (legalBallsCount === 0 && totalRuns === 0) {
    return null;
  }

  const stats = computeMatchStats(
    inningsBalls,
    { ...(isLegacyOpts ? {} : matchMetaOrOpts), state: { ...(matchMetaOrOpts?.state || {}), innings } },
    { innings }
  );

  const topScorer = stats.topScorer
    ? {
        name: stats.topScorer.name,
        runs: stats.topScorer.runs,
        ballsFaced: stats.topScorer.ballsFaced,
        strikeRate: stats.topScorer.strikeRate,
      }
    : null;

  const bestBowler = pickBestBowler(stats);
  const biggestOver = pickBiggestOver(inningsBalls);
  const battingTeam = isLegacyOpts ? null : resolveBattingTeamName(matchMetaOrOpts, innings);

  return {
    cycle,
    innings,
    battingTeam,
    score: stats.score,
    topScorer,
    bestBowler,
    biggestOver,
  };
}

/**
 * Exact numeric whitelist derived strictly from the innings total and 3 highlights.
 * Explicitly excludes cycle, seq, and ts. Ordinals like "7th" match their integer token "7".
 */
export function buildAllowedNumbersForSummary(facts) {
  const allowed = new Set();
  if (!facts) return allowed;

  addNum(allowed, facts.innings);
  addNum(allowed, facts.score?.runs);
  addNum(allowed, facts.score?.wickets);
  addNum(allowed, facts.score?.runRate);
  addOvers(allowed, facts.score?.overs);

  if (facts.topScorer) {
    addNum(allowed, facts.topScorer.runs);
    addNum(allowed, facts.topScorer.ballsFaced);
    addNum(allowed, facts.topScorer.strikeRate);
  }

  if (facts.bestBowler) {
    addNum(allowed, facts.bestBowler.wickets);
    addNum(allowed, facts.bestBowler.runsConceded);
    addNum(allowed, facts.bestBowler.economy);
    addOvers(allowed, facts.bestBowler.overs);
  }

  if (facts.biggestOver) {
    addNum(allowed, facts.biggestOver.over);
    addNum(allowed, facts.biggestOver.runs);
    addNum(allowed, facts.biggestOver.wickets);
  }

  return allowed;
}

export function formatTemplateSummary(facts) {
  const label = facts.innings === 2 ? '2nd' : '1st';
  const score = facts.score ?? { runs: 0, wickets: 0, overs: '0.0', runRate: 0 };
  const teamPrefix = facts.battingTeam ? `${facts.battingTeam} — ` : '';
  const headline = `${teamPrefix}${label} innings recap: ${score.runs}/${score.wickets} in ${score.overs} overs.`;

  const h1 = facts.topScorer
    ? `Top scorer: ${facts.topScorer.name} with ${facts.topScorer.runs} off ${facts.topScorer.ballsFaced} balls (SR ${facts.topScorer.strikeRate}).`
    : 'Top scorer: No runs scored off the bat in this innings.';

  const h2 = facts.bestBowler
    ? `Best bowler: ${facts.bestBowler.name} with ${facts.bestBowler.wickets} for ${facts.bestBowler.runsConceded} in ${facts.bestBowler.overs} overs (Econ ${facts.bestBowler.economy}).`
    : 'Best bowler: No overs recorded in this innings.';

  const h3 = facts.biggestOver
    ? `Biggest over: Over ${facts.biggestOver.over} produced ${facts.biggestOver.runs} runs and ${facts.biggestOver.wickets} wicket${facts.biggestOver.wickets === 1 ? '' : 's'}.`
    : 'Biggest over: No deliveries recorded in this innings.';

  return {
    headline,
    highlights: [h1, h2, h3],
  };
}

function normalizeLine(raw) {
  return String(raw ?? '').replace(/\s+/g, ' ').trim();
}

function isValidSummaryLine(line, allowed, context, maxLen) {
  if (!line || line.length > maxLen) return false;
  if (HTML_TAG_RE.test(line)) return false;
  return !hasInvalidNumber(line, allowed, context);
}

function buildSummaryContext(facts) {
  const topRuns = facts.topScorer?.runs ?? 0;
  return {
    isHalfCentury: topRuns >= 50 && topRuns < 100,
    isCentury: topRuns >= 100,
  };
}

export async function generateInningsSummary({
  matchId = 'demo',
  cycle = 1,
  innings = 1,
  matchMeta = null,
  gateway = defaultGateway,
  loadInningsBalls = ({ matchId: id, cycle: c, innings: inn }) =>
    Ball.find({ matchId: id, cycle: c, innings: inn }).sort({ seq: 1 }).lean(),
  saveSummary = ({ matchId: id, summary }) =>
    // Store strictly at top-level Match.lastSummary (NEVER inside Match.state).
    Match.updateOne({ _id: id }, { $set: { lastSummary: summary } }),
  onSummary = () => {},
  timeoutMs = 6000,
  logger = console,
} = {}) {
  const balls = await loadInningsBalls({ matchId, cycle, innings });
  if (!Array.isArray(balls) || balls.length === 0) {
    return null;
  }

  const facts = pickInningsHighlights(
    balls,
    matchMeta ? { ...matchMeta, cycle } : { cycle, innings },
    matchMeta ? innings : null
  );
  if (!facts) {
    return null;
  }

  const template = formatTemplateSummary(facts);
  let headline = template.headline;
  let highlights = [...template.highlights];
  let anyAiLineAccepted = false;

  try {
    const result = await gateway.callAI({
      feature: 'summary',
      timeoutMs,
      temperature: 0.3,
      jsonMode: true,
      systemPrompt: SUMMARY_SYSTEM_PROMPT,
      userPrompt: `Summarize this completed innings in English using ONLY these verified facts:\n${JSON.stringify({
        innings: facts.innings,
        battingTeam: facts.battingTeam,
        score: facts.score,
        topScorer: facts.topScorer,
        bestBowler: facts.bestBowler,
        biggestOver: facts.biggestOver,
      })}`,
    });

    if (result?.ok && typeof result.text === 'string') {
      const parsed = summaryResponseSchema.safeParse(parseJsonSafe(result.text));
      if (parsed.success) {
        const allowed = buildAllowedNumbersForSummary(facts);
        const context = buildSummaryContext(facts);

        // Per-line validation: reject ONLY failing lines while keeping passing siblings.
        const candidateHeadline = normalizeLine(parsed.data.headline);
        if (isValidSummaryLine(candidateHeadline, allowed, context, MAX_HEADLINE_LEN)) {
          headline = candidateHeadline;
          anyAiLineAccepted = true;
        } else {
          logger?.warn?.('[summary] AI headline failed validation; keeping template headline');
        }

        highlights = parsed.data.highlights.map((rawLine, idx) => {
          const clean = normalizeLine(rawLine);
          if (isValidSummaryLine(clean, allowed, context, MAX_HIGHLIGHT_LEN)) {
            anyAiLineAccepted = true;
            return clean;
          }
          logger?.warn?.(`[summary] AI highlight ${idx + 1} failed validation; keeping template line`);
          return template.highlights[idx];
        });
      }
    }
  } catch (err) {
    logger?.warn?.(`[summary] fallback to template (${err?.message || 'error'})`);
  }

  const score = facts.score ?? { runs: 0, wickets: 0, overs: '0.0', runRate: 0 };
  const summary = {
    cycle: facts.cycle,
    innings: facts.innings,
    battingTeam: facts.battingTeam,
    total: `${score.runs}/${score.wickets}`,
    overs: score.overs,
    runRate: score.runRate,
    score,
    headline,
    highlights,
    facts: {
      topScorer: facts.topScorer,
      bestBowler: facts.bestBowler,
      biggestOver: facts.biggestOver,
    },
    source: anyAiLineAccepted ? 'ai' : 'template',
    createdAt: new Date().toISOString(),
  };

  // Save FIRST so GET /api/matches reflects the summary immediately on reload.
  await saveSummary({ matchId, summary });

  try {
    onSummary({
      matchId,
      payload: {
        type: 'innings_summary',
        summary,
      },
    });
  } catch (err) {
    logger?.warn?.(`[summary] broadcast failed: ${err?.message || 'unknown error'}`);
  }

  return summary;
}
