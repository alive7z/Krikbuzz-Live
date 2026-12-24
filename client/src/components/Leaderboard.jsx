export default function Leaderboard({
  leaderboard = [],
  user = null,
  loading = false,
  error = '',
  onRetry,
}) {
  if (error && leaderboard.length === 0) {
    return (
      <section
        className="kb-surface-card p-[var(--kb-space-6)] text-center space-y-[var(--kb-space-3)]"
        role="alert"
      >
        <h2
          className="text-lg font-bold tracking-tight"
          style={{ color: 'var(--kb-text)' }}
        >
          Leaderboard
        </h2>
        <p className="text-sm" style={{ color: 'var(--kb-notice-text)' }}>
          {error}
        </p>
        {onRetry && (
          <button
            type="button"
            onClick={onRetry}
            className="kb-btn-secondary"
            style={{ minHeight: '2.75rem' }}
          >
            Retry
          </button>
        )}
      </section>
    );
  }

  if (loading && leaderboard.length === 0) {
    return (
      <section
        className="kb-surface-card p-[var(--kb-space-4)] sm:p-[var(--kb-space-6)] space-y-[var(--kb-space-3)] animate-pulse"
        aria-busy="true"
        aria-label="Loading leaderboard"
      >
        <div
          className="h-5 w-36 rounded"
          style={{ backgroundColor: 'var(--kb-skeleton-strong)' }}
        />
        {Array.from({ length: 5 }).map((_, i) => (
          <div
            key={i}
            className="h-12 w-full rounded-lg"
            style={{ backgroundColor: 'var(--kb-skeleton)' }}
          />
        ))}
      </section>
    );
  }

  if (leaderboard.length === 0) {
    return (
      <section
        className="kb-surface-card p-[var(--kb-space-8)] text-center"
        style={{ minHeight: '14rem' }}
      >
        <h2
          className="text-lg font-bold tracking-tight"
          style={{ color: 'var(--kb-text)' }}
        >
          Leaderboard
        </h2>
        <p
          className="mt-[var(--kb-space-2)] text-sm"
          style={{ color: 'var(--kb-text-secondary)' }}
        >
          No points yet — predict the next over to get on the board!
        </p>
      </section>
    );
  }

  return (
    <section
      className="kb-surface-card p-[var(--kb-space-4)] sm:p-[var(--kb-space-6)] flex flex-col"
      aria-labelledby="leaderboard-heading"
    >
      <div className="flex items-center justify-between gap-[var(--kb-space-2)] mb-[var(--kb-space-4)]">
        <h2
          id="leaderboard-heading"
          className="text-lg font-bold tracking-tight"
          style={{ color: 'var(--kb-text)' }}
        >
          Leaderboard
        </h2>
        <span
          className="text-xs font-medium"
          style={{ color: 'var(--kb-text-muted)' }}
        >
          Top {leaderboard.length}
        </span>
      </div>

      <div className="flex-1 pb-4 overflow-x-auto kb-dark-scroll space-y-2" role="table" aria-label="Prediction leaderboard">
        {/* Column headers */}
        <div
          role="row"
          className="grid grid-cols-[2rem_minmax(0,1fr)_2.5rem_2rem_2.75rem] sm:grid-cols-[2.25rem_minmax(0,1fr)_2.75rem_2.25rem_3.25rem] items-center gap-x-2.5 sm:gap-x-3 px-3 pb-1 text-[10px] sm:text-[11px] font-semibold uppercase tracking-wider border-b"
          style={{ color: 'var(--kb-text-secondary)', borderColor: 'var(--kb-border)' }}
        >
          <span role="columnheader" className="text-center">#</span>
          <span role="columnheader">Fan</span>
          <span role="columnheader" className="text-right">Picks</span>
          <span role="columnheader" className="text-right">10s</span>
          <span role="columnheader" className="text-right">Pts</span>
        </div>

        {/* Spaced row blocks */}
        <div role="rowgroup" className="space-y-2 pt-1">
          {leaderboard.map((row) => {
            const isMe = Boolean(user?.id && row.userId === user.id);
            const isTop3 = row.rank <= 3;

            return (
              <div
                key={row.userId}
                role="row"
                className="grid grid-cols-[2rem_minmax(0,1fr)_2.5rem_2rem_2.75rem] sm:grid-cols-[2.25rem_minmax(0,1fr)_2.75rem_2.25rem_3.25rem] items-center gap-x-2.5 sm:gap-x-3 px-3 py-3 rounded-xl border"
                style={{
                  borderColor: isMe
                    ? 'var(--kb-bat-border)'
                    : isTop3
                      ? 'var(--kb-bowl-border)'
                      : 'var(--kb-border)',
                  backgroundColor: isMe
                    ? 'var(--kb-bat-tint)'
                    : isTop3
                      ? 'var(--kb-bowl-tint)'
                      : 'var(--kb-bg-elevated)',
                }}
              >
                <div
                  role="cell"
                  className="flex justify-center"
                  style={{ fontVariantNumeric: 'tabular-nums' }}
                >
                  <span
                    className="inline-flex items-center justify-center w-7 h-7 rounded-full text-xs font-bold shrink-0"
                    style={
                      row.rank === 1
                        ? {
                            backgroundImage: 'var(--kb-accent-gradient)',
                            color: 'var(--kb-on-accent)',
                          }
                        : isTop3
                          ? {
                              backgroundColor: 'var(--kb-bowl-tint)',
                              color: 'var(--kb-bowl-text)',
                              border: '1px solid var(--kb-bowl-border)',
                            }
                          : {
                              color: 'var(--kb-text-secondary)',
                            }
                    }
                  >
                    {row.rank}
                  </span>
                </div>

                <div role="cell" className="min-w-0 pr-1">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span
                      className="text-sm font-semibold truncate"
                      style={{ color: 'var(--kb-text)' }}
                      title={row.name}
                    >
                      {row.name}
                    </span>
                    {isMe && (
                      <span
                        className="shrink-0 text-[10px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded-full leading-none"
                        style={{
                          backgroundColor: 'var(--kb-bat-tint)',
                          border: '1px solid var(--kb-bat-border)',
                          color: 'var(--kb-bat-text)',
                        }}
                      >
                        You
                      </span>
                    )}
                    {row.currentStreak > 0 && (
                      <span
                        className="shrink-0 text-[10px] font-bold px-1.5 py-0.5 rounded-full leading-none"
                        title={`Current streak: ${row.currentStreak}`}
                        style={{
                          backgroundImage:
                            row.currentStreak >= 3
                              ? 'var(--kb-accent-gradient)'
                              : 'none',
                          backgroundColor:
                            row.currentStreak >= 3
                              ? 'transparent'
                              : 'var(--kb-skeleton)',
                          color: row.currentStreak >= 3 ? 'var(--kb-on-accent)' : 'var(--kb-text)',
                          fontVariantNumeric: 'tabular-nums',
                        }}
                      >
                        {row.currentStreak}x
                      </span>
                    )}
                  </div>
                  {Array.isArray(row.badges) && row.badges.length > 0 && (
                    <div className="flex flex-wrap gap-1 mt-1">
                      {row.badges.slice(0, 2).map((badge) => (
                        <span
                          key={badge}
                          className="inline-flex items-center text-[10px] font-semibold px-1.5 py-0.5 rounded-full whitespace-nowrap"
                          style={{
                            backgroundColor: 'var(--kb-bowl-tint)',
                            border: '1px solid var(--kb-bowl-border)',
                            color: 'var(--kb-bowl-text)',
                          }}
                        >
                          {badge}
                        </span>
                      ))}
                    </div>
                  )}
                </div>

                <span
                  role="cell"
                  className="text-sm text-right"
                  style={{ color: 'var(--kb-text-secondary)', fontVariantNumeric: 'tabular-nums' }}
                >
                  {row.predictionsCount}
                </span>

                <span
                  role="cell"
                  className="text-sm text-right"
                  style={{ color: 'var(--kb-text-secondary)', fontVariantNumeric: 'tabular-nums' }}
                >
                  {row.correctCount}
                </span>

                <span
                  role="cell"
                  className="text-base font-extrabold text-right"
                  style={{ color: 'var(--kb-text)', fontVariantNumeric: 'tabular-nums' }}
                >
                  {row.points}
                </span>
              </div>
            );
          })}
        </div>
      </div>

      <div
        className="mt-auto pt-3.5 border-t flex flex-wrap items-center justify-between gap-2 text-[11px] font-medium"
        style={{
          borderColor: 'var(--kb-border)',
          color: 'var(--kb-text-muted)',
        }}
      >
        <span>10 pts exact · 3 pts adjacent</span>
        <span>Updated live each over</span>
      </div>
    </section>
  );
}
