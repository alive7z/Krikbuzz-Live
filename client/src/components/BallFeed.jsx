import { useMemo, useState } from 'react';
import { groupBallsByOver } from '../utils/matchState.js';

const DEFAULT_VISIBLE_OVERS = 3;

function getBadgeMeta(ball) {
  if (ball.wicket) {
    return {
      label: 'W',
      style: {
        backgroundColor: 'var(--kb-wicket-red)',
        color: 'var(--kb-text)',
      },
    };
  }

  if (ball.extraType === 'wide') {
    return {
      label: ball.runs > 1 ? `${ball.runs}Wd` : 'Wd',
      style: {
        backgroundColor: 'var(--kb-bg-elevated)',
        color: 'var(--kb-text-secondary)',
      },
    };
  }

  if (ball.extraType === 'noball') {
    return {
      label: ball.batRuns > 0 ? `${ball.runs}Nb` : 'Nb',
      style: {
        backgroundColor: 'var(--kb-bg-elevated)',
        color: 'var(--kb-text-secondary)',
      },
    };
  }

  if (ball.extraType === 'bye') {
    return {
      label: `${ball.runs}B`,
      style: {
        backgroundColor: 'var(--kb-bg-elevated)',
        color: 'var(--kb-text-secondary)',
      },
    };
  }

  if (ball.extraType === 'legbye') {
    return {
      label: `${ball.runs}Lb`,
      style: {
        backgroundColor: 'var(--kb-bg-elevated)',
        color: 'var(--kb-text-secondary)',
      },
    };
  }

  if (ball.runs === 6) {
    return {
      label: '6',
      style: {
        backgroundImage: 'var(--kb-accent-gradient)',
        color: 'var(--kb-text)',
      },
    };
  }

  if (ball.runs === 4) {
    return {
      label: '4',
      style: {
        backgroundColor: 'var(--kb-accent-blue)',
        color: 'var(--kb-text)',
      },
    };
  }

  return {
    label: String(ball.runs),
    style: {
      backgroundColor: 'var(--kb-card-hover)',
      color: ball.runs === 0 ? 'var(--kb-text-secondary)' : 'var(--kb-text)',
    },
  };
}

