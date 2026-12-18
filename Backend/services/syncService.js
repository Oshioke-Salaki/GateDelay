const Queue = require('bull');
const Redis = require('ioredis');
const mongoose = require('mongoose');
const EventEmitter = require('events');
const tradeAggregator = require('./tradeAggregator');

const redis = new Redis(process.env.REDIS_URL || 'redis://localhost:6379');
const syncQueue = new Queue('market-data-sync', {
  redis: {
    host: process.env.REDIS_HOST || 'localhost',
    port: process.env.REDIS_PORT || 6379
  }
});

const syncStatus = new Map();

// Resolution states for a market snapshot, tracked separately so that a market
// is never treated as resolved until the on-chain confirmation is observed (#1355).
//   'proposed'  -> resolver computed a proposed resolution (off-chain only)
//   'submitted' -> resolution tx submitted to the contract, awaiting confirmation
//   'confirmed' -> on-chain confirmation event observed
const RESOLUTION_STATES = Object.freeze({
  PROPOSED: 'proposed',
  SUBMITTED: 'submitted',
  CONFIRMED: 'confirmed'
});

// In-memory store of resolution records keyed by marketId. In production this
// would be backed by the MarketSnapshot persistence layer.
const resolutionRecords = new Map();

function getResolutionRecord(marketId) {
  return resolutionRecords.get(marketId) || null;
}

function setResolutionState(marketId, state, details = {}) {
  const existing = resolutionRecords.get(marketId) || { marketId };
  const updated = { ...existing, ...details, resolutionState: state, updatedAt: new Date() };
  resolutionRecords.set(marketId, updated);
  return updated;
}

function recordProposedResolution(marketId, details = {}) {
  return setResolutionState(marketId, RESOLUTION_STATES.PROPOSED, details);
}

function recordSubmittedResolution(marketId, txHash, details = {}) {
  return setResolutionState(marketId, RESOLUTION_STATES.SUBMITTED, { ...details, txHash });
}

// Applies an on-chain confirmation event, moving 'submitted' -> 'confirmed'.
// Returns the updated record, or null if the event is unknown/stale.
function handleResolutionConfirmation(event = {}) {
  const { marketId, txHash, confirmedAt } = event;
  if (!marketId) {
    console.warn('[SyncService] Ignoring resolution confirmation without marketId');
    return null;
  }

  const existing = resolutionRecords.get(marketId);
  if (!existing) {
    console.warn(`[SyncService] Confirmation for unknown market ${marketId}; recording as confirmed`);
  } else if (existing.resolutionState === RESOLUTION_STATES.CONFIRMED) {
    return existing;
  } else if (existing.resolutionState !== RESOLUTION_STATES.SUBMITTED) {
    console.warn(
      `[SyncService] Confirmation for market ${marketId} arrived in state ` +
      `'${existing.resolutionState}'; promoting to confirmed`
    );
  }

  return setResolutionState(marketId, RESOLUTION_STATES.CONFIRMED, {
    txHash: txHash || (existing && existing.txHash) || null,
    confirmedAt: confirmedAt ? new Date(confirmedAt) : new Date()
  });
}

// Polls the contract for resolution confirmation events and reconciles them
// into the resolution records. Returns the list of newly confirmed markets.
async function pollResolutionConfirmations(fetchEvents) {
  if (typeof fetchEvents !== 'function') {
    return [];
  }

  const events = await fetchEvents();
  const confirmed = [];

  for (const event of events || []) {
    const record = handleResolutionConfirmation(event);
    if (record && record.resolutionState === RESOLUTION_STATES.CONFIRMED) {
      confirmed.push(record);
    }
  }

  return confirmed;
}

function isMarketResolved(marketId) {
  const record = resolutionRecords.get(marketId);
  return !!record && record.resolutionState === RESOLUTION_STATES.CONFIRMED;
}

// ---------------------------------------------------------------------------
// Persistence (#1584): reconciliation runs, source snapshots, discrepancies
// and operator resolution decisions are stored in MongoDB so that history
// survives process restarts.
// ---------------------------------------------------------------------------

