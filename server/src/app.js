import express from 'express';
import { createAuthRouter } from './routes/auth.js';
import { createSimulateRouter } from './routes/simulate.js';
import { createRequireAuth } from './middleware/auth.js';
import { errorHandler, notFoundHandler } from './middleware/errors.js';

export function createApp({ jwtSecret, loginRateLimiter } = {}) {
  const app = express();
  const requireAuth = createRequireAuth({ jwtSecret });

  app.set('trust proxy', 1);
  app.use(express.json());

  app.get('/api/health', (req, res) => {
    res.json({ status: 'ok' });
  });

  app.use('/api/auth', createAuthRouter({ jwtSecret, loginRateLimiter, requireAuth }));
  app.use('/api/matches', createSimulateRouter({ requireAuth }));

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}

const app = createApp();
export default app;
