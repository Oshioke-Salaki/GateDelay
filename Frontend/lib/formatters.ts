const DEFAULT_LOCALE = "en-US";

export function formatOdds(value: number | null | undefined, locale = DEFAULT_LOCALE): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "N/A";

  return new Intl.NumberFormat(locale, {
    style: "percent",
    minimumFractionDigits: 0,
    maximumFractionDigits: value < 0.1 ? 1 : 0,
  }).format(value);
}

export function formatPercentage(value: number | null | undefined, locale = DEFAULT_LOCALE): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "N/A";

  return new Intl.NumberFormat(locale, {
    style: "percent",
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  }).format(value / 100);
}

export function formatTokenAmount(value: number | null | undefined, token = "", locale = DEFAULT_LOCALE): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return token ? `N/A ${token}` : "N/A";

  const amount = new Intl.NumberFormat(locale, {
    minimumFractionDigits: value === 0 ? 0 : 2,
    maximumFractionDigits: value < 1 ? 6 : 2,
  }).format(value);

  return token ? `${amount} ${token}` : amount;
}

export function formatLiquidity(value: number | null | undefined, locale = DEFAULT_LOCALE): string {
  return formatCompactCurrency(value, locale);
}

export function formatVolume(value: number | null | undefined, locale = DEFAULT_LOCALE): string {
  return formatCompactCurrency(value, locale);
}

export function formatCurrency(value: number | null | undefined, locale = DEFAULT_LOCALE): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "N/A";

  return new Intl.NumberFormat(locale, {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: value % 1 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(value);
}

function formatCompactCurrency(value: number | null | undefined, locale: string): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "N/A";

  return new Intl.NumberFormat(locale, {
    style: "currency",
    currency: "USD",
    notation: Math.abs(value) >= 10_000 ? "compact" : "standard",
    maximumFractionDigits: Math.abs(value) >= 10_000 ? 1 : 0,
  }).format(value);
}

export type AnalyticsUnit = "currency" | "percentage" | "token" | "count";

export interface AnalyticsFormatOptions {
  unit?: AnalyticsUnit;
  token?: string;
  locale?: string;
  /** When true, percentage values are already expressed as 0-100 rather than 0-1. */
  percentageIsWhole?: boolean;
}

/**
 * Formats a value for an accessible analytics table cell using the same units
 * and formatting rules as the corresponding chart series.
 */
export function formatAnalyticsValue(
  value: number | null | undefined,
  options: AnalyticsFormatOptions = {},
): string {
  const { unit = "count", token = "", locale = DEFAULT_LOCALE, percentageIsWhole = false } = options;

  switch (unit) {
    case "currency":
      return formatCompactCurrency(value, locale);
    case "percentage":
      if (typeof value !== "number" || !Number.isFinite(value)) return "N/A";
      return formatPercentage(percentageIsWhole ? value : value * 100, locale);
    case "token":
      return formatTokenAmount(value, token, locale);
    case "count":
    default:
      if (typeof value !== "number" || !Number.isFinite(value)) return "N/A";
      return new Intl.NumberFormat(locale, {
        maximumFractionDigits: Number.isInteger(value) ? 0 : 2,
      }).format(value);
  }
}

/** Formats an analytics table column header, appending the unit label when relevant. */
export function formatAnalyticsUnitLabel(unit: AnalyticsUnit, token = ""): string {
  switch (unit) {
    case "currency":
      return "USD";
    case "percentage":
      return "%";
    case "token":
      return token || "Tokens";
    case "count":
    default:
      return "";
  }
}

/** Formats a timestamp for analytics table rows (e.g. chart x-axis labels). */
export function formatAnalyticsTimestamp(
  value: number | string | Date | null | undefined,
  locale = DEFAULT_LOCALE,
): string {
  if (value === null || value === undefined) return "N/A";

  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "N/A";

  return new Intl.DateTimeFormat(locale, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}
