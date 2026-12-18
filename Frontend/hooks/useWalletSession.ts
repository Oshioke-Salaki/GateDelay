"use client";

import { useState, useEffect, useCallback } from "react";
import { useAccount, useDisconnect } from "@particle-network/connectkit";

const SESSION_TIMEOUT = 30 * 60 * 1000; // 30 minutes
const SESSION_KEY = "gd_wallet_session";
const RENEW_THRESHOLD = 5 * 60 * 1000; // 5 minutes before timeout

interface SessionData {
  walletAddress: string;
  expiresAt: number;
  createdAt: number;
}

// In-memory fallback used when browser storage is unavailable/blocked.
let memorySession: SessionData | null = null;

function readStoredSession(): SessionData | null {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as SessionData;
  } catch {
    // Storage blocked or invalid data; fall back to memory-only mode.
    return memorySession;
  }
}

function writeStoredSession(data: SessionData): void {
  memorySession = data;
  try {
    localStorage.setItem(SESSION_KEY, JSON.stringify(data));
  } catch {
    // Storage blocked; memory-only mode keeps the session usable.
  }
}

function removeStoredSession(): void {
  memorySession = null;
  try {
    localStorage.removeItem(SESSION_KEY);
  } catch {
    // Storage blocked; nothing to remove.
  }
}

export function useWalletSession() {
  const { address, isConnected } = useAccount();
  const { disconnect } = useDisconnect();
  const [session, setSession] = useState<SessionData | null>(null);
  const [isRenewalNeeded, setIsRenewalNeeded] = useState(false);
  const [timeLeft, setTimeLeft] = useState<number | null>(null);

  const saveSession = useCallback((walletAddress: string) => {
    const expiresAt = Date.now() + SESSION_TIMEOUT;
    const newSession: SessionData = {
      walletAddress,
      expiresAt,
      createdAt: Date.now(),
    };
    writeStoredSession(newSession);
    setSession(newSession);
  }, []);

  const clearSession = useCallback(() => {
    removeStoredSession();
    setSession(null);
    setIsRenewalNeeded(false);
    setTimeLeft(null);
  }, []);

  const renewSession = useCallback(() => {
    if (!address) return;
    saveSession(address);
    setIsRenewalNeeded(false);
  }, [address, saveSession]);

  useEffect(() => {
    if (isConnected && address) {
      const parsed = readStoredSession();
      if (
        parsed &&
        parsed.walletAddress === address &&
        parsed.expiresAt > Date.now()
      ) {
        setSession(parsed);
        return;
      }
      saveSession(address);
    } else {
      clearSession();
    }
  }, [isConnected, address, saveSession, clearSession]);

  useEffect(() => {
    if (!session) return;

    const updateTimeLeft = () => {
      const remaining = session.expiresAt - Date.now();
      setTimeLeft(Math.max(0, remaining));

      if (remaining <= 0) {
        clearSession();
        disconnect();
      } else if (remaining <= RENEW_THRESHOLD) {
        setIsRenewalNeeded(true);
      }
    };

    updateTimeLeft();
    const timer = setInterval(updateTimeLeft, 1000);

    return () => clearInterval(timer);
  }, [session, clearSession, disconnect]);

  return {
    session,
    isRenewalNeeded,
    timeLeft,
    renewSession,
    clearSession,
  };
}
