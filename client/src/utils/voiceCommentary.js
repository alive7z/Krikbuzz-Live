// Google Gemini TTS client player with automatic silent browser speechSynthesis fallback.
// Keeps audio playback serialized (no overlapping voices) and cleans up object URLs & aborts cleanly.

export const VOICE_STORAGE_KEY = 'krikbuzz_voice_commentary';
export const MAX_VOICE_LENGTH = 179;
const CHROME_CANCEL_DELAY_MS = 45;

let cachedVoices = [];
let listenerAttached = false;
let pendingSpeakTimer = null;
let activeAbortController = null;
let activeAudio = null;
let activeObjectUrl = null;
let playbackToken = 0;

export function isVoiceCommentarySupported(win = typeof window !== 'undefined' ? window : undefined) {
  if (!win) return false;
  return Boolean(
    typeof win.Audio === 'function' ||
      ('speechSynthesis' in win &&
        win.speechSynthesis &&
        typeof win.SpeechSynthesisUtterance === 'function')
  );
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

export function pickPreferredVoice(voices, lang = 'en') {
  if (!Array.isArray(voices) || voices.length === 0) return null;

  const priorities =
    lang === 'hi'
      ? ['hi-in', 'hi', 'en-in', 'en']
      : ['en-in', 'en-gb', 'en-us', 'en'];

  for (const target of priorities) {
    const exact = voices.find((v) => String(v?.lang || '').toLowerCase() === target);
    if (exact) return exact;
    const prefix = voices.find(
      (v) =>
        String(v?.lang || '').toLowerCase().startsWith(`${target}-`) ||
        String(v?.lang || '').toLowerCase().startsWith(target)
    );
    if (prefix) return prefix;
  }

  return voices[0] ?? null;
}

function getSafeVoices() {
  try {
    if (
      typeof window === 'undefined' ||
      !window.speechSynthesis ||
      typeof window.SpeechSynthesisUtterance !== 'function'
    ) {
      return [];
    }
    const synth = window.speechSynthesis;
    const refresh = () => {
      try {
        const list = synth.getVoices?.();
        if (Array.isArray(list) && list.length > 0) {
          cachedVoices = list;
        }
      } catch {
        // Ignore voice enumeration errors.
      }
    };

    if (!listenerAttached && typeof synth.addEventListener === 'function') {
      listenerAttached = true;
      synth.addEventListener('voiceschanged', refresh);
    }

    refresh();
    return cachedVoices;
  } catch {
    return [];
  }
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
  if (pendingSpeakTimer !== null) {
    clearTimeout(pendingSpeakTimer);
    pendingSpeakTimer = null;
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
  try {
    if (typeof window !== 'undefined' && window.speechSynthesis) {
      window.speechSynthesis.cancel();
    }
  } catch {
    // Ignore browser speech errors silently.
  }
}

function speakWithBrowserFallback(text, { lang = 'en', rate = 1.02 } = {}) {
  try {
    if (
      typeof window === 'undefined' ||
      !window.speechSynthesis ||
      typeof window.SpeechSynthesisUtterance !== 'function'
    ) {
      return false;
    }

    const synth = window.speechSynthesis;
    if (pendingSpeakTimer !== null) {
      clearTimeout(pendingSpeakTimer);
      pendingSpeakTimer = null;
    }

    const runSpeak = () => {
      try {
        const utter = new window.SpeechSynthesisUtterance(text);
        const voice = pickPreferredVoice(getSafeVoices(), lang);
        if (voice) {
          utter.voice = voice;
        }
        utter.lang = voice?.lang || (lang === 'hi' ? 'hi-IN' : 'en-IN');
        utter.rate = rate;
        utter.onerror = (event) => {
          const err = event?.error;
          if (err === 'interrupted' || err === 'canceled') return;
        };
        synth.speak(utter);
      } catch {
        // Fail silently.
      }
    };

    if (synth.speaking || synth.pending) {
      synth.cancel();
      pendingSpeakTimer = setTimeout(() => {
        pendingSpeakTimer = null;
        runSpeak();
      }, CHROME_CANCEL_DELAY_MS);
    } else {
      synth.cancel();
      runSpeak();
    }

    return true;
  } catch {
    return false;
  }
}

export function speakCommentaryLine(rawText, { lang = 'en', rate = 1.02 } = {}) {
  try {
    if (typeof window === 'undefined') return false;
    const text = formatVoiceLine(rawText, MAX_VOICE_LENGTH);
    if (!text) return false;

    stopVoiceCommentary();
    const myToken = playbackToken;

    if (typeof fetch !== 'function' || typeof window.Audio !== 'function') {
      return speakWithBrowserFallback(text, { lang, rate });
    }

    const controller = new AbortController();
    activeAbortController = controller;

    void (async () => {
      try {
        const res = await fetch('/api/tts', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text, lang }),
          signal: controller.signal,
        });

        if (myToken !== playbackToken) return;
        if (!res.ok) {
          speakWithBrowserFallback(text, { lang, rate });
          return;
        }

        const blob = await res.blob();
        if (myToken !== playbackToken || !blob || blob.size === 0) return;

        const objectUrl = URL.createObjectURL(blob);
        const audio = new window.Audio(objectUrl);
        activeObjectUrl = objectUrl;
        activeAudio = audio;

        audio.onended = () => {
          if (myToken === playbackToken) {
            releaseActiveAudio();
          }
        };
        audio.onerror = () => {
          if (myToken === playbackToken) {
            releaseActiveAudio();
            speakWithBrowserFallback(text, { lang, rate });
          }
        };

        await audio.play();
      } catch (err) {
        if (myToken !== playbackToken || err?.name === 'AbortError') return;
        speakWithBrowserFallback(text, { lang, rate });
      } finally {
        if (activeAbortController === controller) {
          activeAbortController = null;
        }
      }
    })();

    return true;
  } catch {
    return false;
  }
}

// Call synchronously inside the user's click gesture to unlock audio playback cleanly.
export function unlockVoiceCommentary({ lang = 'en' } = {}) {
  return speakCommentaryLine(
    lang === 'hi' ? 'Google voice commentary chalu hai.' : 'Google voice commentary is live.',
    { lang }
  );
}
