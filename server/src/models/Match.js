import mongoose from 'mongoose';

const teamSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    shortName: { type: String, required: true, trim: true },
  },
  { _id: false }
);

const matchSchema = new mongoose.Schema(
  {
    // String _id so the looping demo match uses _id: "demo"
    _id: { type: String, required: true },
    teams: {
      home: { type: teamSchema, required: true },
      away: { type: teamSchema, required: true },
    },
    squads: {
      home: { type: [String], required: true },
      away: { type: [String], required: true },
    },
    // Increments each time the demo restarts; lastSeq never resets
    cycle: { type: Number, default: 1 },
    lastSeq: { type: Number, default: 0 },
    // Snapshot updated via atomic $set only (never mutate nested keys + save())
    state: { type: mongoose.Schema.Types.Mixed, default: null },
    // Used on Day 3 for prediction locking (always replace overLocks via atomic $set)
    lockedOver: { type: Number, default: null },
    lockedAt: { type: Date, default: null },
    // Maps "${innings}_${over}" -> epoch ms when that over was first locked
    overLocks: { type: mongoose.Schema.Types.Mixed, default: () => ({}) },
    // Latest completed innings summary (saved on innings end)
    lastSummary: { type: mongoose.Schema.Types.Mixed, default: null },
    // Data source metadata ("simulator" or "cricketdata")
    source: { type: String, enum: ['simulator', 'cricketdata'], default: 'simulator' },
    externalId: { type: String, default: null },
    matchType: { type: String, default: '' },
    venue: { type: String, default: '' },
    statusText: { type: String, default: '' },
    lastSnapshotKey: { type: String, default: null },
    lastSyncedAt: { type: Date, default: null },
  },
  {
    timestamps: true,
  }
);

export const Match = mongoose.models.Match || mongoose.model('Match', matchSchema);
