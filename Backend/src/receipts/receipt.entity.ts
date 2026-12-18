import { Schema } from 'mongoose';

export interface TransactionReceipt {
  id: string;
  transactionHash: string;
  chainId: number;
  // -1 denotes a transaction-level receipt; other values are global log indexes.
  eventIndex: number;
  userId: string;
  marketId: string;
  amount: number;
  type: 'buy' | 'sell' | 'redeem';
  status: 'pending' | 'confirmed' | 'failed';
  blockNumber?: number;
  blockHash?: string;
  gasUsed?: string;
  gasPrice?: string;
  timestamp: Date;
  confirmedAt?: Date;
}

export interface ReceiptData {
  receipt: TransactionReceipt;
  blockchainData: {
    confirmations: number;
    gasUsed: string;
    gasPrice: string;
    transactionFee: string;
  };
}

export const ReceiptSchema = new Schema<TransactionReceipt>(
  {
    id: { type: String, required: true, unique: true },
    transactionHash: { type: String, required: true, lowercase: true },
    chainId: { type: Number, required: true },
    eventIndex: { type: Number, required: true, default: -1 },
    userId: { type: String, required: true },
    marketId: { type: String, required: true },
    amount: { type: Number, required: true },
    type: { type: String, enum: ['buy', 'sell', 'redeem'], required: true },
    status: {
      type: String,
      enum: ['pending', 'confirmed', 'failed'],
      required: true,
    },
    blockNumber: Number,
    blockHash: String,
    gasUsed: String,
    gasPrice: String,
    timestamp: { type: Date, required: true },
    confirmedAt: Date,
  },
  { versionKey: false },
);
ReceiptSchema.index(
  { chainId: 1, transactionHash: 1, eventIndex: 1 },
  { unique: true },
);
ReceiptSchema.index({ userId: 1, timestamp: -1 });
