import TeamFlag from './TeamFlag.jsx';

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
        color: 'var(--kb-on-accent)',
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
        color: 'var(--kb-on-accent)',
        border: '1px solid transparent',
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
          style={{ backgroundColor: 'var(--kb-skeleton)' }}
        />
        <div
          className="h-5 w-24 rounded-full"
          style={{ backgroundColor: 'var(--kb-skeleton)' }}
        />
      </div>
      <div className="mt-[var(--kb-space-4)] space-y-[var(--kb-space-3)]">
        <div
          className="h-4 w-44 rounded"
          style={{ backgroundColor: 'var(--kb-skeleton)' }}
        />
        <div className="flex items-center justify-between gap-[var(--kb-space-3)] md:items-end">
          <div
            className="h-10 sm:h-12 w-28 sm:w-36 rounded-lg shrink-0"
            style={{ backgroundColor: 'var(--kb-skeleton-strong)' }}
          />
          <div className="grid grid-cols-2 gap-1.5 sm:gap-[var(--kb-space-3)] w-32 sm:w-44 md:w-56 shrink-0">
            <div
              className="h-12 sm:h-16 rounded-xl"
              style={{ backgroundColor: 'var(--kb-surface-inset)' }}
            />
            <div
              className="h-12 sm:h-16 rounded-xl"
              style={{ backgroundColor: 'var(--kb-surface-inset)' }}
            />
          </div>
        </div>
      </div>
      <div className="mt-[var(--kb-space-4)] flex gap-[var(--kb-space-2)]">
        {Array.from({ length: 6 }).map((_, i) => (
          <div
            key={i}
            className="h-8 w-8 rounded-full"
            style={{ backgroundColor: 'var(--kb-skeleton)' }}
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
  onBackToDemo = null,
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
  const hasKnownBattingSide = !isRealData && !matchUpcoming && home && away;
  const battingSide = hasKnownBattingSide ? (innings === 2 ? 'away' : 'home') : null;
  const battingTeam =
    battingSide === 'away' ? away : battingSide === 'home' ? home : null;
  const bowlingTeam =
    battingSide === 'away' ? home : battingSide === 'home' ? away : null;
  const battingAccent =
    battingSide === 'away' ? 'var(--kb-accent-violet)' : 'var(--kb-accent-blue)';
  const battingTint =
    battingSide === 'away' ? 'var(--kb-bowl-tint)' : 'var(--kb-bat-tint)';
  const battingBorder =
    battingSide === 'away' ? 'var(--kb-bowl-border)' : 'var(--kb-bat-border)';
  const battingText =
    battingSide === 'away' ? 'var(--kb-bowl-text)' : 'var(--kb-bat-text)';
  const bowlingAccent =
    battingSide === 'away' ? 'var(--kb-accent-blue)' : 'var(--kb-accent-violet)';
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
      {isRealData && typeof onBackToDemo === 'function' && (
        <div
          className="flex flex-wrap items-center justify-between gap-[var(--kb-space-2)] pb-[var(--kb-space-3)] mb-[var(--kb-space-3)] border-b"
          style={{ borderColor: 'var(--kb-border)' }}
        >
          <button
            type="button"
            onClick={onBackToDemo}
            className="kb-btn-secondary kb-focusable"
            style={{
              minHeight: '2.5rem',
              padding: '0.35rem 0.9rem',
              fontSize: '0.8125rem',
            }}
          >
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="m15 18-6-6 6-6" />
            </svg>
            Back to Demo Match
          </button>
          <span
            className="text-[11px] font-semibold uppercase tracking-wider"
            style={{ color: 'var(--kb-text-muted)' }}
          >
            Real Match (Read-only)
          </span>
        </div>
      )}

      {/* Top status row */}
      <div className="flex flex-wrap items-center justify-between gap-[var(--kb-space-2)]">
        <div className="flex items-center gap-[var(--kb-space-2)]">
          {/* Show one badge matching the current match state */}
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
            <span className="kb-status-pill">FINISHED</span>
          ) : matchUpcoming ? (
            <span className="kb-status-pill">UPCOMING</span>
          ) : matchLive && !isRealData ? (
            <>
              <span className="kb-live-badge">
                <span
                  className="inline-block w-1.5 h-1.5 rounded-full"
                  style={{ backgroundColor: 'var(--kb-on-accent)' }}
                  aria-hidden="true"
                />
                LIVE
              </span>
              <span className="kb-status-pill">Simulated demo</span>
            </>
          ) : matchLive ? (
            <span className="kb-live-badge">
              <span
                className="inline-block w-1.5 h-1.5 rounded-full"
                style={{ backgroundColor: 'var(--kb-on-accent)' }}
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
            aria-label={
              battingTeam && bowlingTeam
                ? `${battingTeam.name} batting against ${bowlingTeam.name}`
                : `${home.name} versus ${away.name}`
            }
          >
            <span className="inline-flex items-center gap-1.5" style={{ color: 'var(--kb-text)' }}>
              <TeamFlag team={home} size="sm" />
              {home.shortName}
              {battingSide === 'home' && matchLive && (
                <span
                  className="text-[10px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded-full leading-none"
                  style={{
                    backgroundColor: 'var(--kb-bat-tint)',
                    border: '1px solid var(--kb-bat-border)',
                    color: 'var(--kb-bat-text)',
                  }}
                >
                  BAT
                </span>
              )}
            </span>
            <span>vs</span>
            <span className="inline-flex items-center gap-1.5" style={{ color: 'var(--kb-text)' }}>
              <TeamFlag team={away} size="sm" />
              {away.shortName}
              {battingSide === 'away' && matchLive && (
                <span
                  className="text-[10px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded-full leading-none"
                  style={{
                    backgroundColor: 'var(--kb-bowl-tint)',
                    border: '1px solid var(--kb-bowl-border)',
                    color: 'var(--kb-bowl-text)',
                  }}
                >
                  BAT
                </span>
              )}
            </span>
          </div>
        )}
      </div>

      {/* Main score + Overs/RR row */}
      <div className="mt-[var(--kb-space-3)] sm:mt-[var(--kb-space-5)]">
        {home && away && (
          <p
            className="text-xs font-medium truncate flex items-center gap-1.5"
            style={{ color: 'var(--kb-text-secondary)' }}
          >
            {battingTeam && bowlingTeam ? (
              <>
                <TeamFlag team={battingTeam} size="xs" />
                <span className="truncate inline-flex items-center gap-1.5">
                  <strong style={{ color: 'var(--kb-text)' }}>{battingTeam.name}</strong>
                  {matchEnded && <span>innings</span>}
                  <span className="hidden sm:inline-flex items-center gap-1.5">
                    <span>vs</span>
                    <TeamFlag team={bowlingTeam} size="xs" />
                    <span>{bowlingTeam.name}</span>
                  </span>
                </span>
              </>
            ) : (
              <span className="hidden sm:inline-flex items-center gap-1.5 truncate">
                <TeamFlag team={home} size="xs" />
                <span>{home.name}</span>
                <span>vs</span>
                <TeamFlag team={away} size="xs" />
                <span>{away.name}</span>
              </span>
            )}
          </p>
        )}

        <div className="mt-[var(--kb-space-1)] flex items-center justify-between gap-[var(--kb-space-2)] sm:gap-[var(--kb-space-4)] md:items-end">
          <div
            key={match && !matchUpcoming ? `${score.runs}-${score.wickets}-${score.overs}` : 'empty'}
            className={`kb-score-number shrink-0 ${match && !matchUpcoming ? 'kb-score-pulse' : ''}`}
            style={{ color: 'var(--kb-text)', transformOrigin: 'left center' }}
          >
            {match && !matchUpcoming ? `${score.runs}/${score.wickets}` : '—'}
          </div>

          <div className="grid grid-cols-2 gap-1.5 sm:gap-[var(--kb-space-3)] shrink-0 md:min-w-[15rem]">
            <div
              className="px-2.5 py-1.5 sm:p-[var(--kb-space-3)] text-right sm:text-left"
              style={{
                backgroundColor: 'var(--kb-surface-inset)',
                border: '1px solid var(--kb-border)',
                borderRadius: 'var(--kb-radius-lg)',
              }}
            >
              <div
                className="text-[10px] sm:text-[11px] font-medium uppercase tracking-wider leading-tight"
                style={{ color: 'var(--kb-text-secondary)' }}
              >
                Overs
              </div>
              <div
                className="mt-0.5 sm:mt-[var(--kb-space-1)] font-bold leading-tight"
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
              className="px-2.5 py-1.5 sm:p-[var(--kb-space-3)] text-right sm:text-left"
              style={{
                backgroundColor: 'var(--kb-surface-inset)',
                border: '1px solid var(--kb-border)',
                borderRadius: 'var(--kb-radius-lg)',
              }}
            >
              <div
                className="text-[10px] sm:text-[11px] font-medium uppercase tracking-wider leading-tight whitespace-nowrap"
                style={{ color: 'var(--kb-text-secondary)' }}
              >
                <span className="sm:hidden">RR</span>
                <span className="hidden sm:inline">Run rate</span>
              </div>
              <div
                className="mt-0.5 sm:mt-[var(--kb-space-1)] font-bold leading-tight"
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

      {/* Live batters & bowler strip (hidden when no real player stats exist) */}
      {(realBatters.length > 0 || realBowler) && (
        <div
          className="mt-[var(--kb-space-4)] pt-[var(--kb-space-3)] border-t grid grid-cols-1 md:grid-cols-2 gap-[var(--kb-space-4)]"
          style={{ borderColor: 'var(--kb-border)' }}
          aria-label="Current batters and bowler"
        >
          <div className="space-y-1.5 min-w-0">
            <div
              className="grid grid-cols-[minmax(0,1fr)_2.15rem_2rem_1.65rem_1.65rem] items-center gap-x-1.5 px-2 text-[10px] font-semibold uppercase tracking-wider"
              style={{ color: 'var(--kb-text-muted)' }}
            >
              <span className="inline-flex items-center gap-1.5 min-w-0 truncate">
                {battingTeam ? (
                  <TeamFlag team={battingTeam} size="xs" />
                ) : null}
                <span className="truncate">
                  {battingTeam ? `Batting · ${battingTeam.shortName}` : 'Batting'}
                </span>
              </span>
              <span className="text-right" style={{ fontVariantNumeric: 'tabular-nums' }}>R</span>
              <span className="text-right" style={{ fontVariantNumeric: 'tabular-nums' }}>B</span>
              <span className="text-right" style={{ fontVariantNumeric: 'tabular-nums' }}>4s</span>
              <span className="text-right" style={{ fontVariantNumeric: 'tabular-nums' }}>6s</span>
            </div>
            {realBatters.map((b) => (
              <div
                key={b.name}
                className="grid grid-cols-[minmax(0,1fr)_2.15rem_2rem_1.65rem_1.65rem] items-center gap-x-1.5 px-2 py-1.5 rounded-lg text-sm"
                style={
                  b.onStrike
                    ? {
                        backgroundColor: battingTint,
                        boxShadow: `inset 2px 0 0 ${battingAccent}`,
                      }
                    : undefined
                }
              >
                <span className="inline-flex items-center gap-1.5 min-w-0">
                  <span
                    className={`truncate ${b.onStrike ? 'font-bold' : 'font-medium'}`}
                    style={{ color: b.onStrike ? 'var(--kb-text)' : 'var(--kb-text-secondary)' }}
                  >
                    {b.name}
                  </span>
                  {b.onStrike && (
                    <span
                      className="shrink-0 inline-flex items-center gap-1 text-[9px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded-full leading-none"
                      style={{
                        backgroundColor: battingTint,
                        border: `1px solid ${battingBorder}`,
                        color: battingText,
                      }}
                      aria-label="On strike"
                    >
                      <span
                        className="inline-block w-1 h-1 rounded-full"
                        style={{ backgroundColor: battingAccent }}
                        aria-hidden="true"
                      />
                      Strike
                    </span>
                  )}
                </span>
                <span
                  className="text-right font-bold"
                  style={{ color: 'var(--kb-text)', fontVariantNumeric: 'tabular-nums' }}
                >
                  {b.runs}
                </span>
                <span
                  className="text-right text-xs"
                  style={{ color: 'var(--kb-text-secondary)', fontVariantNumeric: 'tabular-nums' }}
                >
                  {b.balls}
                </span>
                <span
                  className="text-right text-xs"
                  style={{ color: 'var(--kb-text-muted)', fontVariantNumeric: 'tabular-nums' }}
                >
                  {b.fours}
                </span>
                <span
                  className="text-right text-xs"
                  style={{ color: 'var(--kb-text-muted)', fontVariantNumeric: 'tabular-nums' }}
                >
                  {b.sixes}
                </span>
              </div>
            ))}
          </div>

          {realBowler && (
            <div
              className="space-y-1.5 min-w-0 pt-2.5 border-t md:pt-0 md:border-t-0 md:border-l md:pl-[var(--kb-space-4)]"
              style={{ borderColor: 'var(--kb-border)' }}
            >
              <div
                className="grid grid-cols-[minmax(0,1fr)_2.6rem_2.3rem_2.6rem] items-center gap-x-1.5 px-2 text-[10px] font-semibold uppercase tracking-wider"
                style={{ color: 'var(--kb-text-muted)' }}
              >
                <span className="inline-flex items-center gap-1.5 min-w-0 truncate">
                  {bowlingTeam ? (
                    <TeamFlag team={bowlingTeam} size="xs" />
                  ) : null}
                  <span className="truncate">
                    {bowlingTeam ? `Bowling · ${bowlingTeam.shortName}` : 'Bowling'}
                  </span>
                </span>
                <span className="text-right" style={{ fontVariantNumeric: 'tabular-nums' }}>W-R</span>
                <span className="text-right" style={{ fontVariantNumeric: 'tabular-nums' }}>Ov</span>
                <span className="text-right" style={{ fontVariantNumeric: 'tabular-nums' }}>Eco</span>
              </div>
              <div className="grid grid-cols-[minmax(0,1fr)_2.6rem_2.3rem_2.6rem] items-center gap-x-1.5 px-2 py-1.5 text-sm">
                <span className="font-semibold truncate" style={{ color: 'var(--kb-text)' }}>
                  {realBowler.name}
                </span>
                <span
                  className="text-right font-bold"
                  style={{ color: 'var(--kb-text)', fontVariantNumeric: 'tabular-nums' }}
                >
                  {realBowler.wickets}-{realBowler.runs}
                </span>
                <span
                  className="text-right text-xs"
                  style={{ color: 'var(--kb-text-secondary)', fontVariantNumeric: 'tabular-nums' }}
                >
                  {realBowler.overs}
                </span>
                <span
                  className="text-right text-xs"
                  style={{ color: 'var(--kb-text-muted)', fontVariantNumeric: 'tabular-nums' }}
                >
                  {typeof realBowler.economy === 'number'
                    ? realBowler.economy.toFixed(1)
                    : '—'}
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
                  backgroundColor: 'var(--kb-surface-inset-soft)',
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
