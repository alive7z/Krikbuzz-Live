import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';

describe('CORS middleware (split Vercel -> Render deployments)', () => {
  const ALLOWED = 'https://krikbuzz-live.vercel.app';
  const app = createApp({
    jwtSecret: 'test-cors-jwt-secret-key-at-least-32-chars!',
    clientOrigin: `${ALLOWED}/, http://localhost:5173/`,
  });

  it('allows exact configured origin (ignoring trailing slash) on GET and exposes Retry-After', async () => {
    const res = await request(app).get('/api/health').set('Origin', ALLOWED);
    expect(res.status).toBe(200);
    expect(res.headers['access-control-allow-origin']).toBe(ALLOWED);
    expect(res.headers['vary']).toContain('Origin');
    expect(res.headers['access-control-expose-headers']).toContain('Retry-After');
  });

  it('handles OPTIONS preflight with 204 allowing Authorization and Content-Type', async () => {
    const res = await request(app)
      .options('/api/matches/demo/chat')
      .set('Origin', ALLOWED)
      .set('Access-Control-Request-Method', 'POST')
      .set('Access-Control-Request-Headers', 'Authorization, Content-Type');
    expect(res.status).toBe(204);
    expect(res.headers['access-control-allow-origin']).toBe(ALLOWED);
    expect(res.headers['access-control-allow-headers']).toContain('Authorization');
    expect(res.headers['access-control-allow-headers']).toContain('Content-Type');
    expect(res.headers['access-control-allow-methods']).toContain('DELETE');
  });

  it('supports multiple comma-separated origins (e.g. localhost dev)', async () => {
    const res = await request(app).get('/api/health').set('Origin', 'http://localhost:5173');
    expect(res.status).toBe(200);
    expect(res.headers['access-control-allow-origin']).toBe('http://localhost:5173');
  });

  it('rejects unconfigured foreign origins cleanly on preflight and omits allow header on GET', async () => {
    const evil = 'https://krikbuzz-live.vercel.app.evil.com';
    const pre = await request(app)
      .options('/api/auth/login')
      .set('Origin', evil)
      .set('Access-Control-Request-Method', 'POST');
    expect(pre.status).toBe(403);
    expect(pre.headers['access-control-allow-origin']).toBeUndefined();

    const getRes = await request(app).get('/api/health').set('Origin', evil);
    expect(getRes.status).toBe(200);
    expect(getRes.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('does not add CORS headers when CLIENT_ORIGIN is unset', async () => {
    const localApp = createApp({
      jwtSecret: 'test-cors-jwt-secret-key-at-least-32-chars!',
      clientOrigin: '',
    });
    const res = await request(localApp).get('/api/health').set('Origin', ALLOWED);
    expect(res.status).toBe(200);
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
  });
});
