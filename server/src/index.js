import http from 'node:http';
import mongoose from 'mongoose';
import { createApp } from './app.js';
import { createCommentaryBatcher } from './ai/commentary.js';
import { generateInningsSummary } from './ai/summary.js';
import { loadConfig } from './config.js';
import { computeWinProbability } from './domain/winProbability.js';
import { createCricketDataSync } from './live/cricketDataSync.js';
import { Ball } from './models/Ball.js';
import { createWsHub } from './realtime/hub.js';
import { createReactionBatcher } from './realtime/reactions.js';
import { createPushService } from './push/pushService.js';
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

  // Default 8–15s simulated live pace (keeps 6-ball AI commentary ~60–90s apart).
  return { intervalMinMs: 8000, intervalMaxMs: 15000 };
}

async function start() {
  try {
    await mongoose.connect(config.mongodbUri);
    console.log('Connected to MongoDB');

    let hub = null;
    let simulator = null;
    let cricketDataSync = null;

    // Single publish helper for live fan-out (ready to swap to Redis "krikbuzz:event" in G1).
    function publishEvent(matchId, payload) {
      hub?.broadcast(matchId, payload);
    }

    const reactionBatcher = createReactionBatcher({
      flushMs: 500,
      onFlush: publishEvent,
    });
    const pushService = createPushService({ env: process.env });

    const hasCricketKey = Boolean(String(process.env.CRICKETDATA_API_KEY ?? '').trim());
    const cricketDataEnabled =
      process.env.CRICKET_DATA_ENABLED !== 'false' && hasCricketKey;
    // Simulated "demo" match is the primary live feed by default, strictly isolated from CricketData.
    const simEnabled = process.env.SIMULATOR_ENABLED !== 'false';
    const ballRange = getBallIntervalRange();

    const commentaryBatcher = createCommentaryBatcher({
      getClientCount: (matchId) => hub?.getClientCount(matchId) ?? 0,
      updateBallCommentary: ({ matchId, seq, commentary }) =>
        Ball.updateOne({ matchId, seq }, { $set: { commentary } }),
      onCommentary: ({ matchId, payload }) => hub?.broadcast(matchId, payload),
    });

    if (simEnabled) {
      simulator = createSimulator({
        matchId: 'demo',
        intervalMinMs: ballRange.intervalMinMs,
        intervalMaxMs: ballRange.intervalMaxMs,
        onBall: (ball) => {
          hub?.fanOut(ball);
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
              hub?.broadcast(ball.matchId, {
                type: 'win_prob',
                seq: ball.seq,
                winProbability,
              });
            }
          }
          commentaryBatcher.enqueue(ball);
          // Fire-and-forget async: push delivery NEVER delays live ball delivery.
          void pushService.handleBall(ball);
        },
        onCycle: () => {
          pushService.resetCycle('demo');
        },
        onEvent: ({ matchId, payload }) => hub?.broadcast(matchId, payload),
        onInningsEnd: ({ matchId, cycle, innings }) => {
          void pushService.handleInningsEnd({ matchId, cycle, innings });
          return generateInningsSummary({
            matchId,
            cycle,
            innings,
            onSummary: ({ matchId: id, payload }) => hub?.broadcast(id, payload),
          });
        },
      });
      await simulator.init();
    }

    if (cricketDataEnabled) {
      cricketDataSync = createCricketDataSync({
        matchId: 'demo',
        env: process.env,
        onEvent: ({ matchId, payload }) => hub?.broadcast(matchId, payload),
      });
      await cricketDataSync.init();
    }

    const app = createApp({
      jwtSecret: config.jwtSecret,
      simulator,
      cricketDataSync,
      reactionBatcher,
      pushService,
      useDbLiveScores: cricketDataEnabled,
    });
    const server = http.createServer(app);
    hub = createWsHub({ server });
    app.locals.hub = hub;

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

    server.listen(config.port, () => {
      console.log(`Server listening on http://localhost:${config.port}`);
    });

    const shutdown = async () => {
      reactionBatcher.stop();
      if (cricketDataSync) {
        await cricketDataSync.stop();
      }
      if (simulator) {
        await simulator.stop();
      }
      commentaryBatcher.clear();
      await commentaryBatcher.flushWait();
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
