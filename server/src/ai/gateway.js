// Centralized AI gateway for all LLM calls in Krikbuzz Live.
// Enforces provider headers (never query-string keys), shared timeouts,
// automatic Gemini -> Groq fallback, parameter compatibility retries,
// truncation checks, throttled warnings, and per-feature UTC-day budgets.

export const AI_FEATURES = Object.freeze([
  'moderation',
  'commentary',
  'ask',
  'summary',
]);

export const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';
export const DEFAULT_GROQ_MODEL = 'openai/gpt-oss-20b';
const GROQ_ENDPOINT = 'https://api.groq.com/openai/v1/chat/completions';
const MIN_FALLBACK_TIME_MS = 600;
const MIN_RETRY_TIME_MS = 400;
const MAX_OUTPUT_TOKENS = 1024;
const WARN_THROTTLE_MS = 60_000;

export const DEFAULT_BUDGETS = Object.freeze({
  moderation: 500,
  commentary: 2000,
  ask: 500,
  summary: 100,
});

function parseBudget(rawValue, fallback) {
  if (rawValue === undefined || rawValue === null || String(rawValue).trim() === '') {
    return fallback;
  }
  const parsed = Number(rawValue);
  if (!Number.isFinite(parsed) || parsed < 0) {
    return fallback;
  }
  return Math.floor(parsed);
}

function getUtcDay(nowMs) {
  return new Date(nowMs).toISOString().slice(0, 10);
}

function extractGeminiText(data) {
  const candidate = data?.candidates?.[0];
  const finishReason = candidate?.finishReason;
  const parts = candidate?.content?.parts;
  const text = Array.isArray(parts)
    ? parts
        .map((part) => (typeof part?.text === 'string' ? part.text : ''))
        .join('')
        .trim()
    : '';
  return { text, truncated: finishReason === 'MAX_TOKENS' };
}

function extractGroqText(data) {
  const choice = data?.choices?.[0];
  const finishReason = choice?.finish_reason;
  const content = choice?.message?.content;
  const text = typeof content === 'string' ? content.trim() : '';
  return { text, truncated: finishReason === 'length' };
}

function safeReason(err, timedOut) {
  if (timedOut || err?.name === 'AbortError' || err?.name === 'TimeoutError') {
    return 'timeout';
  }
  return 'network_error';
}

function sanitizeDetail(text, secrets) {
  let cleaned = String(text || '');
  for (const secret of secrets) {
    if (secret) {
      cleaned = cleaned.replaceAll(secret, '[REDACTED]');
    }
  }
  return cleaned.replace(/https?:\/\/\S+/gi, '[URL]').replace(/\s+/g, ' ').trim();
}

async function readErrorMessage(response, secrets) {
  try {
    const data = await response.json();
    const raw = data?.error?.message || data?.message || '';
    if (raw) {
      return sanitizeDetail(raw, secrets).slice(0, 200);
    }
  } catch {
    // Ignore non-JSON error bodies.
  }
  return '';
}

/**
 * Strip optional markdown code fences and parse JSON safely.
 * Returns null if the input is not valid JSON.
 */
export function parseJsonSafe(rawText) {
  if (typeof rawText !== 'string') return null;
  let cleaned = rawText.trim();
  if (!cleaned) return null;

  const fenceMatch = cleaned.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (fenceMatch) {
    cleaned = fenceMatch[1].trim();
  }

  try {
    return JSON.parse(cleaned);
  } catch {
    return null;
  }
}

function fetchWithHardTimeout(fetchImpl, url, init, timeoutMs) {
  const controller = new AbortController();
  let timedOut = false;
  let timer;

  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      const timeoutErr = new Error('AI request timed out');
      timeoutErr.name = 'AbortError';
      controller.abort(timeoutErr);
      reject(timeoutErr);
    }, Math.max(1, timeoutMs));
  });

  const requestPromise = Promise.resolve().then(() =>
    fetchImpl(url, { ...init, signal: controller.signal })
  );

  // Prevent unhandled rejection if the timeout wins the race.
  requestPromise.catch(() => {});

  return Promise.race([requestPromise, timeoutPromise])
    .then((response) => ({ response, timedOut: false }))
    .catch((err) => {
      throw Object.assign(new Error(safeReason(err, timedOut)), {
        name: timedOut ? 'AbortError' : err?.name || 'Error',
        timedOut,
      });
    })
    .finally(() => {
      clearTimeout(timer);
    });
}

