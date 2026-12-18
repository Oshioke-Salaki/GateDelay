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
