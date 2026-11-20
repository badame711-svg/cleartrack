// Phase 11: shared clearance-milestone catalog.
//
// MILESTONE_OPTIONS and LABEL_MIGRATION previously lived inline in the admin
// candidate detail client. The read-only candidate view (recruiters/managers)
// needs the same catalog to (a) migrate legacy labels and (b) distinguish
// official milestones from security-internal custom notes — so the single
// source of truth moved here. Pure module: no DB, no env, client-safe.

export const MILESTONE_OPTIONS = [
  'Citizenship documentation requested to initiate the clearance process.',
  'Requested that fingerprints be scheduled to support the clearance processing requirement.',
  'eApp initiated to support the clearance processing.',
  'eApp submission is on hold pending completion of fingerprinting.',
  'eApp approved by SOSi security and submitted to the government for processing.',
  'Interim eligibility granted.',
  'Interim eligibility denied, must wait for final eligibility to be granted.',
  'Final eligibility granted.',
  'Security documents sent to candidate.',
  'eApp initiated for clearance upgrade.',
  'Clearance eligibility upgrade request submitted to the government/awaiting approval.',
  'Reciprocity request has been submitted to the government/awaiting approval.',
  'Security documents received by Security.',
  'Briefed access in DISS.',
  'VAR submitted to the customer for processing.',
  'Candidate has been added to an existing VAR on file with the customer.',
  'VAR approved by customer.',
  'SCI nomination package submitted to customer for approval.',
  'Security package submitted to customer for approval.',
  // Phase 71 §2.2: record-only; behaves exactly like the package-submitted item above.
  'Customer approval received.',
  // Phase 74 §1.1: record-only pair, candidates only; the 5-day alert rule
  // (lib/overdue.ts GOV_*) keys off these exact labels.
  'Gov onboarding docs sent to candidate.',
  'Gov onboarding docs received from candidate.',
  'Candidate did not complete security documents by due date, please reach out to candidate to have them complete. Thank you.',
  'Candidate has been removed from processing.',
];

// Migrate old label names to revised ones (v1 → v2 → v3)
export const LABEL_MIGRATION: Record<string, string> = {
  // v1 → v3
  'Clearance Process Initiated': 'eApp initiated to support the clearance processing.',
  'eApp Approved': 'eApp approved by SOSi security and submitted to the government for processing.',
  'Security Docs Sent': 'Security documents sent to candidate.',
  'Upgrade Initiated (eApp Required)': 'eApp initiated for clearance upgrade.',
  'Upgrade Initiated (No eApp Required)': 'Clearance eligibility upgrade request submitted to the government/awaiting approval.',
  'Security Docs Received': 'Security documents received by Security.',
  'VAR Submitted': 'VAR submitted to the customer for processing.',
  'Added to VAR': 'Candidate has been added to an existing VAR on file with the customer.',
  'VAR Approved': 'VAR approved by customer.',
  'SCI Nom Submitted': 'SCI nomination package submitted to customer for approval.',
  'Security Package Submitted to Customer': 'Security package submitted to customer for approval.',
  // v2 → v3
  'eApp initiated for candidate': 'eApp initiated to support the clearance processing.',
  'eApp released by Security, sent to government': 'eApp approved by SOSi security and submitted to the government for processing.',
  'Interim Eligibility Granted': 'Interim eligibility granted.',
  'Interim Eligibility Denied, Must Wait for Final Eligibility to be Granted': 'Interim eligibility denied, must wait for final eligibility to be granted.',
  'Final Eligibility Granted': 'Final eligibility granted.',
  'Security Documents Sent to Candidate': 'Security documents sent to candidate.',
  'eApp initiated for clearance upgrade': 'eApp initiated for clearance upgrade.',
  'A Customer Service Request (CSR) has been submitted for the candidates upgrade and currently awaiting government approval': 'Clearance eligibility upgrade request submitted to the government/awaiting approval.',
  'Security Documents Received by Security': 'Security documents received by Security.',
  'Briefed Access in DISS': 'Briefed access in DISS.',
  'VAR Submitted to Customer': 'VAR submitted to the customer for processing.',
  'Added candidate to existing VAR': 'Candidate has been added to an existing VAR on file with the customer.',
  'VAR Approved by Customer': 'VAR approved by customer.',
  'SCI Nomination Submitted to Customer': 'SCI nomination package submitted to customer for approval.',
  'Contract Security Package submitted to customer': 'Security package submitted to customer for approval.',
  'Sent email to candidate for citizenship verification': 'Citizenship documentation requested to initiate the clearance process.',
  // v3 → v4 (owner order: 'eAPP' → 'eApp' everywhere). Stored entries written
  // before the rename keep the old spelling; canonicalise them on read.
  'eAPP initiated to support the clearance processing.': 'eApp initiated to support the clearance processing.',
  'eAPP submission is on hold pending completion of fingerprinting.': 'eApp submission is on hold pending completion of fingerprinting.',
  'eAPP initiated for clearance upgrade.': 'eApp initiated for clearance upgrade.',
};

