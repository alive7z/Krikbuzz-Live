import crypto from 'node:crypto';

// Atomic Lua scripts: never renew or delete a lock owned by another instance.
export const RENEW_LUA = `
if redis.call("GET", KEYS[1]) == ARGV[1] then
  return redis.call("PEXPIRE", KEYS[1], ARGV[2])
else
  return 0
end
`;

export const RELEASE_LUA = `
if redis.call("GET", KEYS[1]) == ARGV[1] then
  return redis.call("DEL", KEYS[1])
else
  return 0
end
`;

export function createLeaderElection({
  redis,
  lockKey = 'krikbuzz:leader:demo',
  instanceId = crypto.randomUUID(),
  leaseMs = 10_000,
  renewMs = 3_000,
  onAcquire = async () => {},
  onLose = async () => {},
} = {}) {
  let leader = false;
  let stopped = false;
  let busy = false;
  let timer = null;

  async function loseLeadership() {
    if (!leader) return;
    leader = false;
    try {
      await onLose();
    } catch (err) {
      console.warn('[leader] onLose failed:', err?.message || err);
    }
  }

  function handleRedisFailure() {
    if (leader) {
      // Fail-closed: immediately stop leader-only work if Redis drops.
      void loseLeadership();
    }
  }

  if (redis && typeof redis.on === 'function') {
    redis.on('error', handleRedisFailure);
    redis.on('end', handleRedisFailure);
    redis.on('close', handleRedisFailure);
    redis.on('reconnecting', handleRedisFailure);
  }

  async function tick() {
    if (stopped || busy) return;
    busy = true;
    try {
      if (leader) {
        let renewed = 0;
        try {
          renewed = await redis.eval(
            RENEW_LUA,
            1,
            lockKey,
            instanceId,
            String(leaseMs)
          );
        } catch {
          await loseLeadership();
          return;
        }
        if (renewed !== 1) {
          await loseLeadership();
        }
        return;
      }

      let acquired = null;
      try {
        acquired = await redis.set(lockKey, instanceId, 'PX', leaseMs, 'NX');
      } catch {
        return;
      }

      if (acquired === 'OK') {
        leader = true;
        try {
          await onAcquire({
            isLeader: () => leader && !stopped,
          });
          // Re-check leadership after async init in case lock lapsed during init.
          if (!leader || stopped) {
            await loseLeadership();
          }
        } catch (err) {
          console.warn('[leader] onAcquire failed:', err?.message || err);
          await loseLeadership();
        }
      }
    } finally {
      busy = false;
    }
  }

  function start() {
    if (timer) return;
    stopped = false;
    void tick();
    timer = setInterval(() => {
      void tick();
    }, renewMs);
    timer.unref?.();
  }

  async function stepDown() {
    await loseLeadership();
    try {
      await redis.eval(RELEASE_LUA, 1, lockKey, instanceId);
    } catch {
      // Lock will expire naturally via TTL if Redis is unreachable.
    }
  }

  async function stop() {
    stopped = true;
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
    await stepDown();
  }

  return {
    instanceId,
    lockKey,
    isLeader: () => leader && !stopped,
    tick,
    start,
    stepDown,
    stop,
  };
}
