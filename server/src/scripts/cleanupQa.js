// Cleanup script STRICTLY limited to temporary qa_<timestamp> test records.
// Dry-run by default. Pass --confirm to delete.
// Usage:
//   npm run cleanup:qa                 (preview counts only)
//   npm run cleanup:qa -- --confirm    (delete only matching qa_ records)

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import mongoose from 'mongoose';
import { User } from '../models/User.js';
import { Prediction } from '../models/Prediction.js';
import { Message } from '../models/Message.js';
import { PushSubscription } from '../models/PushSubscription.js';

const ROOT_ENV = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../.env');
dotenv.config({ path: ROOT_ENV });

const QA_EMAIL_RE = /^qa_\d+@qa\.krikbuzz\.local$/i;
const QA_NAME_RE = /^qa_\d+$/i;
const confirm = process.argv.includes('--confirm');

async function main() {
  const mongoUri = process.env.MONGODB_URI;
  if (!mongoUri) {
    console.error('Missing MONGODB_URI in environment or .env');
    process.exit(1);
  }

  await mongoose.connect(mongoUri);
  try {
    const qaUsers = await User.find({
      $or: [{ email: QA_EMAIL_RE }, { name: QA_NAME_RE }],
    })
      .select('_id name email')
      .lean();

    const qaUserIds = qaUsers.map((u) => u._id);

    const predFilter = { userId: { $in: qaUserIds } };
    const msgFilter = {
      $or: [{ userId: { $in: qaUserIds } }, { name: QA_NAME_RE }],
    };
    const pushFilter = { userId: { $in: qaUserIds } };

    const [predCount, msgCount, pushCount] = await Promise.all([
      qaUserIds.length ? Prediction.countDocuments(predFilter) : 0,
      Message.countDocuments(msgFilter),
      qaUserIds.length ? PushSubscription.countDocuments(pushFilter) : 0,
    ]);

    console.log(confirm ? '=== QA Cleanup (CONFIRM DELETE) ===' : '=== QA Cleanup (DRY RUN) ===');
    console.log(`Matching qa_ users:             ${qaUsers.length}`);
    console.log(`Matching qa_ predictions:       ${predCount}`);
    console.log(`Matching qa_ chat messages:     ${msgCount}`);
    console.log(`Matching qa_ push subs:         ${pushCount}`);

    if (!confirm) {
      console.log('\nDry run only — nothing was deleted.');
      console.log('To delete only these qa_ records, run: npm run cleanup:qa -- --confirm');
      return;
    }

    const [delPreds, delMsgs, delPush, delUsers] = await Promise.all([
      qaUserIds.length ? Prediction.deleteMany(predFilter) : { deletedCount: 0 },
      Message.deleteMany(msgFilter),
      qaUserIds.length ? PushSubscription.deleteMany(pushFilter) : { deletedCount: 0 },
      qaUserIds.length ? User.deleteMany({ _id: { $in: qaUserIds } }) : { deletedCount: 0 },
    ]);

    console.log('\nDeleted:');
    console.log(`  users:          ${delUsers.deletedCount}`);
    console.log(`  predictions:    ${delPreds.deletedCount}`);
    console.log(`  chat messages:  ${delMsgs.deletedCount}`);
    console.log(`  push subs:      ${delPush.deletedCount}`);
  } finally {
    await mongoose.disconnect();
  }
}

main().catch((err) => {
  console.error('QA cleanup failed:', err?.message || err);
  process.exit(1);
});
