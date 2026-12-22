import { useId, useMemo, useState } from 'react';

const TOTAL_OVERS = 20;

function formatOversFromLegal(legalBalls) {
  const safe = Math.max(0, Number(legalBalls) || 0);
  return `${Math.floor(safe / 6)}.${safe % 6}`;
}

function ChartsSkeleton() {
  return (
    <div className="space-y-[var(--kb-space-4)] animate-pulse" aria-busy="true" aria-label="Loading charts">
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-[var(--kb-space-3)]">
        {Array.from({ length: 3 }).map((_, i) => (
          <div key={i} className="kb-surface-card p-[var(--kb-space-4)] h-20" />
        ))}
      </div>
      <div className="kb-surface-card p-[var(--kb-space-4)] h-56" />
      <div className="kb-surface-card p-[var(--kb-space-4)] h-56" />
    </div>
  );
}

function ManhattanChart({ overs = [], inningsLabel }) {
  const gradId = useId();
  const [activeOver, setActiveOver] = useState(null);

  const byOver = useMemo(() => {
    const map = new Map();
    for (const o of overs) {
      map.set(o.over, o);
    }
    return map;
  }, [overs]);

  const maxRuns = useMemo(() => {
    let max = 12;
    for (const o of overs) {
      if (o.runs > max) max = o.runs;
    }
    return Math.ceil(max / 4) * 4;
  }, [overs]);

  const width = 440;
  const height = 190;
  const pad = { top: 24, right: 12, bottom: 26, left: 30 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;
  const slotW = plotW / TOTAL_OVERS;
  const barW = Math.max(6, slotW - 5);

  const selected = activeOver ? byOver.get(activeOver) : null;
  const yTicks = [0, Math.round(maxRuns / 2), maxRuns];

  return (
    <section
      className="kb-surface-card p-[var(--kb-space-4)] space-y-[var(--kb-space-3)]"
      aria-label={`Manhattan chart ${inningsLabel}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-[var(--kb-space-2)]">
        <div className="flex items-center gap-[var(--kb-space-2)]">
          <h3
            className="text-sm font-bold tracking-tight"
            style={{ color: 'var(--kb-text)' }}
          >
            Manhattan · Runs per over
          </h3>
          <span className="kb-status-pill">{inningsLabel}</span>
        </div>

        <span
          className="text-xs font-semibold min-h-[1rem]"
          style={{
            color: selected ? 'var(--kb-text)' : 'var(--kb-text-muted)',
            fontVariantNumeric: 'tabular-nums',
          }}
          aria-live="polite"
        >
          {selected
            ? `Over ${selected.over} · ${selected.runs} run${selected.runs === 1 ? '' : 's'} · ${selected.wickets} wkt${selected.wickets === 1 ? '' : 's'}`
            : 'Tap or hover a bar'}
        </span>
      </div>

      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="w-full h-auto block"
        role="img"
        aria-label={`Runs per over bar chart for ${inningsLabel}`}
        onMouseLeave={() => setActiveOver(null)}
      >
        <defs>
          <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--kb-accent-blue)" />
            <stop offset="100%" stopColor="var(--kb-accent-violet)" />
          </linearGradient>
        </defs>

        {yTicks.map((tick) => {
          const y = pad.top + plotH - (tick / maxRuns) * plotH;
          return (
            <g key={tick}>
              <line
                x1={pad.left}
                x2={width - pad.right}
                y1={y}
                y2={y}
                stroke="var(--kb-grid-line)"
                strokeDasharray={tick === 0 ? undefined : '3 3'}
              />
              <text
                x={pad.left - 6}
                y={y + 3.5}
                textAnchor="end"
                fontSize="9.5"
                fill="var(--kb-axis-text)"
                style={{ fontVariantNumeric: 'tabular-nums' }}
              >
                {tick}
              </text>
            </g>
          );
        })}

        {Array.from({ length: TOTAL_OVERS }, (_, i) => {
          const overNum = i + 1;
          const row = byOver.get(overNum);
          const x = pad.left + i * slotW + (slotW - barW) / 2;
          const barH = row ? Math.max(row.runs > 0 ? 3 : 0, (row.runs / maxRuns) * plotH) : 0;
          const y = pad.top + plotH - barH;
          const isSelected = activeOver === overNum;

          return (
            <g
              key={overNum}
              className={row ? 'cursor-pointer' : undefined}
              tabIndex={row ? 0 : undefined}
              role={row ? 'button' : undefined}
              aria-label={
                row
                  ? `Over ${overNum}, ${row.runs} runs, ${row.wickets} wickets`
                  : undefined
              }
              onMouseEnter={() => row && setActiveOver(overNum)}
              onClick={() => row && setActiveOver((prev) => (prev === overNum ? null : overNum))}
              onFocus={() => row && setActiveOver(overNum)}
              onBlur={() => setActiveOver(null)}
            >
              {/* Wider invisible hit zone for comfortable mobile taps */}
              <rect
                x={pad.left + i * slotW}
                y={pad.top}
                width={slotW}
                height={plotH}
                fill="transparent"
              />

              {row && (
                <>
                  <rect
                    x={x}
                    y={y}
                    width={barW}
                    height={barH}
                    rx="3"
                    fill={`url(#${gradId})`}
                    opacity={activeOver && !isSelected ? 0.55 : 1}
                    style={{ transition: 'opacity var(--kb-transition-fast)' }}
                  />

                  {row.wickets > 0 && (
                    <g>
                      <circle
                        cx={x + barW / 2}
                        cy={Math.max(10, y - 9)}
                        r={row.wickets > 1 ? 7 : 5.5}
                        fill="var(--kb-wicket-red)"
                      />
                      {row.wickets > 1 && (
                        <text
                          x={x + barW / 2}
                          y={Math.max(10, y - 9) + 3}
                          textAnchor="middle"
                          fontSize="8"
                          fontWeight="700"
                          fill="var(--kb-on-accent)"
                        >
                          {row.wickets}
                        </text>
                      )}
                    </g>
                  )}
                </>
              )}

              {(overNum === 1 || overNum % 5 === 0) && (
                <text
                  x={x + barW / 2}
                  y={height - 8}
                  textAnchor="middle"
                  fontSize="9.5"
                  fill="var(--kb-axis-text)"
                  style={{ fontVariantNumeric: 'tabular-nums' }}
                >
                  {overNum}
                </text>
              )}
            </g>
          );
        })}
      </svg>

      <div className="flex flex-wrap items-center gap-[var(--kb-space-4)] text-[11px]" style={{ color: 'var(--kb-text-secondary)' }}>
        <span className="inline-flex items-center gap-1.5">
          <span
            className="inline-block w-2.5 h-2.5 rounded-sm"
            style={{ backgroundImage: 'var(--kb-accent-gradient)' }}
            aria-hidden="true"
          />
          Runs
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span
            className="inline-block w-2.5 h-2.5 rounded-full"
            style={{ backgroundColor: 'var(--kb-wicket-red)' }}
            aria-hidden="true"
          />
          Wicket(s)
        </span>
      </div>
    </section>
  );
}

