// Phase 4A (spec §8.3): shared date formatters + safe name title-casing.
// All date output is en-US. Date-only strings (YYYY-MM-DD) are anchored to
// local midnight so they never shift a day across timezones.

function toDate(d: string | number | Date | null | undefined): Date | null {
  if (d === null || d === undefined || d === '') return null;
  try {
    // Phase 45: a date-only column stored as timestamp arrives as ISO at UTC
    // midnight (…T00:00:00.000Z) — anchor it to local midnight like a bare date.
    const dateOnlyIso = typeof d === 'string' ? /^(\d{4}-\d{2}-\d{2})T00:00:00(\.000)?Z$/.exec(d) : null;
    const date =
      typeof d === 'string' && !d.includes('T') && /^\d{4}-\d{2}-\d{2}$/.test(d)
        ? new Date(d + 'T00:00:00')
        : dateOnlyIso
          ? new Date(dateOnlyIso[1] + 'T00:00:00')
          : new Date(d);
    return isNaN(date.getTime()) ? null : date;
  } catch {
    return null;
  }
}

/** 'Jul 27, 2026' */
export function formatDate(d: string | number | Date | null | undefined, opts?: { timeZone?: string }): string {
  const date = toDate(d);
  if (!date) return '—';
  return date.toLocaleDateString('en-US', {
    month: 'short', day: 'numeric', year: 'numeric',
    ...(opts?.timeZone ? { timeZone: opts.timeZone } : {}),
  });
}

/** 'Jul 27, 1:12 PM' */
export function formatDateTime(d: string | number | Date | null | undefined, opts?: { timeZone?: string }): string {
  const date = toDate(d);
  if (!date) return '—';
  return date.toLocaleString('en-US', {
    month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
    ...(opts?.timeZone ? { timeZone: opts.timeZone } : {}),
  });
}

/** '7/27/26' — dense tables only; one style per table. */
export function formatDateShort(d: string | number | Date | null | undefined, opts?: { timeZone?: string }): string {
  const date = toDate(d);
  if (!date) return '—';
  return date.toLocaleDateString('en-US', {
    month: 'numeric', day: 'numeric', year: '2-digit',
    ...(opts?.timeZone ? { timeZone: opts.timeZone } : {}),
  });
}

/** '1:12 PM' — time-only (conversation thread bubbles under day separators). */
export function formatTime(d: string | number | Date | null | undefined): string {
  const date = toDate(d);
  if (!date) return '—';
  return date.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
}

/**
 * Federal fiscal quarter for a date (FY runs Oct 1 – Sep 30).
 * July 2026 → { fy: 2026, q: 4, label: 'FY26 · Q4' }; Oct 2026 → FY27 · Q1.
 */
export function fiscalQuarter(d: string | number | Date): { fy: number; q: number; label: string } {
  const date = toDate(d) ?? new Date(d);
  const y = date.getFullYear();
  const m = date.getMonth(); // 0-indexed
  const fy = m >= 9 ? y + 1 : y;
  const q = Math.floor(((m + 3) % 12) / 3) + 1;
  return { fy, q, label: `FY${String(fy).slice(-2)} · Q${q}` };
}

/**
 * Safe title-casing for person names (spec §8.3b).
 * Transforms ONLY names that are entirely lowercase or entirely UPPERCASE;
 * mixed-case names (McDonald, O'Brien, DeShawn) are returned untouched.
 * Capitalizes the first letter of each word segment (after space, hyphen,
 * apostrophe, or period).
 */
export function toTitleCase(name: string | null | undefined): string {
  if (!name) return name ?? '';
  const trimmed = name.trim();
  if (!trimmed) return trimmed;
  const letters = trimmed.replace(/[^a-zA-Z]/g, '');
  if (!letters) return trimmed;
  const isAllLower = letters === letters.toLowerCase();
  const isAllUpper = letters === letters.toUpperCase();
  if (!isAllLower && !isAllUpper) return trimmed; // mixed case — leave alone
  return trimmed
    .toLowerCase()
    .replace(/(^|[\s\-'.])([a-z])/g, (_m, sep, ch) => sep + ch.toUpperCase());
}
