import { useCallback, useEffect, useState } from 'react';
import { apiUrl } from '../config.js';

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

function formatUptime(sec) {
  if (sec === null || sec === undefined || !Number.isFinite(Number(sec))) return '—';
  const total = Math.max(0, Math.floor(Number(sec)));
  if (total < 60) return `${total}s`;
  const min = Math.floor(total / 60);
  if (min < 60) return `${min}m ${total % 60}s`;
  const hr = Math.floor(min / 60);
  return `${hr}h ${min % 60}m`;
}

function MetricTile({ label, value, accent = null }) {
  return (
    <div
      className="rounded-xl px-3 py-2.5 border"
      style={{
        backgroundColor: 'var(--kb-surface-inset-soft)',
        borderColor: 'var(--kb-border)',
      }}
    >
      <div
        className="text-[10px] font-semibold uppercase tracking-wider"
        style={{ color: 'var(--kb-text-muted)' }}
      >
        {label}
      </div>
      <div
        className="mt-1 text-base font-extrabold leading-tight truncate"
        style={{
          color: accent || 'var(--kb-text)',
          fontVariantNumeric: 'tabular-nums',
        }}
      >
        {value}
      </div>
    </div>
  );
}

function ProviderBadge({ name, ready }) {
  return (
    <span
      className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-semibold border"
      style={{
        backgroundColor: ready ? 'var(--kb-bat-tint)' : 'var(--kb-surface-inset-soft)',
        borderColor: ready ? 'var(--kb-bat-border)' : 'var(--kb-border)',
        color: ready ? 'var(--kb-text)' : 'var(--kb-text-muted)',
      }}
    >
      <span
        className="inline-block w-1.5 h-1.5 rounded-full"
        style={{ backgroundColor: ready ? 'var(--kb-status-ok)' : 'var(--kb-text-muted)' }}
        aria-hidden="true"
      />
      <span>{name}</span>
      <span style={{ opacity: 0.75 }}>{ready ? 'Ready' : 'Off'}</span>
    </span>
  );
}

