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
      className="kb-surface-card p-[var(--kb-space-4)] sm:p-[var(--kb-space-6)]"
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

      <div className="overflow-x-auto kb-dark-scroll">
        <table className="w-full text-left border-collapse">
          <thead>
            <tr
              className="text-[11px] font-semibold uppercase tracking-wider border-b"
              style={{ color: 'var(--kb-text-secondary)', borderColor: 'var(--kb-border)' }}
            >
              <th className="py-2 pr-2 w-12">Rank</th>
              <th className="py-2 px-2">Fan</th>
              <th className="py-2 px-2 text-right">Picks</th>
              <th className="py-2 px-2 text-right">10s</th>
              <th className="py-2 pl-2 text-right">Points</th>
            </tr>
          </thead>
          <tbody>
            {leaderboard.map((row) => {
              const isMe = Boolean(user?.id && row.userId === user.id);
              const isTop3 = row.rank <= 3;

              return (
                <tr
                  key={row.userId}
                  className="border-b last:border-b-0"
                  style={{
                    borderColor: 'var(--kb-border)',
                    backgroundColor: isMe
                      ? 'var(--kb-bat-tint)'
                      : isTop3
                        ? 'var(--kb-bowl-tint)'
                        : 'transparent',
                  }}
                >
                  <td
                    className="py-3 pr-2 text-sm font-bold"
                    style={{ fontVariantNumeric: 'tabular-nums' }}
                  >
                    <span
                      className="inline-flex items-center justify-center w-7 h-7 rounded-full text-xs"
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
                  </td>
                  <td className="py-3 px-2 text-sm font-semibold min-w-[6.5rem]" style={{ color: 'var(--kb-text)' }}>
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className="truncate max-w-[6rem] sm:max-w-[11rem]">
                        {row.name}
                      </span>
                      {isMe && (
                        <span
                          className="shrink-0 text-[10px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded-full"
                          style={{
                            backgroundColor: 'var(--kb-bat-tint)',
                            color: 'var(--kb-bat-text)',
                          }}
                        >
                          You
                        </span>
                      )}
                      {row.currentStreak > 0 && (
                        <span
                          className="shrink-0 text-[10px] font-bold px-1.5 py-0.5 rounded-full"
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
                  </td>
                  <td
                    className="py-3 px-2 text-sm text-right"
                    style={{ color: 'var(--kb-text-secondary)', fontVariantNumeric: 'tabular-nums' }}
                  >
                    {row.predictionsCount}
                  </td>
                  <td
                    className="py-3 px-2 text-sm text-right"
                    style={{ color: 'var(--kb-text-secondary)', fontVariantNumeric: 'tabular-nums' }}
                  >
                    {row.correctCount}
                  </td>
                  <td
                    className="py-3 pl-2 text-base font-extrabold text-right"
                    style={{ color: 'var(--kb-text)', fontVariantNumeric: 'tabular-nums' }}
                  >
                    {row.points}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
