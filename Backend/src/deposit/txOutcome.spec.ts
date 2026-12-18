import { describe, expect, it } from '@jest/globals';
import type { TransactionOutcomeClient } from './txOutcome';
import { applyOutcome, looksLikeCancel, waitForOutcome } from './txOutcome';

const A = '0xaaa' as const;
const B = '0xbbb' as const;
const ME = '0xme';

function client(opts: {
  hash: `0x${string}`;
  status?: 'success' | 'reverted';
  reason?: 'cancelled' | 'replaced' | 'repriced';
  tx?: Awaited<ReturnType<TransactionOutcomeClient['getTransaction']>>;
}): TransactionOutcomeClient {
  return {
    waitForTransactionReceipt: async ({ onReplaced }) => {
      if (opts.reason)
        onReplaced({ reason: opts.reason, transaction: { hash: opts.hash } });
      return { transactionHash: opts.hash, status: opts.status ?? 'success' };
    },
    getTransaction: async () => {
      if (!opts.tx) throw new Error('No transaction configured');
      return opts.tx;
    },
  };
}

describe('waitForOutcome', () => {
  it('original executes', async () => {
    expect((await waitForOutcome(client({ hash: A }), A)).kind).toBe(
      'confirmed',
    );
  });
  it('original reverts', async () => {
    expect(
      (await waitForOutcome(client({ hash: A, status: 'reverted' }), A)).kind,
    ).toBe('reverted');
  });
  it('speed-up succeeds under a new hash', async () => {
    const o = await waitForOutcome(client({ hash: B, reason: 'repriced' }), A);
    expect([o.kind, o.hash]).toEqual(['confirmed', B]);
  });
  it('cancel wins', async () => {
    expect(
      (await waitForOutcome(client({ hash: B, reason: 'cancelled' }), A)).kind,
    ).toBe('cancelled');
  });
  it('a different transaction takes the nonce', async () => {
    expect(
      (await waitForOutcome(client({ hash: B, reason: 'replaced' }), A)).kind,
    ).toBe('replaced');
  });
  it('cancel loses the race: original executes', async () => {
    expect((await waitForOutcome(client({ hash: A }), A)).kind).toBe(
      'confirmed',
    );
  });
  it('classifies from the confirmed tx when the callback never fires', async () => {
    const cancel = { from: ME, to: ME, value: 0n, input: '0x' };
    expect(
      (await waitForOutcome(client({ hash: B, tx: cancel }), A)).kind,
    ).toBe('cancelled');
    const other = { from: ME, to: '0xother', value: 5n, input: '0x1234' };
    expect((await waitForOutcome(client({ hash: B, tx: other }), A)).kind).toBe(
      'replaced',
    );
  });
});

describe('applyOutcome', () => {
  it('moves to the new hash and keeps the old one', () => {
    const next = applyOutcome(
      { hash: A, previousHashes: [], status: 'pending' },
      { kind: 'cancelled', hash: B, originalHash: A },
    );
    expect(next.hash).toBe(B);
    expect(next.previousHashes.join()).toBe(A);
    expect(next.status).toBe('cancelled');
  });
  it('is stable when applied twice', () => {
    const o = { kind: 'confirmed', hash: B, originalHash: A } as const;
    const once = applyOutcome(
      { hash: A, previousHashes: [], status: 'pending' },
      o,
    );
    expect(JSON.stringify(applyOutcome(once, o))).toBe(JSON.stringify(once));
  });
  it('detects only true self-sends as cancels', () => {
    expect(looksLikeCancel({ from: ME, to: ME, value: 1n, input: '0x' })).toBe(
      false,
    );
  });
});
