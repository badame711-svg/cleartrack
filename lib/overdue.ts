// Phase 7 Stage 1 (ruling G2): ONE shared overdue rule, consumed by every
// surface — the overdue_documents push, the NOTIF_ID_OVERDUE_DOCUMENTS_REMINDER
// email sweep, the dashboard overdue card, and the candidate-status-view badge.
//
// Source of truth (generalized from the pre-Phase-7 dashboard rule):
// a candidate is OVERDUE when the "Security documents sent to candidate."
// milestone is dated 3 or more days ago AND the "Security documents received
// by Security." milestone is absent or undated. Label matching includes the
// same legacy-label fallbacks the dashboard rule used (LABEL_MIGRATION
// variants). The 3-day threshold is fixed by ruling (hardcoded).
//
// Pure functions — safe on server and client; no DB, no env.

export const OVERDUE_THRESHOLD_DAYS = 3;

// Phase 14 Fix A: exported — the candidate-status resolver (lib/candidate-status.ts)
// must use the SAME label sets as the overdue rule (ruling: no fork).
export const SENT_LABELS = [
  'Security documents sent to candidate.',
  'Security Documents Sent to Candidate', // legacy label (pre-migration)
];
export const RECEIVED_LABELS = [
  'Security documents received by Security.',
  'Security Documents Received by Security', // legacy label (pre-migration)
];

export type MilestoneEntry = { label?: string; date?: string } & Record<string, unknown>;

export interface SecurityDocsOverdueInfo {
  /** "sent" milestone is present and dated */
  sent: boolean;
  /** date string (YYYY-MM-DD) of the sent milestone, when present */
  sentDate: string | null;
  /** "received" milestone is present and dated */
  received: boolean;
  /** whole days elapsed since the sent date (null when not sent) */
  daysSinceSent: number | null;
  /** sent ≥ 3 days ago and not received */
  overdue: boolean;
}

function findDated(milestones: MilestoneEntry[], labels: string[]): MilestoneEntry | undefined {
  return milestones.find((m) => m?.label != null && labels.includes(String(m.label)) && m?.date);
}

/**
 * Phase 74: shared evaluator for a dated sent/received pair. The existing
 * security-docs rule and the Gov onboarding docs rule both run through this
 * function with their own labels + threshold; the day-count convention
 * (local midnight, floor) is therefore identical by construction.
 */
function pairOverdueInfo(
  clearanceMilestones: unknown,
  sentLabels: string[],
  receivedLabels: string[],
  thresholdDays: number,
  now: Date
): SecurityDocsOverdueInfo {
  const none: SecurityDocsOverdueInfo = { sent: false, sentDate: null, received: false, daysSinceSent: null, overdue: false };
  if (!Array.isArray(clearanceMilestones)) return none;
  const milestones = clearanceMilestones as MilestoneEntry[];

  const sentItem = findDated(milestones, sentLabels);
  if (!sentItem) return none;
  const sentDate = String(sentItem.date);
  const sentAt = new Date(sentDate + 'T00:00:00');
  if (Number.isNaN(sentAt.getTime())) return none;

  const receivedItem = findDated(milestones, receivedLabels);
  const received = Boolean(receivedItem);

  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  const daysSinceSent = Math.floor((today.getTime() - sentAt.getTime()) / (24 * 60 * 60 * 1000));

  return {
    sent: true,
    sentDate,
    received,
    daysSinceSent,
    overdue: !received && daysSinceSent >= thresholdDays,
  };
}

/** Evaluate the shared rule against a candidate's clearanceMilestones JSON. */
export function securityDocsOverdueInfo(clearanceMilestones: unknown, now: Date = new Date()): SecurityDocsOverdueInfo {
  return pairOverdueInfo(clearanceMilestones, SENT_LABELS, RECEIVED_LABELS, OVERDUE_THRESHOLD_DAYS, now);
}