// R-38d: display-layer helper — strips a single trailing period from a
// milestone label at RENDER time only (select options, tracked rows, History
// rows, remove-confirm interpolation). Catalog constants and stored labels are
// untouched: matching keys, the custom-action collision guard, cycle-key
// resolution and the LABEL_MIGRATION exemption all continue to see the
// original periodled strings.
export function displayMilestoneLabel(label: string): string {
  return label.endsWith('.') ? label.slice(0, -1) : label;
}

// Phase 31: the five candidate milestone labels that drive the eApp cycle
// machinery. KEY IS IDENTITY, LABEL IS DISPLAY — each maps to the EXISTING
// milestone-event key, so recording one on a candidate POSTs the same
// /milestone-events API employees use (one-open-cycle, date-order,
// interim-denied-voids, cancel and restart rules bind identically; Phase 30
// already un-gated candidates on that API). Candidate catalog has no
// continuous-vetting opener — 2 openers vs the employees' 3, by design.
export const MILESTONE_CYCLE_EVENT_KEYS: Record<string, string> = {
  'eApp initiated to support the clearance processing.': 'eapp_initiated_initial',
  'eApp initiated for clearance upgrade.': 'eapp_initiated_upgrade',
  'eApp approved by SOSi security and submitted to the government for processing.': 'eapp_approved_submitted_gov',
  'Interim eligibility denied, must wait for final eligibility to be granted.': 'interim_eligibility_denied',
  'Final eligibility granted.': 'final_eligibility_granted',
};

export type StoredMilestone = {
  label: string;
  date: string;
  addedBy?: string;
  sentAt?: string;
  sentTo?: string;
  // Phase 19.1: full timestamp stamped the moment the milestone is marked
  // complete. Day-level `date` cannot order same-day selections; this lets the
  // header reflect the milestone MOST RECENTLY selected. Optional/back-compat.
  completedAt?: string;
  // Phase 20: per-milestone deadline timer. A milestone is "timed" when the
  // user moves it into the Timed Milestones card via its clock button. The
  // user then enters an end date (timerEndDate, YYYY-MM-DD) and presses Send,
  // which officially starts the timer by stamping timerStartedAt (full ISO).
  // All three are inert to the stored candidate.status enum (resolveCandidateStatus
  // reads only label/date) and ride on the clearanceMilestones JSON column — no
  // schema migration. Optional/back-compat: legacy rows have none of them.
  timed?: boolean;
  timerEndDate?: string;
  timerStartedAt?: string;
  // Phase 20 Fix 2: full ISO stamped when the user presses "Action complete"
  // on a started timer — stops the timer and marks the action done.
  timerCompletedAt?: string;
  // Phase 31: optional context note captured by the Candidate Actions recorder.
  note?: string;
  // Phase 31: id of the linked milestone_event row when the entry was recorded
  // through a cycle action (dual-write) — lets removal/uncheck DELETE the event
  // (cancel parity: deleting an initiated event voids its cycle). JSON-only.
  eventId?: number;
};

// Phase 44 §1 (F-3, option c): cycle-keyed labels render FROM milestone_events.
// The candidate-phase list is keyed by label, so re-recording a cycle label
// (eApp initiated for cycle 2) overwrote cycle 1's JSON entry while
// milestone_events kept both. This helper merges the two sources for display:
//   • one row per LIVE event whose key is in MILESTONE_CYCLE_EVENT_KEYS
//     (date = eventDate — events are the cycle truth);
//   • a stored JSON entry is folded INTO an event row when it carries that
//     event's id, or (legacy, no eventId) when label→key AND date match —
//     label+date dedupe; its JSON-only fields (timer, sent, note) ride along;
//   • JSON entries for cycle labels with NO matching event are KEPT as-is
//     (undated/active rows, pre-Phase-31 dated rows);
//   • non-cycle labels are returned untouched; events whose key has no
//     candidate label (e.g. continuous-vetting, fingerprints) are ignored here
//     exactly as before.
// Pure, display-only: nothing is written, no cycle/date rule is touched.
export const CYCLE_KEY_TO_LABEL: Record<string, string> = Object.fromEntries(
  Object.entries(MILESTONE_CYCLE_EVENT_KEYS).map(([label, key]) => [key, label])
);

