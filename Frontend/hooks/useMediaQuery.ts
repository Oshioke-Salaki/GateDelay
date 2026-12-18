"use client";
import { useEffect, useState } from "react";
import { useSettings } from "@/hooks/useSettings";

/**
 * Returns true when the given CSS media query matches.
 * Defaults to `false` on the server (SSR-safe).
 */
export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(false);

  useEffect(() => {
    const mql = window.matchMedia(query);
    setMatches(mql.matches);

    const handler = (e: MediaQueryListEvent) => setMatches(e.matches);
    mql.addEventListener("change", handler);
    return () => mql.removeEventListener("change", handler);
  }, [query]);

  return matches;
}

/**
 * Returns true when motion should be reduced, either because the operating
 * system requests it (`prefers-reduced-motion: reduce`) or because the user
 * has disabled animations in the application settings.
 */
export function useReducedMotion(): boolean {
  const prefersReducedMotion = useMediaQuery("(prefers-reduced-motion: reduce)");
  const { settings } = useSettings();
  const animationsEnabled = settings?.display?.animationsEnabled ?? true;

  return prefersReducedMotion || !animationsEnabled;
}