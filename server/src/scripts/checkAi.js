// Quick CLI check to test configured AI providers (Gemini / Groq).
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import {
  DEFAULT_GEMINI_MODEL,
  DEFAULT_GROQ_MODEL,
  createAiGateway,
} from '../ai/gateway.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootEnvPath = path.resolve(__dirname, '../../../.env');

dotenv.config({ path: rootEnvPath });
dotenv.config();

async function testProvider({ name, envOverrides, model }) {
  let lastDetail = '';
  const gateway = createAiGateway({
    env: {
      AI_ENABLED: 'true',
      GEMINI_API_KEY: '',
      GROQ_API_KEY: '',
      ...envOverrides,
    },
    logger: { warn: () => {} },
    onDiagnostic: ({ detail }) => {
      if (detail) lastDetail = detail;
    },
  });

  const result = await gateway.callAI({
    feature: 'ask',
    systemPrompt: 'Reply concisely with the single word ok.',
    userPrompt: 'Reply with the single word: ok',
    jsonMode: false,
    temperature: 0,
    timeoutMs: 10_000,
  });

  if (result.ok) {
    console.log(`${name} (${model}): ok`);
    return true;
  }

  console.error(`${name} (${model}): ${lastDetail || result.reason}`);
  return false;
}

async function checkAi() {
  const geminiKey = process.env.GEMINI_API_KEY?.trim() || '';
  const groqKey = process.env.GROQ_API_KEY?.trim() || '';
  const geminiModel = process.env.GEMINI_MODEL?.trim() || DEFAULT_GEMINI_MODEL;
  const groqModel = process.env.GROQ_MODEL?.trim() || DEFAULT_GROQ_MODEL;

  let allOk = true;

  if (!geminiKey) {
    console.error('Missing GEMINI_API_KEY. Set it in .env before running check:ai.');
    allOk = false;
  } else {
    const ok = await testProvider({
      name: 'gemini',
      model: geminiModel,
      envOverrides: {
        GEMINI_API_KEY: geminiKey,
        GEMINI_MODEL: geminiModel,
      },
    });
    if (!ok) allOk = false;
  }

  if (!groqKey) {
    console.log(`groq (${groqModel}): skipped (missing GROQ_API_KEY)`);
  } else {
    const ok = await testProvider({
      name: 'groq',
      model: groqModel,
      envOverrides: {
        GROQ_API_KEY: groqKey,
        GROQ_MODEL: groqModel,
      },
    });
    if (!ok) allOk = false;
  }

  if (!allOk) {
    process.exit(1);
  }
}

checkAi();
