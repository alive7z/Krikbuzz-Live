import { describe, expect, it } from 'vitest';
import { apiUrl, resolveApiBase, resolveWsBase, wsUrl } from '../../client/src/config.js';

describe('client/src/config.js (API & WS URL resolution)', () => {
  it('stays same-origin when VITE_API_URL and VITE_WS_URL are unset', () => {
    expect(resolveApiBase({})).toBe('');
    expect(apiUrl('/api/matches', {})).toBe('/api/matches');
    expect(apiUrl('api/health', {})).toBe('/api/health');

    const httpWin = { location: { protocol: 'http:', host: 'localhost:5173' } };
    const httpsWin = { location: { protocol: 'https:', host: 'example.onrender.com' } };
    expect(resolveWsBase({}, httpWin)).toBe('ws://localhost:5173');
    expect(wsUrl('/ws?matchId=demo&since=0', {}, httpWin)).toBe('ws://localhost:5173/ws?matchId=demo&since=0');
    expect(resolveWsBase({}, httpsWin)).toBe('wss://example.onrender.com');
  });

  it('uses explicit VITE_API_URL and trims trailing slashes', () => {
    const env = { VITE_API_URL: 'https://krikbuzz-live-1-k11t.onrender.com///' };
    expect(resolveApiBase(env)).toBe('https://krikbuzz-live-1-k11t.onrender.com');
    expect(apiUrl('/api/matches', env)).toBe('https://krikbuzz-live-1-k11t.onrender.com/api/matches');
    expect(apiUrl('/api/tts', env)).toBe('https://krikbuzz-live-1-k11t.onrender.com/api/tts');
  });

  it('derives wss:// or ws:// from VITE_API_URL when VITE_WS_URL is unset', () => {
    expect(resolveWsBase({ VITE_API_URL: 'https://krikbuzz-live-1-k11t.onrender.com/' })).toBe(
      'wss://krikbuzz-live-1-k11t.onrender.com'
    );
    expect(resolveWsBase({ VITE_API_URL: 'http://localhost:3000/' })).toBe('ws://localhost:3000');
  });

  it('prefers explicit VITE_WS_URL and trims trailing slashes', () => {
    const env = {
      VITE_API_URL: 'https://api.example.com/',
      VITE_WS_URL: 'wss://ws.example.com///',
    };
    expect(wsUrl('/ws?matchId=demo', env)).toBe('wss://ws.example.com/ws?matchId=demo');
  });
});
