import crypto from 'node:crypto';
import Redis from 'ioredis';
import { Ball, toPublicBallMessage } from '../models/Ball.js';

export const CHANNEL_BALL = 'krikbuzz:ball';
export const CHANNEL_EVENT = 'krikbuzz:event';
export const CHANNEL_CMD_SIMULATE = 'krikbuzz:cmd:simulate';
export const MAX_BACKFILL_BALLS = 100;

function defaultCreateRedisClient(redisUrl) {
  return new Redis(redisUrl, {
    maxRetriesPerRequest: 3,
    retryStrategy(times) {
      return Math.min(3000, 150 * 2 ** Math.min(times, 5));
    },
  });
}

export function createPubSub({
  redisUrl,
  instanceId = crypto.randomUUID(),
  createClient = defaultCreateRedisClient,
  onBall = () => {},
  onEvent = () => {},
  onSimulateCommand = null,
  BallModel = Ball,
  commandTimeoutMs = 5_000,
} = {}) {
  const replyChannel = `krikbuzz:cmd:reply:${instanceId}`;
  const pub = createClient(redisUrl);
  const sub = createClient(redisUrl);

  const lastSeenSeq = new Map(); // matchId -> number
  const ballQueues = new Map(); // matchId -> Promise
  const pendingCommands = new Map(); // requestId -> { resolve, reject, timer }

  let closed = false;

  function enqueueBall(matchId, task) {
    const prev = ballQueues.get(matchId) ?? Promise.resolve();
    const next = prev.then(task, task);
    ballQueues.set(matchId, next.catch(() => {}));
    return next;
  }

  async function handleBallMessage(rawBall) {
    if (!rawBall || !rawBall.matchId || typeof rawBall.seq !== 'number') return;
    const matchId = rawBall.matchId;

    await enqueueBall(matchId, async () => {
      if (closed) return;

      // On first ball after boot, set baseline and fan out immediately (no seq=0 flood).
      if (!lastSeenSeq.has(matchId)) {
        lastSeenSeq.set(matchId, rawBall.seq);
        onBall(rawBall);
        return;
      }

      const seen = lastSeenSeq.get(matchId);
      if (rawBall.seq <= seen) {
        return; // stale or duplicate
      }

      if (rawBall.seq > seen + 1) {
        const gap = rawBall.seq - seen - 1;
        if (gap > MAX_BACKFILL_BALLS) {
          console.warn(
            `[pubsub] gap of ${gap} balls on ${matchId} (${seen} -> ${rawBall.seq}); capping backfill at ${MAX_BACKFILL_BALLS}`
          );
        }

        const missing = await BallModel.find({
          matchId,
          seq: { $gt: seen, $lt: rawBall.seq },
        })
          .sort({ seq: 1 })
          .limit(MAX_BACKFILL_BALLS)
          .lean();

        for (const doc of missing) {
          if (doc.seq > (lastSeenSeq.get(matchId) ?? -1)) {
            onBall({ matchId, ...toPublicBallMessage(doc) });
            lastSeenSeq.set(matchId, doc.seq);
          }
        }
      }

      onBall(rawBall);
      lastSeenSeq.set(matchId, rawBall.seq);
    });
  }

  async function handleSimulateCommand(cmd) {
    if (!cmd || !cmd.requestId || !cmd.replyChannel || !onSimulateCommand) return;
    try {
      const result = await onSimulateCommand(cmd);
      if (!result || result.handled === false) return; // follower ignores
      await pub.publish(
        cmd.replyChannel,
        JSON.stringify({
          requestId: cmd.requestId,
          ok: true,
          status: result.status ?? 201,
          ball: result.ball,
        })
      );
    } catch (err) {
      await pub.publish(
        cmd.replyChannel,
        JSON.stringify({
          requestId: cmd.requestId,
          ok: false,
          status: Number(err?.status) || 500,
          error: err?.message || 'Simulate command failed',
        })
      );
    }
  }

  function handleCommandReply(reply) {
    if (!reply || !reply.requestId) return;
    const pending = pendingCommands.get(reply.requestId);
    if (!pending) return;

    if (reply.ok) {
      pending.resolve(reply.ball);
    } else {
      const err = new Error(reply.error || 'Simulate command failed');
      err.status = Number(reply.status) || 500;
      pending.reject(err);
    }
  }

  function processMessage(channel, raw) {
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return Promise.resolve();
    }

    if (channel === CHANNEL_BALL) {
      return handleBallMessage(parsed);
    }
    if (channel === CHANNEL_EVENT) {
      if (parsed?.matchId && parsed?.payload) {
        onEvent(parsed.matchId, parsed.payload);
      }
      return Promise.resolve();
    }
    if (channel === CHANNEL_CMD_SIMULATE) {
      return handleSimulateCommand(parsed);
    }
    if (channel === replyChannel) {
      handleCommandReply(parsed);
      return Promise.resolve();
    }
    return Promise.resolve();
  }

  sub.on?.('message', (channel, raw) => {
    void processMessage(channel, raw);
  });

  async function init() {
    await sub.subscribe(
      CHANNEL_BALL,
      CHANNEL_EVENT,
      CHANNEL_CMD_SIMULATE,
      replyChannel
    );
  }

  async function publishBall(ball) {
    await pub.publish(CHANNEL_BALL, JSON.stringify(ball));
  }

  async function publishEvent(matchId, payload) {
    await pub.publish(CHANNEL_EVENT, JSON.stringify({ matchId, payload }));
  }

  async function sendSimulateCommand(matchId, { timeoutMs = commandTimeoutMs } = {}) {
    const requestId = crypto.randomUUID();
    let timer;
    const promise = new Promise((resolve, reject) => {
      timer = setTimeout(() => {
        const err = new Error('Leader did not respond to simulate command in time');
        err.status = 503;
        reject(err);
      }, timeoutMs);
      timer.unref?.();
      pendingCommands.set(requestId, { resolve, reject, timer });
    });

    try {
      await pub.publish(
        CHANNEL_CMD_SIMULATE,
        JSON.stringify({ requestId, matchId, replyChannel })
      );
      return await promise;
    } finally {
      clearTimeout(timer);
      pendingCommands.delete(requestId);
    }
  }

  async function close() {
    closed = true;
    for (const [, pending] of pendingCommands) {
      clearTimeout(pending.timer);
      const err = new Error('PubSub closed');
      err.status = 503;
      pending.reject(err);
    }
    pendingCommands.clear();
    await Promise.allSettled([pub.quit?.(), sub.quit?.()]);
  }

  return {
    instanceId,
    replyChannel,
    pub,
    sub,
    init,
    publishBall,
    publishEvent,
    sendSimulateCommand,
    processMessage,
    lastSeenSeqFor: (matchId) => lastSeenSeq.get(matchId) ?? null,
    close,
  };
}
