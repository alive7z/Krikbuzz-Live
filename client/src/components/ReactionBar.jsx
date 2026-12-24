import { useEffect, useRef, useState } from 'react';
import { apiUrl } from '../config.js';

export const REACTION_KEYS = ['four', 'six', 'wicket', 'fire'];

const MAX_ACTIVE_BUBBLES = 15;
const BUBBLE_DURATION_MS = 1450;
const POP_DURATION_MS = 260;

const REACTION_META = [
  {
    key: 'four',
    glyph: '4',
    label: 'Four',
    ariaLabel: 'React with Four',
    surface: 'var(--kb-four-bg)',
    border: 'var(--kb-four-border)',
    color: 'var(--kb-four-text)',
    bubbleBg: 'var(--kb-accent-blue)',
    shadow: '0 6px 16px -10px var(--kb-four-border)',
  },
  {
    key: 'six',
    glyph: '6',
    label: 'Six',
    ariaLabel: 'React with Six',
    surface: 'var(--kb-accent-gradient)',
    isGradient: true,
    border: 'transparent',
    color: 'var(--kb-on-accent)',
    bubbleBg: 'var(--kb-accent-gradient)',
    shadow: 'var(--kb-accent-glow)',
  },
  {
    key: 'wicket',
    glyph: 'W',
    label: 'Wicket',
    ariaLabel: 'React with Wicket',
    surface: 'var(--kb-wicket-tint)',
    border: 'var(--kb-wicket-border)',
    color: 'var(--kb-wicket-red)',
    bubbleBg: 'var(--kb-live-red-dark)',
    shadow: '0 6px 16px -10px var(--kb-wicket-border)',
  },
  {
    key: 'fire',
    glyph: '🔥',
    label: 'Fire',
    ariaLabel: 'React with Fire',
    surface: 'var(--kb-fire-tint)',
    border: 'var(--kb-fire-border)',
    color: 'var(--kb-text)',
    bubbleBg: 'var(--kb-fire-bubble)',
    shadow: '0 6px 16px -10px var(--kb-fire-border)',
  },
];

const META_BY_KEY = Object.fromEntries(REACTION_META.map((m) => [m.key, m]));

