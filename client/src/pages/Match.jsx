import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import BallFeed from '../components/BallFeed.jsx';
import Scoreboard from '../components/Scoreboard.jsx';
import { useMatchSocket } from '../hooks/useMatchSocket.js';
import { getCurrentOverBalls, mergeBalls } from '../utils/matchState.js';

const DEMO_MATCH_ID = 'demo';

export const MATCH_TABS = [
  { id: 'live', label: 'Live', requiresAuth: false },
  { id: 'predict', label: 'Predict', requiresAuth: true },
  { id: 'chat', label: 'Chat', requiresAuth: true },
  { id: 'ask', label: 'Ask', requiresAuth: true },
  { id: 'leaders', label: 'Leaders', requiresAuth: false },
];

function TabIcon({ id }) {
  const common = {
    width: 18,
    height: 18,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 2,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    'aria-hidden': true,
  };

  switch (id) {
    case 'live':
      return (
        <svg {...common}>
          <circle cx="12" cy="12" r="2.5" />
          <path d="M16.24 7.76a6 6 0 0 1 0 8.49" />
          <path d="M7.76 16.24a6 6 0 0 1 0-8.49" />
        </svg>
      );
    case 'predict':
      return (
        <svg {...common}>
          <path d="M4 19h16" />
          <path d="M7 15v-4" />
          <path d="M12 15V7" />
          <path d="M17 15v-2" />
        </svg>
      );
    case 'chat':
      return (
        <svg {...common}>
          <path d="M21 12a8 8 0 0 1-8 8H7l-4 3v-7a8 8 0 1 1 18-4Z" />
        </svg>
      );
    case 'ask':
      return (
        <svg {...common}>
          <circle cx="12" cy="12" r="9" />
          <path d="M9.5 9a2.5 2.5 0 0 1 5 .5c0 1.5-2.5 2-2.5 3.5" />
          <circle cx="12" cy="16.5" r="0.6" fill="currentColor" stroke="none" />
        </svg>
      );
    case 'leaders':
      return (
        <svg {...common}>
          <path d="M8 21h8" />
          <path d="M12 17v4" />
          <path d="M7 4h10v6a5 5 0 0 1-10 0V4Z" />
          <path d="M7 6H4v2a3 3 0 0 0 3 3" />
          <path d="M17 6h3v2a3 3 0 0 1-3 3" />
        </svg>
      );
    default:
      return null;
  }
}

function BrandMark() {
  return (
    <span
      className="inline-flex items-center justify-center shrink-0"
      aria-hidden="true"
      style={{
        width: '2rem',
        height: '2rem',
        borderRadius: 'var(--kb-radius-md)',
        backgroundImage: 'var(--kb-accent-gradient)',
      }}
    >
      <svg
        width="18"
        height="18"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.4"
        strokeLinecap="round"
      >
        <path d="M7 19V5" />
        <path d="M12 19V5" />
        <path d="M17 19V5" />
        <path d="M6 5h12" />
      </svg>
    </span>
  );
}

function LoginPromptCard({ label, onOpenAuth }) {
  return (
    <div
      className="kb-surface-card p-[var(--kb-space-6)] sm:p-[var(--kb-space-10)] text-center flex flex-col items-center justify-center"
      style={{ minHeight: '14rem' }}
    >
      <h2
        className="text-lg sm:text-xl font-bold tracking-tight"
        style={{ color: 'var(--kb-text)' }}
      >
        Log in to use {label}
      </h2>
      <p
        className="mt-[var(--kb-space-2)] max-w-md text-sm sm:text-base"
        style={{ color: 'var(--kb-text-secondary)' }}
      >
        Anyone can follow the live score and leaderboard. Log in or sign up to join{' '}
        {label.toLowerCase()}.
      </p>
      <div className="mt-[var(--kb-space-6)] flex flex-wrap items-center justify-center gap-[var(--kb-space-3)]">
        <button
          type="button"
          onClick={() => onOpenAuth('login')}
          className="kb-btn-primary"
        >
          Log in
        </button>
        <button
          type="button"
          onClick={() => onOpenAuth('signup')}
          className="kb-btn-secondary"
          style={{ padding: 'var(--kb-space-3) var(--kb-space-5)' }}
        >
          Sign up
        </button>
      </div>
    </div>
  );
}

