import { useCallback, useEffect, useState } from 'react';

const POLL_INTERVAL_MS = 5_000;

function formatCadence(range) {
  if (!range || typeof range.minMs !== 'number') return '—';
  const minS = Math.round(range.minMs / 1000);
  const maxS = Math.round((range.maxMs ?? range.minMs) / 1000);
  return minS === maxS ? `${minS}s` : `${minS}–${maxS}s`;
}

function formatAge(sec) {
  if (sec === null || sec === undefined) return '—';
  if (sec < 60) return `${sec}s ago`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  return `${hr}h ${min % 60}m ago`;
}

function ProgressRow({ label, used, limit }) {
  const safeLimit = Math.max(1, Number(limit) || 1);
  const safeUsed = Math.max(0, Number(used) || 0);
  const pct = Math.min(100, Math.round((safeUsed / safeLimit) * 100));

  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between text-xs">
        <span className="capitalize font-medium" style={{ color: 'var(--kb-text-secondary)' }}>
          {label}
        </span>
        <span className="font-semibold" style={{ color: 'var(--kb-text)', fontVariantNumeric: 'tabular-nums' }}>
          {safeUsed} / {safeLimit}
        </span>
      </div>
      <div
        className="w-full h-1.5 rounded-full overflow-hidden"
        style={{ backgroundColor: 'rgba(148, 163, 184, 0.16)' }}
      >
        <div
          className="h-full rounded-full"
          style={{
            width: `${pct}%`,
            backgroundImage: 'var(--kb-accent-gradient)',
          }}
        />
      </div>
    </div>
  );
}

