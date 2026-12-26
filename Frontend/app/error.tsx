"use client";
// Root-level catch-all — fires when the root layout segment itself throws.
import { useEffect, useMemo } from "react";
import RouteErrorFallback from "./components/ui/RouteErrorFallback";
import { reportError, redactErrorMessage } from "@/lib/errorReporting";

export default function RootError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    reportError(error, { boundary: "root", routeName: "the application" });
  }, [error]);

  const redactedError = useMemo(() => {
    const redacted = new Error(redactErrorMessage(error?.message ?? "Unknown error"));
    redacted.name = error?.name ?? "Error";
    if (error && "digest" in error && error.digest) {
      (redacted as Error & { digest?: string }).digest = error.digest;
    }
    return redacted;
  }, [error]);

  return <RouteErrorFallback error={redactedError} reset={reset} routeName="the application" />;
}