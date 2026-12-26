/** The database operations required by the ledger (compatible with pg PoolClient). */
export interface LedgerClient {
  query(text: string, values?: unknown[]): Promise<{ rowCount: number | null }>;
  release(): void;
}

/** The pool is supplied by the application; the ledger does not create a driver. */
export interface LedgerPool {
  connect(): Promise<LedgerClient>;
}

export interface CreditParams {
  idempotencyKey: string;
  userId: string;
  asset: string;
  amount: string;       // decimal string, never a JS float
  referenceId: string;  // e.g. deposit id
}

export interface CreditResult {
  credited: boolean;    // true = new credit applied, false = already existed
}

export interface ReverseParams {
  idempotencyKey: string;
  originalEntryId: string;
  reason: string;
  reorgMetadata?: Record<string, unknown>;
}

export interface ReverseResult {
  reversed: boolean;
  entryId?: string;
}

export interface ConfirmedDepositCreditResult {
  credited: boolean;        // true = new credit applied, false = already existed
  alreadyCredited: boolean; // true = deposit was credited earlier (replay)
}

export interface ConfirmedDepositCreditParams {
  depositId: string;
  userId: string;
  asset: string;
  amount: string;       // decimal string, never a JS float
  idempotencyKey?: string; // derived from depositId when omitted
}

export class LedgerService {
  constructor(private readonly pool: LedgerPool) {}

  /**
   * Idempotently credit a user's balance. Safe to call repeatedly with the same key.
   * Pass `client` to run inside a caller-owned transaction.
   */
  async creditDeposit(params: CreditParams, client?: LedgerClient): Promise<CreditResult> {
    if (!params.idempotencyKey) throw new Error("idempotencyKey is required");

    const run = async (c: LedgerClient): Promise<CreditResult> => {
      const inserted = await c.query(
        `INSERT INTO ledger_entries
           (idempotency_key, user_id, asset, amount, type, reference_id)
         VALUES ($1, $2, $3, $4, 'deposit', $5)
         ON CONFLICT (idempotency_key) DO NOTHING
         RETURNING id`,
        [params.idempotencyKey, params.userId, params.asset, params.amount, params.referenceId]
      );

      if (inserted.rowCount === 0) {
        return { credited: false }; // already credited earlier
      }

      // Only touch the cached balance when the ledger insert actually happened.
      await c.query(
        `INSERT INTO balances (user_id, asset, amount)
         VALUES ($1, $2, $3)
         ON CONFLICT (user_id, asset)
         DO UPDATE SET amount = balances.amount + EXCLUDED.amount`,
        [params.userId, params.asset, params.amount]
      );

      return { credited: true };
    };

    if (client) return run(client);

    return this.withTransaction(run);
  }

