import { Ball, toPublicBallMessage } from '../models/Ball.js';
import { Match } from '../models/Match.js';
import {
  getLeaderboard,
  scoreOverPredictions,
  voidUnstartedOvers,
} from '../models/Prediction.js';
import {
  applyBall,
  createInitialMatchState,
  eventFromBall,
  generateNextBallEvent,
} from '../domain/applyBall.js';

const DEFAULT_MAX_BALL_GAP_WARN_MS = 3000;

export function createSimulator({
  matchId = 'demo',
  intervalMs = 2500,
  intervalMinMs = null,
  intervalMaxMs = null,
  onBall = () => {},
  onCycle = () => {},
  onEvent = () => {},
  onInningsEnd = null,
  onDuplicateKey = null,
  rng = Math.random,
  now = Date.now,
  setTimeoutFn = setTimeout,
  clearTimeoutFn = clearTimeout,
} = {}) {
  const hasRange =
    Number.isFinite(intervalMinMs) &&
    Number.isFinite(intervalMaxMs) &&
    intervalMinMs >= 0 &&
    intervalMaxMs >= intervalMinMs;
  const minDelayMs = hasRange ? Math.floor(intervalMinMs) : Math.max(0, Number(intervalMs) || 2500);
  const maxDelayMs = hasRange ? Math.floor(intervalMaxMs) : minDelayMs;
  const maxGapWarnMs = Math.max(DEFAULT_MAX_BALL_GAP_WARN_MS, maxDelayMs + 500);

  function pickNextIntervalMs() {
    if (minDelayMs === maxDelayMs) return minDelayMs;
    return minDelayMs + Math.floor(rng() * (maxDelayMs - minDelayMs + 1));
  }
  let state = null;
  let lastSeq = 0;
  let lastBallTs = null;
  let lockedOver = null;
  let lockedAt = null;
  let overLocks = {};
  let needsResync = false;
  let running = false;
  let stopped = false;
  let timer = null;

  function emitEvent(payload) {
    try {
      onEvent({ matchId, payload });
    } catch (err) {
      console.error('onEvent callback failed:', err);
    }
  }

  // Single-writer promise queue: serializes timer ticks, manual bowls, and init
  let queue = Promise.resolve();

  function enqueue(task) {
    const run = queue.then(task, task);
    queue = run.catch(() => {});
    return run;
  }

  // Separate ordered queue for end-of-over scoring & leaderboard aggregation
  // so slow DB aggregations never delay live ball delivery.
  let scoringQueue = Promise.resolve();

  function enqueueScoring(task) {
    const run = scoringQueue.then(task, task);
    scoringQueue = run.catch(() => {});
    return run;
  }

  function flushScoring() {
    return scoringQueue.catch(() => {});
  }

  async function initInternal() {
    const match = await Match.findById(matchId).lean();
    if (!match) {
      throw new Error(
        `Match "${matchId}" not found. Run "npm run seed:match" first.`
      );
    }

    const cycle = match.cycle ?? 1;
    let rebuiltState = createInitialMatchState(match, cycle);

    const cycleBalls = await Ball.find({ matchId, cycle })
      .sort({ seq: 1 })
      .lean();

    for (const doc of cycleBalls) {
      const event = eventFromBall(doc);
      const { nextState } = applyBall(rebuiltState, event, {
        seq: doc.seq,
        ts: doc.ts,
      });
      rebuiltState = nextState;
    }

    const highestBall = await Ball.findOne({ matchId })
      .sort({ seq: -1 })
      .select({ seq: 1 })
      .lean();

    state = rebuiltState;
    lastSeq = Math.max(match.lastSeq || 0, highestBall?.seq || 0);

    // Restore lock metadata cleanly (reset if replay rolled past stored cycle/innings)
    const rawLocks =
      match.overLocks && typeof match.overLocks === 'object' ? { ...match.overLocks } : {};
    if (rebuiltState.cycle > cycle) {
      overLocks = {};
      lockedOver = null;
      lockedAt = null;
    } else if (match.state?.innings && rebuiltState.innings !== match.state.innings) {
      overLocks = rawLocks;
      lockedOver = null;
      lockedAt = null;
    } else {
      overLocks = rawLocks;
      lockedOver = match.lockedOver ?? null;
      lockedAt = match.lockedAt ? new Date(match.lockedAt) : null;
    }

    needsResync = false;

    return { state, lastSeq, lockedOver, lockedAt, overLocks };
  }

  async function init() {
    return enqueue(initInternal);
  }

  async function bowlOnceInternal(overrideEvent) {
    if (needsResync || !state) {
      await initInternal();
    }

    // Lock the current over BEFORE its first ball (preserving any existing timestamp)
    const currentOver = Math.floor(state.legalBalls / 6) + 1;
    const lockKey = `${state.innings}_${currentOver}`;
    const hasExistingLock = typeof overLocks[lockKey] === 'number';

    if (lockedOver !== currentOver || !hasExistingLock) {
      const lockTs = hasExistingLock ? overLocks[lockKey] : now();
      const lockAt = new Date(lockTs);
      const nextOverLocks = hasExistingLock
        ? overLocks
        : { ...overLocks, [lockKey]: lockTs };

      await Match.updateOne(
        { _id: matchId },
        {
          $set: {
            lockedOver: currentOver,
            lockedAt: lockAt,
            overLocks: nextOverLocks,
          },
        }
      );

      lockedOver = currentOver;
      lockedAt = lockAt;
      overLocks = nextOverLocks;

      emitEvent({
        type: 'over_lock',
        cycle: state.cycle,
        innings: state.innings,
        lockedOver: currentOver,
        nextPredictOver: currentOver < 20 ? currentOver + 1 : null,
        lockedAt: lockAt.toISOString(),
      });
    }

    const seq = lastSeq + 1;
    const ts = now();
    const createdAt = new Date(ts);
    const event = overrideEvent ?? generateNextBallEvent(state, rng);

    const { nextState, ballDoc, meta } = applyBall(state, event, { seq, ts });

    // Capture lock timestamp BEFORE any innings/cycle reset
    const currentLockMs = overLocks[`${ballDoc.innings}_${ballDoc.over}`] ?? null;

    // Save the ball first. On E11000, step down only in cluster mode (when onDuplicateKey is set);
    // in single-instance mode, mark needsResync so the next tick resumes from the latest DB seq.
    let createdBall;
    try {
      createdBall = await Ball.create({
        ...ballDoc,
        matchId,
        createdAt,
      });
    } catch (err) {
      if (err?.code === 11000) {
        needsResync = true;
        if (onDuplicateKey) {
          running = false;
          if (timer) {
            clearTimeoutFn(timer);
            timer = null;
          }
          try {
            onDuplicateKey(err);
          } catch {
            // Non-fatal callback error.
          }
        }
      }
      throw err;
    }

    const matchSet = {
      lastSeq: seq,
      cycle: nextState.cycle,
      state: nextState,
    };
    if (meta.inningsEnded) {
      matchSet.lockedOver = null;
      matchSet.lockedAt = null;
    }
    if (meta.cycleEnded) {
      matchSet.overLocks = {};
    }

    // Then update the match snapshot with atomic $set.
    try {
      await Match.updateOne({ _id: matchId }, { $set: matchSet });
    } catch (err) {
      // Partial write occurred: force resync on next bowl, do NOT broadcast or mutate state
      needsResync = true;
      throw err;
    }

    // Only after both DB writes succeed: update memory and broadcast
    state = nextState;
    lastSeq = seq;
    if (meta.inningsEnded) {
      lockedOver = null;
      lockedAt = null;
    }
    if (meta.cycleEnded) {
      overLocks = {};
    }

    if (meta.cycleEnded) {
      try {
        onCycle(nextState.cycle);
      } catch (err) {
        console.error('onCycle callback failed:', err);
      }
    }

    // Keep matchId on the broadcast object so hub.fanOut can route by room
    const plainBall = {
      matchId,
      ...toPublicBallMessage(createdBall),
    };

    if (lastBallTs !== null) {
      const gapMs = ts - lastBallTs;
      if (gapMs > maxGapWarnMs) {
        console.warn(
          `[simulator] ball gap ${gapMs}ms exceeded ${maxGapWarnMs}ms (seq=${seq})`
        );
      }
    }
    lastBallTs = ts;

    try {
      onBall(plainBall);
    } catch (err) {
      console.error('onBall callback failed:', err);
    }

    // Queue end-of-over scoring & leaderboard separately so they NEVER hold up a ball.
    if (meta.overCompleted || meta.inningsEnded) {
      const scoreJob = {
        cycle: ballDoc.cycle,
        innings: ballDoc.innings,
        over: ballDoc.over,
        inningsEnded: meta.inningsEnded,
        lockedAtMs: currentLockMs,
      };
      enqueueScoring(async () => {
        try {
          const result = await scoreOverPredictions({
            matchId,
            cycle: scoreJob.cycle,
            innings: scoreJob.innings,
            over: scoreJob.over,
            lockedAtMs: scoreJob.lockedAtMs,
          });

          if (scoreJob.inningsEnded) {
            await voidUnstartedOvers({
              matchId,
              cycle: scoreJob.cycle,
              innings: scoreJob.innings,
              afterOver: scoreJob.over,
            });
          }

          emitEvent({
            type: 'over_complete',
            cycle: scoreJob.cycle,
            innings: scoreJob.innings,
            over: scoreJob.over,
            actualRuns: result.actualRuns,
            actualBucket: result.actualBucket,
          });

          const leaderboard = await getLeaderboard(matchId, 50);
          emitEvent({
            type: 'leaderboard',
            leaderboard,
          });

          if (scoreJob.inningsEnded && typeof onInningsEnd === 'function') {
            await onInningsEnd({
              matchId,
              cycle: scoreJob.cycle,
              innings: scoreJob.innings,
            });
          }
        } catch (err) {
          console.error('Prediction scoring error:', err?.message || err);
        }
      });
    }

    return toPublicBallMessage(createdBall);
  }

  function bowlOnce(overrideEvent) {
    return enqueue(() => bowlOnceInternal(overrideEvent));
  }

  function scheduleNext(delayMs = pickNextIntervalMs()) {
    if (stopped || !running) return;
    timer = setTimeoutFn(async () => {
      timer = null;
      if (stopped || !running) return;

      const startedAt = now();
      try {
        await bowlOnce();
      } catch (err) {
        console.error('Simulator bowl error:', err?.message || err);
      }

      // Time the next ball from when the current one STARTED (never overlapping).
      const elapsed = now() - startedAt;
      const delay = Math.max(0, pickNextIntervalMs() - elapsed);
      scheduleNext(delay);
    }, delayMs);
  }

  function start() {
    if (running) return;
    stopped = false;
    running = true;
    scheduleNext(pickNextIntervalMs());
  }

  async function stop() {
    stopped = true;
    running = false;
    if (timer) {
      clearTimeoutFn(timer);
      timer = null;
    }
    await queue.catch(() => {});
    await scoringQueue.catch(() => {});
  }

  function getSnapshot() {
    return {
      state,
      lastSeq,
      lockedOver,
      lockedAt,
      overLocks: { ...overLocks },
      needsResync,
      running,
      ballIntervalRangeMs: { minMs: minDelayMs, maxMs: maxDelayMs },
    };
  }

  return {
    matchId,
    intervalMinMs: minDelayMs,
    intervalMaxMs: maxDelayMs,
    init,
    bowlOnce,
    flushScoring,
    start,
    stop,
    getSnapshot,
  };
}
