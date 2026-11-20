// Sliding-window rate limiter.
//
// NOTE: This is an IN-MEMORY implementation, which is correct for a
// single-instance deployment. If we ever scale out to multiple server
// instances, swap this for DB-backed counters (e.g. a rate_limit_events
// table keyed on `key` with a timestamp index) so all instances share
// the same window.

type WindowEntry = number[]; // sorted list of event timestamps (ms)

const windows = new Map<string, WindowEntry>();

// Periodically drop stale keys so the map doesn't grow unbounded.
const CLEANUP_INTERVAL_MS = 10 * 60 * 1000;
let lastCleanup = Date.now();

function cleanup(now: number) {
  if (now - lastCleanup < CLEANUP_INTERVAL_MS) return;
  lastCleanup = now;
  const cutoff = now - 24 * 60 * 60 * 1000; // nothing uses windows > 24h
  const entries = Array.from(windows.entries());
  for (const [key, stamps] of entries) {
    const kept = stamps.filter((t) => t > cutoff);
    if (kept.length === 0) windows.delete(key);
    else windows.set(key, kept);
  }
}

/**
 * Records an attempt and returns whether it is allowed.
 * Sliding window: allows at most `limit` events per `windowMs` for `key`.
 * Returns { allowed, remaining, retryAfterSeconds }.
 */
export function rateLimit(
  key: string,
  limit: number,
  windowMs: number
): { allowed: boolean; remaining: number; retryAfterSeconds: number } {
  const now = Date.now();
  cleanup(now);

  const cutoff = now - windowMs;
  const stamps = (windows.get(key) ?? []).filter((t) => t > cutoff);

  if (stamps.length >= limit) {
    windows.set(key, stamps);
    const oldest = stamps[0];
    const retryAfterSeconds = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
    return { allowed: false, remaining: 0, retryAfterSeconds };
  }

  stamps.push(now);
  windows.set(key, stamps);
  return { allowed: true, remaining: limit - stamps.length, retryAfterSeconds: 0 };
}

/**
 * Extracts the client IP from a Request (or plain header bag).
 *
 * Trust order (verified empirically against this platform's proxy):
 * 1. `cf-connecting-ip` — set/overwritten by the platform's Cloudflare edge;
 *    contains the true client IP and CANNOT be spoofed by the client.
 * 2. `x-real-ip` — set by a trusted reverse proxy when present.
 * 3. The RIGHTMOST entry of `x-forwarded-for` — appended by the nearest
 *    proxy hop. The FIRST entry is client-controllable (a client-sent
 *    X-Forwarded-For header gets prepended), so it must never be trusted.
 */
export function clientIpFromHeaders(headers: { get(name: string): string | null } | Record<string, string | string[] | undefined>): string {
  const get = (name: string): string | null => {
    if (typeof (headers as any).get === 'function') return (headers as any).get(name);
    const v = (headers as Record<string, string | string[] | undefined>)[name];
    return Array.isArray(v) ? v[0] ?? null : v ?? null;
  };
  const cf = get('cf-connecting-ip')?.trim();
  if (cf) return cf;
  const realIp = get('x-real-ip')?.trim();
  if (realIp) return realIp;
  const xff = get('x-forwarded-for');
  if (xff) {
    const parts = xff.split(',').map((s) => s.trim()).filter(Boolean);
    if (parts.length > 0) return parts[parts.length - 1];
  }
  return 'unknown';
}
