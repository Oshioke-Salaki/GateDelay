"use client";

import React, { useState, useEffect, useCallback, useRef } from "react";
import { useAccount } from "wagmi";
import { useToast } from "../../hooks/useToast";
import { useSettings } from "../../hooks/useSettings";
import { ErrorBoundary } from "../../app/components/ui/ErrorBoundary";
import { isParticleConnectKitConfigured } from "../../lib/walletDetection";
import { useCanonicalTrading } from "@/hooks/useCanonicalTrading";
import { searchMarkets } from "@/lib/marketApi";
import { useQuery } from "@tanstack/react-query";
import { truncateTxHash, explorerTxUrl } from "../../lib/txUtils";
import { 
  Zap, 
  Loader2, 
  CheckCircle2, 
  XCircle, 
  ArrowUpRight, 
  TrendingUp, 
  TrendingDown, 
  Clock, 
  ChevronDown, 
  Search, 
  Wallet,
  Settings
} from "lucide-react";
import { motion, AnimatePresence } from "framer-motion";

// ─── Contract Configuration ──────────────────────────────────────────────────

// ─── Market Definitions & Cache ──────────────────────────────────────────────

export interface QuickTradeMarket {
  id: string;
  title: string;
  yesPrice: number;
  noPrice: number;
  volume: number;
  status: "open" | "closed" | "resolved";
}

const LOCAL_STORAGE_KEY = "gate_delay_quick_trade_recent_markets";

const getRecentMarkets = (): QuickTradeMarket[] => {
  if (typeof window === "undefined") return [];
  try {
    const cached = localStorage.getItem(LOCAL_STORAGE_KEY);
    if (cached) {
      const parsed = JSON.parse(cached) as QuickTradeMarket[];
      if (parsed && parsed.length > 0) {
        return parsed;
      }
    }
  } catch (e) {
    console.error("Failed to load cached markets", e);
  }
  return [];
};

const saveRecentMarket = (market: QuickTradeMarket) => {
  try {
    const current = getRecentMarkets();
    const filtered = current.filter((m) => m.id !== market.id);
    const updated = [market, ...filtered].slice(0, 5);
    localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(updated));
  } catch (e) {
    console.error("Failed to cache market", e);
  }
};

// ─── Exact Decimal / WAD Arithmetic ──────────────────────────────────────────

const WAD = 10n ** 18n;

/** Format a WAD bigint as a decimal string with the given precision. */
const formatWad = (value: bigint, decimals = 2): string => {
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const whole = abs / WAD;
  const fraction = (abs % WAD).toString().padStart(18, "0").slice(0, decimals);
  const result = decimals > 0 ? `${whole}.${fraction}` : `${whole}`;
  return negative ? `-${result}` : result;
};

// ─── Coordinated Store (State Synchronization) ───────────────────────────────

export type TradeExecutionState = {
  status: "idle" | "submitting" | "confirming" | "success" | "error";
  phase?: "approving" | "trading";
  approvalTxHash?: `0x${string}`;
  approvalConfirmed?: boolean;
  activeMarketId?: string;
  activeSide?: "YES" | "NO";
  activeAmount?: number;
  txHash?: `0x${string}`;
  error?: Error | null;
  errorMessage?: string;
};

type Listener = (state: TradeExecutionState) => void;

class QuickTradeStore {
  private state: TradeExecutionState = { status: "idle" };
  private listeners = new Set<Listener>();

  getState() {
    return this.state;
  }

  setState(newState: Partial<TradeExecutionState>) {
    this.state = { ...this.state, ...newState };
    this.listeners.forEach((l) => l(this.state));
  }

  subscribe(listener: Listener) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
}

export const quickTradeStore = new QuickTradeStore();

function useQuickTradeState() {
  const [state, setState] = useState<TradeExecutionState>(quickTradeStore.getState());

  useEffect(() => {
    return quickTradeStore.subscribe((newState) => {
      setState(newState);
    });
  }, []);

  return state;
}

