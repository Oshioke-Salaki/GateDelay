function pad(value: number): string {
  return String(value).padStart(2, "0");
}

export function toLocalDateInputValue(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function toLocalDateTimeInputValue(date: Date): string {
  return `${toLocalDateInputValue(date)}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function parseLocalDateInputValue(value: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(year, month - 1, day);
  if (
    date.getFullYear() !== year ||
    date.getMonth() !== month - 1 ||
    date.getDate() !== day
  ) {
    return null;
  }
  return date;
}

export function getBrowserTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "local time";
}

export type LocalDateTimeStatus = "unambiguous" | "ambiguous" | "nonexistent";

export interface LocalDateTimeCandidate {
  /** Resolved UTC offset in the form '+02:00' / '-05:00'. */
  offset: string;
  /** Offset in minutes east of UTC. */
  offsetMinutes: number;
  /** Resulting UTC deadline as an ISO string. */
  utcIso: string;
}

export interface LocalDateTimePreview {
  /** The local date/time input value that was parsed, e.g. 'YYYY-MM-DDTHH:mm'. */
  localInput: string;
  /** Human-readable local date/time, e.g. '2024-03-31 02:30'. */
  localDateTime: string;
  /** Whether the local time maps to a single instant, two instants, or none. */
  status: LocalDateTimeStatus;
  /** Resolved offset for unambiguous times (and the first candidate otherwise). */
  offset: string | null;
  /** Resolved UTC deadline ISO string for unambiguous times (first candidate otherwise). */
  utcIso: string | null;
  /** All valid interpretations; length 2 when ambiguous, 0 when nonexistent. */
  candidates: LocalDateTimeCandidate[];
}

interface ParsedLocalDateTime {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
}

function parseLocalDateTimeInputValue(value: string): ParsedLocalDateTime | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value);
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);

  if (month < 1 || month > 12) return null;
  if (day < 1 || day > 31) return null;
  if (hour < 0 || hour > 23) return null;
  if (minute < 0 || minute > 59) return null;

  const check = new Date(year, month - 1, day);
  if (
    check.getFullYear() !== year ||
    check.getMonth() !== month - 1 ||
    check.getDate() !== day
  ) {
    return null;
  }

  return { year, month, day, hour, minute };
}

function formatLocalDateTime(parts: ParsedLocalDateTime): string {
  return `${parts.year}-${pad(parts.month)}-${pad(parts.day)} ${pad(parts.hour)}:${pad(parts.minute)}`;
}

function formatOffset(offsetMinutes: number): string {
  const sign = offsetMinutes < 0 ? "-" : "+";
  const abs = Math.abs(offsetMinutes);
  const hours = Math.floor(abs / 60);
  const minutes = abs % 60;
  return `${sign}${pad(hours)}:${pad(minutes)}`;
}

function getOffsetMinutesAt(utcMillis: number): number {
  // getTimezoneOffset returns minutes *behind* UTC, so negate it.
  return -new Date(utcMillis).getTimezoneOffset();
}

function matchesLocalParts(utcMillis: number, parts: ParsedLocalDateTime): boolean {
  const date = new Date(utcMillis);
  return (
    date.getFullYear() === parts.year &&
    date.getMonth() === parts.month - 1 &&
    date.getDate() === parts.day &&
    date.getHours() === parts.hour &&
    date.getMinutes() === parts.minute
  );
}

/**
 * Converts a local date/time input value ('YYYY-MM-DDTHH:mm') into a DST-aware
 * preview containing the local time, resolved UTC offset, resulting UTC
 * deadline, and whether the time is unambiguous, ambiguous (DST overlap), or
 * nonexistent (DST gap).
 *
 * Returns null when the input value cannot be parsed.
 */
export function previewLocalDateTimeConversion(
  value: string,
): LocalDateTimePreview | null {
  const parts = parseLocalDateTimeInputValue(value);
  if (!parts) return null;

  const localDateTime = formatLocalDateTime(parts);
  const naiveUtcMillis = Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
  );

  // Probe candidate offsets around the target instant. DST transitions are at
  // most a couple of hours, so sampling a window of +/- 24h in 30 minute steps
  // reliably discovers every offset that could apply to this local time.
  const candidateOffsets = new Set<number>();
  const probeWindowMs = 24 * 60 * 60 * 1000;
  const probeStepMs = 30 * 60 * 1000;
  for (let delta = -probeWindowMs; delta <= probeWindowMs; delta += probeStepMs) {
    candidateOffsets.add(getOffsetMinutesAt(naiveUtcMillis + delta));
  }
  // Always include the offset at the naive instant itself.
  candidateOffsets.add(getOffsetMinutesAt(naiveUtcMillis));

  const candidates: LocalDateTimeCandidate[] = [];
  const seenUtc = new Set<number>();
  for (const offsetMinutes of candidateOffsets) {
    const utcMillis = naiveUtcMillis - offsetMinutes * 60 * 1000;
    if (seenUtc.has(utcMillis)) continue;
    if (!matchesLocalParts(utcMillis, parts)) continue;
    // Confirm the offset actually applies at the resolved instant.
    if (getOffsetMinutesAt(utcMillis) !== offsetMinutes) continue;
    seenUtc.add(utcMillis);
    candidates.push({
      offset: formatOffset(offsetMinutes),
      offsetMinutes,
      utcIso: new Date(utcMillis).toISOString(),
    });
  }

  candidates.sort((a, b) => a.offsetMinutes - b.offsetMinutes);

  if (candidates.length === 0) {
    return {
      localInput: value,
      localDateTime,
      status: "nonexistent",
      offset: null,
      utcIso: null,
      candidates: [],
    };
  }

  if (candidates.length > 1) {
    return {
      localInput: value,
      localDateTime,
      status: "ambiguous",
      offset: candidates[0].offset,
      utcIso: candidates[0].utcIso,
      candidates,
    };
  }

  return {
    localInput: value,
    localDateTime,
    status: "unambiguous",
    offset: candidates[0].offset,
    utcIso: candidates[0].utcIso,
    candidates,
  };
}

/**
 * Resolves a local date/time input value to a UTC ISO string, optionally using
 * an explicit offset (in minutes east of UTC) to disambiguate DST overlaps.
 * Returns null when the time cannot be resolved (invalid input, nonexistent
 * time, or ambiguous time without an explicit offset).
 */
export function resolveLocalDateTimeToUtcIso(
  value: string,
  explicitOffsetMinutes?: number,
): string | null {
  const preview = previewLocalDateTimeConversion(value);
  if (!preview) return null;

  if (preview.status === "nonexistent") return null;

  if (preview.status === "ambiguous") {
    if (explicitOffsetMinutes === undefined) return null;
    const match = preview.candidates.find(
      (candidate) => candidate.offsetMinutes === explicitOffsetMinutes,
    );
    return match ? match.utcIso : null;
  }

  return preview.utcIso;
}