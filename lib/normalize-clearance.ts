/**
 * Normalize clearance type strings to canonical forms:
 *   - "TS", "Top Secret" → "Top Secret"
 *   - "TS/SCI", "TS / SCI", "Top Secret/SCI", "Top-Secret SCI", "Top Secret / SCI" → "TS/SCI"
 *   - Everything else passes through unchanged
 */
export function normalizeClearance(val: string | null | undefined): string {
  if (!val) return '';
  const trimmed = val.trim();
  const upper = trimmed.toUpperCase().replace(/[\s\-]+/g, ' ');

  // Match TS/SCI variants first (before plain TS)
  // Covers: TS/SCI, TS / SCI, Top Secret/SCI, Top Secret / SCI, Top-Secret SCI, TOP SECRET/SCI, etc.
  if (
    upper === 'TS/SCI' ||
    upper === 'TS / SCI' ||
    upper === 'TOP SECRET/SCI' ||
    upper === 'TOP SECRET / SCI' ||
    upper === 'TOP SECRET SCI' ||
    upper === 'TOPSECRET/SCI' ||
    upper === 'TOPSECRET SCI'
  ) {
    return 'TS/SCI';
  }

  // Plain Top Secret / TS
  if (upper === 'TS' || upper === 'TOP SECRET' || upper === 'TOPSECRET') {
    return 'Top Secret';
  }

  return trimmed;
}
