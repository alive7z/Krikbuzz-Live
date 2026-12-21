import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  DEFAULT_BUDGETS,
  DEFAULT_GEMINI_MODEL,
  DEFAULT_GROQ_MODEL,
  createAiGateway,
  parseJsonSafe,
} from '../src/ai/gateway.js';
import {
  buildAllowedNumbersForBall,
  buildBallValidationContext,
  hasInvalidNumber,
} from '../src/ai/numberCheck.js';

function makeGeminiOk(text) {
  return {
    ok: true,
    status: 200,
    json: async () => ({
      candidates: [{ content: { parts: [{ text }] } }],
    }),
  };
}

function makeGroqOk(text) {
  return {
    ok: true,
    status: 200,
    json: async () => ({
      choices: [{ message: { content: text } }],
    }),
  };
}

function makeHangingFetch(onAbort) {
  return vi.fn((_url, init) => {
    return new Promise((_resolve, reject) => {
      const signal = init?.signal;
      if (signal) {
        signal.addEventListener('abort', () => {
          if (onAbort) onAbort();
          const err = new Error('aborted');
          err.name = 'AbortError';
          reject(err);
        });
      }
    });
  });
}

describe('AI gateway', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('tracks separate UTC-day budgets per feature and blocks only the exhausted feature', async () => {
    const fetchImpl = vi.fn(async () => makeGeminiOk('{"ok":true}'));
    const gateway = createAiGateway({
      env: {
        AI_ENABLED: 'true',
        GEMINI_API_KEY: 'test-gemini-key',
        AI_BUDGET_COMMENTARY: '2',
        AI_BUDGET_MODERATION: '2',
        AI_BUDGET_ASK: '2',
      },
      fetchImpl,
      clockFn: () => Date.parse('2026-12-21T10:00:00.000Z'),
      logger: { warn: vi.fn() },
    });

    expect((await gateway.callAI({ feature: 'commentary', userPrompt: 'b1' })).ok).toBe(true);
    expect((await gateway.callAI({ feature: 'commentary', userPrompt: 'b2' })).ok).toBe(true);

    const blocked = await gateway.callAI({ feature: 'commentary', userPrompt: 'b3' });
    expect(blocked).toEqual({
      ok: false,
      text: null,
      provider: null,
      reason: 'budget_exhausted',
    });

    expect((await gateway.callAI({ feature: 'moderation', userPrompt: 'hi' })).ok).toBe(true);
    expect((await gateway.callAI({ feature: 'ask', userPrompt: 'score?' })).ok).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(4);

    const status = gateway.getBudgetStatus();
    expect(status.date).toBe('2026-12-21');
    expect(status.features.commentary).toEqual({ used: 2, limit: 2, remaining: 0 });
    expect(status.features.moderation).toEqual({ used: 1, limit: 2, remaining: 1 });
    expect(status.features.ask).toEqual({ used: 1, limit: 2, remaining: 1 });
  });

  it('resets all feature budgets when the clock rolls past midnight UTC', async () => {
    let now = Date.parse('2026-12-21T23:59:59.000Z');
    const fetchImpl = vi.fn(async () => makeGeminiOk('{"ok":true}'));
    const gateway = createAiGateway({
      env: {
        AI_ENABLED: 'true',
        GEMINI_API_KEY: 'test-gemini-key',
        AI_BUDGET_COMMENTARY: '1',
      },
      fetchImpl,
      clockFn: () => now,
      logger: { warn: vi.fn() },
    });

    expect((await gateway.callAI({ feature: 'commentary', userPrompt: 'b1' })).ok).toBe(true);
    expect((await gateway.callAI({ feature: 'commentary', userPrompt: 'b2' })).reason).toBe(
      'budget_exhausted'
    );

    now = Date.parse('2026-12-22T00:00:01.000Z');
    expect((await gateway.callAI({ feature: 'commentary', userPrompt: 'b3' })).ok).toBe(true);
    expect(gateway.getBudgetStatus().date).toBe('2026-12-22');
    expect(gateway.getBudgetStatus().features.commentary.used).toBe(1);
  });

  it('aborts hanging Gemini fetch within timeoutMs and skips Groq when < 600ms remain', async () => {
    let aborted = false;
    const fetchImpl = vi.fn((url, init) => {
      if (String(url).includes('generativelanguage.googleapis.com')) {
        return new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            aborted = true;
            const err = new Error('aborted');
            err.name = 'AbortError';
            reject(err);
          });
        });
      }
      return Promise.resolve(makeGroqOk('{"line":"fallback"}'));
    });

    const start = Date.now();
    const gateway = createAiGateway({
      env: {
        AI_ENABLED: 'true',
        GEMINI_API_KEY: 'test-gemini-key',
        GROQ_API_KEY: 'test-groq-key',
      },
      fetchImpl,
      clockFn: () => Date.now(),
      logger: { warn: vi.fn() },
    });

    const result = await gateway.callAI({
      feature: 'commentary',
      userPrompt: 'ball',
      timeoutMs: 120,
    });
    const elapsed = Date.now() - start;

    expect(aborted).toBe(true);
    expect(result).toEqual({
      ok: false,
      text: null,
      provider: null,
      reason: 'timeout',
    });
    // Gemini consumed the full 120ms deadline, so Groq must NOT be called.
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(elapsed).toBeLessThan(500);
  });

  it('falls back to Groq with remaining deadline when >= 600ms remain', async () => {
    let now = 1_000_000;
    const calls = [];
    const fetchImpl = vi.fn(async (url, init) => {
      calls.push({ url: String(url), headers: init.headers });
      if (String(url).includes('generativelanguage.googleapis.com')) {
        // Simulate Gemini failing after 200ms (800ms left on 1000ms budget).
        now += 200;
        return { ok: false, status: 503 };
      }
      return makeGroqOk('{"line":"from groq"}');
    });

    const gateway = createAiGateway({
      env: {
        AI_ENABLED: 'true',
        GEMINI_API_KEY: 'test-gemini-key',
        GROQ_API_KEY: 'test-groq-key',
      },
      fetchImpl,
      clockFn: () => now,
      logger: { warn: vi.fn() },
    });

    const result = await gateway.callAI({
      feature: 'commentary',
      userPrompt: 'ball',
      timeoutMs: 1000,
    });

    expect(result).toEqual({
      ok: true,
      text: '{"line":"from groq"}',
      provider: 'groq',
    });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(calls[1].headers.Authorization).toBe('Bearer test-groq-key');
  });

  it('skips Groq fallback when Gemini fails with < 600ms left on the shared deadline', async () => {
    let now = 2_000_000;
    const fetchImpl = vi.fn(async () => {
      // Simulate Gemini failing after 550ms (450ms left on 1000ms deadline).
      now += 550;
      return { ok: false, status: 500 };
    });

    const gateway = createAiGateway({
      env: {
        AI_ENABLED: 'true',
        GEMINI_API_KEY: 'test-gemini-key',
        GROQ_API_KEY: 'test-groq-key',
      },
      fetchImpl,
      clockFn: () => now,
      logger: { warn: vi.fn() },
    });

    const result = await gateway.callAI({
      feature: 'ask',
      userPrompt: 'run rate?',
      timeoutMs: 1000,
    });

    expect(result.ok).toBe(false);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('sends GEMINI_API_KEY in x-goog-api-key header and never in URL query string', async () => {
    const secret = 'super-secret-gemini-key-xyz';
    let seenUrl = '';
    let seenHeaders = {};
    const warnSpy = vi.fn();

    const fetchImpl = vi.fn(async (url, init) => {
      seenUrl = String(url);
      seenHeaders = init?.headers ?? {};
      return makeGeminiOk('{"ok":true}');
    });

    const gateway = createAiGateway({
      env: {
        AI_ENABLED: 'true',
        GEMINI_API_KEY: secret,
      },
      fetchImpl,
      logger: { warn: warnSpy },
    });

    const res = await gateway.callAI({ feature: 'ask', userPrompt: 'test' });
    expect(res.ok).toBe(true);
    expect(seenUrl).not.toContain('key=');
    expect(seenUrl).not.toContain(secret);
    expect(seenUrl).not.toContain('?');
    expect(seenHeaders['x-goog-api-key']).toBe(secret);
  });

  it('returns disabled with zero fetch calls when AI_ENABLED=false or keys are missing', async () => {
    const fetchImpl = vi.fn();
    const disabledGateway = createAiGateway({
      env: { AI_ENABLED: 'false', GEMINI_API_KEY: 'key' },
      fetchImpl,
    });
    expect(await disabledGateway.callAI({ feature: 'commentary', userPrompt: 'x' })).toEqual({
      ok: false,
      text: null,
      provider: null,
      reason: 'disabled',
    });

    const noKeyGateway = createAiGateway({
      env: { AI_ENABLED: 'true' },
      fetchImpl,
    });
    expect(await noKeyGateway.callAI({ feature: 'ask', userPrompt: 'x' })).toEqual({
      ok: false,
      text: null,
      provider: null,
      reason: 'disabled',
    });

    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('does not leak keys or URLs in logs on failure and rejects unknown features without throwing', async () => {
    const warnSpy = vi.fn();
    const secret = 'ultra-secret-token-123';
    const gateway = createAiGateway({
      env: { AI_ENABLED: 'true', GEMINI_API_KEY: secret },
      fetchImpl: makeHangingFetch(),
      logger: { warn: warnSpy },
    });

    expect(await gateway.callAI({ feature: 'bogus', userPrompt: 'x' })).toEqual({
      ok: false,
      text: null,
      provider: null,
      reason: 'invalid_feature',
    });

    const res = await gateway.callAI({ feature: 'commentary', userPrompt: 'x', timeoutMs: 30 });
    expect(res.ok).toBe(false);
    expect(warnSpy).toHaveBeenCalled();
    const logged = warnSpy.mock.calls.flat().join(' ');
    expect(logged).not.toContain(secret);
    expect(logged).not.toContain('https://');
  });

  it('parseJsonSafe strips markdown fences and returns null for bad JSON', () => {
    expect(parseJsonSafe('```json\n{"line":"Four!"}\n```')).toEqual({ line: 'Four!' });
    expect(parseJsonSafe('```\n[1,2]\n```')).toEqual([1, 2]);
    expect(parseJsonSafe('not json')).toBeNull();
    expect(parseJsonSafe('')).toBeNull();
  });

  it('uses gemini-3.5-flash-lite, openai/gpt-oss-20b, and updated daily budgets by default', () => {
    expect(DEFAULT_GEMINI_MODEL).toBe('gemini-3.5-flash-lite');
    expect(DEFAULT_GROQ_MODEL).toBe('openai/gpt-oss-20b');
    expect(DEFAULT_BUDGETS.commentary).toBe(2000);
    expect(DEFAULT_BUDGETS.moderation).toBe(500);
    expect(DEFAULT_BUDGETS.ask).toBe(500);
  });

  it('retries once without optional parameters when a model returns HTTP 400', async () => {
    const bodies = [];
    const fetchImpl = vi.fn(async (_url, init) => {
      bodies.push(JSON.parse(init.body));
      if (bodies.length === 1) {
        return {
          ok: false,
          status: 400,
          json: async () => ({ error: { message: 'Unsupported responseMimeType' } }),
        };
      }
      return makeGeminiOk('{"ok":true}');
    });

    const gateway = createAiGateway({
      env: { AI_ENABLED: 'true', GEMINI_API_KEY: 'test-key' },
      fetchImpl,
      logger: { warn: vi.fn() },
    });

    const res = await gateway.callAI({
      feature: 'ask',
      userPrompt: 'score?',
      jsonMode: true,
      timeoutMs: 2000,
    });
    expect(res).toEqual({ ok: true, text: '{"ok":true}', provider: 'gemini' });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(bodies[0].generationConfig.responseMimeType).toBe('application/json');
    expect(bodies[1].generationConfig.responseMimeType).toBeUndefined();
    expect(bodies[1].generationConfig.temperature).toBeUndefined();
  });

  it('treats truncated MAX_TOKENS Gemini output as failure and falls back to Groq', async () => {
    const fetchImpl = vi.fn(async (url) => {
      if (String(url).includes('generativelanguage.googleapis.com')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            candidates: [
              { finishReason: 'MAX_TOKENS', content: { parts: [{ text: '{"incomp' }] } },
            ],
          }),
        };
      }
      return makeGroqOk('{"line":"complete"}');
    });

    const gateway = createAiGateway({
      env: {
        AI_ENABLED: 'true',
        GEMINI_API_KEY: 'test-gemini',
        GROQ_API_KEY: 'test-groq',
      },
      fetchImpl,
      logger: { warn: vi.fn() },
    });

    const res = await gateway.callAI({ feature: 'commentary', userPrompt: 'ball', timeoutMs: 2000 });
    expect(res).toEqual({ ok: true, text: '{"line":"complete"}', provider: 'groq' });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('throttles AI failure warnings to at most once per minute', async () => {
    let now = 1_000_000;
    const warn = vi.fn();
    const fetchImpl = vi.fn(async () => ({
      ok: false,
      status: 503,
      json: async () => ({ error: { message: 'overloaded' } }),
    }));

    const gateway = createAiGateway({
      env: { AI_ENABLED: 'true', GEMINI_API_KEY: 'test-key' },
      fetchImpl,
      clockFn: () => now,
      logger: { warn },
    });

    await gateway.callAI({ feature: 'ask', userPrompt: 'q1' });
    now += 10_000;
    await gateway.callAI({ feature: 'ask', userPrompt: 'q2' });
    expect(warn).toHaveBeenCalledTimes(1);

    now += 60_000;
    await gateway.callAI({ feature: 'ask', userPrompt: 'q3' });
    expect(warn).toHaveBeenCalledTimes(2);
  });
});

describe('numberCheck', () => {
  const sampleBall = {
    seq: 1042,
    ts: 1797834120134,
    innings: 1,
    over: 4,
    ball: 3,
    runs: 4,
    batRuns: 4,
    extraRuns: 0,
    wicket: null,
    score: {
      runs: 38,
      wickets: 1,
      overs: '3.3',
      runRate: 10.86,
    },
  };

  it('allows legitimate commentary matching the ball and excludes seq/ts', () => {
    const allowed = buildAllowedNumbersForBall(sampleBall);
    const context = buildBallValidationContext(sampleBall);

    expect(allowed.has('1042')).toBe(false);
    expect(allowed.has('1797834120134')).toBe(false);
    expect(allowed.has('3.3')).toBe(true);
    expect(allowed.has('3')).toBe(true);
    expect(allowed.has('4')).toBe(true);
    expect(allowed.has('38')).toBe(true);
    expect(allowed.has('1')).toBe(true);
    expect(allowed.has('10.86')).toBe(true);

    expect(context.isFour).toBe(true);
    expect(context.isSix).toBe(false);
    expect(context.isWicket).toBe(false);
    expect(context.isHalfCentury).toBe(false);
    expect(context.isCentury).toBe(false);

    expect(hasInvalidNumber('Rao hits 4, score 38/1', allowed, context)).toBe(false);
    expect(hasInvalidNumber('That one raced away for 4.0!', allowed, context)).toBe(false);
    expect(hasInvalidNumber('Strong drive for four in over 4.', allowed, context)).toBe(false);
  });

  it('rejects invented numbers, ball.seq, and comma-formatted bypasses', () => {
    const allowed = buildAllowedNumbersForBall(sampleBall);
    const context = buildBallValidationContext(sampleBall);

    expect(hasInvalidNumber('Massive blow for 12 runs!', allowed, context)).toBe(true);
    expect(hasInvalidNumber('That is 1042 runs on the board!', allowed, context)).toBe(true);
    expect(hasInvalidNumber('Crowd of 1,200 cheers loudly!', allowed, context)).toBe(true);
    expect(hasInvalidNumber('Rao takes one run to mid-on.', allowed, context)).toBe(true);
  });

  it('rejects hallucinated milestone and spelled-out number words', () => {
    const allowed = buildAllowedNumbersForBall(sampleBall);
    const context = buildBallValidationContext(sampleBall);

    expect(hasInvalidNumber('What a century from Rao!', allowed, context)).toBe(true);
    expect(hasInvalidNumber('Brings up a fifty in style!', allowed, context)).toBe(true);
    expect(hasInvalidNumber('Takes eight easy runs here.', allowed, context)).toBe(true);
    expect(hasInvalidNumber('A dozen runs come off it.', allowed, context)).toBe(true);
    expect(hasInvalidNumber('Hat-trick ball coming up!', allowed, context)).toBe(true);
    expect(hasInvalidNumber('Hits twenty-four off the bat.', allowed, context)).toBe(true);
  });

  it('rejects empty strings, HTML tags, and overly long commentary', () => {
    const allowed = buildAllowedNumbersForBall(sampleBall);

    expect(hasInvalidNumber('', allowed)).toBe(true);
    expect(hasInvalidNumber('   ', allowed)).toBe(true);
    expect(hasInvalidNumber('<b>Rao hits 4!</b>', allowed)).toBe(true);
    expect(hasInvalidNumber('<script>alert(1)</script>', allowed)).toBe(true);
    expect(hasInvalidNumber('a'.repeat(221), allowed)).toBe(true);
  });
});
