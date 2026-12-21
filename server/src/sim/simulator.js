import { Ball, toPublicBallMessage } from '../models/Ball.js';
import { Match } from '../models/Match.js';
import {
  applyBall,
  createInitialMatchState,
  eventFromBall,
  generateNextBallEvent,
} from '../domain/applyBall.js';

export function createSimulator({
  matchId = 'demo',
  intervalMs = 2500,
  onBall = () => {},
  onCycle = () => {},
  rng = Math.random,
} = {}) {
  let state = null;
  let lastSeq = 0;
  let needsResync = false;
  let running = false;
  let stopped = false;
  let timer = null;

  // Single-writer promise queue: serializes timer ticks, manual bowls, and init
  let queue = Promise.resolve();

  function enqueue(task) {
    const run = queue.then(task, task);
    queue = run.catch(() => {});
    return run;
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
    needsResync = false;

    return { state, lastSeq };
  }

  async function init() {
    return enqueue(initInternal);
  }

  async function bowlOnceInternal(overrideEvent) {
    if (needsResync || !state) {
      await initInternal();
    }

    const seq = lastSeq + 1;
    const ts = Date.now();
    const createdAt = new Date(ts);
    const event = overrideEvent ?? generateNextBallEvent(state, rng);

    const { nextState, ballDoc, meta } = applyBall(state, event, { seq, ts });

    // Save first (a): insert Ball document
    const createdBall = await Ball.create({
      ...ballDoc,
      matchId,
      createdAt,
    });

    // Save first (b): atomically update Match snapshot via $set
    try {
      await Match.updateOne(
        { _id: matchId },
        {
          $set: {
            lastSeq: seq,
            cycle: nextState.cycle,
            state: nextState,
          },
        }
      );
    } catch (err) {
      // Partial write occurred: force resync on next bowl, do NOT broadcast or mutate state
      needsResync = true;
      throw err;
    }

    // Only after both DB writes succeed: update memory and broadcast
    state = nextState;
    lastSeq = seq;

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

    try {
      onBall(plainBall);
    } catch (err) {
      console.error('onBall callback failed:', err);
    }

    return toPublicBallMessage(createdBall);
  }

  function bowlOnce(overrideEvent) {
    return enqueue(() => bowlOnceInternal(overrideEvent));
  }

  function scheduleNext() {
    if (stopped || !running) return;
    timer = setTimeout(async () => {
      timer = null;
      if (stopped || !running) return;

      try {
        await bowlOnce();
      } catch (err) {
        console.error('Simulator bowl error:', err?.message || err);
      }

      scheduleNext();
    }, intervalMs);
  }

  function start() {
    if (running) return;
    stopped = false;
    running = true;
    scheduleNext();
  }

  async function stop() {
    stopped = true;
    running = false;
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    await queue.catch(() => {});
  }

  function getSnapshot() {
    return { state, lastSeq, needsResync, running };
  }

  return {
    matchId,
    init,
    bowlOnce,
    start,
    stop,
    getSnapshot,
  };
}
