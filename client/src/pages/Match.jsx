import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { apiUrl } from '../config.js';
import Ask from '../components/Ask.jsx';
import BallFeed from '../components/BallFeed.jsx';
import Charts from '../components/Charts.jsx';
import Chat from '../components/Chat.jsx';
import FullScorecard from '../components/FullScorecard.jsx';
import InningsSummaryCard from '../components/InningsSummaryCard.jsx';
import Leaderboard from '../components/Leaderboard.jsx';
import OtherMatchesRow from '../components/OtherMatchesRow.jsx';
import Predict from '../components/Predict.jsx';
import PushAlertToggle from '../components/PushAlertToggle.jsx';
import ReactionBar from '../components/ReactionBar.jsx';
import Scoreboard from '../components/Scoreboard.jsx';
import TelemetryDrawer from '../components/TelemetryDrawer.jsx';
import TeamFlag from '../components/TeamFlag.jsx';
import ThemeToggle from '../components/ThemeToggle.jsx';
import WinProbBar from '../components/WinProbBar.jsx';
import { useMatchSocket } from '../hooks/useMatchSocket.js';
import {
  applyBallToAnalytics,
  getCurrentOverBalls,
  mergeBalls,
  mergeChatMessage,
  patchBallCommentary,
} from '../utils/matchState.js';
import {
  formatSnapshotTime,
  loadOfflineSnapshot,
  saveOfflineSnapshot,
} from '../utils/offlineSnapshot.js';
import {
  SOUND_STORAGE_KEY,
  getSoundEventForBall,
  playMatchSound,
  unlockAndPingSound,
} from '../utils/soundEffects.js';
import {
  VOICE_STORAGE_KEY,
  getBallCommentaryText,
  isVoiceCommentarySupported,
  readStoredCommentaryLang,
  speakCommentaryLine,
  stopVoiceCommentary,
} from '../utils/voiceCommentary.js';

const LIVE_SUB_TABS = [
  { id: 'feed', label: 'Feed' },
  { id: 'scorecard', label: 'Scorecard' },
  { id: 'charts', label: 'Charts' },
];

export const MATCH_TABS = [
  { id: 'live', label: 'Live', requiresAuth: false },
  { id: 'predict', label: 'Predict', requiresAuth: true },
  { id: 'chat', label: 'Chat', requiresAuth: true },
  { id: 'ask', label: 'Ask', requiresAuth: true },
  { id: 'leaders', label: 'Leaders', requiresAuth: false },
];

const DESKTOP_SIDE_TABS = MATCH_TABS.filter((t) => t.id !== 'live');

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
        color: 'var(--kb-on-accent)',
      }}
    >
      <svg
        width="19"
        height="19"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <circle cx="12" cy="12" r="8.5" strokeWidth="2" />
        <g transform="rotate(-45 12 12)">
          <path d="M10.1 4.1c1 5.2 1 10.6 0 15.8" strokeWidth="1.35" />
          <path d="M13.9 4.1c-1 5.2-1 10.6 0 15.8" strokeWidth="1.35" />
          <path d="M8.3 5.2c1 4.5 1 9.1 0 13.6" strokeWidth="1.05" strokeDasharray="1.1 1.6" />
          <path d="M15.7 5.2c-1 4.5-1 9.1 0 13.6" strokeWidth="1.05" strokeDasharray="1.1 1.6" />
        </g>
      </svg>
    </span>
  );
}