function getPrefersReducedMotion() {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export default function ReactionBar({
  token,
  user,
  reactionBurst,
  onOpenAuth,
  onLogout,
}) {
  const [popped, setPopped] = useState({});
  const [bubbles, setBubbles] = useState([]);
  const [showLoginHint, setShowLoginHint] = useState(false);
  const [cooldownSeconds, setCooldownSeconds] = useState(0);
  const [reducedMotion, setReducedMotion] = useState(getPrefersReducedMotion);

  const timersRef = useRef(new Set());
  const bubbleIdRef = useRef(0);
  const lastBurstIdRef = useRef(0);
  const cooldownTimerRef = useRef(null);

  function trackTimeout(fn, ms) {
    const id = setTimeout(() => {
      timersRef.current.delete(id);
      fn();
    }, ms);
    timersRef.current.add(id);
    return id;
  }

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return undefined;
    }
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = (e) => setReducedMotion(e.matches);
    setReducedMotion(mq.matches);
    if (mq.addEventListener) {
      mq.addEventListener('change', onChange);
      return () => mq.removeEventListener('change', onChange);
    }
    mq.addListener?.(onChange);
    return () => mq.removeListener?.(onChange);
  }, []);

  // Clear every animation & cooldown timer cleanly on unmount.
  useEffect(() => {
    const timers = timersRef.current;
    return () => {
      for (const id of timers) {
        clearTimeout(id);
      }
      timers.clear();
      if (cooldownTimerRef.current) {
        clearInterval(cooldownTimerRef.current);
        cooldownTimerRef.current = null;
      }
    };
  }, []);

  function startCooldown(seconds) {
    const secs = Math.max(1, Math.min(30, Number(seconds) || 2));
    setCooldownSeconds(secs);
    if (cooldownTimerRef.current) {
      clearInterval(cooldownTimerRef.current);
    }
    cooldownTimerRef.current = setInterval(() => {
      setCooldownSeconds((prev) => {
        if (prev <= 1) {
          clearInterval(cooldownTimerRef.current);
          cooldownTimerRef.current = null;
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
  }

  function triggerPop(key) {
    setPopped((prev) => ({ ...prev, [key]: (prev[key] ?? 0) + 1 }));
    trackTimeout(() => {
      setPopped((prev) => {
        if (!prev[key]) return prev;
        const next = { ...prev };
        delete next[key];
        return next;
      });
    }, POP_DURATION_MS);
  }

  function spawnBubbles(incomingCounts) {
    if (reducedMotion) return;

    const toSpawn = [];
    for (const key of REACTION_KEYS) {
      const qty = Number(incomingCounts[key] ?? 0);
      if (qty <= 0) continue;
      // Show up to 6 bubbles per key per 500ms burst, then enforce global cap of 15.
      const visibleQty = Math.min(qty, 6);
      for (let i = 0; i < visibleQty; i += 1) {
        bubbleIdRef.current += 1;
        const id = bubbleIdRef.current;
        const idx = REACTION_KEYS.indexOf(key);
        const baseLeft = 14 + idx * 24;
        const jitter = ((id * 17) % 19) - 9;
        toSpawn.push({
          id,
          key,
          leftPct: Math.max(8, Math.min(92, baseLeft + jitter)),
        });
      }
    }

    if (toSpawn.length === 0) return;

    const cappedNew = toSpawn.slice(-MAX_ACTIVE_BUBBLES);
    const spawnedIds = new Set(cappedNew.map((b) => b.id));

    setBubbles((prev) => [...prev, ...cappedNew].slice(-MAX_ACTIVE_BUBBLES));

    trackTimeout(() => {
      setBubbles((prev) => prev.filter((b) => !spawnedIds.has(b.id)));
    }, BUBBLE_DURATION_MS);
  }

  // Handle incoming batched WS "reactions" bursts (ephemeral pop + bubbles, no stored counts).
  useEffect(() => {
    if (!reactionBurst || !reactionBurst.counts) return;
    if (reactionBurst.id === lastBurstIdRef.current) return;
    lastBurstIdRef.current = reactionBurst.id;

    const incoming = reactionBurst.counts;
    for (const key of REACTION_KEYS) {
      const n = Number(incoming[key] ?? 0);
      if (Number.isFinite(n) && n > 0) {
        triggerPop(key);
      }
    }

    // Spawn floating bubbles for the full server burst (skipped if reducedMotion).
    spawnBubbles(incoming);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reactionBurst, reducedMotion]);

  async function handleReact(key) {
    if (!token || !user) {
      setShowLoginHint(true);
      return;
    }
    setShowLoginHint(false);

    // Immediate local pop feedback.
    triggerPop(key);

    try {
      const res = await fetch(apiUrl('/api/matches/demo/reactions'), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ type: key }),
      });

      if (res.status === 202) {
        return;
      }

      if (res.status === 401) {
        onLogout?.();
        return;
      }
      if (res.status === 429) {
        const retryAfter = Number(res.headers.get('Retry-After')) || 2;
        startCooldown(retryAfter);
      }
    } catch {
      // Ignore transient network errors; reactions are ephemeral.
    }
  }

  return (
    <div
      className="relative kb-surface-card px-2.5 py-1.5 sm:px-3.5 sm:py-2"
      role="group"
      aria-label="Live fan reactions"
    >
      {/* Decorative floating bubbles (hidden from screen readers) */}
      {!reducedMotion && bubbles.length > 0 && (
        <div
          className="pointer-events-none absolute inset-x-0 top-0 h-0 overflow-visible z-20"
          aria-hidden="true"
        >
          {bubbles.map((b) => {
            const meta = META_BY_KEY[b.key];
            if (!meta) return null;
            return (
              <span
                key={b.id}
                className="kb-reaction-bubble inline-flex items-center justify-center rounded-full text-xs font-extrabold shadow-lg"
                style={{
                  left: `${b.leftPct}%`,
                  width: '1.75rem',
                  height: '1.75rem',
                  background: meta.bubbleBg,
                  color: 'var(--kb-on-accent)',
                }}
              >
                {meta.glyph}
              </span>
            );
          })}
        </div>
      )}

      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1.5 sm:gap-3">
        <div className="grid grid-cols-4 gap-1.5 sm:flex sm:items-center sm:gap-2 flex-1 min-w-0">
          {REACTION_META.map((item) => {
            const isPopping = Boolean(popped[item.key]);
            return (
              <button
                key={item.key}
                type="button"
                aria-label={item.ariaLabel}
                onClick={() => handleReact(item.key)}
                disabled={cooldownSeconds > 0}
                className={`kb-focusable inline-flex items-center justify-center gap-1 rounded-lg px-2 sm:px-3 text-xs font-extrabold active:scale-95 hover:-translate-y-0.5 hover:brightness-110 ${
                  isPopping ? 'kb-reaction-pop' : ''
                }`}
                style={{
                  minHeight: '2.1rem',
                  backgroundImage: item.isGradient ? item.surface : 'none',
                  backgroundColor: item.isGradient ? 'transparent' : item.surface,
                  border: `1px solid ${item.border}`,
                  color: item.color,
                  boxShadow: item.shadow,
                  cursor: cooldownSeconds > 0 ? 'not-allowed' : 'pointer',
                  opacity: cooldownSeconds > 0 ? 0.65 : 1,
                  transition: 'transform var(--kb-transition-fast), opacity var(--kb-transition-fast), filter var(--kb-transition-fast), box-shadow var(--kb-transition-fast)',
                }}
              >
                <span className="text-sm leading-none" aria-hidden="true">
                  {item.glyph}
                </span>
                <span className="hidden sm:inline text-[11px] font-bold tracking-tight opacity-90">
                  {item.label}
                </span>
              </button>
            );
          })}
        </div>

        {(showLoginHint && (!token || !user)) || cooldownSeconds > 0 ? (
          <div className="flex items-center justify-center sm:justify-end gap-[var(--kb-space-2)] shrink-0">
            {showLoginHint && (!token || !user) ? (
              <button
                type="button"
                onClick={() => onOpenAuth?.('login')}
                className="kb-focusable inline-flex items-center rounded-full px-3 py-1 text-xs font-semibold border"
                style={{
                  backgroundColor: 'var(--kb-bat-tint)',
                  borderColor: 'var(--kb-bat-border)',
                  color: 'var(--kb-bat-text)',
                  cursor: 'pointer',
                }}
              >
                Log in to react
              </button>
            ) : (
              <span
                className="inline-flex items-center rounded-full px-2.5 py-1 text-xs font-semibold border"
                style={{
                  backgroundColor: 'var(--kb-notice-bg)',
                  borderColor: 'var(--kb-notice-border)',
                  color: 'var(--kb-notice-text)',
                  fontVariantNumeric: 'tabular-nums',
                }}
              >
                Wait {cooldownSeconds}s
              </span>
            )}
          </div>
        ) : (
          <div className="hidden sm:flex items-center gap-2 shrink-0">
            <span
              className="inline-block w-1.5 h-1.5 rounded-full"
              style={{ backgroundColor: 'var(--kb-status-ok)' }}
              aria-hidden="true"
            />
            <span
              className="text-xs font-semibold"
              style={{ color: 'var(--kb-text-secondary)' }}
            >
              Live reactions
            </span>
          </div>
        )}
      </div>
    </div>
  );
}