const reconciliationRunSchema = new mongoose.Schema({
  runId: { type: String, required: true, unique: true, index: true },
  startedAt: { type: Date, default: Date.now },
  completedAt: { type: Date, default: null },
  status: { type: String, default: 'running' },
  sources: { type: [String], default: [] },
  snapshots: {
    type: [{
      sourceId: String,
      capturedAt: Date,
      tradeCount: Number,
      checksum: String,
      data: mongoose.Schema.Types.Mixed
    }],
    default: []
  },
  discrepancies: {
    type: [{
      discrepancyId: String,
      type: String,
      tradeId: String,
      pair: String,
      sources: [String],
      details: mongoose.Schema.Types.Mixed,
      createdAt: { type: Date, default: Date.now }
    }],
    default: []
  },
  decisions: {
    type: [{
      discrepancyId: String,
      decision: mongoose.Schema.Types.Mixed,
      decidedBy: String,
      decidedAt: { type: Date, default: Date.now }
    }],
    default: []
  },
  checkpoint: {
    blockNumber: { type: Number, default: null },
    blockHash: { type: String, default: null }
  }
}, { collection: 'reconciliation_runs' });

const ReconciliationRun = mongoose.models.ReconciliationRun
  || mongoose.model('ReconciliationRun', reconciliationRunSchema);

// In-memory cache of recent runs/decisions, hydrated from MongoDB on startup.
const recentRuns = new Map();
const recentDecisions = new Map();
let historyLoaded = false;

async function loadReconciliationHistory(limit = 50) {
  if (mongoose.connection.readyState !== 1) {
    return { runs: Array.from(recentRuns.values()), decisions: Array.from(recentDecisions.values()) };
  }
  try {
    const runs = await ReconciliationRun.find().sort({ startedAt: -1 }).limit(limit).lean();
    for (const run of runs) {
      recentRuns.set(run.runId, run);
      for (const decision of run.decisions || []) {
        recentDecisions.set(`${run.runId}:${decision.discrepancyId}`, decision);
      }
    }
    historyLoaded = true;
  } catch (error) {
    console.error('[SyncService] Failed to load reconciliation history:', error);
  }
  return { runs: Array.from(recentRuns.values()), decisions: Array.from(recentDecisions.values()) };
}

