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
          style={{ backgroundColor: 'rgba(148, 163, 184, 0.2)' }}
        />
        {Array.from({ length: 5 }).map((_, i) => (
          <div
            key={i}
            className="h-12 w-full rounded-lg"
            style={{ backgroundColor: 'rgba(148, 163, 184, 0.12)' }}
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

      <div className="overflow-x-auto">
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
                      ? 'rgba(37, 99, 235, 0.16)'
                      : isTop3
                        ? 'rgba(99, 102, 241, 0.07)'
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
                              color: 'var(--kb-text)',
                            }
                          : isTop3
                            ? {
                                backgroundColor: 'rgba(59, 130, 246, 0.22)',
                                color: 'var(--kb-text)',
                                border: '1px solid rgba(96, 165, 250, 0.4)',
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
                    <span className="truncate inline-block max-w-[7.5rem] sm:max-w-[12rem] align-bottom">
                      {row.name}
                    </span>
                    {isMe && (
                      <span
                        className="ml-2 text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full"
                        style={{
                          backgroundColor: 'rgba(59, 130, 246, 0.25)',
                          color: 'var(--kb-text)',
                        }}
                      >
                        You
                      </span>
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
