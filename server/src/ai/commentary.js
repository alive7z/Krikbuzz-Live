import { z } from 'zod';
import defaultGateway, { parseJsonSafe } from './gateway.js';
import {
  buildAllowedNumbersForBall,
  buildBallValidationContext,
  hasInvalidNumber,
} from './numberCheck.js';

const MAX_COMMENTARY_LENGTH = 160;

const commentaryResponseSchema = z.object({
  lines: z.array(
    z.object({
      seq: z.number().int(),
      en: z.string().optional(),
      commentary: z.string().optional(),
      hi: z.string().optional(),
    })
  ),
});

const COMMENTARY_SYSTEM_PROMPT = [
  'You are a crisp T20 cricket broadcast commentator.',
  'Given 6 verified ball snapshots, write BOTH 1 punchy English line ("en") AND 1 natural Romanized Hinglish line ("hi") per ball (max 140 chars each).',
  'ONLY use numbers, scores, overs, and facts present in each ball snapshot.',
  'NEVER invent stats, records, distances, speeds, streaks, or milestones (no fifty/century/shatak/ardhshatak/hat-trick unless explicitly shown).',
  'Do NOT include HTML tags or change any seq number.',
  'Reply ONLY with strict JSON: {"lines":[{"seq":123,"en":"...","hi":"..."}]}.',
].join(' ');

function snapshotBall(ball) {
  return {
    matchId: ball.matchId,
    seq: ball.seq,
    kind: ball.kind === 'snapshot' ? 'snapshot' : 'ball',
    innings: ball.innings,
    over: ball.over,
    ball: ball.ball,
    batter: ball.batter,
    bowler: ball.bowler,
    runs: ball.runs,
    batRuns: ball.batRuns,
    extraRuns: ball.extraRuns ?? 0,
    extraType: ball.extraType ?? null,
    legal: Boolean(ball.legal),
    wicket: ball.wicket ? { kind: ball.wicket.kind, playerOut: ball.wicket.playerOut } : null,
    score: ball.score
      ? {
          runs: ball.score.runs,
          wickets: ball.score.wickets,
          overs: ball.score.overs,
          runRate: ball.score.runRate,
        }
      : null,
    commentary: ball.commentary,
  };
}

function buildCommentaryUserPrompt(balls) {
  const facts = balls.map((b) => ({
    seq: b.seq,
    over: b.over,
    ball: b.ball,
    batter: b.batter,
    bowler: b.bowler,
    runs: b.runs,
    batRuns: b.batRuns,
    extraType: b.extraType,
    wicket: b.wicket,
    score: b.score,
    template: b.commentary,
  }));

  return `Rewrite commentary for these ${balls.length} deliveries:\n${JSON.stringify({ balls: facts })}`;
}

function normalizeCommentaryLine(rawLine) {
  return String(rawLine ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_COMMENTARY_LENGTH)
    .trim();
}

