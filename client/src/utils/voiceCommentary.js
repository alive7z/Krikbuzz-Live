// Browser Web Speech API (speechSynthesis) helper for optional Voice Commentary.
// Zero paid TTS APIs, zero extra AI quota, fails silently in unsupported browsers.

export const VOICE_STORAGE_KEY = 'krikbuzz_voice_commentary';
export const MAX_VOICE_LENGTH = 179;
const CHROME_CANCEL_DELAY_MS = 45;

let cachedVoices = [];
let listenerAttached = false;
let pendingSpeakTimer = null;

export function isVoiceCommentarySupported(win = typeof window !== 'undefined' ? window : undefined) {
  return Boolean(
    win &&
      'speechSynthesis' in win &&
      win.speechSynthesis &&
      typeof win.SpeechSynthesisUtterance === 'function'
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
    const prefix = voices.find((v) =>
      String(v?.lang || '').toLowerCase().startsWith(`${target}-`) ||
      String(v?.lang || '').toLowerCase().startsWith(target)
    );
    if (prefix) return prefix;
  }

  return voices[0] ?? null;
}

function getSafeVoices() {
  try {
    if (!isVoiceCommentarySupported()) return [];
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

export function stopVoiceCommentary() {
  if (pendingSpeakTimer !== null) {
    clearTimeout(pendingSpeakTimer);
    pendingSpeakTimer = null;
  }
  try {
    if (isVoiceCommentarySupported()) {
      window.speechSynthesis.cancel();
    }
  } catch {
    // Ignore browser speech errors silently.
  }
}

export function speakCommentaryLine(rawText, { lang = 'en', rate = 1.02 } = {}) {
  try {
    if (!isVoiceCommentarySupported()) return false;
    const text = formatVoiceLine(rawText, MAX_VOICE_LENGTH);
    if (!text) return false;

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
        // Fail silently in unsupported/restricted browsers.
      }
    };

    // Tiny delay after cancel() when already speaking so Chrome doesn't drop the new utterance.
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

// Call synchronously inside the user's click gesture to unlock speech synthesis.
export function unlockVoiceCommentary({ lang = 'en' } = {}) {
  return speakCommentaryLine(
    lang === 'hi' ? 'Voice commentary chalu hai.' : 'Voice commentary on.',
    { lang }
  );
}
