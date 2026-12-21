import { describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';

function makeApiSuccess(data) {
  return {
    ok: true,
    status: 200,
    json: async () => ({
      status: 'success',
      data,
    }),
  };
}

describe('GET /api/live-scores (CricketData.org proxy)', () => {
  it('returns empty state with 0 upstream calls when CRICKETDATA_API_KEY is missing', async () => {
    const fetchImpl = vi.fn();
    const app = createApp({
      jwtSecret: 'test-secret',
      liveScoresOptions: {
        env: { CRICKETDATA_API_KEY: '', LIVE_CACHE_SECONDS: '900' },
        fetchImpl,
      },
    });

    const res = await request(app).get('/api/live-scores');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ matches: [], updatedAt: null, stale: false });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('parses currentMatches, caches for LIVE_CACHE_SECONDS, and deduplicates concurrent requests', async () => {
    let now = Date.parse('2026-12-21T12:00:00.000Z');
    const fetchImpl = vi.fn(async () =>
      makeApiSuccess([
        {
          id: 'ended-1',
          name: 'SA vs PAK, 2nd ODI',
          matchType: 'odi',
          status: 'South Africa won by 20 runs',
          teams: ['South Africa', 'Pakistan'],
          score: [{ r: 280, w: 7, o: 50, inning: 'SA Inning 1' }],
          matchStarted: true,
          matchEnded: true,
        },
        {
          id: 'upcoming-1',
          name: 'ENG vs WI, 1st T20I',
          matchType: 't20',
          status: 'Match starts at 14:00 GMT',
          teams: ['England', 'West Indies'],
          score: [],
          matchStarted: false,
          matchEnded: false,
        },
        {
          id: 'real-1',
          name: 'India vs Australia, 1st T20I',
          matchType: 't20',
          venue: 'Wankhede Stadium, Mumbai',
          dateTimeGMT: '2026-12-21T13:30:00',
          status: 'India need 12 runs',
          teams: ['India', 'Australia'],
          teamInfo: [
            { name: 'India', shortname: 'IND' },
            { name: 'Australia', shortname: 'AUS' },
          ],
          score: [
            { r: 165, w: 6, o: 20, inning: 'Australia Inning 1' },
            { r: 154, w: 4, o: 18.2, inning: 'India Inning 1' },
          ],
          matchStarted: true,
          matchEnded: false,
        },
      ])
    );

    const app = createApp({
      jwtSecret: 'test-secret',
      liveScoresOptions: {
        env: { CRICKETDATA_API_KEY: 'secret-cric-key-123', LIVE_CACHE_SECONDS: '900' },
        fetchImpl,
        clockFn: () => now,
        logger: { warn: vi.fn() },
      },
    });

    // Two simultaneous requests share one upstream fetch
    const [r1, r2] = await Promise.all([
      request(app).get('/api/live-scores'),
      request(app).get('/api/live-scores'),
    ]);
    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(r1.body.stale).toBe(false);
    expect(r1.body.updatedAt).toBe('2026-12-21T12:00:00.000Z');
    // Live matches come first, then upcoming, then ended
    expect(r1.body.matches.map((m) => m.id)).toEqual(['real-1', 'upcoming-1', 'ended-1']);
    expect(r1.body.matches[0]).toEqual({
      id: 'real-1',
      name: 'India vs Australia, 1st T20I',
      matchType: 't20',
      venue: 'Wankhede Stadium, Mumbai',
      dateTimeGMT: '2026-12-21T13:30:00',
      teams: ['India', 'Australia'],
      shortNames: ['IND', 'AUS'],
      score: [
        { inning: 'Australia Inning 1', runs: 165, wickets: 6, overs: '20' },
        { inning: 'India Inning 1', runs: 154, wickets: 4, overs: '18.2' },
      ],
      status: 'India need 12 runs',
      matchStarted: true,
      matchEnded: false,
    });

    // Inside cache window -> still 1 fetch
    now += 60_000;
    const r3 = await request(app).get('/api/live-scores');
    expect(r3.status).toBe(200);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('serves last good cached result on upstream failure or timeout and never logs key or URL', async () => {
    let now = Date.parse('2026-12-21T12:00:00.000Z');
    const secret = 'ultra-secret-cric-key-999';
    const warn = vi.fn();
    let shouldFail = false;

    const fetchImpl = vi.fn(async (_url, init) => {
      if (!shouldFail) {
        return makeApiSuccess([
          {
            id: 'real-2',
            name: 'England vs NZ',
            matchType: 'odi',
            status: 'Live',
            teams: ['England', 'New Zealand'],
            score: [],
            matchStarted: true,
            matchEnded: false,
          },
        ]);
      }
      // Simulate hanging request past timeoutMs
      return new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          const err = new Error(`Failed for https://api.cricapi.com/v1/currentMatches?apikey=${secret}`);
          err.name = 'AbortError';
          reject(err);
        });
      });
    });

    const app = createApp({
      jwtSecret: 'test-secret',
      liveScoresOptions: {
        env: { CRICKETDATA_API_KEY: secret, LIVE_CACHE_SECONDS: '10' },
        fetchImpl,
        clockFn: () => now,
        timeoutMs: 80,
        logger: { warn },
      },
    });

    const okRes = await request(app).get('/api/live-scores');
    expect(okRes.status).toBe(200);
    expect(okRes.body.matches).toHaveLength(1);
    expect(okRes.body.stale).toBe(false);

    // Expire cache and fail upstream -> must serve last good result marked stale
    shouldFail = true;
    now += 15_000;
    const staleRes = await request(app).get('/api/live-scores');
    expect(staleRes.status).toBe(200);
    expect(staleRes.body.matches).toEqual(okRes.body.matches);
    expect(staleRes.body.updatedAt).toBe(okRes.body.updatedAt);
    expect(staleRes.body.stale).toBe(true);

    expect(warn).toHaveBeenCalled();
    const logged = warn.mock.calls.flat().join(' ');
    expect(logged).not.toContain(secret);
    expect(logged).not.toContain('https://');
  });
});
