import crypto from 'node:crypto';
import http from 'node:http';
import Redis from 'ioredis';
import mongoose from 'mongoose';
import { createApp } from './app.js';
import { createCommentaryBatcher } from './ai/commentary.js';
import { generateInningsSummary } from './ai/summary.js';
import { loadConfig } from './config.js';
import { computeWinProbability } from './domain/winProbability.js';
import { createCricketDataSync } from './live/cricketDataSync.js';
import { createRedisSlidingWindowStore } from './middleware/rateLimit.js';
import { Ball } from './models/Ball.js';
import { Match } from './models/Match.js';
import { createPushService } from './push/pushService.js';
import { createWsHub } from './realtime/hub.js';
import { createPubSub } from './realtime/pubsub.js';
import { createReactionBatcher } from './realtime/reactions.js';
import { ensureDemoMatch } from './scripts/seedMatch.js';
import { createLeaderElection } from './sim/leader.js';
import { createSimulator } from './sim/simulator.js';

let config;
try {
  config = loadConfig();
} catch (err) {
  console.error(`Startup failed: ${err.message}`);
  process.exit(1);
}

function getBallIntervalRange() {
  const minRaw = process.env.BALL_INTERVAL_MIN_MS;
  const maxRaw = process.env.BALL_INTERVAL_MAX_MS;
  const fixedRaw = process.env.BALL_INTERVAL_MS;

  const hasMin = minRaw !== undefined && String(minRaw).trim() !== '';
  const hasMax = maxRaw !== undefined && String(maxRaw).trim() !== '';
  if (hasMin && hasMax) {
    const min = Number(minRaw);
    const max = Number(maxRaw);
    if (Number.isFinite(min) && Number.isFinite(max) && min > 0 && max >= min) {
      return { intervalMinMs: Math.floor(min), intervalMaxMs: Math.floor(max) };
    }
  }

  if (fixedRaw !== undefined && String(fixedRaw).trim() !== '') {
    const fixed = Number(fixedRaw);
    if (Number.isFinite(fixed) && fixed > 0) {
      return { intervalMinMs: Math.floor(fixed), intervalMaxMs: Math.floor(fixed) };
    }
  }

  // Default 2.0–2.2s simulated live pace (headroom under the 3s rule).
  return { intervalMinMs: 2000, intervalMaxMs: 2200 };
}

function parseTrustProxy(raw) {
  if (raw === undefined || String(raw).trim() === '') return 1;
  const s = String(raw).trim();
  if (s === 'true') return true;
  if (s === 'false') return false;
  const n = Number(s);
  return Number.isInteger(n) && n >= 0 ? n : s;
}

