import crypto from 'node:crypto';
import { Router } from 'express';
import defaultGateway from '../ai/gateway.js';
import { EXTERNAL_CACHE_ID } from '../live/cricketDataSync.js';
import { ExternalCache } from '../models/ExternalCache.js';
import { Match } from '../models/Match.js';

const STATUS_CACHE_TTL_MS = 2_000;

function formatOpaqueInstanceId(rawId) {
  const trimmed = String(rawId ?? '').trim();
  if (!trimmed) return null;
  if (/^[a-zA-Z0-9_-]{1,16}$/.test(trimmed)) {
    return trimmed;
  }
  return crypto.createHash('sha256').update(trimmed).digest('hex').slice(0, 8);
}

export function createStatusRouter({
  env = process.env,
  cacheTtlMs = STATUS_CACHE_TTL_MS,
  clockFn = Date.now,
} = {}) {
  const router = Router();
  let cache = null; // { expiresAt: number, payload: object }

  router.get('/', async (req, res) => {
    const now = clockFn();
    if (cache && now < cache.expiresAt) {
      return res.status(200).json({ ...cache.payload, serverTs: now });
    }

    const activeEnv = req.app.locals.statusEnv ?? env;
    const hub = req.app.locals.hub;
    const leader = req.app.locals.leader;
    const simulator = req.app.locals.simulator;
    const redisClient = req.app.locals.redisClient;
    const gateway = req.app.locals.aiGateway ?? defaultGateway;

    const isCluster = Boolean(String(activeEnv.REDIS_URL ?? '').trim() || req.app.locals.pubsub);
    const instanceId = isCluster
      ? formatOpaqueInstanceId(req.app.locals.instanceId ?? activeEnv.INSTANCE_ID)
      : null;

    const aiEnabled = activeEnv.AI_ENABLED !== 'false';
    const hasGemini = Boolean(String(activeEnv.GEMINI_API_KEY ?? '').trim());
    const hasGroq = Boolean(String(activeEnv.GROQ_API_KEY ?? '').trim());
    const cricketDataEnabled =
      activeEnv.CRICKET_DATA_ENABLED !== 'false' &&
      Boolean(String(activeEnv.CRICKETDATA_API_KEY ?? '').trim());

    let matchDoc = null;
    let cacheDoc = null;
    try {
      [matchDoc, cacheDoc] = await Promise.all([
        Match.findById('demo')
          .select('cycle lastSeq status state.innings state.status')
          .lean(),
        ExternalCache.findById(EXTERNAL_CACHE_ID)
          .select('hitsToday hitsLimit updatedAt')
          .lean(),
      ]);
    } catch {
      // Return partial safe status rather than leaking DB error details.
    }

    const simSnap = simulator?.getSnapshot?.() ?? null;
    const intervalRange = simSnap?.ballIntervalRangeMs ?? null;
    const lastSyncDate = cacheDoc?.updatedAt ? new Date(cacheDoc.updatedAt) : null;
    const lastSyncValid = lastSyncDate && !Number.isNaN(lastSyncDate.getTime());

    const payload = {
      status: 'ok',
      uptimeSec: Math.floor(process.uptime()),
      mode: isCluster ? 'cluster' : 'single',
      instanceId,
      isLeader: leader ? Boolean(leader.isLeader()) : true,
      redisConnected: Boolean(isCluster && redisClient && redisClient.status === 'ready'),
      wsClients: {
        demo: hub?.getClientCount?.('demo') ?? 0,
        total: hub?.getClientCount?.() ?? 0,
        scope: 'instance',
      },
      match: {
        id: matchDoc?._id ?? 'demo',
        cycle: matchDoc?.cycle ?? 1,
        lastSeq: matchDoc?.lastSeq ?? 0,
        innings: matchDoc?.state?.innings ?? 1,
        status: matchDoc?.state?.status ?? matchDoc?.status ?? 'unknown',
        ballIntervalRangeMs: intervalRange,
      },
      ai: {
        enabled: aiEnabled,
        providersConfigured: {
          gemini: hasGemini,
          groq: hasGroq,
        },
        budgets: gateway?.getBudgetStatus?.() ?? { date: null, features: {} },
      },
      cricketData: {
        enabled: cricketDataEnabled,
        hitsToday: cacheDoc ? Number(cacheDoc.hitsToday ?? 0) : null,
        hitsLimit: cacheDoc ? Number(cacheDoc.hitsLimit ?? 100) : null,
        lastSyncAt: lastSyncValid ? lastSyncDate.toISOString() : null,
        cacheAgeSec: lastSyncValid
          ? Math.max(0, Math.floor((now - lastSyncDate.getTime()) / 1000))
          : null,
      },
      serverTs: now,
    };

    cache = { expiresAt: now + cacheTtlMs, payload };
    return res.status(200).json(payload);
  });

  return router;
}