export default function Match({
  activeTab,
  onTabChange,
  token,
  user,
  authLoading,
  onOpenAuth,
  onUpdateName,
  onLogout,
}) {
  const desktopTabRefs = useRef([]);
  const mobileTabRefs = useRef([]);
  const scoreStageRef = useRef(null);
  const latestSeqRef = useRef(-1);
  const matchMetaRef = useRef({ cycle: null, innings: null });

  const [match, setMatch] = useState(null);
  const [selectedExternalMatch, setSelectedExternalMatch] = useState(null);
  const viewingRealRef = useRef(false);
  const analyticsCycleRef = useRef(null);
  const [liveSubTab, setLiveSubTab] = useState('feed');
  const [chatFocusKey, setChatFocusKey] = useState(0);
  const headerRef = useRef(null);
  const desktopSubTabsAnchorRef = useRef(null);
  const mobileSubTabsAnchorRef = useRef(null);
  const mobilePanelAnchorRef = useRef(null);
  const [scorecard, setScorecard] = useState(null);
  const [fullScorecard, setFullScorecard] = useState(null);
  const [loadingFullScorecard, setLoadingFullScorecard] = useState(false);
  const [fullScorecardError, setFullScorecardError] = useState('');
  const [scorecardInnings, setScorecardInnings] = useState(null);
  const lastFullFetchAtRef = useRef(0);
  const [analytics, setAnalytics] = useState(null);
  const [loadingAnalytics, setLoadingAnalytics] = useState(false);
  const [analyticsError, setAnalyticsError] = useState('');
  const [otherMatches, setOtherMatches] = useState({ matches: [], updatedAt: null });
  const [loadingOtherMatches, setLoadingOtherMatches] = useState(true);
  const [initialLastSeq, setInitialLastSeq] = useState(null);
  const [loadingMatch, setLoadingMatch] = useState(true);
  const [matchError, setMatchError] = useState('');
  const [offlineSnapshotMeta, setOfflineSnapshotMeta] = useState(null);
  const [showCompactBar, setShowCompactBar] = useState(false);
  const [showScrollTop, setShowScrollTop] = useState(false);
  const [profileMenuOpen, setProfileMenuOpen] = useState(false);
  const [editingName, setEditingName] = useState(false);
  const [nameDraft, setNameDraft] = useState('');
  const [nameSaving, setNameSaving] = useState(false);
  const [nameError, setNameError] = useState('');
  const [toolbarTip, setToolbarTip] = useState(null);
  const [controlsMenuOpen, setControlsMenuOpen] = useState(false);
  const [telemetryOpen, setTelemetryOpen] = useState(false);
  const profileMenuRef = useRef(null);
  const controlsMenuRef = useRef(null);
  const toolbarRef = useRef(null);
  const toolbarTipTimerRef = useRef(null);

  useEffect(() => {
    if (!controlsMenuOpen) return undefined;
    const onPointerDown = (e) => {
      if (controlsMenuRef.current && !controlsMenuRef.current.contains(e.target)) {
        setControlsMenuOpen(false);
      }
    };
    const onKeyDown = (e) => {
      if (e.key === 'Escape') setControlsMenuOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [controlsMenuOpen]);

  useEffect(() => {
    return () => {
      if (toolbarTipTimerRef.current) {
        clearTimeout(toolbarTipTimerRef.current);
      }
    };
  }, []);

  function showMobileToolbarTip(event) {
    if (typeof window === 'undefined' || window.innerWidth >= 768) return;
    const btn = event.target?.closest?.('button');
    const toolbar = toolbarRef.current;
    if (!btn || !toolbar || !toolbar.contains(btn)) return;

    const toolbarRect = toolbar.getBoundingClientRect();
    const btnRect = btn.getBoundingClientRect();
    const centerX = btnRect.left - toolbarRect.left + btnRect.width / 2;

    // Wait one frame so toggle buttons expose their updated aria-label.
    window.requestAnimationFrame(() => {
      const raw = (btn.getAttribute('aria-label') || btn.getAttribute('title') || '').trim();
      if (!raw) return;
      let label = raw;
      if (/mute match sound/i.test(raw)) label = 'Sound on';
      else if (/enable match sound/i.test(raw)) label = 'Sound off';
      else if (/turn off voice/i.test(raw)) label = 'Voice on';
      else if (/turn on voice/i.test(raw)) label = 'Voice off';
      else if (/telemetry|status/i.test(raw)) label = 'Status';
      else if (/turn off.*push|disable.*alert/i.test(raw)) label = 'Alerts on';
      else if (/turn on.*push|enable.*alert/i.test(raw)) label = 'Alerts off';
      else if (/light theme/i.test(raw)) label = 'Dark theme';
      else if (/dark theme/i.test(raw)) label = 'Light theme';

      if (toolbarTipTimerRef.current) {
        clearTimeout(toolbarTipTimerRef.current);
      }
      setToolbarTip({ label, left: centerX });
      toolbarTipTimerRef.current = setTimeout(() => {
        setToolbarTip(null);
        toolbarTipTimerRef.current = null;
      }, 1600);
    });
  }

  const [balls, setBalls] = useState([]);
  const [messages, setMessages] = useState([]);
  const [loadingChat, setLoadingChat] = useState(true);
  const [chatError, setChatError] = useState('');
  const [leaderboard, setLeaderboard] = useState([]);
  const [loadingLeaderboard, setLoadingLeaderboard] = useState(true);
  const [leaderboardError, setLeaderboardError] = useState('');
  const [myPredictions, setMyPredictions] = useState([]);
  const [myPredictionStats, setMyPredictionStats] = useState(null);
  const [predictionScope, setPredictionScope] = useState('all');
  const [announcement, setAnnouncement] = useState('');
  const [reactionBurst, setReactionBurst] = useState(null);
  const [lastBallLatencyMs, setLastBallLatencyMs] = useState(null);
  const [soundEnabled, setSoundEnabled] = useState(() => {
    if (typeof window === 'undefined' || !window.localStorage) return false;
    try {
      return window.localStorage.getItem(SOUND_STORAGE_KEY) === 'true';
    } catch {
      return false;
    }
  });
  const [voiceEnabled, setVoiceEnabled] = useState(() => {
    if (typeof window === 'undefined' || !window.localStorage) return false;
    try {
      return window.localStorage.getItem(VOICE_STORAGE_KEY) === 'true';
    } catch {
      return false;
    }
  });
  const voiceSupported = isVoiceCommentarySupported();
  const soundEnabledRef = useRef(soundEnabled);
  const voiceEnabledRef = useRef(voiceEnabled);
  const maxSeqOnConnectRef = useRef(null);
  const lastSpokenSeqRef = useRef(-1);
  const lastSoundAtRef = useRef(0);
  const reactionBurstIdRef = useRef(0);

  useEffect(() => {
    soundEnabledRef.current = soundEnabled;
  }, [soundEnabled]);

  useEffect(() => {
    voiceEnabledRef.current = voiceEnabled;
  }, [voiceEnabled]);

  // Immediately stop speech on unmount.
  useEffect(() => {
    return () => {
      stopVoiceCommentary();
    };
  }, []);

  useEffect(() => {
    if (!profileMenuOpen) return undefined;
    const onPointerDown = (e) => {
      if (profileMenuRef.current && !profileMenuRef.current.contains(e.target)) {
        setProfileMenuOpen(false);
        setEditingName(false);
        setNameError('');
      }
    };
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        setProfileMenuOpen(false);
        setEditingName(false);
        setNameError('');
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [profileMenuOpen]);

  function handleToggleSound() {
    const next = !soundEnabled;
    setSoundEnabled(next);
    soundEnabledRef.current = next;
    try {
      window.localStorage?.setItem(SOUND_STORAGE_KEY, next ? 'true' : 'false');
    } catch {
      // Ignore storage failures.
    }
    if (next) {
      // Synchronously unlock Web Audio inside the click gesture.
      unlockAndPingSound();
    }
  }

  function handleToggleVoice() {
    const next = !voiceEnabled;
    setVoiceEnabled(next);
    voiceEnabledRef.current = next;
    try {
      window.localStorage?.setItem(VOICE_STORAGE_KEY, next ? 'true' : 'false');
    } catch {
      // Ignore storage failures.
    }
    if (next) {
      // No extra spoken announcement — speak only the latest real event once.
      const latestBall = !viewingRealRef.current && balls.length > 0 ? balls[0] : null;
      if (latestBall && latestBall.seq > lastSpokenSeqRef.current) {
        const lang = readStoredCommentaryLang();
        const line = getBallCommentaryText(latestBall, lang);
        if (line && token) {
          lastSpokenSeqRef.current = latestBall.seq;
          speakCommentaryLine(line, { lang, token });
        }
      }
    } else {
      stopVoiceCommentary();
    }
  }

  const currentTab = MATCH_TABS.find((t) => t.id === activeTab) || MATCH_TABS[0];
  const desktopSideTabId = currentTab.id === 'live' ? 'predict' : currentTab.id;

  const fetchMatch = useCallback(async () => {
    setMatchError('');
    try {
      const res = await fetch(apiUrl('/api/matches'));
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        throw new Error(body?.error || 'Could not load match data.');
      }
      const data = await res.json();
      const activeMatch =
        (data.matches || []).find((m) => m.source === 'cricketdata') ||
        data.matches?.[0] ||
        null;

      if (!activeMatch) {
        throw new Error('No live or recent match data available yet.');
      }

      matchMetaRef.current = {
        cycle: activeMatch.cycle ?? 1,
        innings: activeMatch.innings ?? 1,
      };
      setOfflineSnapshotMeta(null);
      setMatch(activeMatch);
      setInitialLastSeq((prev) => {
        if (prev === null) {
          const baseline = activeMatch.lastSeq ?? 0;
          maxSeqOnConnectRef.current = baseline;
          return baseline;
        }
        return prev;
      });
    } catch (err) {
      const snapshot = loadOfflineSnapshot();
      if (snapshot && snapshot.match) {
        setMatch(snapshot.match);
        if (snapshot.scorecard) {
          setScorecard(snapshot.scorecard);
        }
        setOfflineSnapshotMeta({
          isSimulated: Boolean(snapshot.isSimulated),
          savedAt: snapshot.savedAt,
        });
        setMatchError('');
      } else {
        setMatchError(err.message || 'Unable to load match data.');
      }
    } finally {
      setLoadingMatch(false);
    }
  }, []);

  const activeMatchId = match?.id ?? null;

  // Build isolated match view when user clicks a different match in "Other matches".
  const displayedMatch = useMemo(() => {
    if (!selectedExternalMatch) return match;
    const scores = Array.isArray(selectedExternalMatch.score)
      ? selectedExternalMatch.score
      : [];
    const latest = scores.length > 0 ? scores[scores.length - 1] : null;
    const first = scores.length > 0 ? scores[0] : null;
    const innings = scores.length >= 2 ? 2 : 1;
    const status = selectedExternalMatch.matchEnded
      ? 'ended'
      : !selectedExternalMatch.matchStarted
        ? 'upcoming'
        : 'live';
    const homeName = selectedExternalMatch.teams?.[0] || 'Team A';
    const awayName = selectedExternalMatch.teams?.[1] || 'Team B';
    const homeShort = selectedExternalMatch.shortNames?.[0] || homeName.slice(0, 4).toUpperCase();
    const awayShort = selectedExternalMatch.shortNames?.[1] || awayName.slice(0, 4).toUpperCase();
    return {
      ...(match ?? {}),
      id: activeMatchId || selectedExternalMatch.id,
      externalId: selectedExternalMatch.id,
      teams: {
        home: { name: homeName, shortName: homeShort },
        away: { name: awayName, shortName: awayShort },
      },
      squads: { home: [], away: [] },
      innings,
      target: innings === 2 && first ? Number(first.runs ?? 0) + 1 : null,
      status,
      matchStarted: Boolean(selectedExternalMatch.matchStarted),
      matchEnded: Boolean(selectedExternalMatch.matchEnded),
      source: 'cricketdata',
      matchType: selectedExternalMatch.matchType ?? '',
      venue: selectedExternalMatch.venue ?? '',
      statusText: selectedExternalMatch.status ?? '',
      apiScores: scores,
      score: latest
        ? {
            runs: latest.runs ?? 0,
            wickets: latest.wickets ?? 0,
            overs: String(latest.overs ?? '0'),
            runRate: Number(latest.runRate ?? 0),
          }
        : { runs: 0, wickets: 0, overs: '0', runRate: 0 },
      // Hide win probability on external matches unless server supplies one explicitly.
      winProbability: selectedExternalMatch.winProbability ?? null,
      lastSummary: null,
      nextPredictOver: null,
    };
  }, [match, selectedExternalMatch, activeMatchId]);

  const displayedExternalId = displayedMatch?.externalId ?? null;

  const handleSelectOtherMatch = useCallback(
    (selected) => {
      if (!selected) return;
      stopVoiceCommentary();
      viewingRealRef.current = true;
      setSelectedExternalMatch(selected);
      setScorecard(null);
      setFullScorecard(null);
      setFullScorecardError('');
      setScorecardInnings(null);
      setAnalytics(null);
      setAnalyticsError('');
      setAnnouncement('');
    },
    []
  );

  const handleBackToDemo = useCallback(() => {
    stopVoiceCommentary();
    viewingRealRef.current = false;
    setSelectedExternalMatch(null);
    setScorecard(null);
    setFullScorecard(null);
    setFullScorecardError('');
    setScorecardInnings(null);
    setAnalytics(null);
    setAnalyticsError('');
    setAnnouncement('');
  }, []);

  useEffect(() => {
    viewingRealRef.current = Boolean(selectedExternalMatch);
  }, [selectedExternalMatch]);

  const fetchScorecard = useCallback(async () => {
    if (!activeMatchId) return;
    const reqExternalId = selectedExternalMatch?.id ?? null;
    try {
      const qs = reqExternalId
        ? `?externalId=${encodeURIComponent(reqExternalId)}`
        : '';
      const res = await fetch(
        apiUrl(`/api/matches/${encodeURIComponent(activeMatchId)}/scorecard${qs}`)
      );
      if (!res.ok) return;
      const data = await res.json();
      // Ignore stale response if user switched views mid-request.
      if (Boolean(reqExternalId) !== viewingRealRef.current) return;
      setScorecard(data);
    } catch {
      // Non-fatal: scorecard refreshes again on next ball or reconnect.
    }
  }, [activeMatchId, selectedExternalMatch?.id]);

  const fetchAnalytics = useCallback(async () => {
    if (!activeMatchId) return;
    const reqExternalId = selectedExternalMatch?.id ?? null;
    setLoadingAnalytics(true);
    setAnalyticsError('');
    try {
      const qs = reqExternalId
        ? `?externalId=${encodeURIComponent(reqExternalId)}`
        : '';
      const res = await fetch(
        apiUrl(`/api/matches/${encodeURIComponent(activeMatchId)}/analytics${qs}`)
      );
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        throw new Error(body?.error || 'Could not load charts.');
      }
      const data = await res.json();
      if (Boolean(reqExternalId) !== viewingRealRef.current) return;
      analyticsCycleRef.current = data.cycle ?? null;
      setAnalytics(data);
    } catch (err) {
      if (Boolean(reqExternalId) !== viewingRealRef.current) return;
      setAnalyticsError(err.message || 'Unable to load charts.');
    } finally {
      setLoadingAnalytics(false);
    }
  }, [activeMatchId, selectedExternalMatch?.id]);

  const fetchOtherMatches = useCallback(async () => {
    try {
      const res = await fetch(apiUrl('/api/live-scores'));
      if (!res.ok) return;
      const data = await res.json();
      setOtherMatches({
        matches: Array.isArray(data.matches) ? data.matches : [],
        updatedAt: data.updatedAt ?? null,
      });
    } catch {
      // Non-fatal: keep previous cached/empty state without fake data.
    } finally {
      setLoadingOtherMatches(false);
    }
  }, []);

  const fetchLeaderboard = useCallback(async () => {
    if (!activeMatchId) return;
    setLeaderboardError('');
    try {
      const res = await fetch(apiUrl(`/api/matches/${encodeURIComponent(activeMatchId)}/leaderboard`));
      if (!res.ok) {
        setLeaderboardError('Could not load leaderboard.');
        return;
      }
      const data = await res.json();
      if (Array.isArray(data.leaderboard)) {
        setLeaderboard(data.leaderboard);
      }
    } catch {
      setLeaderboardError('Network error while loading leaderboard.');
    } finally {
      setLoadingLeaderboard(false);
    }
  }, [activeMatchId]);

  const fetchMyPredictions = useCallback(async (scopeOverride = null) => {
    if (!token || !activeMatchId) {
      setMyPredictions([]);
      setMyPredictionStats(null);
      return;
    }
    const targetScope = scopeOverride ?? predictionScope;
    try {
      const res = await fetch(
        apiUrl(`/api/matches/${encodeURIComponent(activeMatchId)}/predictions/me?scope=${encodeURIComponent(targetScope)}`),
        {
          headers: { Authorization: `Bearer ${token}` },
        }
      );
      if (res.status === 401) {
        onLogout?.();
        return;
      }
      if (!res.ok) return;
      const data = await res.json();
      if (Array.isArray(data.predictions)) {
        setMyPredictions(data.predictions);
      }
      if (data.stats) {
        setMyPredictionStats(data.stats);
      }
    } catch {
      // Non-fatal: user can still submit new predictions.
    }
  }, [token, activeMatchId, predictionScope, onLogout]);

  const fetchChat = useCallback(async () => {
    if (!activeMatchId) return;
    setChatError('');
    try {
      const res = await fetch(
        apiUrl(`/api/matches/${encodeURIComponent(activeMatchId)}/chat?limit=50`)
      );
      if (!res.ok) {
        setChatError('Could not load recent chat messages.');
        return;
      }
      const data = await res.json();
      if (Array.isArray(data.messages)) {
        setMessages((prev) => {
          let next = prev;
          for (const msg of data.messages) {
            next = mergeChatMessage(next, msg);
          }
          return next;
        });
      }
    } catch {
      setChatError('Network error while loading chat.');
    } finally {
      setLoadingChat(false);
    }
  }, [activeMatchId]);

  useEffect(() => {
    fetchMatch();
    fetchOtherMatches();
  }, [fetchMatch, fetchOtherMatches]);

  useEffect(() => {
    if (!activeMatchId) return;
    fetchScorecard();
    fetchLeaderboard();
    fetchChat();
  }, [activeMatchId, fetchScorecard, fetchLeaderboard, fetchChat]);

  useEffect(() => {
    fetchMyPredictions();
  }, [fetchMyPredictions]);

  // Persist public offline scorecard snapshot whenever live data is present.
  useEffect(() => {
    if (offlineSnapshotMeta || !displayedMatch) return;
    const isSimulated = displayedMatch.source !== 'cricketdata';
    saveOfflineSnapshot({
      matchId: displayedMatch.externalId || displayedMatch.id || 'demo',
      isSimulated,
      match: displayedMatch,
      scorecard,
    });
  }, [displayedMatch, scorecard, offlineSnapshotMeta]);

  const effectiveScorecardInnings =
    scorecardInnings ?? (displayedMatch?.innings === 2 ? 2 : 1);

  const fetchFullScorecard = useCallback(
    async ({ force = false, inningsOverride = null } = {}) => {
      if (!activeMatchId) return;
      const now = Date.now();
      if (!force && now - lastFullFetchAtRef.current < 1500) {
        return;
      }
      lastFullFetchAtRef.current = now;
      const reqExternalId = selectedExternalMatch?.id ?? null;
      const targetInn = inningsOverride ?? effectiveScorecardInnings;
      setLoadingFullScorecard(true);
      setFullScorecardError('');
      try {
        const params = new URLSearchParams({ full: 'true', innings: String(targetInn) });
        if (reqExternalId) params.set('externalId', reqExternalId);
        const res = await fetch(
          apiUrl(`/api/matches/${encodeURIComponent(activeMatchId)}/scorecard?${params.toString()}`)
        );
        if (!res.ok) {
          const body = await res.json().catch(() => null);
          throw new Error(body?.error || 'Could not load full scorecard.');
        }
        const data = await res.json();
        if (Boolean(reqExternalId) !== viewingRealRef.current) return;
        setFullScorecard(data);
      } catch (err) {
        if (Boolean(reqExternalId) !== viewingRealRef.current) return;
        setFullScorecardError(err.message || 'Unable to load full scorecard.');
      } finally {
        setLoadingFullScorecard(false);
      }
    },
    [activeMatchId, selectedExternalMatch?.id, effectiveScorecardInnings]
  );

  // Fetch analytics lazily ONLY when Charts sub-tab is open (or view/cycle changes).
  useEffect(() => {
    if (liveSubTab !== 'charts' || !activeMatchId) return;
    fetchAnalytics();
  }, [liveSubTab, activeMatchId, selectedExternalMatch?.id, match?.cycle, fetchAnalytics]);

  // Fetch full scorecard lazily ONLY when Scorecard sub-tab is open (or view/innings/cycle changes).
  useEffect(() => {
    if (liveSubTab !== 'scorecard' || !activeMatchId) return;
    fetchFullScorecard({ force: true });
  }, [liveSubTab, activeMatchId, selectedExternalMatch?.id, effectiveScorecardInnings, match?.cycle, fetchFullScorecard]);

  // Reveal compact sticky bar only after the big score card scrolls under the header.
  useEffect(() => {
    const el = scoreStageRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') return undefined;

    const observer = new IntersectionObserver(
      ([entry]) => {
        setShowCompactBar(!entry.isIntersecting);
      },
      {
        rootMargin: '-60px 0px 0px 0px',
        threshold: 0.05,
      }
    );

    observer.observe(el);
    return () => observer.disconnect();
  }, [loadingMatch]);

  // Show the mobile scroll-to-top arrow after scrolling down a bit.
  useEffect(() => {
    const onScroll = () => {
      setShowScrollTop(window.scrollY > 200);
    };
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  const handleSocketEvent = useCallback(
    (msg) => {
      if (msg.type === 'ball') {
        setBalls((prev) => mergeBalls(prev, msg));

        if (msg.seq > latestSeqRef.current) {
          latestSeqRef.current = msg.seq;
          const nowMs = Date.now();
          if (typeof msg.ts === 'number' && Number.isFinite(msg.ts)) {
            setLastBallLatencyMs(Math.max(0, nowMs - msg.ts));
          }
          const isFreshLive =
            maxSeqOnConnectRef.current !== null &&
            msg.seq > maxSeqOnConnectRef.current &&
            typeof msg.ts === 'number' &&
            Math.abs(nowMs - msg.ts) < 20_000;
          const soundEvent = getSoundEventForBall(msg, {
            enabled: soundEnabledRef.current,
            isDemoActive: !viewingRealRef.current,
            isFreshLive,
            lastPlayedAtMs: lastSoundAtRef.current,
            nowMs,
          });
          if (soundEvent) {
            lastSoundAtRef.current = nowMs;
            playMatchSound(soundEvent);
          }
          // Speak each new live demo ball once — skip replays and duplicates.
          if (
            voiceEnabledRef.current &&
            !viewingRealRef.current &&
            isFreshLive &&
            msg.seq > lastSpokenSeqRef.current
          ) {
            const lang = readStoredCommentaryLang();
            const line = getBallCommentaryText(msg, lang);
            if (line && token) {
              lastSpokenSeqRef.current = msg.seq;
              speakCommentaryLine(line, { lang, token });
            }
          }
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
          if (!viewingRealRef.current) {
            fetchScorecard();
            if (liveSubTab === 'scorecard') {
              fetchFullScorecard({ force: Boolean(msg.wicket) });
            }
            // Fold live ball into cached analytics locally — zero per-ball refetch storm.
            setAnalytics((prev) =>
              prev ? applyBallToAnalytics(prev, msg, matchMetaRef.current) : prev
            );

            if (msg.wicket) {
              const playerOut = msg.wicket.playerOut || msg.batter;
              const kind = msg.wicket.kind ? msg.wicket.kind.replace('_', ' ') : 'out';
              setAnnouncement(
                `Wicket! ${playerOut} out, ${kind}. Score ${msg.score.runs} for ${msg.score.wickets}.`
              );
            }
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

        if (phaseChanged && !viewingRealRef.current) {
          fetchMatch();
          fetchScorecard();
          if (liveSubTab === 'charts') {
            fetchAnalytics();
          }
          if (liveSubTab === 'scorecard') {
            fetchFullScorecard({ force: true });
          }
        }
        return;
      }

      if (msg.type === 'over_complete') {
        if (
          !viewingRealRef.current &&
          typeof msg.over === 'number' &&
          typeof msg.actualRuns === 'number'
        ) {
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
        return;
      }

      if (msg.type === 'chat' && msg.message) {
        setMessages((prev) => mergeChatMessage(prev, msg.message));
        return;
      }

      if (msg.type === 'commentary') {
        setBalls((prev) => patchBallCommentary(prev, msg));
        return;
      }

      if (msg.type === 'win_prob' && msg.winProbability) {
        setMatch((prev) =>
          prev ? { ...prev, winProbability: msg.winProbability } : prev
        );
        return;
      }

      if (msg.type === 'reactions' && msg.counts) {
        if (!viewingRealRef.current) {
          reactionBurstIdRef.current += 1;
          setReactionBurst({ id: reactionBurstIdRef.current, counts: msg.counts });
        }
        return;
      }

      if (msg.type === 'innings_summary' && msg.summary) {
        if (!viewingRealRef.current) {
          setMatch((prev) =>
            prev ? { ...prev, lastSummary: msg.summary } : prev
          );
          const nowMs = Date.now();
          if (
            soundEnabledRef.current &&
            nowMs - lastSoundAtRef.current >= 1500
          ) {
            lastSoundAtRef.current = nowMs;
            playMatchSound('innings_end');
          }
        }
        return;
      }

      if (msg.type === 'external_matches_update') {
        fetchOtherMatches();
        return;
      }

      if (msg.type === 'match_update') {
        fetchMatch();
        fetchOtherMatches();
      }
    },
    [token, liveSubTab, fetchMatch, fetchOtherMatches, fetchScorecard, fetchFullScorecard, fetchAnalytics, fetchMyPredictions]
  );

  const handleReconnect = useCallback(() => {
    if (latestSeqRef.current >= 0) {
      maxSeqOnConnectRef.current = Math.max(
        maxSeqOnConnectRef.current ?? 0,
        latestSeqRef.current
      );
    }
    fetchMatch();
    fetchScorecard();
    fetchOtherMatches();
    fetchLeaderboard();
    fetchChat();
    if (liveSubTab === 'charts') {
      fetchAnalytics();
    }
    if (liveSubTab === 'scorecard') {
      fetchFullScorecard({ force: true });
    }
    if (token) {
      fetchMyPredictions();
    }
  }, [liveSubTab, fetchMatch, fetchScorecard, fetchFullScorecard, fetchAnalytics, fetchOtherMatches, fetchLeaderboard, fetchChat, fetchMyPredictions, token]);

  const {
    status: socketStatus,
    showReconnectingBanner,
    reconnectAttempt,
  } = useMatchSocket({
    matchId: activeMatchId,
    initialLastSeq,
    enabled: Boolean(activeMatchId) && initialLastSeq !== null,
    onEvent: handleSocketEvent,
    onReconnect: handleReconnect,
  });

  const currentOverBalls = useMemo(
    () => getCurrentOverBalls(balls, match?.innings ?? 1),
    [balls, match?.innings]
  );

  function handleTabKeyDown(event, index, listRef, tabsList) {
    let nextIndex = index;
    if (event.key === 'ArrowRight') {
      nextIndex = (index + 1) % tabsList.length;
    } else if (event.key === 'ArrowLeft') {
      nextIndex = (index - 1 + tabsList.length) % tabsList.length;
    } else if (event.key === 'Home') {
      nextIndex = 0;
    } else if (event.key === 'End') {
      nextIndex = tabsList.length - 1;
    } else {
      return;
    }

    event.preventDefault();
    const nextTab = tabsList[nextIndex];
    onTabChange(nextTab.id);
    listRef.current[nextIndex]?.focus();
  }

  function renderSidePanel(tabId) {
    if (tabId === 'predict') {
      if (selectedExternalMatch) {
        return (
          <div className="kb-surface-card p-[var(--kb-space-6)] text-center space-y-[var(--kb-space-3)]">
            <h2
              className="text-lg font-bold tracking-tight"
              style={{ color: 'var(--kb-text)' }}
            >
              Live predictions
            </h2>
            <p
              className="text-sm"
              style={{ color: 'var(--kb-text-secondary)' }}
            >
              Next-over predictions run on the live simulated match. Switch back to make a pick.
            </p>
            <button
              type="button"
              onClick={handleBackToDemo}
              className="kb-btn-primary"
            >
              Back to Live
            </button>
          </div>
        );
      }
      return (
        <Predict
          match={match}
          user={user}
          token={token}
          myPredictions={myPredictions}
          stats={myPredictionStats}
          scope={predictionScope}
          onScopeChange={(nextScope) => {
            setPredictionScope(nextScope);
            fetchMyPredictions(nextScope);
          }}
          onOpenAuth={onOpenAuth}
          onPredictionCreated={(created) =>
            setMyPredictions((prev) =>
              prev.some((p) => p.id === created.id) ? prev : [created, ...prev]
            )
          }
          onUnauthorized={onLogout}
          onConflict={() => {
            fetchMatch();
            fetchMyPredictions();
          }}
        />
      );
    }

    if (tabId === 'leaders') {
      return (
        <Leaderboard
          leaderboard={leaderboard}
          user={user}
          loading={loadingLeaderboard}
          error={leaderboardError}
          onRetry={() => {
            setLoadingLeaderboard(true);
            fetchLeaderboard();
          }}
        />
      );
    }

    if (tabId === 'chat') {
      return (
        <Chat
          matchId={activeMatchId}
          messages={messages}
          scrollToLatestKey={chatFocusKey}
          loading={loadingChat}
          error={chatError}
          onRetry={() => {
            setLoadingChat(true);
            fetchChat();
          }}
          user={user}
          token={token}
          onOpenAuth={onOpenAuth}
          onMessageSent={(msg) => setMessages((prev) => mergeChatMessage(prev, msg))}
          onUnauthorized={onLogout}
        />
      );
    }

    if (tabId === 'ask') {
      return (
        <Ask
          key={displayedExternalId || activeMatchId || 'ask'}
          matchId={activeMatchId}
          externalId={displayedExternalId}
          user={user}
          token={token}
          onOpenAuth={onOpenAuth}
          onUnauthorized={onLogout}
        />
      );
    }

    return null;
  }

  function renderScorecardSubTab() {
    const isRealData = displayedMatch?.source === 'cricketdata';
    const apiScores = Array.isArray(displayedMatch?.apiScores) ? displayedMatch.apiScores : [];
    const realBatters = (scorecard?.batters || []).filter((b) => b && b.name && b.name !== '—');
    const realBowler =
      scorecard?.bowler && scorecard.bowler.name && scorecard.bowler.name !== '—'
        ? scorecard.bowler
        : null;

    if (realBatters.length === 0 && !realBowler && apiScores.length === 0) {
      return (
        <div className="kb-surface-card p-[var(--kb-space-8)] text-center space-y-[var(--kb-space-2)]">
          <h2 className="text-lg font-bold tracking-tight" style={{ color: 'var(--kb-text)' }}>
            Scorecard unavailable
          </h2>
          <p className="text-sm" style={{ color: 'var(--kb-text-secondary)' }}>
            {isRealData
              ? scorecard?.reason || 'Detailed batting and bowling figures are not provided by the API for this match.'
              : 'Live batters and bowler figures will appear once play begins.'}
          </p>
        </div>
      );
    }

    return (
      <div className="space-y-[var(--kb-space-4)]">
        {apiScores.length > 0 && (
          <section className="kb-surface-card p-[var(--kb-space-4)] space-y-[var(--kb-space-2)]" aria-label="Innings totals">
            <h3 className="text-xs font-bold uppercase tracking-wider" style={{ color: 'var(--kb-text-secondary)' }}>
              Innings totals
            </h3>
            {apiScores.map((s, idx) => (
              <div key={idx} className="flex items-baseline justify-between gap-3 text-sm">
                <span className="font-medium truncate" style={{ color: 'var(--kb-text-secondary)' }}>
                  {s.inning || `Innings ${idx + 1}`}
                </span>
                <span className="font-bold shrink-0" style={{ color: 'var(--kb-text)', fontVariantNumeric: 'tabular-nums' }}>
                  {s.runs}/{s.wickets} ({s.overs} ov · RR {Number(s.runRate ?? 0).toFixed(2)})
                </span>
              </div>
            ))}
          </section>
        )}

        {(realBatters.length > 0 || realBowler) && (
          <section className="kb-surface-card p-[var(--kb-space-4)] space-y-[var(--kb-space-4)]" aria-label="Batting and bowling scorecard">
            {realBatters.length > 0 && (
              <div className="space-y-2">
                <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider" style={{ color: 'var(--kb-text-muted)' }}>
                  <span>Batting</span>
                  <span style={{ fontVariantNumeric: 'tabular-nums' }}>R (B) · 4s · 6s · SR</span>
                </div>
                {realBatters.map((b) => (
                  <div key={b.name} className="flex items-center justify-between gap-2 text-sm">
                    <span className="font-semibold truncate" style={{ color: 'var(--kb-text)' }}>
                      {b.name}{b.onStrike ? '*' : ''}
                    </span>
                    <span className="shrink-0 font-semibold" style={{ color: 'var(--kb-text)', fontVariantNumeric: 'tabular-nums' }}>
                      {b.runs} <span style={{ color: 'var(--kb-text-secondary)' }}>({b.balls})</span>
                      <span className="text-xs ml-2" style={{ color: 'var(--kb-text-muted)' }}>
                        {b.fours}·{b.sixes} · {Number(b.strikeRate ?? 0).toFixed(1)}
                      </span>
                    </span>
                  </div>
                ))}
              </div>
            )}

            {realBowler && (
              <div className="space-y-2 pt-[var(--kb-space-3)] border-t" style={{ borderColor: 'var(--kb-border)' }}>
                <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider" style={{ color: 'var(--kb-text-muted)' }}>
                  <span>Bowling</span>
                  <span style={{ fontVariantNumeric: 'tabular-nums' }}>W-R (Ov) · Econ</span>
                </div>
                <div className="flex items-center justify-between gap-2 text-sm">
                  <span className="font-semibold truncate" style={{ color: 'var(--kb-text)' }}>
                    {realBowler.name}
                  </span>
                  <span className="shrink-0 font-semibold" style={{ color: 'var(--kb-text)', fontVariantNumeric: 'tabular-nums' }}>
                    {realBowler.wickets}-{realBowler.runs}{' '}
                    <span style={{ color: 'var(--kb-text-secondary)' }}>({realBowler.overs})</span>
                    <span className="text-xs ml-2" style={{ color: 'var(--kb-text-muted)' }}>
                      {Number(realBowler.economy ?? 0).toFixed(2)}
                    </span>
                  </span>
                </div>
              </div>
            )}
          </section>
        )}
      </div>
    );
  }

  function scrollToMobilePanel() {
    const reduceMotion =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    requestAnimationFrame(() => {
      const anchorEl = mobilePanelAnchorRef.current;
      if (!anchorEl) return;
      const headerHeight = headerRef.current?.getBoundingClientRect().height ?? 60;
      const targetTop = Math.max(
        0,
        anchorEl.getBoundingClientRect().top + window.scrollY - headerHeight - 8
      );
      window.scrollTo({
        top: targetTop,
        behavior: reduceMotion ? 'auto' : 'smooth',
      });
    });
  }

  function handleSelectMobileTab(tabId) {
    if (tabId === 'chat') {
      setChatFocusKey((k) => k + 1);
    }
    if (tabId !== currentTab.id) {
      onTabChange(tabId);
    }
    scrollToMobilePanel();
  }

  function handleSelectLiveSubTab(nextTabId) {
    if (nextTabId === liveSubTab) return;
    setLiveSubTab(nextTabId);
    const reduceMotion =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    requestAnimationFrame(() => {
      const anchorEl = window.matchMedia('(min-width: 1024px)').matches
        ? desktopSubTabsAnchorRef.current
        : mobileSubTabsAnchorRef.current;
      if (!anchorEl) return;
      const headerHeight = headerRef.current?.getBoundingClientRect().height ?? 60;
      const anchorTop = Math.max(
        0,
        anchorEl.getBoundingClientRect().top + window.scrollY - headerHeight
      );
      if (window.scrollY > anchorTop + 4) {
        window.scrollTo({
          top: anchorTop,
          behavior: reduceMotion ? 'auto' : 'smooth',
        });
      }
    });
  }

  function renderFeedColumn(subTabsAnchorRef) {
    const isRealData = displayedMatch?.source === 'cricketdata';
    return (
      <div className="min-w-0">
        <div ref={subTabsAnchorRef} aria-hidden="true" />
        {/* Sub-tabs inside Live: Feed | Scorecard | Charts (sticky under header on mobile & PC) */}
        <div
          className="sticky z-20 pt-2 pb-2"
          style={{
            top: 'var(--kb-header-height)',
            backgroundColor: 'var(--kb-bg)',
          }}
        >
          <div
            role="tablist"
            aria-label="Live view sections"
            className="grid grid-cols-3 gap-[var(--kb-space-1)] p-[var(--kb-space-1)] kb-surface-card"
          >
            {LIVE_SUB_TABS.map((sub) => {
              const isActive = liveSubTab === sub.id;
              return (
                <button
                  key={sub.id}
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  onClick={() => handleSelectLiveSubTab(sub.id)}
                  className={`kb-focusable py-[var(--kb-space-2)] px-[var(--kb-space-2)] text-xs font-semibold ${
                    isActive ? 'kb-tab-active' : 'kb-tab-idle'
                  }`}
                  style={{
                    minHeight: '2.5rem',
                    borderRadius: 'var(--kb-radius-md)',
                    border: 'none',
                    cursor: 'pointer',
                    transition: 'all var(--kb-transition-fast)',
                  }}
                >
                  {sub.label}
                </button>
              );
            })}
          </div>
        </div>

        <div
          key={liveSubTab}
          className="kb-commentary-fade mt-[var(--kb-space-2)] space-y-[var(--kb-space-4)] min-w-0 min-h-[calc(100dvh-var(--kb-header-height)-var(--kb-bottom-nav-height)-6rem)] lg:min-h-[34rem]"
        >
        {liveSubTab === 'feed' && (
          <>
            {!isRealData && (
              <InningsSummaryCard
                summary={displayedMatch?.lastSummary}
                currentCycle={displayedMatch?.cycle ?? null}
                currentInnings={displayedMatch?.innings ?? null}
              />
            )}
            <BallFeed
              balls={isRealData ? [] : balls}
              isRealData={isRealData}
              matchKey={displayedExternalId || activeMatchId || 'demo'}
              loading={loadingMatch || (!isRealData && socketStatus === 'connecting' && balls.length === 0)}
              onSpeakLatest={
                voiceSupported && token
                  ? (activeLang) => {
                      const latestBall = !isRealData && balls.length > 0 ? balls[0] : null;
                      const text = latestBall
                        ? getBallCommentaryText(latestBall, activeLang)
                        : displayedMatch?.statusText ||
                          (displayedMatch?.teams
                            ? `${displayedMatch.teams.home?.shortName} vs ${displayedMatch.teams.away?.shortName}, ${displayedMatch.score?.runs ?? 0} for ${displayedMatch.score?.wickets ?? 0}.`
                            : '');
                      if (text) {
                        if (latestBall?.seq !== undefined) {
                          lastSpokenSeqRef.current = Math.max(
                            lastSpokenSeqRef.current,
                            latestBall.seq
                          );
                        }
                        speakCommentaryLine(text, { lang: activeLang, token });
                      }
                    }
                  : null
              }
            />
          </>
        )}

        {liveSubTab === 'scorecard' && (
          <FullScorecard
            data={fullScorecard}
            loading={loadingFullScorecard}
            error={fullScorecardError}
            onRetry={() => fetchFullScorecard({ force: true })}
            selectedInnings={effectiveScorecardInnings}
            onSelectInnings={(inn) => {
              setScorecardInnings(inn);
              setFullScorecard(null);
            }}
            match={displayedMatch}
          />
        )}

        {liveSubTab === 'charts' && (
          <Charts
            analytics={analytics}
            loading={loadingAnalytics}
            error={analyticsError}
            onRetry={fetchAnalytics}
            match={displayedMatch}
          />
        )}
        </div>
      </div>
    );
  }

  const compactHeaderVisible = showCompactBar && Boolean(displayedMatch);
  const compactScore = displayedMatch?.score ?? { runs: 0, wickets: 0, overs: '0.0', runRate: 0 };
  const compactText = displayedMatch
    ? `${displayedMatch.teams?.home?.shortName ?? ''} v ${displayedMatch.teams?.away?.shortName ?? ''} ${displayedMatch.status === 'upcoming' ? 'UPCOMING' : `${compactScore.runs}/${compactScore.wickets} (${compactScore.overs}) RR ${Number(compactScore.runRate ?? 0).toFixed(2)}`}`
    : '';

  return (
    <div
      className="min-h-screen flex flex-col pb-[calc(var(--kb-bottom-nav-height)+env(safe-area-inset-bottom,0px)+var(--kb-space-3))] lg:pb-[var(--kb-space-10)]"
      style={{ backgroundColor: 'var(--kb-bg)' }}
    >
      {/* Solid Sticky Top Header */}
      <header
        ref={headerRef}
        className="sticky top-0 z-40 border-b"
        style={{
          height: 'var(--kb-header-height)',
          backgroundColor: 'var(--kb-bg)',
          borderColor: 'var(--kb-border)',
        }}
      >
        <div
          className="mx-auto w-full h-full flex items-center justify-between gap-[var(--kb-space-2)] px-[var(--kb-space-3)] sm:px-[var(--kb-space-6)]"
          style={{ maxWidth: 'var(--kb-max-width)' }}
        >
          <div className="flex items-center gap-[var(--kb-space-2)] sm:gap-[var(--kb-space-3)] min-w-0 flex-1">
            <span className={compactHeaderVisible ? 'hidden sm:inline-flex items-center gap-[var(--kb-space-2)] sm:gap-[var(--kb-space-3)] shrink-0' : 'inline-flex items-center gap-[var(--kb-space-2)] sm:gap-[var(--kb-space-3)] shrink-0'}>
              <BrandMark />
              <span
                className="text-base sm:text-lg font-extrabold tracking-tight whitespace-nowrap"
                style={{ color: 'var(--kb-text)' }}
              >
                Krikbuzz Live
              </span>
              {displayedMatch?.source !== 'cricketdata' && (
                <span
                  className="hidden sm:inline-flex items-center text-[9px] sm:text-[10px] font-bold uppercase tracking-wider px-1.5 sm:px-2 py-0.5 rounded-full whitespace-nowrap"
                  style={{
                    border: '1px solid var(--kb-border-strong)',
                    backgroundColor: 'var(--kb-bg-elevated)',
                    color: 'var(--kb-text-secondary)',
                  }}
                >
                  Simulated demo
                </span>
              )}
            </span>

            {compactHeaderVisible && (
              <span
                className="text-xs sm:text-sm font-bold tracking-tight truncate inline-flex items-center gap-1.5"
                style={{ color: 'var(--kb-text)', fontVariantNumeric: 'tabular-nums' }}
                aria-label={`Live score ${compactText}`}
              >
                <TeamFlag team={displayedMatch.teams?.home} size="xs" />
                <span>{displayedMatch.teams?.home?.shortName ?? ''}</span>
                <span style={{ color: 'var(--kb-text-muted)' }}>v</span>
                <TeamFlag team={displayedMatch.teams?.away} size="xs" />
                <span>{displayedMatch.teams?.away?.shortName ?? ''}</span>
                <span>
                  {displayedMatch.status === 'upcoming'
                    ? 'UPCOMING'
                    : `${compactScore.runs}/${compactScore.wickets} (${compactScore.overs}) RR ${Number(compactScore.runRate ?? 0).toFixed(2)}`}
                </span>
              </span>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {/* Desktop/tablet inline toolbar */}
            <div
              ref={toolbarRef}
              onClick={showMobileToolbarTip}
              className="hidden md:inline-flex relative kb-header-toolbar"
              role="group"
              aria-label="Match controls"
            >
              {toolbarTip && (
                <span
                  aria-hidden="true"
                  className="md:hidden pointer-events-none absolute top-full mt-1.5 z-50 px-2 py-0.5 rounded-md text-[10px] font-semibold whitespace-nowrap border kb-commentary-fade"
                  style={{
                    left: `${toolbarTip.left}px`,
                    transform: 'translateX(-50%)',
                    backgroundColor: 'var(--kb-card)',
                    borderColor: 'var(--kb-border-strong)',
                    color: 'var(--kb-text)',
                    boxShadow: 'var(--kb-control-shadow)',
                  }}
                >
                  {toolbarTip.label}
                </span>
              )}
              <button
                type="button"
                onClick={handleToggleSound}
                aria-pressed={soundEnabled}
                aria-label={soundEnabled ? 'Mute match sound and haptics' : 'Enable match sound and haptics'}
                title="Sound & haptics (iOS silent switch mutes Web Audio)"
                className="kb-focusable kb-icon-btn"
                style={{
                  backgroundImage: soundEnabled ? 'var(--kb-accent-gradient)' : 'none',
                  color: soundEnabled ? 'var(--kb-on-accent)' : 'var(--kb-text)',
                }}
              >
                {soundEnabled ? (
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
                    <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
                    <path d="M19.07 4.93a10 10 0 0 1 0 14.14" />
                  </svg>
                ) : (
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
                    <line x1="23" y1="9" x2="17" y2="15" />
                    <line x1="17" y1="9" x2="23" y2="15" />
                  </svg>
                )}
              </button>
              {voiceSupported && (
                <button
                  type="button"
                  onClick={handleToggleVoice}
                  aria-pressed={voiceEnabled}
                  aria-label={voiceEnabled ? 'Turn off voice commentary' : 'Turn on voice commentary'}
                  title="Gemini AI voice commentary (EN / Hinglish)"
                  className="kb-focusable kb-icon-btn px-2 text-xs font-semibold"
                  style={{
                    backgroundImage: voiceEnabled ? 'var(--kb-accent-gradient)' : 'none',
                    color: voiceEnabled ? 'var(--kb-on-accent)' : 'var(--kb-text)',
                  }}
                >
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z" />
                    <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
                    <line x1="12" y1="19" x2="12" y2="22" />
                  </svg>
                  <span className="hidden md:inline">Voice</span>
                </button>
              )}
              <TelemetryDrawer
                socketStatus={socketStatus}
                reconnectAttempt={reconnectAttempt}
                lastBallLatencyMs={lastBallLatencyMs}
              />
              {user && (
                <PushAlertToggle token={token} user={user} onUnauthorized={onLogout} />
              )}
              <ThemeToggle />
            </div>

            {/* Single polished mobile Controls button + dropdown */}
            <div className="relative md:hidden" ref={controlsMenuRef}>
              <button
                type="button"
                onClick={() => {
                  setProfileMenuOpen(false);
                  setControlsMenuOpen((v) => !v);
                }}
                aria-expanded={controlsMenuOpen}
                aria-label="Open match controls"
                title="Controls"
                className="kb-focusable relative inline-flex items-center justify-center rounded-full shrink-0 transition-all"
                style={{
                  width: '2.5rem',
                  height: '2.5rem',
                  backgroundImage: controlsMenuOpen ? 'var(--kb-accent-gradient)' : 'none',
                  backgroundColor: controlsMenuOpen ? 'transparent' : 'var(--kb-card)',
                  border: controlsMenuOpen
                    ? '1px solid transparent'
                    : '1px solid var(--kb-border-strong)',
                  color: controlsMenuOpen ? 'var(--kb-on-accent)' : 'var(--kb-text)',
                  boxShadow: controlsMenuOpen ? 'var(--kb-accent-glow)' : 'none',
                  cursor: 'pointer',
                }}
              >
                <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <line x1="4" y1="6" x2="20" y2="6" />
                  <circle cx="9" cy="6" r="2.2" fill={controlsMenuOpen ? 'currentColor' : 'var(--kb-card)'} />
                  <line x1="4" y1="12" x2="20" y2="12" />
                  <circle cx="15" cy="12" r="2.2" fill={controlsMenuOpen ? 'currentColor' : 'var(--kb-card)'} />
                  <line x1="4" y1="18" x2="20" y2="18" />
                  <circle cx="11" cy="18" r="2.2" fill={controlsMenuOpen ? 'currentColor' : 'var(--kb-card)'} />
                </svg>
                {!controlsMenuOpen && (soundEnabled || voiceEnabled) && (
                  <span
                    aria-hidden="true"
                    className="absolute top-1.5 right-1.5 w-2 h-2 rounded-full"
                    style={{
                      backgroundColor: 'var(--kb-focus)',
                      boxShadow: '0 0 0 2px var(--kb-card)',
                    }}
                  />
                )}
              </button>

              {controlsMenuOpen && (
                <div
                  role="menu"
                  className="kb-panel-enter absolute right-0 mt-2.5 w-64 rounded-2xl border p-2.5 shadow-xl z-50 space-y-1.5"
                  style={{
                    backgroundColor: 'var(--kb-card)',
                    borderColor: 'var(--kb-border-strong)',
                  }}
                >
                  <div
                    className="flex items-center justify-between px-2 pt-1 pb-2 mb-1 border-b"
                    style={{ borderColor: 'var(--kb-border)' }}
                  >
                    <span
                      className="text-[11px] font-bold uppercase tracking-wider"
                      style={{ color: 'var(--kb-text-secondary)' }}
                    >
                      Match Controls
                    </span>
                    <span
                      className="inline-flex items-center gap-1.5 text-[10px] font-semibold capitalize"
                      style={{ color: 'var(--kb-text-muted)' }}
                    >
                      <span
                        className="inline-block w-1.5 h-1.5 rounded-full"
                        style={{
                          backgroundColor:
                            socketStatus === 'live'
                              ? 'var(--kb-status-ok)'
                              : socketStatus === 'reconnecting'
                                ? 'var(--kb-status-warn)'
                                : 'var(--kb-text-secondary)',
                        }}
                        aria-hidden="true"
                      />
                      {socketStatus}
                    </span>
                  </div>

                  <button
                    type="button"
                    onClick={handleToggleSound}
                    aria-pressed={soundEnabled}
                    className="kb-focusable w-full flex items-center justify-between gap-2.5 px-3 py-2.5 rounded-xl text-left transition-colors"
                    style={{
                      minHeight: '2.75rem',
                      backgroundColor: soundEnabled ? 'var(--kb-bat-tint)' : 'var(--kb-bg-elevated)',
                      border: soundEnabled
                        ? '1px solid var(--kb-bat-border)'
                        : '1px solid var(--kb-border)',
                      color: 'var(--kb-text)',
                      cursor: 'pointer',
                    }}
                  >
                    <span className="inline-flex items-center gap-2.5 min-w-0">
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
                        {soundEnabled ? (
                          <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
                        ) : (
                          <>
                            <line x1="22" y1="9" x2="16" y2="15" />
                            <line x1="16" y1="9" x2="22" y2="15" />
                          </>
                        )}
                      </svg>
                      <span className="text-xs font-semibold">Sound &amp; Haptics</span>
                    </span>
                    <span
                      className="text-[10px] font-bold uppercase px-2 py-0.5 rounded-full"
                      style={{
                        backgroundImage: soundEnabled ? 'var(--kb-accent-gradient)' : 'none',
                        backgroundColor: soundEnabled ? 'transparent' : 'var(--kb-skeleton)',
                        color: soundEnabled ? 'var(--kb-on-accent)' : 'var(--kb-text-secondary)',
                      }}
                    >
                      {soundEnabled ? 'On' : 'Off'}
                    </span>
                  </button>

                  {voiceSupported && (
                    <button
                      type="button"
                      onClick={handleToggleVoice}
                      aria-pressed={voiceEnabled}
                      className="kb-focusable w-full flex items-center justify-between gap-2.5 px-3 py-2.5 rounded-xl text-left transition-colors"
                      style={{
                        minHeight: '2.75rem',
                        backgroundColor: voiceEnabled ? 'var(--kb-bat-tint)' : 'var(--kb-bg-elevated)',
                        border: voiceEnabled
                          ? '1px solid var(--kb-bat-border)'
                          : '1px solid var(--kb-border)',
                        color: 'var(--kb-text)',
                        cursor: 'pointer',
                      }}
                    >
                      <span className="inline-flex items-center gap-2.5 min-w-0">
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                          <path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z" />
                          <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
                          <line x1="12" y1="19" x2="12" y2="22" />
                        </svg>
                        <span className="text-xs font-semibold">Voice Commentary</span>
                      </span>
                      <span
                        className="text-[10px] font-bold uppercase px-2 py-0.5 rounded-full"
                        style={{
                          backgroundImage: voiceEnabled ? 'var(--kb-accent-gradient)' : 'none',
                          backgroundColor: voiceEnabled ? 'transparent' : 'var(--kb-skeleton)',
                          color: voiceEnabled ? 'var(--kb-on-accent)' : 'var(--kb-text-secondary)',
                        }}
                      >
                        {voiceEnabled ? 'On' : 'Off'}
                      </span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => {
                      setControlsMenuOpen(false);
                      setTelemetryOpen(true);
                    }}
                    className="kb-focusable w-full flex items-center justify-between gap-2.5 px-3 py-2.5 rounded-xl text-left transition-colors"
                    style={{
                      minHeight: '2.75rem',
                      backgroundColor: 'var(--kb-bg-elevated)',
                      border: '1px solid var(--kb-border)',
                      color: 'var(--kb-text)',
                      cursor: 'pointer',
                    }}
                  >
                    <span className="inline-flex items-center gap-2.5 min-w-0">
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <polyline points="22 12 18 12 15 21 9 3 6 12 2 12" />
                      </svg>
                      <span className="text-xs font-semibold">System Status</span>
                    </span>
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ color: 'var(--kb-text-muted)' }} aria-hidden="true">
                      <path d="m9 18 6-6-6-6" />
                    </svg>
                  </button>

                  {user && (
                    <div
                      className="w-full flex items-center justify-between gap-2 pl-3 pr-1 rounded-xl border"
                      style={{
                        minHeight: '2.75rem',
                        backgroundColor: 'var(--kb-bg-elevated)',
                        borderColor: 'var(--kb-border)',
                        color: 'var(--kb-text)',
                      }}
                    >
                      <span className="inline-flex items-center gap-2.5 min-w-0">
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                          <path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9" />
                          <path d="M13.73 21a2 2 0 0 1-3.46 0" />
                        </svg>
                        <span className="text-xs font-semibold">Push Alerts</span>
                      </span>
                      <PushAlertToggle token={token} user={user} onUnauthorized={onLogout} />
                    </div>
                  )}

                  <div
                    className="w-full flex items-center justify-between gap-2 pl-3 pr-1 rounded-xl border"
                    style={{
                      minHeight: '2.75rem',
                      backgroundColor: 'var(--kb-bg-elevated)',
                      borderColor: 'var(--kb-border)',
                      color: 'var(--kb-text)',
                    }}
                  >
                    <span className="inline-flex items-center gap-2.5 min-w-0">
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <circle cx="12" cy="12" r="4" />
                        <path d="M12 2v2M12 20v2m4.93-14.07 1.41-1.41m-12.72 12.72-1.41 1.41M2 12h2m16 0h2" />
                      </svg>
                      <span className="text-xs font-semibold">Theme</span>
                    </span>
                    <ThemeToggle />
                  </div>
                </div>
              )}
            </div>

            {telemetryOpen && (
              <TelemetryDrawer
                socketStatus={socketStatus}
                reconnectAttempt={reconnectAttempt}
                lastBallLatencyMs={lastBallLatencyMs}
                controlledOpen={telemetryOpen}
                onControlledClose={() => setTelemetryOpen(false)}
                hideTrigger
              />
            )}

            {authLoading ? (
              <span
                className="text-xs font-medium px-2"
                style={{ color: 'var(--kb-text-secondary)' }}
              >
                ...
              </span>
            ) : user ? (
              <div className="relative" ref={profileMenuRef}>
                <button
                  type="button"
                  onClick={() => setProfileMenuOpen((open) => !open)}
                  aria-haspopup="menu"
                  aria-expanded={profileMenuOpen}
                  aria-label={`Profile menu for ${user.name}`}
                  title={user.name}
                  className="kb-focusable inline-flex items-center justify-center rounded-full font-bold text-sm shrink-0"
                  style={{
                    width: '2.25rem',
                    height: '2.25rem',
                    backgroundImage: 'var(--kb-accent-gradient)',
                    color: 'var(--kb-on-accent)',
                    border: 'none',
                    cursor: 'pointer',
                  }}
                >
                  {(user.name || 'U').trim().slice(0, 1).toUpperCase()}
                </button>

                {profileMenuOpen && (
                  <div
                    role="menu"
                    className="absolute right-0 mt-2 w-64 rounded-xl border p-3 shadow-lg z-50 space-y-2.5"
                    style={{
                      backgroundColor: 'var(--kb-card)',
                      borderColor: 'var(--kb-border-strong)',
                    }}
                  >
                    <div className="px-1 min-w-0">
                      <p
                        className="text-sm font-bold truncate"
                        style={{ color: 'var(--kb-text)' }}
                      >
                        {user.name}
                      </p>
                      {user.email && (
                        <p
                          className="text-xs truncate"
                          style={{ color: 'var(--kb-text-secondary)' }}
                        >
                          {user.email}
                        </p>
                      )}
                    </div>

                    {editingName ? (
                      <form
                        className="space-y-2 pt-1 border-t"
                        style={{ borderColor: 'var(--kb-border)' }}
                        onSubmit={async (e) => {
                          e.preventDefault();
                          const trimmed = nameDraft.trim();
                          if (trimmed.length < 1 || trimmed.length > 40) {
                            setNameError('Enter a name between 1 and 40 characters.');
                            return;
                          }
                          setNameSaving(true);
                          setNameError('');
                          try {
                            await onUpdateName?.(trimmed);
                            setEditingName(false);
                            fetchLeaderboard();
                          } catch (err) {
                            setNameError(err.message || 'Could not update name.');
                          } finally {
                            setNameSaving(false);
                          }
                        }}
                      >
                        <label htmlFor="profile-name-input" className="sr-only">
                          New display name
                        </label>
                        <input
                          id="profile-name-input"
                          type="text"
                          value={nameDraft}
                          onChange={(e) => {
                            setNameDraft(e.target.value);
                            if (nameError) setNameError('');
                          }}
                          maxLength={40}
                          autoFocus
                          disabled={nameSaving}
                          placeholder="Your display name"
                          className="kb-input"
                          style={{
                            padding: '0.45rem 0.65rem',
                            fontSize: '0.875rem',
                          }}
                        />
                        {nameError && (
                          <p
                            className="text-xs"
                            role="alert"
                            style={{ color: 'var(--kb-notice-text)' }}
                          >
                            {nameError}
                          </p>
                        )}
                        <div className="flex items-center gap-2">
                          <button
                            type="submit"
                            disabled={nameSaving || !nameDraft.trim()}
                            className="kb-btn-primary flex-1"
                            style={{
                              minHeight: '2.15rem',
                              padding: '0 0.75rem',
                              fontSize: '0.8125rem',
                            }}
                          >
                            {nameSaving ? 'Saving...' : 'Save'}
                          </button>
                          <button
                            type="button"
                            disabled={nameSaving}
                            onClick={() => {
                              setEditingName(false);
                              setNameError('');
                            }}
                            className="kb-btn-secondary"
                            style={{
                              minHeight: '2.15rem',
                              padding: '0 0.75rem',
                              fontSize: '0.8125rem',
                            }}
                          >
                            Cancel
                          </button>
                        </div>
                      </form>
                    ) : (
                      <div className="space-y-1.5 pt-1 border-t" style={{ borderColor: 'var(--kb-border)' }}>
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setNameDraft(user.name || '');
                            setNameError('');
                            setEditingName(true);
                          }}
                          className="kb-focusable w-full rounded-full font-semibold inline-flex items-center justify-center transition-opacity hover:opacity-90"
                          style={{
                            minHeight: '2.25rem',
                            fontSize: '0.8125rem',
                            backgroundImage: 'var(--kb-accent-gradient)',
                            border: 'none',
                            color: 'var(--kb-on-accent)',
                            cursor: 'pointer',
                          }}
                        >
                          Change name
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setProfileMenuOpen(false);
                            setEditingName(false);
                            setNameError('');
                            onLogout();
                          }}
                          className="kb-focusable w-full rounded-full font-semibold inline-flex items-center justify-center transition-opacity hover:opacity-90"
                          style={{
                            minHeight: '2.25rem',
                            fontSize: '0.8125rem',
                            backgroundColor: 'var(--kb-live-red-dark)',
                            border: 'none',
                            color: 'var(--kb-on-accent)',
                            cursor: 'pointer',
                          }}
                        >
                          Log out
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>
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
        className="mx-auto w-full flex-1 px-[var(--kb-space-3)] sm:px-[var(--kb-space-6)] pt-[var(--kb-space-4)] pb-0 sm:py-[var(--kb-space-6)] space-y-[var(--kb-space-4)] sm:space-y-[var(--kb-space-6)]"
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
                fetchScorecard();
              }}
              className="kb-btn-secondary"
              style={{ padding: 'var(--kb-space-1) var(--kb-space-3)', fontSize: '0.8125rem' }}
            >
              Retry
            </button>
          </div>
        )}

        <OtherMatchesRow
          matches={otherMatches.matches}
          updatedAt={otherMatches.updatedAt}
          loading={loadingOtherMatches}
          selectedExternalId={selectedExternalMatch?.id ?? null}
          onSelectMatch={handleSelectOtherMatch}
          onBackToDemo={handleBackToDemo}
        />

        {offlineSnapshotMeta && (
          <div className="kb-notice text-center font-medium" role="status">
            Offline — showing scorecard saved at {formatSnapshotTime(offlineSnapshotMeta.savedAt)}
          </div>
        )}

        <div ref={scoreStageRef} className="space-y-[var(--kb-space-3)]">
          <Scoreboard
            match={displayedMatch}
            loading={loadingMatch}
            socketStatus={socketStatus}
            currentOverBalls={displayedMatch?.source === 'cricketdata' ? [] : currentOverBalls}
            scorecard={scorecard}
            offlineSnapshotMeta={offlineSnapshotMeta}
            onBackToDemo={displayedMatch?.source === 'cricketdata' ? handleBackToDemo : null}
          />
          <WinProbBar
            winProbability={displayedMatch?.winProbability}
            innings={displayedMatch?.state?.innings ?? displayedMatch?.innings ?? 1}
          />
        </div>

        {displayedMatch?.source !== 'cricketdata' && displayedMatch?.id === 'demo' && (
          <ReactionBar
            token={token}
            user={user}
            reactionBurst={reactionBurst}
            onOpenAuth={onOpenAuth}
            onLogout={onLogout}
          />
        )}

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

        {/* Desktop 1024px+: Split layout (Feed left, sticky 4-tab panel right) */}
        <div className="hidden lg:grid lg:grid-cols-[minmax(0,1fr)_420px] xl:grid-cols-[minmax(0,1fr)_460px] lg:gap-[var(--kb-space-6)] lg:items-start">
          <section aria-label="Live ball-by-ball commentary">
            {renderFeedColumn(desktopSubTabsAnchorRef)}
          </section>

          <aside
            className="lg:sticky kb-aside-scroll space-y-[var(--kb-space-4)] min-w-0 overflow-y-auto pr-1"
            style={{
              top: 'calc(var(--kb-header-height) + 1rem)',
              maxHeight: 'calc(100vh - var(--kb-header-height) - 2rem)',
            }}
            aria-label="Match interaction panel"
          >
            <nav
              className="flex items-center gap-[var(--kb-space-1)] p-[var(--kb-space-1)] kb-surface-card"
              aria-label="Side panel tabs"
            >
              <div
                role="tablist"
                aria-label="Match desktop tabs"
                className="grid grid-cols-4 gap-[var(--kb-space-1)] w-full"
              >
                {DESKTOP_SIDE_TABS.map((tab, index) => {
                  const isActive = tab.id === desktopSideTabId;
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
                      aria-controls={`desktop-panel-${tab.id}`}
                      tabIndex={isActive ? 0 : -1}
                      onClick={() => {
                        if (tab.id === 'chat') {
                          setChatFocusKey((k) => k + 1);
                        }
                        onTabChange(tab.id);
                      }}
                      onKeyDown={(e) =>
                        handleTabKeyDown(e, index, desktopTabRefs, DESKTOP_SIDE_TABS)
                      }
                      className={`kb-focusable inline-flex items-center justify-center gap-1.5 py-[var(--kb-space-2)] px-[var(--kb-space-2)] text-xs font-semibold ${
                        isActive ? 'kb-tab-active' : 'kb-tab-idle'
                      }`}
                      style={{
                        minHeight: '2.75rem',
                        borderRadius: 'var(--kb-radius-md)',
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

            <section
              key={desktopSideTabId}
              role="tabpanel"
              id={`desktop-panel-${desktopSideTabId}`}
              aria-labelledby={`tab-desktop-${desktopSideTabId}`}
              className="kb-panel-enter min-h-[34rem]"
            >
              {renderSidePanel(desktopSideTabId)}
            </section>
          </aside>
        </div>

        {/* Mobile / Tablet (< 1024px): Single-column active tab panel */}
        <div ref={mobilePanelAnchorRef} className="lg:hidden">
          <section
            key={currentTab.id}
            role="tabpanel"
            id={`panel-${currentTab.id}`}
            aria-labelledby={`tab-mobile-${currentTab.id}`}
            className="lg:hidden kb-panel-enter kb-mobile-panel"
          >
            {currentTab.id === 'live' ? renderFeedColumn(mobileSubTabsAnchorRef) : renderSidePanel(currentTab.id)}
          </section>
        </div>
      </main>

      {/* Mobile scroll-to-top button (fixed right-side above the Send bar across every page) */}
      {showScrollTop && (
        <button
          type="button"
          onClick={() => {
            const reduceMotion =
              typeof window !== 'undefined' &&
              window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
            window.scrollTo({ top: 0, behavior: reduceMotion ? 'auto' : 'smooth' });
          }}
          aria-label="Scroll to top"
          title="Back to top"
          className="lg:hidden kb-focusable fixed right-6 z-30 inline-flex items-center justify-center w-8 h-8 rounded-full border opacity-85 hover:opacity-100 active:opacity-100 active:scale-95 transition-all"
          style={{
            bottom: 'calc(var(--kb-bottom-nav-height) + env(safe-area-inset-bottom, 0px) + 5.95rem)',
            backgroundColor: 'var(--kb-control-bg)',
            borderColor: 'var(--kb-border-strong)',
            color: 'var(--kb-text)',
            boxShadow: 'var(--kb-control-shadow)',
            cursor: 'pointer',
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
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="m18 15-6-6-6 6" />
          </svg>
        </button>
      )}

      {/* Mobile / Tablet Bottom 5-Tab Bar */}
      <nav
        className="lg:hidden fixed bottom-0 inset-x-0 z-30 border-t backdrop-blur-md"
        aria-label="Match sections"
        style={{
          backgroundColor: 'var(--kb-nav-bg)',
          borderColor: 'var(--kb-border-strong)',
          boxShadow: 'var(--kb-nav-shadow)',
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
                onClick={() => handleSelectMobileTab(tab.id)}
                onKeyDown={(e) => handleTabKeyDown(e, index, mobileTabRefs, MATCH_TABS)}
                className={`kb-focusable flex flex-col items-center justify-center gap-[var(--kb-space-1)] py-[var(--kb-space-1)] px-[var(--kb-space-1)] text-[11px] font-semibold ${
                  isActive ? 'kb-tab-active' : 'kb-tab-idle'
                }`}
                style={{
                  minHeight: '2.75rem',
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
