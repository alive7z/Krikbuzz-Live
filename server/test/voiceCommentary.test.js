import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  MAX_VOICE_LENGTH,
  formatVoiceLine,
  getBallCommentaryText,
  isVoiceCommentarySupported,
  speakCommentaryLine,
  stopVoiceCommentary,
} from '../../client/src/utils/voiceCommentary.js';

describe('voiceCommentary helpers (Google TTS only)', () => {
  const originalWindow = globalThis.window;
  const originalFetch = globalThis.fetch;
  const originalCreateObjectURL = URL.createObjectURL;
  const originalRevokeObjectURL = URL.revokeObjectURL;

  afterEach(() => {
    stopVoiceCommentary();
    globalThis.window = originalWindow;
    globalThis.fetch = originalFetch;
    URL.createObjectURL = originalCreateObjectURL;
    URL.revokeObjectURL = originalRevokeObjectURL;
    vi.restoreAllMocks();
  });

  function installAudioMocks({ failFirstFetch = false } = {}) {
    const audios = [];
    const fetchedTexts = [];
    let callCount = 0;

    class FakeAudio {
      constructor(src) {
        this.src = src;
        this.onended = null;
        this.onerror = null;
        this.paused = false;
        audios.push(this);
      }
      play() {
        return Promise.resolve();
      }
      pause() {
        this.paused = true;
      }
      removeAttribute() {
        this.src = '';
      }
    }

    globalThis.window = { Audio: FakeAudio };
    URL.createObjectURL = vi.fn(() => `blob:clip-${audios.length}`);
    URL.revokeObjectURL = vi.fn();
    globalThis.fetch = vi.fn(async (_url, opts) => {
      callCount += 1;
      const body = JSON.parse(opts.body);
      fetchedTexts.push(body.text);
      if (failFirstFetch && callCount === 1) {
        return { ok: false, status: 500 };
      }
      return {
        ok: true,
        blob: async () => ({ size: 128 }),
      };
    });

    return { audios, fetchedTexts };
  }

  async function flushAsync() {
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
  }

  it('truncates lines safely under 180 chars without crashing', () => {
    const long = 'A. Rao drives hard '.repeat(20);
    const out = formatVoiceLine(long);
    expect(out.length).toBeLessThanOrEqual(MAX_VOICE_LENGTH);
    expect(formatVoiceLine('   short   line  ')).toBe('short line');
    expect(formatVoiceLine('')).toBe('');
  });

  it('chooses Hinglish when active and falls back to English when missing', () => {
    const ball = { commentary: 'Four runs!', commentaryHinglish: 'Shaandaar chauka!' };
    expect(getBallCommentaryText(ball, 'hi')).toBe('Shaandaar chauka!');
    expect(getBallCommentaryText(ball, 'en')).toBe('Four runs!');
    expect(getBallCommentaryText({ commentary: 'Four runs!', commentaryHinglish: null }, 'hi')).toBe('Four runs!');
  });

  it('fails silently when Audio is unsupported (no window.speechSynthesis fallback)', () => {
    expect(isVoiceCommentarySupported({})).toBe(false);
    expect(speakCommentaryLine('Four runs!')).toBe(false);
    expect(() => stopVoiceCommentary()).not.toThrow();
  });

  it('finishes the current ball first, skips intermediate balls, then plays the latest one', async () => {
    const { audios, fetchedTexts } = installAudioMocks();

    expect(speakCommentaryLine('Ball one', { lang: 'en', token: 'tok' })).toBe(true);
    await flushAsync();
    expect(fetchedTexts).toEqual(['Ball one']);
    expect(audios).toHaveLength(1);
    expect(audios[0].paused).toBe(false);

    // Balls 2 and 3 arrive while Ball 1 is still playing — must NOT interrupt Ball 1.
    expect(speakCommentaryLine('Ball two', { lang: 'en', token: 'tok' })).toBe(true);
    expect(speakCommentaryLine('Ball three latest', { lang: 'en', token: 'tok' })).toBe(true);
    await flushAsync();

    expect(audios[0].paused).toBe(false);
    expect(fetchedTexts).toEqual(['Ball one']);

    // Ball 1 finishes -> Ball 2 is skipped, Ball 3 plays next.
    audios[0].onended();
    await flushAsync();

    expect(fetchedTexts).toEqual(['Ball one', 'Ball three latest']);
    expect(audios).toHaveLength(2);

    // Ball 3 finishes -> queue empty, no extra fetches.
    audios[1].onended();
    await flushAsync();
    expect(fetchedTexts).toEqual(['Ball one', 'Ball three latest']);
  });

  it('clears the queued latest ball when stopVoiceCommentary is called', async () => {
    const { audios, fetchedTexts } = installAudioMocks();

    speakCommentaryLine('Ball one', { lang: 'en', token: 'tok' });
    await flushAsync();
    speakCommentaryLine('Ball two queued', { lang: 'en', token: 'tok' });

    stopVoiceCommentary();
    await flushAsync();

    expect(audios[0].paused).toBe(true);
    expect(fetchedTexts).toEqual(['Ball one']);
  });

  it('advances cleanly to the queued latest ball if the current fetch fails', async () => {
    const { audios, fetchedTexts } = installAudioMocks({ failFirstFetch: true });

    speakCommentaryLine('Ball one fails', { lang: 'en', token: 'tok' });
    speakCommentaryLine('Ball two latest', { lang: 'en', token: 'tok' });
    await flushAsync();

    expect(fetchedTexts).toEqual(['Ball one fails', 'Ball two latest']);
    expect(audios).toHaveLength(1);
  });
});
