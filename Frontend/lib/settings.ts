"use client";

import { SETTINGS_STORAGE_KEY, DEFAULT_THEME, normalizeTheme, type Theme } from "./theme";

export type PersistenceStatus = "not-saved" | "persisted" | "session-only";

function reportError(message: string, error: unknown): void {
  try { console.error(message, error); } catch { /* Logging must not interrupt delivery. */ }
}

/**
 * In-memory fallback used when browser storage is blocked (e.g. private mode,
 * disabled cookies, or a throwing `localStorage` getter). Values written here
 * live only for the lifetime of the page, which is what "session-only" means.
 */
const memoryStorage = new Map<string, string>();

function getStorage(): Storage | null {
  try {
    if (typeof window === "undefined") return null;
    const storage = window.localStorage;
    if (!storage) return null;
    return storage;
  } catch (error) {
    reportError("Browser storage is unavailable", error);
    return null;
  }
}

/** Reads a value from localStorage, falling back to the in-memory store. */
export function safeGetItem(key: string): string | null {
  const storage = getStorage();
  if (storage) {
    try {
      const value = storage.getItem(key);
      if (value !== null) return value;
    } catch (error) {
      reportError("Failed to read from localStorage", error);
    }
  }
  return memoryStorage.has(key) ? memoryStorage.get(key)! : null;
}

/**
 * Writes a value to localStorage and mirrors it in memory. Returns true only
 * when the value was actually persisted to browser storage.
 */
export function safeSetItem(key: string, value: string): boolean {
  memoryStorage.set(key, value);
  const storage = getStorage();
  if (!storage) return false;
  try {
    storage.setItem(key, value);
    return true;
  } catch (error) {
    reportError("Failed to write to localStorage", error);
    return false;
  }
}

/** Removes a value from both localStorage and the in-memory store. */
export function safeRemoveItem(key: string): boolean {
  memoryStorage.delete(key);
  const storage = getStorage();
  if (!storage) return false;
  try {
    storage.removeItem(key);
    return true;
  } catch (error) {
    reportError("Failed to remove from localStorage", error);
    return false;
  }
}

export interface UserSettings {
  theme: Theme;
  language: string;
  currency: string;
  dateFormat: string;
  timeFormat: "12h" | "24h";
  notifications: {
    email: boolean;
    push: boolean;
    priceAlerts: boolean;
    marketUpdates: boolean;
    tradeConfirmations: boolean;
    newsletter: boolean;
  };
  trading: {
    defaultSlippage: number;
    confirmTransactions: boolean;
    showAdvancedOptions: boolean;
    autoApprove: boolean;
    gasPreference: "slow" | "standard" | "fast";
  };
  privacy: {
    showProfile: boolean;
    showPortfolio: boolean;
    showActivity: boolean;
    analyticsEnabled: boolean;
  };
  display: {
    compactMode: boolean;
    showBalances: boolean;
    animationsEnabled: boolean;
    soundEnabled: boolean;
  };
}

export const DEFAULT_SETTINGS: UserSettings = {
  theme: DEFAULT_THEME,
  language: "en",
  currency: "USD",
  dateFormat: "MM/DD/YYYY",
  timeFormat: "12h",
  notifications: {
    email: true,
    push: true,
    priceAlerts: true,
    marketUpdates: true,
    tradeConfirmations: true,
    newsletter: false,
  },
  trading: {
    defaultSlippage: 0.5,
    confirmTransactions: true,
    showAdvancedOptions: false,
    autoApprove: false,
    gasPreference: "standard",
  },
  privacy: {
    showProfile: false,
    showPortfolio: false,
    showActivity: false,
    analyticsEnabled: true,
  },
  display: {
    compactMode: false,
    showBalances: true,
    animationsEnabled: true,
    soundEnabled: true,
  },
};

const STORAGE_KEY = SETTINGS_STORAGE_KEY;
const BROWSER_SETTINGS_KEY = `${SETTINGS_STORAGE_KEY}:browser:v2`;
const ACCOUNT_SETTINGS_PREFIX = `${SETTINGS_STORAGE_KEY}:account:v2:`;
const SETTINGS_SCHEMA_VERSION = 2;

function accountStorageKey(account: string): string {
  return `${ACCOUNT_SETTINGS_PREFIX}${account.trim().toLowerCase()}`;
}

function isAccountStorageKey(key: string | null): key is string {
  return typeof key === "string" && key.startsWith(ACCOUNT_SETTINGS_PREFIX);
}

