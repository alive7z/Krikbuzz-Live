import mongoose from 'mongoose';

const scoreSnapshotSchema = new mongoose.Schema(
  {
    runs: { type: Number, required: true },
    wickets: { type: Number, required: true },
    overs: { type: String, required: true },
    runRate: { type: Number, required: true },
  },
  { _id: false }
);

const ballSchema = new mongoose.Schema({
  matchId: { type: String, required: true },
  seq: { type: Number, required: true },
  cycle: { type: Number, required: true },
  innings: { type: Number, required: true, enum: [1, 2] },
  // 1-indexed overs (1..20) and ball slot being bowled (1..6)
  over: { type: Number, required: true, min: 1, max: 20 },
  ball: { type: Number, required: true, min: 1, max: 6 },
  batter: { type: String, required: true },
  bowler: { type: String, required: true },
  runs: { type: Number, required: true },
  batRuns: { type: Number, required: true },
  extraRuns: { type: Number, required: true },
  extraType: {
    type: String,
    enum: [null, 'wide', 'noball', 'bye', 'legbye'],
    default: null,
  },
  legal: { type: Boolean, required: true },
  wicket: { type: mongoose.Schema.Types.Mixed, default: null },
  score: { type: scoreSnapshotSchema, required: true },
  commentary: { type: String, required: true },
  ts: { type: Number, required: true },
  // MongoDB TTL only works on Date fields (numeric ts is kept for clients)
  createdAt: { type: Date, required: true, default: Date.now },
});

// Exactly two custom indexes: unique sequence per match + 24-hour TTL
ballSchema.index({ matchId: 1, seq: 1 }, { unique: true });
ballSchema.index({ createdAt: 1 }, { expireAfterSeconds: 86400 });

export const Ball = mongoose.models.Ball || mongoose.model('Ball', ballSchema);

// Explicit field allowlist so _id, __v, createdAt, $__, and matchId never leak
export function toPublicBallMessage(b) {
  const score = b.score
    ? {
        runs: b.score.runs,
        wickets: b.score.wickets,
        overs: b.score.overs,
        runRate: b.score.runRate,
      }
    : null;

  return {
    type: 'ball',
    seq: b.seq,
    innings: b.innings,
    over: b.over,
    ball: b.ball,
    batter: b.batter,
    bowler: b.bowler,
    runs: b.runs,
    batRuns: b.batRuns,
    extraRuns: b.extraRuns,
    extraType: b.extraType ?? null,
    legal: b.legal,
    wicket: b.wicket ?? null,
    score,
    commentary: b.commentary,
    ts: b.ts,
  };
}
