import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import helmet from 'helmet';
import { createAskRouter } from './routes/ask.js';
import { createAuthRouter } from './routes/auth.js';
import { createChatRouter } from './routes/chat.js';
import { createLiveScoresRouter } from './routes/liveScores.js';
import { createMatchesRouter } from './routes/matches.js';
import { createPredictionsRouter } from './routes/predictions.js';
import { createPushRouter } from './routes/push.js';
import { createReactionsRouter } from './routes/reactions.js';
import { createSimulateRouter } from './routes/simulate.js';
import { createStatusRouter } from './routes/status.js';
import { createTtsRouter } from './routes/tts.js';
import { createRequireAuth } from './middleware/auth.js';
import { errorHandler, notFoundHandler } from './middleware/errors.js';

function parseAllowedOrigins(raw) {
  if (!raw) return new Set();
  return new Set(
    String(raw)
      .split(',')
      .map((s) => s.trim().replace(/\/+$/, ''))
      .filter(Boolean)
  );
}

function createCorsMiddleware(allowedOrigins) {
  return function corsMiddleware(req, res, next) {
    const origin = req.headers.origin;
    if (!origin || allowedOrigins.size === 0) {
      return next();
    }

    const normalized = String(origin).trim().replace(/\/+$/, '');
    if (!allowedOrigins.has(normalized)) {
      if (req.method === 'OPTIONS') {
        return res.status(403).end();
      }
      return next();
    }

    res.setHeader('Access-Control-Allow-Origin', normalized);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
    res.setHeader('Access-Control-Expose-Headers', 'Retry-After');

    if (req.method === 'OPTIONS') {
      return res.status(204).end();
    }

    return next();
  };
}

const DEFAULT_CLIENT_DIST = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../client/dist'
);

export function createApp({
  jwtSecret,
  loginRateLimiter,
  simulator = null,
  cricketDataSync = null,
  hub = null,
  pubsub = null,
  leader = null,
  publishEvent = null,
  redisClient = null,
  instanceId = null,
  statusEnv = null,
  chatRateLimitStore,
  askRateLimitStore,
  reactionRateLimitStore,
  reactionBatcher = null,
  pushService = null,
  pushRateLimitStore,
  ttsOptions,
  aiGateway = null,
  liveScoresOptions,
  useDbLiveScores = false,
  trustProxy = 1,
  clientDistPath = DEFAULT_CLIENT_DIST,
  clientOrigin = process.env.CLIENT_ORIGIN,
} = {}) {
  const app = express();
  const requireAuth = createRequireAuth({ jwtSecret });
  const allowedOrigins = parseAllowedOrigins(clientOrigin);

  app.locals.simulator = simulator;
  app.locals.cricketDataSync = cricketDataSync;
  app.locals.hub = hub;
  app.locals.pubsub = pubsub;
  app.locals.leader = leader;
  app.locals.publishEvent = publishEvent;
  app.locals.redisClient = redisClient;
  app.locals.instanceId = instanceId;
  app.locals.statusEnv = statusEnv;
  app.locals.chatRateLimitStore = chatRateLimitStore ?? null;
  app.locals.askRateLimitStore = askRateLimitStore ?? null;
  app.locals.reactionRateLimitStore = reactionRateLimitStore ?? null;
  app.locals.reactionBatcher = reactionBatcher;
  app.locals.pushService = pushService;
  app.locals.aiGateway = aiGateway;

  app.disable('x-powered-by');
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          ...helmet.contentSecurityPolicy.getDefaultDirectives(),
          'connect-src': ["'self'", 'ws:', 'wss:'],
          'media-src': ["'self'", 'blob:'],
          'worker-src': ["'self'"],
          'manifest-src': ["'self'"],
          'upgrade-insecure-requests': null,
        },
      },
    })
  );

  app.set('trust proxy', trustProxy);
  app.use(createCorsMiddleware(allowedOrigins));
  app.use(express.json({ limit: '16kb' }));

  app.get('/api/health', (req, res) => {
    res.json({ status: 'ok' });
  });
  app.use('/api/status', createStatusRouter());
  app.use('/api/tts', createTtsRouter({ ...(ttsOptions ?? {}), requireAuth }));

  app.use(
    '/api/live-scores',
    createLiveScoresRouter({ ...(liveScoresOptions ?? {}), useDbCache: useDbLiveScores })
  );
  app.use('/api/auth', createAuthRouter({ jwtSecret, loginRateLimiter, requireAuth }));
  app.use(
    '/api/push',
    createPushRouter({ requireAuth, pushService, pushRateLimitStore })
  );
  app.use('/api/matches', createMatchesRouter());
  app.use('/api/matches', createAskRouter({ requireAuth, askRateLimitStore, aiGateway }));
  app.use('/api/matches', createChatRouter({ requireAuth, chatRateLimitStore, aiGateway }));
  app.use('/api/matches', createPredictionsRouter({ requireAuth }));
  app.use(
    '/api/matches',
    createReactionsRouter({ requireAuth, reactionRateLimitStore, reactionBatcher })
  );
  app.use('/api/matches', createSimulateRouter({ requireAuth }));

  // Unmatched /api/* routes always return 404 JSON, never index.html.
  app.use('/api', notFoundHandler);

  const indexHtmlPath = clientDistPath ? path.join(clientDistPath, 'index.html') : null;
  if (indexHtmlPath && fs.existsSync(indexHtmlPath)) {
    app.use(
      express.static(clientDistPath, {
        index: false,
        setHeaders(res, filePath) {
          const base = path.basename(filePath);
          if (
            base === 'sw.js' ||
            base === 'registerSW.js' ||
            /^workbox-.*\.js$/.test(base)
          ) {
            res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
          } else if (base === 'manifest.webmanifest') {
            res.setHeader('Content-Type', 'application/manifest+json');
          }
        },
      })
    );
    app.get('/{*splat}', (req, res, next) => {
      if (
        req.path.startsWith('/api') ||
        req.path.startsWith('/ws') ||
        req.path.startsWith('/assets/')
      ) {
        return next();
      }
      return res.sendFile(indexHtmlPath);
    });
  }

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}

const app = createApp();
export default app;
