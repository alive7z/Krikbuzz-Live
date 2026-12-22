import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

const FORMAT_TABS = [
  { key: 'all', label: 'All' },
  { key: 't20', label: 'T20' },
  { key: 'odi', label: 'ODI' },
  { key: 'test', label: 'Test' },
];

const FORMAT_ORDER = { t20: 0, odi: 1, test: 2, other: 3 };

function getFormatGroup(matchType) {
  const t = String(matchType ?? '').toLowerCase();
  if (t.includes('t20')) return 't20';
  if (t.includes('odi')) return 'odi';
  if (t.includes('test')) return 'test';
  return 'other';
}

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
  return { label: 'Finished', isLive: false };
}

function sortGroupedLiveFirst(matches) {
  const phaseRank = (m) => {
    if (m.matchStarted && !m.matchEnded) return 0;
    if (!m.matchStarted && !m.matchEnded) return 1;
    return 2;
  };
  return [...matches].sort((a, b) => {
    const fmtDiff =
      (FORMAT_ORDER[getFormatGroup(a.matchType)] ?? 3) -
      (FORMAT_ORDER[getFormatGroup(b.matchType)] ?? 3);
    if (fmtDiff !== 0) return fmtDiff;
    return phaseRank(a) - phaseRank(b);
  });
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
  const [formatFilter, setFormatFilter] = useState('all');
  const [canScrollLeft, setCanScrollLeft] = useState(false);
  const [canScrollRight, setCanScrollRight] = useState(false);
  const rowRef = useRef(null);
  const updatedLabel = formatUpdatedAgo(updatedAt);

  const formatCounts = useMemo(() => {
    const counts = { all: matches.length, t20: 0, odi: 0, test: 0 };
    for (const m of matches) {
      const grp = getFormatGroup(m.matchType);
      if (grp === 't20' || grp === 'odi' || grp === 'test') {
        counts[grp] += 1;
      }
    }
    return counts;
  }, [matches]);

  const sortedMatches = useMemo(() => {
    const subset =
      formatFilter === 'all'
        ? matches
        : matches.filter((m) => getFormatGroup(m.matchType) === formatFilter);
    return sortGroupedLiveFirst(subset);
  }, [matches, formatFilter]);

  function handleFormatChange(nextKey) {
    setFormatFilter(nextKey);
    if (rowRef.current) {
      rowRef.current.scrollLeft = 0;
    }
  }

  const updateScrollButtons = useCallback(() => {
    const el = rowRef.current;
    if (!el) {
      setCanScrollLeft(false);
      setCanScrollRight(false);
      return;
    }
    const maxScrollLeft = el.scrollWidth - el.clientWidth;
    setCanScrollLeft(el.scrollLeft > 2);
    setCanScrollRight(maxScrollLeft - el.scrollLeft > 2);
  }, []);

  useEffect(() => {
    updateScrollButtons();
    const el = rowRef.current;
    if (!el) return undefined;

    el.addEventListener('scroll', updateScrollButtons, { passive: true });
    window.addEventListener('resize', updateScrollButtons);
    const rafId = window.requestAnimationFrame(updateScrollButtons);

    return () => {
      window.cancelAnimationFrame(rafId);
      el.removeEventListener('scroll', updateScrollButtons);
      window.removeEventListener('resize', updateScrollButtons);
    };
  }, [sortedMatches.length, loading, updateScrollButtons]);

  function getScrollStep() {
    const el = rowRef.current;
    if (!el) return 284;
    const firstCard = el.querySelector('button');
    const cardWidth = firstCard ? firstCard.getBoundingClientRect().width : 272;
    const styles = window.getComputedStyle(el);
    const gap = parseFloat(styles.columnGap || styles.gap || '12') || 12;
    return Math.round(cardWidth + gap);
  }

  function getScrollBehavior() {
    if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      return 'auto';
    }
    return 'smooth';
  }

  function scrollByCard(direction) {
    const el = rowRef.current;
    if (!el) return;
    el.scrollBy({ left: direction * getScrollStep(), behavior: getScrollBehavior() });
  }

  function handleRowKeyDown(e) {
    const el = rowRef.current;
    if (!el) return;
    if (e.key === 'ArrowRight') {
      e.preventDefault();
      scrollByCard(1);
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      scrollByCard(-1);
    } else if (e.key === 'Home') {
      e.preventDefault();
      el.scrollTo({ left: 0, behavior: getScrollBehavior() });
    } else if (e.key === 'End') {
      e.preventDefault();
      el.scrollTo({ left: el.scrollWidth, behavior: getScrollBehavior() });
    }
  }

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

      {matches.length > 0 && (
        <div
          role="group"
          aria-label="Filter real matches by format"
          className="flex items-center gap-1.5 overflow-x-auto kb-no-scrollbar px-0.5 pb-0.5"
        >
          {FORMAT_TABS.map((tab) => {
            const active = formatFilter === tab.key;
            const count = formatCounts[tab.key] ?? 0;
            return (
              <button
                key={tab.key}
                type="button"
                aria-pressed={active}
                onClick={() => handleFormatChange(tab.key)}
                className="kb-focusable shrink-0 inline-flex items-center gap-1.5 rounded-full px-3 text-xs font-semibold whitespace-nowrap"
                style={{
                  minHeight: '2rem',
                  border: active
                    ? '1px solid transparent'
                    : '1px solid var(--kb-border-strong)',
                  backgroundImage: active ? 'var(--kb-accent-gradient)' : 'none',
                  backgroundColor: active ? 'transparent' : 'var(--kb-card)',
                  color: active ? 'var(--kb-on-accent)' : 'var(--kb-text-secondary)',
                  cursor: 'pointer',
                  transition: 'all var(--kb-transition-fast)',
                }}
              >
                <span>{tab.label}</span>
                <span
                  className="inline-flex items-center justify-center min-w-[1.1rem] px-1 rounded-full text-[10px] font-bold"
                  style={{
                    backgroundColor: active
                      ? 'var(--kb-badge-on-gradient-bg)'
                      : 'var(--kb-skeleton)',
                    color: active ? 'var(--kb-on-accent)' : 'var(--kb-text)',
                    fontVariantNumeric: 'tabular-nums',
                  }}
                >
                  {count}
                </span>
              </button>
            );
          })}
        </div>
      )}

      {loading && matches.length === 0 ? (
        <div
          className="flex gap-[var(--kb-space-3)] overflow-x-auto kb-no-scrollbar pb-3 animate-pulse"
          aria-busy="true"
        >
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
          {formatFilter === 'all'
            ? 'No other live matches right now.'
            : `No ${formatFilter.toUpperCase()} matches right now.`}
        </div>
      ) : (
        <div className="relative">
          <div
            ref={rowRef}
            role="region"
            aria-label="Real matches"
            tabIndex={0}
            onKeyDown={handleRowKeyDown}
            className="flex gap-[var(--kb-space-3)] overflow-x-auto kb-no-scrollbar snap-x snap-mandatory kb-focusable rounded-xl pt-0.5 px-0.5 pb-3"
          >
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
                  className="kb-surface-card kb-focusable snap-start p-[var(--kb-space-3)] shrink-0 flex flex-col justify-between gap-1.5 text-left"
                  style={{
                    width: '17rem',
                    cursor: 'pointer',
                    color: 'var(--kb-text)',
                    borderColor: isSelected ? 'var(--kb-focus)' : 'var(--kb-border)',
                    boxShadow: isSelected ? '0 0 0 1px var(--kb-bat-border)' : 'none',
                  }}
                >
                  <div className="flex items-center justify-between gap-2 w-full">
                    <span
                      className={phase.isLive ? 'kb-live-badge' : 'kb-status-pill'}
                      style={{ fontSize: '0.625rem', padding: '0.125rem 0.45rem' }}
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
                    className="text-xs font-bold truncate w-full leading-snug"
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
                          className="text-xs font-semibold truncate leading-snug"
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
                    <p className="text-xs leading-snug" style={{ color: 'var(--kb-text-muted)' }}>
                      Score not started
                    </p>
                  )}

                  {m.status && (
                    <p
                      className="text-[11px] truncate w-full leading-snug pb-0.5"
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

          {/* Soft right-edge fade when more cards exist off-screen */}
          {canScrollRight && (
            <div
              className="pointer-events-none absolute top-0 right-0 bottom-3 w-12 rounded-r-xl"
              style={{
                background: 'linear-gradient(to left, var(--kb-bg) 15%, transparent 100%)',
              }}
              aria-hidden="true"
            />
          )}

          {/* Desktop prev/next buttons (44px targets, disabled at ends) */}
          {(canScrollLeft || canScrollRight) && (
            <>
              <button
                type="button"
                onClick={() => scrollByCard(-1)}
                disabled={!canScrollLeft}
                aria-label="Scroll matches left"
                className="hidden md:inline-flex items-center justify-center w-11 h-11 rounded-full kb-focusable absolute left-2 top-1/2 -translate-y-1/2 z-10"
                style={{
                  backgroundColor: 'var(--kb-control-bg)',
                  border: '1px solid var(--kb-border-strong)',
                  color: 'var(--kb-text)',
                  opacity: canScrollLeft ? 1 : 0.35,
                  cursor: canScrollLeft ? 'pointer' : 'not-allowed',
                  boxShadow: 'var(--kb-control-shadow)',
                }}
              >
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="m15 18-6-6 6-6" />
                </svg>
              </button>

              <button
                type="button"
                onClick={() => scrollByCard(1)}
                disabled={!canScrollRight}
                aria-label="Scroll matches right"
                className="hidden md:inline-flex items-center justify-center w-11 h-11 rounded-full kb-focusable absolute right-2 top-1/2 -translate-y-1/2 z-10"
                style={{
                  backgroundColor: 'var(--kb-control-bg)',
                  border: '1px solid var(--kb-border-strong)',
                  color: 'var(--kb-text)',
                  opacity: canScrollRight ? 1 : 0.35,
                  cursor: canScrollRight ? 'pointer' : 'not-allowed',
                  boxShadow: 'var(--kb-control-shadow)',
                }}
              >
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="m9 18 6-6-6-6" />
                </svg>
              </button>
            </>
          )}
        </div>
      )}

      {selectedMatch && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-[var(--kb-space-4)]"
          style={{ backgroundColor: 'var(--kb-scrim)' }}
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
