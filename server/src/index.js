import http from 'node:http';
import mongoose from 'mongoose';
import { createApp } from './app.js';
import { createCommentaryBatcher } from './ai/commentary.js';
import { generateInningsSummary } from './ai/summary.js';
import { loadConfig } from './config.js';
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
    const simEnabled = process.env.SIMULATOR_ENABLED !== 'false';

    const commentaryBatcher = createCommentaryBatcher({
      getClientCount: (matchId) => hub?.getClientCount(matchId) ?? 0,
      updateBallCommentary: ({ matchId, seq, commentary }) =>
        Ball.updateOne({ matchId, seq }, { $set: { commentary } }),
      onCommentary: ({ matchId, payload }) => hub?.broadcast(matchId, payload),
    });

    if (simEnabled) {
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
    }

    const app = createApp({ jwtSecret: config.jwtSecret, simulator });
    const server = http.createServer(app);
    hub = createWsHub({ server });
    app.locals.hub = hub;

    if (simulator) {
      simulator.start();
      console.log(`Simulator started (interval=${getBallIntervalMs()}ms)`);
    }

    server.listen(config.port, () => {
      console.log(`Server listening on http://localhost:${config.port}`);
    });

    const shutdown = async () => {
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
