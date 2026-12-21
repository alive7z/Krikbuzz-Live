function parseOversToLegalBalls(oversStr) {
  if (typeof oversStr !== 'string') return 0;
  const [oversPart, ballsPart] = oversStr.split('.');
  const overs = Number(oversPart);
  const balls = Number(ballsPart ?? 0);
  if (!Number.isFinite(overs) || !Number.isFinite(balls)) return 0;
  return Math.max(0, overs * 6 + balls);
}

function getBallCircleStyle(ball) {
  if (ball.wicket) {
    return {
      label: 'W',
      style: {
        backgroundColor: 'var(--kb-wicket-red)',
        color: 'var(--kb-text)',
        border: '1px solid transparent',
      },
    };
  }

  if (ball.extraType === 'wide') {
    const label = ball.runs > 1 ? `${ball.runs}Wd` : 'Wd';
    return {
      label,
      style: {
        backgroundColor: 'var(--kb-bg-elevated)',
        color: 'var(--kb-text-secondary)',
        border: '1px solid var(--kb-border-strong)',
      },
    };
  }

  if (ball.extraType === 'noball') {
    const label = ball.batRuns > 0 ? `${ball.runs}Nb` : 'Nb';
    return {
      label,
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
        border: '1px solid transparent',
      },
    };
  }

  if (ball.runs === 4) {
    return {
      label: '4',
      style: {
        backgroundColor: 'var(--kb-accent-blue)',
        color: 'var(--kb-text)',
        border: '1px solid transparent',
      },
    };
  }

  if (ball.runs === 0) {
    return {
      label: '•',
      style: {
        backgroundColor: 'var(--kb-bg-elevated)',
        color: 'var(--kb-text-muted)',
        border: '1px solid var(--kb-border-strong)',
      },
    };
  }

  return {
    label: String(ball.runs),
    style: {
      backgroundColor: 'var(--kb-card-hover)',
      color: 'var(--kb-text)',
      border: '1px solid var(--kb-border-strong)',
    },
  };
}

export function ScoreboardSkeleton() {
  return (
    <section
      className="kb-stage p-[var(--kb-space-4)] sm:p-[var(--kb-space-6)] md:p-[var(--kb-space-8)] animate-pulse"
      aria-label="Loading scoreboard"
      aria-busy="true"
      style={{ minHeight: '13.5rem' }}
    >
      <div className="flex items-center justify-between gap-[var(--kb-space-3)]">
        <div
          className="h-6 w-20 rounded-full"
          style={{ backgroundColor: 'rgba(148, 163, 184, 0.18)' }}
        />
        <div
          className="h-5 w-24 rounded-full"
          style={{ backgroundColor: 'rgba(148, 163, 184, 0.14)' }}
        />
      </div>
      <div className="mt-[var(--kb-space-5)] flex flex-col md:flex-row md:items-end justify-between gap-[var(--kb-space-4)]">
        <div className="space-y-[var(--kb-space-3)]">
          <div
            className="h-4 w-44 rounded"
            style={{ backgroundColor: 'rgba(148, 163, 184, 0.16)' }}
          />
          <div
            className="h-12 w-36 rounded-lg"
            style={{ backgroundColor: 'rgba(148, 163, 184, 0.22)' }}
          />
        </div>
        <div className="grid grid-cols-2 gap-[var(--kb-space-3)] w-full md:w-56">
          <div
            className="h-16 rounded-xl"
            style={{ backgroundColor: 'rgba(7, 10, 18, 0.45)' }}
          />
          <div
            className="h-16 rounded-xl"
            style={{ backgroundColor: 'rgba(7, 10, 18, 0.45)' }}
          />
        </div>
      </div>
      <div className="mt-[var(--kb-space-4)] flex gap-[var(--kb-space-2)]">
        {Array.from({ length: 6 }).map((_, i) => (
          <div
            key={i}
            className="h-8 w-8 rounded-full"
            style={{ backgroundColor: 'rgba(148, 163, 184, 0.14)' }}
          />
        ))}
      </div>
    </section>
  );
}

