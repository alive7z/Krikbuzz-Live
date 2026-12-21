import crypto from 'node:crypto';

const DEFAULT_WINDOW_MS = 15 * 60 * 1000; // 15 minutes
const DEFAULT_MAX_ATTEMPTS = 10;

// Atomic Lua sliding-window rate limiter for multi-instance Redis deployments.
// Uses a unique member per call so two requests in the same millisecond never collide.
export const SLIDING_WINDOW_LUA = `
local key = KEYS[1]
local now = tonumber(ARGV[1])
local windowMs = tonumber(ARGV[2])
local limit = tonumber(ARGV[3])
local member = ARGV[4]
local cutoff = now - windowMs
redis.call("ZREMRANGEBYSCORE", key, "-inf", cutoff)
local count = redis.call("ZCARD", key)
if count >= limit then
  local oldest = redis.call("ZRANGE", key, 0, 0, "WITHSCORES")
  local oldestTs = tonumber(oldest[2]) or now
  local retryAfterMs = math.max(1, oldestTs + windowMs - now)
  return { 0, 0, retryAfterMs }
end
redis.call("ZADD", key, now, member)
redis.call("PEXPIRE", key, windowMs + 1000)
return { 1, limit - count - 1, 0 }
`;

export function createRedisSlidingWindowStore(
  redisClient,
  { prefix = 'kb:rl:', now: defaultNow = () => Date.now() } = {}
) {
  async function check(key, { limit, windowMs, now = defaultNow() }) {
    const redisKey = `${prefix}${key}`;
    const member = `${now}-${crypto.randomUUID()}`;
    const result = await redisClient.eval(
      SLIDING_WINDOW_LUA,
      1,
      redisKey,
      String(now),
      String(windowMs),
      String(limit),
      member
    );
    const allowed = Number(result?.[0]) === 1;
    const remaining = Math.max(0, Number(result?.[1]) || 0);
    const retryAfterMs = Math.max(0, Number(result?.[2]) || 0);
    return { allowed, remaining, retryAfterMs };
  }

  return { check };
}

export function createLoginRateLimiter({
  windowMs = DEFAULT_WINDOW_MS,
  maxAttempts = DEFAULT_MAX_ATTEMPTS,
  now = () => Date.now(),
} = {}) {
  // Maps `${ip}:${email}` -> array of timestamps (ms) for failed attempts
  const failedAttempts = new Map();

  function buildKey(ip, email) {
    return `${ip || 'unknown'}:${String(email || '').trim().toLowerCase()}`;
  }

  function prune(key, currentTime) {
    const cutoff = currentTime - windowMs;
    const recent = (failedAttempts.get(key) || []).filter((ts) => ts > cutoff);
    if (recent.length > 0) {
      failedAttempts.set(key, recent);
    } else {
      failedAttempts.delete(key);
    }
    return recent;
  }

  function isBlocked(ip, email) {
    const currentTime = now();
    const key = buildKey(ip, email);
    const recent = prune(key, currentTime);
    return recent.length >= maxAttempts;
  }

  function recordFailure(ip, email) {
    const currentTime = now();
    const key = buildKey(ip, email);
    const recent = prune(key, currentTime);
    recent.push(currentTime);
    failedAttempts.set(key, recent);
  }

  function reset() {
    failedAttempts.clear();
  }

  return { isBlocked, recordFailure, reset };
}

// Pluggable in-memory sliding-window store.
// Exposes async check(key, { limit, windowMs, now }) so a Redis sorted-set store
// can replace it later without changing any route or middleware code.
export function createSlidingWindowStore({
  maxKeys = 10_000,
  sweepIntervalMs = 60_000,
  now: defaultNow = () => Date.now(),
} = {}) {
  // Maps key -> { timestamps: number[], windowMs: number }
  const buckets = new Map();

  function sweep(currentTime = defaultNow()) {
    for (const [key, entry] of buckets) {
      const cutoff = currentTime - entry.windowMs;
      const kept = entry.timestamps.filter((ts) => ts > cutoff);
      if (kept.length > 0) {
        entry.timestamps = kept;
      } else {
        buckets.delete(key);
      }
    }
  }

  const timer = setInterval(() => sweep(), sweepIntervalMs);
  timer.unref?.();

  async function check(key, { limit, windowMs, now = defaultNow() }) {
    const cutoff = now - windowMs;
    const existing = buckets.get(key);
    const recent = existing ? existing.timestamps.filter((ts) => ts > cutoff) : [];

    if (recent.length >= limit) {
      // Do NOT record blocked requests, otherwise callers can lock themselves out forever.
      buckets.set(key, { timestamps: recent, windowMs });
      const oldest = recent[0];
      const retryAfterMs = Math.max(1, oldest + windowMs - now);
      return {
        allowed: false,
        remaining: 0,
        retryAfterMs,
      };
    }

    if (!buckets.has(key) && buckets.size >= maxKeys) {
      sweep(now);
      if (buckets.size >= maxKeys) {
        const oldestKey = buckets.keys().next().value;
        if (oldestKey !== undefined) {
          buckets.delete(oldestKey);
        }
      }
    }

    recent.push(now);
    buckets.set(key, { timestamps: recent, windowMs });

    return {
      allowed: true,
      remaining: limit - recent.length,
      retryAfterMs: 0,
    };
  }

  function reset() {
    buckets.clear();
  }

  function destroy() {
    clearInterval(timer);
    buckets.clear();
  }

  return { check, sweep, reset, destroy };
}

export function createRateLimiter({
  store = createSlidingWindowStore(),
  limit,
  windowMs,
  keyFn = (req) => req.user?.id || req.ip || 'anonymous',
  message = 'Too many requests. Please slow down.',
}) {
  return async function rateLimitMiddleware(req, res, next) {
    try {
      const key = String(keyFn(req));
      const result = await store.check(key, { limit, windowMs });
      if (!result.allowed) {
        const retryAfterSec = Math.max(1, Math.ceil(result.retryAfterMs / 1000));
        res.set('Retry-After', String(retryAfterSec));
        return res.status(429).json({ error: message });
      }
      return next();
    } catch (err) {
      return next(err);
    }
  };
}
