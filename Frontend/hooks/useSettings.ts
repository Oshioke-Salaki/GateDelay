"use client";

import { useState, useEffect, useCallback, useMemo } from "react";
import { settingsService, UserSettings, type PersistenceStatus, type BrowserSettings, DEFAULT_BROWSER_SETTINGS } from "@/lib/settings";
import { useAccount } from "@particle-network/connectkit";

// ─── Venue Capabilities & Fee Policy Types ─────────────────────────────────────

export interface VenueCapabilities {
    /** Whether the venue supports limit orders. */
    supportsLimitOrders: boolean;
    /** Whether the venue supports leverage. */
    supportsLeverage: boolean;
    /** Maximum leverage multiplier supported by the venue (1 when unsupported). */
    maxLeverage: number;
}

export interface FeePolicy {
    /** Trading fee rate applied to the selected venue (as a decimal, e.g. 0.001 = 0.1%). */
    tradingFeeRate: number;
    /** Fixed gas fee estimate for the selected transaction, in the venue's native unit. */
    estimatedGasFee: number;
    /** Symbol/unit in which the gas fee is denominated. */
    gasFeeSymbol: string;
}

const DEFAULT_VENUE_CAPABILITIES: VenueCapabilities = {
    supportsLimitOrders: false,
    supportsLeverage: false,
    maxLeverage: 1,
};

const DEFAULT_FEE_POLICY: FeePolicy = {
    tradingFeeRate: 0,
    estimatedGasFee: 0,
    gasFeeSymbol: "",
};

// ─── useSettings Hook ─────────────────────────────────────────────────────────

export function useSettings() {
    const { address: account } = useAccount();
    const connectedAccount = account ?? null;

    const [settings, setSettings] = useState<UserSettings>(() =>
        settingsService.getSettings()
    );

    const [persistenceStatus, setPersistenceStatus] = useState<PersistenceStatus>(settingsService.getPersistenceStatus());

    useEffect(() => {
        return settingsService.subscribePersistence(setPersistenceStatus);
    }, []);

    useEffect(() => {
        settingsService.setAccount(connectedAccount);
        setSettings(settingsService.getSettings());

        // Subscribe to settings changes for the active account
        const unsubscribe = settingsService.subscribe((newSettings) => {
            setSettings(newSettings);
        });

        return unsubscribe;
    }, [connectedAccount]);

    const updateSettings = useCallback(
        (updates: Partial<UserSettings>) => {
            settingsService.updateSettings(updates);
        },
        [connectedAccount]
    );

    const updateNestedSetting = useCallback(
        <K extends keyof UserSettings>(category: K, updates: Partial<UserSettings[K]>) => {
            settingsService.updateNestedSetting(category, updates);
        },
        [connectedAccount]
    );

    const resetSettings = useCallback(() => {
        settingsService.resetSettings();
    }, [connectedAccount]);

    const resetCategory = useCallback(
        <K extends keyof UserSettings>(category: K) => {
            settingsService.resetCategory(category);
        },
        [connectedAccount]
    );

    const exportSettings = useCallback(() => {
        return settingsService.exportSettings();
    }, [connectedAccount]);

    const importSettings = useCallback(
        (json: string) => {
            return settingsService.importSettings(json);
        },
        [connectedAccount]
    );

    // Account-scoped trading preferences (wallet-specific) vs browser-wide presentation settings
    const tradingSettings = useMemo(() => settings.trading, [settings]);
    const presentationSettings = useMemo(() => settingsService.getBrowserSettings(), [settings]);

    const updateTradingSettings = useCallback(
        (updates: Partial<UserSettings["trading"]>) => {
            settingsService.updateNestedSetting("trading", updates);
        },
        [connectedAccount]
    );

    const resetTradingSettings = useCallback(() => {
        settingsService.resetCategory("trading");
    }, [connectedAccount]);

    const updatePresentationSettings = useCallback(
        (updates: Partial<BrowserSettings>) => {
            settingsService.updateSettings(updates);
        },
        [connectedAccount]
    );

    const resetPresentationSettings = useCallback(() => {
        settingsService.updateSettings(DEFAULT_BROWSER_SETTINGS);
    }, [connectedAccount]);

    return {
        settings,
        account: connectedAccount,
        isAccountConnected: connectedAccount !== null,
        tradingSettings,
        presentationSettings,
        persistenceStatus,
        updateSettings,
        updateNestedSetting,
        updateTradingSettings,
        resetTradingSettings,
        updatePresentationSettings,
        resetPresentationSettings,
        resetSettings,
        resetCategory,
        exportSettings,
        importSettings,
    };
}

// ─── useSettingCategory Hook ──────────────────────────────────────────────────

