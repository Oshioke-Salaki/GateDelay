"use client";
import { useCallback, useRef, useState } from "react";
import { useAccount, usePublicClient, useSendTransaction, useSignMessage } from "wagmi";
import { useQuery } from "@tanstack/react-query";
import { encodeFunctionData, formatUnits, parseAbi, parseUnits, zeroAddress, type Address } from "viem";
import { fetchMarketById } from "@/lib/marketApi";
import { getMarketMakerAddress, recordPositionExecution } from "@/lib/portfolioApi";
import { useTransactionTracker } from "./useTransactionTracker";
const makerAbi = parseAbi([
 "function collateral() view returns (address)",
 "function getMarketIdForFactoryMarket(address market) view returns (uint256)",
 "function getFactoryMarket(uint256 marketId) view returns (address)",
 "function getCostToBuy(uint256 marketId,uint256 outcome,uint256 shares) view returns (uint256)",
 "function getProceedsToSell(uint256 marketId,uint256 outcome,uint256 shares) view returns (uint256)",
 "function positions(address user,uint256 marketId,uint256 outcome) view returns (uint256)",
]);
const tokenAbi = parseAbi(["function decimals() view returns (uint8)", "function balanceOf(address user) view returns (uint256)", "function allowance(address user,address spender) view returns (uint256)", "function approve(address spender,uint256 amount) returns (bool)"]);
const executionAbi = parseAbi(["function buy(uint256 outcome,uint256 shares,uint256 maxCost) returns (uint256)", "function sell(uint256 outcome,uint256 shares,uint256 minProceeds) returns (uint256)"]);
export function useCanonicalTrading(catalogId?: string) {
 const { address, chainId, isConnected } = useAccount();
 const client = usePublicClient();
 const { sendTransactionAsync } = useSendTransaction();
 const { signMessageAsync } = useSignMessage();
 const { addTransaction } = useTransactionTracker();
 const [phase, setPhase] = useState<"idle" | "approving" | "trading" | "confirming">("idle");
 const lock = useRef(false);
 const context = useQuery({ queryKey: ["canonical-trading", catalogId, chainId], enabled: !!client && !!catalogId && !!chainId, retry: false,
  queryFn: async () => {
   if (!client || !catalogId || !chainId) throw new Error("Connect a supported network");
   const market = await fetchMarketById(catalogId);
   if (market.status !== "open" && market.status !== "active") throw new Error("Market is not open");
   if (market.deployment?.chainId && market.deployment.chainId !== chainId) throw new Error("Switch to the market network");
   const maker = getMarketMakerAddress(chainId);
   const factoryAddress = market.deployment?.contractAddress;
   if (!/^\d+$/.test(catalogId) && !factoryAddress) throw new Error("Canonical market identity unavailable");
   const marketId = /^\d+$/.test(catalogId) ? BigInt(catalogId) : await client.readContract({ address: maker, abi: makerAbi, functionName: "getMarketIdForFactoryMarket", args: [factoryAddress as Address] });
   const [token, execution] = await Promise.all([
    client.readContract({ address: maker, abi: makerAbi, functionName: "collateral" }),
    client.readContract({ address: maker, abi: makerAbi, functionName: "getFactoryMarket", args: [marketId] }),
   ]);
   if (execution === zeroAddress) throw new Error("Market has no configured route with slippage protection");
   const decimals = await client.readContract({ address: token, abi: tokenAbi, functionName: "decimals" });
   if (decimals > 18) throw new Error("Unsupported collateral precision");
   return { maker, marketId, token, execution, decimals, chainId };
  } });
 const balance = useQuery({ queryKey: ["trade-balance", address, chainId, context.data?.token], enabled: !!client && !!address && !!context.data,
  queryFn: async () => { if (!client || !address || !context.data) throw new Error("Balance unavailable");
   return client.readContract({ address: context.data.token, abi: tokenAbi, functionName: "balanceOf", args: [address] }); } });
 const holdings = useQuery({ queryKey: ["trade-holdings", address, chainId, catalogId, context.data?.maker], enabled: !!client && !!address && !!context.data,
  queryFn: async () => { if (!client || !address || !context.data) throw new Error("Holdings unavailable");
   const c = context.data;
   return Promise.all([0n, 1n].map(outcome => client.readContract({ address: c.maker, abi: makerAbi, functionName: "positions", args: [address, c.marketId, outcome] }))); } });
 const quote = useCallback(async (side: "buy" | "sell", outcome: bigint, shares: bigint) => {
  if (!client || !context.data) throw new Error("Market configuration unavailable");
  return client.readContract({ address: context.data.maker, abi: makerAbi, functionName: side === "buy" ? "getCostToBuy" : "getProceedsToSell", args: [context.data.marketId, outcome, shares] });
 }, [client, context.data]);
 const quoteBudget = useCallback(async (outcome: bigint, budget: bigint) => {
  if (!context.data || budget <= 0n) throw new Error("Invalid trade budget");
  let low = 0n;
  let high = budget * 10n ** BigInt(18 - context.data.decimals);
  for (let i = 0; i < 20; i++) { if (await quote("buy", outcome, high) > budget) break; low = high; high *= 2n; }
  for (let i = 0; i < 48 && high - low > 1n; i++) { const mid = (low + high) / 2n; if (await quote("buy", outcome, mid) <= budget) low = mid; else high = mid; }
  if (low === 0n) throw new Error("Amount is too small");
  return low;
 }, [context.data, quote]);
 const execute = useCallback(async (side: "buy" | "sell", outcome: bigint, shares: bigint, tolerance: number, budget?: bigint, approvedBound?: bigint) => {
  if (lock.current) throw new Error("A transaction is already in progress");
  if (!client || !address || !chainId || !context.data || context.data.chainId !== chainId) throw new Error("Connect the market network");
  if (!Number.isFinite(tolerance) || tolerance < 0 || tolerance > 50 || shares <= 0n) throw new Error("Invalid trade parameters");
  const c = context.data; lock.current = true;
  try {
   const quoted = await quote(side, outcome, shares);
   const bps = BigInt(Math.round(tolerance * 100));
   const bound = side === "buy" ? (quoted * (10000n + bps) + 9999n) / 10000n : quoted * (10000n - bps) / 10000n;
   const limit = approvedBound ?? (budget !== undefined && side === "buy" && budget < bound ? budget : bound);
   if ((side === "buy" && quoted > limit) || (side === "sell" && quoted < limit)) throw new Error("Quote changed beyond the approved limit; review and retry");
   if (side === "buy") {
    const allowance = await client.readContract({ address: c.token, abi: tokenAbi, functionName: "allowance", args: [address, c.execution] });
    if (allowance < limit) {
     setPhase("approving");
     const hash = await sendTransactionAsync({ chainId, to: c.token, data: encodeFunctionData({ abi: tokenAbi, functionName: "approve", args: [c.execution, limit] }) });
     addTransaction(hash, "Collateral approval");
     if ((await client.waitForTransactionReceipt({ hash })).status !== "success") throw new Error("Collateral approval reverted");
    }
   }
   setPhase("trading");
   const hash = await sendTransactionAsync({ chainId, to: c.execution, data: encodeFunctionData({ abi: executionAbi, functionName: side, args: [outcome, shares, limit] }) });
   addTransaction(hash, "Outcome trade"); setPhase("confirming");
   const receipt = await client.waitForTransactionReceipt({ hash, confirmations: 12 });
   if (receipt.status !== "success") throw new Error("Trade reverted");
   await Promise.all([balance.refetch(), holdings.refetch()]);
   await recordPositionExecution({ action: side === "buy" ? "BUY" : "SELL", account: address, chainId, marketId: c.marketId, receipt, signMessage: message => signMessageAsync({ message }) });
   return hash;
  } finally { lock.current = false; setPhase("idle"); }
 }, [client, address, chainId, context.data, quote, sendTransactionAsync, addTransaction, balance.refetch, holdings.refetch, signMessageAsync]);
 return { context, balance, holdings, quote, quoteBudget, execute, phase, isConnected,
  availableBalance: balance.data !== undefined && context.data ? Number(formatUnits(balance.data, context.data.decimals)) : undefined,
  parseAmount: (value: string) => { if (!context.data) throw new Error("Token configuration unavailable"); return parseUnits(value, context.data.decimals); } };
}