export default function Match({
  activeTab,
  onTabChange,
  token,
  user,
  authLoading,
  onOpenAuth,
  onLogout,
  predictSlot = null,
  leadersSlot = null,
}) {
  const desktopTabRefs = useRef([]);
  const mobileTabRefs = useRef([]);
  const latestSeqRef = useRef(-1);
  const matchMetaRef = useRef({ cycle: null, innings: null });

  const [match, setMatch] = useState(null);
  const [initialLastSeq, setInitialLastSeq] = useState(null);
  const [loadingMatch, setLoadingMatch] = useState(true);
  const [matchError, setMatchError] = useState('');

  const [balls, setBalls] = useState([]);
  const [leaderboard, setLeaderboard] = useState([]);
  const [myPredictions, setMyPredictions] = useState([]);
  const [announcement, setAnnouncement] = useState('');

  const currentTab = MATCH_TABS.find((t) => t.id === activeTab) || MATCH_TABS[0];

  const fetchMatch = useCallback(async () => {
    setMatchError('');
    try {
      const res = await fetch('/api/matches');
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        throw new Error(body?.error || 'Could not load match data.');
      }
      const data = await res.json();
      const demo =
        (data.matches || []).find((m) => m.id === DEMO_MATCH_ID) ||
        data.matches?.[0] ||
        null;

      if (!demo) {
        throw new Error('Demo match is not seeded yet.');
      }

      matchMetaRef.current = { cycle: demo.cycle ?? 1, innings: demo.innings ?? 1 };
      setMatch(demo);
      setInitialLastSeq((prev) => (prev === null ? demo.lastSeq ?? 0 : prev));
    } catch (err) {
      setMatchError(err.message || 'Unable to load match data.');
    } finally {
      setLoadingMatch(false);
    }
  }, []);

  const fetchLeaderboard = useCallback(async () => {
    try {
      const res = await fetch(`/api/matches/${DEMO_MATCH_ID}/leaderboard`);
      if (!res.ok) return;
      const data = await res.json();
      if (Array.isArray(data.leaderboard)) {
        setLeaderboard(data.leaderboard);
      }
    } catch {
      // Non-fatal: leaderboard updates again on over completion or reconnect.
    }
  }, []);

  const fetchMyPredictions = useCallback(async () => {
    if (!token) {
      setMyPredictions([]);
      return;
    }
    try {
      const res = await fetch(`/api/matches/${DEMO_MATCH_ID}/predictions/me`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) return;
      const data = await res.json();
      if (Array.isArray(data.predictions)) {
        setMyPredictions(data.predictions);
      }
    } catch {
      // Non-fatal: user can still submit new predictions.
    }
  }, [token]);

  useEffect(() => {
    fetchMatch();
    fetchLeaderboard();
  }, [fetchMatch, fetchLeaderboard]);

  useEffect(() => {
    fetchMyPredictions();
  }, [fetchMyPredictions]);

  const handleSocketEvent = useCallback(
    (msg) => {
      if (msg.type === 'ball') {
        setBalls((prev) => mergeBalls(prev, msg));

        if (msg.seq > latestSeqRef.current) {
          latestSeqRef.current = msg.seq;
          setMatch((prev) =>
            prev
              ? {
                  ...prev,
                  lastSeq: Math.max(prev.lastSeq ?? 0, msg.seq),
                  innings: msg.innings ?? prev.innings,
                  score: msg.score ?? prev.score,
                }
              : prev
          );

          if (msg.wicket) {
            const playerOut = msg.wicket.playerOut || msg.batter;
            const kind = msg.wicket.kind ? msg.wicket.kind.replace('_', ' ') : 'out';
            setAnnouncement(
              `Wicket! ${playerOut} out, ${kind}. Score ${msg.score.runs} for ${msg.score.wickets}.`
            );
          }
        }
        return;
      }

      if (msg.type === 'over_lock') {
        const prevMeta = matchMetaRef.current;
        const phaseChanged =
          (prevMeta.innings !== null && msg.innings !== prevMeta.innings) ||
          (prevMeta.cycle !== null && msg.cycle !== prevMeta.cycle);

        matchMetaRef.current = {
          cycle: msg.cycle ?? prevMeta.cycle,
          innings: msg.innings ?? prevMeta.innings,
        };

        setMatch((prev) =>
          prev
            ? {
                ...prev,
                cycle: msg.cycle ?? prev.cycle,
                innings: msg.innings ?? prev.innings,
                lockedOver: msg.lockedOver,
                nextPredictOver: msg.nextPredictOver,
              }
            : prev
        );

        if (phaseChanged) {
          fetchMatch();
        }
        return;
      }

      if (msg.type === 'over_complete') {
        if (typeof msg.over === 'number' && typeof msg.actualRuns === 'number') {
          setAnnouncement(
            `End of over ${msg.over}: ${msg.actualRuns} run${msg.actualRuns === 1 ? '' : 's'}.`
          );
        }
        if (token) {
          fetchMyPredictions();
        }
        return;
      }

      if (msg.type === 'leaderboard' && Array.isArray(msg.leaderboard)) {
        setLeaderboard(msg.leaderboard);
      }
    },
    [token, fetchMatch, fetchMyPredictions]
  );

  const handleReconnect = useCallback(() => {
    fetchMatch();
    fetchLeaderboard();
    if (token) {
      fetchMyPredictions();
    }
  }, [fetchMatch, fetchLeaderboard, fetchMyPredictions, token]);

  const { status: socketStatus, showReconnectingBanner } = useMatchSocket({
    matchId: DEMO_MATCH_ID,
    initialLastSeq,
    enabled: initialLastSeq !== null,
    onEvent: handleSocketEvent,
    onReconnect: handleReconnect,
  });

  const currentOverBalls = useMemo(
    () => getCurrentOverBalls(balls, match?.innings ?? 1),
    [balls, match?.innings]
  );

  function handleTabKeyDown(event, index, listRef) {
    let nextIndex = index;
    if (event.key === 'ArrowRight') {
      nextIndex = (index + 1) % MATCH_TABS.length;
    } else if (event.key === 'ArrowLeft') {
      nextIndex = (index - 1 + MATCH_TABS.length) % MATCH_TABS.length;
    } else if (event.key === 'Home') {
      nextIndex = 0;
    } else if (event.key === 'End') {
      nextIndex = MATCH_TABS.length - 1;
    } else {
      return;
    }

    event.preventDefault();
    const nextTab = MATCH_TABS[nextIndex];
    onTabChange(nextTab.id);
    listRef.current[nextIndex]?.focus();
  }

  function renderPanelContent() {
    if (currentTab.id === 'live') {
      return (
        <BallFeed
          balls={balls}
          loading={loadingMatch || (socketStatus === 'connecting' && balls.length === 0)}
        />
      );
    }

    if (currentTab.id === 'predict') {
      if (!user) {
        return <LoginPromptCard label="Predict" onOpenAuth={onOpenAuth} />;
      }
      if (typeof predictSlot === 'function') {
        return predictSlot({
          match,
          token,
          user,
          myPredictions,
          onPredicted: fetchMyPredictions,
        });
      }
      return (
        <div
          className="kb-surface-card p-[var(--kb-space-8)] text-center"
          style={{ minHeight: '14rem' }}
        >
          <h2 className="text-lg font-bold" style={{ color: 'var(--kb-text)' }}>
            Next over predictions
          </h2>
          <p className="mt-2 text-sm" style={{ color: 'var(--kb-text-secondary)' }}>
            {match?.nextPredictOver
              ? `Over ${match.nextPredictOver} is ready to predict.`
              : 'Waiting for the next over to open.'}
          </p>
        </div>
      );
    }

    if (currentTab.id === 'leaders') {
      if (typeof leadersSlot === 'function') {
        return leadersSlot({ leaderboard, user, onRefresh: fetchLeaderboard });
      }
      return (
        <div
          className="kb-surface-card p-[var(--kb-space-8)] text-center"
          style={{ minHeight: '14rem' }}
        >
          <h2 className="text-lg font-bold" style={{ color: 'var(--kb-text)' }}>
            Leaderboard
          </h2>
          <p className="mt-2 text-sm" style={{ color: 'var(--kb-text-secondary)' }}>
            {leaderboard.length > 0
              ? `${leaderboard.length} fan${leaderboard.length === 1 ? '' : 's'} ranked.`
              : 'No leaderboard standings yet. Points appear after overs are scored.'}
          </p>
        </div>
      );
    }

    if (!user) {
      return <LoginPromptCard label={currentTab.label} onOpenAuth={onOpenAuth} />;
    }

    return (
      <div
        className="kb-surface-card p-[var(--kb-space-8)] text-center"
        style={{ minHeight: '14rem' }}
      >
        <h2 className="text-lg font-bold" style={{ color: 'var(--kb-text)' }}>
          {currentTab.id === 'chat'
            ? 'Fan chat is quiet for now'
            : 'Match Q&A is waiting for Day 4'}
        </h2>
        <p className="mt-2 text-sm" style={{ color: 'var(--kb-text-secondary)' }}>
          {currentTab.id === 'chat'
            ? 'Live fan chat arrives on Day 4.'
            : 'Ask questions about the match once Day 4 AI features go live.'}
        </p>
      </div>
    );
  }

  return (
    <div
      className="min-h-screen flex flex-col"
      style={{
        backgroundColor: 'var(--kb-bg)',
        paddingBottom: 'calc(var(--kb-bottom-nav-height) + env(safe-area-inset-bottom, 0px))',
      }}
    >
      {/* Top Header */}
      <header
        className="sticky top-0 z-30 border-b backdrop-blur-md"
        style={{
          minHeight: 'var(--kb-header-height)',
          backgroundColor: 'rgba(7, 10, 18, 0.9)',
          borderColor: 'var(--kb-border)',
        }}
      >
        <div
          className="mx-auto w-full flex items-center justify-between gap-[var(--kb-space-2)] px-[var(--kb-space-3)] sm:px-[var(--kb-space-6)]"
          style={{
            maxWidth: 'var(--kb-max-width)',
            minHeight: 'var(--kb-header-height)',
          }}
        >
          <div className="flex items-center gap-[var(--kb-space-2)] sm:gap-[var(--kb-space-3)] min-w-0">
            <BrandMark />
            <span
              className="text-base sm:text-lg font-extrabold tracking-tight truncate"
              style={{ color: 'var(--kb-text)' }}
            >
              Krikbuzz Live
            </span>
          </div>

          <div className="flex items-center gap-[var(--kb-space-2)] shrink-0">
            {authLoading ? (
              <span
                className="text-xs font-medium px-2"
                style={{ color: 'var(--kb-text-secondary)' }}
              >
                ...
              </span>
            ) : user ? (
              <>
                <span
                  className="text-xs sm:text-sm font-medium truncate max-w-[5.5rem] sm:max-w-[10rem]"
                  style={{ color: 'var(--kb-text)' }}
                  title={user.name}
                >
                  {user.name}
                </span>
                <button
                  type="button"
                  onClick={onLogout}
                  className="kb-btn-secondary"
                  style={{
                    padding: 'var(--kb-space-1) var(--kb-space-3)',
                    fontSize: '0.8125rem',
                  }}
                >
                  Log out
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={() => onOpenAuth('login')}
                className="kb-btn-primary"
                style={{
                  padding: 'var(--kb-space-2) var(--kb-space-4)',
                  fontSize: '0.8125rem',
                }}
              >
                Log in
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main
        className="mx-auto w-full flex-1 px-[var(--kb-space-3)] sm:px-[var(--kb-space-6)] py-[var(--kb-space-3)] sm:py-[var(--kb-space-6)] space-y-[var(--kb-space-4)]"
        style={{ maxWidth: 'var(--kb-max-width)' }}
      >
        {matchError && (
          <div
            className="kb-notice flex flex-wrap items-center justify-between gap-[var(--kb-space-3)]"
            role="alert"
          >
            <span>{matchError}</span>
            <button
              type="button"
              onClick={() => {
                setLoadingMatch(true);
                fetchMatch();
              }}
              className="kb-btn-secondary"
              style={{ padding: 'var(--kb-space-1) var(--kb-space-3)', fontSize: '0.8125rem' }}
            >
              Retry
            </button>
          </div>
        )}

        <Scoreboard
          match={match}
          loading={loadingMatch}
          socketStatus={socketStatus}
          currentOverBalls={currentOverBalls}
        />

        {showReconnectingBanner && (
          <div
            className="kb-notice flex items-center justify-center gap-[var(--kb-space-2)] text-center font-medium"
            role="status"
            aria-live="polite"
          >
            <span className="kb-spinner" aria-hidden="true" />
            <span>Reconnecting…</span>
          </div>
        )}

        {/* Screen-reader announcer: wickets and over totals ONLY */}
        <div className="sr-only" aria-live="polite" aria-atomic="true">
          {announcement}
        </div>

        {/* Desktop Tab Bar */}
        <nav
          className="hidden md:flex items-center gap-[var(--kb-space-2)] p-[var(--kb-space-2)] kb-surface-card"
          aria-label="Match sections"
        >
          <div
            role="tablist"
            aria-label="Match tabs"
            className="flex items-center gap-[var(--kb-space-2)] w-full"
          >
            {MATCH_TABS.map((tab, index) => {
              const isActive = tab.id === currentTab.id;
              return (
                <button
                  key={tab.id}
                  ref={(el) => {
                    desktopTabRefs.current[index] = el;
                  }}
                  type="button"
                  role="tab"
                  id={`tab-desktop-${tab.id}`}
                  aria-selected={isActive}
                  aria-controls={`panel-${tab.id}`}
                  tabIndex={isActive ? 0 : -1}
                  onClick={() => onTabChange(tab.id)}
                  onKeyDown={(e) => handleTabKeyDown(e, index, desktopTabRefs)}
                  className={`kb-focusable flex-1 inline-flex items-center justify-center gap-[var(--kb-space-2)] py-[var(--kb-space-3)] px-[var(--kb-space-4)] text-sm font-semibold ${
                    isActive ? 'kb-tab-active' : 'kb-tab-idle'
                  }`}
                  style={{
                    borderRadius: 'var(--kb-radius-lg)',
                    border: 'none',
                    cursor: 'pointer',
                    transition: 'all var(--kb-transition-fast)',
                  }}
                >
                  <TabIcon id={tab.id} />
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </div>
        </nav>

        {/* Active Tab Panel */}
        <section
          key={currentTab.id}
          role="tabpanel"
          id={`panel-${currentTab.id}`}
          aria-labelledby={`tab-desktop-${currentTab.id}`}
          className="kb-panel-enter"
        >
          {renderPanelContent()}
        </section>
      </main>

      {/* Mobile Bottom Tab Bar */}
      <nav
        className="md:hidden fixed bottom-0 inset-x-0 z-30 border-t backdrop-blur-md"
        aria-label="Match sections"
        style={{
          backgroundColor: 'rgba(13, 18, 32, 0.96)',
          borderColor: 'var(--kb-border)',
          paddingBottom: 'env(safe-area-inset-bottom, 0px)',
        }}
      >
        <div
          role="tablist"
          aria-label="Mobile match tabs"
          className="grid grid-cols-5 gap-[var(--kb-space-1)] px-[var(--kb-space-2)] py-[var(--kb-space-2)]"
          style={{ minHeight: 'var(--kb-bottom-nav-height)' }}
        >
          {MATCH_TABS.map((tab, index) => {
            const isActive = tab.id === currentTab.id;
            return (
              <button
                key={tab.id}
                ref={(el) => {
                  mobileTabRefs.current[index] = el;
                }}
                type="button"
                role="tab"
                id={`tab-mobile-${tab.id}`}
                aria-selected={isActive}
                aria-controls={`panel-${tab.id}`}
                tabIndex={isActive ? 0 : -1}
                onClick={() => onTabChange(tab.id)}
                onKeyDown={(e) => handleTabKeyDown(e, index, mobileTabRefs)}
                className={`kb-focusable flex flex-col items-center justify-center gap-[var(--kb-space-1)] py-[var(--kb-space-1)] px-[var(--kb-space-1)] text-[11px] font-semibold ${
                  isActive ? 'kb-tab-active' : 'kb-tab-idle'
                }`}
                style={{
                  borderRadius: 'var(--kb-radius-md)',
                  border: 'none',
                  cursor: 'pointer',
                  transition: 'all var(--kb-transition-fast)',
                }}
              >
                <TabIcon id={tab.id} />
                <span className="truncate max-w-full">{tab.label}</span>
              </button>
            );
          })}
        </div>
      </nav>
    </div>
  );
}