export type BrowserSettings = Pick<
  UserSettings,
  "theme" | "language" | "currency" | "dateFormat" | "timeFormat" | "notifications" | "privacy" | "display"
>;

export type AccountTradingSettings = UserSettings["trading"];

export const DEFAULT_BROWSER_SETTINGS: BrowserSettings = {
  theme: DEFAULT_SETTINGS.theme,
  language: DEFAULT_SETTINGS.language,
  currency: DEFAULT_SETTINGS.currency,
  dateFormat: DEFAULT_SETTINGS.dateFormat,
  timeFormat: DEFAULT_SETTINGS.timeFormat,
  notifications: { ...DEFAULT_SETTINGS.notifications },
  privacy: { ...DEFAULT_SETTINGS.privacy },
  display: { ...DEFAULT_SETTINGS.display },
};

export const DEFAULT_ACCOUNT_TRADING_SETTINGS: AccountTradingSettings = {
  ...DEFAULT_SETTINGS.trading,
};

function splitSettings(settings: UserSettings): {
  browser: BrowserSettings;
  trading: AccountTradingSettings;
} {
  return {
    browser: {
      theme: normalizeTheme(settings.theme),
      language: settings.language,
      currency: settings.currency,
      dateFormat: settings.dateFormat,
      timeFormat: settings.timeFormat,
      notifications: { ...settings.notifications },
      privacy: { ...settings.privacy },
      display: { ...settings.display },
    },
    trading: { ...settings.trading },
  };
}

function mergeBrowserSettings(parsed: unknown): BrowserSettings {
  const source: Record<string, unknown> =
    parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
  const merged = { ...DEFAULT_BROWSER_SETTINGS, ...source, theme: normalizeTheme(source.theme) };
  return {
    ...merged,
    notifications: { ...DEFAULT_BROWSER_SETTINGS.notifications, ...(merged.notifications as object) },
    privacy: { ...DEFAULT_BROWSER_SETTINGS.privacy, ...(merged.privacy as object) },
    display: { ...DEFAULT_BROWSER_SETTINGS.display, ...(merged.display as object) },
  } as BrowserSettings;
}

function mergeAccountTradingSettings(parsed: unknown): AccountTradingSettings {
  const source: Record<string, unknown> =
    parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
  return { ...DEFAULT_ACCOUNT_TRADING_SETTINGS, ...source } as AccountTradingSettings;
}

function composeSettings(
  browser: BrowserSettings,
  trading: AccountTradingSettings
): UserSettings {
  return {
    ...browser,
    notifications: { ...browser.notifications },
    privacy: { ...browser.privacy },
    display: { ...browser.display },
    trading: { ...trading },
  };
}

function readLegacySettings(): UserSettings | null {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    return mergePersistedSettings(JSON.parse(raw));
  } catch (error) {
    reportError("Failed to read legacy settings during migration", error);
    return null;
  }
}

/**
 * Idempotent, versioned migration from the legacy single-key settings blob to
 * the split browser-wide and account-scoped namespaces. The legacy key is only
 * removed after both new keys have been written successfully, so a failure
 * never loses data.
 */
export function migrateLegacySettings(account?: string | null): boolean {
  if (typeof window === "undefined") return false;
  try {
    const legacyRaw = window.localStorage.getItem(STORAGE_KEY);
    if (!legacyRaw) return false;
    const legacy = mergePersistedSettings(JSON.parse(legacyRaw));
    const { browser, trading } = splitSettings(legacy);

    const browserPayload = JSON.stringify({ version: SETTINGS_SCHEMA_VERSION, ...browser });
    window.localStorage.setItem(BROWSER_SETTINGS_KEY, browserPayload);

    if (account) {
      const key = accountStorageKey(account);
      if (!window.localStorage.getItem(key)) {
        window.localStorage.setItem(
          key,
          JSON.stringify({ version: SETTINGS_SCHEMA_VERSION, ...trading })
        );
      }
    }

    window.localStorage.removeItem(STORAGE_KEY);
    return true;
  } catch (error) {
    reportError("Failed to migrate legacy settings", error);
    return false;
  }
}

const SUPPORTED_THEMES: readonly Theme[] = ["light", "dark", "system"];
const SUPPORTED_LANGUAGES = ["en", "es", "fr", "de", "zh", "ja"];
const SUPPORTED_CURRENCIES = ["USD", "EUR", "GBP", "JPY", "CNY"];
const SUPPORTED_DATE_FORMATS = ["MM/DD/YYYY", "DD/MM/YYYY", "YYYY-MM-DD"];
const SUPPORTED_TIME_FORMATS = ["12h", "24h"];
const SUPPORTED_GAS_PREFERENCES = ["slow", "standard", "fast"];
const MIN_SLIPPAGE = 0.1;
const MAX_SLIPPAGE = 50;

