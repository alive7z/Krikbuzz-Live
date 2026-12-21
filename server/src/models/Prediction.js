import mongoose from 'mongoose';
import { Ball } from './Ball.js';
import { BUCKETS, getBucketForRuns, scorePrediction } from '../domain/scorePrediction.js';

const predictionSchema = new mongoose.Schema({
  matchId: { type: String, required: true },
  cycle: { type: Number, required: true },
  // ObjectId so $lookup against users._id always matches
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  innings: { type: Number, required: true, enum: [1, 2] },
  over: { type: Number, required: true, min: 1, max: 20 },
  bucket: { type: String, required: true, enum: BUCKETS },
  points: { type: Number, default: null },
  status: {
    type: String,
    enum: ['pending', 'scored', 'voided'],
    default: 'pending',
  },
  createdAt: { type: Date, required: true, default: Date.now },
});

// Exactly three indexes (no duplicates)
predictionSchema.index(
  { matchId: 1, cycle: 1, userId: 1, innings: 1, over: 1 },
  { unique: true }
);
predictionSchema.index({ matchId: 1, cycle: 1, innings: 1, over: 1, status: 1 });
predictionSchema.index({ matchId: 1, status: 1, userId: 1 });

export const Prediction =
  mongoose.models.Prediction || mongoose.model('Prediction', predictionSchema);

export function toPublicPrediction(p) {
  return {
    id: p._id.toString(),
    matchId: p.matchId,
    cycle: p.cycle,
    innings: p.innings,
    over: p.over,
    bucket: p.bucket,
    points: p.points ?? null,
    status: p.status,
    createdAt: p.createdAt instanceof Date ? p.createdAt.toISOString() : p.createdAt,
  };
}

export async function scoreOverPredictions({
  matchId,
  cycle,
  innings,
  over,
  lockedAtMs = null,
}) {
  const balls = await Ball.find({ matchId, cycle, innings, over }).lean();

  if (balls.length === 0) {
    const voidRes = await Prediction.updateMany(
      { matchId, cycle, innings, over, status: 'pending', points: null },
      { $set: { status: 'voided' } }
    );
    return {
      actualRuns: null,
      actualBucket: null,
      scored: 0,
      voided: voidRes.modifiedCount,
    };
  }

  // Sum total runs including wides, no-balls, byes, and leg-byes
  const actualRuns = balls.reduce((sum, b) => sum + b.runs, 0);
  const actualBucket = getBucketForRuns(actualRuns);

  const pending = await Prediction.find({
    matchId,
    cycle,
    innings,
    over,
    status: 'pending',
    points: null,
  }).lean();

  let scored = 0;
  let voided = 0;

  for (const pred of pending) {
    const createdAtMs = new Date(pred.createdAt).getTime();
    if (lockedAtMs != null && createdAtMs >= lockedAtMs) {
      const res = await Prediction.updateOne(
        { _id: pred._id, status: 'pending', points: null },
        { $set: { status: 'voided' } }
      );
      if (res.modifiedCount === 1) voided += 1;
    } else {
      const pts = scorePrediction(pred.bucket, actualRuns);
      const res = await Prediction.updateOne(
        { _id: pred._id, status: 'pending', points: null },
        { $set: { points: pts, status: 'scored' } }
      );
      if (res.modifiedCount === 1) scored += 1;
    }
  }

  return { actualRuns, actualBucket, scored, voided };
}

export async function voidUnstartedOvers({ matchId, cycle, innings, afterOver }) {
  const res = await Prediction.updateMany(
    {
      matchId,
      cycle,
      innings,
      over: { $gt: afterOver },
      status: 'pending',
      points: null,
    },
    { $set: { status: 'voided' } }
  );
  return res.modifiedCount;
}

export async function getLeaderboard(matchId, limit = 50) {
  const rows = await Prediction.aggregate([
    { $match: { matchId, status: 'scored', points: { $ne: null } } },
    {
      $group: {
        _id: '$userId',
        points: { $sum: '$points' },
        correctCount: {
          $sum: { $cond: [{ $eq: ['$points', 10] }, 1, 0] },
        },
        predictionsCount: { $sum: 1 },
      },
    },
    {
      $lookup: {
        from: 'users',
        localField: '_id',
        foreignField: '_id',
        as: 'user',
      },
    },
    { $unwind: { path: '$user', preserveNullAndEmptyArrays: false } },
    { $sort: { points: -1, correctCount: -1, _id: 1 } },
    { $limit: limit },
    {
      $project: {
        _id: 0,
        userId: { $toString: '$_id' },
        name: '$user.name',
        points: 1,
        correctCount: 1,
        predictionsCount: 1,
      },
    },
  ]);

  return rows.map((row, idx) => ({
    rank: idx + 1,
    ...row,
  }));
}