export function useSettingCategory<K extends keyof UserSettings>(category: K) {
    const { settings, updateNestedSetting, resetCategory } = useSettings();

    const updateCategory = useCallback(
        (updates: Partial<UserSettings[K]>) => {
            updateNestedSetting(category, updates);
        },
        [category, updateNestedSetting]
    );

    const reset = useCallback(() => {
        resetCategory(category);
    }, [category, resetCategory]);

    return {
        settings: settings[category],
        updateCategory,
        reset,
    };
}

// ─── useTradingSettings Hook ──────────────────────────────────────────────────

/**
 * Account-scoped trading preferences for the currently connected wallet.
 * Falls back to defaults when no account is connected.
 */
export function useTradingSettings() {
    const {
        account,
        isAccountConnected,
        tradingSettings,
        updateTradingSettings,
        resetTradingSettings,
    } = useSettings();

    return {
        account,
        isAccountConnected,
        tradingSettings,
        updateTradingSettings,
        resetTradingSettings,
    };
}

// ─── usePresentationSettings Hook ─────────────────────────────────────────────

/**
 * Browser-wide presentation settings (shared across wallets).
 */
export function usePresentationSettings() {
    const {
        presentationSettings,
        updatePresentationSettings,
        resetPresentationSettings,
    } = useSettings();

    return {
        presentationSettings,
        updatePresentationSettings,
        resetPresentationSettings,
    };
}

// ─── useSetting Hook ──────────────────────────────────────────────────────────

export function useSetting<K extends keyof UserSettings>(key: K) {
    const { settings, updateSettings } = useSettings();

    const updateSetting = useCallback(
        (value: UserSettings[K]) => {
            updateSettings({ [key]: value } as Partial<UserSettings>);
        },
        [key, updateSettings]
    );

    return [settings[key], updateSetting] as const;
}

// ─── useVenueCapabilities Hook ────────────────────────────────────────────────

/**
 * Returns the supported-feature flags for the currently selected execution venue.
 * Re-renders whenever settings change (e.g. the active venue is switched).
 */
export function useVenueCapabilities(): VenueCapabilities {
    const { address: account } = useAccount();
    const connectedAccount = account ?? null;

    const [capabilities, setCapabilities] = useState<VenueCapabilities>(() =>
        DEFAULT_VENUE_CAPABILITIES
    );

    useEffect(() => {
        const read = () =>
            setCapabilities(DEFAULT_VENUE_CAPABILITIES);

        read();
        return settingsService.subscribe(() => read());
    }, [connectedAccount]);

    return capabilities;
}

// ─── useFeePolicy Hook ────────────────────────────────────────────────────────

/**
 * Returns the fee policy applicable to the currently selected execution venue.
 * Re-renders whenever settings change (e.g. the fee policy or active venue changes).
 */
export function useFeePolicy(): FeePolicy {
    const { address: account } = useAccount();
    const connectedAccount = account ?? null;

    const [feePolicy, setFeePolicy] = useState<FeePolicy>(() =>
        DEFAULT_FEE_POLICY
    );

    useEffect(() => {
        const read = () => setFeePolicy(DEFAULT_FEE_POLICY);

        read();
        return settingsService.subscribe(() => read());
    }, [connectedAccount]);

    return feePolicy;
}

// ─── useReducedMotionSetting Hook ─────────────────────────────────────────────

const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";

function getSystemPrefersReducedMotion(): boolean {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
        return false;
    }
    return window.matchMedia(REDUCED_MOTION_QUERY).matches;
}

/**
 * Returns a single boolean indicating whether motion should be reduced for live
 * financial widgets (price flashes, chart transitions, animated counters).
 *
 * Motion is reduced when either the application setting `display.animationsEnabled`
 * is disabled or the operating system requests reduced motion.
 */
export function useReducedMotionSetting(): boolean {
    const { settings } = useSettings();
    const animationsEnabled = settings?.display?.animationsEnabled ?? true;

    const [systemPrefersReducedMotion, setSystemPrefersReducedMotion] = useState<boolean>(() =>
        getSystemPrefersReducedMotion()
    );

    useEffect(() => {
        if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
            return;
        }

        const mediaQuery = window.matchMedia(REDUCED_MOTION_QUERY);
        const handleChange = (event: MediaQueryListEvent) => {
            setSystemPrefersReducedMotion(event.matches);
        };

        setSystemPrefersReducedMotion(mediaQuery.matches);

        if (typeof mediaQuery.addEventListener === "function") {
            mediaQuery.addEventListener("change", handleChange);
            return () => mediaQuery.removeEventListener("change", handleChange);
        }

        // Legacy Safari fallback
        mediaQuery.addListener(handleChange);
        return () => mediaQuery.removeListener(handleChange);
    }, []);

    return !animationsEnabled || systemPrefersReducedMotion;
}
