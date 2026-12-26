"use client";
import { useEffect, useMemo } from "react";
import RouteErrorFallback from "../components/ui/RouteErrorFallback";
import { reportError, redactErrorMessage } from "@/lib/errorReporting";

export default function TransactionsError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    reportError(error, { route: "transaction history" });
  }, [error]);

  const redactedError = useMemo(() => {
    const safeError: Error & { digest?: string } = new Error(redactErrorMessage(error?.message ?? ""));
    if (error?.digest) {
      safeError.digest = error.digest;
    }
    return safeError;
  }, [error]);

  return <RouteErrorFallback error={redactedError} reset={reset} routeName="transaction history" />;
}