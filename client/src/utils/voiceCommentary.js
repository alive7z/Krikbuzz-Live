// Gemini AI TTS client player (strictly /api/tts — no Google Translate TTS, no browser TTS).
// Keeps audio playback serialized (no overlapping voices) and cleans up object URLs & aborts cleanly.

import { apiUrl } from '../config.js';

export const VOICE_STORAGE_KEY = 'krikbuzz_voice_commentary';
export const MAX_VOICE_LENGTH = 179;

let activeAbortController = null;
let activeAudio = null;
let activeObjectUrl = null;
let playbackToken = 0;
let isPlayingOrFetching = false;
let pendingLatest = null; // Single-slot queue: skips intermediate balls, keeps only the latest.
let errorResetTimer = null;
let voiceState = { status: 'idle', error: '' };
const stateListeners = new Set();

function emitVoiceState(next) {
  voiceState = next;
  for (const listener of stateListeners) {
    try {
      listener(voiceState);
    } catch {
      // Ignore listener errors.
    }
  }
}

export function getVoiceState() {
  return voiceState;
}

export function subscribeVoiceState(listener) {
  if (typeof listener !== 'function') return () => {};
  stateListeners.add(listener);
  listener(voiceState);
  return () => {
    stateListeners.delete(listener);
  };
}

function setErrorState(message) {
  if (errorResetTimer) {
    clearTimeout(errorResetTimer);
    errorResetTimer = null;
  }
  emitVoiceState({ status: 'error', error: message });
  errorResetTimer = setTimeout(() => {
    errorResetTimer = null;
    if (voiceState.status === 'error') {
      emitVoiceState({ status: 'idle', error: '' });
    }
  }, 2600);
}

export function isVoiceCommentarySupported(win = typeof window !== 'undefined' ? window : undefined) {
  return Boolean(win && typeof win.Audio === 'function');
}

export function formatVoiceLine(rawText, maxLen = MAX_VOICE_LENGTH) {
  const cleaned = String(rawText ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return '';
  if (cleaned.length <= maxLen) return cleaned;

  const slice = cleaned.slice(0, maxLen).trimEnd();
  const lastSpace = slice.lastIndexOf(' ');
  return lastSpace > 40 ? slice.slice(0, lastSpace).trimEnd() : slice;
}

export function readStoredCommentaryLang() {
  if (typeof window === 'undefined' || !window.localStorage) return 'en';
  try {
    return window.localStorage.getItem('krikbuzz_lang') === 'hi' ? 'hi' : 'en';
  } catch {
    return 'en';
  }
}

export function getBallCommentaryText(ball, lang = 'en') {
  if (!ball || typeof ball !== 'object') return '';
  if (lang === 'hi' && typeof ball.commentaryHinglish === 'string' && ball.commentaryHinglish.trim()) {
    return ball.commentaryHinglish;
  }
  return typeof ball.commentary === 'string' ? ball.commentary : '';
}

function releaseActiveAudio() {
  if (activeAudio) {
    try {
      activeAudio.onended = null;
      activeAudio.onerror = null;
      activeAudio.pause();
      activeAudio.removeAttribute('src');
    } catch {
      // Ignore cleanup errors.
    }
    activeAudio = null;
  }
  if (activeObjectUrl) {
    try {
      URL.revokeObjectURL(activeObjectUrl);
    } catch {
      // Ignore revoke errors.
    }
    activeObjectUrl = null;
  }
}

export function stopVoiceCommentary() {
  playbackToken += 1;
  pendingLatest = null;
  isPlayingOrFetching = false;
  if (errorResetTimer) {
    clearTimeout(errorResetTimer);
    errorResetTimer = null;
  }
  if (activeAbortController) {
    try {
      activeAbortController.abort();
    } catch {
      // Ignore abort errors.
    }
    activeAbortController = null;
  }
  releaseActiveAudio();
  emitVoiceState({ status: 'idle', error: '' });
}

function finishAndPlayNext(myToken, keepError = false) {
  if (myToken !== playbackToken) return;
  releaseActiveAudio();
  activeAbortController = null;
  isPlayingOrFetching = false;

  if (pendingLatest) {
    const next = pendingLatest;
    pendingLatest = null;
    startPlayback(next.text, next.lang, next.token);
    return;
  }

  if (!keepError) {
    emitVoiceState({ status: 'idle', error: '' });
  }
}

function startPlayback(text, lang, token) {
  if (errorResetTimer) {
    clearTimeout(errorResetTimer);
    errorResetTimer = null;
  }
  isPlayingOrFetching = true;
  playbackToken += 1;
  const myToken = playbackToken;
  emitVoiceState({ status: 'loading', error: '' });

  const controller = new AbortController();
  activeAbortController = controller;

  void (async () => {
    try {
      const res = await fetch(apiUrl('/api/tts'), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ text, lang }),
        signal: controller.signal,
      });

      if (myToken !== playbackToken) return;
      if (!res.ok) {
        const msg =
          res.status === 429
            ? 'Limit hit'
            : res.status === 401
              ? 'Log in'
              : 'Unavailable';
        setErrorState(msg);
        finishAndPlayNext(myToken, true);
        return;
      }

      const blob = await res.blob();
      if (myToken !== playbackToken) return;
      if (!blob || blob.size === 0) {
        setErrorState('Unavailable');
        finishAndPlayNext(myToken, true);
        return;
      }

      const objectUrl = URL.createObjectURL(blob);
      const audio = new window.Audio(objectUrl);
      activeObjectUrl = objectUrl;
      activeAudio = audio;

      audio.onended = () => {
        finishAndPlayNext(myToken);
      };
      audio.onerror = () => {
        setErrorState('Audio failed');
        finishAndPlayNext(myToken, true);
      };

      await audio.play();
      if (myToken === playbackToken) {
        emitVoiceState({ status: 'playing', error: '' });
      }
    } catch (err) {
      if (myToken !== playbackToken || err?.name === 'AbortError') return;
      setErrorState(err?.name === 'NotAllowedError' ? 'Tap again' : 'Unavailable');
      finishAndPlayNext(myToken, true);
    } finally {
      if (activeAbortController === controller) {
        activeAbortController = null;
      }
    }
  })();
}

export function speakCommentaryLine(rawText, { lang = 'en', token = null } = {}) {
  try {
    if (
      typeof window === 'undefined' ||
      typeof fetch !== 'function' ||
      typeof window.Audio !== 'function' ||
      !token
    ) {
      return false;
    }

    const text = formatVoiceLine(rawText, MAX_VOICE_LENGTH);
    if (!text) return false;

    // Never cut off the ball currently playing: keep only the latest ball queued.
    if (isPlayingOrFetching) {
      pendingLatest = { text, lang, token };
      return true;
    }

    startPlayback(text, lang, token);
    return true;
  } catch {
    return false;
  }
}

export function unlockVoiceCommentary({ lang = 'en', token = null } = {}) {
  return speakCommentaryLine(
    lang === 'hi' ? 'Voice commentary chalu hai.' : 'Voice commentary is live.',
    { lang, token }
  );
}