async function start() {
  try {
    await mongoose.connect(config.mongodbUri);
    console.log('Connected to MongoDB');

    const redisUrl = String(process.env.REDIS_URL ?? '').trim();
    const isCluster = Boolean(redisUrl);
    const instanceId = String(process.env.INSTANCE_ID ?? '').trim() || crypto.randomUUID();
    const trustProxy = parseTrustProxy(process.env.TRUST_PROXY);

    let hub = null;
    let simulator = null;
    let cricketDataSync = null;
    let pubsub = null;
    let leader = null;
    let redisClient = null;
    let distributedRateStore = null;

    const hasCricketKey = Boolean(String(process.env.CRICKETDATA_API_KEY ?? '').trim());
    const cricketDataEnabled =
      process.env.CRICKET_DATA_ENABLED !== 'false' && hasCricketKey;
    const simEnabled = process.env.SIMULATOR_ENABLED !== 'false';
    const ballRange = getBallIntervalRange();

    if (simEnabled) {
      const { created, match } = await ensureDemoMatch();
      if (created) {
        console.log(`Seeded missing match "${match._id}" on empty database`);
      }
    }

    // Single fan-out helper: Redis subscriber fans out in cluster mode (no double delivery).
    function publishEvent(matchId, payload) {
      if (pubsub) {
        void pubsub.publishEvent(matchId, payload).catch((err) => {
          console.warn('[pubsub] publishEvent failed:', err?.message || err);
        });
        return;
      }
      hub?.broadcast(matchId, payload);
    }

    function publishBall(ball) {
      if (pubsub) {
        void pubsub.publishBall(ball).catch((err) => {
          console.warn('[pubsub] publishBall failed:', err?.message || err);
        });
        return;
      }
      hub?.fanOut(ball);
    }

    function isLeaderActive() {
      return !leader || leader.isLeader();
    }

    const reactionBatcher = createReactionBatcher({
      flushMs: 500,
      onFlush: publishEvent,
    });
    const pushService = createPushService({ env: process.env });

    const commentaryBatcher = createCommentaryBatcher({
      getClientCount: (matchId) =>
        isCluster ? 1 : hub?.getClientCount(matchId) ?? 0,
      updateBallCommentary: ({ matchId, seq, commentary, commentaryHinglish }) => {
        const partial = {};
        if (typeof commentary === 'string' && commentary) {
          partial.commentary = commentary;
        }
        if (typeof commentaryHinglish === 'string' && commentaryHinglish) {
          partial.commentaryHinglish = commentaryHinglish;
        }
        if (Object.keys(partial).length === 0) return Promise.resolve();
        return Ball.updateOne({ matchId, seq }, { $set: partial });
      },
      onCommentary: ({ matchId, payload }) => publishEvent(matchId, payload),
    });

    if (simEnabled) {
      simulator = createSimulator({
        matchId: 'demo',
        intervalMinMs: ballRange.intervalMinMs,
        intervalMaxMs: ballRange.intervalMaxMs,
        onBall: (ball) => {
          publishBall(ball);
          // Companion win_prob broadcast keeps toPublicBallMessage and simulator onEvent contracts untouched.
          const st = simulator?.getSnapshot?.().state;
          if (st) {
            const winProbability = computeWinProbability({
              format: 't20',
              innings: st.innings,
              runs: st.runs,
              wickets: st.wickets,
              legalBalls: st.legalBalls,
              target: st.target ?? null,
              status: st.status ?? 'live',
              matchEnded: st.status === 'ended',
              homeTeam: st.teams?.home?.shortName || 'HOME',
              awayTeam: st.teams?.away?.shortName || 'AWAY',
              battingSide: st.battingSide,
            });
            if (winProbability) {
              publishEvent(ball.matchId, {
                type: 'win_prob',
                seq: ball.seq,
                winProbability,
              });
            }
          }
          // Leader-only AI commentary & push alerts (prevents 2x quota burn & duplicate sends).
          if (isLeaderActive()) {
            commentaryBatcher.enqueue(ball);
            void pushService.handleBall(ball);
          }
        },
        onCycle: () => {
          if (isLeaderActive()) {
            pushService.resetCycle('demo');
          }
        },
        onEvent: ({ matchId, payload }) => publishEvent(matchId, payload),
        onInningsEnd: ({ matchId, cycle, innings }) => {
          if (!isLeaderActive()) return undefined;
          void pushService.handleInningsEnd({ matchId, cycle, innings });
          return generateInningsSummary({
            matchId,
            cycle,
            innings,
            matchMeta: { teams: simulator?.getSnapshot?.()?.state?.teams ?? null },
            onSummary: ({ matchId: id, payload }) => publishEvent(id, payload),
          });
        },
        onDuplicateKey: isCluster
          ? () => {
              if (leader) {
                console.warn('[simulator] E11000 detected in cluster mode — stepping down cleanly');
                void leader.stepDown();
              }
            }
          : null,
      });
    }

    if (cricketDataEnabled) {
      cricketDataSync = createCricketDataSync({
        matchId: 'demo',
        env: process.env,
        onEvent: ({ matchId, payload }) => publishEvent(matchId, payload),
      });
    }

    if (isCluster) {
      redisClient = new Redis(redisUrl, {
        maxRetriesPerRequest: 3,
        retryStrategy(times) {
          return Math.min(3000, 150 * 2 ** Math.min(times, 5));
        },
      });
      distributedRateStore = createRedisSlidingWindowStore(redisClient);

      pubsub = createPubSub({
        redisUrl,
        instanceId,
        onBall: (ball) => hub?.fanOut(ball),
        onEvent: (matchId, payload) => hub?.broadcast(matchId, payload),
        onSimulateCommand: async (cmd) => {
          if (!leader || !leader.isLeader()) {
            return { handled: false };
          }
          const exists = await Match.exists({ _id: cmd.matchId });
          if (!exists) {
            const err = new Error('Match not found');
            err.status = 404;
            throw err;
          }
          if (!simulator || cmd.matchId !== simulator.matchId) {
            const err = new Error('Simulator not running for this match');
            err.status = 404;
            throw err;
          }
          const ball = await simulator.bowlOnce();
          return { handled: true, status: 201, ball };
        },
      });
      await pubsub.init();

      leader = createLeaderElection({
        redis: redisClient,
        lockKey: 'krikbuzz:leader:demo',
        instanceId,
        leaseMs: 10_000,
        renewMs: 3_000,
        onAcquire: async ({ isLeader }) => {
          console.log(`[leader] Acquired leadership (${instanceId})`);
          if (simulator) {
            await simulator.init();
            // Re-check leadership after async MongoDB init in case lock lapsed.
            if (!isLeader()) {
              console.warn(`[leader] Lock lost during init (${instanceId}); aborting start`);
              return;
            }
            simulator.start();
          }
          if (cricketDataSync) {
            await cricketDataSync.init();
            if (!isLeader()) return;
            cricketDataSync.start();
          }
        },
        onLose: async () => {
          console.log(`[leader] Lost leadership (${instanceId}) — stopping background jobs`);
          if (simulator) {
            await simulator.stop();
          }
          if (cricketDataSync) {
            await cricketDataSync.stop();
          }
          commentaryBatcher.clear();
        },
      });
      console.log(`Cluster mode enabled (INSTANCE_ID=${instanceId})`);
    } else {
      if (simulator) {
        await simulator.init();
      }
      if (cricketDataSync) {
        await cricketDataSync.init();
      }
    }

    const app = createApp({
      jwtSecret: config.jwtSecret,
      simulator,
      cricketDataSync,
      pubsub,
      leader,
      publishEvent,
      redisClient,
      instanceId,
      chatRateLimitStore: distributedRateStore ?? undefined,
      askRateLimitStore: distributedRateStore ?? undefined,
      reactionRateLimitStore: distributedRateStore ?? undefined,
      pushRateLimitStore: distributedRateStore ?? undefined,
      reactionBatcher,
      pushService,
      useDbLiveScores: cricketDataEnabled,
      trustProxy,
    });
    const server = http.createServer(app);
    hub = createWsHub({
      server,
      onReaction: (matchId, type) => {
        if (matchId === 'demo') {
          reactionBatcher.add(matchId, type);
        }
      },
    });
    app.locals.hub = hub;

    if (isCluster) {
      leader.start();
    } else {
      if (simulator) {
        simulator.start();
        const paceLabel =
          ballRange.intervalMinMs === ballRange.intervalMaxMs
            ? `${ballRange.intervalMinMs}ms`
            : `${ballRange.intervalMinMs}-${ballRange.intervalMaxMs}ms`;
        console.log(`Simulator started (interval=${paceLabel})`);
      }
      if (cricketDataSync) {
        cricketDataSync.start();
        console.log(
          `CricketData cache sync started (read-only, poll=${cricketDataSync.pollIntervalMs}ms, maxDailyHits=${cricketDataSync.maxDailyHits})`
        );
      }
    }

    server.listen(config.port, () => {
      console.log(`Server listening on http://localhost:${config.port}`);
    });

    const shutdown = async () => {
      reactionBatcher.stop();
      if (leader) {
        await leader.stop();
      }
      if (cricketDataSync) {
        await cricketDataSync.stop();
      }
      if (simulator) {
        await simulator.stop();
      }
      commentaryBatcher.clear();
      await commentaryBatcher.flushWait();
      if (pubsub) {
        await pubsub.close();
      }
      if (redisClient) {
        await redisClient.quit().catch(() => {});
      }
      await hub.close();
      server.close(() => {
        mongoose.disconnect().finally(() => process.exit(0));
      });
    };

    process.once('SIGINT', shutdown);
    process.once('SIGTERM', shutdown);
  } catch (err) {
    console.error(`Startup failed: ${err.message}`);
    process.exit(1);
  }
}

start();
