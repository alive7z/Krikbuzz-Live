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
  if (activeAbortController) {
    try {
      activeAbortController.abort();
    } catch {
      // Ignore abort errors.
    }
    activeAbortController = null;
  }
  releaseActiveAudio();
}

function finishAndPlayNext(myToken) {
  if (myToken !== playbackToken) return;
  releaseActiveAudio();
  activeAbortController = null;
  isPlayingOrFetching = false;

  if (pendingLatest) {
    const next = pendingLatest;
    pendingLatest = null;
    startPlayback(next.text, next.lang, next.token);
  }
}

function startPlayback(text, lang, token) {
  isPlayingOrFetching = true;
  playbackToken += 1;
  const myToken = playbackToken;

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
        finishAndPlayNext(myToken);
        return;
      }

      const blob = await res.blob();
      if (myToken !== playbackToken) return;
      if (!blob || blob.size === 0) {
        finishAndPlayNext(myToken);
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
        finishAndPlayNext(myToken);
      };

      await audio.play();
    } catch (err) {
      if (myToken !== playbackToken || err?.name === 'AbortError') return;
      finishAndPlayNext(myToken);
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
