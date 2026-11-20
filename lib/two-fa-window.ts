// Single source of truth for the 2FA re-verification window.
// Edge-safe (no Node/Prisma imports) — used by middleware.ts AND auth-options.ts.

export const TWO_FA_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/** True when the last 2FA verification (epoch ms) is inside the window. */
export function isTwoFaFresh(twoFaAt: number | null | undefined, now: number = Date.now()): boolean {
  if (typeof twoFaAt !== 'number' || !Number.isFinite(twoFaAt)) return false;
  return now - twoFaAt < TWO_FA_WINDOW_MS;
}

/**
 * Evaluate a JWT's 2FA state at request time.
 * - Tokens minted after this change carry `twoFaAt` (epoch ms or null) and are
 *   judged against the window on EVERY request, so a session that crosses the
 *   7-day boundary is bounced to /verify on its very next request instead of
 *   after the next 5-minute session refresh.
 * - Legacy tokens (no `twoFaAt` key) fall back to the cached boolean until the
 *   next refresh rewrites them.
 */
export function tokenTwoFaVerified(token: Record<string, unknown>): boolean {
  if ('twoFaAt' in token) {
    const v = token.twoFaAt;
    return isTwoFaFresh(v === null ? null : typeof v === 'number' ? v : undefined);
  }
  return token.twoFaVerified === true;
}