export type CycleEventSource = {
  id: number;
  key: string;
  eventDate: string; // YYYY-MM-DD
  note?: string | null;
  markedByName?: string | null;
};

export type MergedCycleRow<T> = T & { fromEvent?: boolean; eventId?: number };

export function mergeCycleEventRows<T extends { label: string; date?: string; eventId?: number; note?: string; addedBy?: string; active?: boolean }>(
  entries: T[],
  events: CycleEventSource[]
): { rows: MergedCycleRow<T>[]; folded: T[]; eventRows: MergedCycleRow<T>[] } {
  const cycleEvents = events.filter((e) => CYCLE_KEY_TO_LABEL[e.key]);
  const folded: T[] = [];
  const consumed = new Set<T>();
  const eventRows: MergedCycleRow<T>[] = [];
  for (const e of cycleEvents) {
    const label = CYCLE_KEY_TO_LABEL[e.key];
    // 1) same eventId, 2) legacy label+date match (first unconsumed).
    const match =
      entries.find((m) => !consumed.has(m) && m.eventId === e.id) ??
      entries.find((m) => !consumed.has(m) && m.eventId === undefined && m.label === label && m.date === e.eventDate);
    if (match) { consumed.add(match); folded.push(match); }
    const base = (match ?? { label } as unknown as T);
    eventRows.push({
      ...base,
      label,
      date: e.eventDate,
      active: true,
      addedBy: (match?.addedBy) || e.markedByName || '',
      note: (match?.note) || (e.note ?? undefined),
      eventId: e.id,
      fromEvent: true,
    } as MergedCycleRow<T>);
  }
  const rows: MergedCycleRow<T>[] = [];
  for (const m of entries) {
    if (consumed.has(m)) continue;
    rows.push(m);
  }
  return { rows: [...rows, ...eventRows], folded, eventRows };
}

// Read-only view helper: the OFFICIAL milestones security has completed
// (dated), legacy labels migrated, custom-note entries (labels outside the
// catalog) excluded as security-internal. Sorted chronologically by date.
export function completedOfficialMilestones(clearanceMilestones: unknown): StoredMilestone[] {
  if (!Array.isArray(clearanceMilestones)) return [];
  const out: StoredMilestone[] = [];
  for (const m of clearanceMilestones as any[]) {
    if (!m || typeof m.label !== 'string' || !m.date) continue;
    const label = LABEL_MIGRATION[m.label] || m.label;
    if (!MILESTONE_OPTIONS.includes(label)) continue; // custom note → security-internal
    out.push({ label, date: String(m.date), addedBy: m.addedBy || '', completedAt: m.completedAt ? String(m.completedAt) : '' });
  }
  out.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  return out;
}

// Phase 44 §1 (F-3 c): the /view Clearance Progress timeline — same catalog
// filter as completedOfficialMilestones, but cycle-keyed labels come from live
// milestone_events via mergeCycleEventRows (label+date dedupe), so cycle 1 and
// cycle 2 of the same label are both shown. Display-only.
export function completedOfficialMilestonesWithEvents(clearanceMilestones: unknown, events: CycleEventSource[]): StoredMilestone[] {
  const stored: (StoredMilestone & { eventId?: number })[] = [];
  if (Array.isArray(clearanceMilestones)) {
    for (const m of clearanceMilestones as any[]) {
      if (!m || typeof m.label !== 'string') continue;
      stored.push({ label: LABEL_MIGRATION[m.label] || m.label, date: m.date ? String(m.date) : '', addedBy: m.addedBy || '', completedAt: m.completedAt ? String(m.completedAt) : '', eventId: typeof m.eventId === 'number' ? m.eventId : undefined });
    }
  }
  const merged = mergeCycleEventRows(stored, Array.isArray(events) ? events : []).rows;
  const out: StoredMilestone[] = [];
  for (const m of merged) {
    if (!m.date || !MILESTONE_OPTIONS.includes(m.label)) continue;
    out.push({ label: m.label, date: String(m.date), addedBy: m.addedBy || '', completedAt: m.completedAt || '' });
  }
  out.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  return out;
}

