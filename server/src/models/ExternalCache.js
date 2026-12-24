// Stores cached read-only real matches from CricketData separately from demo.
import mongoose from 'mongoose';

const externalCacheSchema = new mongoose.Schema(
  {
    _id: { type: String, required: true },
    matches: { type: [mongoose.Schema.Types.Mixed], default: () => [] },
    updatedAt: { type: Date, default: null },
    hitsToday: { type: Number, default: 0 },
    hitsLimit: { type: Number, default: 100 },
    utcDay: { type: String, default: '' },
    stale: { type: Boolean, default: false },
  },
  { timestamps: false }
);

export const ExternalCache =
  mongoose.models.ExternalCache ||
  mongoose.model('ExternalCache', externalCacheSchema);
