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
        border: '1px solid var(--kb-border-strong)',
      },
    };
  }

  if (ball.extraType === 'noball') {
    return {
      label: ball.batRuns > 0 ? `${ball.runs}Nb` : 'Nb',
      style: {
        backgroundColor: 'var(--kb-bg-elevated)',
        color: 'var(--kb-text-secondary)',
        border: '1px solid var(--kb-border-strong)',
      },
    };
  }

  if (ball.extraType === 'bye') {
    return {
      label: `${ball.runs}B`,
      style: {
        backgroundColor: 'var(--kb-bg-elevated)',
        color: 'var(--kb-text-secondary)',
        border: '1px solid var(--kb-border-strong)',
      },
    };
  }

  if (ball.extraType === 'legbye') {
    return {
      label: `${ball.runs}Lb`,
      style: {
        backgroundColor: 'var(--kb-bg-elevated)',
        color: 'var(--kb-text-secondary)',
        border: '1px solid var(--kb-border-strong)',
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
      border: '1px solid var(--kb-border)',
    },
  };
}

export default function BallFeed({ balls = [], loading = false }) {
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

  if (balls.length === 0) {
    return (
      <div
        className="kb-surface-card p-[var(--kb-space-8)] text-center"
        style={{ minHeight: '12rem' }}
      >
        <h2
          className="text-lg font-bold tracking-tight"
          style={{ color: 'var(--kb-text)' }}
        >
          No deliveries yet
        </h2>
        <p
          className="mt-[var(--kb-space-2)] text-sm"
          style={{ color: 'var(--kb-text-secondary)' }}
        >
          Ball-by-ball updates will appear here in real time as soon as play starts.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-[var(--kb-space-3)]">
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
          {balls.length} recent
        </span>
      </div>

      <ul className="space-y-[var(--kb-space-3)] list-none m-0 p-0">
        {balls.map((ball) => {
          const badge = getBadgeMeta(ball);
          const isWideText = badge.label.length > 2;
          return (
            <li
              key={ball.seq}
              className="kb-surface-card kb-panel-enter p-[var(--kb-space-3)] sm:p-[var(--kb-space-4)] flex items-start gap-[var(--kb-space-3)]"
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
    </div>
  );
}
