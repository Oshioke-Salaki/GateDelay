import FlightSearchAutocomplete from "./components/FlightSearchAutocomplete";
import Link from "next/link";
import { Suspense } from "react";
import { MarketListSkeleton } from "./components/ui/Skeleton";
import QuickTradeWidget from "../components/trade/QuickTradeWidget";
import { formatOdds, formatVolume } from "@/lib/formatters";
import { Compass, Search } from "lucide-react";

/**
 * Reusable accessible data table for analytics charts.
 * Renders the same series, filters, and units as a chart using proper
 * table semantics (caption, column headers, row headers) so screen reader
 * users get an equivalent tabular alternative.
 */
export type AnalyticsTableColumn = {
  key: string;
  label: string;
  /** Optional unit label appended to the header, e.g. "Volume (USD)" */
  unit?: string;
  align?: "left" | "right" | "center";
};

export type AnalyticsTableRow = Record<string, string | number | null | undefined>;

export type AnalyticsDataTableProps = {
  /** Accessible caption describing the table and its active filters */
  caption: string;
  columns: AnalyticsTableColumn[];
  rows: AnalyticsTableRow[];
  /** Key of the column used as the row header (first column by default) */
  rowHeaderKey?: string;
  /** Optional formatter per column key for consistent unit formatting */
  formatters?: Record<string, (value: string | number | null | undefined) => string>;
  /** Optional description of the active filters applied to the series */
  filtersSummary?: string;
  className?: string;
};

