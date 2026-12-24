"use client";

export interface ErrorReport {
  message: string;
  stack?: string;
  componentStack?: string;
  level: "error" | "warning" | "info";
  context?: Record<string, any>;
  timestamp: string;
  userAgent: string;
  url: string;
}

const STORAGE_KEY = "gate_delay_error_reports";
const MAX_ERRORS = 50;
const REDACTED = "[REDACTED]";

const SENSITIVE_KEY_PATTERN =
  /^(authorization|token|access[_-]?token|refresh[_-]?token|private[_-]?key|seed[_-]?phrase|mnemonic|secret|password|api[_-]?key|signature)$/i;

const BEARER_PATTERN = /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi;
const HEX_PRIVATE_KEY_PATTERN = /\b0x[a-fA-F0-9]{64}\b/g;
const MNEMONIC_PATTERN =
  /\b(?:[a-z]{3,10}\s+){11}[a-z]{3,10}\b|\b(?:[a-z]{3,10}\s+){23}[a-z]{3,10}\b/gi;

function isSensitiveKey(key: string): boolean {
  return SENSITIVE_KEY_PATTERN.test(key);
}

function scrubString(value: string): string {
  return value
    .replace(BEARER_PATTERN, `Bearer ${REDACTED}`)
    .replace(HEX_PRIVATE_KEY_PATTERN, REDACTED)
    .replace(MNEMONIC_PATTERN, REDACTED);
}

export function redactErrorMessage(message: string): string {
  return scrubString(message);
}

function isPlainObject(value: unknown): value is Record<string, any> {
  if (typeof value !== "object" || value === null) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export function redactSecrets<T>(value: T, seen: WeakSet<object> = new WeakSet()): T {
  if (typeof value === "string") {
    return scrubString(value) as unknown as T;
  }

  if (Array.isArray(value)) {
    if (seen.has(value)) return "[Circular]" as unknown as T;
    seen.add(value);
    return value.map((item) => redactSecrets(item, seen)) as unknown as T;
  }

  if (isPlainObject(value)) {
    if (seen.has(value)) return "[Circular]" as unknown as T;
    seen.add(value);
    const result: Record<string, any> = {};
    for (const [key, val] of Object.entries(value)) {
      if (isSensitiveKey(key)) {
        result[key] = REDACTED;
      } else {
        result[key] = redactSecrets(val, seen);
      }
    }
    return result as unknown as T;
  }

  return value;
}

function redactReport(report: ErrorReport): ErrorReport {
  return {
    ...report,
    message: typeof report.message === "string" ? scrubString(report.message) : report.message,
    stack: typeof report.stack === "string" ? scrubString(report.stack) : report.stack,
    componentStack:
      typeof report.componentStack === "string"
        ? scrubString(report.componentStack)
        : report.componentStack,
    context: report.context !== undefined ? redactSecrets(report.context) : report.context,
    url: typeof report.url === "string" ? scrubString(report.url) : report.url,
  };
}

class ErrorReporter {
  private errors: ErrorReport[] = [];
  private listeners: Set<(errors: ErrorReport[]) => void> = new Set();

  constructor() {
    if (typeof window !== "undefined") {
      try {
        const stored = localStorage.getItem(STORAGE_KEY);
        if (stored) {
          const parsed = JSON.parse(stored);
          if (Array.isArray(parsed)) {
            this.errors = parsed.map((report) => redactReport(report));
          }
        }
      } catch (e) {
        console.error("Failed to load error reports from localStorage", e);
      }
    }
  }

  getErrors(): ErrorReport[] {
    return this.errors;
  }

  getErrorsByLevel(level: "error" | "warning" | "info"): ErrorReport[] {
    return this.errors.filter((e) => e.level === level);
  }

  getRecentErrors(n: number): ErrorReport[] {
    return this.errors.slice(-n);
  }

  clearErrors(): void {
    this.errors = [];
    this.saveAndNotify();
  }

  exportErrors(): string {
    return JSON.stringify(this.errors.map((report) => redactReport(report)), null, 2);
  }

  downloadErrors(): void {
    if (typeof window === "undefined") return;
    try {
      const json = this.exportErrors();
      const blob = new Blob([json], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `gatedelay-error-logs-${new Date().toISOString()}.json`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch (e) {
      console.error("Failed to download error logs", e);
    }
  }

  addReport(level: "error" | "warning" | "info", message: string, context?: any, errorStack?: string): void {
    const report: ErrorReport = {
      message: scrubString(message),
      level,
      context: context !== undefined ? redactSecrets(context) : context,
      stack: errorStack ? scrubString(errorStack) : errorStack,
      timestamp: new Date().toISOString(),
      userAgent: typeof navigator !== "undefined" ? navigator.userAgent : "Server",
      url: typeof window !== "undefined" ? scrubString(window.location.href) : "Server",
    };

    this.errors = [report, ...this.errors].slice(0, MAX_ERRORS);
    this.saveAndNotify();
  }

  subscribe(listener: (errors: ErrorReport[]) => void): () => void {
    this.listeners.add(listener);
    // Emit initial value
    listener(this.errors);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private saveAndNotify(): void {
    if (typeof window !== "undefined") {
      try {
        localStorage.setItem(
          STORAGE_KEY,
          JSON.stringify(this.errors.map((report) => redactReport(report)))
        );
      } catch (e) {
        console.error("Failed to save error reports to localStorage", e);
      }
    }
    this.listeners.forEach((listener) => listener(this.errors));
  }
}

export const errorReporter = new ErrorReporter();

export function reportError(error: Error | string | unknown, context?: any): void {
  let message = "Unknown error";
  let stack = "";

  if (error instanceof Error) {
    message = error.message;
    stack = error.stack || "";
  } else if (typeof error === "string") {
    message = error;
  } else {
    try {
      message = String(error);
    } catch (_) {}
  }

  errorReporter.addReport("error", message, context, stack);
}

export function reportWarning(message: string, context?: any): void {
  errorReporter.addReport("warning", message, context);
}

export function reportInfo(message: string, context?: any): void {
  errorReporter.addReport("info", message, context);
}