export default function BallFeed({ balls = [], loading = false, isRealData = false }) {
  const [showAllOvers, setShowAllOvers] = useState(false);

  const realBalls = useMemo(
    () =>
      (Array.isArray(balls) ? balls : []).filter(
        (b) =>
          b &&
          b.kind !== 'snapshot' &&
          b.batter &&
          b.batter !== '—' &&
          b.bowler &&
          b.bowler !== '—'
      ),
    [balls]
  );

  const overGroups = useMemo(() => groupBallsByOver(realBalls), [realBalls]);
  const visibleGroups = showAllOvers
    ? overGroups
    : overGroups.slice(0, DEFAULT_VISIBLE_OVERS);
  const hiddenOverCount = Math.max(0, overGroups.length - DEFAULT_VISIBLE_OVERS);

  if (loading && balls.length === 0) {
    return (
      <div className="space-y-[var(--kb-space-3)]" aria-busy="true" aria-label="Loading ball feed">
        {Array.from({ length: 4 }).map((_, i) => (
          <div
            key={i}
            className="kb-surface-card p-[var(--kb-space-4)] animate-pulse flex items-start gap-[var(--kb-space-3)]"
          >
            <div
              className="w-10 h-4 mt-2 rounded shrink-0"
              style={{ backgroundColor: 'rgba(148, 163, 184, 0.16)' }}
            />
            <div
              className="w-9 h-9 rounded-lg shrink-0"
              style={{ backgroundColor: 'rgba(148, 163, 184, 0.2)' }}
            />
            <div className="flex-1 space-y-2">
              <div
                className="h-3.5 w-36 rounded"
                style={{ backgroundColor: 'rgba(148, 163, 184, 0.18)' }}
              />
              <div
                className="h-4 w-full rounded"
                style={{ backgroundColor: 'rgba(148, 163, 184, 0.14)' }}
              />
            </div>
          </div>
        ))}
      </div>
    );
  }

  if (realBalls.length === 0) {
    return (
      <div
        className="kb-surface-card p-[var(--kb-space-8)] text-center"
        style={{ minHeight: '12rem' }}
      >
        <h2
          className="text-lg font-bold tracking-tight"
          style={{ color: 'var(--kb-text)' }}
        >
          {isRealData ? 'No ball-by-ball feed available' : 'No deliveries yet'}
        </h2>
        <p
          className="mt-[var(--kb-space-2)] text-sm"
          style={{ color: 'var(--kb-text-secondary)' }}
        >
          {isRealData
            ? "Ball-by-ball updates aren't provided for this match by the API."
            : 'Ball-by-ball updates will appear here in real time as soon as play starts.'}
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-[var(--kb-space-4)]">
      <div className="flex items-center justify-between px-1">
        <h2
          className="text-sm font-bold uppercase tracking-wider"
          style={{ color: 'var(--kb-text-secondary)' }}
        >
          Ball by Ball
        </h2>
        <span
          className="text-xs font-medium"
          style={{ color: 'var(--kb-text-muted)', fontVariantNumeric: 'tabular-nums' }}
        >
          {overGroups.length} over{overGroups.length === 1 ? '' : 's'}
        </span>
      </div>

      {visibleGroups.map((group) => (
        <section
          key={group.key}
          className="kb-surface-card overflow-hidden"
          aria-label={`Over ${group.over} summary`}
        >
          <header
            className="flex items-center justify-between gap-[var(--kb-space-2)] px-[var(--kb-space-4)] py-[var(--kb-space-3)] border-b"
            style={{
              backgroundColor: 'rgba(7, 10, 18, 0.35)',
              borderColor: 'var(--kb-border)',
            }}
          >
            <h3
              className="text-sm font-bold tracking-tight"
              style={{ color: 'var(--kb-text)', fontVariantNumeric: 'tabular-nums' }}
            >
              Over {group.over} · {group.runs} run{group.runs === 1 ? '' : 's'} · {group.wickets} wicket{group.wickets === 1 ? '' : 's'}
            </h3>
            <span
              className="text-[11px] font-semibold uppercase tracking-wider shrink-0"
              style={{ color: 'var(--kb-text-muted)' }}
            >
              Inn {group.innings}
            </span>
          </header>

          <ul className="divide-y list-none m-0 p-0" style={{ borderColor: 'var(--kb-border)' }}>
            {group.balls.map((ball) => {
              const badge = getBadgeMeta(ball);
              const isWideText = badge.label.length > 2;
              return (
                <li
                  key={ball.seq}
                  className="kb-panel-enter px-[var(--kb-space-3)] sm:px-[var(--kb-space-4)] py-[var(--kb-space-3)] flex items-start gap-[var(--kb-space-3)]"
                  style={{ borderColor: 'var(--kb-border)' }}
                >
                  <span
                    className="text-xs font-semibold pt-2 shrink-0 w-9 text-right"
                    style={{
                      color: 'var(--kb-text-secondary)',
                      fontVariantNumeric: 'tabular-nums',
                    }}
                  >
                    {ball.over}.{ball.ball}
                  </span>

                  <span
                    className={`inline-flex items-center justify-center shrink-0 rounded-lg font-extrabold ${
                      isWideText ? 'px-2 text-[11px]' : 'text-sm'
                    }`}
                    style={{
                      minWidth: '2.25rem',
                      height: '2.25rem',
                      fontVariantNumeric: 'tabular-nums',
                      ...badge.style,
                    }}
                  >
                    {badge.label}
                  </span>

                  <div className="min-w-0 flex-1">
                    <p
                      className="text-xs font-semibold truncate"
                      style={{ color: 'var(--kb-text-secondary)' }}
                    >
                      <span style={{ color: 'var(--kb-text)' }}>{ball.bowler}</span>
                      {' to '}
                      <span style={{ color: 'var(--kb-text)' }}>{ball.batter}</span>
                      {ball.wicket && (
                        <span className="kb-wicket-text ml-2 uppercase tracking-wider text-[11px]">
                          OUT
                        </span>
                      )}
                    </p>
                    <p
                      key={ball.commentary}
                      className="mt-1 text-sm leading-snug kb-commentary-fade"
                      style={{ color: 'var(--kb-text)' }}
                    >
                      {ball.commentary}
                    </p>
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      ))}

      {hiddenOverCount > 0 && (
        <div className="text-center">
          <button
            type="button"
            onClick={() => setShowAllOvers((prev) => !prev)}
            className="kb-btn-secondary"
            style={{ minHeight: '2.75rem' }}
          >
            {showAllOvers
              ? 'Show latest 3 overs'
              : `Show older overs (${hiddenOverCount} more)`}
          </button>
        </div>
      )}
    </div>
  );
}
