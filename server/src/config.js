import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootEnvPath = path.resolve(__dirname, '../../.env');

// Load .env from the project root first, then fall back to server/.env if present.
// Existing environment variables (e.g. from Docker or shell) are never overwritten.
dotenv.config({ path: rootEnvPath });
dotenv.config();

export function loadConfig(env = process.env) {
  const missing = [];

  if (!env.MONGODB_URI || !env.MONGODB_URI.trim()) {
    missing.push('MONGODB_URI');
  }
  if (!env.JWT_SECRET || !env.JWT_SECRET.trim()) {
    missing.push('JWT_SECRET');
  }

  if (missing.length > 0) {
    throw new Error(
      `Missing required environment variable(s): ${missing.join(', ')}. ` +
        'Copy .env.example to .env and fill them in.'
    );
  }

  const parsedPort = Number(env.PORT ?? 3000);
  if (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65535) {
    throw new Error(`Invalid PORT value: "${env.PORT}". Use a number between 1 and 65535.`);
  }

  return {
    port: parsedPort,
    mongodbUri: env.MONGODB_URI.trim(),
    jwtSecret: env.JWT_SECRET.trim(),
    adminEmail: env.ADMIN_EMAIL?.trim() || '',
    adminPassword: env.ADMIN_PASSWORD || '',
  };
}