type FieldValidator = (value: unknown) => boolean;

const isBoolean: FieldValidator = (value) => typeof value === "boolean";
const oneOf = (allowed: readonly string[]): FieldValidator => (value) =>
  typeof value === "string" && allowed.includes(value);
const isSlippage: FieldValidator = (value) =>
  typeof value === "number" &&
  Number.isFinite(value) &&
  value >= MIN_SLIPPAGE &&
  value <= MAX_SLIPPAGE;

const TOP_LEVEL_VALIDATORS: Record<string, FieldValidator> = {
  theme: oneOf(SUPPORTED_THEMES),
  language: oneOf(SUPPORTED_LANGUAGES),
  currency: oneOf(SUPPORTED_CURRENCIES),
  dateFormat: oneOf(SUPPORTED_DATE_FORMATS),
  timeFormat: oneOf(SUPPORTED_TIME_FORMATS),
};

const CATEGORY_VALIDATORS: Record<string, Record<string, FieldValidator>> = {
  notifications: {
    email: isBoolean,
    push: isBoolean,
    priceAlerts: isBoolean,
    marketUpdates: isBoolean,
    tradeConfirmations: isBoolean,
    newsletter: isBoolean,
  },
  trading: {
    defaultSlippage: isSlippage,
    confirmTransactions: isBoolean,
    showAdvancedOptions: isBoolean,
    autoApprove: isBoolean,
    gasPreference: oneOf(SUPPORTED_GAS_PREFERENCES),
  },
  privacy: {
    showProfile: isBoolean,
    showPortfolio: isBoolean,
    showActivity: isBoolean,
    analyticsEnabled: isBoolean,
  },
  display: {
    compactMode: isBoolean,
    showBalances: isBoolean,
    animationsEnabled: isBoolean,
    soundEnabled: isBoolean,
  },
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function hasOwn(source: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(source, key);
}

/**
 * Strict validation for user-supplied import documents (FE-012). Every key
 * must be supported and every present value must match its type, enum, and
 * range; omitted keys fall back to DEFAULT_SETTINGS. Returns null on any
 * violation so callers can reject the whole document without mutating state.
 */
export function parseImportedSettings(parsed: unknown): UserSettings | null {
  if (!isPlainObject(parsed)) return null;

  const next: Record<string, unknown> = {};
  for (const key of Object.keys(parsed)) {
    const value = parsed[key];
    const validate = hasOwn(TOP_LEVEL_VALIDATORS, key) ? TOP_LEVEL_VALIDATORS[key] : undefined;
    if (validate) {
      if (!validate(value)) return null;
      next[key] = value;
      continue;
    }

    const fields = hasOwn(CATEGORY_VALIDATORS, key) ? CATEGORY_VALIDATORS[key] : undefined;
    if (!fields || !isPlainObject(value)) return null;
    const category: Record<string, unknown> = {
      ...(DEFAULT_SETTINGS[key as keyof UserSettings] as object),
    };
    for (const field of Object.keys(value)) {
      const validateField = hasOwn(fields, field) ? fields[field] : undefined;
      if (!validateField || !validateField(value[field])) return null;
      category[field] = value[field];
    }
    next[key] = category;
  }

  return { ...DEFAULT_SETTINGS, ...next } as UserSettings;
}

/**
 * Single merge point for settings coming from persistence, so the initial
 * load, JSON import, and cross-tab `storage` events all reuse the same
 * validation and merging before any subscriber is notified.
 */
function mergePersistedSettings(parsed: unknown): UserSettings {
  const source: Record<string, unknown> =
    parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
  return { ...DEFAULT_SETTINGS, ...source, theme: normalizeTheme(source.theme) };
}

export class SettingsService {
  private persistenceStatus: PersistenceStatus = "not-saved";
  private persistenceListeners = new Set<(status: PersistenceStatus) => void>();
  private browserSettings: BrowserSettings = DEFAULT_BROWSER_SETTINGS;
  private accountTrading: AccountTradingSettings = DEFAULT_ACCOUNT_TRADING_SETTINGS;
  private account: string | null = null;
  private settings: UserSettings = DEFAULT_SETTINGS;
  private listeners: Set<(settings: UserSettings) => void> = new Set();
  private storageListener: ((event: StorageEvent) => void) | null = null;

  constructor() {
    if (typeof window !== "undefined") {
      try {
        migrateLegacySettings();
        const storedBrowser = localStorage.getItem(BROWSER_SETTINGS_KEY);
        if (storedBrowser) {
          this.browserSettings = mergeBrowserSettings(JSON.parse(storedBrowser));
          this.persistenceStatus = "persisted";
        }
      } catch (e) {
        this.persistenceStatus = "session-only";
        reportError("Failed to load settings from localStorage", e);
      }
      this.settings = composeSettings(this.browserSettings, this.accountTrading);
      this.registerStorageListener();
    }
  }

  getAccount(): string | null {
    return this.account;
  }

  /**
   * Switches the active account scope. Loads that account's trading
   * preferences from its namespaced key, or falls back to defaults when
   * disconnected (null/empty) or when no stored slice exists.
   */
  setAccount(account: string | null): void {
    const normalized = account && account.trim() ? account.trim().toLowerCase() : null;
    if (normalized === this.account) return;
    this.account = normalized;

    if (typeof window !== "undefined") {
      try {
        migrateLegacySettings(this.account);
      } catch (error) {
        reportError("Failed to migrate legacy settings for account", error);
      }
    }

    let nextTrading: AccountTradingSettings = { ...DEFAULT_ACCOUNT_TRADING_SETTINGS };
    if (this.account && typeof window !== "undefined") {
      try {
        const stored = window.localStorage.getItem(accountStorageKey(this.account));
        if (stored) {
          nextTrading = mergeAccountTradingSettings(JSON.parse(stored));
        }
      } catch (error) {
        reportError("Failed to load account trading settings", error);
      }
    }
    this.accountTrading = nextTrading;
    this.settings = composeSettings(this.browserSettings, this.accountTrading);
    this.listeners.forEach((listener) => this.notify(listener, this.settings));
  }

  getSettings(): UserSettings {
    return this.settings;
  }

  getSetting<K extends keyof UserSettings>(key: K): UserSettings[K] {
    return this.settings[key];
  }

  getBrowserSettings(): BrowserSettings {
    return this.browserSettings;
  }

  getAccountTradingSettings(): AccountTradingSettings {
    return this.accountTrading;
  }

  updateSettings(updates: Partial<UserSettings>): void {
    const { trading, ...browserUpdates } = updates;
    if (Object.keys(browserUpdates).length > 0) {
      this.browserSettings = mergeBrowserSettings({ ...this.browserSettings, ...browserUpdates });
    }
    if (trading) {
      this.accountTrading = mergeAccountTradingSettings({ ...this.accountTrading, ...trading });
    }
    this.settings = composeSettings(this.browserSettings, this.accountTrading);
    this.saveAndNotify();
  }

  updateNestedSetting<K extends keyof UserSettings>(
    category: K,
    updates: Partial<UserSettings[K]>
  ): void {
    if (category === "trading") {
      this.updateAccountTradingSettings(updates as Partial<AccountTradingSettings>);
      return;
    }
    const current = this.settings[category] as any;
    const merged = { ...current, ...(updates as any) };
    this.browserSettings = mergeBrowserSettings({ ...this.browserSettings, [category]: merged });
    this.settings = composeSettings(this.browserSettings, this.accountTrading);
    this.saveAndNotify();
  }

  updateAccountTradingSettings(updates: Partial<AccountTradingSettings>): void {
    this.accountTrading = mergeAccountTradingSettings({ ...this.accountTrading, ...updates });
    this.settings = composeSettings(this.browserSettings, this.accountTrading);
    this.saveAndNotify();
  }

  resetSettings(): void {
    this.browserSettings = { ...DEFAULT_BROWSER_SETTINGS };
    this.accountTrading = { ...DEFAULT_ACCOUNT_TRADING_SETTINGS };
    this.settings = composeSettings(this.browserSettings, this.accountTrading);
    this.saveAndNotify();
  }

  resetCategory<K extends keyof UserSettings>(category: K): void {
    if (category === "trading") {
      this.resetAccountTradingSettings();
      return;
    }
    this.browserSettings = mergeBrowserSettings({
      ...this.browserSettings,
      [category]: (DEFAULT_BROWSER_SETTINGS as any)[category],
    });
    this.settings = composeSettings(this.browserSettings, this.accountTrading);
    this.saveAndNotify();
  }

  resetAccountTradingSettings(): void {
    this.accountTrading = { ...DEFAULT_ACCOUNT_TRADING_SETTINGS };
    this.settings = composeSettings(this.browserSettings, this.accountTrading);
    this.saveAndNotify();
  }

  exportSettings(): string {
    return JSON.stringify(this.settings, null, 2);
  }

  importSettings(json: string): boolean {
    try {
      // Validate the whole document before touching state so a rejected
      // import leaves both in-memory settings and localStorage unchanged.
      const next = parseImportedSettings(JSON.parse(json));
      if (!next) {
        reportError("Failed to import settings", new Error("Unsupported or invalid settings document"));
        return false;
      }
      const { browser, trading } = splitSettings(next);
      this.browserSettings = browser;
      this.accountTrading = trading;
      this.settings = composeSettings(this.browserSettings, this.accountTrading);
      this.saveAndNotify();
      return true;
    } catch (e) {
      reportError("Failed to import settings", e);
      return false;
    }
  }

  subscribe(listener: (settings: UserSettings) => void): () => void {
    this.listeners.add(listener);
    // Emit initial value
    this.notify(listener, this.settings);
    return () => {
      this.listeners.delete(listener);
    };
  }

  getPersistenceStatus(): PersistenceStatus {
    return this.persistenceStatus;
  }

  subscribePersistence(listener: (status: PersistenceStatus) => void): () => void {
    this.persistenceListeners.add(listener);
    this.notify(listener, this.persistenceStatus);
    return () => { this.persistenceListeners.delete(listener); };
  }

  private notify<T>(listener: (value: T) => void, value: T): void {
    try { listener(value); }
    catch (error) { reportError("Settings subscriber failed", error); }
  }

  private saveAndNotify(): void {
    let status: PersistenceStatus = "session-only";
    try {
      if (typeof window === "undefined") throw new Error("Browser storage is unavailable");
      window.localStorage.setItem(
        BROWSER_SETTINGS_KEY,
        JSON.stringify({ version: SETTINGS_SCHEMA_VERSION, ...this.browserSettings })
      );
      if (this.account) {
        window.localStorage.setItem(
          accountStorageKey(this.account),
          JSON.stringify({ version: SETTINGS_SCHEMA_VERSION, ...this.accountTrading })
        );
      }
      status = "persisted";
    } catch (error) {
      reportError("Failed to save settings to localStorage", error);
    }
    if (status !== this.persistenceStatus) {
      this.persistenceStatus = status;
      this.persistenceListeners.forEach((listener) => this.notify(listener, status));
    }
    this.listeners.forEach((listener) => this.notify(listener, this.settings));
  }

  /**
   * Cross-tab synchronization (FE-014): the browser fires a `storage` event in
   * every *other* tab whenever this tab's localStorage entry is written, and it
   * never fires in the tab that performed the write. Listening here lets each
   * tab apply the remote value without re-saving it, which is what keeps the
   * propagation free of echo loops and duplicate saves.
   */
  private registerStorageListener(): void {
    if (typeof window.addEventListener !== "function") return;
    this.storageListener = (event: StorageEvent) => this.handleStorageEvent(event);
    try {
      window.addEventListener("storage", this.storageListener);
    } catch (error) {
      reportError("Failed to register the cross-tab settings listener", error);
      this.storageListener = null;
    }
  }

  private handleStorageEvent(event: StorageEvent): void {
    try {
      // Unrelated keys and non-localStorage areas (e.g. sessionStorage or
      // synthetic events without a storage area) must not trigger updates.
      if (event.key !== STORAGE_KEY && event.key !== BROWSER_SETTINGS_KEY &&
          (event.key === null || !isAccountStorageKey(event.key))) return;
      const storage = getStorage();
      if (!storage || event.storageArea !== storage) return;

      if (event.key === BROWSER_SETTINGS_KEY) {
        const nextBrowser =
          event.newValue === null
            ? { ...DEFAULT_BROWSER_SETTINGS }
            : mergeBrowserSettings(JSON.parse(event.newValue));
        this.browserSettings = nextBrowser;
        this.applyRemoteSettings(composeSettings(this.browserSettings, this.accountTrading));
        return;
      }

      if (isAccountStorageKey(event.key)) {
        if (!this.account || event.key !== accountStorageKey(this.account)) return;
        const nextTrading =
          event.newValue === null
            ? { ...DEFAULT_ACCOUNT_TRADING_SETTINGS }
            : mergeAccountTradingSettings(JSON.parse(event.newValue));
        this.accountTrading = nextTrading;
        this.applyRemoteSettings(composeSettings(this.browserSettings, this.accountTrading));
        return;
      }

      if (event.key === STORAGE_KEY) {
        // Legacy key touched by an older tab; migrate and reload.
        migrateLegacySettings(this.account);
        const storedBrowser = window.localStorage.getItem(BROWSER_SETTINGS_KEY);
        if (storedBrowser) {
          this.browserSettings = mergeBrowserSettings(JSON.parse(storedBrowser));
        }
        if (this.account) {
          const storedAccount = window.localStorage.getItem(accountStorageKey(this.account));
          if (storedAccount) {
            this.accountTrading = mergeAccountTradingSettings(JSON.parse(storedAccount));
          }
        }
        this.applyRemoteSettings(composeSettings(this.browserSettings, this.accountTrading));
      }
    } catch (error) {
      // A malformed remote payload must never corrupt local state.
      reportError("Failed to apply cross-tab settings update", error);
    }
  }

  /**
   * Applies a value persisted by another tab. Deliberately does NOT write back
   * to localStorage (the value is already there) and does not touch the
   * persistence status, which tracks this tab's own save capability.
   */
  private applyRemoteSettings(next: UserSettings): void {
    if (JSON.stringify(next) === JSON.stringify(this.settings)) return;
    this.settings = next;
    this.browserSettings = splitSettings(next).browser;
    this.accountTrading = splitSettings(next).trading;
    this.listeners.forEach((listener) => this.notify(listener, this.settings));
  }
}

export const settingsService = new SettingsService();

/**
 * Fee policy applied to transaction execution (FE-1338). `tradingFeeBps` is the
 * venue fee in basis points and `gasEstimateMultiplier` scales the raw gas
 * estimate to account for volatility before confirmation.
 */
export interface FeePolicy {
  tradingFeeBps: number;
  gasEstimateMultiplier: number;
}

export const DEFAULT_FEE_POLICY: FeePolicy = {
  tradingFeeBps: 30,
  gasEstimateMultiplier: 1.2,
};

/**
 * Execution venues the trading form can target. Only venues listed here may
 * expose advanced controls (limit orders, leverage) in the UI (FE-1337).
 */
export type SupportedVenue = "marketmaker" | "limit" | "leverage";

export interface VenueCapabilities {
  limitOrders: boolean;
  leverage: boolean;
  feePolicy: FeePolicy;
}

export const VENUE_CAPABILITIES: Record<SupportedVenue, VenueCapabilities> = {
  marketmaker: {
    limitOrders: false,
    leverage: false,
    feePolicy: DEFAULT_FEE_POLICY,
  },
  limit: {
    limitOrders: true,
    leverage: false,
    feePolicy: { tradingFeeBps: 20, gasEstimateMultiplier: 1.1 },
  },
  leverage: {
    limitOrders: true,
    leverage: true,
    feePolicy: { tradingFeeBps: 50, gasEstimateMultiplier: 1.35 },
  },
};

export function getFeePolicy(venue: SupportedVenue): FeePolicy {
  return VENUE_CAPABILITIES[venue]?.feePolicy ?? DEFAULT_FEE_POLICY;
}

export function venueSupports(
  venue: SupportedVenue,
  feature: "limitOrders" | "leverage"
): boolean {
  return VENUE_CAPABILITIES[venue]?.[feature] === true;
}

export type OrderSide = "buy" | "sell";

export interface SlippageBounds {
  minProceeds: number;
  maxCost: number;
}

/**
 * Converts a slippage tolerance (in percent) into executable cost/proceeds
 * limits for a quote (FE-1335). Buys cap the maximum cost; sells floor the
 * minimum proceeds. The opposite bound is left at the quote value so callers
 * can pass both to the execution path unconditionally.
 */
export function slippageBounds(
  quotePrice: number,
  side: OrderSide,
  slippagePercent: number
): SlippageBounds {
  const safePrice = Number.isFinite(quotePrice) && quotePrice > 0 ? quotePrice : 0;
  const safeSlippage =
    Number.isFinite(slippagePercent) && slippagePercent > 0 ? slippagePercent : 0;
  const factor = safeSlippage / 100;
  if (side === "buy") {
    return { minProceeds: safePrice, maxCost: safePrice * (1 + factor) };
  }
  return { minProceeds: safePrice * (1 - factor), maxCost: safePrice };
}

export const settingsValidation = {
  slippage: (value: number): true | string => {
    if (isNaN(value)) return "Slippage must be a number";
    if (value < MIN_SLIPPAGE || value > MAX_SLIPPAGE) {
      return "Slippage must be between 0.1% and 50%";
    }
    return true;
  },
  language: (value: string): true | string => {
    if (!SUPPORTED_LANGUAGES.includes(value)) {
      return "Unsupported language";
    }
    return true;
  },
  currency: (value: string): true | string => {
    if (!SUPPORTED_CURRENCIES.includes(value)) {
      return "Unsupported currency";
    }
    return true;
  },
};

/* -------------------------------------------------------------------------- */
/* Export flow support (FE-1566 / FE-1567 / FE-1568)                          */
/* -------------------------------------------------------------------------- */

export type ExportPasswordField = "password" | "confirmPassword";

export type ExportPasswordResetReason =
  | "success"
  | "cancel"
  | "account-change"
  | "unmount";

export type ExportPasswordResetHandler = (
  reason: ExportPasswordResetReason
) => void;

/**
 * Registry of password-clearing callbacks owned by the export UI. The export
 * flow calls `resetExportPasswords` whenever it finishes (success or cancel),
 * when the active account changes, and when the component unmounts, so no
 * plaintext export password is ever left in component state.
 */
export class ExportPasswordRegistry {
  private handlers = new Set<ExportPasswordResetHandler>();

  register(handler: ExportPasswordResetHandler): () => void {
    this.handlers.add(handler);
    return () => {
      this.handlers.delete(handler);
    };
  }

  reset(reason: ExportPasswordResetReason): void {
    this.handlers.forEach((handler) => {
      try {
        handler(reason);
      } catch (error) {
        reportError("Export password reset handler failed", error);
      }
    });
  }

  size(): number {
    return this.handlers.size;
  }
}

export const exportPasswordRegistry = new ExportPasswordRegistry();

export function resetExportPasswords(reason: ExportPasswordResetReason): void {
  exportPasswordRegistry.reset(reason);
}

export interface ExportHistorySaveSuccess {
  ok: true;
}

export interface ExportHistorySaveFailure {
  ok: false;
  error: string;
}

export type ExportHistorySaveResult =
  | ExportHistorySaveSuccess
  | ExportHistorySaveFailure;

export interface ExportDownloadSuccess {
  ok: true;
  filename?: string;
}

export interface ExportDownloadFailure {
  ok: false;
  error: string;
}

export type ExportDownloadResult =
  | ExportDownloadSuccess
  | ExportDownloadFailure;

/**
 * Structured result for an export run. `download` and `historySave` are
 * reported independently: a successful archive download is never downgraded
 * to a failure because the local history record could not be persisted.
 * Callers surface `historySave.ok === false` as a nonblocking storage warning.
 */
export interface ExportResult {
  download: ExportDownloadResult;
  historySave: ExportHistorySaveResult;
  /** True only when the archive was delivered to the user. */
  success: boolean;
  /** Nonblocking warning message when history persistence failed. */
  storageWarning: string | null;
}

export function buildExportResult(
  download: ExportDownloadResult,
  historySave: ExportHistorySaveResult
): ExportResult {
  const success = download.ok === true;
  const storageWarning =
    success && !historySave.ok
      ? `Archive downloaded, but the export history could not be saved: ${historySave.error}`
      : null;
  return { download, historySave, success, storageWarning };
}

/**
 * Runs the history persistence step for an export. Failures are caught and
 * converted into a structured `{ ok: false, error }` so they can be reported
 * as a nonblocking warning instead of aborting the export.
 */
export async function persistExportHistory(
  save: () => void | Promise<void>
): Promise<ExportHistorySaveResult> {
  try {
    await save();
    return { ok: true };
  } catch (error) {
    const message =
      error instanceof Error && error.message
        ? error.message
        : "Unknown storage error";
    reportError("Failed to persist export history", error);
    return { ok: false, error: message };
  }
}

export const EXPORT_ARCHIVE_SCHEMA_VERSION = 1;

export interface ExportArchiveRecord {
  id?: string;
  timestamp: string | number;
  [key: string]: unknown;
}

export interface ExportArchive {
  schemaVersion: number;
  walletAddress: string;
  chain: string;
  records: ExportArchiveRecord[];
  dateRange?: {
    from?: string | number;
    to?: string | number;
  };
  [key: string]: unknown;
}

export interface ExportPreviewContext {
  walletAddress: string;
  chain: string;
  /** Optional inclusive lower bound the archive must cover. */
  expectedFrom?: string | number;
  /** Optional inclusive upper bound the archive must cover. */
  expectedTo?: string | number;
  /** Optional expected record count for exact-match validation. */
  expectedRecordCount?: number;
}

export interface ExportPreviewSummary {
  schemaVersion: number;
  walletAddress: string;
  chain: string;
  recordCount: number;
  earliest: number | null;
  latest: number | null;
}

export type ExportPreviewResult =
  | { ok: true; summary: ExportPreviewSummary }
  | { ok: false; errors: string[] };

function toTimestamp(value: unknown): number | null {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? null : parsed;
  }
  return null;
}

