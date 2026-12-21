import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import request from 'supertest';
import express from 'express';
import app from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { errorHandler } from '../src/middleware/errors.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const serverDir = path.resolve(__dirname, '..');

describe('GET /api/health', () => {
  it('returns exactly {"status":"ok"} with status 200', async () => {
    const res = await request(app).get('/api/health');
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { status: 'ok' });
    assert.equal(res.text, '{"status":"ok"}');
  });
});

describe('Error handling', () => {
  it('returns 404 {"error":"Not found"} for unknown routes', async () => {
    const res = await request(app).get('/api/does-not-exist');
    assert.equal(res.status, 404);
    assert.deepEqual(res.body, { error: 'Not found' });
    assert.equal('stack' in res.body, false);
  });

  it('returns 400 {"error":"Invalid JSON"} for malformed JSON body', async () => {
    const res = await request(app)
      .post('/api/health')
      .set('Content-Type', 'application/json')
      .send('{bad json');
    assert.equal(res.status, 400);
    assert.deepEqual(res.body, { error: 'Invalid JSON' });
    assert.equal('stack' in res.body, false);
  });

  it('returns 500 {"error":"Internal server error"} without leaking a stack trace', async () => {
    const testApp = express();
    testApp.get('/boom', () => {
      throw new Error('sensitive db connection string');
    });
    testApp.use(errorHandler);

    const res = await request(testApp).get('/boom');
    assert.equal(res.status, 500);
    assert.deepEqual(res.body, { error: 'Internal server error' });
    assert.equal(res.text.includes('sensitive db connection string'), false);
    assert.equal(res.text.includes('stack'), false);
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
    assert.equal(res.status, 422);
    assert.deepEqual(res.body, { error: 'Bad input' });
    assert.equal('stack' in res.body, false);
  });
});

describe('Config validation', () => {
  it('throws a clear error when MONGODB_URI is missing', () => {
    assert.throws(
      () => loadConfig({ JWT_SECRET: 'secret' }),
      /Missing required environment variable\(s\): MONGODB_URI/
    );
  });

  it('throws a clear error when JWT_SECRET is missing', () => {
    assert.throws(
      () => loadConfig({ MONGODB_URI: 'mongodb://127.0.0.1:27017/test' }),
      /Missing required environment variable\(s\): JWT_SECRET/
    );
  });

  it('loads all expected environment variables', () => {
    const cfg = loadConfig({
      PORT: '4000',
      MONGODB_URI: 'mongodb://127.0.0.1:27017/test',
      JWT_SECRET: 'test-secret',
      ADMIN_EMAIL: 'admin@example.com',
      ADMIN_PASSWORD: 'test-password',
    });
    assert.deepEqual(cfg, {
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
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Missing required environment variable\(s\): MONGODB_URI, JWT_SECRET/);
  });
});