export default function TelemetryDrawer({
  socketStatus = 'connecting',
  reconnectAttempt = 0,
  lastBallLatencyMs = null,
}) {
  const [open, setOpen] = useState(false);
  const [data, setData] = useState(null);
  const [clockSkewMs, setClockSkewMs] = useState(0);
  const [error, setError] = useState('');

  const fetchStatus = useCallback(async () => {
    const startTs = Date.now();
    try {
      const res = await fetch('/api/status');
      const endTs = Date.now();
      if (!res.ok) {
        setError('Status unavailable');
        return;
      }
      const json = await res.json();
      setError('');
      setData(json);
      if (typeof json.serverTs === 'number') {
        const localMidpoint = (startTs + endTs) / 2;
        setClockSkewMs(Math.round(json.serverTs - localMidpoint));
      }
    } catch {
      setError('Could not reach server');
    }
  }, []);

  // Poll /api/status every 5s strictly while drawer is open and tab is visible.
  useEffect(() => {
    if (!open) return undefined;

    let timer = null;

    const startPolling = () => {
      if (timer || document.hidden) return;
      void fetchStatus();
      timer = setInterval(() => {
        if (!document.hidden) {
          void fetchStatus();
        }
      }, POLL_INTERVAL_MS);
    };

    const stopPolling = () => {
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
    };

    const onVisibility = () => {
      if (document.hidden) {
        stopPolling();
      } else {
        startPolling();
      }
    };

    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        setOpen(false);
      }
    };

    startPolling();
    document.addEventListener('visibilitychange', onVisibility);
    document.addEventListener('keydown', onKeyDown);

    return () => {
      stopPolling();
      document.removeEventListener('visibilitychange', onVisibility);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open, fetchStatus]);

  const dotColor =
    socketStatus === 'live'
      ? '#22c55e'
      : socketStatus === 'reconnecting'
        ? '#f59e0b'
        : '#94a3b8';

  const features = data?.ai?.budgets?.features ?? {};
  const quota = data?.cricketData;

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-label="Open live telemetry status drawer"
        className="kb-focusable inline-flex items-center gap-1.5 rounded-full px-2.5 text-xs font-semibold shrink-0"
        style={{
          minHeight: '2.75rem',
          minWidth: '2.75rem',
          justifyContent: 'center',
          border: '1px solid var(--kb-border-strong)',
          backgroundColor: 'var(--kb-bg-elevated)',
          color: 'var(--kb-text)',
          cursor: 'pointer',
        }}
      >
        <span
          className="inline-block w-2 h-2 rounded-full shrink-0"
          style={{ backgroundColor: dotColor }}
          aria-hidden="true"
        />
        <span className="hidden sm:inline">Status</span>
      </button>

      {open && (
        <div className="fixed inset-0 z-50 flex justify-end" role="dialog" aria-modal="true" aria-label="Live system telemetry">
          <div
            className="absolute inset-0"
            style={{ backgroundColor: 'rgba(7, 10, 18, 0.72)' }}
            onClick={() => setOpen(false)}
          />

          <aside
            className="relative z-10 w-full max-w-sm h-full overflow-y-auto border-l p-[var(--kb-space-5)] space-y-[var(--kb-space-4)]"
            style={{
              backgroundColor: 'var(--kb-bg-elevated)',
              borderColor: 'var(--kb-border-strong)',
            }}
          >
            <div className="flex items-center justify-between gap-2 pb-3 border-b" style={{ borderColor: 'var(--kb-border)' }}>
              <div>
                <h2 className="text-base font-extrabold tracking-tight" style={{ color: 'var(--kb-text)' }}>
                  Live Telemetry
                </h2>
                <p className="text-[11px]" style={{ color: 'var(--kb-text-muted)' }}>
                  Public-safe runtime metrics · polls every 5s
                </p>
              </div>
              <button
                type="button"
                onClick={() => setOpen(false)}
                aria-label="Close telemetry drawer"
                className="kb-focusable rounded-full px-3 text-sm font-bold"
                style={{
                  minHeight: '2.75rem',
                  minWidth: '2.75rem',
                  backgroundColor: 'var(--kb-card)',
                  border: '1px solid var(--kb-border-strong)',
                  color: 'var(--kb-text)',
                  cursor: 'pointer',
                }}
              >
                ✕
              </button>
            </div>

            {error && (
              <div className="kb-notice" role="alert">
                {error}
              </div>
            )}

            {/* WebSocket & Latency */}
            <section className="kb-surface-card p-[var(--kb-space-4)] space-y-2">
              <h3 className="text-[11px] font-bold uppercase tracking-wider" style={{ color: 'var(--kb-text-muted)' }}>
                WebSocket Health
              </h3>
              <div className="grid grid-cols-2 gap-3 text-sm">
                <div>
                  <div className="text-xs" style={{ color: 'var(--kb-text-secondary)' }}>State</div>
                  <div className="font-bold capitalize" style={{ color: 'var(--kb-text)' }}>{socketStatus}</div>
                </div>
                <div>
                  <div className="text-xs" style={{ color: 'var(--kb-text-secondary)' }}>Reconnects</div>
                  <div className="font-bold" style={{ color: 'var(--kb-text)', fontVariantNumeric: 'tabular-nums' }}>{reconnectAttempt}</div>
                </div>
                <div>
                  <div className="text-xs" style={{ color: 'var(--kb-text-secondary)' }}>Ball latency</div>
                  <div className="font-bold" style={{ color: 'var(--kb-text)', fontVariantNumeric: 'tabular-nums' }}>
                    {lastBallLatencyMs !== null ? `${lastBallLatencyMs} ms` : '—'}
                  </div>
                </div>
                <div>
                  <div className="text-xs" style={{ color: 'var(--kb-text-secondary)' }}>Uptime</div>
                  <div className="font-bold" style={{ color: 'var(--kb-text)', fontVariantNumeric: 'tabular-nums' }}>
                    {data ? `${data.uptimeSec}s` : '—'}
                  </div>
                </div>
              </div>
              {Math.abs(clockSkewMs) > 1000 && (
                <div className="kb-notice text-xs mt-2">
                  Clock skew detected: {clockSkewMs} ms between device and server.
                </div>
              )}
            </section>

            {/* Match & Fans */}
            <section className="kb-surface-card p-[var(--kb-space-4)] space-y-2">
              <h3 className="text-[11px] font-bold uppercase tracking-wider" style={{ color: 'var(--kb-text-muted)' }}>
                Live Feed &amp; Crowd
              </h3>
              <div className="grid grid-cols-2 gap-3 text-sm" style={{ fontVariantNumeric: 'tabular-nums' }}>
                <div>
                  <div className="text-xs" style={{ color: 'var(--kb-text-secondary)' }}>
                    Fans {data?.mode === 'cluster' ? '(this instance)' : ''}
                  </div>
                  <div className="font-bold" style={{ color: 'var(--kb-text)' }}>
                    {data?.wsClients?.total ?? '—'}
                  </div>
                </div>
                <div>
                  <div className="text-xs" style={{ color: 'var(--kb-text-secondary)' }}>Cadence</div>
                  <div className="font-bold" style={{ color: 'var(--kb-text)' }}>
                    {formatCadence(data?.match?.ballIntervalRangeMs)}
                  </div>
                </div>
                <div>
                  <div className="text-xs" style={{ color: 'var(--kb-text-secondary)' }}>Cycle</div>
                  <div className="font-bold" style={{ color: 'var(--kb-text)' }}>
                    {data?.match?.cycle ?? '—'}
                  </div>
                </div>
                <div>
                  <div className="text-xs" style={{ color: 'var(--kb-text-secondary)' }}>lastSeq</div>
                  <div className="font-bold" style={{ color: 'var(--kb-text)' }}>
                    {data?.match?.lastSeq ?? '—'}
                  </div>
                </div>
              </div>
            </section>

            {/* Cluster Status (shown only when mode === cluster) */}
            {data?.mode === 'cluster' && (
              <section className="kb-surface-card p-[var(--kb-space-4)] space-y-2">
                <h3 className="text-[11px] font-bold uppercase tracking-wider" style={{ color: 'var(--kb-text-muted)' }}>
                  Cluster Status
                </h3>
                <div className="flex flex-wrap gap-2 text-xs font-semibold">
                  <span className="kb-status-pill">Instance: {data.instanceId || 'n/a'}</span>
                  <span className="kb-status-pill">{data.isLeader ? 'Leader' : 'Follower'}</span>
                  <span className="kb-status-pill">
                    Redis: {data.redisConnected ? 'Connected' : 'Disconnected'}
                  </span>
                </div>
              </section>
            )}

            {/* AI Daily Budgets */}
            <section className="kb-surface-card p-[var(--kb-space-4)] space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-[11px] font-bold uppercase tracking-wider" style={{ color: 'var(--kb-text-muted)' }}>
                  AI Daily Budgets
                </h3>
                <span className="text-[11px]" style={{ color: 'var(--kb-text-secondary)' }}>
                  {data?.ai?.enabled ? 'Enabled' : 'Disabled'}
                </span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                <span className="kb-status-pill">
                  Gemini: {data?.ai?.providersConfigured?.gemini ? 'Ready' : 'Off'}
                </span>
                <span className="kb-status-pill">
                  Groq: {data?.ai?.providersConfigured?.groq ? 'Ready' : 'Off'}
                </span>
              </div>
              <div className="space-y-2.5">
                {Object.entries(features).map(([feature, info]) => (
                  <ProgressRow
                    key={feature}
                    label={feature}
                    used={info?.used ?? 0}
                    limit={info?.limit ?? 0}
                  />
                ))}
              </div>
            </section>

            {/* CricketData Quota */}
            <section className="kb-surface-card p-[var(--kb-space-4)] space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-[11px] font-bold uppercase tracking-wider" style={{ color: 'var(--kb-text-muted)' }}>
                  CricketData Quota
                </h3>
                <span className="text-[11px]" style={{ color: 'var(--kb-text-secondary)' }}>
                  Cache: {formatAge(quota?.cacheAgeSec)}
                </span>
              </div>
              {quota?.hitsToday !== null && quota?.hitsLimit !== null && quota ? (
                <ProgressRow label="Daily hits" used={quota.hitsToday} limit={quota.hitsLimit} />
              ) : (
                <p className="text-xs" style={{ color: 'var(--kb-text-muted)' }}>
                  No external quota data cached yet.
                </p>
              )}
            </section>
          </aside>
        </div>
      )}
    </>
  );
}
