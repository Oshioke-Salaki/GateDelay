"use client";
import { fetchMarketById, MarketNotFoundError, type Market } from "@/lib/marketApi";
import { useState, Suspense, useEffect, useRef } from "react";
import { StatsSkeleton, ChartSkeleton } from "../../components/ui/Skeleton";
import StatusIndicator from "../../components/market/StatusIndicator";
import OrderBook from "../../components/market/OrderBook";
import TradeConfirmation from "../../../components/trade/TradeConfirmation";
import LiquidityDisplay from "../../../components/market/LiquidityDisplay";
import { useAccount, useSignMessage, useWriteContract, useWaitForTransactionReceipt } from "wagmi";
import PriceChart from "../../components/chart/PriceChart";
import LiquidityChart from "../../../components/chart/LiquidityChart";
import GasEstimator, { type GasSpeed, type GasEstimate } from "../../../components/gas/GasEstimator";
import AnalysisPanel from "../../../components/ai/AnalysisPanel";
import MarketSentiment from "../../../components/market/MarketSentiment";
import ExecutionProgress, { type ExecutionStatus } from "../../../components/trade/ExecutionProgress";
import EventTimeline from "../../../components/market/EventTimeline";
import { useToast } from "@/hooks/useToast";
import { truncateTxHash, explorerTxUrl } from "@/lib/txUtils";
import StalePriceWarning from "@/components/market/StalePriceWarning";
import { formatCurrency, formatLiquidity, formatOdds, formatTokenAmount, formatVolume } from "@/lib/formatters";
import { getMarketOutcomeLabel } from "@/lib/labels";
import { useTrackTransaction } from "@/hooks/useTransactionTracker";
import { getMarketMakerAddress, recordPositionExecution } from "@/lib/portfolioApi";

// ── ABI (only the buy function) ──────────────────────────────────────────────
const MARKET_MAKER_ABI = [
  {
    name: "buy",
    type: "function",
    stateMutability: "nonpayable",
    inputs: [
      { name: "marketId", type: "uint256" },
      { name: "outcome", type: "uint256" },
      { name: "shares", type: "uint256" },
    ],
    outputs: [],
  },
] as const;

// Replace with real contract/API calls when a market detail endpoint is wired.
const MOCK_MARKET = {
  title: "Market unavailable",
  description: "Market data is not available yet.",
  status: "closed" as "open" | "closed" | "resolved" | "disputed",
  yesPrice: 0,
  noPrice: 0,
  volume: 0,
  liquidity: 0,
  participants: 0,
  resolvedAt: undefined,
  outcome: undefined,
  recentTrades: [] as Array<{
    side: string;
    amount: number;
    price: number;
    time: string;
  }>,
};