export default function Scoreboard({
  match,
  loading,
  socketStatus,
  currentOverBalls = [],
  scorecard = null,
  offlineSnapshotMeta = null,
}) {
  if (loading && !match) {
    return <ScoreboardSkeleton />;
  }

  const score = match?.score ?? { runs: 0, wickets: 0, overs: '0.0', runRate: 0 };
  const innings = match?.innings ?? 1;
  const target = match?.target ?? null;
  const home = match?.teams?.home;
  const away = match?.teams?.away;
  const isReconnecting = socketStatus === 'reconnecting';
  const matchEnded = Boolean(match?.matchEnded || match?.status === 'ended');
  const matchUpcoming = Boolean(
    match && (match.matchStarted === false || match.status === 'upcoming')
  );
  const isOfflineSnapshot = Boolean(offlineSnapshotMeta);
  const matchLive = Boolean(match && !matchEnded && !matchUpcoming && !isOfflineSnapshot);
  const isRealData = match?.source === 'cricketdata';
  const apiScores = Array.isArray(match?.apiScores) ? match.apiScores : [];
  const realBatters = (scorecard?.batters || []).filter(
    (b) => b && b.name && b.name !== '—'
  );
  const realBowler =
    scorecard?.bowler && scorecard.bowler.name && scorecard.bowler.name !== '—'
      ? scorecard.bowler
      : null;
  const realOverBalls = (currentOverBalls || []).filter(
    (b) => b && b.kind !== 'snapshot' && b.batter !== '—'
  );

  const legalBalls = parseOversToLegalBalls(score.overs);
  const runsNeeded = target !== null ? Math.max(0, target - score.runs) : null;
  const ballsLeft = Math.max(0, 120 - legalBalls);
  const legalCountInOver = realOverBalls.filter((b) => b.legal).length;
  const emptySlots = Math.max(0, 6 - legalCountInOver);

  return (
    <section
      className="kb-stage p-[var(--kb-space-4)] sm:p-[var(--kb-space-6)]"
      aria-label="Match score stage"
    >
      {/* Top status row */}
      <div className="flex flex-wrap items-center justify-between gap-[var(--kb-space-2)]">
        <div className="flex items-center gap-[var(--kb-space-2)]">
          {/* Single mutually exclusive badge derived strictly from match state */}
          {isOfflineSnapshot ? (
            <span
              className="kb-status-pill"
              style={{
                borderColor: 'var(--kb-notice-border)',
                color: 'var(--kb-notice-text)',
              }}
            >
              {offlineSnapshotMeta.isSimulated ? 'DEMO SNAPSHOT' : 'SAVED REAL SCORE'}
            </span>
          ) : matchEnded ? (
            <span className="kb-status-pill">FINAL</span>
          ) : matchUpcoming ? (
            <span className="kb-status-pill">UPCOMING</span>
          ) : matchLive && !isRealData ? (
            <>
              <span className="kb-live-badge">
                <span
                  className="inline-block w-1.5 h-1.5 rounded-full"
                  style={{ backgroundColor: 'var(--kb-text)' }}
                  aria-hidden="true"
                />
                DEMO LIVE
              </span>
              <span className="kb-status-pill">Simulated</span>
            </>
          ) : matchLive ? (
            <span className="kb-live-badge">
              <span
                className="inline-block w-1.5 h-1.5 rounded-full"
                style={{ backgroundColor: 'var(--kb-text)' }}
                aria-hidden="true"
              />
              LIVE
            </span>
          ) : (
            <span className="kb-status-pill">Loading</span>
          )}

          {matchLive && !isRealData && (
            <span className="kb-status-pill">
              {innings === 2 ? '2nd Inn' : '1st Inn'}
            </span>
          )}

          {isReconnecting && (
            <span
              className="kb-status-pill"
              style={{
                borderColor: 'var(--kb-notice-border)',
                color: 'var(--kb-notice-text)',
              }}
            >
              Offline
            </span>
          )}
        </div>

        {home && away && (
          <div
            className="flex items-center gap-[var(--kb-space-2)] text-xs sm:text-sm font-semibold"
            style={{ color: 'var(--kb-text-secondary)' }}
          >
            <span style={{ color: 'var(--kb-text)' }}>{home.shortName}</span>
            <span>vs</span>
            <span style={{ color: 'var(--kb-text)' }}>{away.shortName}</span>
          </div>
        )}
      </div>

      {/* Main score + Overs/RR row */}
      <div className="mt-[var(--kb-space-4)] sm:mt-[var(--kb-space-5)] flex flex-col md:flex-row md:items-end justify-between gap-[var(--kb-space-4)]">
        <div className="min-w-0">
          {home && away && (
            <p
              className="hidden sm:block text-xs font-medium truncate"
              style={{ color: 'var(--kb-text-secondary)' }}
            >
              {home.name} vs {away.name}
            </p>
          )}
          <div
            key={match && !matchUpcoming ? `${score.runs}-${score.wickets}-${score.overs}` : 'empty'}
            className={`kb-score-number mt-[var(--kb-space-1)] ${match && !matchUpcoming ? 'kb-score-pulse' : ''}`}
            style={{ color: 'var(--kb-text)', transformOrigin: 'left center' }}
          >
            {match && !matchUpcoming ? `${score.runs}/${score.wickets}` : '—'}
          </div>
          {apiScores.length > 0 && !matchUpcoming && (
            <div className="mt-[var(--kb-space-2)] space-y-0.5">
              {apiScores.map((s, idx) => (
                <p
                  key={idx}
                  className="text-xs font-medium"
                  style={{ color: 'var(--kb-text-secondary)', fontVariantNumeric: 'tabular-nums' }}
                >
                  <span style={{ color: 'var(--kb-text)' }}>{s.inning || `Innings ${idx + 1}`}:</span>{' '}
                  {s.runs}/{s.wickets} ({s.overs} ov)
                </p>
              ))}
            </div>
          )}
          {match?.statusText && (
            <p
              className="mt-[var(--kb-space-2)] text-xs sm:text-sm font-semibold"
              style={{ color: 'var(--kb-text)', overflowWrap: 'anywhere' }}
            >
              {match.statusText}
            </p>
          )}
          {matchLive && innings === 2 && target !== null && (
            <p
              className="mt-[var(--kb-space-2)] text-xs sm:text-sm font-semibold"
              style={{ color: 'var(--kb-text-secondary)' }}
            >
              Target <span style={{ color: 'var(--kb-text)' }}>{target}</span>
              {' · '}
              {runsNeeded === 0
                ? 'Target reached'
                : `Need ${runsNeeded} off ${ballsLeft} ball${ballsLeft === 1 ? '' : 's'}`}
            </p>
          )}
        </div>

        <div className="grid grid-cols-2 gap-[var(--kb-space-2)] sm:gap-[var(--kb-space-3)] w-full md:w-auto md:min-w-[15rem]">
          <div
            className="px-[var(--kb-space-3)] py-[var(--kb-space-2)] sm:p-[var(--kb-space-3)]"
            style={{
              backgroundColor: 'rgba(7, 10, 18, 0.45)',
              border: '1px solid var(--kb-border)',
              borderRadius: 'var(--kb-radius-lg)',
            }}
          >
            <div
              className="text-[11px] font-medium uppercase tracking-wider"
              style={{ color: 'var(--kb-text-secondary)' }}
            >
              Overs
            </div>
            <div
              className="mt-[var(--kb-space-1)] font-bold"
              style={{
                color: 'var(--kb-text)',
                fontSize: 'var(--kb-score-overs-size)',
                fontVariantNumeric: 'tabular-nums',
              }}
            >
              {match ? score.overs : '—.—'}
            </div>
          </div>

          <div
            className="px-[var(--kb-space-3)] py-[var(--kb-space-2)] sm:p-[var(--kb-space-3)]"
            style={{
              backgroundColor: 'rgba(7, 10, 18, 0.45)',
              border: '1px solid var(--kb-border)',
              borderRadius: 'var(--kb-radius-lg)',
            }}
          >
            <div
              className="text-[11px] font-medium uppercase tracking-wider"
              style={{ color: 'var(--kb-text-secondary)' }}
            >
              Run rate
            </div>
            <div
              className="mt-[var(--kb-space-1)] font-bold"
              style={{
                color: 'var(--kb-text)',
                fontSize: 'var(--kb-score-overs-size)',
                fontVariantNumeric: 'tabular-nums',
              }}
            >
              {match ? Number(score.runRate ?? 0).toFixed(2) : '—'}
            </div>
          </div>
        </div>
      </div>

      {/* Live batters & bowler strip (hidden when no real player stats exist) */}
      {(realBatters.length > 0 || realBowler) && (
        <div
          className="mt-[var(--kb-space-4)] pt-[var(--kb-space-3)] border-t grid grid-cols-1 sm:grid-cols-2 gap-[var(--kb-space-3)]"
          style={{ borderColor: 'var(--kb-border)' }}
          aria-label="Current batters and bowler"
        >
          <div className="space-y-1.5 min-w-0">
            <div
              className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider"
              style={{ color: 'var(--kb-text-muted)' }}
            >
              <span>Batting</span>
              <span style={{ fontVariantNumeric: 'tabular-nums' }}>R (B) · 4s · 6s</span>
            </div>
            {realBatters.map((b) => (
              <div
                key={b.name}
                className="flex items-center justify-between gap-[var(--kb-space-2)] text-sm"
              >
                <span className="font-semibold truncate" style={{ color: 'var(--kb-text)' }}>
                  {b.name}
                  {b.onStrike && (
                    <span
                      className="ml-1 font-bold"
                      style={{ color: 'var(--kb-focus)' }}
                      aria-label="on strike"
                    >
                      *
                    </span>
                  )}
                </span>
                <span
                  className="shrink-0 font-semibold"
                  style={{ color: 'var(--kb-text)', fontVariantNumeric: 'tabular-nums' }}
                >
                  {b.runs}
                  <span style={{ color: 'var(--kb-text-secondary)' }}> ({b.balls})</span>
                  <span className="text-xs ml-2" style={{ color: 'var(--kb-text-muted)' }}>
                    {b.fours}·{b.sixes}
                  </span>
                </span>
              </div>
            ))}
          </div>

          {realBowler && (
            <div className="space-y-1.5 min-w-0 pt-2.5 border-t sm:pt-0 sm:border-t-0 sm:border-l sm:pl-[var(--kb-space-4)]" style={{ borderColor: 'var(--kb-border)' }}>
              <div
                className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider"
                style={{ color: 'var(--kb-text-muted)' }}
              >
                <span>Bowling</span>
                <span style={{ fontVariantNumeric: 'tabular-nums' }}>W-R (Ov)</span>
              </div>
              <div className="flex items-center justify-between gap-[var(--kb-space-2)] text-sm">
                <span className="font-semibold truncate" style={{ color: 'var(--kb-text)' }}>
                  {realBowler.name}
                </span>
                <span
                  className="shrink-0 font-semibold"
                  style={{ color: 'var(--kb-text)', fontVariantNumeric: 'tabular-nums' }}
                >
                  {realBowler.wickets}-{realBowler.runs}
                  <span style={{ color: 'var(--kb-text-secondary)' }}>
                    {' '}({realBowler.overs})
                  </span>
                </span>
              </div>
            </div>
          )}
        </div>
      )}

      {/* This over circles strip (hidden when API provides no ball-by-ball) */}
      {!isRealData && (
      <div className="mt-[var(--kb-space-4)] pt-[var(--kb-space-3)] border-t" style={{ borderColor: 'var(--kb-border)' }}>
        <div className="flex items-center gap-[var(--kb-space-3)] min-w-0">
          <span
            className="text-[11px] font-semibold uppercase tracking-wider shrink-0"
            style={{ color: 'var(--kb-text-secondary)' }}
          >
            {realOverBalls.length > 0 ? `Over ${realOverBalls[0].over}` : 'This over'}
          </span>
          <div
            className="flex items-center gap-[var(--kb-space-2)] overflow-x-auto kb-no-scrollbar pb-0.5"
            aria-label="Current over deliveries"
          >
            {realOverBalls.map((ball) => {
              const { label, style } = getBallCircleStyle(ball);
              const isWideText = label.length > 2;
              return (
                <span
                  key={ball.seq}
                  className={`inline-flex items-center justify-center shrink-0 rounded-full font-bold ${
                    isWideText ? 'px-2 text-[11px]' : 'text-xs'
                  }`}
                  style={{
                    minWidth: '2rem',
                    height: '2rem',
                    fontVariantNumeric: 'tabular-nums',
                    ...style,
                  }}
                  title={ball.commentary}
                >
                  {label}
                </span>
              );
            })}
            {Array.from({ length: emptySlots }).map((_, idx) => (
              <span
                key={`empty-${idx}`}
                className="inline-flex items-center justify-center shrink-0 rounded-full"
                style={{
                  width: '2rem',
                  height: '2rem',
                  border: '1px dashed var(--kb-border-strong)',
                  backgroundColor: 'rgba(7, 10, 18, 0.28)',
                }}
                aria-hidden="true"
              />
            ))}
          </div>
        </div>
      </div>
      )}
    </section>
  );
}
