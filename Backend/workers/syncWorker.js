const cron = require('node-cron');
const {
  syncQueue,
  syncMarketData,
  getSyncStatus,
  finalizeReconciliationRun,
  rewindAfterReorg,
} = require('../services/syncService');
const { onReorg } = require('../services/marketFactoryWatcher');
const { log, withJobContext } = require('../utils/correlation');
const {
  recordQueueFailure,
  withRetry,
} = require('../services/jobRetryService');

let scheduledCronTask = null;

const startSyncWorker = () => {
  syncQueue.process(async (job) => {
    return withJobContext(
      'syncWorker.process',
      {
        requestId: job.data?.requestId,
        correlationId: job.data?.correlationId,
      },
      async ({ requestId }) => {
        log('info', 'Processing sync job', { requestId, jobId: job.id });
        // The queue's own `attempts` handle the redelivery; this bounds the
        // in-process work and dead-letters a job that never completes (#913).
        return await withRetry(
          () => syncMarketData({ ...job.data, requestId }),
          {
            job: 'market-data-sync',
            queue: 'market-data-sync',
            jobId: String(job.id),
            payload: job.data,
          },
        );
      },
    );
  });

  syncQueue.on('completed', (job, result) => {
    log('info', 'Sync job completed', {
      requestId: job.data?.requestId,
      jobId: job.id,
      syncedItems: result.data.length,
    });

    // #1584: make sure the reconciliation run is closed out so it stays
    // queryable after a restart.
    Promise.resolve(
      finalizeReconciliationRun({
        runId: result?.runId ?? job.data?.runId,
        requestId: job.data?.requestId,
        status: 'completed',
        completedAt: new Date(),
      }),
    ).catch((error) => {
      log('error', 'Failed to finalize reconciliation run', {
        requestId: job.data?.requestId,
        jobId: job.id,
        error: error.message,
      });
    });

    // #1585: a reorg detected during the sync must rewind derived projections
    // before the next cycle runs.
    if (result?.reorgDetected) {
      Promise.resolve(
        rewindAfterReorg({
          requestId: job.data?.requestId,
          reorg: result.reorg,
        }),
      ).catch((error) => {
        log('error', 'Failed to rewind projections after reorg', {
          requestId: job.data?.requestId,
          jobId: job.id,
          error: error.message,
        });
      });
    }
  });

  syncQueue.on('failed', (job, error) => {
    log('error', 'Sync job failed', {
      requestId: job.data?.requestId,
      jobId: job.id,
      attemptsMade: job.attemptsMade,
      maxAttempts: job.opts?.attempts,
      error: error.message,
    });
    // Bull emits `failed` on every attempt; only the last one is terminal.
    recordQueueFailure(job, error, {
      queue: 'market-data-sync',
      job: 'market-data-sync',
    });
  });

  scheduledCronTask = cron.schedule('*/10 * * * *', async () => {
    await withJobContext('syncWorker.schedule', {}, async ({ requestId }) => {
      log('info', 'Scheduled sync job triggered', { requestId });
      // A cron tick has no queue to retry it, so bound the retries here. The
      // catch keeps the schedule alive: the next tick retries the whole sync.
      await withRetry(() => syncMarketData({ incremental: true, requestId }), {
        job: 'market-data-sync-schedule',
        payload: { incremental: true },
      }).catch((error) => {
        log('error', 'Scheduled sync job gave up; waiting for the next tick', {
          requestId,
          error: error.message,
        });
      });
    });
  });

  // #1585: react to chain reorganizations reported by the market-factory
  // watcher by rewinding affected events and projections, then re-indexing.
  if (typeof onReorg === 'function') {
    onReorg(async (reorg) => {
      await withJobContext(
        'syncWorker.reorg',
        { correlationId: reorg?.correlationId },
        async ({ requestId }) => {
          log('warn', 'Chain reorganization detected; rewinding projections', {
            requestId,
            previousBlockHash: reorg?.previousBlockHash,
            newBlockHash: reorg?.newBlockHash,
            blockNumber: reorg?.blockNumber,
          });
          try {
            await rewindAfterReorg({ requestId, reorg });
            await syncMarketData({ incremental: true, requestId });
          } catch (error) {
            log('error', 'Failed to rewind and re-index after reorg', {
              requestId,
              previousBlockHash: reorg?.previousBlockHash,
              newBlockHash: reorg?.newBlockHash,
              error: error.message,
            });
          }
        },
      );
    });
  }

  log('info', 'Market data sync worker started');
};

const stopSyncWorker = async () => {
  if (scheduledCronTask) {
    try {
      scheduledCronTask.stop();
    } catch {}
    scheduledCronTask = null;
  }
  if (syncQueue) {
    try {
      await syncQueue.close();
    } catch {}
  }
  log('info', 'Market data sync worker stopped');
};

module.exports = { startSyncWorker, stopSyncWorker };
