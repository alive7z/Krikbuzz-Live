// Pure browser Web Audio & Haptics helper — zero React imports and zero external audio downloads.

export const SOUND_STORAGE_KEY = 'krikbuzz_sound_enabled';

let audioCtx = null;

function getAudioContext() {
  if (typeof window === 'undefined') return null;
  const Ctor = window.AudioContext || window.webkitAudioContext;
  if (!Ctor) return null;
  if (!audioCtx) {
    audioCtx = new Ctor();
  }
  return audioCtx;
}

function playTone(ctx, { freq, endFreq = null, startOffset = 0, duration = 0.14, gain = 0.08, type = 'sine' }) {
  const now = ctx.currentTime + startOffset;
  const osc = ctx.createOscillator();
  const vol = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, now);
  if (endFreq !== null) {
    osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), now + duration);
  }
  vol.gain.setValueAtTime(0.0001, now);
  vol.gain.exponentialRampToValueAtTime(gain, now + 0.012);
  vol.gain.exponentialRampToValueAtTime(0.0001, now + duration);
  osc.connect(vol);
  vol.connect(ctx.destination);
  osc.start(now);
  osc.stop(now + duration + 0.02);
}

function triggerVibrate(pattern) {
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(pattern);
    }
  } catch {
    // Ignore unsupported or blocked vibration APIs.
  }
}

export function getSoundEventForBall(
  ball,
  {
    enabled = false,
    isDemoActive = false,
    isFreshLive = false,
    lastPlayedAtMs = 0,
    nowMs = Date.now(),
    cooldownMs = 1500,
  } = {}
) {
  if (!enabled || !isDemoActive || !isFreshLive || !ball) {
    return null;
  }

  if (lastPlayedAtMs > 0 && nowMs - lastPlayedAtMs < cooldownMs) {
    return null;
  }

  // Strictly one sound per ball in priority order (never overlap).
  if (ball.wicket != null) return 'wicket';
  if (ball.batRuns === 6) return 'six';
  if (ball.batRuns === 4) return 'four';
  return null;
}

export function playMatchSound(eventName) {
  try {
    if (eventName === 'four') {
      triggerVibrate(25);
    } else if (eventName === 'six') {
      triggerVibrate(45);
    } else if (eventName === 'wicket') {
      triggerVibrate([40, 30, 60]);
    }

    const ctx = getAudioContext();
    if (!ctx) return;
    if (ctx.state === 'suspended') {
      void ctx.resume?.();
    }

    switch (eventName) {
      case 'four':
        playTone(ctx, { freq: 523.25, endFreq: 783.99, duration: 0.14, gain: 0.075, type: 'sine' });
        break;
      case 'six':
        playTone(ctx, { freq: 587.33, duration: 0.14, gain: 0.08, type: 'triangle' });
        playTone(ctx, { freq: 880, startOffset: 0.1, duration: 0.22, gain: 0.085, type: 'triangle' });
        break;
      case 'wicket':
        playTone(ctx, { freq: 155, endFreq: 58, duration: 0.22, gain: 0.12, type: 'triangle' });
        break;
      case 'innings_end':
        playTone(ctx, { freq: 440, duration: 0.14, gain: 0.055, type: 'sine' });
        playTone(ctx, { freq: 554.37, startOffset: 0.14, duration: 0.2, gain: 0.055, type: 'sine' });
        break;
      default:
        break;
    }
  } catch {
    // Unsupported or locked audio contexts must never break live match rendering.
  }
}

// Call SYNCHRONOUSLY inside the user's click handler to unlock Web Audio on iOS/Chrome.
export function unlockAndPingSound() {
  try {
    const ctx = getAudioContext();
    if (!ctx) return false;
    if (ctx.state === 'suspended') {
      void ctx.resume?.();
    }
    playTone(ctx, { freq: 659.25, duration: 0.09, gain: 0.05, type: 'sine' });
    return true;
  } catch {
    return false;
  }
}
