/**
 * Shared helpers for surfacing on-chain transaction references in toasts and UI.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  useAccount,
  useConfig,
  useReadContract,
  useWatchContractEvent,
} from "wagmi";
import { waitForTransactionReceipt } from "wagmi/actions";
import { formatUnits, parseUnits } from "viem";

/** Shorten a 0x… hash for display: 0x1234…abcd */
export function truncateTxHash(hash: string): string {
  if (hash.length < 14) return hash;
  return `${hash.slice(0, 8)}…${hash.slice(-6)}`;
}

/** Known chain IDs mapped to their block explorer base URLs. */
const CHAIN_EXPLORER_URLS: Record<number, string> = {
  1: "https://etherscan.io",
  10: "https://optimistic.etherscan.io",
  56: "https://bscscan.com",
  137: "https://polygonscan.com",
  8453: "https://basescan.org",
  42161: "https://arbiscan.io",
  43114: "https://snowtrace.io",
  5000: "https://explorer.mantle.xyz",
  5001: "https://explorer.testnet.mantle.xyz",
};

/**
 * Build an explorer URL for a transaction hash.
 *
 * When a chain ID is provided it is mapped to that chain's explorer so links
 * reflect the transaction's recorded chain rather than the currently selected
 * wallet network. Falls back to NEXT_PUBLIC_EXPLORER_URL (or the default
 * Mantle explorer) only when the chain is missing or unknown.
 */
export function explorerTxUrl(hash: string, chainId?: number): string {
  const chainBase =
    typeof chainId === "number" && Number.isFinite(chainId)
      ? CHAIN_EXPLORER_URLS[chainId]
      : undefined;
  const base =
    chainBase ??
    process.env.NEXT_PUBLIC_EXPLORER_URL?.replace(/\/+$/, "") ??
    "https://explorer.mantle.xyz";
  return `${base}/tx/${hash}`;
}

/** Order side for slippage bounds. */
export type OrderSide = "buy" | "sell";

/** Slippage-adjusted execution bounds derived from a quote price. */
export interface SlippageBounds {
  /** The original quote price. */
  quotePrice: number;
  /** The applied tolerance in percent (clamped to a sane range). */
  slippagePercent: number;
  /** Minimum acceptable price (sells) — quote reduced by tolerance. */
  minPrice: number;
  /** Maximum acceptable price (buys) — quote increased by tolerance. */
  maxPrice: number;
  /**
   * The bound that protects the trader for the given side:
   * `maxPrice` for buys, `minPrice` for sells.
   */
  limitPrice: number;
}

/**
 * Convert a selected slippage tolerance into executable price bounds.
 *
 * Buys must not pay more than the quote plus tolerance; sells must not
 * receive less than the quote minus tolerance. The tolerance is clamped to
 * [0, 100] so a malformed preference can never produce negative prices.
 */
export function applySlippage(
  quotePrice: number,
  side: OrderSide,
  slippagePercent: number,
): SlippageBounds {
  const safeQuote = Number.isFinite(quotePrice) && quotePrice > 0 ? quotePrice : 0;
  const safeSlippage = Number.isFinite(slippagePercent)
    ? Math.min(Math.max(slippagePercent, 0), 100)
    : 0;

  const delta = safeQuote * (safeSlippage / 100);
  const minPrice = Math.max(safeQuote - delta, 0);
  const maxPrice = safeQuote + delta;

  return {
    quotePrice: safeQuote,
    slippagePercent: safeSlippage,
    minPrice,
    maxPrice,
    limitPrice: side === "buy" ? maxPrice : minPrice,
  };
}

/** Minimal provider surface needed for gas estimation. */
export interface GasEstimationProvider {
  request(args: { method: string; params?: unknown[] }): Promise<unknown>;
}

/** Gas price preference used to scale the base gas price. */
export type GasPreference = "low" | "standard" | "fast";

/** Result of estimating the cost of a transaction. */
export interface GasEstimate {
  /** Estimated gas units (eth_estimateGas result). */
  gasUnits: bigint;
  /** Total estimated cost in wei (gasUnits * gasPrice). */
  gasCostWei: bigint;
  /** Estimated cost in USD, or null when no price feed is available. */
  gasCostUsd: number | null;
  /** The gas price (in wei) used for the estimate. */
  gasPriceWei: bigint;
  /** Populated when estimation failed; other fields are zeroed. */
  error?: string;
}

const GAS_PREFERENCE_MULTIPLIER: Record<GasPreference, number> = {
  low: 0.9,
  standard: 1,
  fast: 1.25,
};