function WormChart({ inn1, inn2, homeShort, awayShort, currentInnings = 1 }) {
  const worm1Color = currentInnings === 1 ? 'var(--kb-accent-blue)' : 'var(--kb-accent-violet)';
  const worm2Color = currentInnings === 2 ? 'var(--kb-accent-blue)' : 'var(--kb-accent-violet)';
  const gradId = useId();
  const worm1 = inn1?.worm ?? [];
  const worm2 = inn2?.worm ?? [];
  const target = inn2?.target ?? null;

  const maxY = useMemo(() => {
    let max = 60;
    for (const pt of worm1) if (pt.runs > max) max = pt.runs;
    for (const pt of worm2) if (pt.runs > max) max = pt.runs;
    if (target !== null && target > max) max = target;
    return Math.ceil(max / 20) * 20;
  }, [worm1, worm2, target]);

  const width = 440;
  const height = 195;
  const pad = { top: 18, right: 14, bottom: 26, left: 34 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;

  const toX = (over) => pad.left + (Math.min(TOTAL_OVERS, Math.max(0, over)) / TOTAL_OVERS) * plotW;
  const toY = (runs) => pad.top + plotH - (Math.max(0, runs) / maxY) * plotH;

  const toPolyline = (points) => points.map((p) => `${toX(p.over)},${toY(p.runs)}`).join(' ');
  const yTicks = [0, Math.round(maxY / 2), maxY];
  const xTicks = [0, 5, 10, 15, 20];

  return (
    <section
      className="kb-surface-card p-[var(--kb-space-4)] space-y-[var(--kb-space-3)]"
      aria-label="Worm cumulative runs chart"
    >
      <div className="flex flex-wrap items-center justify-between gap-[var(--kb-space-2)]">
        <h3
          className="text-sm font-bold tracking-tight"
          style={{ color: 'var(--kb-text)' }}
        >
          Worm · Cumulative runs
        </h3>
        {target !== null && (
          <span className="kb-status-pill" style={{ fontVariantNumeric: 'tabular-nums' }}>
            Target {target}
          </span>
        )}
      </div>

      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="w-full h-auto block"
        role="img"
        aria-label="Cumulative runs comparison worm chart across 20 overs"
      >
        <defs>
          <linearGradient id={gradId} x1="0" y1="0" x2="1" y2="0">
            <stop offset="0%" stopColor="var(--kb-accent-blue)" />
            <stop offset="100%" stopColor="var(--kb-accent-violet)" />
          </linearGradient>
        </defs>

        {yTicks.map((tick) => {
          const y = toY(tick);
          return (
            <g key={tick}>
              <line
                x1={pad.left}
                x2={width - pad.right}
                y1={y}
                y2={y}
                stroke="var(--kb-grid-line)"
                strokeDasharray={tick === 0 ? undefined : '3 3'}
              />
              <text
                x={pad.left - 6}
                y={y + 3.5}
                textAnchor="end"
                fontSize="9.5"
                fill="var(--kb-axis-text)"
                style={{ fontVariantNumeric: 'tabular-nums' }}
              >
                {tick}
              </text>
            </g>
          );
        })}

        {xTicks.map((tick) => (
          <text
            key={tick}
            x={toX(tick)}
            y={height - 8}
            textAnchor="middle"
            fontSize="9.5"
            fill="var(--kb-axis-text)"
            style={{ fontVariantNumeric: 'tabular-nums' }}
          >
            {tick}
          </text>
        ))}

        {target !== null && (
          <line
            x1={pad.left}
            x2={width - pad.right}
            y1={toY(target)}
            y2={toY(target)}
            stroke="var(--kb-target-line)"
            strokeWidth="1.25"
            strokeDasharray="5 4"
          />
        )}

        {worm1.length > 1 && (
          <polyline
            fill="none"
            stroke={worm1Color}
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeLinejoin="round"
            points={toPolyline(worm1)}
          />
        )}

        {worm2.length > 1 && (
          <polyline
            fill="none"
            stroke={worm2Color}
            strokeWidth="2.75"
            strokeLinecap="round"
            strokeLinejoin="round"
            points={toPolyline(worm2)}
          />
        )}

        {worm1.length > 0 && (
          <circle
            cx={toX(worm1[worm1.length - 1].over)}
            cy={toY(worm1[worm1.length - 1].runs)}
            r="3.5"
            fill={worm1Color}
          />
        )}
        {worm2.length > 0 && (
          <circle
            cx={toX(worm2[worm2.length - 1].over)}
            cy={toY(worm2[worm2.length - 1].runs)}
            r="3.5"
            fill={worm2Color}
          />
        )}
      </svg>

      <div className="flex flex-wrap items-center gap-[var(--kb-space-4)] text-[11px]" style={{ color: 'var(--kb-text-secondary)' }}>
        {inn1 && (
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block w-3 h-0.5 rounded" style={{ backgroundColor: worm1Color }} aria-hidden="true" />
            {homeShort ? `${homeShort} (Inn 1)` : 'Innings 1'}
          </span>
        )}
        {inn2 && (
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block w-3 h-0.5 rounded" style={{ backgroundColor: worm2Color }} aria-hidden="true" />
            {awayShort ? `${awayShort} (Inn 2)` : 'Innings 2'}
          </span>
        )}
        {target !== null && (
          <span className="inline-flex items-center gap-1.5">
            <span
              className="inline-block w-3 border-t border-dashed"
              style={{ borderColor: 'var(--kb-target-line)' }}
              aria-hidden="true"
            />
            Target ({target})
          </span>
        )}
      </div>
    </section>
  );
}

export default function Charts({
  analytics,
  loading = false,
  error = '',
  onRetry,
  match = null,
}) {
  if (loading && !analytics) {
    return <ChartsSkeleton />;
  }

  if (error) {
    return (
      <div className="kb-notice flex flex-wrap items-center justify-between gap-[var(--kb-space-3)]" role="alert">
        <span>{error}</span>
        {onRetry && (
          <button
            type="button"
            onClick={onRetry}
            className="kb-btn-secondary"
            style={{ padding: 'var(--kb-space-1) var(--kb-space-3)', fontSize: '0.8125rem' }}
          >
            Retry
          </button>
        )}
      </div>
    );
  }

  if (analytics && analytics.available === false) {
    return (
      <div className="kb-surface-card p-[var(--kb-space-8)] text-center space-y-[var(--kb-space-2)]">
        <h2 className="text-lg font-bold tracking-tight" style={{ color: 'var(--kb-text)' }}>
          Charts unavailable
        </h2>
        <p className="text-sm" style={{ color: 'var(--kb-text-secondary)' }}>
          {analytics.reason || 'Charts require ball-by-ball data.'}
        </p>
      </div>
    );
  }

  const inn1 = analytics?.innings?.[1] ?? null;
  const inn2 = analytics?.innings?.[2] ?? null;
  const currentInnings = analytics?.currentInnings ?? 1;
  const active = currentInnings === 2 && inn2 ? inn2 : inn1;
  const hasAnyBalls = Boolean((inn1?.overs?.length ?? 0) > 0 || (inn2?.overs?.length ?? 0) > 0);

  if (!analytics || !hasAnyBalls) {
    return (
      <div className="kb-surface-card p-[var(--kb-space-8)] text-center space-y-[var(--kb-space-2)]">
        <h2 className="text-lg font-bold tracking-tight" style={{ color: 'var(--kb-text)' }}>
          Waiting for deliveries
        </h2>
        <p className="text-sm" style={{ color: 'var(--kb-text-secondary)' }}>
          Manhattan, Worm, and Run Rate charts will populate as soon as balls are bowled.
        </p>
      </div>
    );
  }

  const homeShort = match?.teams?.home?.shortName || '';
  const awayShort = match?.teams?.away?.shortName || '';

  return (
    <div className="space-y-[var(--kb-space-4)] min-w-0">
      {/* CRR / Projected Score (Inn 1 live) or Target / RRR (Inn 2 live) strip */}
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-[var(--kb-space-2)] sm:gap-[var(--kb-space-3)]">
        <div className="kb-surface-card p-[var(--kb-space-3)] sm:p-[var(--kb-space-4)]">
          <div className="text-[11px] font-semibold uppercase tracking-wider" style={{ color: 'var(--kb-text-secondary)' }}>
            Current RR
          </div>
          <div
            className="mt-1 text-xl sm:text-2xl font-extrabold"
            style={{ color: 'var(--kb-text)', fontVariantNumeric: 'tabular-nums' }}
          >
            {Number(active?.currentRunRate ?? 0).toFixed(2)}
          </div>
          <div className="text-[11px] mt-0.5" style={{ color: 'var(--kb-text-muted)', fontVariantNumeric: 'tabular-nums' }}>
            Inn {currentInnings} · {formatOversFromLegal(active?.legalBalls)} ov
          </div>
        </div>

        {currentInnings === 1 ? (
          <div className="kb-surface-card p-[var(--kb-space-3)] sm:p-[var(--kb-space-4)]">
            <div className="text-[11px] font-semibold uppercase tracking-wider" style={{ color: 'var(--kb-text-secondary)' }}>
              Projected (20 ov)
            </div>
            <div
              className="mt-1 text-xl sm:text-2xl font-extrabold"
              style={{ color: 'var(--kb-text)', fontVariantNumeric: 'tabular-nums' }}
            >
              {active?.projectedScore !== null && active?.projectedScore !== undefined
                ? active.projectedScore
                : '—'}
            </div>
            <div className="text-[11px] mt-0.5" style={{ color: 'var(--kb-text-muted)' }}>
              At current run rate
            </div>
          </div>
        ) : (
          <div className="kb-surface-card p-[var(--kb-space-3)] sm:p-[var(--kb-space-4)]">
            <div className="text-[11px] font-semibold uppercase tracking-wider" style={{ color: 'var(--kb-text-secondary)' }}>
              Required RR
            </div>
            <div
              className="mt-1 text-xl sm:text-2xl font-extrabold"
              style={{ color: 'var(--kb-text)', fontVariantNumeric: 'tabular-nums' }}
            >
              {active?.requiredRunRate !== null && active?.requiredRunRate !== undefined
                ? Number(active.requiredRunRate).toFixed(2)
                : '—'}
            </div>
            <div className="text-[11px] mt-0.5" style={{ color: 'var(--kb-text-muted)', fontVariantNumeric: 'tabular-nums' }}>
              {active?.target !== null ? `Target ${active.target}` : 'Chasing'}
            </div>
          </div>
        )}

        <div className="kb-surface-card p-[var(--kb-space-3)] sm:p-[var(--kb-space-4)] col-span-2 sm:col-span-1">
          <div className="text-[11px] font-semibold uppercase tracking-wider" style={{ color: 'var(--kb-text-secondary)' }}>
            Score
          </div>
          <div
            className="mt-1 text-xl sm:text-2xl font-extrabold"
            style={{ color: 'var(--kb-text)', fontVariantNumeric: 'tabular-nums' }}
          >
            {active?.runs ?? 0}/{active?.wickets ?? 0}
          </div>
          <div className="text-[11px] mt-0.5" style={{ color: 'var(--kb-text-muted)' }}>
            {active?.overs?.length ?? 0} over{(active?.overs?.length ?? 0) === 1 ? '' : 's'} tracked
          </div>
        </div>
      </div>

      <ManhattanChart
        overs={active?.overs ?? []}
        inningsLabel={`Innings ${currentInnings}`}
      />

      <WormChart
        inn1={inn1}
        inn2={inn2}
        homeShort={homeShort}
        awayShort={awayShort}
        currentInnings={currentInnings}
      />
    </div>
  );
}
