import { beforeEach, describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import TradePage from "./page";
import { fetchMarketById, MarketNotFoundError, type Market } from "@/lib/marketApi";
const bridge = vi.hoisted(() => ({ address: undefined as string | undefined }));
vi.mock("@/app/components/ConnectKitBridgeContext", () => ({ useConnectKitBridge: () => bridge }));
vi.mock("@/lib/marketApi", async () => ({
  ...await vi.importActual<typeof import("@/lib/marketApi")>("@/lib/marketApi"),
  fetchMarketById: vi.fn(),
}));
vi.mock("@/app/components/trade/TradingInterface", () => ({
  default: ({ market, userAddress }: { market: { name: string }; userAddress?: string }) => (
    <div><h1>{market.name}</h1><span>{userAddress ?? "Wallet disconnected"}</span></div>
  ),
}));
const market: Market = {
  id: "market-1", title: "AA 1234 - JFK to LAX", description: "Flight market", category: "flight",
  status: "open", yesPrice: 0.6, noPrice: 0.4, volume: 100, liquidity: 200, participants: 2,
  createdAt: "2026-01-01T00:00:00Z", resolvedAt: null, outcome: null,
};
beforeEach(() => { vi.clearAllMocks(); bridge.address = undefined; });
describe("TradePage", () => {
  it("loads the requested market from the API without inventing a wallet", async () => {
    vi.mocked(fetchMarketById).mockResolvedValue(market);
    render(<TradePage params={{ id: market.id }} />);
    expect(await screen.findByRole("heading", { name: market.title })).toBeInTheDocument();
    expect(fetchMarketById).toHaveBeenCalledWith(market.id);
    expect(screen.getByText("Wallet disconnected")).toBeInTheDocument();
  });
  it("passes the connected wallet into the trading shell", async () => {
    bridge.address = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    vi.mocked(fetchMarketById).mockResolvedValue(market);
    render(<TradePage params={{ id: market.id }} />);
    expect(await screen.findByText(bridge.address)).toBeInTheDocument();
  });
  it("shows missing markets without a demo fallback", async () => {
    vi.mocked(fetchMarketById).mockRejectedValue(new MarketNotFoundError("missing"));
    render(<TradePage params={{ id: "missing" }} />);
    expect(await screen.findByRole("heading", { name: "Market not found" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Back to Markets" })).toHaveAttribute("href", "/dashboard");
    expect(screen.queryByRole("heading", { name: market.title })).not.toBeInTheDocument();
  });
  it("does not render a trading form for a resolved market", async () => {
    vi.mocked(fetchMarketById).mockResolvedValue({ ...market, status: "resolved" });
    render(<TradePage params={{ id: market.id }} />);
    expect(await screen.findByRole("heading", { name: "Market unavailable" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: market.title })).not.toBeInTheDocument();
  });
});
