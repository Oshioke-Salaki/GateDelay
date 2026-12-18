"use client";

import { useState, useEffect, useCallback, useRef } from "react";
import { useAccount, useDisconnect } from "@particle-network/connectkit";

const SESSION_TIMEOUT = 30 * 60 * 1000; // 30 minutes
const SESSION_KEY = "gd_wallet_session";
const SESSION_CHANNEL = "gd_wallet_session_channel";
const SESSION_EVENT_KEY = "gd_wallet_session_event";
const RENEW_THRESHOLD = 5 * 60 * 1000; // 5 minutes before timeout

interface SessionData {
  id: string;
  walletAddress: string;
  expiresAt: number;
  createdAt: number;
  version: number;
}

type SessionEventType = "renew" | "expire" | "logout";

interface SessionEvent {
  type: SessionEventType;
  id: string;
  walletAddress: string;
  expiresAt: number;
  version: number;
  timestamp: number;
  source: string;
}

function createSessionId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

function getTabId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

function parseSession(raw: string | null): SessionData | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<SessionData>;
    if (
      typeof parsed.walletAddress !== "string" ||
      typeof parsed.expiresAt !== "number" ||
      typeof parsed.createdAt !== "number"
    ) {
      return null;
    }
    return {
      id: typeof parsed.id === "string" ? parsed.id : createSessionId(),
      walletAddress: parsed.walletAddress,
      expiresAt: parsed.expiresAt,
      createdAt: parsed.createdAt,
      version: typeof parsed.version === "number" ? parsed.version : 0,
    };
  } catch {
    return null;
  }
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
  const [sessionVersion, setSessionVersion] = useState(0);

  const accountKey = address ? address.toLowerCase() : null;

  const bumpSessionVersion = useCallback(() => {
    setSessionVersion((v) => v + 1);
  }, []);

  const tabIdRef = useRef<string>(getTabId());
  const channelRef = useRef<BroadcastChannel | null>(null);
  const sessionRef = useRef<SessionData | null>(null);
  const lastVersionRef = useRef<number>(-1);
  const expiredHandledRef = useRef<boolean>(false);
  const disconnectRef = useRef(disconnect);

  useEffect(() => {
    disconnectRef.current = disconnect;
  }, [disconnect]);

  const applySession = useCallback((next: SessionData | null) => {
    sessionRef.current = next;
    if (next) {
      lastVersionRef.current = Math.max(lastVersionRef.current, next.version);
      expiredHandledRef.current = false;
    }
    setSession(next);
    if (!next) {
      setIsRenewalNeeded(false);
      setTimeLeft(null);
    }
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
    bumpSessionVersion();
  }, [bumpSessionVersion]);

  const broadcastEvent = useCallback(
    (type: SessionEventType, data: SessionData | null, walletAddress: string) => {
      const event: SessionEvent = {
        type,
        id: data?.id ?? "",
        walletAddress,
        expiresAt: data?.expiresAt ?? 0,
        version: data?.version ?? lastVersionRef.current + 1,
        timestamp: Date.now(),
        source: tabIdRef.current,
      };

      try {
        channelRef.current?.postMessage(event);
      } catch {
        // channel may be closed
      }

      try {
        localStorage.setItem(SESSION_EVENT_KEY, JSON.stringify(event));
      } catch {
        // storage may be unavailable
      }
    },
    []
  );

  const saveSession = useCallback(
    (walletAddress: string, options?: { broadcast?: boolean; id?: string; version?: number }) => {
      const now = Date.now();
      const nextVersion = (options?.version ?? lastVersionRef.current) + 1;
      const newSession: SessionData = {
        id: options?.id ?? createSessionId(),
        walletAddress,
        expiresAt: now + SESSION_TIMEOUT,
        createdAt: now,
        version: nextVersion,
      };
      try {
        localStorage.setItem(SESSION_KEY, JSON.stringify(newSession));
      } catch {
        // storage may be unavailable
      }
      applySession(newSession);
      if (options?.broadcast !== false) {
        broadcastEvent("renew", newSession, walletAddress);
      }
      return newSession;
    },
    [applySession, broadcastEvent]
  );

  const clearSession = useCallback(
    (options?: { broadcast?: boolean; walletAddress?: string }) => {
      const current = sessionRef.current;
      const walletAddress = options?.walletAddress ?? current?.walletAddress ?? address ?? "";
      try {
        localStorage.removeItem(SESSION_KEY);
      } catch {
        // storage may be unavailable
      }
      applySession(null);
      if (options?.broadcast !== false) {
        broadcastEvent("logout", current, walletAddress);
      }
    },
    [address, applySession, broadcastEvent]
  );

  const renewSession = useCallback(() => {
    if (!address) return;
    const current = sessionRef.current;
    saveSession(address, {
      broadcast: true,
      id: current?.walletAddress === address ? current.id : undefined,
    });
    setIsRenewalNeeded(false);
  }, [address, saveSession]);

  // Set up cross-tab channel and storage fallback
  useEffect(() => {
    const handleRemoteEvent = (event: SessionEvent | null) => {
      if (!event || typeof event !== "object") return;
      if (event.source === tabIdRef.current) return; // ignore echoed events
      if (typeof event.timestamp !== "number") return;

      const current = sessionRef.current;

      if (event.type === "renew") {
        if (event.version <= lastVersionRef.current) return;
        if (current && current.id !== event.id && event.version <= current.version) return;
        if (!event.walletAddress || event.expiresAt <= Date.now()) return;
        const next: SessionData = {
          id: event.id || createSessionId(),
          walletAddress: event.walletAddress,
          expiresAt: event.expiresAt,
          createdAt: event.timestamp,
          version: event.version,
        };
        applySession(next);
        setIsRenewalNeeded(false);
        return;
      }

      if (event.type === "expire" || event.type === "logout") {
        if (event.version < lastVersionRef.current) return;
        if (current && event.id && current.id !== event.id) return;
        if (event.type === "expire") {
          if (expiredHandledRef.current) return;
          expiredHandledRef.current = true;
        }
        try {
          localStorage.removeItem(SESSION_KEY);
        } catch {
          // storage may be unavailable
        }
        applySession(null);
        if (event.type === "expire") {
          disconnectRef.current();
        }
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
    };

    let channel: BroadcastChannel | null = null;
    if (typeof BroadcastChannel !== "undefined") {
      try {
        channel = new BroadcastChannel(SESSION_CHANNEL);
        channel.onmessage = (msg) => handleRemoteEvent(msg.data as SessionEvent);
        channelRef.current = channel;
      } catch {
        channel = null;
      }
    }

    const onStorage = (e: StorageEvent) => {
      if (e.key === SESSION_EVENT_KEY && e.newValue) {
        try {
          handleRemoteEvent(JSON.parse(e.newValue) as SessionEvent);
        } catch {
          // ignore malformed events
        }
      } else if (e.key === SESSION_KEY) {
        const parsed = parseSession(e.newValue);
        if (!parsed) {
          if (sessionRef.current) {
            applySession(null);
          }
          return;
        }
        if (parsed.version > lastVersionRef.current) {
          applySession(parsed);
          setIsRenewalNeeded(false);
        }
      }
    };

    window.addEventListener("storage", onStorage);

    return () => {
      window.removeEventListener("storage", onStorage);
      if (channel) {
        channel.onmessage = null;
        channel.close();
      }
      channelRef.current = null;
    };
  }, [applySession]);

  // Initialize / reconcile session with connection state
  useEffect(() => {
    if (isConnected && address) {
      const existingSession = parseSession(localStorage.getItem(SESSION_KEY));
      if (
        existingSession &&
        existingSession.walletAddress === address &&
        existingSession.expiresAt > Date.now()
      ) {
        applySession(existingSession);
        return;
      }
      saveSession(address, { broadcast: true });
    } else {
      if (sessionRef.current) {
        clearSession({ broadcast: true, walletAddress: sessionRef.current.walletAddress });
      }
    }
  }, [isConnected, address, saveSession, clearSession, applySession]);

  // Timer + visibility/focus revalidation
  useEffect(() => {
    bumpSessionVersion();
  }, [accountKey, bumpSessionVersion]);

  useEffect(() => {
    if (!session) return;

    const handleExpiry = () => {
      if (expiredHandledRef.current) return;
      expiredHandledRef.current = true;
      const expired = sessionRef.current;
      try {
        localStorage.removeItem(SESSION_KEY);
      } catch {
        // storage may be unavailable
      }
      applySession(null);
      broadcastEvent("expire", expired, expired?.walletAddress ?? address ?? "");
      disconnectRef.current();
    };

    const updateTimeLeft = () => {
      const current = sessionRef.current;
      if (!current) return;
      const remaining = current.expiresAt - Date.now();
      setTimeLeft(Math.max(0, remaining));

      if (remaining <= 0) {
        handleExpiry();
      } else if (remaining <= RENEW_THRESHOLD) {
        setIsRenewalNeeded(true);
      } else {
        setIsRenewalNeeded(false);
      }
    };

    const revalidate = () => {
      const stored = parseSession(localStorage.getItem(SESSION_KEY));
      const current = sessionRef.current;

      if (!stored) {
        if (current) {
          applySession(null);
        }
        return;
      }

      if (stored.expiresAt <= Date.now()) {
        handleExpiry();
        return;
      }

      if (!current || stored.version > current.version || stored.expiresAt !== current.expiresAt) {
        applySession(stored);
        setIsRenewalNeeded(false);
      }

      updateTimeLeft();
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        revalidate();
      }
    };

    const onFocus = () => {
      revalidate();
    };

    updateTimeLeft();
    const timer = setInterval(updateTimeLeft, 1000);

    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("focus", onFocus);

    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("focus", onFocus);
    };
  }, [session, applySession, broadcastEvent, address]);

  return {
    session,
    isRenewalNeeded,
    timeLeft,
    renewSession,
    clearSession,
    accountKey,
    sessionVersion,
  };
}
