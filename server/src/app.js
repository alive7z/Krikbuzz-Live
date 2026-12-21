import express from 'express';
import { createAuthRouter } from './routes/auth.js';
import { errorHandler, notFoundHandler } from './middleware/errors.js';

export function createApp({ jwtSecret, loginRateLimiter } = {}) {
  const app = express();

  app.set('trust proxy', 1);
  app.use(express.json());

  app.get('/api/health', (req, res) => {
    res.json({ status: 'ok' });
  });

  app.use('/api/auth', createAuthRouter({ jwtSecret, loginRateLimiter }));

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}

const app = createApp();
export default app;