// Phase 19: short header-status labels — one per official milestone. The full
// sentence stays in the milestone list; the candidate-detail header shows this
// concise version so the status always reflects the latest completed milestone.
export const MILESTONE_SHORT_LABELS: Record<string, string> = {
  'Citizenship documentation requested to initiate the clearance process.': 'Citizenship Requested',
  'Requested that fingerprints be scheduled to support the clearance processing requirement.': 'Fingerprints Requested',
  'eApp initiated to support the clearance processing.': 'eApp Initiated',
  'eApp submission is on hold pending completion of fingerprinting.': 'eApp On Hold',
  'eApp approved by SOSi security and submitted to the government for processing.': 'eApp Approved & Submitted',
  'Interim eligibility granted.': 'Interim Eligibility Granted',
  'Interim eligibility denied, must wait for final eligibility to be granted.': 'Interim Eligibility Denied',
  'Final eligibility granted.': 'Final Eligibility Granted',
  'Security documents sent to candidate.': 'Forms Sent',
  'eApp initiated for clearance upgrade.': 'Upgrade eApp Initiated',
  'Clearance eligibility upgrade request submitted to the government/awaiting approval.': 'Upgrade Submitted',
  'Reciprocity request has been submitted to the government/awaiting approval.': 'Reciprocity Submitted',
  'Security documents received by Security.': 'Forms Received',
  'Briefed access in DISS.': 'Briefed in DISS',
  'VAR submitted to the customer for processing.': 'VAR Submitted',
  'Candidate has been added to an existing VAR on file with the customer.': 'Added to VAR',
  'VAR approved by customer.': 'VAR Approved',
  'SCI nomination package submitted to customer for approval.': 'SCI Nomination Submitted',
  'Security package submitted to customer for approval.': 'Security Package Submitted',
  'Customer approval received.': 'Customer Approval Received',
  'Gov onboarding docs sent to candidate.': 'Gov Onboarding Docs Sent',
  'Gov onboarding docs received from candidate.': 'Gov Onboarding Docs Received',
  'Candidate did not complete security documents by due date, please reach out to candidate to have them complete. Thank you.': 'Documents Overdue',
  'Candidate has been removed from processing.': 'Removed from Processing',
};

export type HeaderStatusTone = 'new' | 'progress' | 'cleared';

// Phase 19.2: header-status view of completed milestones. Identical to
// completedOfficialMilestones EXCEPT it also keeps custom free-text notes
// (labels outside the catalog), because a completed/sent custom note must drive
// the header status too (COMMAND). completedOfficialMilestones stays unchanged
// for the read-only view, which still lists official milestones only.
export function completedMilestonesForHeader(clearanceMilestones: unknown): StoredMilestone[] {
  if (!Array.isArray(clearanceMilestones)) return [];
  const out: StoredMilestone[] = [];
  for (const m of clearanceMilestones as any[]) {
    if (!m || typeof m.label !== 'string' || !m.date) continue;
    const label = LABEL_MIGRATION[m.label] || m.label;
    out.push({ label, date: String(m.date), addedBy: m.addedBy || '', completedAt: m.completedAt ? String(m.completedAt) : '' });
  }
  out.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  return out;
}

// Header display label for a stored milestone label: official milestones get
// their concise short label; custom free-text notes are shown verbatim but
// truncated so a long note cannot blow out the header line.
export function headerStatusLabelFor(label: string): string {
  const short = MILESTONE_SHORT_LABELS[label];
  if (short) return short;
  const MAX = 40;
  return label.length > MAX ? `${label.slice(0, MAX - 1).trimEnd()}…` : label;
}

