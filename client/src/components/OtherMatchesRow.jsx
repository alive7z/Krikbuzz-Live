import { useEffect, useState } from 'react';

function formatUpdatedAgo(updatedAt) {
  if (!updatedAt) return '';
  const ts = new Date(updatedAt).getTime();
  if (Number.isNaN(ts)) return '';
  const mins = Math.max(0, Math.floor((Date.now() - ts) / 60_000));
  if (mins === 0) return 'Updated just now';
  return `Updated ${mins} min ago`;
}

function getMatchPhase(match) {
  if (match.matchStarted && !match.matchEnded) {
    return { label: 'LIVE', isLive: true };
  }
  if (!match.matchStarted && !match.matchEnded) {
    return { label: 'Upcoming', isLive: false };
  }
  return { label: 'Final', isLive: false };
}

function sortLiveFirst(matches) {
  const rank = (m) => {
    if (m.matchStarted && !m.matchEnded) return 0;
    if (!m.matchStarted && !m.matchEnded) return 1;
    return 2;
  };
  return [...matches].sort((a, b) => rank(a) - rank(b));
}

function formatDateTime(raw) {
  if (!raw) return '';
  const dt = new Date(raw);
  if (Number.isNaN(dt.getTime())) return String(raw);
  return dt.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export default function OtherMatchesRow({
  matches = [],
  updatedAt = null,
  loading = false,
  selectedExternalId = null,
  onSelectMatch = null,
  onBackToDemo = null,
}) {
  const [selectedMatch, setSelectedMatch] = useState(null);
  const updatedLabel = formatUpdatedAgo(updatedAt);
  const sortedMatches = sortLiveFirst(matches);

  useEffect(() => {
    if (!selectedMatch) return undefined;
    const onKeyDown = (e) => {
      if (e.key === 'Escape') setSelectedMatch(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedMatch]);

  return (
    <section
      className="space-y-[var(--kb-space-2)]"
      aria-label="Real Matches"
    >
      <div className="flex flex-wrap items-center justify-between gap-[var(--kb-space-2)] px-1">
        <div className="flex items-center gap-[var(--kb-space-2)]">
          <h2
            className="text-xs font-bold uppercase tracking-wider"
            style={{ color: 'var(--kb-text-secondary)' }}
          >
            Real Matches
          </h2>
          {selectedExternalId && onBackToDemo && (
            <button
              type="button"
              onClick={onBackToDemo}
              className="kb-btn-secondary kb-focusable"
              style={{
                padding: '0.2rem 0.65rem',
                fontSize: '0.75rem',
                minHeight: '1.75rem',
              }}
            >
              Back to Demo Live
            </button>
          )}
        </div>
        {updatedLabel && (
          <span
            className="text-[11px] font-medium"
            style={{ color: 'var(--kb-text-muted)', fontVariantNumeric: 'tabular-nums' }}
          >
            {updatedLabel}
          </span>
        )}
      </div>

      {loading && sortedMatches.length === 0 ? (
        <div className="flex gap-[var(--kb-space-3)] overflow-x-auto pb-1 animate-pulse" aria-busy="true">
          {Array.from({ length: 2 }).map((_, i) => (
            <div
              key={i}
              className="kb-surface-card p-[var(--kb-space-3)] shrink-0"
              style={{ width: '16.5rem', height: '5.5rem' }}
            />
          ))}
        </div>
      ) : sortedMatches.length === 0 ? (
        <div
          className="kb-surface-card px-[var(--kb-space-4)] py-[var(--kb-space-3)] text-xs"
          style={{ color: 'var(--kb-text-muted)' }}
        >
          No other live matches right now.
        </div>
      ) : (
        <div className="flex gap-[var(--kb-space-3)] overflow-x-auto pb-1">
          {sortedMatches.map((m) => {
            const phase = getMatchPhase(m);
            const title =
              Array.isArray(m.teams) && m.teams.length > 0
                ? m.teams.join(' vs ')
                : m.name;

            const isSelected = Boolean(selectedExternalId && m.id === selectedExternalId);
            return (
              <button
                key={m.id}
                type="button"
                onClick={() => {
                  if (onSelectMatch) {
                    onSelectMatch(m);
                  } else {
                    setSelectedMatch(m);
                  }
                }}
                aria-pressed={onSelectMatch ? isSelected : undefined}
                aria-label={`${onSelectMatch ? 'Show match' : 'View details for'} ${title}`}
                className="kb-surface-card kb-focusable p-[var(--kb-space-3)] shrink-0 flex flex-col justify-between gap-1.5 text-left"
                style={{
                  width: '17rem',
                  cursor: 'pointer',
                  color: 'var(--kb-text)',
                  borderColor: isSelected ? 'var(--kb-focus)' : 'var(--kb-border)',
                  boxShadow: isSelected ? '0 0 0 1px rgba(96, 165, 250, 0.35)' : 'none',
                }}
              >
                <div className="flex items-center justify-between gap-2 w-full">
                  <span
                    className={phase.isLive ? 'kb-live-badge' : 'kb-status-pill'}
                    style={
                      phase.isLive
                        ? { fontSize: '0.625rem', padding: '0.125rem 0.45rem' }
                        : { fontSize: '0.625rem', padding: '0.125rem 0.45rem' }
                    }
                  >
                    {phase.isLive && <span className="kb-live-dot" aria-hidden="true" />}
                    {phase.label}
                  </span>
                  {m.matchType && (
                    <span
                      className="text-[10px] font-semibold uppercase shrink-0"
                      style={{ color: 'var(--kb-text-muted)' }}
                    >
                      {m.matchType}
                    </span>
                  )}
                </div>

                <p
                  className="text-xs font-bold truncate w-full"
                  style={{ color: 'var(--kb-text)' }}
                  title={m.name}
                >
                  {title}
                </p>

                {Array.isArray(m.score) && m.score.length > 0 ? (
                  <div className="space-y-0.5 w-full">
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
                    className="text-[11px] truncate w-full"
                    style={{ color: 'var(--kb-text-secondary)' }}
                    title={m.status}
                  >
                    {m.status}
                  </p>
                )}
              </button>
            );
          })}
        </div>
      )}

      {selectedMatch && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-[var(--kb-space-4)]"
          style={{ backgroundColor: 'rgba(2, 6, 23, 0.78)' }}
          onClick={() => setSelectedMatch(null)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="other-match-detail-title"
            className="kb-surface-card w-full p-[var(--kb-space-5)] space-y-[var(--kb-space-4)]"
            style={{
              maxWidth: '28rem',
              backgroundColor: 'var(--kb-card)',
              borderColor: 'var(--kb-border-strong)',
            }}
            onClick={(e) => e.stopPropagation()}
          >
            {(() => {
              const phase = getMatchPhase(selectedMatch);
              const dateLabel = formatDateTime(selectedMatch.dateTimeGMT);
              return (
                <>
                  <div className="flex items-start justify-between gap-[var(--kb-space-3)]">
                    <div className="space-y-1.5 min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className={phase.isLive ? 'kb-live-badge' : 'kb-status-pill'}>
                          {phase.isLive && <span className="kb-live-dot" aria-hidden="true" />}
                          {phase.label}
                        </span>
                        {selectedMatch.matchType && (
                          <span
                            className="text-[11px] font-semibold uppercase"
                            style={{ color: 'var(--kb-text-muted)' }}
                          >
                            {selectedMatch.matchType}
                          </span>
                        )}
                      </div>
                      <h3
                        id="other-match-detail-title"
                        className="text-base font-extrabold leading-snug"
                        style={{ color: 'var(--kb-text)', overflowWrap: 'anywhere' }}
                      >
                        {selectedMatch.name ||
                          (Array.isArray(selectedMatch.teams)
                            ? selectedMatch.teams.join(' vs ')
                            : 'Match details')}
                      </h3>
                    </div>
                    <button
                      type="button"
                      onClick={() => setSelectedMatch(null)}
                      className="kb-btn-secondary shrink-0"
                      style={{
                        padding: 'var(--kb-space-1) var(--kb-space-3)',
                        fontSize: '0.8125rem',
                        minHeight: '2.25rem',
                      }}
                    >
                      Close
                    </button>
                  </div>

                  {Array.isArray(selectedMatch.score) && selectedMatch.score.length > 0 ? (
                    <div
                      className="space-y-[var(--kb-space-2)] p-[var(--kb-space-3)]"
                      style={{
                        backgroundColor: 'var(--kb-bg-elevated)',
                        borderRadius: 'var(--kb-radius-md)',
                        border: '1px solid var(--kb-border)',
                      }}
                    >
                      {selectedMatch.score.map((s, idx) => (
                        <div
                          key={idx}
                          className="flex items-baseline justify-between gap-3"
                        >
                          <span
                            className="text-xs font-medium min-w-0 truncate"
                            style={{ color: 'var(--kb-text-secondary)' }}
                          >
                            {s.inning || `Innings ${idx + 1}`}
                          </span>
                          <span
                            className="text-sm font-bold shrink-0"
                            style={{ color: 'var(--kb-text)', fontVariantNumeric: 'tabular-nums' }}
                          >
                            {s.runs}/{s.wickets} ({s.overs})
                          </span>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="text-sm" style={{ color: 'var(--kb-text-muted)' }}>
                      Score not started yet.
                    </p>
                  )}

                  {selectedMatch.status && (
                    <p
                      className="text-sm font-semibold"
                      style={{ color: 'var(--kb-text)', overflowWrap: 'anywhere' }}
                    >
                      {selectedMatch.status}
                    </p>
                  )}

                  <dl className="space-y-1.5 text-xs">
                    {selectedMatch.venue && (
                      <div className="flex gap-2">
                        <dt style={{ color: 'var(--kb-text-muted)' }}>Venue:</dt>
                        <dd
                          style={{ color: 'var(--kb-text-secondary)', overflowWrap: 'anywhere' }}
                        >
                          {selectedMatch.venue}
                        </dd>
                      </div>
                    )}
                    {dateLabel && (
                      <div className="flex gap-2">
                        <dt style={{ color: 'var(--kb-text-muted)' }}>Start:</dt>
                        <dd
                          style={{ color: 'var(--kb-text-secondary)', fontVariantNumeric: 'tabular-nums' }}
                        >
                          {dateLabel}
                        </dd>
                      </div>
                    )}
                    {updatedLabel && (
                      <div className="flex gap-2">
                        <dt style={{ color: 'var(--kb-text-muted)' }}>Cache:</dt>
                        <dd
                          style={{ color: 'var(--kb-text-muted)', fontVariantNumeric: 'tabular-nums' }}
                        >
                          {updatedLabel}
                        </dd>
                      </div>
                    )}
                  </dl>
                </>
              );
            })()}
          </div>
        </div>
      )}
    </section>
  );
}
