import path from 'node:path';
import { fileURLToPath } from 'node:url';
import mongoose from 'mongoose';
import { loadConfig } from '../config.js';
import { Match } from '../models/Match.js';

export const DEMO_MATCH_ID = 'demo';

export const DEMO_MATCH_SEED = {
  _id: DEMO_MATCH_ID,
  teams: {
    home: { name: 'India', shortName: 'IND' },
    away: { name: 'Pakistan', shortName: 'PAK' },
  },
  squads: {
    home: [
      'A. Mehta',
      'R. Deshpande',
      'V. Kulkarni',
      'S. Chatterjee',
      'N. Nair',
      'K. Joshi',
      'P. Verma',
      'D. Rao',
      'T. Banerjee',
      'H. Gill',
      'M. Solanki',
    ],
    away: [
      'Z. Qureshi',
      'F. Siddiqui',
      'H. Abbasi',
      'S. Mirza',
      'T. Farooq',
      'A. Raza',
      'B. Tariq',
      'U. Malik',
      'N. Sheikh',
      'K. Nadeem',
      'I. Qadri',
    ],
  },
  cycle: 1,
  lastSeq: 0,
  state: null,
  lockedOver: null,
  lockedAt: null,
};

export async function ensureDemoMatch(matchSeed = DEMO_MATCH_SEED) {
  let created = false;
  try {
    const result = await Match.updateOne(
      { _id: matchSeed._id },
      { $setOnInsert: matchSeed },
      { upsert: true }
    );
    created = result.upsertedCount === 1;
  } catch (err) {
    // Multi-instance startup race on an empty DB: another instance inserted first.
    if (err?.code !== 11000) {
      throw err;
    }
  }

  const match = await Match.findById(matchSeed._id).lean();
  return { created, match };
}

export async function seedMatch(matchSeed = DEMO_MATCH_SEED) {
  return ensureDemoMatch(matchSeed);
}

async function runCli() {
  const config = loadConfig();
  await mongoose.connect(config.mongodbUri);

  try {
    const { created, match } = await seedMatch();
    if (created) {
      console.log(`Match seeded: ${match._id} (${match.teams.home.shortName} vs ${match.teams.away.shortName})`);
    } else {
      console.log(`Match already exists: ${match._id} (cycle=${match.cycle}, lastSeq=${match.lastSeq})`);
    }
  } finally {
    await mongoose.disconnect();
  }
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  runCli().catch((err) => {
    console.error(`seed:match failed: ${err.message}`);
    process.exit(1);
  });
}
