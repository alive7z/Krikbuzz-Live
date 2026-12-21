import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { computeScorecard } from '../src/domain/stats.js';
import {
  cleanInningLabel,
  createCricketDataSync,
  EXTERNAL_CACHE_ID,
  getMatchImportance,
  normalizeCricketDataMatch,
  pickFeaturedMatch,
  sortExternalMatches,
} from '../src/live/cricketDataSync.js';
import { Ball } from '../src/models/Ball.js';
import { ExternalCache } from '../src/models/ExternalCache.js';
import { Match } from '../src/models/Match.js';
import { startInMemoryMongo, stopInMemoryMongo } from './helpers/mongo.js';

function makeApiResponse(
  data,
  info = { hitsToday: 10, hitsLimit: 100, totalRows: data.length },
  apiKey = 'secret-key-xyz'
) {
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

  it('matches teamInfo shortnames by name and cleans inconsistent innings labels', () => {
    expect(cleanInningLabel('singapore Inning 1')).toBe('Singapore Innings 1');
    expect(cleanInningLabel('Philippines,Singapore Inning 1')).toBe(
      'Philippines / Singapore Innings 1'
    );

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
      inning: 'Thailand Innings 1',
      runs: 152,
      wickets: 7,
      overs: '20',
      runRate: 7.6,
    });
  });

  it('prioritizes live > upcoming > ended, major teams, and format (Test > ODI > T20)', () => {
    const endedMinor = normalizeCricketDataMatch({
      id: 'ended-minor',
      name: 'Team A vs Team B',
      matchType: 't20',
      teams: ['Team A', 'Team B'],
      dateTimeGMT: '2026-12-21T08:00:00',
      score: [{ r: 100, w: 5, o: 20 }],
      matchStarted: true,
      matchEnded: true,
    });
    const endedMajor = normalizeCricketDataMatch({
      id: 'ended-major',
      name: 'India vs Australia, Final, World Cup',
      matchType: 'odi',
      teams: ['India', 'Australia'],
      dateTimeGMT: '2026-12-20T06:00:00',
      score: [{ r: 280, w: 6, o: 50 }],
      matchStarted: true,
      matchEnded: true,
    });
    const upcomingMajor = normalizeCricketDataMatch({
      id: 'up-major',
      name: 'India vs England, 1st Test',
      matchType: 'test',
      teams: ['India', 'England'],
      dateTimeGMT: '2026-12-22T14:00:00',
      score: [],
      matchStarted: false,
      matchEnded: false,
    });
    const liveTest = normalizeCricketDataMatch({
      id: 'live-test',
      name: 'Australia vs South Africa',
      matchType: 'test',
      teams: ['Australia', 'South Africa'],
      dateTimeGMT: '2026-12-21T10:00:00',
      score: [{ r: 120, w: 3, o: 35 }],
      matchStarted: true,
      matchEnded: false,
    });
    const liveT20 = normalizeCricketDataMatch({
      id: 'live-t20',
      name: 'Australia vs South Africa',
      matchType: 't20',
      teams: ['Australia', 'South Africa'],
      dateTimeGMT: '2026-12-21T10:00:00',
      score: [{ r: 120, w: 3, o: 15 }],
      matchStarted: true,
      matchEnded: false,
    });

    expect(getMatchImportance(liveTest)).toBeGreaterThan(getMatchImportance(liveT20));
    expect(pickFeaturedMatch([endedMajor, upcomingMajor, liveT20, liveTest])?.id).toBe('live-test');
    expect(pickFeaturedMatch([endedMajor, upcomingMajor])?.id).toBe('up-major');
    expect(sortExternalMatches([endedMinor, endedMajor, upcomingMajor, liveT20, liveTest]).map((m) => m.id)).toEqual([
      'live-test',
      'live-t20',
      'up-major',
      'ended-major',
      'ended-minor',
    ]);
  });

  it('saves snapshots into Match only (never fake 20.6 Ball rows), deduplicates polls, and paginates page 2 safely', async () => {
    let now = Date.parse('2026-12-21T12:00:00.000Z');
    const events = [];
    const fetchImpl = vi
      .fn()
      // Page 1: no live matches, totalRows=40 -> triggers safe page 2 fetch
      .mockResolvedValueOnce(
        makeApiResponse(
          [
            {
              id: 'ended-1',
              name: 'Thailand vs Philippines',
              matchType: 't20',
              teams: ['Thailand', 'Philippines'],
              score: [{ r: 152, w: 7, o: 20, inning: 'Thailand Inning 1' }],
              status: 'Thailand won by 20 runs',
              matchStarted: true,
              matchEnded: true,
            },
          ],
          { hitsToday: 10, hitsLimit: 100, totalRows: 40 }
        )
      )
      // Page 2: live India match!
      .mockResolvedValueOnce(
        makeApiResponse(
          [
            {
              id: 'live-ind-1',
              name: 'India vs Australia, 1st T20I',
              matchType: 't20i',
              venue: 'Mumbai',
              teams: ['India', 'Australia'],
              teamInfo: [
                { name: 'Australia', shortname: 'AUS' },
                { name: 'India', shortname: 'IND' },
              ],
              score: [{ r: 88, w: 2, o: 9.4, inning: 'India Inning 1' }],
              status: 'India batting',
              matchStarted: true,
              matchEnded: false,
            },
          ],
          { hitsToday: 11, hitsLimit: 100, totalRows: 40 }
        )
      );

    const sync = createCricketDataSync({
      matchId: 'demo',
      env: {
        CRICKETDATA_API_KEY: 'secret-key-xyz',
        CRICKET_MAX_DAILY_HITS: '90',
      },
      fetchImpl,
      clockFn: () => now,
      onEvent: (ev) => events.push(ev),
      logger: { log: vi.fn(), warn: vi.fn() },
    });

    await sync.init();
    const res = await sync.syncOnce();
    expect(res).toMatchObject({ synced: true, changed: true, externalId: 'live-ind-1' });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    // Zero fake Ball rows created!
    expect(await Ball.countDocuments({ matchId: 'demo' })).toBe(0);

    const storedMatch = await Match.findById('demo').lean();
    expect(storedMatch.externalId).toBe('live-ind-1');
    expect(storedMatch.state.apiScores[0].inning).toBe('India Innings 1');
    expect(storedMatch.lastSummary).toBeNull();
    expect(storedMatch.squads).toEqual({ home: [], away: [] });
    expect(events[0]?.payload?.type).toBe('match_update');

    const cacheDoc = await ExternalCache.findById(EXTERNAL_CACHE_ID).lean();
    expect(cacheDoc.matches.map((m) => m.id)).toEqual(['live-ind-1', 'ended-1']);
    expect(JSON.stringify(cacheDoc)).not.toContain('secret-key-xyz');

    const app = createApp({
      jwtSecret: 'test-secret',
      cricketDataSync: sync,
      useDbLiveScores: true,
    });
    const matchesRes = await request(app).get('/api/matches');
    expect(matchesRes.status).toBe(200);
    expect(matchesRes.body.matches[0].matchStarted).toBe(true);
    expect(matchesRes.body.matches[0].matchEnded).toBe(false);
    expect(matchesRes.body.matches[0].apiScores).toHaveLength(1);
  });

  it('computeScorecard ignores snapshot and placeholder "—" rows', () => {
    const sc = computeScorecard(
      [
        {
          seq: 1,
          innings: 2,
          kind: 'snapshot',
          batter: '—',
          bowler: '—',
          runs: 0,
          batRuns: 0,
          extraRuns: 0,
          legal: false,
        },
      ],
      { state: { innings: 2 } }
    );
    expect(sc).toEqual({ innings: 2, batters: [], bowler: null });
  });

  it('stops polling before exceeding CRICKET_MAX_DAILY_HITS and redacts keys from error logs', async () => {
    const secret = 'ultra-secret-cricket-key-999';
    const warn = vi.fn();
    const fetchImpl = vi
      .fn()
      .mockRejectedValueOnce(new Error(`Boom https://api.cricapi.com/v1/currentMatches?apikey=${secret}`))
      .mockResolvedValueOnce(makeApiResponse([], { hitsToday: 90, hitsLimit: 100, totalRows: 0 }, secret));

    const sync = createCricketDataSync({
      matchId: 'demo',
      env: { CRICKETDATA_API_KEY: secret, CRICKET_MAX_DAILY_HITS: '90' },
      fetchImpl,
      logger: { log: vi.fn(), warn },
    });

    await sync.init();
    const errRes = await sync.syncOnce();
    expect(errRes.synced).toBe(false);
    const logged = warn.mock.calls.flat().join(' ');
    expect(logged).not.toContain(secret);
    expect(logged).not.toContain('https://');

    await sync.syncOnce();
    const blocked = await sync.syncOnce();
    expect(blocked).toMatchObject({ synced: false, reason: 'daily_quota_reached' });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
});