export function createCommentaryBatcher({
  gateway = defaultGateway,
  getClientCount = () => 0,
  onCommentary = () => {},
  updateBallCommentary = async () => {},
  batchSize = 6,
  maxPendingBatches = 2,
  timeoutMs = 8000,
  logger = console,
} = {}) {
  const buffers = new Map(); // matchId -> Array<ballSnapshot>
  const pendingQueue = []; // Array<{ matchId, balls }>
  const seenSeqsByMatch = new Map(); // matchId -> Set<number> (bounded to prevent memory leak)
  const MAX_SEEN_SEQS = 240;
  let activeDrain = null;

  function markSeqSeen(matchId, seq) {
    let seen = seenSeqsByMatch.get(matchId);
    if (!seen) {
      seen = new Set();
      seenSeqsByMatch.set(matchId, seen);
    }
    if (seen.has(seq)) return false;
    seen.add(seq);
    if (seen.size > MAX_SEEN_SEQS) {
      const oldest = seen.values().next().value;
      if (oldest !== undefined) seen.delete(oldest);
    }
    return true;
  }

  function safeClientCount(matchId) {
    try {
      const count = getClientCount(matchId);
      return Number.isFinite(count) ? count : 0;
    } catch {
      return 0;
    }
  }

  async function processBatch(batch) {
    const { matchId, balls } = batch;

    // Re-check viewer count right before spending AI quota.
    if (safeClientCount(matchId) <= 0) {
      return;
    }

    const result = await gateway.callAI({
      feature: 'commentary',
      systemPrompt: COMMENTARY_SYSTEM_PROMPT,
      userPrompt: buildCommentaryUserPrompt(balls),
      timeoutMs,
      jsonMode: true,
      temperature: 0.4,
    });

    if (!result?.ok || typeof result.text !== 'string') {
      logger?.warn?.(`[commentary] skipped batch (${result?.reason || 'ai_unavailable'})`);
      return;
    }

    const rawJson = parseJsonSafe(result.text);
    const parsed = commentaryResponseSchema.safeParse(rawJson);
    if (!parsed.success) {
      logger?.warn?.('[commentary] skipped batch (invalid_ai_json)');
      return;
    }

    const bySeq = new Map(balls.map((b) => [b.seq, b]));
    const handledSeqs = new Set();

    for (const item of parsed.data.lines) {
      const ball = bySeq.get(item.seq);
      if (!ball || handledSeqs.has(item.seq)) {
        continue; // Ignore unknown, invented, or duplicate seq values.
      }
      handledSeqs.add(item.seq);

      const allowed = buildAllowedNumbersForBall(ball);
      if (ball.kind === 'snapshot' && typeof ball.commentary === 'string') {
        const verifiedTokens = ball.commentary.match(/\d+(?:\.\d+)?/g) ?? [];
        for (const tok of verifiedTokens) {
          allowed.add(String(Number(tok)));
        }
      }
      const context = buildBallValidationContext(ball);

      // Validate English and Hinglish INDEPENDENTLY; only persist/broadcast passing field(s).
      const rawEn = item.en ?? item.commentary;
      const fields = {};

      if (typeof rawEn === 'string') {
        const cleanEn = normalizeCommentaryLine(rawEn);
        if (cleanEn && !hasInvalidNumber(cleanEn, allowed, context)) {
          fields.commentary = cleanEn;
        }
      }

      if (typeof item.hi === 'string') {
        const cleanHi = normalizeCommentaryLine(item.hi);
        if (cleanHi && !hasInvalidNumber(cleanHi, allowed, context, { hinglish: true })) {
          fields.commentaryHinglish = cleanHi;
        }
      }

      if (Object.keys(fields).length === 0) {
        continue; // Keep instant template lines untouched when neither language passes.
      }

      try {
        // SAVE FIRST so WS replay and REST reads match live broadcasts.
        await updateBallCommentary({
          matchId: ball.matchId,
          seq: ball.seq,
          ...fields,
        });

        onCommentary({
          matchId: ball.matchId,
          payload: {
            type: 'commentary',
            seq: ball.seq,
            ...fields,
          },
        });
      } catch (err) {
        logger?.warn?.(
          `[commentary] update/broadcast failed for seq ${ball.seq}: ${err?.message || 'unknown error'}`
        );
      }
    }
  }

  function startDrain() {
    if (activeDrain) return activeDrain;

    activeDrain = (async () => {
      while (pendingQueue.length > 0) {
        const batch = pendingQueue.shift();
        try {
          await processBatch(batch);
        } catch (err) {
          logger?.warn?.(
            `[commentary] batch drain failed: ${err?.message || 'unknown error'}`
          );
        }
      }
    })().finally(() => {
      activeDrain = null;
    });

    return activeDrain;
  }

  function enqueue(ball) {
    try {
      if (!ball || typeof ball !== 'object' || !ball.matchId || typeof ball.seq !== 'number') {
        return;
      }

      const { matchId } = ball;
      if (safeClientCount(matchId) <= 0) {
        buffers.delete(matchId);
        return;
      }

      // Generate AI commentary strictly ONCE per (matchId, seq).
      if (!markSeqSeen(matchId, ball.seq)) {
        return;
      }

      let buffer = buffers.get(matchId);
      if (!buffer) {
        buffer = [];
        buffers.set(matchId, buffer);
      }

      buffer.push(snapshotBall(ball));

      const flushThreshold = ball.kind === 'snapshot' ? 1 : batchSize;
      if (buffer.length >= flushThreshold) {
        const balls = buffer.splice(0, buffer.length);
        buffers.delete(matchId);

        // Drop oldest pending batch so stale commentary never piles up behind slow AI.
        while (pendingQueue.length >= maxPendingBatches) {
          pendingQueue.shift();
        }
        pendingQueue.push({ matchId, balls });
        startDrain();
      }
    } catch (err) {
      logger?.warn?.(`[commentary] enqueue failed: ${err?.message || 'unknown error'}`);
    }
  }

  function flushWait() {
    return activeDrain ?? Promise.resolve();
  }

  function clear() {
    buffers.clear();
    pendingQueue.length = 0;
    seenSeqsByMatch.clear();
  }

  return {
    enqueue,
    flushWait,
    clear,
  };
}
