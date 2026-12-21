import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';
import {
  createCricketDataSync,
  EXTERNAL_CACHE_ID,
  normalizeCricketDataMatch,
  pickFeaturedMatch,
} from '../src/live/cricketDataSync.js';
import { Ball } from '../src/models/Ball.js';
import { ExternalCache } from '../src/models/ExternalCache.js';
import { Match } from '../src/models/Match.js';
import { startInMemoryMongo, stopInMemoryMongo } from './helpers/mongo.js';

function makeApiResponse(data, info = { hitsToday: 10, hitsLimit: 100 }, apiKey = 'secret-key-xyz') {
  return {
    ok: true,
    status: 200,
    json: async () => ({
      apikey: apiKey, // CricketData echoes apikey in JSON body
      status: 'success',
      info,
      data,
    }),
  };
}

describe('Real CricketData sync (mocked, zero live quota spent)', () => {
  beforeAll(async () => {
    await startInMemoryMongo();
  });

  afterAll(async () => {
    await stopInMemoryMongo();
  });

  beforeEach(async () => {
    await Promise.all([
      Match.deleteMany({}),
      Ball.deleteMany({}),
      ExternalCache.deleteMany({}),
    ]);
  });

  it('matches teamInfo shortnames by name even when teamInfo order is reversed', () => {
    const m = normalizeCricketDataMatch({
      id: 'm-1',
      name: 'Thailand vs Philippines, Final',
      matchType: 't20',
      teams: ['Thailand', 'Philippines'],
      teamInfo: [
        { name: 'Philippines', shortname: 'PHL' },
        { name: 'Thailand', shortname: 'THAI' },
      ],
      score: [
        { r: 152, w: 7, o: 20, inning: 'Thailand Inning 1' },
        { r: 132, w: 8, o: 20, inning: 'Philippines Inning 1' },
      ],
      status: 'Thailand won by 20 runs',
      matchStarted: true,
      matchEnded: true,
    });

    expect(m.shortNames).toEqual(['THAI', 'PHL']);
    expect(m.score[0]).toEqual({
      inning: 'Thailand Inning 1',
      runs: 152,
      wickets: 7,
      overs: '20',
    });
  });

  it('pickFeaturedMatch prefers live first, then most recent ended, then upcoming', () => {
    const endedOld = normalizeCricketDataMatch({
      id: 'ended-old',
      teams: ['A', 'B'],
      dateTimeGMT: '2026-12-20T06:00:00',
      score: [{ r: 100, w: 5, o: 20 }],
      matchStarted: true,
      matchEnded: true,
    });
    const endedNew = normalizeCricketDataMatch({
      id: 'ended-new',
      teams: ['C', 'D'],
      dateTimeGMT: '2026-12-21T06:00:00',
      score: [{ r: 150, w: 6, o: 20 }],
      matchStarted: true,
      matchEnded: true,
    });
    const upcoming = normalizeCricketDataMatch({
      id: 'up-1',
      teams: ['E', 'F'],
      dateTimeGMT: '2026-12-22T06:00:00',
      score: [],
      matchStarted: false,
      matchEnded: false,
    });
    const live = normalizeCricketDataMatch({
      id: 'live-1',
      teams: ['G', 'H'],
      dateTimeGMT: '2026-12-21T10:00:00',
      score: [{ r: 44, w: 1, o: 5.2 }],
      matchStarted: true,
      matchEnded: false,
    });

    expect(pickFeaturedMatch([endedOld, upcoming, endedNew, live])?.id).toBe('live-1');
    expect(pickFeaturedMatch([endedOld, upcoming, endedNew])?.id).toBe('ended-new');
    expect(pickFeaturedMatch([upcoming])?.id).toBe('up-1');
  });

  it('saves first, deduplicates unchanged polls, keeps seq rising across matches, and serves /api/live-scores from DB', async () => {
    let now = Date.parse('2026-12-21T12:00:00.000Z');
    const emitted = [];
    const fetchImpl = vi
      .fn()
      // Poll 1: live match at 44/1 (5.2)
      .mockResolvedValueOnce(
        makeApiResponse([
          {
            id: 'real-live-1',
            name: 'IND vs AUS',
            matchType: 't20',
            venue: 'Mumbai',
            teams: ['India', 'Australia'],
            teamInfo: [
              { name: 'Australia', shortname: 'AUS' },
              { name: 'India', shortname: 'IND' },
            ],
            score: [{ r: 44, w: 1, o: 5.2, inning: 'India Inning 1' }],
            status: 'Live',
            matchStarted: true,
            matchEnded: false,
          },
        ])
      )
      // Poll 2: exact same snapshot -> must NOT insert duplicate ball
      .mockResolvedValueOnce(
        makeApiResponse([
          {
            id: 'real-live-1',
            name: 'IND vs AUS',
            matchType: 't20',
            venue: 'Mumbai',
            teams: ['India', 'Australia'],
            teamInfo: [
              { name: 'Australia', shortname: 'AUS' },
              { name: 'India', shortname: 'IND' },
            ],
            score: [{ r: 44, w: 1, o: 5.2, inning: 'India Inning 1' }],
            status: 'Live',
            matchStarted: true,
            matchEnded: false,
          },
        ])
      )
      // Poll 3: updated score -> seq 2
      .mockResolvedValueOnce(
        makeApiResponse([
          {
            id: 'real-live-1',
            name: 'IND vs AUS',
            matchType: 't20',
            venue: 'Mumbai',
            teams: ['India', 'Australia'],
            teamInfo: [
              { name: 'Australia', shortname: 'AUS' },
              { name: 'India', shortname: 'IND' },
            ],
            score: [{ r: 50, w: 2, o: 6.0, inning: 'India Inning 1' }],
            status: 'Live',
            matchStarted: true,
            matchEnded: false,
          },
        ])
      )
      // Poll 4: different featured match -> cycle increments, seq continues at 3 (never resets!)
      .mockResolvedValueOnce(
        makeApiResponse([
          {
            id: 'real-live-2',
            name: 'ENG vs SA',
            matchType: 'odi',
            venue: 'Lord\'s',
            teams: ['England', 'South Africa'],
            score: [{ r: 210, w: 4, o: 35.2, inning: 'England Inning 1' }],
            status: 'Live',
            matchStarted: true,
            matchEnded: false,
          },
        ])
      );

    const sync = createCricketDataSync({
      matchId: 'demo',
      env: {
        CRICKETDATA_API_KEY: 'secret-key-xyz',
        CRICKET_POLL_INTERVAL_MS: '1800000',
        CRICKET_MAX_DAILY_HITS: '90',
      },
      fetchImpl,
      clockFn: () => now,
      onBall: (b) => emitted.push(b),
      logger: { warn: vi.fn() },
    });

    await sync.init();
    const r1 = await sync.syncOnce();
    expect(r1).toMatchObject({ synced: true, changed: true });
    expect(r1.ball.seq).toBe(1);
    expect(r1.ball.kind).toBe('snapshot');

    now += 60_000;
    const r2 = await sync.syncOnce();
    expect(r2).toMatchObject({ synced: true, changed: false });
    expect(await Ball.countDocuments({ matchId: 'demo' })).toBe(1);

    now += 60_000;
    const r3 = await sync.syncOnce();
    expect(r3).toMatchObject({ synced: true, changed: true });
    expect(r3.ball.seq).toBe(2);
    expect(r3.ball.runs).toBe(6);
    expect(r3.ball.wicket).toBeTruthy();

    now += 60_000;
    const r4 = await sync.syncOnce();
    expect(r4).toMatchObject({ synced: true, changed: true });
    expect(r4.ball.seq).toBe(3);
    expect(r4.ball.over).toBe(36); // ODI overs > 20 save cleanly

    const storedMatch = await Match.findById('demo').lean();
    expect(storedMatch.source).toBe('cricketdata');
    expect(storedMatch.cycle).toBe(2);
    expect(storedMatch.lastSeq).toBe(3);
    expect(emitted.map((b) => b.seq)).toEqual([1, 2, 3]);

    // Echoed apikey must never appear in ExternalCache or public endpoints
    const cacheDoc = await ExternalCache.findById(EXTERNAL_CACHE_ID).lean();
    expect(JSON.stringify(cacheDoc)).not.toContain('secret-key-xyz');

    const app = createApp({
      jwtSecret: 'test-secret',
      cricketDataSync: sync,
      useDbLiveScores: true,
    });

    // User request reads strictly from MongoDB (still 4 fetchImpl calls total)
    const liveRes = await request(app).get('/api/live-scores');
    expect(liveRes.status).toBe(200);
    expect(liveRes.body.matches).toHaveLength(1);
    expect(liveRes.body.matches[0].id).toBe('real-live-2');
    expect(fetchImpl).toHaveBeenCalledTimes(4);

    const matchesRes = await request(app).get('/api/matches');
    expect(matchesRes.status).toBe(200);
    expect(matchesRes.body.matches[0].source).toBe('cricketdata');
    expect(matchesRes.body.matches[0].teams.home.shortName).toBe('ENGL');
  });

  it('stops polling before exceeding CRICKET_MAX_DAILY_HITS and redacts keys from error logs', async () => {
    const secret = 'ultra-secret-cricket-key-999';
    const warn = vi.fn();
    const fetchImpl = vi
      .fn()
      .mockRejectedValueOnce(new Error(`Boom https://api.cricapi.com/v1/currentMatches?apikey=${secret}`))
      .mockResolvedValueOnce(makeApiResponse([], { hitsToday: 90, hitsLimit: 100 }, secret));

    const sync = createCricketDataSync({
      matchId: 'demo',
      env: { CRICKETDATA_API_KEY: secret, CRICKET_MAX_DAILY_HITS: '90' },
      fetchImpl,
      logger: { warn },
    });

    await sync.init();
    const errRes = await sync.syncOnce();
    expect(errRes.synced).toBe(false);
    const logged = warn.mock.calls.flat().join(' ');
    expect(logged).not.toContain(secret);
    expect(logged).not.toContain('https://');

    await sync.syncOnce(); // reports hitsToday: 90
    const blocked = await sync.syncOnce();
    expect(blocked).toMatchObject({ synced: false, reason: 'daily_quota_reached' });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
});
