import mongoose from 'mongoose';
import { createApp } from './app.js';
import { loadConfig } from './config.js';
import { createSimulator } from './sim/simulator.js';

let config;
try {
  config = loadConfig();
} catch (err) {
  console.error(`Startup failed: ${err.message}`);
  process.exit(1);
}

const app = createApp({ jwtSecret: config.jwtSecret });

function getBallIntervalMs() {
  const parsed = Number(process.env.BALL_INTERVAL_MS ?? 2500);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 2500;
}

async function start() {
  try {
    await mongoose.connect(config.mongodbUri);
    console.log('Connected to MongoDB');

    let simulator = null;
    if (process.env.SIMULATOR_ENABLED !== 'false') {
      simulator = createSimulator({
        matchId: 'demo',
        intervalMs: getBallIntervalMs(),
      });
      await simulator.init();
      app.locals.simulator = simulator;
      simulator.start();
      console.log(`Simulator started (interval=${getBallIntervalMs()}ms)`);
    }

    const server = app.listen(config.port, () => {
      console.log(`Server listening on http://localhost:${config.port}`);
    });

    const shutdown = async () => {
      if (simulator) {
        await simulator.stop();
      }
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