export default function MarketDetailPage({ params }: { params: { id: string } }) {
  const { address, chainId, isConnected } = useAccount();
  const { signMessageAsync } = useSignMessage();
  const { success: toastSuccess, error: toastError } = useToast();
  const [market, setMarket] = useState<Market | null>(null);
  const [isLoadingMarket, setIsLoadingMarket] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [side, setSide] = useState<"YES" | "NO">("YES");
  const [amount, setAmount] = useState("");
  const [isConfirmationOpen, setIsConfirmationOpen] = useState(false);
  const [confirmationMessage, setConfirmationMessage] = useState("");
  const [gasSpeed, setGasSpeed] = useState<GasSpeed>("standard");
  const [gasEstimate, setGasEstimate] = useState<GasEstimate | null>(null);

  // Trade execution hooks
  const { writeContract, data: txHash, isPending: isSigning, error: signError, reset: resetWrite } = useWriteContract();
  useTrackTransaction(txHash, "Market trade");
  const { data: receipt, isLoading: isConfirming, isSuccess, error: confirmError } =
    useWaitForTransactionReceipt({ hash: txHash, confirmations: 12 });
  const syncedTransaction = useRef<string | null>(null);

  const [isProgressOpen, setIsProgressOpen] = useState(false);
  const [progressStatus, setProgressStatus] = useState<ExecutionStatus>("idle");

  // Load the actual market for this URL
  useEffect(() => {
    let cancelled = false;
    setIsLoadingMarket(true);
    setLoadError(null);
    setNotFound(false);
    setMarket(null);

    fetchMarketById(params.id)
      .then((data) => {
        if (cancelled) return;
        setMarket(data);
      })
      .catch((err: any) => {
        if (cancelled) return;
        if (err instanceof MarketNotFoundError || err?.status === 404 || err?.response?.status === 404) {
          setNotFound(true);
        } else {
          setLoadError(err?.message || "Failed to load market.");
        }
      })
      .finally(() => {
        if (!cancelled) setIsLoadingMarket(false);
      });

    return () => {
      cancelled = true;
    };
  }, [params.id, reloadKey]);

  const amountValue = parseFloat(amount) || 0;
  const price = market ? (side === "YES" ? market.yesPrice : market.noPrice) : 0;
  const shares = amountValue > 0 && price > 0 ? formatTokenAmount(amountValue / price) : "N/A";
  const isTradeValid = amountValue > 0 && market?.status === "open";

  useEffect(() => {
    if (
      !market ||
      !isSuccess ||
      !receipt ||
      !txHash ||
      !address ||
      !chainId ||
      syncedTransaction.current === txHash
    ) return;
    syncedTransaction.current = txHash;
    void recordPositionExecution({
      action: "BUY",
      account: address,
      chainId,
      marketId: BigInt(market.id),
      receipt,
      signMessage: (message) => signMessageAsync({ message }),
    }).catch((error: unknown) => {
      toastError(
        "Position sync failed",
        error instanceof Error ? error.message : "The confirmed trade could not be added to your portfolio.",
      );
    });
  }, [address, chainId, isSuccess, market?.id, receipt, signMessageAsync, toastError, txHash]);

  // Monitor transaction states
  useEffect(() => {
    if (!isProgressOpen) return;

    if (isSigning) {
      setProgressStatus("submitting");
    } else if (isConfirming) {
      setProgressStatus("confirming");
    } else if (isSuccess) {
      setProgressStatus("success");
      const msg = `Confirmed ${getMarketOutcomeLabel(side)} trade for ${formatTokenAmount(amountValue, "USDC")} at ${formatCurrency(price)} per share.`;
      setConfirmationMessage(msg);
      toastSuccess(
        `${getMarketOutcomeLabel(side)} trade confirmed`,
        txHash
          ? `${formatTokenAmount(amountValue, "USDC")} - ${truncateTxHash(txHash)}`
          : msg,
        txHash
          ? {
              action: {
                label: `View tx ${truncateTxHash(txHash)}`,
                onClick: () =>
                  window.open(explorerTxUrl(txHash), "_blank", "noopener,noreferrer"),
              },
            }
          : undefined,
      );
    } else if (signError || confirmError) {
      setProgressStatus("error");
      toastError(
        "Trade failed",
        (signError || confirmError)?.message || "Transaction could not be submitted.",
      );
    }
  }, [isProgressOpen, isSigning, isConfirming, isSuccess, signError, confirmError, side, amountValue, price, txHash, toastSuccess, toastError]);

  const openConfirmation = () => {
    if (isTradeValid) {
      setIsConfirmationOpen(true);
    }
  };

  const executeTrade = () => {
    if (!market || market.status !== "open") return;
    setProgressStatus("submitting");
    setIsProgressOpen(true);
    
    // Calculate shares: (amount / price) * 1e18 for ERC-20 decimal conversion
    const calculatedShares = amountValue / price;
    const sharesBigInt = BigInt(Math.floor(calculatedShares * 1e18));
    
    try {
      writeContract({
        address: getMarketMakerAddress(chainId ?? 0),
        abi: MARKET_MAKER_ABI,
        functionName: "buy",
        args: [BigInt(market.id || "1"), BigInt(side === "YES" ? 0 : 1), sharesBigInt],
      });
    } catch (e: any) {
      setProgressStatus("error");
    }
  };

  const handleConfirmTrade = () => {
    setIsConfirmationOpen(false);
    executeTrade();
  };

  const handleRetryTrade = () => {
    resetWrite();
    executeTrade();
  };

  if (isLoadingMarket) {
    return (
      <main className="max-w-4xl mx-auto px-4 py-10 space-y-6">
        <StatsSkeleton count={4} />
        <ChartSkeleton height={300} />
        <ChartSkeleton height={420} />
      </main>
    );
  }

  if (notFound) {
    return (
      <main className="max-w-4xl mx-auto px-4 py-10">
        <div
          className="rounded-xl p-6 text-center"
          style={{ background: "var(--card)", border: "1px solid var(--border)" }}
        >
          <h1 className="text-lg font-semibold" style={{ color: "var(--foreground)" }}>
            Market not found
          </h1>
          <p className="text-sm mt-1" style={{ color: "var(--muted)" }}>
            No market exists with ID #{params.id}.
          </p>
        </div>
      </main>
    );
  }

  if (loadError || !market) {
    return (
      <main className="max-w-4xl mx-auto px-4 py-10">
        <div
          className="rounded-xl p-6 text-center space-y-3"
          style={{ background: "var(--card)", border: "1px solid var(--border)" }}
        >
          <h1 className="text-lg font-semibold" style={{ color: "var(--foreground)" }}>
            Failed to load market
          </h1>
          <p className="text-sm" style={{ color: "var(--muted)" }}>
            {loadError || "Market data is not available."}
          </p>
          <button
            onClick={() => setReloadKey((k) => k + 1)}
            className="px-4 py-2 rounded-lg text-sm font-semibold text-white"
            style={{ background: "#3b82f6" }}
          >
            Retry
          </button>
        </div>
      </main>
    );
  }

  return (
    <main className="max-w-4xl mx-auto px-4 py-10 space-y-6">
      {/* Header */}
      <div className="flex items-start justify-between gap-4 flex-wrap">
        <div>
          <div className="flex items-center gap-2 mb-1">
            <StatusIndicator
              status={market.status}
              resolvedAt={market.resolvedAt ?? undefined}
              outcome={market.outcome === "YES" || market.outcome === "NO" ? market.outcome : undefined}
              variant="full"
            />
            <span className="text-xs" style={{ color: "var(--muted)" }}>Market #{market.id}</span>
          </div>
          <h1 className="text-xl font-semibold" style={{ color: "var(--foreground)" }}>{market.title}</h1>
          <p className="text-sm mt-1" style={{ color: "var(--muted)" }}>{market.description}</p>
        </div>
      </div>

      {/* Stats */}
      <Suspense fallback={<StatsSkeleton count={4} />}>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          {[
            { label: "YES Price", value: formatOdds(market.yesPrice) },
            { label: "Volume", value: formatVolume(market.volume) },
            { label: "Liquidity", value: formatLiquidity(market.liquidity) },
            { label: "Participants", value: market.participants },
          ].map((s) => (
            <div
              key={s.label}
              className="rounded-xl p-4"
              style={{ background: "var(--card)", border: "1px solid var(--border)" }}
            >
              <p className="text-xs mb-1" style={{ color: "var(--muted)" }}>{s.label}</p>
              <p className="text-lg font-semibold" style={{ color: "var(--foreground)" }}>{s.value}</p>
            </div>
          ))}
        </div>
      </Suspense>

      {/* Price chart */}
      <Suspense fallback={<ChartSkeleton height={300} />}>
        <PriceChart marketId={market.id} />
      </Suspense>

      <Suspense fallback={<ChartSkeleton height={420} />}>
        <LiquidityChart marketTitle={market.title} />
      </Suspense>

      {/* Liquidity display */}
      <LiquidityDisplay marketId={market.id} />

      {/* Order Book */}
      <OrderBook marketId={market.id} userAddress={address} />
      {/* AI Analysis */}
      <AnalysisPanel
        marketId={market.id}
        marketTitle={market.title}
        marketDescription={market.description}
        defaultCollapsed={false}
      />

      {/* Market Sentiment (Social + News + Trading) */}
      <MarketSentiment
        marketId={market.id}
        marketTitle={market.title}
        marketDescription={market.description}
        defaultCollapsed={false}
      />

      {/* Event Timeline */}
      <EventTimeline marketId={market.id} />

      {/* Trading interface + Recent trades */}
      <div className="grid sm:grid-cols-2 gap-4">        {/* Trade */}

        <div
          className="rounded-xl p-5 space-y-4"
          style={{ background: "var(--card)", border: "1px solid var(--border)" }}
        >
          <h2 className="font-semibold text-sm" style={{ color: "var(--foreground)" }}>Place Trade</h2>
          {/* Warn the user when the price feed has gone stale */}
          <StalePriceWarning marketId={market.id} />
          <div className="flex rounded-lg overflow-hidden" style={{ border: "1px solid var(--border)" }}>
            {(["YES", "NO"] as const).map((s) => (
              <button
                key={s}
                onClick={() => setSide(s)}
                className="flex-1 py-2 text-sm font-medium transition-colors"
                style={{
                  background: side === s ? (s === "YES" ? "#22c55e" : "#ef4444") : "transparent",
                  color: side === s ? "#fff" : "var(--muted)",
                }}
              >
                {s}
              </button>
            ))}
          </div>
          <div>
            <label className="text-xs mb-1 block" style={{ color: "var(--muted)" }}>Amount (USDC)</label>
            <input
              type="number"
              min="0"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              placeholder="0.00"
              className="w-full rounded-lg px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-blue-500"
              style={{ background: "var(--background)", color: "var(--foreground)", border: "1px solid var(--border)" }}
            />
          </div>
          <div className="flex justify-between text-xs" style={{ color: "var(--muted)" }}>
            <span>Price per share</span><span>{formatTokenAmount(price, "USDC")}</span>
          </div>
          <div className="flex justify-between text-xs" style={{ color: "var(--muted)" }}>
            <span>Estimated shares</span><span>{shares}</span>
          </div>
          {confirmationMessage ? (
            <div className="rounded-2xl border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-900">
              {confirmationMessage}
            </div>
          ) : null}
          {/* Gas fee estimate */}
          <GasEstimator
            compact
            defaultSpeed={gasSpeed}
            onSelect={(speed, estimate) => {
              setGasSpeed(speed);
              setGasEstimate(estimate);
            }}
          />
          {gasEstimate && (
            <div className="flex justify-between text-xs" style={{ color: "var(--muted)" }}>
              <span>Est. gas fee</span>
              <span>
                {gasEstimate.feeUsd > 0
                  ? formatCurrency(gasEstimate.feeUsd < 0.01 ? 0.01 : gasEstimate.feeUsd)
                  : formatTokenAmount(parseFloat(gasEstimate.feeEth), "MNT")}
              </span>
            </div>
          )}
          <button
            disabled={!isTradeValid || market.status !== "open"}
            onClick={openConfirmation}
            className="w-full py-2.5 rounded-lg text-sm font-semibold text-white transition-opacity disabled:opacity-40"
            style={{ background: side === "YES" ? "#22c55e" : "#ef4444" }}
          >
            {market.status === "open" ? `Buy ${getMarketOutcomeLabel(side)}` : "Market closed"}
          </button>
        </div>

        {/* Recent trades */}
        <div
          className="rounded-xl p-5"
          style={{ background: "var(--card)", border: "1px solid var(--border)" }}
        >
          <h2 className="font-semibold text-sm mb-3" style={{ color: "var(--foreground)" }}>Recent Trades</h2>
          <table className="w-full text-xs">
            <thead>
              <tr style={{ color: "var(--muted)" }}>
                <th className="text-left pb-2">Side</th>
                <th className="text-right pb-2">Amount</th>
                <th className="text-right pb-2">Price</th>
                <th className="text-right pb-2">Time</th>
              </tr>
            </thead>
            <tbody>
              {(market.recentTrades ?? []).map((t, i) => (
                <tr key={i} style={{ color: "var(--foreground)", borderTop: "1px solid var(--border)" }}>
                  <td className="py-1.5">
                    <span
                      className="font-semibold"
                      style={{ color: t.side === "YES" ? "#22c55e" : "#ef4444" }}
                    >
                      {t.side}
                    </span>
                  </td>
                  <td className="text-right">{formatCurrency(t.amount)}</td>
                  <td className="text-right">{formatCurrency(t.price)}</td>
                  <td className="text-right" style={{ color: "var(--muted)" }}>{t.time}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <TradeConfirmation
        isOpen={isConfirmationOpen}
        side={side}
        amount={amountValue}
        price={price}
        onClose={() => setIsConfirmationOpen(false)}
        onConfirm={handleConfirmTrade}
      />

      <ExecutionProgress
        isOpen={isProgressOpen}
        onClose={() => {
          setIsProgressOpen(false);
          resetWrite();
        }}
        status={progressStatus}
        hash={txHash}
        error={signError || confirmError}
        onRetry={handleRetryTrade}
        side={side}
        amount={amountValue}
        price={price}
      />
    </main>
  );
}
