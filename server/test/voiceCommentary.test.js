import { describe, expect, it } from 'vitest';
import {
  MAX_VOICE_LENGTH,
  formatVoiceLine,
  getBallCommentaryText,
  isVoiceCommentarySupported,
  pickPreferredVoice,
  speakCommentaryLine,
  stopVoiceCommentary,
} from '../../client/src/utils/voiceCommentary.js';

describe('voiceCommentary helpers', () => {
  it('truncates lines safely under 180 chars without crashing', () => {
    const long = 'A. Rao drives hard '.repeat(20);
    const out = formatVoiceLine(long);
    expect(out.length).toBeLessThanOrEqual(MAX_VOICE_LENGTH);
    expect(formatVoiceLine('   short   line  ')).toBe('short line');
    expect(formatVoiceLine('')).toBe('');
  });

  it('prefers en-IN / hi-IN voices and falls back cleanly', () => {
    const voices = [
      { name: 'US', lang: 'en-US' },
      { name: 'IN', lang: 'en-IN' },
      { name: 'HI', lang: 'hi-IN' },
    ];
    expect(pickPreferredVoice(voices, 'en').name).toBe('IN');
    expect(pickPreferredVoice(voices, 'hi').name).toBe('HI');
    expect(pickPreferredVoice([{ name: 'FR', lang: 'fr-FR' }], 'hi').name).toBe('FR');
    expect(pickPreferredVoice([], 'en')).toBeNull();
  });

  it('chooses Hinglish when active and falls back to English when missing', () => {
    const ball = { commentary: 'Four runs!', commentaryHinglish: 'Shaandaar chauka!' };
    expect(getBallCommentaryText(ball, 'hi')).toBe('Shaandaar chauka!');
    expect(getBallCommentaryText(ball, 'en')).toBe('Four runs!');
    expect(getBallCommentaryText({ commentary: 'Four runs!', commentaryHinglish: null }, 'hi')).toBe('Four runs!');
  });

  it('fails silently when speechSynthesis is unsupported', () => {
    expect(isVoiceCommentarySupported({})).toBe(false);
    expect(speakCommentaryLine('Four runs!')).toBe(false);
    expect(() => stopVoiceCommentary()).not.toThrow();
  });
});
