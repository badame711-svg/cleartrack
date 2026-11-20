// ClearTrack push alerts — ntfy.sh publisher (best effort ONLY).
//
// Email remains the channel of record. A push failure must NEVER block or
// fail the email pipeline: sendPush never throws, times out after 5 seconds,
// and logs failures to console + audit log.
//
// ── PERMANENT SECURITY RULE — DO NOT ADD CODES OR ACCOUNT EMAILS ──────────
// NEVER send verification codes, 2FA codes, password-reset links, invitation
// links, or welcome/account emails through this channel. The ntfy topic is a
// shared broadcast: EVERY subscribed phone receives EVERY message. A login
// code pushed here would let any subscriber hijack another person's login.
// Codes and account emails stay off this topic permanently.
// ────────────────────────────────────────────────────────────────
//
// The topic name IS the credential (anyone who knows it can read the feed).
// It lives ONLY in the NTFY_TOPIC environment variable — it must never
// appear in code, logs, error messages, or audit details.
//
// Phase 7 Stage 1 (rulings G3 + G5.3):
//  • RUNTIME ALLOWLIST — only the five surviving event classes plus 'test'
//    may publish. Any other event is REFUSED: nothing is sent, a
//    'push_blocked' audit row is written, and the call returns false.
//  • PAYLOAD TRIM — payloads are composed HERE, not by callers. Title is
//    "{event label} — {candidate name}"; the body is a fixed generic phrase
//    per class; the click URL is the candidate deep link. No message
//    excerpts, sender names, contract names, clearance levels, or counts
//    ever reach the shared topic.

import { logAuditEvent } from '@/lib/audit-log';

// R-O-P (M-1, 2026-08-18): DEV PUSH GUARD — mirrors the R-O enqueue guard.
// Hazard class: the ntfy topic is a real shared broadcast; a dev-session
// sendPush would publish to every subscribed phone. Outside production,
// sendPush no-ops BEFORE any side effect (no HTTP publish, no audit rows)
// and logs one suppression line per call plus one import-time decision line
// (emitted below at module load — R-O-P rider, shipped with the 23A deploy —
// matching the R-O enqueue guard instead of waiting for the first sendPush
// call). Production behavior is byte-identical: the guard is false when
// NODE_ENV === 'production' and every call falls through unchanged.
const pg = globalThis as any;

export function pushGuardActive(): boolean {
  return process.env.NODE_ENV !== 'production';
}

function logPushGuardDecisionOnce(): void {
  if (pg.__cleartrackPushGuardDecisionLogged) return;
  pg.__cleartrackPushGuardDecisionLogged = true;
  if (pushGuardActive()) {
    console.log(
      `[cleartrack] push guard ACTIVE — reason: NODE_ENV=${process.env.NODE_ENV ?? '(unset)'} (sendPush publishes nothing outside production; each suppressed push is logged)`
    );
  } else {
    console.log(
      '[cleartrack] push guard INACTIVE — reason: NODE_ENV=production (push path unchanged)'
    );
  }
}

// R-O-P rider: emit the guard decision line at module import (not lazily on
// first sendPush) so every boot states the push posture up front.
logPushGuardDecisionOnce();

// The surviving push classes + the admin test alert. Adding a class here
// requires an owner ruling — this list is the enforcement point.
// Phase 74 (owner ruling §1.3): 'overdue_gov_documents' added — the Gov
// onboarding docs 5-day twin of 'overdue_documents'.
export const PUSH_EVENTS = [
  'new_message',
  'candidate_added',
  'candidate_cleared',
  'personnel_update',
  'overdue_documents',
  'overdue_gov_documents',
  'test',
] as const;

export type PushEvent = (typeof PUSH_EVENTS)[number];

// Fixed per-class copy (G3). Bodies carry zero candidate/message data.
const EVENT_COPY: Record<PushEvent, { label: string; body: string; high?: boolean }> = {
  // Phase 9: display label only — the event KEY stays `new_message`.
  new_message: { label: 'Update', body: 'An update was posted. Open ClearTrack to read it.' },
  candidate_added: { label: 'New candidate', body: 'A candidate was added to the pipeline.' },
  candidate_cleared: { label: 'Cleared security', body: 'A candidate has cleared security.' },
  personnel_update: { label: 'Update sent', body: 'A candidate update was sent to assigned personnel.' },
  overdue_documents: { label: 'Overdue documents', body: 'Security documents have not been received. Action required.', high: true },
  overdue_gov_documents: { label: 'Overdue Gov onboarding docs', body: 'Gov onboarding docs have not been received. Action required.', high: true },
  test: { label: 'ClearTrack test alert', body: 'If you can read this, push alerts are working.' },
};

export type PushParams = {
  /** Event class — must be on the allowlist or the send is refused. */
  event: string;
  /** Candidate display name for the title. Ignored (and never sent) for 'test'. */
  candidateName?: string;
  /** Candidate deep link. */
  clickUrl?: string;
};

/**
 * Publish one push notification. Best effort: returns true on HTTP 2xx,
 * false on any failure or refusal. Never throws. Uses the ntfy JSON publish
 * format (headers can't carry non-ASCII characters like accented names).
 */
export async function sendPush(params: PushParams): Promise<boolean> {
  // R-O-P: outside production, publish NOTHING (and write no audit rows).
  if (pushGuardActive()) {
    logPushGuardDecisionOnce();
    console.log(`[push] SUPPRESSED by dev guard — event '${params.event}' — nothing published`);
    return false;
  }

  // Runtime allowlist (G5.3): unknown events are refused and audited.
  if (!(PUSH_EVENTS as readonly string[]).includes(params.event)) {
    console.error(`[push] BLOCKED non-allowlisted event '${params.event}' — nothing sent`);
    try {
      await logAuditEvent({
        userEmail: 'system@cleartrack',
        userName: 'ClearTrack Push',
        action: 'push_blocked',
        details: `refused non-allowlisted push event '${params.event}'`,
      });
    } catch { /* audit is best-effort */ }
    return false;
  }
  const event = params.event as PushEvent;

  const topic = process.env.NTFY_TOPIC;
  if (!topic) {
    console.warn('[push] NTFY_TOPIC not configured — push skipped');
    return false;
  }

  const copy = EVENT_COPY[event];
  const title =
    event === 'test'
      ? copy.label
      : `${copy.label} — ${(params.candidateName || 'Candidate').trim()}`;

  const high = Boolean(copy.high); // 'high' is reserved for the two overdue-documents classes
  const payload: Record<string, unknown> = {
    topic,
    title: title.slice(0, 200),
    message: copy.body,
    priority: high ? 4 : 3,
  };
  if (high) payload.tags = ['rotating_light'];
  if (params.clickUrl) payload.click = params.clickUrl;

  let ok = false;
  let failDetail = '';
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    const res = await fetch('https://ntfy.sh', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    clearTimeout(timer);
    ok = res.ok;
    if (!ok) failDetail = `HTTP ${res.status}`;
  } catch (e: any) {
    failDetail = e?.name === 'AbortError' ? 'timeout' : (e?.message || 'network error');
  }

  if (!ok) {
    // Console + audit only — the caller's email flow continues untouched.
    console.error(`[push] send failed (${event}): ${failDetail} — email pipeline unaffected`);
  }
  try {
    await logAuditEvent({
      userEmail: 'system@cleartrack',
      userName: 'ClearTrack Push',
      action: ok ? 'push_sent' : 'push_failed',
      details: `${event}: ${title}${ok ? '' : ` — ${failDetail}`}`,
    });
  } catch {
    // audit is itself best-effort here
  }
  return ok;
}
