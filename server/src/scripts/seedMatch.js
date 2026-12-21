import path from 'node:path';
import { fileURLToPath } from 'node:url';
import mongoose from 'mongoose';
import { loadConfig } from '../config.js';
import { Match } from '../models/Match.js';

export const DEMO_MATCH_ID = 'demo';

export const DEMO_MATCH_SEED = {
  _id: DEMO_MATCH_ID,
  teams: {
    home: { name: 'Mumbai Meteors', shortName: 'MM' },
    away: { name: 'Jaipur Thunder', shortName: 'JT' },
  },
  squads: {
    home: [
      'A. Rao',
      'R. Sharma',
      'V. Nair',
      'S. Iyer',
      'M. Patel',
      'D. Verma',
      'K. Joshi',
      'P. Kulkarni',
      'T. Deshmukh',
      'N. Shinde',
      'H. Gill',
    ],
    away: [
      'K. Singh',
      'Y. Rathore',
      'D. Chahar',
      'A. Meena',
      'R. Bhati',
      'S. Chauhan',
      'V. Bishnoi',
      'L. Yadav',
      'M. Tiwari',
      'G. Choudhary',
      'P. Saxena',
    ],
  },
  cycle: 1,
  lastSeq: 0,
  state: null,
  lockedOver: null,
  lockedAt: null,
};

export async function seedMatch(matchSeed = DEMO_MATCH_SEED) {
  const result = await Match.updateOne(
    { _id: matchSeed._id },
    { $setOnInsert: matchSeed },
    { upsert: true }
  );

  const created = result.upsertedCount === 1;
  const match = await Match.findById(matchSeed._id).lean();
  return { created, match };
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