export function AnalyticsDataTable({
  caption,
  columns,
  rows,
  rowHeaderKey,
  formatters,
  filtersSummary,
  className,
}: AnalyticsDataTableProps) {
  const headerKey = rowHeaderKey ?? columns[0]?.key;

  const formatCell = (key: string, value: string | number | null | undefined) => {
    if (value === null || value === undefined) return "—";
    const formatter = formatters?.[key];
    return formatter ? formatter(value) : String(value);
  };

  return (
    <div className={className}>
      <table className="w-full text-sm border-collapse">
        <caption className="text-left text-xs mb-2" style={{ color: "var(--muted)" }}>
          {caption}
          {filtersSummary ? ` — Filters: ${filtersSummary}` : ""}
        </caption>
        <thead>
          <tr style={{ borderBottom: "1px solid var(--border)" }}>
            {columns.map((col) => (
              <th
                key={col.key}
                scope="col"
                className="px-3 py-2 font-semibold"
                style={{
                  color: "var(--foreground)",
                  textAlign: col.align ?? "left",
                }}
              >
                {col.label}
                {col.unit ? ` (${col.unit})` : ""}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, rowIndex) => (
            <tr
              key={rowIndex}
              style={{ borderBottom: "1px solid var(--border)" }}
            >
              {columns.map((col) => {
                const isRowHeader = col.key === headerKey;
                const cellClass = "px-3 py-2";
                const cellStyle = {
                  color: "var(--foreground)",
                  textAlign: col.align ?? "left",
                };
                return isRowHeader ? (
                  <th
                    key={col.key}
                    scope="row"
                    className={cellClass}
                    style={cellStyle}
                  >
                    {formatCell(col.key, row[col.key])}
                  </th>
                ) : (
                  <td key={col.key} className={cellClass} style={cellStyle}>
                    {formatCell(col.key, row[col.key])}
                  </td>
                );
              })}
            </tr>
          ))}
          {rows.length === 0 && (
            <tr>
              <td
                colSpan={columns.length}
                className="px-3 py-4 text-center"
                style={{ color: "var(--muted)" }}
              >
                No data available for the selected filters.
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

/**
 * Toggle wrapper that lets users switch between a chart and its accessible
 * tabular alternative. The table is rendered alongside the chart when
 * "Table" is selected.
 */
export function ChartWithTableToggle({
  chart,
  table,
  label = "Analytics chart",
}: {
  chart: React.ReactNode;
  table: React.ReactNode;
  label?: string;
}) {
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-end gap-2">
        <details className="text-xs" style={{ color: "var(--muted)" }}>
          <summary className="cursor-pointer select-none">
            View data table
          </summary>
          <div className="mt-2">{table}</div>
        </details>
      </div>
      <div role="img" aria-label={label}>
        {chart}
      </div>
    </div>
  );
}

// Replace with a real API call (e.g. fetch /api/markets) once the backend
// market-list endpoint is available.
type HomeMarket = {
  id: string;
  title: string;
  yesPrice: number;
  volume: number;
};

const SAMPLE_MARKETS: HomeMarket[] = [];

export default function Home() {
  return (
    <main className="max-w-5xl mx-auto px-4 py-12 space-y-10">
      {/* Hero */}
      <div className="text-center space-y-3">
        <h1 className="text-3xl font-bold" style={{ color: "var(--foreground)" }}>
          Predict flight outcomes
        </h1>
        <p className="text-base" style={{ color: "var(--muted)" }}>
          Trade YES/NO on flight delays and cancellations, powered by Mantle.
        </p>
      </div>

      {/* Search */}
      <FlightSearchAutocomplete placeholder="Search by flight number (e.g. AA123)…" />

      {/* Main Grid Layout */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-8 items-start">
        {/* Markets (takes 2 cols) */}
        <section className="md:col-span-2 space-y-3">
          <h2 className="text-sm font-semibold tracking-wider uppercase" style={{ color: "var(--muted)" }}>
            ACTIVE MARKETS
          </h2>
          <Suspense fallback={<MarketListSkeleton count={3} />}>
            <div className="space-y-2">
              {SAMPLE_MARKETS.map((m) => (
                <Link
                  key={m.id}
                  href={`/markets/${m.id}`}
                  className="flex items-center justify-between rounded-xl px-5 py-4 transition-opacity hover:opacity-80"
                  style={{ background: "var(--card)", border: "1px solid var(--border)" }}
                >
                  <div>
                    <p className="font-medium text-sm" style={{ color: "var(--foreground)" }}>{m.title}</p>
                    <p className="text-xs mt-0.5" style={{ color: "var(--muted)" }}>
                      Vol: {formatVolume(m.volume)}
                    </p>
                  </div>
                  <div className="text-right">
                    <p className="text-sm font-semibold" style={{ color: "#22c55e" }}>
                      YES {formatOdds(m.yesPrice)}
                    </p>
                    <p className="text-xs" style={{ color: "#ef4444" }}>
                      NO {formatOdds(1 - m.yesPrice)}
                    </p>
                  </div>
                </Link>
              ))}
              {SAMPLE_MARKETS.length === 0 && (
                <div
                  className="rounded-lg border px-5 py-6"
                  style={{ background: "var(--card)", borderColor: "var(--border)" }}
                >
                  <h3 className="font-semibold" style={{ color: "var(--foreground)" }}>
                    No active markets to show yet
                  </h3>
                  <p className="mt-1 text-sm" style={{ color: "var(--muted)" }}>
                    Search for a market or browse the full market list. You can favorite markets to keep them close.
                  </p>
                  <div className="mt-4 flex flex-wrap gap-2">
                    <Link
                      href="/dashboard"
                      className="inline-flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-semibold"
                      style={{ background: "#2563eb", color: "white" }}
                    >
                      <Compass size={15} aria-hidden="true" />
                      Browse markets
                    </Link>
                    <Link
                      href="/markets/search"
                      className="inline-flex items-center gap-2 rounded-lg border px-4 py-2 text-sm font-semibold"
                      style={{ borderColor: "var(--border)", color: "var(--foreground)" }}
                    >
                      <Search size={15} aria-hidden="true" />
                      Search markets
                    </Link>
                  </div>
                </div>
              )}
            </div>
          </Suspense>
        </section>

        {/* Quick Trade Widget (takes 1 col) */}
        <div className="md:col-span-1">
          <QuickTradeWidget />
        </div>
      </div>
    </main>
  );
}
