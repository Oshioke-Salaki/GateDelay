"use client";
import RouteErrorFallback from "../components/ui/RouteErrorFallback";
import { useEffect, useMemo } from "react";
import { reportError, redactErrorMessage } from "@/lib/errorReporting";
export default function ArchiveError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    reportError(error, { route: "the archive" });
  }, [error]);
  const safeError = useMemo(() => {
    const redacted: Error & { digest?: string } = new Error(redactErrorMessage(error.message));
    redacted.digest = error.digest;
    return redacted;
  }, [error]);
  return <RouteErrorFallback error={safeError} reset={reset} routeName="the archive" />;
}
