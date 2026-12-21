export const REACTION_KEYS = Object.freeze(['four', 'six', 'wicket', 'fire']);

const REACTION_KEY_SET = new Set(REACTION_KEYS);

function createEmptyCounts() {
  return { four: 0, six: 0, wicket: 0, fire: 0 };
}

export function createReactionBatcher({ flushMs = 500, onFlush = () => {} } = {}) {
  const pending = new Map(); // matchId -> { counts: { four, six, wicket, fire }, total: number }

  function add(matchId, key) {
    if (typeof matchId !== 'string' || matchId.trim() === '') {
      throw new RangeError('matchId must be a non-empty string');
    }
    if (!REACTION_KEY_SET.has(key)) {
      throw new RangeError(`Invalid reaction key: ${String(key)}`);
    }

    let bucket = pending.get(matchId);
    if (!bucket) {
      bucket = { counts: createEmptyCounts(), total: 0 };
      pending.set(matchId, bucket);
    }
    bucket.counts[key] += 1;
    bucket.total += 1;
    return bucket.counts[key];
  }

  function flush() {
    if (pending.size === 0) return;

    const toEmit = [];
    for (const [matchId, bucket] of pending.entries()) {
      // Delete before emitting so pending Map never grows unbounded across idle windows.
      pending.delete(matchId);
      if (bucket.total > 0) {
        toEmit.push([matchId, { ...bucket.counts }]);
      }
    }

    const ts = Date.now();
    for (const [matchId, counts] of toEmit) {
      try {
        onFlush(matchId, {
          type: 'reactions',
          counts,
          windowMs: flushMs,
          ts,
        });
      } catch (err) {
        console.warn('[reactions] flush handler failed:', err?.message || 'unknown error');
      }
    }
  }

  const timer = setInterval(flush, flushMs);
  timer.unref?.();

  function stop() {
    clearInterval(timer);
  }

  function pendingSize() {
    return pending.size;
  }

  return {
    add,
    flush,
    stop,
    pendingSize,
  };
}
