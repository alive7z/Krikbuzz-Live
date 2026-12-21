import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import request from 'supertest';
import app, { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { errorHandler } from '../src/middleware/errors.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const serverDir = path.resolve(__dirname, '..');

describe('GET /api/health', () => {
  it('returns exactly {"status":"ok"} with status 200', async () => {
    const res = await request(app).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok' });
    expect(res.text).toBe('{"status":"ok"}');
  });
});

describe('Error handling', () => {
  it('returns 404 {"error":"Not found"} for unknown routes', async () => {
    const res = await request(app).get('/api/does-not-exist');
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: 'Not found' });
    expect('stack' in res.body).toBe(false);
  });

  it('returns 400 {"error":"Invalid JSON"} for malformed JSON body', async () => {
    const res = await request(app)
      .post('/api/health')
      .set('Content-Type', 'application/json')
      .send('{bad json');
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: 'Invalid JSON' });
    expect('stack' in res.body).toBe(false);
  });

  it('returns 413 JSON for oversized request bodies over 16kb without a stack trace', async () => {
    const bigPayload = { data: 'a'.repeat(17 * 1024) };
    const res = await request(app)
      .post('/api/auth/login')
      .set('Content-Type', 'application/json')
      .send(bigPayload);
    expect(res.status).toBe(413);
    expect(res.body).toEqual({ error: 'Request body too large' });
    expect('stack' in res.body).toBe(false);
  });

  it('hides x-powered-by and sets helmet security headers', async () => {
    const res = await request(app).get('/api/health');
    expect(res.headers['x-powered-by']).toBeUndefined();
    expect(res.headers['x-content-type-options']).toBe('nosniff');
  });

  it('returns 500 {"error":"Internal server error"} without leaking a stack trace', async () => {
    const testApp = express();
    testApp.get('/boom', () => {
      throw new Error('sensitive db connection string');
    });
    testApp.use(errorHandler);

    const res = await request(testApp).get('/boom');
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: 'Internal server error' });
    expect(res.text.includes('sensitive db connection string')).toBe(false);
    expect(res.text.includes('stack')).toBe(false);
  });

  it('returns status and {"error":"message"} for 4xx errors without a stack trace', async () => {
    const testApp = express();
    testApp.get('/bad', () => {
      const err = new Error('Bad input');
      err.status = 422;
      throw err;
    });
    testApp.use(errorHandler);

    const res = await request(testApp).get('/bad');
    expect(res.status).toBe(422);
    expect(res.body).toEqual({ error: 'Bad input' });
    expect('stack' in res.body).toBe(false);
  });

  it('serves index.html for SPA routes while keeping unknown /api/* routes 404 JSON', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-dist-'));
    try {
      fs.writeFileSync(
        path.join(tmpDir, 'index.html'),
        '<!doctype html><html><body>Krikbuzz Live SPA</body></html>',
        'utf8'
      );
      const spaApp = createApp({ clientDistPath: tmpDir });

      const api404 = await request(spaApp).get('/api/nope');
      expect(api404.status).toBe(404);
      expect(api404.body).toEqual({ error: 'Not found' });

      const wsHttp404 = await request(spaApp).get('/ws');
      expect(wsHttp404.status).toBe(404);

      const page = await request(spaApp).get('/some-page');
      expect(page.status).toBe(200);
      expect(page.headers['content-type']).toMatch(/text\/html/);
      expect(page.text).toContain('Krikbuzz Live SPA');

      const root = await request(spaApp).get('/');
      expect(root.status).toBe(200);
      expect(root.text).toContain('Krikbuzz Live SPA');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('Config validation', () => {
  it('throws a clear error when MONGODB_URI is missing', () => {
    expect(() => loadConfig({ JWT_SECRET: 'secret' })).toThrow(
      /Missing required environment variable\(s\): MONGODB_URI/
    );
  });

  it('throws a clear error when JWT_SECRET is missing', () => {
    expect(() =>
      loadConfig({ MONGODB_URI: 'mongodb://127.0.0.1:27017/test' })
    ).toThrow(/Missing required environment variable\(s\): JWT_SECRET/);
  });

  it('loads all expected environment variables', () => {
    const cfg = loadConfig({
      PORT: '4000',
      MONGODB_URI: 'mongodb://127.0.0.1:27017/test',
      JWT_SECRET: 'test-secret',
      ADMIN_EMAIL: 'admin@example.com',
      ADMIN_PASSWORD: 'test-password',
    });
    expect(cfg).toEqual({
      port: 4000,
      mongodbUri: 'mongodb://127.0.0.1:27017/test',
      jwtSecret: 'test-secret',
      adminEmail: 'admin@example.com',
      adminPassword: 'test-password',
    });
  });

  it('exits with code 1 and clear message if server starts without required env vars', () => {
    const result = spawnSync(process.execPath, ['src/index.js'], {
      cwd: serverDir,
      env: { ...process.env, MONGODB_URI: '', JWT_SECRET: '' },
      encoding: 'utf8',
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(
      /Missing required environment variable\(s\): MONGODB_URI, JWT_SECRET/
    );
  });

  it('exits cleanly in check:ai when GEMINI_API_KEY is missing', () => {
    const result = spawnSync(process.execPath, ['src/scripts/checkAi.js'], {
      cwd: serverDir,
      env: { ...process.env, GEMINI_API_KEY: '' },
      encoding: 'utf8',
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/Missing GEMINI_API_KEY/);
  });
});
