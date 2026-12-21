import http from 'node:http';
import mongoose from 'mongoose';
import { createApp } from './app.js';
import { createCommentaryBatcher } from './ai/commentary.js';
import { generateInningsSummary } from './ai/summary.js';
import { loadConfig } from './config.js';
import { createCricketDataSync } from './live/cricketDataSync.js';
import { Ball } from './models/Ball.js';
import { createWsHub } from './realtime/hub.js';
import { createSimulator } from './sim/simulator.js';

let config;
try {
  config = loadConfig();
} catch (err) {
  console.error(`Startup failed: ${err.message}`);
  process.exit(1);
}

function getBallIntervalMs() {
  const parsed = Number(process.env.BALL_INTERVAL_MS ?? 2500);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 2500;
}

async function start() {
  try {
    await mongoose.connect(config.mongodbUri);
    console.log('Connected to MongoDB');

    let hub = null;
    let simulator = null;
    let cricketDataSync = null;

    const hasCricketKey = Boolean(String(process.env.CRICKETDATA_API_KEY ?? '').trim());
    const cricketDataEnabled =
      process.env.CRICKET_DATA_ENABLED !== 'false' && hasCricketKey;
    // Never silently fall back to fake simulated balls when real data is enabled or configured.
    const simEnabled =
      !cricketDataEnabled && process.env.SIMULATOR_ENABLED === 'true';

    const commentaryBatcher = createCommentaryBatcher({
      getClientCount: (matchId) => hub?.getClientCount(matchId) ?? 0,
      updateBallCommentary: ({ matchId, seq, commentary }) =>
        Ball.updateOne({ matchId, seq }, { $set: { commentary } }),
      onCommentary: ({ matchId, payload }) => hub?.broadcast(matchId, payload),
    });

    if (cricketDataEnabled) {
      cricketDataSync = createCricketDataSync({
        matchId: 'demo',
        env: process.env,
        onBall: (ball) => {
          hub?.fanOut(ball);
          commentaryBatcher.enqueue(ball);
        },
        onEvent: ({ matchId, payload }) => hub?.broadcast(matchId, payload),
      });
      await cricketDataSync.init();
    } else if (simEnabled) {
      simulator = createSimulator({
        matchId: 'demo',
        intervalMs: getBallIntervalMs(),
        onBall: (ball) => {
          hub?.fanOut(ball);
          commentaryBatcher.enqueue(ball);
        },
        onEvent: ({ matchId, payload }) => hub?.broadcast(matchId, payload),
        onInningsEnd: ({ matchId, cycle, innings }) =>
          generateInningsSummary({
            matchId,
            cycle,
            innings,
            onSummary: ({ matchId: id, payload }) => hub?.broadcast(id, payload),
          }),
      });
      await simulator.init();
    } else {
      console.warn(
        'Neither CRICKETDATA_API_KEY (real feed) nor SIMULATOR_ENABLED=true is active; serving stored DB state only.'
      );
    }

    const app = createApp({
      jwtSecret: config.jwtSecret,
      simulator,
      cricketDataSync,
      useDbLiveScores: cricketDataEnabled,
    });
    const server = http.createServer(app);
    hub = createWsHub({ server });
    app.locals.hub = hub;

    if (cricketDataSync) {
      cricketDataSync.start();
      console.log(
        `CricketData sync started (poll=${cricketDataSync.pollIntervalMs}ms, maxDailyHits=${cricketDataSync.maxDailyHits})`
      );
    } else if (simulator) {
      simulator.start();
      console.log(`Simulator started (interval=${getBallIntervalMs()}ms)`);
    }

    server.listen(config.port, () => {
      console.log(`Server listening on http://localhost:${config.port}`);
    });

    const shutdown = async () => {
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