export function createAiGateway(options = {}) {
  const env = options.env ?? process.env;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const clockFn = options.clockFn ?? (() => Date.now());
  const logger = options.logger ?? console;
  const onDiagnostic = typeof options.onDiagnostic === 'function' ? options.onDiagnostic : null;

  const limits = {
    moderation: parseBudget(env.AI_BUDGET_MODERATION, DEFAULT_BUDGETS.moderation),
    commentary: parseBudget(env.AI_BUDGET_COMMENTARY, DEFAULT_BUDGETS.commentary),
    ask: parseBudget(env.AI_BUDGET_ASK, DEFAULT_BUDGETS.ask),
    summary: parseBudget(env.AI_BUDGET_SUMMARY, DEFAULT_BUDGETS.summary),
  };

  let budgetDay = getUtcDay(clockFn());
  let counts = {
    moderation: 0,
    commentary: 0,
    ask: 0,
    summary: 0,
  };

  // Throttle warning logs to at most once per minute per feature+provider.
  const lastWarnAt = new Map();

  function syncBudgetDay() {
    const today = getUtcDay(clockFn());
    if (today !== budgetDay) {
      budgetDay = today;
      counts = {
        moderation: 0,
        commentary: 0,
        ask: 0,
        summary: 0,
      };
    }
  }

  function logFailure(feature, provider, detail, secrets, extra = null) {
    const clean = sanitizeDetail(detail, secrets);
    onDiagnostic?.({
      feature,
      provider,
      detail: clean,
      ...(extra && typeof extra === 'object' ? extra : {}),
    });
    if (!logger || typeof logger.warn !== 'function') return;
    const key = `${feature}:${provider}`;
    const now = clockFn();
    const prev = lastWarnAt.get(key);
    if (prev !== undefined && now - prev < WARN_THROTTLE_MS) {
      return;
    }
    lastWarnAt.set(key, now);
    const msPart =
      extra && Number.isFinite(extra.durationMs) ? ` (${extra.durationMs}ms)` : '';
    logger.warn(`[ai] ${feature} ${provider} failed${msPart}: ${clean}`);
  }

  function buildGeminiBody({ systemPrompt, userPrompt, jsonMode, temperature, minimal }) {
    const generationConfig = { maxOutputTokens: MAX_OUTPUT_TOKENS };
    if (!minimal) {
      generationConfig.temperature = temperature;
      if (jsonMode) {
        generationConfig.responseMimeType = 'application/json';
      }
    }
    return {
      contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
      generationConfig,
      ...(systemPrompt
        ? { systemInstruction: { parts: [{ text: systemPrompt }] } }
        : {}),
    };
  }

  async function callGemini({
    feature,
    apiKey,
    model,
    systemPrompt,
    userPrompt,
    jsonMode,
    temperature,
    deadline,
    secrets,
    minimal = false,
  }) {
    const remainingMs = deadline - clockFn();
    if (remainingMs <= 0) {
      return { ok: false, text: null, provider: null, reason: 'timeout' };
    }

    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      model
    )}:generateContent`;

    try {
      const { response } = await fetchWithHardTimeout(
        fetchImpl,
        endpoint,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': apiKey,
          },
          body: JSON.stringify(
            buildGeminiBody({ systemPrompt, userPrompt, jsonMode, temperature, minimal })
          ),
        },
        remainingMs
      );

      if (!response?.ok) {
        const status = response?.status ?? 'error';
        // Retry once without optional settings (temperature / responseMimeType) if the model rejected them.
        if (!minimal && status === 400 && deadline - clockFn() >= MIN_RETRY_TIME_MS) {
          return callGemini({
            feature,
            apiKey,
            model,
            systemPrompt,
            userPrompt,
            jsonMode,
            temperature,
            deadline,
            secrets,
            minimal: true,
          });
        }
        const apiMsg = response ? await readErrorMessage(response, secrets) : '';
        const reason = `http_${status}`;
        logFailure(feature, 'gemini', apiMsg ? `${reason}: ${apiMsg}` : reason, secrets);
        return { ok: false, text: null, provider: null, reason };
      }

      const data = await response.json();
      const { text, truncated } = extractGeminiText(data);
      if (truncated) {
        logFailure(feature, 'gemini', 'truncated_output', secrets);
        return { ok: false, text: null, provider: null, reason: 'truncated' };
      }
      if (!text) {
        logFailure(feature, 'gemini', 'empty_response', secrets);
        return { ok: false, text: null, provider: null, reason: 'empty_response' };
      }

      return { ok: true, text, provider: 'gemini' };
    } catch (err) {
      const reason = err?.timedOut ? 'timeout' : 'network_error';
      logFailure(feature, 'gemini', reason, secrets);
      return { ok: false, text: null, provider: null, reason };
    }
  }

  function buildGroqBody({ model, systemPrompt, userPrompt, jsonMode, temperature, minimal }) {
    const messages = [];
    if (systemPrompt) {
      messages.push({ role: 'system', content: systemPrompt });
    }
    messages.push({ role: 'user', content: userPrompt });

    const body = {
      model,
      max_completion_tokens: MAX_OUTPUT_TOKENS,
      messages,
    };
    if (!minimal) {
      body.temperature = temperature;
      if (jsonMode) {
        body.response_format = { type: 'json_object' };
      }
    }
    return body;
  }

  async function callGroq({
    feature,
    apiKey,
    model,
    systemPrompt,
    userPrompt,
    jsonMode,
    temperature,
    deadline,
    secrets,
    minimal = false,
  }) {
    const remainingMs = deadline - clockFn();
    if (remainingMs <= 0) {
      return { ok: false, text: null, provider: null, reason: 'timeout' };
    }

    try {
      const { response } = await fetchWithHardTimeout(
        fetchImpl,
        GROQ_ENDPOINT,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify(
            buildGroqBody({ model, systemPrompt, userPrompt, jsonMode, temperature, minimal })
          ),
        },
        remainingMs
      );

      if (!response?.ok) {
        const status = response?.status ?? 'error';
        // Retry once without optional settings (temperature / response_format) if the model rejected them.
        if (!minimal && (status === 400 || status === 422) && deadline - clockFn() >= MIN_RETRY_TIME_MS) {
          return callGroq({
            feature,
            apiKey,
            model,
            systemPrompt,
            userPrompt,
            jsonMode,
            temperature,
            deadline,
            secrets,
            minimal: true,
          });
        }
        const apiMsg = response ? await readErrorMessage(response, secrets) : '';
        const reason = `http_${status}`;
        logFailure(feature, 'groq', apiMsg ? `${reason}: ${apiMsg}` : reason, secrets);
        return { ok: false, text: null, provider: null, reason };
      }

      const data = await response.json();
      const { text, truncated } = extractGroqText(data);
      if (truncated) {
        logFailure(feature, 'groq', 'truncated_output', secrets);
        return { ok: false, text: null, provider: null, reason: 'truncated' };
      }
      if (!text) {
        logFailure(feature, 'groq', 'empty_response', secrets);
        return { ok: false, text: null, provider: null, reason: 'empty_response' };
      }

      return { ok: true, text, provider: 'groq' };
    } catch (err) {
      const reason = err?.timedOut ? 'timeout' : 'network_error';
      logFailure(feature, 'groq', reason, secrets);
      return { ok: false, text: null, provider: null, reason };
    }
  }

  async function callAI({
    feature,
    systemPrompt = '',
    userPrompt = '',
    timeoutMs = 4000,
    jsonMode = true,
    temperature = 0.2,
  } = {}) {
    try {
      if (!AI_FEATURES.includes(feature)) {
        return { ok: false, text: null, provider: null, reason: 'invalid_feature' };
      }

      const aiEnabled = String(env.AI_ENABLED ?? 'true').trim().toLowerCase();
      const geminiKey = String(env.GEMINI_API_KEY ?? '').trim();
      const groqKey = String(env.GROQ_API_KEY ?? '').trim();
      const geminiModel = String(env.GEMINI_MODEL ?? '').trim() || DEFAULT_GEMINI_MODEL;
      const groqModel = String(env.GROQ_MODEL ?? '').trim() || DEFAULT_GROQ_MODEL;
      const secrets = [geminiKey, groqKey].filter(Boolean);

      if (aiEnabled === 'false' || (!geminiKey && !groqKey)) {
        return { ok: false, text: null, provider: null, reason: 'disabled' };
      }

      syncBudgetDay();
      if (counts[feature] >= limits[feature]) {
        return { ok: false, text: null, provider: null, reason: 'budget_exhausted' };
      }

      // Reserve budget before the network call so repeated failures cannot bypass the cap.
      counts[feature] += 1;

      if (typeof fetchImpl !== 'function') {
        return { ok: false, text: null, provider: null, reason: 'no_fetch' };
      }

      const safeTimeoutMs = Math.max(1, Number(timeoutMs) || 4000);
      const deadline = clockFn() + safeTimeoutMs;
      let lastReason = 'provider_failed';

      const primaryPref = String(env.AI_PRIMARY_PROVIDER ?? 'gemini').trim().toLowerCase();
      const orderedProviders =
        primaryPref === 'groq' ? ['groq', 'gemini'] : ['gemini', 'groq'];
      const activeProviders = orderedProviders.filter((p) =>
        p === 'gemini' ? Boolean(geminiKey) : Boolean(groqKey)
      );

      for (let i = 0; i < activeProviders.length; i += 1) {
        const provider = activeProviders[i];
        const hasBackup = i < activeProviders.length - 1;
        const remaining = deadline - clockFn();

        if (i > 0 && remaining < MIN_FALLBACK_TIME_MS) {
          logFailure(
            feature,
            provider,
            `fallback_skipped (remaining=${Math.max(0, remaining)}ms)`,
            secrets,
            { fallbackSkipped: true, remainingMs: Math.max(0, remaining) }
          );
          break;
        }

        // Cap primary provider's share so a slow/503 primary never starves the backup provider.
        const providerDeadline = hasBackup
          ? Math.min(
              deadline,
              clockFn() + Math.max(800, Math.floor(safeTimeoutMs * 0.5))
            )
          : deadline;

        const t0 = clockFn();
        const result =
          provider === 'gemini'
            ? await callGemini({
                feature,
                apiKey: geminiKey,
                model: geminiModel,
                systemPrompt,
                userPrompt,
                jsonMode,
                temperature,
                deadline: providerDeadline,
                secrets,
              })
            : await callGroq({
                feature,
                apiKey: groqKey,
                model: groqModel,
                systemPrompt,
                userPrompt,
                jsonMode,
                temperature,
                deadline: providerDeadline,
                secrets,
              });

        if (result.ok) {
          return result;
        }
        const durationMs = Math.max(0, clockFn() - t0);
        onDiagnostic?.({ feature, provider, detail: `failed:${result.reason}`, durationMs });
        lastReason = result.reason;
      }

      return { ok: false, text: null, provider: null, reason: lastReason };
    } catch {
      return { ok: false, text: null, provider: null, reason: 'unexpected_error' };
    }
  }

  function getBudgetStatus() {
    syncBudgetDay();
    const features = {};
    for (const feature of AI_FEATURES) {
      features[feature] = {
        used: counts[feature],
        limit: limits[feature],
        remaining: Math.max(0, limits[feature] - counts[feature]),
      };
    }
    return { date: budgetDay, features };
  }

  return { callAI, getBudgetStatus };
}

const defaultGateway = createAiGateway();

export const callAI = defaultGateway.callAI;
export const getBudgetStatus = defaultGateway.getBudgetStatus;

export default defaultGateway;
