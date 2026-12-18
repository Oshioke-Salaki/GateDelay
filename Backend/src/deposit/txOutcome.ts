type Hash = `0x${string}`;

/** The client methods needed to track a transaction and its replacements. */
export interface TransactionOutcomeClient {
  waitForTransactionReceipt(parameters: {
    hash: Hash;
    onReplaced: (replacement: Replacement) => void;
  }): Promise<{ transactionHash: Hash; status: 'success' | 'reverted' }>;
  getTransaction(parameters: { hash: Hash }): Promise<{
    from: string;
    to?: string | null;
    value: bigint;
    input: string;
  }>;
}

/**
 * When a wallet replaces a pending transaction (same nonce), viem's
 * waitForTransactionReceipt does not fail: it resolves with the REPLACEMENT's
 * receipt, and only onReplaced says why. Treating that as "the transaction
 * succeeded" is wrong when the replacement was a cancel or a different tx.
 */
export type TxOutcome =
  | { kind: 'confirmed'; hash: Hash; originalHash: Hash } // original, or its speed-up, succeeded
  | { kind: 'reverted'; hash: Hash; originalHash: Hash } // it executed but reverted
  | { kind: 'cancelled'; hash: Hash; originalHash: Hash } // hash is the cancelling tx
  | { kind: 'replaced'; hash: Hash; originalHash: Hash }; // a different tx took the nonce

type Reason = 'cancelled' | 'replaced' | 'repriced';
interface Replacement {
  reason: Reason;
  transaction: { hash: Hash };
}

/** A wallet "cancel" is a 0-value self-send with empty calldata. */
export function looksLikeCancel(tx: {
  from: string;
  to?: string | null;
  value: bigint;
  input: string;
}): boolean {
  return (
    !!tx.to &&
    tx.to.toLowerCase() === tx.from.toLowerCase() &&
    tx.value === 0n &&
    (tx.input === '0x' || tx.input === '')
  );
}

export async function waitForOutcome(
  client: TransactionOutcomeClient,
  hash: Hash,
): Promise<TxOutcome> {
  let replacement: Replacement | undefined;
  const receipt = await client.waitForTransactionReceipt({
    hash,
    onReplaced: (r: Replacement) => {
      replacement = r;
    },
  });

  const finalHash = receipt.transactionHash;
  const done = (kind: TxOutcome['kind']): TxOutcome => ({
    kind,
    hash: finalHash,
    originalHash: hash,
  });

  if (!replacement && finalHash === hash) {
    return done(receipt.status === 'success' ? 'confirmed' : 'reverted');
  }

  // Replaced, but the callback may not have fired (original dropped by the node):
  // classify from the transaction that actually confirmed.
  let reason = replacement?.reason;
  if (!reason) {
    const tx = await client.getTransaction({ hash: finalHash });
    reason = looksLikeCancel(tx) ? 'cancelled' : 'replaced';
  }

  if (reason === 'cancelled') return done('cancelled');
  if (reason === 'replaced') return done('replaced');
  return done(receipt.status === 'success' ? 'confirmed' : 'reverted'); // 'repriced' = speed-up
}

/** Record shape is yours; keep every hash the app has ever shown for this nonce. */
export interface TrackedTx {
  hash: Hash;
  previousHashes: Hash[];
  status: 'pending' | 'confirmed' | 'reverted' | 'cancelled' | 'replaced';
}

export function applyOutcome(tx: TrackedTx, outcome: TxOutcome): TrackedTx {
  const previous = new Set(tx.previousHashes);
  if (outcome.hash !== tx.hash) previous.add(tx.hash);
  previous.add(outcome.originalHash);
  previous.delete(outcome.hash);
  return {
    hash: outcome.hash,
    previousHashes: [...previous],
    status: outcome.kind,
  };
}