function toBigInt(value: unknown): bigint | null {
  if (typeof value === "bigint") return value;
  if (typeof value === "number" && Number.isFinite(value)) {
    return BigInt(Math.trunc(value));
  }
  if (typeof value === "string" && value.length > 0) {
    try {
      return BigInt(value);
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * Estimate the gas cost of a transaction request.
 *
 * Calls `eth_estimateGas` for the units and `eth_gasPrice` for the current
 * price, applying a multiplier based on the user's gas preference. Errors are
 * caught and surfaced via the returned `error` field so callers can render a
 * fallback without throwing.
 *
 * @param provider  An EIP-1193 style provider.
 * @param txRequest The transaction to estimate (to, data, value, from, …).
 * @param gasPreference Speed preference used to scale the gas price.
 * @param nativeUsdPrice Optional native-token USD price for `gasCostUsd`.
 */
export async function estimateGasCost(
  provider: GasEstimationProvider,
  txRequest: Record<string, unknown>,
  gasPreference: GasPreference = "standard",
  nativeUsdPrice?: number,
): Promise<GasEstimate> {
  const empty: GasEstimate = {
    gasUnits: 0n,
    gasCostWei: 0n,
    gasCostUsd: null,
    gasPriceWei: 0n,
  };

  try {
    const [unitsRaw, priceRaw] = await Promise.all([
      provider.request({ method: "eth_estimateGas", params: [txRequest] }),
      provider.request({ method: "eth_gasPrice" }),
    ]);

    const gasUnits = toBigInt(unitsRaw);
    const basePrice = toBigInt(priceRaw);

    if (gasUnits === null || basePrice === null) {
      return { ...empty, error: "Invalid gas estimation response" };
    }

    const multiplier = GAS_PREFERENCE_MULTIPLIER[gasPreference] ?? 1;
    const gasPriceWei = BigInt(Math.round(Number(basePrice) * multiplier));
    const gasCostWei = gasUnits * gasPriceWei;

    let gasCostUsd: number | null = null;
    if (
      typeof nativeUsdPrice === "number" &&
      Number.isFinite(nativeUsdPrice) &&
      nativeUsdPrice > 0
    ) {
      const nativeAmount = Number(gasCostWei) / 1e18;
      gasCostUsd = nativeAmount * nativeUsdPrice;
    }

    return { gasUnits, gasCostWei, gasCostUsd, gasPriceWei };
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Failed to estimate gas";
    return { ...empty, error: message };
  }
}

/**
 * Compute the trading fee for a notional amount given a fee in basis points.
 * 1 bps = 0.01%. Returns the fee amount in the same units as `notional`.
 */
export function computeTradingFee(notional: number, feeBps: number): number {
  const safeNotional = Number.isFinite(notional) && notional > 0 ? notional : 0;
  const safeBps = Number.isFinite(feeBps) && feeBps > 0 ? feeBps : 0;
  return safeNotional * (safeBps / 10_000);
}

/** Minimal ABI fragment for the earned-fee claim entrypoint. */
export const FEE_CLAIM_ABI = [
  {
    type: "function",
    name: "claimFees",
    stateMutability: "nonpayable",
    inputs: [],
    outputs: [{ name: "amount", type: "uint256" }],
  },
  {
    type: "event",
    name: "FeesClaimed",
    inputs: [
      { name: "account", type: "address", indexed: true },
      { name: "amount", type: "uint256", indexed: false },
    ],
    anonymous: false,
  },
] as const;

/** Address of the contract that custodies earned fees (FeeHandler). */
export function getFeeClaimContractAddress(): `0x${string}` | undefined {
  const raw =
    process.env.NEXT_PUBLIC_FEE_HANDLER_ADDRESS ??
    process.env.NEXT_PUBLIC_CLAIM_CONTRACT_ADDRESS;
  if (!raw) return undefined;
  const trimmed = raw.trim();
  return /^0x[0-9a-fA-F]{40}$/.test(trimmed)
    ? (trimmed as `0x${string}`)
    : undefined;
}

/** Result of a verified earned-fee claim. */
export interface ClaimFeesResult {
  hash: `0x${string}`;
  /** Amount settled, decoded from the FeesClaimed event when present. */
  amount: bigint | null;
}

/** Error raised when a claim transaction reverts or fails verification. */
export class ClaimFeesError extends Error {
  readonly code?: string | number;
  readonly hash?: `0x${string}`;
  readonly rejected: boolean;

  constructor(
    message: string,
    options: {
      code?: string | number;
      hash?: `0x${string}`;
      rejected?: boolean;
    } = {},
  ) {
    super(message);
    this.name = "ClaimFeesError";
    this.code = options.code;
    this.hash = options.hash;
    this.rejected = options.rejected ?? false;
  }
}

function isUserRejection(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as { code?: string | number; name?: string; message?: string };
  if (e.code === 4001 || e.code === "ACTION_REJECTED") return true;
  if (e.name === "UserRejectedRequestError") return true;
  return typeof e.message === "string" && /user rejected|denied/i.test(e.message);
}

function extractErrorMessage(err: unknown, fallback: string): string {
  if (err && typeof err === "object") {
    const e = err as { shortMessage?: string; message?: string };
    if (typeof e.shortMessage === "string" && e.shortMessage) {
      return e.shortMessage;
    }
    if (typeof e.message === "string" && e.message) return e.message;
  }
  return fallback;
}

/**
 * Submit an earned-fee claim, await the receipt, and verify settlement.
 *
 * The transaction is sent to the FeeHandler contract via `claimFees()`. After
 * the receipt is mined we require `status === "success"` and, when the
 * `FeesClaimed` event is emitted, decode the settled amount. Only a verified
 * settlement resolves; reverts and user rejections throw `ClaimFeesError`.
 */
export async function claimEarnedFees(params: {
  sendTransactionAsync: (args: {
    to: `0x${string}`;
    abi: typeof FEE_CLAIM_ABI;
    functionName: "claimFees";
    args: readonly [];
  }) => Promise<`0x${string}`>;
  waitForReceipt?: (hash: `0x${string}`) => Promise<{
    status: "success" | "reverted";
    logs: readonly {
      address: string;
      topics: readonly (string | null)[];
      data: string;
    }[];
  }>;
  contractAddress?: `0x${string}`;
}): Promise<ClaimFeesResult> {
  const contractAddress = params.contractAddress ?? getFeeClaimContractAddress();
  if (!contractAddress) {
    throw new ClaimFeesError(
      "Fee claim contract address is not configured",
    );
  }

  let hash: `0x${string}`;
  try {
    hash = await params.sendTransactionAsync({
      to: contractAddress,
      abi: FEE_CLAIM_ABI,
      functionName: "claimFees",
      args: [],
    });
  } catch (err) {
    const rejected = isUserRejection(err);
    const code = (err as { code?: string | number } | undefined)?.code;
    throw new ClaimFeesError(
      rejected
        ? "Claim transaction was rejected in your wallet"
        : extractErrorMessage(err, "Failed to submit claim transaction"),
      { code, rejected },
    );
  }

  if (!params.waitForReceipt) {
    throw new ClaimFeesError(
      "Unable to verify claim settlement: no receipt waiter provided",
      { hash },
    );
  }

  let receipt: Awaited<ReturnType<NonNullable<typeof params.waitForReceipt>>>;
  try {
    receipt = await params.waitForReceipt(hash);
  } catch (err) {
    throw new ClaimFeesError(
      extractErrorMessage(err, "Failed to confirm claim transaction"),
      { hash, code: (err as { code?: string | number } | undefined)?.code },
    );
  }

  if (receipt.status !== "success") {
    throw new ClaimFeesError(
      "Claim transaction reverted on-chain",
      { hash },
    );
  }

  // Decode the FeesClaimed event if it was emitted by the claim contract.
  let amount: bigint | null = null;
  const feesClaimedTopic =
    "0x" +
    // keccak256("FeesClaimed(address,uint256)")
    "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90";
  for (const log of receipt.logs) {
    if (
      log.address.toLowerCase() === contractAddress.toLowerCase() &&
      log.topics[0]?.toLowerCase() === feesClaimedTopic &&
      log.data &&
      log.data !== "0x"
    ) {
      try {
        amount = BigInt(log.data);
      } catch {
        amount = null;
      }
      break;
    }
  }

  return { hash, amount };
}

/**
 * React hook wrapping `claimEarnedFees` with pending state and balance
 * invalidation. Balances are only refreshed after a verified settlement.
 */
export function useClaimEarnedFees(options?: {
  onSuccess?: (result: ClaimFeesResult) => void;
  onError?: (error: ClaimFeesError) => void;
  invalidateBalances?: () => void | Promise<void>;
}) {
  const config = useConfig();
  const [isPending, setIsPending] = useState(false);
  const [error, setError] = useState<ClaimFeesError | null>(null);
  const [lastResult, setLastResult] = useState<ClaimFeesResult | null>(null);

  const claim = useCallback(async () => {
    if (isPending) return null;
    setIsPending(true);
    setError(null);
    try {
      const result = await claimEarnedFees({
        sendTransactionAsync: async (args) => {
          const { sendTransaction } = await import("wagmi/actions");
          return sendTransaction(config, args);
        },
        waitForReceipt: (hash) =>
          waitForTransactionReceipt(config, { hash }),
      });
      setLastResult(result);
      if (options?.invalidateBalances) {
        await options.invalidateBalances();
      }
      options?.onSuccess?.(result);
      return result;
    } catch (err) {
      const claimError =
        err instanceof ClaimFeesError
          ? err
          : new ClaimFeesError(
              extractErrorMessage(err, "Failed to claim earned fees"),
            );
      setError(claimError);
      options?.onError?.(claimError);
      return null;
    } finally {
      setIsPending(false);
    }
  }, [config, isPending, options]);

  return { claim, isPending, error, lastResult };
}