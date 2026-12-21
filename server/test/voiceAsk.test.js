import { describe, expect, it } from 'vitest';
import {
  getSpeechRecognitionCtor,
  mapSpeechError,
  normalizeTranscript,
} from '../../client/src/utils/voiceAsk.js';

describe('client voiceAsk helpers', () => {
  it('getSpeechRecognitionCtor prefers SpeechRecognition, falls back to webkit, and checks secure context', () => {
    class FakeSR {}
    class FakeWebkitSR {}

    expect(
      getSpeechRecognitionCtor({
        isSecureContext: true,
        SpeechRecognition: FakeSR,
        webkitSpeechRecognition: FakeWebkitSR,
      })
    ).toBe(FakeSR);

    expect(
      getSpeechRecognitionCtor({
        isSecureContext: true,
        webkitSpeechRecognition: FakeWebkitSR,
      })
    ).toBe(FakeWebkitSR);

    // Allows undefined isSecureContext (e.g. localhost / test environments)
    expect(
      getSpeechRecognitionCtor({
        SpeechRecognition: FakeSR,
      })
    ).toBe(FakeSR);

    // Blocks explicitly insecure HTTP contexts
    expect(
      getSpeechRecognitionCtor({
        isSecureContext: false,
        SpeechRecognition: FakeSR,
      })
    ).toBeNull();

    // Unsupported browsers and missing window return null
    expect(getSpeechRecognitionCtor({ isSecureContext: true })).toBeNull();
    expect(getSpeechRecognitionCtor(null)).toBeNull();
  });

  it('normalizeTranscript collapses whitespace, trims, and caps at 300 chars', () => {
    expect(normalizeTranscript('   how   many\n\truns   did  Rao score?  ')).toBe(
      'how many runs did Rao score?'
    );
    expect(normalizeTranscript('a'.repeat(350))).toHaveLength(300);
    expect(normalizeTranscript('hello world', 5)).toBe('hello');
    expect(normalizeTranscript(null)).toBe('');
    expect(normalizeTranscript(undefined)).toBe('');
  });

  it('mapSpeechError returns calm plain-English hints and null for aborted', () => {
    expect(mapSpeechError('not-allowed')).toMatch(/permission/i);
    expect(mapSpeechError('service-not-allowed')).toMatch(/permission/i);
    expect(mapSpeechError('no-speech')).toMatch(/didn't catch/i);
    expect(mapSpeechError('audio-capture')).toMatch(/microphone/i);
    expect(mapSpeechError('network')).toMatch(/unavailable/i);
    expect(mapSpeechError('aborted')).toBeNull();
    expect(mapSpeechError('something-else')).toMatch(/type your question/i);
  });
});
