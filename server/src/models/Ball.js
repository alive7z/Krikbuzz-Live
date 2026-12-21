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
  // 1-indexed overs (T20 uses 1..20; real ODI/Test snapshots can exceed 20)
  over: { type: Number, required: true, min: 1 },
  ball: { type: Number, required: true, min: 1, max: 6 },
  kind: { type: String, enum: ['ball', 'snapshot'], default: 'ball' },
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
  commentaryHinglish: { type: String, default: null },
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

  const msg = {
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
    commentaryHinglish: b.commentaryHinglish ?? null,
    ts: b.ts,
  };
  if (b.kind === 'snapshot') {
    msg.kind = 'snapshot';
  }
  return msg;
}