  /**
   * Reverse a previously credited deposit by appending a compensating ledger entry.
   * The original entry is never updated or deleted, preserving an auditable history.
   * Safe to call repeatedly with the same idempotency key.
   * Pass `client` to run inside a caller-owned transaction.
   */
  async reverseDeposit(params: ReverseParams, client?: LedgerClient): Promise<ReverseResult> {
    if (!params.idempotencyKey) throw new Error("idempotencyKey is required");
    if (!params.originalEntryId) throw new Error("originalEntryId is required");
    if (!params.reason) throw new Error("reason is required");

    const run = async (c: LedgerClient): Promise<ReverseResult> => {
      // 1. Look up the original entry and verify it is a deposit credit not already reversed.
      const original = await c.query(
        `SELECT id, user_id, asset, amount, type, reference_id
           FROM ledger_entries
          WHERE id = $1
          FOR UPDATE`,
        [params.originalEntryId]
      );

      if (original.rowCount === 0) {
        throw new Error(`Original ledger entry not found: ${params.originalEntryId}`);
      }

      const row = (original as unknown as { rows?: Array<Record<string, unknown>> }).rows?.[0];
      if (!row) {
        throw new Error(`Original ledger entry not found: ${params.originalEntryId}`);
      }
      if (row.type !== "deposit") {
        throw new Error(`Ledger entry ${params.originalEntryId} is not a deposit credit`);
      }

      const alreadyReversed = await c.query(
        `SELECT id FROM ledger_entries WHERE reverses_entry_id = $1 LIMIT 1`,
        [params.originalEntryId]
      );
      if ((alreadyReversed.rowCount ?? 0) > 0) {
        return { reversed: false };
      }

      const originalAmount = String(row.amount);
      const negatedAmount = originalAmount.startsWith("-")
        ? originalAmount.slice(1)
        : `-${originalAmount}`;

      // 2. Append the compensating entry; idempotent on idempotency_key.
      const inserted = await c.query(
        `INSERT INTO ledger_entries
           (idempotency_key, user_id, asset, amount, type, reference_id,
            reverses_entry_id, reason, reorg_metadata)
         VALUES ($1, $2, $3, $4, 'deposit_reversal', $5, $6, $7, $8)
         ON CONFLICT (idempotency_key) DO NOTHING
         RETURNING id`,
        [
          params.idempotencyKey,
          row.user_id,
          row.asset,
          negatedAmount,
          row.reference_id,
          params.originalEntryId,
          params.reason,
          params.reorgMetadata ? JSON.stringify(params.reorgMetadata) : null,
        ]
      );

      if (inserted.rowCount === 0) {
        return { reversed: false }; // already reversed earlier
      }

      const insertedRow = (inserted as unknown as { rows?: Array<Record<string, unknown>> }).rows?.[0];

      // 3. Only touch the cached balance when the ledger insert actually happened.
      await c.query(
        `INSERT INTO balances (user_id, asset, amount)
         VALUES ($1, $2, $3)
         ON CONFLICT (user_id, asset)
         DO UPDATE SET amount = balances.amount + EXCLUDED.amount
         WHERE balances.amount + EXCLUDED.amount >= 0`,
        [row.user_id, row.asset, negatedAmount]
      );

      return {
        reversed: true,
        entryId: insertedRow?.id !== undefined ? String(insertedRow.id) : undefined,
      };
    };

    if (client) return run(client);

    return this.withTransaction(run);
  }

  private async withTransaction<T>(run: (c: LedgerClient) => Promise<T>): Promise<T> {
    const c = await this.pool.connect();
    try {
      await c.query("BEGIN");
      const result = await run(c);
      await c.query("COMMIT");
      return result;
    } catch (err) {
      await c.query("ROLLBACK");
      throw err;
    } finally {
      c.release();
    }
  }

  /**
   * Atomically credit a confirmed deposit, keyed by the deposit ID.
   * The ledger insert and the cached balance update happen in one transaction,
   * and the balance is only touched when the ledger insert actually happened.
   */
  async creditConfirmedDeposit(
    params: ConfirmedDepositCreditParams,
    client?: LedgerClient
  ): Promise<ConfirmedDepositCreditResult> {
    if (!params.depositId) throw new Error("depositId is required");

    const idempotencyKey = params.idempotencyKey ?? `deposit:${params.depositId}`;

    const run = async (c: LedgerClient): Promise<ConfirmedDepositCreditResult> => {
      const inserted = await c.query(
        `INSERT INTO ledger_entries
           (idempotency_key, user_id, asset, amount, type, reference_id)
         VALUES ($1, $2, $3, $4, 'deposit', $5)
         ON CONFLICT (idempotency_key) DO NOTHING
         RETURNING id`,
        [idempotencyKey, params.userId, params.asset, params.amount, params.depositId]
      );

      if (inserted.rowCount === 0) {
        return { credited: false, alreadyCredited: true }; // already credited earlier
      }

      // Only touch the cached balance when the ledger insert actually happened.
      await c.query(
        `INSERT INTO balances (user_id, asset, amount)
         VALUES ($1, $2, $3)
         ON CONFLICT (user_id, asset)
         DO UPDATE SET amount = balances.amount + EXCLUDED.amount`,
        [params.userId, params.asset, params.amount]
      );

      return { credited: true, alreadyCredited: false };
    };

    if (client) return run(client);

    const c = await this.pool.connect();
    try {
      await c.query("BEGIN");
      const result = await run(c);
      await c.query("COMMIT");
      return result;
    } catch (err) {
      await c.query("ROLLBACK");
      throw err;
    } finally {
      c.release();
    }
  }
}
