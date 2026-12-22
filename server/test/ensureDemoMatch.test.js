import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Match } from '../src/models/Match.js';
import { DEMO_MATCH_ID, DEMO_MATCH_SEED, ensureDemoMatch } from '../src/scripts/seedMatch.js';
import { startInMemoryMongo, stopInMemoryMongo } from './helpers/mongo.js';

describe('ensureDemoMatch (idempotent startup seeding)', () => {
  let mongoServer;

  beforeAll(async () => {
    mongoServer = await startInMemoryMongo();
  });

  afterAll(async () => {
    await stopInMemoryMongo(mongoServer);
  });

  beforeEach(async () => {
    await Match.deleteMany({});
  });

  it('inserts the demo match on a brand-new empty database', async () => {
    const { created, match } = await ensureDemoMatch();
    expect(created).toBe(true);
    expect(match._id).toBe(DEMO_MATCH_ID);
    expect(match.cycle).toBe(1);
    expect(match.lastSeq).toBe(0);
    expect(match.teams.home.shortName).toBe(DEMO_MATCH_SEED.teams.home.shortName);
  });

  it('never overwrites an existing demo match live state, cycle, or lastSeq', async () => {
    await Match.create({
      ...DEMO_MATCH_SEED,
      cycle: 7,
      lastSeq: 120,
      state: { innings: 2, runs: 88, wickets: 3 },
    });

    const { created, match } = await ensureDemoMatch();
    expect(created).toBe(false);
    expect(match.cycle).toBe(7);
    expect(match.lastSeq).toBe(120);
    expect(match.state).toEqual({ innings: 2, runs: 88, wickets: 3 });
  });

  it('handles concurrent E11000 races cleanly without throwing', async () => {
    await Match.create({ ...DEMO_MATCH_SEED, cycle: 3, lastSeq: 42 });
    const spy = vi.spyOn(Match, 'updateOne').mockRejectedValueOnce(
      Object.assign(new Error('E11000 duplicate key'), { code: 11000 })
    );

    try {
      const { created, match } = await ensureDemoMatch();
      expect(created).toBe(false);
      expect(match.cycle).toBe(3);
      expect(match.lastSeq).toBe(42);
    } finally {
      spy.mockRestore();
    }
  });
});
