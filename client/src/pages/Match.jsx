import { useRef } from 'react';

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

const EMPTY_COPY = {
  live: {
    title: 'No ball-by-ball updates yet',
    description:
      'Deliveries will appear here in real time once the match feed starts.',
  },
  predict: {
    title: 'Predictions are not open yet',
    description:
      'Pick the runs for the upcoming over once live play begins.',
  },
  chat: {
    title: 'Fan chat is quiet for now',
    description:
      'Messages from fans watching the match will appear here.',
  },
  ask: {
    title: 'Match Q&A is waiting for match data',
    description:
      'Ask about scores, batters, bowlers, and overs once deliveries start arriving.',
  },
  leaders: {
    title: 'No leaderboard standings yet',
    description:
      'Top fans by prediction points will show up here after overs are scored.',
  },
};

export default function Match({
  activeTab,
  onTabChange,
  user,
  authLoading,
  onOpenAuth,
  onLogout,
}) {
  const desktopTabRefs = useRef([]);
  const mobileTabRefs = useRef([]);

  const currentTab = MATCH_TABS.find((t) => t.id === activeTab) || MATCH_TABS[0];
  const needsLogin = currentTab.requiresAuth && !user;
  const copy = EMPTY_COPY[currentTab.id];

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
          backgroundColor: 'rgba(7, 10, 18, 0.88)',
          borderColor: 'var(--kb-border)',
        }}
      >
        <div
          className="mx-auto w-full flex items-center justify-between gap-[var(--kb-space-3)] px-[var(--kb-space-4)] sm:px-[var(--kb-space-6)]"
          style={{
            maxWidth: 'var(--kb-max-width)',
            minHeight: 'var(--kb-header-height)',
          }}
        >
          <div className="flex items-center gap-[var(--kb-space-3)] min-w-0">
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
                className="text-xs font-medium px-[var(--kb-space-3)]"
                style={{ color: 'var(--kb-text-secondary)' }}
                aria-live="polite"
              >
                Checking...
              </span>
            ) : user ? (
              <>
                <span
                  className="hidden sm:inline-flex items-center gap-[var(--kb-space-2)] text-sm font-medium"
                  style={{ color: 'var(--kb-text-secondary)' }}
                >
                  <span className="truncate max-w-[10rem]" style={{ color: 'var(--kb-text)' }}>
                    {user.name}
                  </span>
                  <span className="kb-status-pill">{user.role}</span>
                </span>
                <button
                  type="button"
                  onClick={onLogout}
                  className="kb-btn-secondary"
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
                  fontSize: '0.875rem',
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
        className="mx-auto w-full flex-1 px-[var(--kb-space-4)] sm:px-[var(--kb-space-6)] py-[var(--kb-space-4)] sm:py-[var(--kb-space-6)] space-y-[var(--kb-space-5)]"
        style={{ maxWidth: 'var(--kb-max-width)' }}
      >
        {/* Hero Score Stage (video-style top stage) */}
        <section
          className="kb-stage p-[var(--kb-space-5)] sm:p-[var(--kb-space-8)]"
          aria-label="Match score stage"
        >
          <div className="flex flex-wrap items-center justify-between gap-[var(--kb-space-3)]">
            <span className="kb-status-pill">No active match</span>
            <span
              className="text-xs font-medium"
              style={{ color: 'var(--kb-text-secondary)' }}
            >
              Live stream feed not connected
            </span>
          </div>

          <div className="mt-[var(--kb-space-6)] sm:mt-[var(--kb-space-8)] flex flex-col md:flex-row md:items-end justify-between gap-[var(--kb-space-6)]">
            <div>
              <p
                className="text-xs font-semibold uppercase tracking-widest"
                style={{ color: 'var(--kb-text-secondary)' }}
              >
                Scoreboard
              </p>
              <div
                className="kb-score-number mt-[var(--kb-space-2)]"
                style={{ color: 'var(--kb-text)' }}
              >
                — / —
              </div>
              <p
                className="mt-[var(--kb-space-3)] text-sm sm:text-base"
                style={{ color: 'var(--kb-text-secondary)' }}
              >
                Match scores and wickets will appear here as soon as live data arrives.
              </p>
            </div>

            <div className="grid grid-cols-2 gap-[var(--kb-space-3)] sm:gap-[var(--kb-space-4)] w-full md:w-auto md:min-w-[16rem]">
              <div
                className="p-[var(--kb-space-3)] sm:p-[var(--kb-space-4)]"
                style={{
                  backgroundColor: 'rgba(7, 10, 18, 0.45)',
                  border: '1px solid var(--kb-border)',
                  borderRadius: 'var(--kb-radius-lg)',
                }}
              >
                <div
                  className="text-xs font-medium"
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
                  —.—
                </div>
              </div>
              <div
                className="p-[var(--kb-space-3)] sm:p-[var(--kb-space-4)]"
                style={{
                  backgroundColor: 'rgba(7, 10, 18, 0.45)',
                  border: '1px solid var(--kb-border)',
                  borderRadius: 'var(--kb-radius-lg)',
                }}
              >
                <div
                  className="text-xs font-medium"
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
                  —
                </div>
              </div>
            </div>
          </div>

          {/* Screen-reader live region reserved for future wickets & over totals */}
          <div className="sr-only" aria-live="polite" aria-atomic="true" />
        </section>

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
          aria-label={currentTab.label}
          className="kb-surface-card kb-panel-enter p-[var(--kb-space-6)] sm:p-[var(--kb-space-10)] text-center flex flex-col items-center justify-center"
          style={{ minHeight: '16rem' }}
        >
          <div
            className="inline-flex items-center justify-center mb-[var(--kb-space-4)]"
            style={{
              width: '3rem',
              height: '3rem',
              borderRadius: 'var(--kb-radius-lg)',
              backgroundColor: 'var(--kb-bg-elevated)',
              border: '1px solid var(--kb-border)',
              color: 'var(--kb-text-secondary)',
            }}
          >
            <TabIcon id={currentTab.id} />
          </div>

          {needsLogin ? (
            <>
              <h2
                className="text-lg sm:text-xl font-bold tracking-tight"
                style={{ color: 'var(--kb-text)' }}
              >
                Log in to use {currentTab.label}
              </h2>
              <p
                className="mt-[var(--kb-space-2)] max-w-md text-sm sm:text-base"
                style={{ color: 'var(--kb-text-secondary)' }}
              >
                Anyone can follow the match score and leaderboard. Log in or sign up to join{' '}
                {currentTab.label.toLowerCase()}.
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
            </>
          ) : (
            <>
              <h2
                className="text-lg sm:text-xl font-bold tracking-tight"
                style={{ color: 'var(--kb-text)' }}
              >
                {copy.title}
              </h2>
              <p
                className="mt-[var(--kb-space-2)] max-w-md text-sm sm:text-base"
                style={{ color: 'var(--kb-text-secondary)' }}
              >
                {copy.description}
              </p>
            </>
          )}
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
