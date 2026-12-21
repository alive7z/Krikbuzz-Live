function formatUpdatedAgo(updatedAt) {
  if (!updatedAt) return '';
  const ts = new Date(updatedAt).getTime();
  if (Number.isNaN(ts)) return '';
  const mins = Math.max(0, Math.floor((Date.now() - ts) / 60_000));
  if (mins === 0) return 'Updated just now';
  return `Updated ${mins} min ago`;
}

export default function OtherMatchesRow({
  matches = [],
  updatedAt = null,
  loading = false,
}) {
  const updatedLabel = formatUpdatedAgo(updatedAt);

  return (
    <section
      className="space-y-[var(--kb-space-2)]"
      aria-label="Other matches"
    >
      <div className="flex items-center justify-between gap-[var(--kb-space-2)] px-1">
        <h2
          className="text-xs font-bold uppercase tracking-wider"
          style={{ color: 'var(--kb-text-secondary)' }}
        >
          Other matches
        </h2>
        {updatedLabel && (
          <span
            className="text-[11px] font-medium"
            style={{ color: 'var(--kb-text-muted)', fontVariantNumeric: 'tabular-nums' }}
          >
            {updatedLabel}
          </span>
        )}
      </div>

      {loading && matches.length === 0 ? (
        <div className="flex gap-[var(--kb-space-3)] overflow-x-auto pb-1 animate-pulse" aria-busy="true">
          {Array.from({ length: 2 }).map((_, i) => (
            <div
              key={i}
              className="kb-surface-card p-[var(--kb-space-3)] shrink-0"
              style={{ width: '16.5rem', height: '5.5rem' }}
            />
          ))}
        </div>
      ) : matches.length === 0 ? (
        <div
          className="kb-surface-card px-[var(--kb-space-4)] py-[var(--kb-space-3)] text-xs"
          style={{ color: 'var(--kb-text-muted)' }}
        >
          No other live matches right now.
        </div>
      ) : (
        <div className="flex gap-[var(--kb-space-3)] overflow-x-auto pb-1">
          {matches.map((m) => (
            <article
              key={m.id}
              className="kb-surface-card p-[var(--kb-space-3)] shrink-0 flex flex-col justify-between gap-1.5"
              style={{ width: '17rem' }}
            >
              <div className="flex items-center justify-between gap-2">
                <p
                  className="text-xs font-bold truncate"
                  style={{ color: 'var(--kb-text)' }}
                  title={m.name}
                >
                  {Array.isArray(m.teams) && m.teams.length > 0
                    ? m.teams.join(' vs ')
                    : m.name}
                </p>
                {m.matchType && (
                  <span
                    className="text-[10px] font-semibold uppercase shrink-0"
                    style={{ color: 'var(--kb-text-muted)' }}
                  >
                    {m.matchType}
                  </span>
                )}
              </div>

              {Array.isArray(m.score) && m.score.length > 0 ? (
                <div className="space-y-0.5">
                  {m.score.slice(0, 2).map((s, idx) => (
                    <p
                      key={idx}
                      className="text-xs font-semibold truncate"
                      style={{ color: 'var(--kb-text)', fontVariantNumeric: 'tabular-nums' }}
                    >
                      {s.runs}/{s.wickets} ({s.overs})
                      {s.inning ? (
                        <span className="ml-1.5 font-normal" style={{ color: 'var(--kb-text-muted)' }}>
                          {s.inning}
                        </span>
                      ) : null}
                    </p>
                  ))}
                </div>
              ) : (
                <p className="text-xs" style={{ color: 'var(--kb-text-muted)' }}>
                  Score not started
                </p>
              )}

              {m.status && (
                <p
                  className="text-[11px] truncate"
                  style={{ color: 'var(--kb-text-secondary)' }}
                  title={m.status}
                >
                  {m.status}
                </p>
              )}
            </article>
          ))}
        </div>
      )}
    </section>
  );
}
