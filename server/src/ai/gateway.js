// Centralized AI gateway for all LLM calls in Krikbuzz Live.
// Enforces provider headers (never query-string keys), shared timeouts,
// automatic Gemini -> Groq fallback, and per-feature UTC-day budgets.

export const AI_FEATURES = Object.freeze([
  'moderation',
  'commentary',
  'ask',
  'summary',
]);

const DEFAULT_GEMINI_MODEL = 'gemini-2.5-flash-lite';
const DEFAULT_GROQ_MODEL = 'llama-3.1-8b-instant';
const GROQ_ENDPOINT = 'https://api.groq.com/openai/v1/chat/completions';
const MIN_FALLBACK_TIME_MS = 600;

const DEFAULT_BUDGETS = Object.freeze({
  moderation: 200,
  commentary: 200,
  ask: 150,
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
  const parts = data?.candidates?.[0]?.content?.parts;
  if (!Array.isArray(parts)) return '';
  return parts
    .map((part) => (typeof part?.text === 'string' ? part.text : ''))
    .join('')
    .trim();
}

function extractGroqText(data) {
  const content = data?.choices?.[0]?.message?.content;
  return typeof content === 'string' ? content.trim() : '';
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
  return cleaned.replace(/https?:\/\/\S+/gi, '[URL]');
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

  function logFailure(feature, provider, reason, secrets) {
    if (!logger || typeof logger.warn !== 'function') return;
    logger.warn(`[ai] ${feature} ${provider} failed: ${sanitizeDetail(reason, secrets)}`);
  }

  async function callGemini({
    feature,
    apiKey,
    model,
    systemPrompt,
    userPrompt,
    jsonMode,
    temperature,
    remainingMs,
    secrets,
  }) {
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      model
    )}:generateContent`;

    const body = {
      contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
      generationConfig: {
        temperature,
        ...(jsonMode ? { responseMimeType: 'application/json' } : {}),
      },
      ...(systemPrompt
        ? { systemInstruction: { parts: [{ text: systemPrompt }] } }
        : {}),
    };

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
          body: JSON.stringify(body),
        },
        remainingMs
      );

      if (!response?.ok) {
        const reason = `http_${response?.status ?? 'error'}`;
        logFailure(feature, 'gemini', reason, secrets);
        return { ok: false, text: null, provider: null, reason };
      }

      const data = await response.json();
      const text = extractGeminiText(data);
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

  async function callGroq({
    feature,
    apiKey,
    model,
    systemPrompt,
    userPrompt,
    jsonMode,
    temperature,
    remainingMs,
    secrets,
  }) {
    const messages = [];
    if (systemPrompt) {
      messages.push({ role: 'system', content: systemPrompt });
    }
    messages.push({ role: 'user', content: userPrompt });

    const body = {
      model,
      temperature,
      ...(jsonMode ? { response_format: { type: 'json_object' } } : {}),
      messages,
    };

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
          body: JSON.stringify(body),
        },
        remainingMs
      );

      if (!response?.ok) {
        const reason = `http_${response?.status ?? 'error'}`;
        logFailure(feature, 'groq', reason, secrets);
        return { ok: false, text: null, provider: null, reason };
      }

      const data = await response.json();
      const text = extractGroqText(data);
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

      if (geminiKey) {
        const remainingForGemini = deadline - clockFn();
        if (remainingForGemini <= 0) {
          return { ok: false, text: null, provider: null, reason: 'timeout' };
        }
        const geminiResult = await callGemini({
          feature,
          apiKey: geminiKey,
          model: geminiModel,
          systemPrompt,
          userPrompt,
          jsonMode,
          temperature,
          remainingMs: remainingForGemini,
          secrets,
        });
        if (geminiResult.ok) {
          return geminiResult;
        }
        lastReason = geminiResult.reason;
      }

      if (groqKey) {
        const remainingForGroq = deadline - clockFn();
        if (remainingForGroq >= MIN_FALLBACK_TIME_MS || !geminiKey) {
          if (remainingForGroq <= 0) {
            return { ok: false, text: null, provider: null, reason: 'timeout' };
          }
          const groqResult = await callGroq({
            feature,
            apiKey: groqKey,
            model: groqModel,
            systemPrompt,
            userPrompt,
            jsonMode,
            temperature,
            remainingMs: remainingForGroq,
            secrets,
          });
          if (groqResult.ok) {
            return groqResult;
          }
          lastReason = groqResult.reason;
        }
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
