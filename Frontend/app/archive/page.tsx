"use client";
import { useState, useEffect, useCallback, useRef } from "react";
import ArchiveView from "@/components/archive/ArchiveView";
import { MarketListSkeleton } from "@/app/components/ui/Skeleton";
import { AlertCircle, RefreshCw } from "lucide-react";
import { useWalletSession } from "@/hooks/useWalletSession";
import {
  exportTransactionArchive,
  previewTransactionArchive,
  mergeTransactionArchive,
  type ArchivePreviewSummary,
} from "@/lib/archive/transactionArchive";

export interface ArchivedMarket {
  id: string;
  title: string;
  description: string;
  category: string;
  resolvedOutcome: "yes" | "no" | "cancelled";
  resolutionDate: string;
  volume: number;
  participants: number;
  createdAt: string;
  endDate: string;
  finalPrice: number;
}

interface ExportToast {
  id: string;
  kind: "success" | "warning" | "error";
  message: string;
}

export default function ArchivePage() {
  const [markets, setMarkets] = useState<ArchivedMarket[]>([]);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  const { accountKey } = useWalletSession();

  // Controlled export password inputs
  const [exportPassword, setExportPassword] = useState<string>("");
  const [exportPasswordConfirm, setExportPasswordConfirm] = useState<string>("");
  const [isExporting, setIsExporting] = useState<boolean>(false);
  const [isImporting, setIsImporting] = useState<boolean>(false);
  const [toasts, setToasts] = useState<ExportToast[]>([]);

  // Wallet-scoped preview state for imported transaction archives
  const [pendingArchiveFile, setPendingArchiveFile] = useState<File | null>(null);
  const [previewSummary, setPreviewSummary] = useState<ArchivePreviewSummary | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [isPreviewing, setIsPreviewing] = useState<boolean>(false);

  const resetExportPasswords = useCallback(() => {
    setExportPassword("");
    setExportPasswordConfirm("");
  }, []);

  const pushToast = useCallback((kind: ExportToast["kind"], message: string) => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    setToasts((prev) => [...prev, { id, kind, message }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 6000);
  }, []);

  // Clear passwords whenever the wallet/account changes
  const previousAccountKey = useRef<string | null>(accountKey);
  useEffect(() => {
    if (previousAccountKey.current !== accountKey) {
      previousAccountKey.current = accountKey;
      resetExportPasswords();
      setPendingArchiveFile(null);
      setPreviewSummary(null);
      setPreviewError(null);
    }
  }, [accountKey, resetExportPasswords]);

  // Clear passwords on unmount
  useEffect(() => {
    return () => {
      resetExportPasswords();
    };
  }, [resetExportPasswords]);

  const handleExport = useCallback(async () => {
    if (!exportPassword || exportPassword !== exportPasswordConfirm) {
      pushToast("error", "Passwords must match and cannot be empty.");
      return;
    }
    setIsExporting(true);
    try {
      const result = await exportTransactionArchive({ password: exportPassword });
      if (result.cancelled) {
        resetExportPasswords();
        return;
      }
      if (!result.ok) {
        pushToast("error", result.error ?? "Failed to export transaction archive.");
        resetExportPasswords();
        return;
      }
      // Download succeeded
      pushToast("success", "Transaction archive downloaded.");
      // History persistence is reported separately and is nonblocking
      if (!result.historySaved) {
        pushToast(
          "warning",
          result.historyError ??
            "Archive downloaded, but its local history record could not be saved."
        );
      }
      resetExportPasswords();
    } catch (err: unknown) {
      pushToast(
        "error",
        err instanceof Error ? err.message : "Failed to export transaction archive."
      );
      resetExportPasswords();
    } finally {
      setIsExporting(false);
    }
  }, [exportPassword, exportPasswordConfirm, pushToast, resetExportPasswords]);

  const handleCancelExport = useCallback(() => {
    resetExportPasswords();
  }, [resetExportPasswords]);

  const handleArchiveFileSelected = useCallback(async (file: File) => {
    setPendingArchiveFile(file);
    setPreviewSummary(null);
    setPreviewError(null);
    setIsPreviewing(true);
    try {
      const preview = await previewTransactionArchive(file, { accountKey });
      if (!preview.ok) {
        setPreviewError(preview.error ?? "Archive validation failed.");
        return;
      }
      setPreviewSummary(preview.summary);
    } catch (err: unknown) {
      setPreviewError(
        err instanceof Error ? err.message : "Archive validation failed."
      );
    } finally {
      setIsPreviewing(false);
    }
  }, [accountKey]);

  const handleConfirmImport = useCallback(async () => {
    if (!pendingArchiveFile || !previewSummary) return;
    setIsImporting(true);
    try {
      const result = await mergeTransactionArchive(pendingArchiveFile, {
        accountKey,
        expectedSummary: previewSummary,
      });
      if (!result.ok) {
        pushToast("error", result.error ?? "Failed to import transaction archive.");
        return;
      }
      pushToast("success", "Transaction history imported.");
      setPendingArchiveFile(null);
      setPreviewSummary(null);
      setPreviewError(null);
    } catch (err: unknown) {
      pushToast(
        "error",
        err instanceof Error ? err.message : "Failed to import transaction archive."
      );
    } finally {
      setIsImporting(false);
    }
  }, [pendingArchiveFile, previewSummary, accountKey, pushToast]);

  const handleCancelImport = useCallback(() => {
    setPendingArchiveFile(null);
    setPreviewSummary(null);
    setPreviewError(null);
  }, []);

  const fetchMarkets = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    try {
      const response = await fetch("/api/archive");
      if (!response.ok) {
        throw new Error(`Failed to fetch archive data (${response.status})`);
      }
      const data = await response.json();
      setMarkets(data.markets || []);
    } catch (err: unknown) {
      const message =
        err instanceof Error ? err.message : "Failed to load archived markets";
      setError(message);
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchMarkets();
  }, [fetchMarkets]);

  return (
    <main className="max-w-6xl mx-auto px-4 py-10 space-y-6" data-testid="archive-page">
      <div>
        <h1
          className="text-3xl font-bold"
          style={{ color: "var(--foreground)" }}
        >
          Market Archive
        </h1>
        <p className="text-sm mt-1" style={{ color: "var(--muted)" }}>
          Browse resolved and inactive markets with performance statistics
        </p>
      </div>

      {isLoading ? (
        <div data-testid="archive-loading">
          <MarketListSkeleton count={5} />
        </div>
      ) : error ? (
        <div
          data-testid="archive-error-container"
          className="rounded-lg p-6 space-y-4 text-center"
          style={{
            background: "var(--card)",
            border: "1px solid #ef4444",
          }}
        >
          <div className="flex items-center justify-center gap-2 text-red-500">
            <AlertCircle size={24} />
            <span className="font-semibold text-base">Error Loading Archive</span>
          </div>
          <p
            data-testid="archive-error-message"
            className="text-sm"
            style={{ color: "var(--muted)" }}
          >
            {error}
          </p>
          <div>
            <button
              data-testid="archive-retry-button"
              onClick={fetchMarkets}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 transition-colors"
            >
              <RefreshCw size={16} />
              Retry Loading
            </button>
          </div>
        </div>
      ) : (
        <ArchiveView markets={markets} />
      )}

      <section
        data-testid="archive-export-section"
        className="rounded-lg p-6 space-y-4"
        style={{ background: "var(--card)", border: "1px solid var(--border)" }}
      >
        <h2 className="text-lg font-semibold" style={{ color: "var(--foreground)" }}>
          Export / Import Transaction Archive
        </h2>

        <div className="space-y-2">
          <label className="block text-sm" style={{ color: "var(--muted)" }}>
            Export password
          </label>
          <input
            data-testid="export-password-input"
            type="password"
            autoComplete="new-password"
            value={exportPassword}
            onChange={(e) => setExportPassword(e.target.value)}
            className="w-full rounded-lg px-3 py-2 text-sm"
            style={{ background: "var(--background)", border: "1px solid var(--border)" }}
          />
          <label className="block text-sm" style={{ color: "var(--muted)" }}>
            Confirm export password
          </label>
          <input
            data-testid="export-password-confirm-input"
            type="password"
            autoComplete="new-password"
            value={exportPasswordConfirm}
            onChange={(e) => setExportPasswordConfirm(e.target.value)}
            className="w-full rounded-lg px-3 py-2 text-sm"
            style={{ background: "var(--background)", border: "1px solid var(--border)" }}
          />
          <div className="flex gap-2">
            <button
              data-testid="export-archive-button"
              onClick={handleExport}
              disabled={isExporting}
              className="px-4 py-2 rounded-lg text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-50"
            >
              {isExporting ? "Exporting..." : "Export Archive"}
            </button>
            <button
              data-testid="cancel-export-button"
              onClick={handleCancelExport}
              className="px-4 py-2 rounded-lg text-sm font-medium"
              style={{ border: "1px solid var(--border)", color: "var(--foreground)" }}
            >
              Cancel
            </button>
          </div>
        </div>

        <div className="space-y-2">
          <label className="block text-sm" style={{ color: "var(--muted)" }}>
            Import transaction archive
          </label>
          <input
            data-testid="import-archive-input"
            type="file"
            accept=".json,application/json"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) {
                void handleArchiveFileSelected(file);
              }
            }}
            className="w-full text-sm"
          />
          {isPreviewing && (
            <p data-testid="archive-preview-loading" className="text-sm" style={{ color: "var(--muted)" }}>
              Validating archive...
            </p>
          )}
          {previewError && (
            <p data-testid="archive-preview-error" className="text-sm text-red-500">
              {previewError}
            </p>
          )}
          {previewSummary && (
            <div
              data-testid="archive-preview-summary"
              className="rounded-lg p-4 space-y-1 text-sm"
              style={{ border: "1px solid var(--border)" }}
            >
              <p style={{ color: "var(--foreground)" }}>
                Wallet: {previewSummary.walletAddress}
              </p>
              <p style={{ color: "var(--foreground)" }}>
                Chain: {previewSummary.chain}
              </p>
              <p style={{ color: "var(--foreground)" }}>
                Date range: {previewSummary.dateFrom} – {previewSummary.dateTo}
              </p>
              <p style={{ color: "var(--foreground)" }}>
                Records: {previewSummary.recordCount}
              </p>
              <div className="flex gap-2 pt-2">
                <button
                  data-testid="confirm-import-button"
                  onClick={handleConfirmImport}
                  disabled={isImporting}
                  className="px-4 py-2 rounded-lg text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-50"
                >
                  {isImporting ? "Importing..." : "Confirm Import"}
                </button>
                <button
                  data-testid="cancel-import-button"
                  onClick={handleCancelImport}
                  className="px-4 py-2 rounded-lg text-sm font-medium"
                  style={{ border: "1px solid var(--border)", color: "var(--foreground)" }}
                >
                  Cancel
                </button>
              </div>
            </div>
          )}
        </div>
      </section>

      <div
        data-testid="archive-toasts"
        className="fixed bottom-4 right-4 space-y-2 z-50"
        aria-live="polite"
      >
        {toasts.map((toast) => (
          <div
            key={toast.id}
            data-testid={`archive-toast-${toast.kind}`}
            className="rounded-lg px-4 py-2 text-sm shadow-lg"
            style={{
              background: "var(--card)",
              border:
                toast.kind === "success"
                  ? "1px solid #22c55e"
                  : toast.kind === "warning"
                  ? "1px solid #f59e0b"
                  : "1px solid #ef4444",
              color: "var(--foreground)",
            }}
          >
            {toast.message}
          </div>
        ))}
      </div>
    </main>
  );
}