function ProgressRow({ label, used, limit }) {
  const safeLimit = Math.max(1, Number(limit) || 1);
  const safeUsed = Math.max(0, Number(used) || 0);
  const pct = Math.min(100, Math.round((safeUsed / safeLimit) * 100));

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between text-xs gap-2">
        <span className="capitalize font-medium" style={{ color: 'var(--kb-text-secondary)' }}>
          {label}
        </span>
        <span className="inline-flex items-center gap-1.5" style={{ fontVariantNumeric: 'tabular-nums' }}>
          <span className="font-bold" style={{ color: 'var(--kb-text)' }}>
            {safeUsed}
          </span>
          <span style={{ color: 'var(--kb-text-muted)' }}>/ {safeLimit}</span>
          <span
            className="text-[10px] font-semibold px-1.5 py-0.5 rounded-full"
            style={{
              backgroundColor: 'var(--kb-skeleton)',
              color: 'var(--kb-text-secondary)',
            }}
          >
            {pct}%
          </span>
        </span>
      </div>
      <div
        className="w-full h-2 rounded-full overflow-hidden"
        style={{ backgroundColor: 'var(--kb-skeleton)' }}
      >
        <div
          className="h-full rounded-full transition-all duration-300"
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
  controlledOpen = undefined,
  onControlledClose = undefined,
  hideTrigger = false,
}) {
  const [internalOpen, setInternalOpen] = useState(false);
  const open = controlledOpen !== undefined ? controlledOpen : internalOpen;
  const setOpen = useCallback(
    (next) => {
      const value = typeof next === 'function' ? next(open) : next;
      if (controlledOpen !== undefined) {
        if (!value) onControlledClose?.();
      } else {
        setInternalOpen(value);
      }
    },
    [controlledOpen, onControlledClose, open]
  );
  const [data, setData] = useState(null);
  const [clockSkewMs, setClockSkewMs] = useState(0);
  const [error, setError] = useState('');

  const fetchStatus = useCallback(async () => {
    const startTs = Date.now();
    try {
      const res = await fetch(apiUrl('/api/status'));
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

  // Poll /api/status every 5s only while the drawer is open and tab is visible.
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
      ? 'var(--kb-status-ok)'
      : socketStatus === 'reconnecting'
        ? 'var(--kb-status-warn)'
        : 'var(--kb-text-secondary)';

  const features = data?.ai?.budgets?.features ?? {};
  const quota = data?.cricketData;

  return (
    <>
      {!hideTrigger && (
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          aria-label="Open live telemetry status drawer"
          title="Live telemetry status"
          className="kb-focusable kb-icon-btn px-2 text-xs font-semibold shrink-0"
        >
          <span
            className="inline-block w-2 h-2 rounded-full shrink-0"
            style={{ backgroundColor: dotColor }}
            aria-hidden="true"
          />
          <span className="hidden md:inline">Status</span>
        </button>
      )}

      {open && (
        <div
          className="fixed inset-0 z-50 flex flex-col justify-end sm:flex-row sm:justify-end"
          role="dialog"
          aria-modal="true"
          aria-label="Live system telemetry"
        >
          <div
            className="absolute inset-0"
            style={{ backgroundColor: 'var(--kb-scrim)' }}
            onClick={() => setOpen(false)}
          />

          <aside
            className="kb-panel-enter relative z-10 w-full sm:max-w-sm max-h-[88dvh] sm:max-h-none sm:h-full flex flex-col rounded-t-2xl sm:rounded-none border-t sm:border-t-0 sm:border-l"
            style={{
              backgroundColor: 'var(--kb-bg-elevated)',
              borderColor: 'var(--kb-border-strong)',
              paddingBottom: 'env(safe-area-inset-bottom, 0px)',
            }}
          >
            {/* Mobile grab bar */}
            <div className="flex justify-center pt-2.5 pb-1 sm:hidden" aria-hidden="true">
              <span
                className="w-10 h-1 rounded-full"
                style={{ backgroundColor: 'var(--kb-border-strong)' }}
              />
            </div>

            {/* Clean sticky header */}
            <header
              className="flex items-center justify-between gap-3 px-5 py-3.5 border-b shrink-0"
              style={{ borderColor: 'var(--kb-border)' }}
            >
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <h2 className="text-base font-extrabold tracking-tight" style={{ color: 'var(--kb-text)' }}>
                    Live Telemetry
                  </h2>
                  <span
                    className="inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider border"
                    style={{
                      backgroundColor: 'var(--kb-card)',
                      borderColor: 'var(--kb-border-strong)',
                      color: 'var(--kb-text)',
                    }}
                  >
                    <span
                      className="inline-block w-1.5 h-1.5 rounded-full"
                      style={{ backgroundColor: dotColor }}
                      aria-hidden="true"
                    />
                    {socketStatus}
                  </span>
                </div>
                <p className="text-[11px] mt-0.5" style={{ color: 'var(--kb-text-muted)' }}>
                  Public-safe runtime metrics · refreshes every 5s
                </p>
              </div>
              <button
                type="button"
                onClick={() => setOpen(false)}
                aria-label="Close telemetry drawer"
                className="kb-focusable inline-flex items-center justify-center rounded-full shrink-0 text-sm font-bold"
                style={{
                  minHeight: '2.5rem',
                  minWidth: '2.5rem',
                  backgroundColor: 'var(--kb-card)',
                  border: '1px solid var(--kb-border-strong)',
                  color: 'var(--kb-text)',
                  cursor: 'pointer',
                }}
              >
                ✕
              </button>
            </header>

            <div className="flex-1 overflow-y-auto kb-dark-scroll px-5 py-4 space-y-4">
              {error && (
                <div className="kb-notice" role="alert">
                  {error}
                </div>
              )}

              {/* Connection & Latency */}
              <section className="kb-surface-card p-4 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-[11px] font-bold uppercase tracking-wider" style={{ color: 'var(--kb-text-secondary)' }}>
                    Connection Health
                  </h3>
                  <span className="text-[11px] font-medium" style={{ color: 'var(--kb-text-muted)', fontVariantNumeric: 'tabular-nums' }}>
                    Up {formatUptime(data?.uptimeSec)}
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-2.5">
                  <MetricTile
                    label="Ball latency"
                    value={lastBallLatencyMs !== null ? `${lastBallLatencyMs} ms` : '—'}
                    accent={
                      lastBallLatencyMs !== null && lastBallLatencyMs <= 1000
                        ? 'var(--kb-status-ok)'
                        : undefined
                    }
                  />
                  <MetricTile label="Reconnects" value={reconnectAttempt} />
                  <MetricTile
                    label={`Fans${data?.mode === 'cluster' ? ' (node)' : ''}`}
                    value={data?.wsClients?.total ?? '—'}
                  />
                  <MetricTile
                    label="Cadence"
                    value={formatCadence(data?.match?.ballIntervalRangeMs)}
                  />
                </div>
                {Math.abs(clockSkewMs) > 1000 && (
                  <div className="kb-notice text-xs">
                    Clock skew detected: {clockSkewMs} ms between device and server.
                  </div>
                )}
              </section>

              {/* Match Sequence */}
              <section className="kb-surface-card p-4 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-[11px] font-bold uppercase tracking-wider" style={{ color: 'var(--kb-text-secondary)' }}>
                    Demo Feed State
                  </h3>
                  <span className="kb-status-pill">
                    {data?.mode === 'cluster' ? 'Cluster' : 'Single'}
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-2.5">
                  <MetricTile label="Cycle" value={data?.match?.cycle ?? '—'} />
                  <MetricTile label="Last Seq" value={data?.match?.lastSeq ?? '—'} />
                </div>
              </section>

              {/* Cluster Status (shown only when mode === cluster) */}
              {data?.mode === 'cluster' && (
                <section className="kb-surface-card p-4 space-y-2.5">
                  <h3 className="text-[11px] font-bold uppercase tracking-wider" style={{ color: 'var(--kb-text-secondary)' }}>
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
              <section className="kb-surface-card p-4 space-y-3.5">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-[11px] font-bold uppercase tracking-wider" style={{ color: 'var(--kb-text-secondary)' }}>
                    AI Daily Budgets
                  </h3>
                  <span
                    className="text-[11px] font-semibold"
                    style={{
                      color: data?.ai?.enabled ? 'var(--kb-status-ok)' : 'var(--kb-text-muted)',
                    }}
                  >
                    {data?.ai?.enabled ? 'Active' : 'Off'}
                  </span>
                </div>
                <div className="flex flex-wrap gap-2">
                  <ProviderBadge
                    name="Gemini"
                    ready={Boolean(data?.ai?.providersConfigured?.gemini)}
                  />
                  <ProviderBadge
                    name="Groq"
                    ready={Boolean(data?.ai?.providersConfigured?.groq)}
                  />
                </div>
                <div className="space-y-3 pt-1">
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
              <section className="kb-surface-card p-4 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-[11px] font-bold uppercase tracking-wider" style={{ color: 'var(--kb-text-secondary)' }}>
                    CricketData Quota
                  </h3>
                  <span
                    className="text-[11px] font-medium"
                    style={{ color: 'var(--kb-text-muted)', fontVariantNumeric: 'tabular-nums' }}
                  >
                    Cache {formatAge(quota?.cacheAgeSec)}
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
            </div>
          </aside>
        </div>
      )}
    </>
  );
}