// ===== Gov onboarding docs rule (Phase 74, owner ruling) =====
// Independent 5-day rule on the candidate-only catalog pair. Deliberately NOT
// folded into SENT_LABELS/RECEIVED_LABELS: those feed the status resolver
// (lib/candidate-status.ts) and this rule never changes candidate.status.
export const GOV_OVERDUE_THRESHOLD_DAYS = 5;
export const GOV_SENT_LABELS = ['Gov onboarding docs sent to candidate.'];
export const GOV_RECEIVED_LABELS = ['Gov onboarding docs received from candidate.'];

export function govDocsOverdueInfo(clearanceMilestones: unknown, now: Date = new Date()): SecurityDocsOverdueInfo {
  return pairOverdueInfo(clearanceMilestones, GOV_SENT_LABELS, GOV_RECEIVED_LABELS, GOV_OVERDUE_THRESHOLD_DAYS, now);
}

export function isCandidateGovOverdue(clearanceMilestones: unknown, now: Date = new Date()): boolean {
  return govDocsOverdueInfo(clearanceMilestones, now).overdue;
}

/** Convenience boolean — the single overdue predicate for all surfaces. */
export function isCandidateOverdue(clearanceMilestones: unknown, now: Date = new Date()): boolean {
  return securityDocsOverdueInfo(clearanceMilestones, now).overdue;
}

// ===== Timer suppression (Phase 11 item 6) =====
// The reminder sweep (lib/notifications/overdue.ts) excludes candidates at
// the query level with:
//   where: { deletedAt: null, archivedAt: null, status: { not: 'cleared' }, personType: 'candidate' }
// This is the SAME rule expressed as a predicate for display surfaces, so the
// timer a page shows can never disagree with what the sweep would act on.
// Phase 28.1: personType='candidate' added to BOTH — employees are excluded
// from every overdue surface (sweep, push, dashboard card, badges, timers).
// Consumed by: the admin detail-page timer, the read-only /view timer, the
// candidates-list "docs not received" badge, and the status-view overdue
// badge. Do not fork or hardcode a second copy of these exclusions.

export interface CandidateTimerScope {
  status?: string | null;
  archivedAt?: Date | string | null;
  deletedAt?: Date | string | null;
  personType?: string | null;
}

export type TimerSuppressionReason = 'deleted' | 'archived' | 'cleared' | 'employee';

/** Why the timer is suppressed for this candidate, or null when it runs. */
export function timerSuppressionReason(candidate: CandidateTimerScope | null | undefined): TimerSuppressionReason | null {
  if (!candidate) return null;
  if (candidate.deletedAt) return 'deleted';
  if (candidate.archivedAt) return 'archived';
  if (candidate.status === 'cleared') return 'cleared';
  if (candidate.personType === 'employee') return 'employee'; // Phase 28.1
  return null;
}

export interface SecurityDocsTimerInfo extends SecurityDocsOverdueInfo {
  /** timer suppressed — no day count, no overdue styling */
  suppressed: boolean;
  suppressedReason: TimerSuppressionReason | null;
}

/**
 * The candidate-state-aware timer evaluation: the milestone-derived overdue
 * rule, with `overdue` forced false when the candidate is cleared, archived,
 * or deleted (exactly the sweep's exclusions).
 */
export function securityDocsTimerInfo(
  candidate: CandidateTimerScope | null | undefined,
  clearanceMilestones: unknown,
  now: Date = new Date()
): SecurityDocsTimerInfo {
  const base = securityDocsOverdueInfo(clearanceMilestones, now);
  const reason = timerSuppressionReason(candidate);
  if (reason) return { ...base, overdue: false, suppressed: true, suppressedReason: reason };
  return { ...base, suppressed: false, suppressedReason: null };
}

/** Phase 74: the Gov onboarding docs twin of securityDocsTimerInfo — same suppression reasons. */
export function govDocsTimerInfo(
  candidate: CandidateTimerScope | null | undefined,
  clearanceMilestones: unknown,
  now: Date = new Date()
): SecurityDocsTimerInfo {
  const base = govDocsOverdueInfo(clearanceMilestones, now);
  const reason = timerSuppressionReason(candidate);
  if (reason) return { ...base, overdue: false, suppressed: true, suppressedReason: reason };
  return { ...base, suppressed: false, suppressedReason: null };
}
