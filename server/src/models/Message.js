// Fan chat message stored per match.
import mongoose from 'mongoose';

const messageSchema = new mongoose.Schema({
  matchId: { type: String, required: true },
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  name: { type: String, required: true, trim: true, maxlength: 40 },
  text: { type: String, required: true, trim: true, maxlength: 280 },
  createdAt: { type: Date, required: true, default: Date.now },
});

messageSchema.index({ matchId: 1, createdAt: 1 });

export const Message =
  mongoose.models.Message || mongoose.model('Message', messageSchema);

export function toPublicMessage(doc) {
  return {
    id: doc._id.toString(),
    matchId: doc.matchId,
    userId: doc.userId.toString(),
    name: doc.name,
    text: doc.text,
    createdAt:
      doc.createdAt instanceof Date
        ? doc.createdAt.toISOString()
        : new Date(doc.createdAt).toISOString(),
  };
}
