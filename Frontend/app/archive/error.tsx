"use client";
import RouteErrorFallback from "../components/ui/RouteErrorFallback";
import { reportError } from "../lib/errorReporter";
export default function ArchiveError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const safeError = reportError(error, { route: "the archive" });
  return <RouteErrorFallback error={safeError} reset={reset} routeName="the archive" />;
}