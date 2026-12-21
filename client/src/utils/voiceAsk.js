// Pure browser SpeechRecognition helpers — zero React or network imports.

export const MAX_VOICE_TRANSCRIPT_LEN = 300;

export function getSpeechRecognitionCtor(win = globalThis.window) {
  if (!win) return null;

  // SpeechRecognition requires a secure context (HTTPS or localhost).
  // When isSecureContext is explicitly false, treat as unsupported.
  // Allow undefined so tests and localhost environments without the flag still resolve.
  if (win.isSecureContext === false) {
    return null;
  }

  return win.SpeechRecognition || win.webkitSpeechRecognition || null;
}

export function normalizeTranscript(raw, maxLen = MAX_VOICE_TRANSCRIPT_LEN) {
  if (raw === null || raw === undefined) return '';
  const limit = Math.max(0, Math.floor(Number(maxLen) || 0));
  return String(raw).replace(/\s+/g, ' ').trim().slice(0, limit).trim();
}

export function mapSpeechError(errorCode) {
  switch (errorCode) {
    case 'not-allowed':
    case 'service-not-allowed':
      return 'Microphone permission was denied. You can type your question instead.';
    case 'no-speech':
      return "Didn't catch anything. Tap the mic and try again.";
    case 'audio-capture':
      return 'No microphone was found. You can type your question instead.';
    case 'network':
      return 'Voice service is unavailable right now. Please type your question instead.';
    case 'aborted':
      return null;
    default:
      return 'Voice input could not finish. Please type your question instead.';
  }
}
