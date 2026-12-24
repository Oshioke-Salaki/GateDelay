const mongoose = require('mongoose');

const auditLogSchema = new mongoose.Schema(
  {
    action: {
      type: String,
      required: true,
      index: true,
    },
    category: {
      type: String,
      enum: ['AUTH', 'USER', 'SYSTEM', 'DATA', 'SECURITY', 'EXPORT'],
      required: true,
      index: true,
    },
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
      index: true,
    },
    userEmail: {
      type: String,
      default: null,
    },
    resourceType: {
      type: String,
      default: null,
    },
    resourceId: {
      type: String,
      default: null,
    },
    description: {
      type: String,
      required: true,
    },
    status: {
      type: String,
      enum: ['SUCCESS', 'FAILURE', 'WARNING'],
      default: 'SUCCESS',
      index: true,
    },
    severity: {
      type: String,
      enum: ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'],
      default: 'LOW',
      index: true,
    },
    ipAddress: {
      type: String,
      default: null,
    },
    userAgent: {
      type: String,
      default: null,
    },
    metadata: {
      type: mongoose.Schema.Types.Mixed,
      default: {},
    },
    changes: {
      before: { type: mongoose.Schema.Types.Mixed, default: null },
      after:  { type: mongoose.Schema.Types.Mixed, default: null },
    },
    duration: {
      type: Number,
      default: null,
    },
  },
  {
    timestamps: true,
    collection: 'audit_logs',
  }
);

// Compound indexes for efficient querying
auditLogSchema.index({ createdAt: -1 });
auditLogSchema.index({ userId: 1, createdAt: -1 });
auditLogSchema.index({ category: 1, action: 1 });
auditLogSchema.index({ status: 1, severity: 1 });
auditLogSchema.index({ resourceType: 1, resourceId: 1 });

// TTL index – auto-delete logs older than 1 year (365 days)
auditLogSchema.index({ createdAt: 1 }, { expireAfterSeconds: 31536000 });

/**
 * Record a compensating ledger reversal in the audit trail.
 *
 * Every compensating entry created when an orphaned deposit credit is reversed
 * (e.g. after a source-block reorganization) must be traceable back to the
 * original credit, including the reason and the reorg metadata that triggered
 * the reversal.
 *
 * @param {Object} params
 * @param {string|ObjectId} params.originalEntryId - Id of the credited ledger entry being reversed.
 * @param {string|ObjectId} params.compensatingEntryId - Id of the compensating ledger entry.
 * @param {string} params.reason - Human-readable reason for the reversal.
 * @param {Object} [params.reorg] - Reorg metadata (e.g. `{ blockNumber, blockHash }`).
 * @param {string|ObjectId} [params.userId] - Operator/system user id, if any.
 * @param {string} [params.userEmail] - Operator/system user email, if any.
 * @param {Object} [params.metadata] - Additional metadata to merge into the log.
 * @returns {Promise<Object>} The created AuditLog document.
 */
auditLogSchema.statics.logLedgerReversal = async function logLedgerReversal({
  originalEntryId,
  compensatingEntryId,
  reason,
  reorg = {},
  userId = null,
  userEmail = null,
  metadata = {},
} = {}) {
  if (!originalEntryId) {
    throw new Error('logLedgerReversal requires originalEntryId');
  }
  if (!compensatingEntryId) {
    throw new Error('logLedgerReversal requires compensatingEntryId');
  }

  const reorgMeta = {
    blockNumber: reorg.blockNumber ?? null,
    blockHash: reorg.blockHash ?? null,
  };

  return this.create({
    action: 'LEDGER_DEPOSIT_REVERSED',
    category: 'DATA',
    userId,
    userEmail,
    resourceType: 'ledger_entry',
    resourceId: String(originalEntryId),
    description: `Deposit credit ${originalEntryId} reversed by compensating entry ${compensatingEntryId}${
      reason ? `: ${reason}` : ''
    }`,
    status: 'SUCCESS',
    severity: 'MEDIUM',
    metadata: {
      ...metadata,
      originalEntryId: String(originalEntryId),
      compensatingEntryId: String(compensatingEntryId),
      reason: reason || null,
      reorg: reorgMeta,
    },
    changes: {
      before: { entryId: String(originalEntryId), status: 'CREDITED' },
      after: { entryId: String(compensatingEntryId), status: 'REVERSED' },
    },
  });
};

const AuditLog = mongoose.model('AuditLog', auditLogSchema);

module.exports = AuditLog;
