import { useEffect, useMemo, useState } from 'react';
import {
  countBallFilters,
  filterBalls,
  groupBallsByOver,
} from '../utils/matchState.js';
import {
  getVoiceState,
  stopVoiceCommentary,
  subscribeVoiceState,
} from '../utils/voiceCommentary.js';

const DEFAULT_VISIBLE_OVERS = 2;
const LANG_STORAGE_KEY = 'krikbuzz_lang';

function readStoredLang() {
  if (typeof window === 'undefined' || !window.localStorage) return 'en';
  try {
    return window.localStorage.getItem(LANG_STORAGE_KEY) === 'hi' ? 'hi' : 'en';
  } catch {
    return 'en';
  }
}

const FILTER_CHIPS = [
  { key: 'all', label: 'All' },
  { key: 'wickets', label: 'Wickets', dotColor: 'var(--kb-wicket-red)' },
  { key: 'boundaries', label: '4s & 6s' },
  { key: 'extras', label: 'Extras' },
];

function getBadgeMeta(ball) {
  if (ball.wicket) {
    return {
      label: 'W',
      style: {
        backgroundColor: 'var(--kb-wicket-red)',
        color: 'var(--kb-on-accent)',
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
        color: 'var(--kb-on-accent)',
      },
    };
  }

  if (ball.runs === 4) {
    return {
      label: '4',
      style: {
        backgroundColor: 'var(--kb-four-bg)',
        color: 'var(--kb-four-text)',
        border: '1px solid var(--kb-four-border)',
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

export default function BallFeed({
  balls = [],
  loading = false,
  isRealData = false,
  matchKey = 'demo',
  onSpeakLatest = null,
}) {
  const [showAllOvers, setShowAllOvers] = useState(false);
  const [filterKey, setFilterKey] = useState('all');
  const [lang, setLang] = useState(readStoredLang);
  const [voiceState, setVoiceState] = useState(getVoiceState);

  useEffect(() => subscribeVoiceState(setVoiceState), []);

  function handleLangChange(nextLang) {
    setLang(nextLang);
    try {
      window.localStorage?.setItem(LANG_STORAGE_KEY, nextLang);
    } catch {
      // Ignore storage errors in private browsing.
    }
  }

  useEffect(() => {
    setFilterKey('all');
    setShowAllOvers(false);
  }, [matchKey]);

  const counts = useMemo(() => countBallFilters(balls), [balls]);
  const realBalls = useMemo(() => filterBalls(balls, 'all'), [balls]);
  const filteredBalls = useMemo(
    () => (filterKey === 'all' ? realBalls : filterBalls(realBalls, filterKey)),
    [realBalls, filterKey]
  );

  // Track total balls per innings:over so filtered headers show "showing M of N balls".
  const totalPerOver = useMemo(() => {
    const map = new Map();
    for (const g of groupBallsByOver(realBalls)) {
      map.set(g.key, g.balls.length);
    }
    return map;
  }, [realBalls]);

  const isFiltered = filterKey !== 'all';
  const overGroups = useMemo(() => groupBallsByOver(filteredBalls), [filteredBalls]);
  // Show every matching over when a filter is active.
  const visibleGroups =
    isFiltered || showAllOvers
      ? overGroups
      : overGroups.slice(0, DEFAULT_VISIBLE_OVERS);
  const hiddenOverCount = isFiltered
    ? 0
    : Math.max(0, overGroups.length - DEFAULT_VISIBLE_OVERS);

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
              style={{ backgroundColor: 'var(--kb-skeleton)' }}
            />
            <div
              className="w-9 h-9 rounded-lg shrink-0"
              style={{ backgroundColor: 'var(--kb-skeleton-strong)' }}
            />
            <div className="flex-1 space-y-2">
              <div
                className="h-3.5 w-36 rounded"
                style={{ backgroundColor: 'var(--kb-skeleton)' }}
              />
              <div
                className="h-4 w-full rounded"
                style={{ backgroundColor: 'var(--kb-skeleton)' }}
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
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 px-1">
        <div className="flex items-center justify-between gap-2">
          <h2
            className="text-sm font-bold uppercase tracking-wider"
            style={{ color: 'var(--kb-text-secondary)' }}
          >
            Ball by Ball
          </h2>
          <span
            className="sm:hidden text-xs font-medium"
            style={{ color: 'var(--kb-text-muted)', fontVariantNumeric: 'tabular-nums' }}
          >
            {overGroups.length} over{overGroups.length === 1 ? '' : 's'}
          </span>
        </div>

        <div className="flex items-center gap-2">
          {typeof onSpeakLatest === 'function' && (() => {
            const isLoading = voiceState.status === 'loading';
            const isPlaying = voiceState.status === 'playing';
            const isError = voiceState.status === 'error';
            const activeStyle = isPlaying
              ? {
                  backgroundImage: 'var(--kb-accent-gradient)',
                  backgroundColor: 'transparent',
                  border: '1px solid transparent',
                  color: 'var(--kb-on-accent)',
                  boxShadow: 'var(--kb-accent-glow)',
                }
              : isLoading
                ? {
                    backgroundColor: 'var(--kb-bat-tint)',
                    border: '1px solid var(--kb-bat-border)',
                    color: 'var(--kb-bat-text)',
                  }
                : isError
                  ? {
                      backgroundColor: 'var(--kb-wicket-tint)',
                      border: '1px solid var(--kb-wicket-border)',
                      color: 'var(--kb-wicket-red)',
                    }
                  : {
                      backgroundColor: 'var(--kb-bg-elevated)',
                      border: '1px solid var(--kb-border-strong)',
                      color: 'var(--kb-text)',
                    };

            return (
              <button
                type="button"
                onClick={() => {
                  if (isPlaying || isLoading) {
                    stopVoiceCommentary();
                    return;
                  }
                  onSpeakLatest(lang);
                }}
                aria-pressed={isPlaying || isLoading}
                aria-busy={isLoading}
                className="kb-focusable inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[11px] font-semibold active:scale-95 transition-all"
                style={{
                  minHeight: '2.15rem',
                  cursor: 'pointer',
                  ...activeStyle,
                }}
                aria-label={
                  isPlaying
                    ? 'Stop voice commentary'
                    : isLoading
                      ? 'Loading voice commentary'
                      : 'Speak latest ball commentary'
                }
              >
                {isLoading ? (
                  <>
                    <span className="kb-spinner" style={{ width: '0.75rem', height: '0.75rem' }} aria-hidden="true" />
                    <span>Loading…</span>
                  </>
                ) : isPlaying ? (
                  <>
                    <span aria-hidden="true">■</span>
                    <span>Stop</span>
                  </>
                ) : isError ? (
                  <>
                    <span aria-hidden="true">!</span>
                    <span>{voiceState.error || 'Unavailable'}</span>
                  </>
                ) : (
                  <>
                    <span aria-hidden="true">▶</span>
                    <span>Speak Latest</span>
                  </>
                )}
              </button>
            );
          })()}

          <div
            role="group"
            aria-label="Commentary language"
            className="inline-flex p-0.5 rounded-full"
            style={{
              backgroundColor: 'var(--kb-bg-elevated)',
              border: '1px solid var(--kb-border)',
            }}
          >
            {[
              { id: 'en', label: 'EN' },
              { id: 'hi', label: 'Hinglish' },
            ].map((opt) => {
              const active = lang === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => handleLangChange(opt.id)}
                  className="kb-focusable px-2.5 py-1 rounded-full text-[11px] font-semibold"
                  style={{
                    minHeight: '1.75rem',
                    border: 'none',
                    cursor: 'pointer',
                    backgroundImage: active ? 'var(--kb-accent-gradient)' : 'none',
                    backgroundColor: 'transparent',
                    color: active ? 'var(--kb-on-accent)' : 'var(--kb-text-secondary)',
                    transition: 'all var(--kb-transition-fast)',
                  }}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>

          <span
            className="hidden sm:inline text-xs font-medium"
            style={{ color: 'var(--kb-text-muted)', fontVariantNumeric: 'tabular-nums' }}
          >
            {overGroups.length} over{overGroups.length === 1 ? '' : 's'}
          </span>
        </div>
      </div>

      {/* Instant client-side filter chips (single-row scroll on 360px phones) */}
      {!isRealData && realBalls.length > 0 && (
        <div
          className="flex flex-nowrap overflow-x-auto kb-no-scrollbar sm:flex-wrap items-center gap-[var(--kb-space-2)] -mx-1 px-1 pb-0.5"
          role="group"
          aria-label="Filter deliveries"
        >
          {FILTER_CHIPS.map((chip) => {
            const isActive = filterKey === chip.key;
            const count = counts[chip.key] ?? 0;
            return (
              <button
                key={chip.key}
                type="button"
                aria-pressed={isActive}
                onClick={() => setFilterKey(chip.key)}
                className="kb-focusable shrink-0 inline-flex items-center gap-1.5 rounded-full px-3.5 text-xs font-semibold whitespace-nowrap"
                style={{
                  minHeight: '2.5rem',
                  border: isActive
                    ? '1px solid transparent'
                    : '1px solid var(--kb-border-strong)',
                  backgroundImage: isActive ? 'var(--kb-accent-gradient)' : 'none',
                  backgroundColor: isActive ? 'transparent' : 'var(--kb-card)',
                  color: isActive ? 'var(--kb-on-accent)' : 'var(--kb-text)',
                  cursor: 'pointer',
                  transition: 'all var(--kb-transition-fast)',
                }}
              >
                {chip.dotColor && (
                  <span
                    className="inline-block w-2 h-2 rounded-full shrink-0"
                    style={{ backgroundColor: chip.dotColor }}
                    aria-hidden="true"
                  />
                )}
                <span>{chip.label}</span>
                <span
                  className="inline-flex items-center justify-center min-w-[1.25rem] px-1.5 py-0.5 rounded-full text-[11px] font-bold"
                  style={{
                    backgroundColor: isActive
                      ? 'var(--kb-badge-on-gradient-bg)'
                      : 'var(--kb-skeleton)',
                    color: isActive ? 'var(--kb-on-accent)' : 'var(--kb-text)',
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

      {isFiltered && filteredBalls.length === 0 ? (
        <div className="kb-surface-card p-[var(--kb-space-8)] text-center space-y-[var(--kb-space-3)]">
          <h3 className="text-base font-bold" style={{ color: 'var(--kb-text)' }}>
            No matching deliveries
          </h3>
          <p className="text-sm" style={{ color: 'var(--kb-text-secondary)' }}>
            No {FILTER_CHIPS.find((c) => c.key === filterKey)?.label.toLowerCase()} in the current feed yet.
          </p>
          <button
            type="button"
            onClick={() => setFilterKey('all')}
            className="kb-btn-secondary"
            style={{ minHeight: '2.5rem' }}
          >
            Show All
          </button>
        </div>
      ) : null}

      {visibleGroups.map((group) => {
        const totalInOver = totalPerOver.get(group.key) ?? group.balls.length;
        return (
        <section
          key={group.key}
          className="kb-surface-card overflow-hidden"
          aria-label={`Over ${group.over} summary`}
        >
          <header
            className="flex items-center justify-between gap-[var(--kb-space-2)] px-[var(--kb-space-4)] py-[var(--kb-space-3)] border-b"
            style={{
              backgroundColor: 'var(--kb-surface-inset-soft)',
              borderColor: 'var(--kb-border)',
            }}
          >
            <h3
              className="text-sm font-bold tracking-tight"
              style={{ color: 'var(--kb-text)', fontVariantNumeric: 'tabular-nums' }}
            >
              {isFiltered
                ? `Over ${group.over} · showing ${group.balls.length} of ${totalInOver} ball${totalInOver === 1 ? '' : 's'}`
                : `Over ${group.over} · ${group.runs} run${group.runs === 1 ? '' : 's'} · ${group.wickets} wicket${group.wickets === 1 ? '' : 's'}`}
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
              const rowAccent = ball.wicket
                ? 'kb-wicket-row'
                : ball.batRuns === 6
                  ? 'kb-six-row'
                  : ball.batRuns === 4
                    ? 'kb-four-row'
                    : '';
              return (
                <li
                  key={ball.seq}
                  className={`kb-panel-enter px-[var(--kb-space-3)] sm:px-[var(--kb-space-4)] py-[var(--kb-space-3)] flex items-start gap-[var(--kb-space-3)] ${rowAccent}`}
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
                    {(() => {
                      const text =
                        lang === 'hi' && ball.commentaryHinglish
                          ? ball.commentaryHinglish
                          : ball.commentary;
                      return (
                        <p
                          key={`${lang}:${text}`}
                          className="mt-1 text-sm leading-snug kb-commentary-fade"
                          style={{ color: 'var(--kb-text)' }}
                        >
                          {text}
                        </p>
                      );
                    })()}
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
        );
      })}

      {hiddenOverCount > 0 && (
        <div className="text-center">
          <button
            type="button"
            onClick={() => setShowAllOvers((prev) => !prev)}
            className="kb-btn-secondary"
            style={{ minHeight: '2.75rem' }}
          >
            {showAllOvers
              ? 'Show latest 2 overs'
              : `Show older overs (${hiddenOverCount} more)`}
          </button>
        </div>
      )}
    </div>
  );
}