// Phase 19 / 19.1 / 19.2: resolve the candidate-detail HEADER status label. This
// is a DISPLAY derivation only — it does NOT touch the stored candidate.status
// enum (which still drives the All-Candidates badge, Dashboard and Analytics):
//  - Manual 'cleared' stays terminal and wins.
//  - Otherwise the label reflects the milestone MOST RECENTLY SELECTED
//    (completed) — official milestone OR custom note (Phase 19.2). Recency is
//    judged by `completedAt` (a full timestamp stamped when the box is checked /
//    the note is added or sent); legacy rows without it fall back to the
//    day-level `date`, and same-day legacy ties are broken by clearance-process
//    (catalog) order so the furthest-along official milestone shows.
//  - No completed milestone → 'New'.
export function deriveHeaderStatus(
  candidateStatus: string | null | undefined,
  clearanceMilestones: unknown,
): { label: string; tone: HeaderStatusTone } {
  if (candidateStatus === 'cleared') return { label: 'Cleared', tone: 'cleared' };
  const completed = completedMilestonesForHeader(clearanceMilestones);
  if (completed.length === 0) return { label: 'New', tone: 'new' };
  // Sort key: prefer the precise completedAt timestamp; fall back to the
  // day-level date for legacy rows. Both are ISO-8601 so compare lexically.
  const keyOf = (m: StoredMilestone) =>
    m.completedAt && m.completedAt.length > 0 ? m.completedAt : `${m.date}T00:00:00`;
  let best = completed[0];
  let bestKey = keyOf(best);
  let bestIdx = MILESTONE_OPTIONS.indexOf(best.label);
  for (const m of completed) {
    const key = keyOf(m);
    const idx = MILESTONE_OPTIONS.indexOf(m.label);
    if (key > bestKey || (key === bestKey && idx > bestIdx)) {
      best = m;
      bestKey = key;
      bestIdx = idx;
    }
  }
  return { label: headerStatusLabelFor(best.label), tone: 'progress' };
}

// ===== Phase 20: per-milestone deadline timers =====
// A generalized, user-driven deadline timer, distinct from the fixed 3-day
// security-documents overdue rule in lib/overdue.ts. The user moves any
// milestone (official or a custom note) into the "Timed Milestones" card, sets
// an explicit end date, and presses Send to start it. The warning fires when
// today is within 1 day of the end date (COMMAND: "alert warning popping up 1
// day before the timer ends") and again once the end date has passed.
//
// IN-APP ONLY (COMMAND decision A): these timers surface visually; they never
// enqueue or send an email/push. Pure function — server- and client-safe.
export type TimedMilestoneState = 'inactive' | 'running' | 'due_soon' | 'ended' | 'completed';

export interface TimedMilestoneInfo {
  label: string;
  /** end date (YYYY-MM-DD) the user entered; '' when not yet set */
  endDate: string;
  /** full ISO timestamp when Send officially started the timer; null when a draft */
  startedAt: string | null;
  /** full ISO timestamp when "Action complete" stopped the timer; null while running */
  completedAt: string | null;
  state: TimedMilestoneState;
  /** whole days from today to the end date (null when inactive/no end date) */
  daysLeft: number | null;
}

/**
 * Evaluate every timed milestone on a candidate's clearanceMilestones JSON.
 * - Not started (no timerStartedAt) OR no end date  -> 'inactive' (a draft).
 * - Started: daysLeft < 0 -> 'ended'; daysLeft <= 1 -> 'due_soon' (covers the
 *   day before and the day it ends); otherwise 'running'.
 * Custom notes and official milestones are treated identically.
 */
export function timedMilestones(clearanceMilestones: unknown, now: Date = new Date()): TimedMilestoneInfo[] {
  if (!Array.isArray(clearanceMilestones)) return [];
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  const out: TimedMilestoneInfo[] = [];
  for (const m of clearanceMilestones as any[]) {
    if (!m || typeof m.label !== 'string' || m.timed !== true) continue;
    const label = LABEL_MIGRATION[m.label] || m.label;
    const endDate = typeof m.timerEndDate === 'string' ? m.timerEndDate : '';
    const startedAt = m.timerStartedAt ? String(m.timerStartedAt) : null;
    const completedAt = m.timerCompletedAt ? String(m.timerCompletedAt) : null;
    // Phase 20 Fix 2: "Action complete" stops the timer — terminal state, no
    // countdown, and the due_soon/ended warnings never fire for it.
    if (startedAt && completedAt) {
      out.push({ label, endDate, startedAt, completedAt, state: 'completed', daysLeft: null });
      continue;
    }
    if (!startedAt || !endDate) {
      out.push({ label, endDate, startedAt, completedAt, state: 'inactive', daysLeft: null });
      continue;
    }
    const end = new Date(endDate + 'T00:00:00');
    if (Number.isNaN(end.getTime())) {
      out.push({ label, endDate, startedAt, completedAt, state: 'inactive', daysLeft: null });
      continue;
    }
    const daysLeft = Math.floor((end.getTime() - today.getTime()) / (24 * 60 * 60 * 1000));
    let state: TimedMilestoneState;
    if (daysLeft < 0) state = 'ended';
    else if (daysLeft <= 1) state = 'due_soon';
    else state = 'running';
    out.push({ label, endDate, startedAt, completedAt, state, daysLeft });
  }
  return out;
}
