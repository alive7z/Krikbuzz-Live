import { useEffect, useRef, useState } from 'react';
import { wsUrl } from '../config.js';
import { computeReconnectDelay, getInitialSince } from '../utils/matchState.js';

const FORWARDED_EVENTS = new Set([
  'over_lock',
  'over_complete',
  'leaderboard',
  'chat',
  'commentary',
  'innings_summary',
  'reactions',
]);
const RECONNECT_BANNER_DELAY_MS = 1200;

function normalizeSocketMessage(message) {
  if (!message || message.type !== 'ball') return message;
  const runsBat = Number(message.runsBat ?? message.batRuns ?? 0);
  const extras = Number(message.extras ?? message.extraRuns ?? 0);
  const wicket =
    typeof message.wicket === 'boolean'
      ? message.wicket
        ? {
            kind: message.wicketKind ?? 'wicket',
            playerOut: message.dismissed ?? message.batter ?? null,
            fielder: message.fielder ?? null,
          }
        : null
      : message.wicket ?? null;

  return {
    ...message,
    ball: message.ball ?? message.ballInOver,
    runs: message.runs ?? runsBat + extras,
    batRuns: message.batRuns ?? runsBat,
    extraRuns: message.extraRuns ?? extras,
    wicket,
    ts:
      message.ts ??
      message.sentAt ??
      (typeof message.createdAt === 'string' ? Date.parse(message.createdAt) : undefined),
  };
}

export function useMatchSocket({
  matchId,
  initialLastSeq,
  enabled = true,
  onEvent,
  onReconnect,
}) {
  const [status, setStatus] = useState('connecting');
  const [showReconnectingBanner, setShowReconnectingBanner] = useState(false);
  const [lastSeq, setLastSeq] = useState(null);
  const [reconnectAttempt, setReconnectAttempt] = useState(0);

  const onEventRef = useRef(onEvent);
  const onReconnectRef = useRef(onReconnect);
  const lastSeqRef = useRef(null);
  const wasConnectedOnceRef = useRef(false);
  const attemptRef = useRef(0);

  useEffect(() => {
    onEventRef.current = onEvent;
  }, [onEvent]);

  useEffect(() => {
    onReconnectRef.current = onReconnect;
  }, [onReconnect]);

  useEffect(() => {
    const hasValidSeq =
      typeof initialLastSeq === 'number' && Number.isFinite(initialLastSeq);

    if (!enabled || !matchId || !hasValidSeq) {
      return;
    }

    let cancelled = false;
    let activeSocket = null;
    let reconnectTimer = null;
    let bannerTimer = null;

    function clearTimers() {
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      if (bannerTimer) {
        clearTimeout(bannerTimer);
        bannerTimer = null;
      }
    }

    function detachAndCloseSocket() {
      if (!activeSocket) return;
      const ws = activeSocket;
      activeSocket = null;
      ws.onopen = null;
      ws.onmessage = null;
      ws.onerror = null;
      ws.onclose = null;
      try {
        ws.close();
      } catch {
        // Ignore errors when closing an already-closed socket.
      }
    }

    function scheduleBanner() {
      if (bannerTimer) return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        setShowReconnectingBanner(true);
        return;
      }
      bannerTimer = setTimeout(() => {
        bannerTimer = null;
        if (!cancelled) {
          setShowReconnectingBanner(true);
        }
      }, RECONNECT_BANNER_DELAY_MS);
    }

    function scheduleReconnect() {
      if (cancelled || reconnectTimer) return;
      setStatus('reconnecting');
      scheduleBanner();

      const delay = computeReconnectDelay(attemptRef.current);
      attemptRef.current += 1;
      setReconnectAttempt(attemptRef.current);

      reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        connect();
      }, delay);
    }

    function connect() {
      if (cancelled) return;
      clearTimers();
      detachAndCloseSocket();

      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        setStatus('reconnecting');
        setShowReconnectingBanner(true);
        return;
      }

      const since =
        lastSeqRef.current !== null
          ? lastSeqRef.current
          : getInitialSince(initialLastSeq);

      const url = wsUrl(
        `/ws?matchId=${encodeURIComponent(matchId)}&since=${since}`
      );

      setStatus(wasConnectedOnceRef.current ? 'reconnecting' : 'connecting');
      if (wasConnectedOnceRef.current) {
        scheduleBanner();
      }

      const ws = new WebSocket(url);
      activeSocket = ws;

      ws.onopen = () => {
        if (cancelled || activeSocket !== ws) return;
        const isReconnect = wasConnectedOnceRef.current;
        wasConnectedOnceRef.current = true;
        attemptRef.current = 0;
        setReconnectAttempt(0);
        setStatus('live');
        if (bannerTimer) {
          clearTimeout(bannerTimer);
          bannerTimer = null;
        }
        setShowReconnectingBanner(false);

        if (isReconnect) {
          onReconnectRef.current?.();
        }
      };

      ws.onmessage = (event) => {
        if (cancelled || activeSocket !== ws) return;
        let msg;
        try {
          msg = normalizeSocketMessage(JSON.parse(event.data));
        } catch {
          return;
        }

        if (!msg || typeof msg.type !== 'string') return;

        if (msg.type === 'ball') {
          if (typeof msg.seq !== 'number' || !Number.isFinite(msg.seq)) return;

          // Ignore duplicate or older deliveries
          if (lastSeqRef.current !== null && msg.seq <= lastSeqRef.current) {
            return;
          }

          // Self-heal immediately if a gap is detected by reconnecting from lastSeq
          if (lastSeqRef.current !== null && msg.seq > lastSeqRef.current + 1) {
            detachAndCloseSocket();
            attemptRef.current = 0;
            setReconnectAttempt(0);
            setStatus('reconnecting');
            scheduleBanner();
            connect();
            return;
          }

          lastSeqRef.current = Math.max(lastSeqRef.current ?? -1, msg.seq);
          setLastSeq(lastSeqRef.current);
          onEventRef.current?.(msg);
          return;
        }

        if (FORWARDED_EVENTS.has(msg.type)) {
          onEventRef.current?.(msg);
        }
      };

      ws.onerror = () => {
        if (cancelled || activeSocket !== ws) return;
        // Close event handles reconnect scheduling.
      };

      ws.onclose = () => {
        if (cancelled || activeSocket !== ws) return;
        activeSocket = null;
        scheduleReconnect();
      };
    }

    function handleOnline() {
      if (cancelled) return;
      attemptRef.current = 0;
      setReconnectAttempt(0);
      clearTimers();
      connect();
    }

    function handleOffline() {
      if (cancelled) return;
      clearTimers();
      detachAndCloseSocket();
      setStatus('reconnecting');
      setShowReconnectingBanner(true);
    }

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    connect();

    return () => {
      cancelled = true;
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      clearTimers();
      detachAndCloseSocket();
    };
  }, [enabled, matchId, initialLastSeq]);

  return {
    status,
    showReconnectingBanner,
    lastSeq,
    reconnectAttempt,
  };
}