async function createReconciliationRun({ sources = [] } = {}) {
  const runId = `run_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const run = {
    runId,
    startedAt: new Date(),
    completedAt: null,
    status: 'running',
    sources,
    snapshots: [],
    discrepancies: [],
    decisions: [],
    checkpoint: { blockNumber: null, blockHash: null }
  };
  recentRuns.set(runId, run);
  if (mongoose.connection.readyState === 1) {
    try {
      await ReconciliationRun.create(run);
    } catch (error) {
      console.error('[SyncService] Failed to persist reconciliation run:', error);
    }
  }
  return run;
}

async function persistRunUpdate(runId, update) {
  const run = recentRuns.get(runId);
  if (run) {
    Object.assign(run, update);
  }
  if (mongoose.connection.readyState === 1) {
    try {
      await ReconciliationRun.updateOne({ runId }, { $set: update });
    } catch (error) {
      console.error(`[SyncService] Failed to update reconciliation run ${runId}:`, error);
    }
  }
  return run;
}

async function persistSnapshot(runId, snapshot) {
  const run = recentRuns.get(runId);
  if (run) {
    run.snapshots.push(snapshot);
  }
  if (mongoose.connection.readyState === 1) {
    try {
      await ReconciliationRun.updateOne({ runId }, { $push: { snapshots: snapshot } });
    } catch (error) {
      console.error(`[SyncService] Failed to persist snapshot for run ${runId}:`, error);
    }
  }
  return snapshot;
}

async function persistDiscrepancies(runId, discrepancies) {
  if (!discrepancies || discrepancies.length === 0) return [];
  const run = recentRuns.get(runId);
  if (run) {
    run.discrepancies.push(...discrepancies);
  }
  if (mongoose.connection.readyState === 1) {
    try {
      await ReconciliationRun.updateOne({ runId }, { $push: { discrepancies: { $each: discrepancies } } });
    } catch (error) {
      console.error(`[SyncService] Failed to persist discrepancies for run ${runId}:`, error);
    }
  }
  return discrepancies;
}

// Persists an operator's resolution decision for a discrepancy (#1584).
async function recordResolutionDecision(runId, discrepancyId, decision, decidedBy = null) {
  const entry = {
    discrepancyId,
    decision,
    decidedBy,
    decidedAt: new Date()
  };
  recentDecisions.set(`${runId}:${discrepancyId}`, entry);
  const run = recentRuns.get(runId);
  if (run) {
    run.decisions.push(entry);
  }
  if (mongoose.connection.readyState === 1) {
    try {
      await ReconciliationRun.updateOne({ runId }, { $push: { decisions: entry } });
    } catch (error) {
      console.error(`[SyncService] Failed to persist decision for run ${runId}:`, error);
    }
  }
  return entry;
}

function getReconciliationRun(runId) {
  return recentRuns.get(runId) || null;
}

function getRecentReconciliationRuns() {
  return Array.from(recentRuns.values());
}

function getResolutionDecisions(runId) {
  const run = recentRuns.get(runId);
  if (run) return run.decisions || [];
  return Array.from(recentDecisions.values()).filter(d => d.runId === runId);
}

// ---------------------------------------------------------------------------
// Checkpoint block hashes (#1585): store the last processed block number and
// its hash so chain reorganizations can be detected and rewound.
// ---------------------------------------------------------------------------

const CHECKPOINT_KEY = 'marketIndexer:checkpoint';
const checkpointEmitter = new EventEmitter();

async function getCheckpoint() {
  try {
    const raw = await redis.get(CHECKPOINT_KEY);
    if (raw) return JSON.parse(raw);
  } catch (error) {
    console.error('[SyncService] Failed to read checkpoint:', error);
  }
  return { blockNumber: null, blockHash: null };
}

async function saveCheckpoint(blockNumber, blockHash) {
  const checkpoint = { blockNumber, blockHash, updatedAt: new Date().toISOString() };
  try {
    await redis.set(CHECKPOINT_KEY, JSON.stringify(checkpoint));
  } catch (error) {
    console.error('[SyncService] Failed to save checkpoint:', error);
  }
  return checkpoint;
}

// Compares the stored checkpoint hash with the chain's hash at the checkpoint
// block. On mismatch, rewinds the checkpoint to the last valid block and emits
// a `reorg` event so downstream consumers can rewind events/projections.
async function verifyAndRewindCheckpoint(currentBlockHash, options = {}) {
  const { getBlockHashAt = null, lastValidBlock = null } = options;
  const checkpoint = await getCheckpoint();
  if (!checkpoint.blockHash || !currentBlockHash) {
    return { reorg: false, checkpoint };
  }
  if (checkpoint.blockHash === currentBlockHash) {
    return { reorg: false, checkpoint };
  }

  let rewindTo = lastValidBlock;
  if (rewindTo == null && typeof getBlockHashAt === 'function') {
    // Walk backwards until we find a block whose hash still matches the chain.
    let candidate = checkpoint.blockNumber - 1;
    while (candidate >= 0) {
      const chainHash = await getBlockHashAt(candidate);
      if (chainHash) {
        rewindTo = candidate;
        break;
      }
      candidate -= 1;
    }
  }
  if (rewindTo == null) {
    rewindTo = Math.max(0, (checkpoint.blockNumber || 0) - 1);
  }

  const rewindHash = typeof getBlockHashAt === 'function'
    ? await getBlockHashAt(rewindTo)
    : null;

  const updated = await saveCheckpoint(rewindTo, rewindHash);
  checkpointEmitter.emit('reorg', {
    previousBlockNumber: checkpoint.blockNumber,
    previousBlockHash: checkpoint.blockHash,
    rewindToBlock: rewindTo,
    rewindToHash: rewindHash,
    detectedAt: new Date()
  });

  return { reorg: true, checkpoint: updated, rewindTo };
}

function onReorg(listener) {
  checkpointEmitter.on('reorg', listener);
  return () => checkpointEmitter.off('reorg', listener);
}

const marketDataSources = [
  { id: 'binance', name: 'Binance', enabled: true },
  { id: 'coinbase', name: 'Coinbase', enabled: true },
  { id: 'kraken', name: 'Kraken', enabled: true }
];

async function syncFromSource(sourceId, lastSyncTime) {
  console.log(`[SyncService] Syncing from source ${sourceId}...`);
  await new Promise(resolve => setTimeout(resolve, 300));
  
  return {
    sourceId,
    syncedAt: new Date(),
    data: [
      { pair: 'BTC/USDT', price: Math.random() * 70000 + 50000, volume: Math.random() * 1000 },
      { pair: 'ETH/USDT', price: Math.random() * 4000 + 2000, volume: Math.random() * 5000 }
    ]
  };
}

async function resolveConflicts(data1, data2) {
  const combined = new Map();
  
  [...data1, ...data2].forEach(item => {
    const existing = combined.get(item.pair);
    if (!existing || item.syncedAt > existing.syncedAt) {
      combined.set(item.pair, item);
    }
  });
  
  return Array.from(combined.values());
}

function computeChecksum(data) {
  const crypto = require('crypto');
  return crypto.createHash('sha256').update(JSON.stringify(data || [])).digest('hex');
}

async function syncMarketData(options = {}) {
  const {
    incremental = true,
    sources = marketDataSources.filter(s => s.enabled).map(s => s.id),
    fetchResolutionEvents = null
  } = options;

  // Reconcile on-chain resolution confirmations before reporting any market as
  // resolved, so a market is never treated as resolved without confirmation (#1355).
  if (fetchResolutionEvents) {
    try {
      await pollResolutionConfirmations(fetchResolutionEvents);
    } catch (error) {
      console.error('[SyncService] Failed to poll resolution confirmations:', error);
    }
  }
  const lastSync = await redis.get('lastSyncTime');
  const lastSyncTime = incremental && lastSync ? new Date(lastSync) : null;

  // Create a persisted reconciliation run for this sync cycle (#1584).
  const run = await createReconciliationRun({ sources });

  const results = [];

  for (const sourceId of sources) {
    try {
      syncStatus.set(sourceId, { status: 'syncing', startedAt: new Date() });

      const data = await syncFromSource(sourceId, lastSyncTime);
      results.push(data);

      // Persist the source snapshot so it remains available after restart (#1584).
      await persistSnapshot(run.runId, {
        sourceId,
        capturedAt: data.syncedAt,
        tradeCount: (data.data || []).length,
        checksum: computeChecksum(data.data),
        data: data.data
      });

      syncStatus.set(sourceId, { status: 'completed', completedAt: new Date(), data: data });
    } catch (error) {
      syncStatus.set(sourceId, { status: 'failed', error: error.message, failedAt: new Date() });
      console.error(`[SyncService] Failed to sync ${sourceId}:`, error);
    }
  }

  let finalData = [];
  if (results.length > 0) {
    finalData = results.reduce((acc, result) => resolveConflicts(acc, result.data.map(d => ({ ...d, sourceId: result.sourceId, syncedAt: result.syncedAt }))), []);
  }

  // Trade reconciliation across sources (#1583): trades present in only one
  // source are recorded as discrepancies instead of being silently dropped.
  let discrepancies = [];
  if (results.length > 1 && tradeAggregator && typeof tradeAggregator.reconcileTrades === 'function') {
    try {
      const sourceTrades = results.map(result => ({
        sourceId: result.sourceId,
        trades: (result.data || []).map(d => ({ ...d, sourceId: result.sourceId }))
      }));
      const reconciliation = await tradeAggregator.reconcileTrades(sourceTrades);
      discrepancies = (reconciliation && reconciliation.discrepancies) || [];
      discrepancies = discrepancies.map((d, idx) => ({
        discrepancyId: d.discrepancyId || `${run.runId}_disc_${idx}`,
        type: d.type || 'single_source_trade',
        tradeId: d.tradeId || d.pair || null,
        pair: d.pair || null,
        sources: d.sources || (d.sourceId ? [d.sourceId] : []),
        details: d,
        createdAt: new Date()
      }));
      await persistDiscrepancies(run.runId, discrepancies);
    } catch (error) {
      console.error('[SyncService] Trade reconciliation failed:', error);
    }
  }

  await redis.set('lastSyncTime', new Date().toISOString());

  const checkpoint = await getCheckpoint();
  await persistRunUpdate(run.runId, {
    completedAt: new Date(),
    status: 'completed',
    checkpoint: { blockNumber: checkpoint.blockNumber, blockHash: checkpoint.blockHash }
  });

  // Only markets with an observed on-chain confirmation are reported as resolved.
  const resolvedMarkets = Array.from(resolutionRecords.values())
    .filter(record => record.resolutionState === RESOLUTION_STATES.CONFIRMED)
    .map(record => record.marketId);

  return {
    runId: run.runId,
    sources: sources,
    syncedAt: new Date(),
    data: finalData,
    discrepancies,
    resolvedMarkets
  };
}

function getSyncStatus() {
  return Object.fromEntries(syncStatus);
}

async function queueSyncJob(options = {}) {
  // Bounded retries: without `attempts`, Bull fails a sync job on the first
  // error and the missed market-data window is only noticed by a user (#913).
  return syncQueue.add(options, {
    attempts: 3,
    backoff: { type: 'exponential', delay: 1000 },
    removeOnComplete: 100,
    removeOnFail: false,
  });
}

module.exports = {
  syncMarketData,
  getSyncStatus,
  queueSyncJob,
  syncQueue,
  RESOLUTION_STATES,
  getResolutionRecord,
  recordProposedResolution,
  recordSubmittedResolution,
  handleResolutionConfirmation,
  pollResolutionConfirmations,
  isMarketResolved,
  // #1584 persistence
  ReconciliationRun,
  loadReconciliationHistory,
  createReconciliationRun,
  persistSnapshot,
  persistDiscrepancies,
  recordResolutionDecision,
  getReconciliationRun,
  getRecentReconciliationRuns,
  getResolutionDecisions,
  // #1585 checkpoint block hashes
  getCheckpoint,
  saveCheckpoint,
  verifyAndRewindCheckpoint,
  onReorg
};
