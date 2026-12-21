const DEFAULT_WINDOW_MS = 15 * 60 * 1000; // 15 minutes
const DEFAULT_MAX_ATTEMPTS = 10;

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
