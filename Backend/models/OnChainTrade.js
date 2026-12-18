const mongoose = require('mongoose');

const OnChainTradeSchema = new mongoose.Schema({
  txHash: { type: String, required: true, index: true },
  blockNumber: { type: Number, required: true },
  blockHash: { type: String, index: true },
  contractAddress: { type: String, required: true },
  trader: { type: String, required: true, index: true },
  marketId: { type: String, required: true, index: true },
  outcome: { type: String, required: true },
  isBuy: { type: Boolean, required: true },
  shares: { type: String, required: true },
  collateralAmount: { type: String, required: true },
  fee: { type: String, default: '0' },
  rebate: { type: String, default: '0' },
  commission: { type: String, default: '0' },
  referrer: { type: String, default: null, index: true },
  source: { type: String, enum: ['onchain', 'indexer', 'subgraph', 'reconciliation'], index: true },
  removed: { type: Boolean, default: false },
  reconciledAt: { type: Date, default: null },
}, { timestamps: true });

OnChainTradeSchema.index({ trader: 1, createdAt: -1 });
OnChainTradeSchema.index({ referrer: 1, createdAt: -1 });
OnChainTradeSchema.index({ txHash: 1 }, { unique: true });
OnChainTradeSchema.index({ blockNumber: 1, blockHash: 1 });
OnChainTradeSchema.index({ source: 1, txHash: 1 });

const OnChainTrade = mongoose.models.OnChainTrade || mongoose.model('OnChainTrade', OnChainTradeSchema);

module.exports = OnChainTrade;