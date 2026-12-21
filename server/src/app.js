import express from 'express';
import helmet from 'helmet';
import { createAskRouter } from './routes/ask.js';
import { createAuthRouter } from './routes/auth.js';
import { createChatRouter } from './routes/chat.js';
import { createLiveScoresRouter } from './routes/liveScores.js';
import { createMatchesRouter } from './routes/matches.js';
import { createPredictionsRouter } from './routes/predictions.js';
import { createSimulateRouter } from './routes/simulate.js';
import { createRequireAuth } from './middleware/auth.js';
import { errorHandler, notFoundHandler } from './middleware/errors.js';

export function createApp({
  jwtSecret,
  loginRateLimiter,
  simulator = null,
  hub = null,
  chatRateLimitStore,
  askRateLimitStore,
  aiGateway = null,
  liveScoresOptions,
} = {}) {
  const app = express();
  const requireAuth = createRequireAuth({ jwtSecret });

  app.locals.simulator = simulator;
  app.locals.hub = hub;
  app.locals.chatRateLimitStore = chatRateLimitStore ?? null;
  app.locals.askRateLimitStore = askRateLimitStore ?? null;
  app.locals.aiGateway = aiGateway;

  app.disable('x-powered-by');
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          ...helmet.contentSecurityPolicy.getDefaultDirectives(),
          'connect-src': ["'self'", 'ws:', 'wss:'],
          'upgrade-insecure-requests': null,
        },
      },
    })
  );

  app.set('trust proxy', 1);
  app.use(express.json({ limit: '16kb' }));

  app.get('/api/health', (req, res) => {
    res.json({ status: 'ok' });
  });

  app.use('/api/live-scores', createLiveScoresRouter(liveScoresOptions));
  app.use('/api/auth', createAuthRouter({ jwtSecret, loginRateLimiter, requireAuth }));
  app.use('/api/matches', createMatchesRouter());
  app.use('/api/matches', createAskRouter({ requireAuth, askRateLimitStore, aiGateway }));
  app.use('/api/matches', createChatRouter({ requireAuth, chatRateLimitStore, aiGateway }));
  app.use('/api/matches', createPredictionsRouter({ requireAuth }));
  app.use('/api/matches', createSimulateRouter({ requireAuth }));

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}

const app = createApp();
export default app;