// ─── Main Component ──────────────────────────────────────────────────────────

function QuickTradeWidgetInner() {
  const { isConnected } = useAccount();
  const toast = useToast();
  const { settings } = useSettings();
  const globalState = useQuickTradeState();
  const [recentMarkets, setRecentMarkets] = useState<QuickTradeMarket[]>([]);
  const [verifiedMarkets, setVerifiedMarkets] = useState<QuickTradeMarket[]>([]);
  const [selectedMarket, setSelectedMarket] = useState<QuickTradeMarket | null>(null);
  const [amount, setAmount] = useState("50");
  const [isDropdownOpen, setIsDropdownOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [oneClickMode, setOneClickMode] = useState(true);
  const [customSide, setCustomSide] = useState<"YES" | "NO">("YES");
  const [marketsLoading, setMarketsLoading] = useState(true);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const executionLock = useRef(false);
  const trading = useCanonicalTrading(selectedMarket?.id);
  const collateralBalance = trading.availableBalance;
  const isBalanceLoading = trading.balance.isLoading || trading.context.isLoading;
  const isBalanceError = trading.balance.isError || trading.context.isError;
  const configError = catalogError ?? trading.context.error?.message ?? null;

  useEffect(() => {
    let cancelled = false;
    searchMarkets({ status: "open", pageSize: 100 }).then(result => {
      if (cancelled) return;
      const markets: QuickTradeMarket[] = result.markets.filter(m => m.status === "open").map(m => ({
        id: m.id, title: m.title, yesPrice: m.yesPrice, noPrice: m.noPrice, volume: m.volume, status: "open",
      }));
      setVerifiedMarkets(markets);
      const cachedIds = new Set(getRecentMarkets().map(m => m.id));
      const recent = markets.filter(m => cachedIds.has(m.id));
      setRecentMarkets(recent);
      setSelectedMarket(recent[0] ?? markets[0] ?? null);
      if (!markets.length) setCatalogError("No open markets are available.");
    }).catch((error: unknown) => {
      if (!cancelled) setCatalogError(error instanceof Error ? error.message : "Markets unavailable");
    }).finally(() => { if (!cancelled) setMarketsLoading(false); });
    return () => { cancelled = true; };
  }, []);

  const parsedAmount = Number(amount) || 0;
  const price = selectedMarket ? (customSide === "YES" ? selectedMarket.yesPrice : selectedMarket.noPrice) : 0;
  const preview = useQuery({
    queryKey: ["quick-trade-preview", selectedMarket?.id, customSide, amount, trading.context.data?.chainId],
    enabled: !!trading.context.data && parsedAmount > 0,
    queryFn: () => trading.quoteBudget(customSide === "YES" ? 0n : 1n, trading.parseAmount(amount)),
    retry: false,
  });
  const estShares = preview.data !== undefined ? formatWad(preview.data, 2) : "—";
  const canTrade = !!trading.context.data && !!selectedMarket && !marketsLoading;
  const isBusy = globalState.status === "submitting" || globalState.status === "confirming";
  const isActiveExecution = globalState.status !== "idle";
  const filteredMarkets = verifiedMarkets.filter(m => m.title.toLowerCase().includes(searchQuery.toLowerCase()));

  const handleExecuteTrade = useCallback(async (side: "YES" | "NO", tradeAmount: number) => {
    if (executionLock.current) return;
    if (!isConnected || !canTrade || !selectedMarket) {
      toast.error("Trading unavailable", configError ?? "Connect your wallet to the market network"); return;
    }
    if (!Number.isFinite(tradeAmount) || tradeAmount <= 0 || collateralBalance === undefined || isBalanceError || isBalanceLoading || tradeAmount > collateralBalance) {
      toast.error("Invalid amount", "Enter an amount within your available collateral balance"); return;
    }
    if (settings.trading.confirmTransactions && !confirm("Buy " + side + " shares with " + tradeAmount + " collateral tokens?")) return;
    executionLock.current = true;
    quickTradeStore.setState({ status: "submitting", activeMarketId: selectedMarket.id, activeSide: side, activeAmount: tradeAmount, error: null, errorMessage: "" });
    try {
      const outcome = side === "YES" ? 0n : 1n;
      const budget = trading.parseAmount(String(tradeAmount));
      const shares = await trading.quoteBudget(outcome, budget);
      const hash = await trading.execute("buy", outcome, shares, settings.trading.defaultSlippage, budget);
      saveRecentMarket(selectedMarket); setRecentMarkets(getRecentMarkets());
      quickTradeStore.setState({ status: "success", txHash: hash });
      toast.success("Quick Trade Executed", "The trade was confirmed on-chain.");
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : "Trade failed";
      quickTradeStore.setState({ status: "error", errorMessage: message });
      toast.error("Quick Trade Failed", message);
    } finally { executionLock.current = false; }
  }, [isConnected, canTrade, selectedMarket, configError, collateralBalance, isBalanceError, isBalanceLoading, settings.trading.confirmTransactions, settings.trading.defaultSlippage, trading, toast]);
  useEffect(() => {
    if (trading.phase === "idle") return;
    quickTradeStore.setState({ status: trading.phase === "confirming" ? "confirming" : "submitting",
      phase: trading.phase === "approving" ? "approving" : "trading" });
  }, [trading.phase]);
  const handlePresetClick = (side: "YES" | "NO", value: number) => {
    if (oneClickMode) void handleExecuteTrade(side, value);
    else { setAmount(String(value)); setCustomSide(side); }
  };
  const handleDismiss = () => {
    if (executionLock.current) return;
    quickTradeStore.setState({ status: "idle", phase: undefined, approvalTxHash: undefined, approvalConfirmed: false });
  };

  return (
    <div 
      className="rounded-3xl p-5 shadow-2xl relative overflow-hidden transition-all duration-300"
      style={{
        background: "var(--card)",
        border: "1px solid var(--border)",
        color: "var(--foreground)"
      }}
    >
      {/* Background radial highlight */}
      <div className="absolute -right-20 -top-20 -z-10 w-44 h-44 rounded-full bg-blue-500/10 blur-3xl pointer-events-none" />
      <div className="absolute -left-20 -bottom-20 -z-10 w-44 h-44 rounded-full bg-purple-500/10 blur-3xl pointer-events-none" />

      {/* Widget Header */}
      <div className="flex items-center justify-between mb-4 border-b pb-3" style={{ borderColor: "var(--border)" }}>
        <div className="flex items-center gap-2">
          <div className="rounded-lg p-1.5 bg-blue-500/10 text-blue-500">
            <Zap size={18} className="animate-pulse" />
          </div>
          <div>
            <h3 className="font-bold text-sm leading-tight">Quick Trade</h3>
            <p className="text-[10px]" style={{ color: "var(--muted)" }}>Pre-configured parameters</p>
          </div>
        </div>

        {/* Action Toggle */}
        <div className="flex items-center gap-2">
          <span className="text-[10px] font-medium hidden sm:inline" style={{ color: "var(--muted)" }}>One-Click</span>
          <button 
            onClick={() => setOneClickMode(!oneClickMode)}
            className={`w-9 h-5 rounded-full p-0.5 transition-colors relative flex items-center ${oneClickMode ? "bg-blue-600" : "bg-zinc-300 dark:bg-zinc-800"}`}
            aria-label="Toggle One-Click Mode"
            title="Toggle One-Click Mode"
          >
            <motion.div 
              layout 
              className="w-4 h-4 rounded-full bg-white shadow-md"
              animate={{ x: oneClickMode ? 16 : 0 }}
            />
          </button>
        </div>
      </div>

      {/* Dropdown for Selection */}
      <div className="relative mb-4">
        <label className="text-[10px] uppercase tracking-wider font-semibold block mb-1.5" style={{ color: "var(--muted)" }}>
          Select Asset / Market
        </label>
        <button
          onClick={() => !isBusy && verifiedMarkets.length > 0 && setIsDropdownOpen(!isDropdownOpen)}
          disabled={isBusy || marketsLoading || verifiedMarkets.length === 0}
          className="w-full flex items-center justify-between rounded-xl px-3 py-2 text-xs font-semibold transition-all border outline-none hover:bg-black/5 dark:hover:bg-white/5 disabled:opacity-50"
          style={{
            background: "var(--background)",
            borderColor: "var(--border)",
            color: "var(--foreground)"
          }}
        >
          <span className="truncate max-w-[85%]">
            {marketsLoading
              ? "Loading verified markets..."
              : selectedMarket
                ? selectedMarket.title
                : "No verified markets available"}
          </span>
          <ChevronDown size={14} className={`transition-transform duration-200 ${isDropdownOpen ? "rotate-180" : ""}`} />
        </button>

        {isDropdownOpen && (
          <>
            {/* Backdrop click dismisser */}
            <div className="fixed inset-0 z-10" onClick={() => setIsDropdownOpen(false)} />
            
            <div 
              className="absolute z-20 top-full left-0 w-full mt-1.5 rounded-xl shadow-2xl overflow-hidden border max-h-60 overflow-y-auto"
              style={{
                background: "var(--card)",
                borderColor: "var(--border)"
              }}
            >
              {/* Search input inside dropdown */}
              <div className="p-2 border-b flex items-center gap-1.5 bg-black/5 dark:bg-white/5" style={{ borderColor: "var(--border)" }}>
                <Search size={12} className="text-zinc-400" />
                <input 
                  type="text" 
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Filter assets..."
                  className="w-full text-xs outline-none bg-transparent"
                />
              </div>

              {/* Cached Recent Section */}
              {recentMarkets.length > 0 && searchQuery === "" && (
                <div className="py-1">
                  <div className="px-3 py-0.5 text-[9px] font-bold text-zinc-400 flex items-center gap-1">
                    <Clock size={10} /> RECENTLY SELECTED
                  </div>
                  {recentMarkets.map((m) => (
                    <button
                      key={`recent-${m.id}`}
                      onClick={() => {
                        setSelectedMarket(m);
                        setIsDropdownOpen(false);
                      }}
                      className="w-full text-left px-4 py-1.5 text-xs hover:bg-blue-600/10 transition-colors flex items-center justify-between"
                    >
                      <span className="truncate">{m.title}</span>
                      <span className="font-mono text-[10px] text-zinc-400">#{m.id}</span>
                    </button>
                  ))}
                  <div className="border-b my-1" style={{ borderColor: "var(--border)" }} />
                </div>
              )}

              {/* Markets List */}
              <div className="py-1">
                {filteredMarkets.length === 0 ? (
                  <p className="px-4 py-2 text-xs text-zinc-500">No assets found</p>
                ) : (
                  filteredMarkets.map((m) => (
                    <button
                      key={m.id}
                      onClick={() => {
                        setSelectedMarket(m);
                        setIsDropdownOpen(false);
                      }}
                      className="w-full text-left px-4 py-1.5 text-xs hover:bg-blue-600/10 transition-colors flex items-center justify-between"
                    >
                      <span className="truncate">{m.title}</span>
                      <span className="font-semibold text-[10px] text-zinc-400">{`${(m.yesPrice * 100).toFixed(0)}¢ YES`}</span>
                    </button>
                  ))
                )}
              </div>
            </div>
          </>
        )}
      </div>

      {/* Configuration / availability notice */}
      {!marketsLoading && !canTrade && (
        <div
          data-testid="quick-trade-disabled"
          className="mb-4 rounded-2xl border p-3 text-[11px] leading-relaxed"
          style={{ background: "var(--background)", borderColor: "rgba(239,68,68,0.3)", color: "var(--muted)" }}
        >
          {configError ?? "Verified market configuration is unavailable. Trading is disabled."}
        </div>
      )}

      {/* Market Mini Pricing Stats */}
      <div className="grid grid-cols-2 gap-2 mb-4 p-2.5 rounded-2xl bg-black/5 dark:bg-white/5 border border-zinc-100 dark:border-zinc-800 text-xs">
        <div>
          <div className="text-[9px] uppercase tracking-wider font-semibold text-zinc-400 flex items-center gap-1">
            <TrendingUp size={10} className="text-green-500" /> YES Share Price
          </div>
          <span className="font-bold text-sm text-green-500">
            {selectedMarket ? `${(selectedMarket.yesPrice * 100).toFixed(0)}¢` : "—"}
          </span>
        </div>
        <div>
          <div className="text-[9px] uppercase tracking-wider font-semibold text-zinc-400 flex items-center gap-1">
            <TrendingDown size={10} className="text-red-500" /> NO Share Price
          </div>
          <span className="font-bold text-sm text-red-500">
            {selectedMarket ? `${(selectedMarket.noPrice * 100).toFixed(0)}¢` : "—"}
          </span>
        </div>
      </div>

      {/* Coordinated Transaction Overlay / Status Display */}
      <AnimatePresence mode="wait">
        {isActiveExecution ? (
          <motion.div
            key="execution-feedback"
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -10 }}
            className="rounded-2xl border p-4 mb-4 text-xs space-y-3"
            style={{
              background: "var(--background)",
              borderColor: 
                globalState.status === "success" 
                  ? "rgba(34,197,94,0.3)" 
                  : globalState.status === "error" 
                    ? "rgba(239,68,68,0.3)" 
                    : "rgba(124,58,237,0.3)"
            }}
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 font-bold">
                {isBusy && <Loader2 size={14} className="animate-spin text-purple-600" />}
                {globalState.status === "success" && <CheckCircle2 size={14} className="text-emerald-500" />}
                {globalState.status === "error" && <XCircle size={14} className="text-rose-500" />}
                <span>
                  {globalState.status === "submitting" &&
                    (globalState.phase === "approving" ? "Approving Collateral..." : "Submitting...")}
                  {globalState.status === "confirming" &&
                    (globalState.phase === "approving"
                      ? globalState.approvalConfirmed
                        ? "Approval Confirmed"
                        : "Confirming Approval..."
                      : "Confirming Trade...")}
                  {globalState.status === "success" && "Trade Confirmed"}
                  {globalState.status === "error" &&
                    (globalState.phase === "approving" ? "Approval Failed" : "Execution Failed")}
                </span>
              </div>

              {!isBusy && (
                <button 
                  onClick={handleDismiss}
                  className="px-2 py-0.5 rounded bg-zinc-200 dark:bg-zinc-800 font-semibold text-[10px]"
                >
                  Dismiss
                </button>
              )}
            </div>

            <p style={{ color: "var(--muted)" }}>
              {isBusy &&
                (globalState.phase === "approving"
                  ? globalState.approvalConfirmed
                    ? "Approval confirmed. Submitting trade..."
                    : `Approving collateral for $${globalState.activeAmount} USDC. Confirm wallet...`
                  : `Buying $${globalState.activeAmount} of ${globalState.activeSide} shares. Confirm wallet...`)}
              {globalState.status === "success" && `Completed buying $${globalState.activeAmount} of ${globalState.activeSide} shares.`}
              {globalState.status === "error" && globalState.errorMessage}
            </p>

            {globalState.approvalTxHash && (
              <div className="pt-2 border-t flex justify-between items-center text-[10px]" style={{ borderColor: "var(--border)" }}>
                <span className="font-mono text-zinc-400 truncate max-w-[60%]">
                  Approval: {truncateTxHash(globalState.approvalTxHash)}
                </span>
                <a
                  href={explorerTxUrl(globalState.approvalTxHash)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center gap-0.5 text-blue-500 hover:underline"
                >
                  Explorer <ArrowUpRight size={10} />
                </a>
              </div>
            )}

            {globalState.txHash && (
              <div className="pt-2 border-t flex justify-between items-center text-[10px]" style={{ borderColor: "var(--border)" }}>
                <span className="font-mono text-zinc-400 truncate max-w-[60%]">
                  Trade: {truncateTxHash(globalState.txHash)}
                </span>
                <a
                  href={explorerTxUrl(globalState.txHash)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center gap-0.5 text-blue-500 hover:underline"
                >
                  Explorer <ArrowUpRight size={10} />
                </a>
              </div>
            )}
          </motion.div>
        ) : null}
      </AnimatePresence>

      {/* Preset Action Buttons (One-Click Orders) */}
      <div className="mb-4">
        <label className="text-[10px] uppercase tracking-wider font-semibold block mb-2" style={{ color: "var(--muted)" }}>
          {oneClickMode ? "One-Click Execution" : "Select Preset Details"}
        </label>
        
        <div className="grid grid-cols-2 gap-3">
          {/* YES presets */}
          <div className="space-y-1.5">
            <span className="text-[9px] font-bold text-green-500 uppercase block tracking-wider">Buy YES</span>
            {[10, 50, 100].map((amt) => {
              return (
                <button
                  key={`yes-${amt}`}
                  disabled={isBusy || !canTrade}
                  onClick={() => handlePresetClick("YES", amt)}
                  className="w-full py-1.5 px-2 rounded-xl text-xs font-semibold text-green-600 dark:text-green-400 border border-green-500/20 bg-green-500/5 hover:bg-green-500/15 transition-all disabled:opacity-50 flex items-center justify-between"
                >
                  <span>${amt}</span>
                  <span className="text-[9px] opacity-75 font-normal">
                    Quote on selection
                  </span>
                </button>
              );
            })}
          </div>

          {/* NO presets */}
          <div className="space-y-1.5">
            <span className="text-[9px] font-bold text-red-500 uppercase block tracking-wider">Buy NO</span>
            {[10, 50, 100].map((amt) => {
              return (
                <button
                  key={`no-${amt}`}
                  disabled={isBusy || !canTrade}
                  onClick={() => handlePresetClick("NO", amt)}
                  className="w-full py-1.5 px-2 rounded-xl text-xs font-semibold text-red-600 dark:text-red-400 border border-red-500/20 bg-red-500/5 hover:bg-red-500/15 transition-all disabled:opacity-50 flex items-center justify-between"
                >
                  <span>${amt}</span>
                  <span className="text-[9px] opacity-75 font-normal">
                    Quote on selection
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Manual Amount / Execute section */}
      <div className="pt-3 border-t space-y-3" style={{ borderColor: "var(--border)" }}>
        <div className="flex gap-2">
          <div className="flex-1">
            <label className="text-[10px] uppercase font-semibold block mb-1" style={{ color: "var(--muted)" }}>
              Custom Amount (USDC)
            </label>
            <div className="relative">
              <input
                type="number"
                min="0.01"
                step="any"
                value={amount}
                disabled={isBusy || !canTrade}
                onChange={(e) => setAmount(e.target.value)}
                placeholder="0.00"
                className="w-full rounded-xl px-3 py-2 text-xs outline-none border transition-colors disabled:opacity-50"
                style={{
                  background: "var(--background)",
                  borderColor: "var(--border)",
                  color: "var(--foreground)"
                }}
              />
              <span className="absolute right-3 top-1/2 -translate-y-1/2 text-[10px] text-zinc-400 font-bold">USDC</span>
            </div>
          </div>

          <div className="w-1/3">
            <label className="text-[10px] uppercase font-semibold block mb-1" style={{ color: "var(--muted)" }}>
              Side
            </label>
            <div className="flex rounded-xl overflow-hidden border" style={{ borderColor: "var(--border)", background: "var(--background)" }}>
              {(["YES", "NO"] as const).map((s) => (
                <button
                  key={s}
                  type="button"
                  disabled={isBusy || !canTrade}
                  onClick={() => setCustomSide(s)}
                  className="flex-1 py-2 text-xs font-bold transition-all disabled:opacity-50"
                  style={{
                    background: customSide === s ? (s === "YES" ? "#22c55e" : "#ef4444") : "transparent",
                    color: customSide === s ? "#fff" : "var(--muted)"
                  }}
                >
                  {s}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Calculations */}
        <div className="space-y-1.5 p-3 rounded-2xl bg-black/5 dark:bg-white/5 border border-zinc-100 dark:border-zinc-800 text-[10px]">
          <div className="flex justify-between items-center text-zinc-400">
            <span>Price Per Share</span>
            <span className="font-semibold text-zinc-700 dark:text-zinc-300">{price.toFixed(2)} USDC</span>
          </div>
          <div className="flex justify-between items-center text-zinc-400">
            <span>Estimated Shares</span>
            <span className="font-bold text-zinc-700 dark:text-zinc-300">{estShares}</span>
          </div>
          <div className="flex justify-between items-center text-zinc-400">
            <span>Slippage Tolerance</span>
            <span className="font-semibold text-zinc-700 dark:text-zinc-300">{settings?.trading?.defaultSlippage ?? 0.5}%</span>
          </div>
        </div>

        {/* Account balance context */}
        <div className="flex justify-between items-center text-[10px] px-1" style={{ color: "var(--muted)" }}>
          <span className="flex items-center gap-1"><Wallet size={10} /> Available Balance:</span>
          <span className="font-bold">
            {!isConnected
              ? "—"
              : isBalanceLoading
                ? "Loading..."
                : isBalanceError || collateralBalance === undefined
                  ? "Unavailable"
                  : `${collateralBalance.toLocaleString(undefined, { maximumFractionDigits: 2 })} USDC`}
          </span>
        </div>

        {/* Submit manual trade */}
        <button
          disabled={isBusy || !canTrade || parsedAmount <= 0}
          onClick={() => handleExecuteTrade(customSide, parsedAmount)}
          className="w-full py-2.5 rounded-xl text-xs font-bold text-white transition-opacity disabled:opacity-40 flex items-center justify-center gap-1.5"
          style={{ background: customSide === "YES" ? "#22c55e" : "#ef4444" }}
        >
          {isBusy ? (
            <>
              <Loader2 size={12} className="animate-spin" />
              Processing...
            </>
          ) : !canTrade ? (
            "Trading Disabled"
          ) : (
            `Execute ${customSide} Trade`
          )}
        </button>
      </div>
    </div>
  );
}

// ─── Export wrapped with ErrorBoundary ───────────────────────────────────────

function QuickTradeWidgetGate() {
  if (!isParticleConnectKitConfigured()) {
    return (
      <div
        data-testid="quick-trade-wallet-required"
        className="rounded-xl px-5 py-4 text-sm"
        style={{ background: "var(--card)", border: "1px solid var(--border)", color: "var(--foreground)" }}
      >
        <p className="font-medium">Quick trade needs a wallet provider</p>
        <p className="mt-2 text-xs leading-relaxed" style={{ color: "var(--muted)" }}>
          Wagmi hooks in this widget require Particle ConnectKit. Set{" "}
          <code>NEXT_PUBLIC_PROJECT_ID</code>, <code>NEXT_PUBLIC_CLIENT_KEY</code>, and{" "}
          <code>NEXT_PUBLIC_APP_ID</code> in <code>Frontend/.env.local</code> (see{" "}
          <code>CONTRIBUTING.md</code>), then use Connect Wallet in the navbar.
        </p>
      </div>
    );
  }

  return <QuickTradeWidgetInner />;
}

export default function QuickTradeWidget() {
  return (
    <ErrorBoundary level="component" showDetails>
      <QuickTradeWidgetGate />
    </ErrorBoundary>
  );
}
