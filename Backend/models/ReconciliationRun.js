const mongoose = require('mongoose');

const snapshotSchema = new mongoose.Schema(
  {
    sourceId: {
      type: String,
      required: true,
    },
    capturedAt: {
      type: Date,
      default: Date.now,
    },
    tradeCount: {
      type: Number,
      default: 0,
    },
    checksum: {
      type: String,
    },
    data: {
      type: mongoose.Schema.Types.Mixed,
    },
  },
  { _id: false }
);

const discrepancySchema = new mongoose.Schema(
  {
    type: {
      type: String,
      required: true,
    },
    tradeId: {
      type: String,
    },
    presentIn: {
      type: [String],
      default: [],
    },
    missingFrom: {
      type: [String],
      default: [],
    },
    details: {
      type: mongoose.Schema.Types.Mixed,
    },
    status: {
      type: String,
      enum: ['open', 'resolved'],
      default: 'open',
    },
    resolvedAt: {
      type: Date,
      default: null,
    },
    resolution: {
      type: String,
      default: null,
    },
  },
  { _id: true }
);

const decisionSchema = new mongoose.Schema(
  {
    discrepancyId: {
      type: mongoose.Schema.Types.ObjectId,
      required: true,
    },
    operatorId: {
      type: String,
      required: true,
    },
    decision: {
      type: String,
      required: true,
    },
    rationale: {
      type: String,
    },
    decidedAt: {
      type: Date,
      default: Date.now,
    },
  },
  { _id: false }
);

const reconciliationRunSchema = new mongoose.Schema(
  {
    runId: {
      type: String,
      required: true,
      unique: true,
    },
    startedAt: {
      type: Date,
      default: Date.now,
    },
    completedAt: {
      type: Date,
      default: null,
    },
    status: {
      type: String,
      enum: ['running', 'completed', 'failed'],
      default: 'running',
    },
    sources: {
      type: [String],
      default: [],
    },
    snapshots: {
      type: [snapshotSchema],
      default: [],
    },
    discrepancies: {
      type: [discrepancySchema],
      default: [],
    },
    decisions: {
      type: [decisionSchema],
      default: [],
    },
  },
  {
    timestamps: true,
  }
);

reconciliationRunSchema.index({ startedAt: -1 });
reconciliationRunSchema.index({ 'discrepancies.status': 1 });

module.exports = mongoose.model('ReconciliationRun', reconciliationRunSchema);