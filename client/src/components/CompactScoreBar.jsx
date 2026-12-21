function getMiniDotStyle(ball) {
  if (ball.wicket) {
    return {
      label: 'W',
      style: { backgroundColor: 'var(--kb-wicket-red)', color: 'var(--kb-text)' },
    };
  }
  if (ball.extraType === 'wide') {
    return {
      label: ball.runs > 1 ? `${ball.runs}Wd` : 'Wd',
      style: {
        backgroundColor: 'var(--kb-card)',
        color: 'var(--kb-text-secondary)',
      },
    };
  }
  if (ball.extraType === 'noball') {
    return {
      label: ball.batRuns > 0 ? `${ball.runs}Nb` : 'Nb',
      style: {
        backgroundColor: 'var(--kb-card)',
        color: 'var(--kb-text-secondary)',
      },
    };
  }
  if (ball.extraType === 'bye' || ball.extraType === 'legbye') {
    return {
      label: `${ball.runs}${ball.extraType === 'bye' ? 'B' : 'Lb'}`,
      style: {
        backgroundColor: 'var(--kb-card)',
        color: 'var(--kb-text-secondary)',
      },
    };
  }
  if (ball.runs === 6) {
    return {
      label: '6',
      style: { backgroundImage: 'var(--kb-accent-gradient)', color: 'var(--kb-text)' },
    };
  }
  if (ball.runs === 4) {
    return {
      label: '4',
      style: { backgroundColor: 'var(--kb-accent-blue)', color: 'var(--kb-text)' },
    };
  }
  if (ball.runs === 0) {
    return {
      label: '•',
      style: { backgroundColor: 'var(--kb-card)', color: 'var(--kb-text-muted)' },
    };
  }
  return {
    label: String(ball.runs),
    style: { backgroundColor: 'var(--kb-card-hover)', color: 'var(--kb-text)' },
  };
}

export default function CompactScoreBar({
  visible,
  match,
  currentOverBalls = [],
}) {
  if (!match) return null;

  const score = match.score ?? { runs: 0, wickets: 0, overs: '0.0', runRate: 0 };
  const homeShort = match.teams?.home?.shortName ?? '';
  const awayShort = match.teams?.away?.shortName ?? '';

  return (
    <div
      aria-label="Compact live score bar"
      aria-hidden={!visible}
      className="fixed inset-x-0 z-20 border-b backdrop-blur-md"
      style={{
        top: 'var(--kb-header-height)',
        maxHeight: '64px',
        height: '56px',
        backgroundColor: 'rgba(11, 18, 36, 0.94)',
        borderColor: 'var(--kb-border)',
        opacity: visible ? 1 : 0,
        transform: visible ? 'translateY(0)' : 'translateY(-100%)',
        pointerEvents: visible ? 'auto' : 'none',
        transition: 'opacity var(--kb-transition-fast), transform var(--kb-transition-fast)',
      }}
    >
      <div
        className="mx-auto w-full h-full flex items-center justify-between gap-[var(--kb-space-2)] sm:gap-[var(--kb-space-4)] px-[var(--kb-space-3)] sm:px-[var(--kb-space-6)]"
        style={{ maxWidth: 'var(--kb-max-width)' }}
      >
        <div className="flex items-center gap-[var(--kb-space-2)] sm:gap-[var(--kb-space-3)] min-w-0 shrink-0">
          <span
            className="hidden sm:inline text-xs font-semibold uppercase tracking-wide"
            style={{ color: 'var(--kb-text-secondary)' }}
          >
            {homeShort} v {awayShort}
          </span>
          <span
            className="text-lg font-extrabold tracking-tight"
            style={{ color: 'var(--kb-text)', fontVariantNumeric: 'tabular-nums' }}
          >
            {score.runs}/{score.wickets}
          </span>
          <span
            className="text-xs font-semibold"
            style={{ color: 'var(--kb-text-secondary)', fontVariantNumeric: 'tabular-nums' }}
          >
            ({score.overs})
          </span>
          <span
            className="text-xs font-medium"
            style={{ color: 'var(--kb-text-muted)', fontVariantNumeric: 'tabular-nums' }}
          >
            RR {Number(score.runRate ?? 0).toFixed(2)}
          </span>
        </div>

        <div
          className="flex items-center gap-1.5 overflow-x-auto min-w-0"
          aria-label="Current over deliveries"
        >
          {currentOverBalls.map((ball) => {
            const { label, style } = getMiniDotStyle(ball);
            return (
              <span
                key={ball.seq}
                className={`inline-flex items-center justify-center shrink-0 rounded-full font-bold ${
                  label.length > 2 ? 'px-1.5 text-[10px]' : 'text-[10px]'
                }`}
                style={{
                  minWidth: '1.5rem',
                  height: '1.5rem',
                  fontVariantNumeric: 'tabular-nums',
                  ...style,
                }}
              >
                {label}
              </span>
            );
          })}
        </div>
      </div>
    </div>
  );
}
