import { z } from 'zod';
import defaultGateway, { parseJsonSafe } from './gateway.js';
import { hasInvalidNumber } from './numberCheck.js';
import { computeMatchStats } from '../domain/stats.js';
import { Ball } from '../models/Ball.js';
import { Match } from '../models/Match.js';

const MAX_HEADLINE_LEN = 120;
const MAX_HIGHLIGHT_LEN = 160;

const summaryResponseSchema = z.object({
  headline: z.string().min(1),
  highlights: z.array(z.string().min(1)).length(3),
});

const SUMMARY_SYSTEM_PROMPT = [
  'You are a concise T20 cricket commentator summarizing a completed innings.',
  'Given ONLY 3 verified highlight facts (top scorer, best bowler, biggest over) plus the innings score, write a short headline and exactly 3 punchy highlight sentences.',
  'ONLY use numbers present in the supplied facts. NEVER invent stats, averages, milestones, streaks, or player names.',
  'Do NOT include HTML tags.',
  'Reply ONLY with strict JSON: {"headline":"...","highlights":["...","...","..."]}.',
].join(' ');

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
      overs: bw.overs,
      economy: bw.economy,
    };
  }

  const candidates = Object.values(stats.bowlers || {}).filter((bw) => bw.legalBalls > 0);
  if (candidates.length === 0) return null;
  candidates.sort((a, b) => a.economy - b.economy || a.runsConceded - b.runsConceded);
  const bw = candidates[0];
  return {
    name: bw.name,
    wickets: bw.wickets,
    runsConceded: bw.runsConceded,
    overs: bw.overs,
    economy: bw.economy,
  };
}

/**
 * Pure helper: extract the 3 highlights from one completed innings' balls.
 */
export function pickInningsHighlights(balls = [], { cycle = 1, innings = 1 } = {}) {
  const inningsBalls = (Array.isArray(balls) ? balls : []).filter(
    (b) => b.innings === innings
  );
  const stats = computeMatchStats(inningsBalls, { state: { innings } }, { innings });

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

  return {
    cycle,
    innings,
    score: stats.score,
    topScorer,
    bestBowler,
    biggestOver,
  };
}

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
  const headline = `${label} innings recap: ${score.runs}/${score.wickets} in ${score.overs} overs.`;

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

function cleanText(raw, maxLen) {
  return String(raw ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen)
    .trim();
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
  gateway = defaultGateway,
  loadInningsBalls = ({ matchId: id, cycle: c, innings: inn }) =>
    Ball.find({ matchId: id, cycle: c, innings: inn }).sort({ seq: 1 }).lean(),
  saveSummary = ({ matchId: id, summary }) =>
    Match.updateOne({ _id: id }, { $set: { lastSummary: summary } }),
  onSummary = () => {},
  timeoutMs = 6000,
  logger = console,
} = {}) {
  const balls = await loadInningsBalls({ matchId, cycle, innings });
  if (!Array.isArray(balls) || balls.length === 0) {
    return null;
  }

  const facts = pickInningsHighlights(balls, { cycle, innings });
  const template = formatTemplateSummary(facts);
  let chosen = template;
  let source = 'template';

  try {
    const result = await gateway.callAI({
      feature: 'summary',
      timeoutMs,
      temperature: 0.3,
      jsonMode: true,
      systemPrompt: SUMMARY_SYSTEM_PROMPT,
      userPrompt: `Summarize this completed innings using ONLY these verified facts:\n${JSON.stringify({
        innings: facts.innings,
        score: facts.score,
        topScorer: facts.topScorer,
        bestBowler: facts.bestBowler,
        biggestOver: facts.biggestOver,
      })}`,
    });

    if (result?.ok && typeof result.text === 'string') {
      const parsed = summaryResponseSchema.safeParse(parseJsonSafe(result.text));
      if (parsed.success) {
        const headline = cleanText(parsed.data.headline, MAX_HEADLINE_LEN);
        const highlights = parsed.data.highlights.map((h) =>
          cleanText(h, MAX_HIGHLIGHT_LEN)
        );
        const allowed = buildAllowedNumbersForSummary(facts);
        const context = buildSummaryContext(facts);

        const allValid =
          !hasInvalidNumber(headline, allowed, context) &&
          highlights.every((line) => !hasInvalidNumber(line, allowed, context));

        if (allValid) {
          chosen = { headline, highlights };
          source = 'ai';
        } else {
          logger?.warn?.('[summary] AI output failed number validation; using template');
        }
      }
    }
  } catch (err) {
    logger?.warn?.(`[summary] fallback to template (${err?.message || 'error'})`);
  }

  const summary = {
    cycle: facts.cycle,
    innings: facts.innings,
    score: facts.score,
    headline: chosen.headline,
    highlights: chosen.highlights,
    facts: {
      topScorer: facts.topScorer,
      bestBowler: facts.bestBowler,
      biggestOver: facts.biggestOver,
    },
    source,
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