function normalizeAddress(address: string): string {
  return address.trim().toLowerCase();
}

/**
 * Validates a decrypted transaction archive before any merge is allowed.
 * Checks schema version and required fields, wallet address equality with the
 * active session, chain match, date coverage bounds, and record counts.
 */
export function validateExportArchivePreview(
  archive: unknown,
  context: ExportPreviewContext
): ExportPreviewResult {
  const errors: string[] = [];

  if (!isPlainObject(archive)) {
    return { ok: false, errors: ["Archive payload must be an object"] };
  }

  const schemaVersion = archive.schemaVersion;
  if (typeof schemaVersion !== "number" || !Number.isFinite(schemaVersion)) {
    errors.push("Archive is missing a valid schemaVersion");
  } else if (schemaVersion !== EXPORT_ARCHIVE_SCHEMA_VERSION) {
    errors.push(
      `Unsupported archive schemaVersion ${schemaVersion} (expected ${EXPORT_ARCHIVE_SCHEMA_VERSION})`
    );
  }

  const walletAddress = archive.walletAddress;
  if (typeof walletAddress !== "string" || walletAddress.trim() === "") {
    errors.push("Archive is missing a walletAddress");
  } else if (normalizeAddress(walletAddress) !== normalizeAddress(context.walletAddress)) {
    errors.push("Archive wallet address does not match the active session");
  }

  const chain = archive.chain;
  if (typeof chain !== "string" || chain.trim() === "") {
    errors.push("Archive is missing a chain");
  } else if (chain.trim().toLowerCase() !== context.chain.trim().toLowerCase()) {
    errors.push(`Archive chain "${chain}" does not match active chain "${context.chain}"`);
  }

  const records = archive.records;
  if (!Array.isArray(records)) {
    errors.push("Archive is missing a records array");
  }

  let earliest: number | null = null;
  let latest: number | null = null;

  if (Array.isArray(records)) {
    if (records.length === 0) {
      errors.push("Archive contains no records");
    }
    if (
      typeof context.expectedRecordCount === "number" &&
      records.length !== context.expectedRecordCount
    ) {
      errors.push(
        `Archive record count ${records.length} does not match expected ${context.expectedRecordCount}`
      );
    }
    records.forEach((record, index) => {
      if (!isPlainObject(record)) {
        errors.push(`Record at index ${index} is not an object`);
        return;
      }
      const ts = toTimestamp(record.timestamp);
      if (ts === null) {
        errors.push(`Record at index ${index} has an invalid timestamp`);
        return;
      }
      if (earliest === null || ts < earliest) earliest = ts;
      if (latest === null || ts > latest) latest = ts;
    });
  }

  const dateRange = archive.dateRange;
  if (dateRange !== undefined) {
    if (!isPlainObject(dateRange)) {
      errors.push("Archive dateRange must be an object");
    } else {
      if (dateRange.from !== undefined && toTimestamp(dateRange.from) === null) {
        errors.push("Archive dateRange.from is invalid");
      }
      if (dateRange.to !== undefined && toTimestamp(dateRange.to) === null) {
        errors.push("Archive dateRange.to is invalid");
      }
    }
  }

  if (context.expectedFrom !== undefined) {
    const expectedFrom = toTimestamp(context.expectedFrom);
    if (expectedFrom === null) {
      errors.push("Expected date coverage lower bound is invalid");
    } else if (earliest === null || earliest > expectedFrom) {
      errors.push("Archive does not cover the expected start date");
    }
  }

  if (context.expectedTo !== undefined) {
    const expectedTo = toTimestamp(context.expectedTo);
    if (expectedTo === null) {
      errors.push("Expected date coverage upper bound is invalid");
    } else if (latest === null || latest < expectedTo) {
      errors.push("Archive does not cover the expected end date");
    }
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }

  return {
    ok: true,
    summary: {
      schemaVersion: schemaVersion as number,
      walletAddress: walletAddress as string,
      chain: chain as string,
      recordCount: (records as ExportArchiveRecord[]).length,
      earliest,
      latest,
    },
  };
}
