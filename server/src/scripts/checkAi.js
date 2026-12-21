import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootEnvPath = path.resolve(__dirname, '../../../.env');

dotenv.config({ path: rootEnvPath });
dotenv.config();

const DEFAULT_MODEL = 'gemini-2.5-flash-lite';
const TIMEOUT_MS = 10_000;

function redact(text, secret) {
  if (!text) return '';
  return secret ? String(text).replaceAll(secret, '[REDACTED]') : String(text);
}

async function checkAi() {
  const apiKey = process.env.GEMINI_API_KEY?.trim() || '';
  const model = process.env.GEMINI_MODEL?.trim() || DEFAULT_MODEL;

  if (!apiKey) {
    console.error('Missing GEMINI_API_KEY. Set it in .env before running check:ai.');
    process.exit(1);
  }

  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    model
  )}:generateContent`;

  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      body: JSON.stringify({
        contents: [{ parts: [{ text: 'Reply with the single word: ok' }] }],
        generationConfig: { maxOutputTokens: 8 },
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });

    if (!res.ok) {
      let message = `HTTP ${res.status}`;
      try {
        const data = await res.json();
        if (data?.error?.message) {
          message = `HTTP ${res.status}: ${data.error.message}`;
        }
      } catch {
        // Keep HTTP status fallback if response body is not JSON.
      }
      console.error(`AI check failed: ${redact(message, apiKey)}`);
      process.exit(1);
    }

    console.log('ok');
  } catch (err) {
    console.error(`AI check failed: ${redact(err?.message || 'Unknown error', apiKey)}`);
    process.exit(1);
  }
}

checkAi();
