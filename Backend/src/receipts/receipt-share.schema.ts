import { Schema } from 'mongoose';
export const ReceiptShareSchema = new Schema({
  tokenHash: { type: String, required: true, unique: true },
  receiptId: { type: String, required: true },
  ownerId: { type: String, required: true },
  scope: { type: String, enum: ['receipt:read'], required: true },
  receipt: { type: Schema.Types.Mixed, required: true },
  expiresAt: { type: Date, required: true },
  revokedAt: { type: Date, default: null },
});
ReceiptShareSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
