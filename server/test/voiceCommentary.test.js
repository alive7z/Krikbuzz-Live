import { describe, expect, it } from 'vitest';
import {
  MAX_VOICE_LENGTH,
  formatVoiceLine,
  getBallCommentaryText,
  isVoiceCommentarySupported,
  speakCommentaryLine,
  stopVoiceCommentary,
} from '../../client/src/utils/voiceCommentary.js';

describe('voiceCommentary helpers (Google TTS only)', () => {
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
});
