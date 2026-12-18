const Balance = require('../models/Balance');
const LedgerService = require('./ledgerService');

/**
 * Balance documents are projections (cached views) of the ledger-backed
 * `balances` table. They must never be mutated directly for reconciliation
 * purposes; all corrections (including reversals of orphaned deposit credits
 * after source-block reorganizations) go through the ledger as compensating
 * entries so the full audit history is preserved.
 */

async function getBalances(userId, asset) {
  const query = { userId };
  if (asset) query.asset = asset;
  return Balance.find(query).sort({ asset: 1 }).lean();
}

async function getBalance(userId, asset) {
  return Balance.findOne({ userId, asset }).lean();
}

/**
 * Returns the cached balance projection together with the most recent
 * ledger-derived adjustments for the given user/asset. Callers reconciling
 * orphaned deposits should inspect `adjustments` and, when a reversal is
 * required, use `applyCompensatingAdjustment` so the correction is recorded
 * in the ledger rather than mutating the Balance document directly.
 */
async function getBalanceWithLedger(userId, asset, options = {}) {
  const limit = options.limit || 20;
  const [balance, adjustments] = await Promise.all([
    getBalance(userId, asset),
    LedgerService.getRecentAdjustments(userId, asset, limit),
  ]);
  return { balance, adjustments };
}

/**
 * Applies a compensating adjustment for an orphaned deposit credit by
 * delegating to LedgerService.reverseDeposit. The ledger entry is the source
 * of truth; the Balance projection is updated as a consequence of the ledger
 * write, never directly.
 */
async function applyCompensatingAdjustment(userId, asset, depositId, options = {}) {
  return LedgerService.reverseDeposit(userId, asset, depositId, options);
}

module.exports = {
  getBalances,
  getBalance,
  getBalanceWithLedger,
  applyCompensatingAdjustment,
};