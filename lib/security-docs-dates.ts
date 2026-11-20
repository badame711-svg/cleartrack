// Phase 72 (owner ruling): the Initial Training Tracker and the
// "Avg Days — Security Training" tile (Phase 78: mean, was median) READ the two security-documents
// timed actions — "Security documents sent to candidate." (Date Sent) and
// "Security documents received by Security." (Date Completed) — from the
// record's clearanceMilestones JSON. This helper reproduces exactly the value
// the Timed Actions card displays: labels are migrated (legacy casing →
// canonical, LABEL_MIGRATION), the LAST stored entry per canonical label wins
// (the card builds a Map keyed by migrated label), and only a YYYY-MM-DD date
// counts. Pure read — never touches the timer / overdue / notification rules
// in lib/overdue.ts (which this file only imports label constants from).
import { LABEL_MIGRATION } from '@/lib/milestones';
import { SENT_LABELS, RECEIVED_LABELS } from '@/lib/overdue';

const SENT_CANONICAL = SENT_LABELS[0];
const RECEIVED_CANONICAL = RECEIVED_LABELS[0];

export interface SecurityDocsDates {
  /** YYYY-MM-DD of the displayed "Security docs sent to candidate" entry, or null */
  sent: string | null;
  /** YYYY-MM-DD of the displayed "Received by Security" entry, or null */
  received: string | null;
}

const DAY_RE = /^\d{4}-\d{2}-\d{2}/;

export function securityDocsDates(clearanceMilestones: unknown): SecurityDocsDates {
  const out: SecurityDocsDates = { sent: null, received: null };
  if (!Array.isArray(clearanceMilestones)) return out;
  let sentEntry: unknown = undefined;
  let receivedEntry: unknown = undefined;
  for (const m of clearanceMilestones) {
    if (!m || typeof m !== 'object' || Array.isArray(m)) continue;
    const raw = (m as { label?: unknown }).label;
    if (typeof raw !== 'string') continue;
    const label = LABEL_MIGRATION[raw] || raw;
    if (label === SENT_CANONICAL) sentEntry = m;
    else if (label === RECEIVED_CANONICAL) receivedEntry = m;
  }
  const dayOf = (e: unknown): string | null => {
    const d = (e as { date?: unknown } | undefined)?.date;
    return typeof d === 'string' && DAY_RE.test(d) ? d.slice(0, 10) : null;
  };
  out.sent = dayOf(sentEntry);
  out.received = dayOf(receivedEntry);
  return out;
}

/** UTC-midnight Date for a YYYY-MM-DD day (same derivation as other milestone dates). */
export function utcDayFromString(day: string | null): Date | null {
  if (!day) return null;
  const d = new Date(`${day}T00:00:00.000Z`);
  return Number.isNaN(d.getTime()) ? null : d;
}
