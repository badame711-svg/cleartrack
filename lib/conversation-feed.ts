// Phase 5B — Conversation timeline: derive lifecycle EVENTS and per-message
// delivery RECEIPTS from existing data (candidate fields, audit_log rows,
// auto_emails, notification_queue). No new tables; no schema changes.
//
// Receipts path taken: NotificationQueue.messageIds (Json) already links every
// conversation send to the message ids it covered, and processed rows are
// UPDATED to status sent/failed (never deleted). So the message→send mapping
// is derived entirely from existing notification_queue rows — the optional
// auto_emails.messageIds column was NOT needed.

import { prisma } from '@/lib/db';
import { EMPLOYEE_MILESTONES, CUSTOM_EVENT_KEY } from '@/lib/employee-milestones';
import { displayMilestoneLabel, LABEL_MIGRATION, MILESTONE_CYCLE_EVENT_KEYS } from '@/lib/milestones';

// Phase 25C: key → label map for employee action feed events.
// Phase 41: key === 'custom' labels from the audit row's customLabel (F.2:
// key is identity, label is display — never matched against milestone_events).
const EMPLOYEE_MILESTONE_LABELS = new Map(EMPLOYEE_MILESTONES.map((m) => [m.key, m.label]));
function employeeMilestoneLabel(key: string, customLabel?: unknown): string {
  if (key === CUSTOM_EVENT_KEY) {
    return typeof customLabel === 'string' && customLabel ? customLabel : 'Custom action';
  }
  return EMPLOYEE_MILESTONE_LABELS.get(key) || key || 'action';
}

export type FeedEvent = {
  type: 'event';
  id: string;
  kind:
    | 'created'
    | 'intake_sent'
    | 'intake_regenerated'
    | 'intake_received'
    | 'cleared'
    | 'archived'
    | 'restored'
    | 'overdue_reminder'
    | 'update_sent'
    | 'portal_verified'
    | 'portal_download'
    | 'requirement_approved'
    | 'requirements_complete'
    // Phase 6C
    | 'portal_signed'
    | 'requirement_rejected'
    // Phase 6D
    | 'portal_ink_submitted'
    // Phase 6E
    | 'training_completed'
    // Phase 6H
    | 'requirement_countersigned'
    // Phase 20 Fix 1
    | 'timer_started'
    // Phase 20 Fix 2
    | 'timer_completed'
    // Phase 25C: employee action (milestone event) marked — feed event only
    | 'milestone_marked'
    // Phase 39 §4: tracked action removed — feed event only (no email/push)
    | 'milestone_removed';
  at: string; // ISO timestamp
  phrase: string; // bold event phrase
  detail?: string | null; // e.g. "— Jane & Bob notified" / "to Jane, Bob"
  // Phase 16 (Fix 1): full untruncated text for the hover tooltip when the
  // rendered phrase/detail may be visually clipped (long update content or
  // recipient lists). Optional; display-layer only, no data ever lost.
  title?: string | null;
  actor?: string | null; // display name of who did it (when known)
  // Phase 6H: when present, the client renders this event as a chat-style
  // MESSAGE BUBBLE from the person who did it (instead of a quiet centered
  // row). STAFF-ONLY: candidate actions (signed/submitted/completed training)
  // must NEVER carry bubble info — candidates are not conversation
  // participants; their activity renders as quiet centered event rows.
  // senderEmail lets the client right-align the bubble when the viewer is
  // the sender.
  bubble?: { senderName: string; senderEmail?: string | null; candidate?: boolean };
};

export type MessageReceipt = {
  sentTo: { name: string; email: string }[];
  failed: { name: string; email: string }[];
  sentAt: string | null; // latest send time in the batch
};

function nameFromEmail(email: string): string {
  const local = (email || '').split('@')[0] || email || '';
  const pretty = local
    .split(/[._-]+/)
    .filter(Boolean)
    .map((w) => w[0].toUpperCase() + w.slice(1))
    .join(' ')
    .trim();
  return pretty || email;
}

function joinNames(names: string[]): string {
  const uniq = Array.from(new Set(names.filter(Boolean)));
  if (uniq.length === 0) return '';
  if (uniq.length <= 2) return uniq.join(' & ');
  return `${uniq.slice(0, -1).join(', ')} & ${uniq[uniq.length - 1]}`;
}

function safeParse(details: string | null): any {
  if (!details) return null;
  try { return JSON.parse(details); } catch { return null; }
}

// Phase 39 §2: the recording DAY in America/New_York — the timezone the
// recording form seeds eventDate from (it defaults to the user's local
// today). A UTC comparison would misclassify evening-ET markings (~4-5h/day)
// as backdated. 'en-CA' formats as YYYY-MM-DD.
const EASTERN_DAY_FMT = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/New_York',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});
function easternDay(d: Date): string {
  return EASTERN_DAY_FMT.format(d);
}

const EVENT_AUDIT_ACTIONS = [
  'intake_link_regenerated',
  'intake_marked_received',
  'candidate_archived',
  'candidate_unarchived',
  'candidate_status_changed',
  'notification_email_sent',
  'portal_otp_verified',
  'portal_download',
  'requirement_approved',
  'intake_requirements_complete',
  // Phase 6C
  'portal_signed',
  'requirement_rejected',
  // Phase 6D
  'portal_ink_submitted',
  // Phase 6E
  'portal_training_completed',
  // Phase 6H
  'requirement_countersigned',
  // Phase 20 Fix 1: Timed Milestone "Send" (timer start — in-app only)
  'milestone_timer_started',
  // Phase 20 Fix 2: Timed Milestone "Action complete" (timer stop — in-app only)
  'milestone_timer_completed',
  // Phase 25C: employee action marked (owner-ordered amendment of the
  // "milestone marking EMITS NOTHING" rule — the marking now surfaces as a
  // FEED EVENT so managers can see it in the conversation; still no email/push)
  'milestone_marked',
  // Phase 39 §4: removals surface in the feed (removal visibility — before
  // this, soft-deleting a tracked action was invisible in Activity). One row
  // per removal; a cycle consequence is a detail on that row, never a
  // separate cycle_voided row. Still no email/push. Audit rows untouched.
  'milestone_removed',
  // Phase 55: JSON-only (record-only catalog / sec-docs / timed) actions are
  // saved by the candidate PATCH and never reach /milestone-events, so the
  // only trace is the candidate_updated (or candidate_status_changed) audit
  // row's milestoneDiff. Whitelisted for the feed; rendered by (g6) behind a
  // strict milestoneDiff gate — every other candidate_updated row is ignored.
  'candidate_updated',
] as const;

type DeriveInputs = {
  candidate: {
    id: number;
    firstName: string | null;
    createdAt: Date;
    clearedAt: Date | null;
    archivedAt: Date | null;
    createdBy: { name: string | null; email: string } | null;
    // Phase 40 R-40a: the live clearanceMilestones JSON — needed to decide
    // whether a timer is still visible on the Timed Actions card.
    clearanceMilestones?: unknown;
  };
  autoEmails: { id: number; triggerEvent: string; toEmail: string; sentAt: Date; status: string }[];
  personnel: { name: string; email: string }[];
  audits: { id: number; action: string; userName: string | null; userEmail: string | null; details: string | null; createdAt: Date }[];
};

// Single-candidate builder — fetches inputs then derives. Behavior is identical
// to the original monolithic function; Phase 16 split fetch from derivation so
// the candidate list can batch-fetch inputs and reuse the SAME derivation.
export async function buildConversationEvents(candidateId: number): Promise<FeedEvent[]> {
  const candidate = await prisma.candidate.findUnique({
    where: { id: candidateId },
    select: {
      id: true,
      firstName: true,
      personType: true,
      createdAt: true,
      clearedAt: true,
      archivedAt: true,
      clearanceMilestones: true,
      createdBy: { select: { name: true, email: true } },
    },
  });
  if (!candidate) return [];

  const [autoEmails, personnel, auditRows] = await Promise.all([
    prisma.autoEmail.findMany({
      where: { candidateId },
      orderBy: { sentAt: 'asc' },
      select: { id: true, triggerEvent: true, toEmail: true, sentAt: true, status: true },
    }),
    prisma.candidatePersonnel.findMany({
      where: { candidateId },
      select: { name: true, email: true },
    }),
    prisma.auditLog.findMany({
      where: {
        action: { in: EVENT_AUDIT_ACTIONS as unknown as string[] },
        OR: [
          { details: { contains: `"candidateId":${candidateId},` } },
          { details: { contains: `"candidateId":${candidateId}}` } },
        ],
      },
      orderBy: { createdAt: 'asc' },
      select: { id: true, action: true, userName: true, userEmail: true, details: true, createdAt: true },
    }),
  ]);

  // Exact-match guard: the `contains` filter can never false-positive across
  // ids because of the trailing `,`/`}`, but verify via parsed JSON anyway.
  const audits = auditRows.filter((r) => {
    const d = safeParse(r.details);
    return d && Number(d.candidateId) === candidateId;
  });

  return deriveConversationEvents({ candidate, autoEmails, personnel, audits });
}

// Batch builder — fetches inputs for MANY candidates in a bounded number of
// queries (one per input table, NOT one per candidate) and derives each with
// the same pure derivation. Used by the candidate list API so the recruiter/
// manager expander activity count matches the read-only feed with no N+1.
export async function buildConversationEventsBatch(
  candidateIds: number[]
): Promise<Map<number, FeedEvent[]>> {
  const result = new Map<number, FeedEvent[]>();
  const ids = Array.from(new Set(candidateIds.filter((n) => Number.isFinite(n))));
  if (ids.length === 0) return result;

  const [candidates, autoEmails, personnel, auditRows] = await Promise.all([
    prisma.candidate.findMany({
      where: { id: { in: ids } },
      select: {
        id: true,
        firstName: true,
        personType: true,
        createdAt: true,
        clearedAt: true,
        archivedAt: true,
        clearanceMilestones: true,
        createdBy: { select: { name: true, email: true } },
      },
    }),
    prisma.autoEmail.findMany({
      where: { candidateId: { in: ids } },
      orderBy: { sentAt: 'asc' },
      select: { id: true, candidateId: true, triggerEvent: true, toEmail: true, sentAt: true, status: true },
    }),
    prisma.candidatePersonnel.findMany({
      where: { candidateId: { in: ids } },
      select: { candidateId: true, name: true, email: true },
    }),
    prisma.auditLog.findMany({
      where: {
        action: { in: EVENT_AUDIT_ACTIONS as unknown as string[] },
        OR: ids.flatMap((cid) => [
          { details: { contains: `"candidateId":${cid},` } },
          { details: { contains: `"candidateId":${cid}}` } },
        ]),
      },
      orderBy: { createdAt: 'asc' },
      select: { id: true, action: true, userName: true, userEmail: true, details: true, createdAt: true },
    }),
  ]);

  const aeByC = new Map<number, typeof autoEmails>();
  for (const e of autoEmails) {
    const arr = aeByC.get(e.candidateId) ?? [];
    arr.push(e);
    aeByC.set(e.candidateId, arr);
  }
  const persByC = new Map<number, typeof personnel>();
  for (const p of personnel) {
    const arr = persByC.get(p.candidateId) ?? [];
    arr.push(p);
    persByC.set(p.candidateId, arr);
  }
  const auditByC = new Map<number, typeof auditRows>();
  for (const r of auditRows) {
    const d = safeParse(r.details);
    const cid = d ? Number(d.candidateId) : NaN;
    if (!Number.isFinite(cid) || !ids.includes(cid)) continue;
    const arr = auditByC.get(cid) ?? [];
    arr.push(r);
    auditByC.set(cid, arr);
  }

  for (const candidate of candidates) {
    result.set(
      candidate.id,
      deriveConversationEvents({
        candidate,
        autoEmails: aeByC.get(candidate.id) ?? [],
        personnel: persByC.get(candidate.id) ?? [],
        audits: auditByC.get(candidate.id) ?? [],
      })
    );
  }
  for (const id of ids) if (!result.has(id)) result.set(id, []);
  return result;
}

// Pure derivation — no DB access. Given a candidate and its already-fetched
// autoEmails, personnel and (candidate-scoped, EVENT_AUDIT_ACTIONS-filtered)
// audit rows, produce the ordered lifecycle event feed. Body is the original
// derivation verbatim.
export function deriveConversationEvents({ candidate, autoEmails, personnel, audits }: DeriveInputs): FeedEvent[] {
  // Phase 6H: candidate-action events use the candidate's first name
  // ("Pamela signed SF-312") instead of the generic "Candidate".
  const who = (candidate.firstName || '').trim() || 'Candidate';

  const emailToName = new Map<string, string>();
  for (const p of personnel) {
    const key = (p.email || '').toLowerCase();
    if (key && p.name && !emailToName.has(key)) emailToName.set(key, p.name);
  }
  const displayName = (email: string) => emailToName.get((email || '').toLowerCase()) || nameFromEmail(email);

  const events: FeedEvent[] = [];

  // (a) Candidate created — compress candidate_added_* notification emails
  // into this single event as "— X & Y notified" (never separate rows).
  const addedEmails = autoEmails.filter(
    (e) => e.triggerEvent?.startsWith('candidate_added') && e.status === 'sent'
  );
  const notified = joinNames(addedEmails.map((e) => displayName(e.toEmail)));
  events.push({
    type: 'event',
    id: 'evt-created',
    kind: 'created',
    at: candidate.createdAt.toISOString(),
    phrase: 'Candidate created',
    actor: candidate.createdBy?.name || null,
    detail: notified ? `— ${notified} notified` : null,
  });

  // (b) Intake link sent / regenerated.
  const regens = audits.filter((r) => r.action === 'intake_link_regenerated');
  // Original send time: the first regen's recorded prior.sentAt. (The intake
  // link columns were removed in the Phase 7 descope; regeneration audit rows
  // are the surviving record of the original send.)
  let originalSentAt: Date | null = null;
  if (regens.length > 0) {
    const prior = safeParse(regens[0].details)?.prior;
    originalSentAt = prior?.sentAt ? new Date(prior.sentAt) : null;
  }
  if (originalSentAt) {
    // The initial send happens during creation — attribute to the creator
    // when it is within 5 minutes of createdAt; otherwise actor unknown.
    const nearCreation = Math.abs(originalSentAt.getTime() - candidate.createdAt.getTime()) < 5 * 60 * 1000;
    events.push({
      type: 'event',
      id: 'evt-intake-sent',
      kind: 'intake_sent',
      at: originalSentAt.toISOString(),
      phrase: 'Security documents sent to candidate',
      actor: nearCreation ? candidate.createdBy?.name || null : null,
      bubble: {
        senderName: (nearCreation ? candidate.createdBy?.name : null) || 'Security team',
        senderEmail: nearCreation ? candidate.createdBy?.email || null : null,
      },
    });
  }
  for (const r of regens) {
    events.push({
      type: 'event',
      id: `evt-regen-${r.id}`,
      kind: 'intake_regenerated',
      at: r.createdAt.toISOString(),
      phrase: 'Security documents sent to candidate',
      detail: '(new intake link)',
      actor: r.userName || null,
      bubble: { senderName: r.userName || 'Security team', senderEmail: r.userEmail || null },
    });
  }

  // (c) Intake marked received. Sourced from the earliest
  // intake_marked_received audit row (the intakeSubmittedAt column was
  // removed in the Phase 7 descope).
  {
    const marked = audits
      .filter((r) => r.action === 'intake_marked_received')
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
    if (marked.length > 0) {
      const first = marked[0];
      events.push({
        type: 'event',
        id: 'evt-intake-received',
        kind: 'intake_received',
        at: first.createdAt.toISOString(),
        phrase: 'Intake marked received',
        actor: first.userName || null,
        detail: null,
      });
    }
  }

  // (d) Marked complete / cleared.
  if (candidate.clearedAt) {
    // Actor (Phase 49): the LATEST candidate_status_changed audit row whose
    // transition landed on 'cleared' (details.status.to === 'cleared', or a
    // legacy row whose changes include 'markCleared'). Proximity to clearedAt
    // is no longer required — a security/admin-supplied clearedDate makes
    // clearedAt differ from the audit time by design. Fallback for rows
    // without a recorded transition: nearest 'status' change within 10 min.
    let actor: string | null = null;
    let best = 10 * 60 * 1000;
    for (const r of audits) {
      if (r.action !== 'candidate_status_changed') continue;
      const d = safeParse(r.details);
      if (!Array.isArray(d?.changes)) continue;
      const toCleared = d?.status?.to === 'cleared' || d.changes.includes('markCleared');
      if (toCleared) { actor = r.userName || null; best = -1; continue; } // audits asc → last wins
      if (best < 0 || !d.changes.includes('status')) continue;
      const diff = Math.abs(r.createdAt.getTime() - candidate.clearedAt.getTime());
      if (diff < best) { best = diff; actor = r.userName || null; }
    }
    events.push({
      type: 'event',
      id: 'evt-cleared',
      kind: 'cleared',
      at: candidate.clearedAt.toISOString(),
      phrase: 'Marked complete',
      actor,
    });
  }

  // (e) Archived / restored — one event per audit row; fall back to the
  // archivedAt timestamp when it exists with no audit trail.
  const archiveRows = audits.filter(
    (r) => r.action === 'candidate_archived' || r.action === 'candidate_unarchived'
  );
  for (const r of archiveRows) {
    const isArchive = r.action === 'candidate_archived';
    events.push({
      type: 'event',
      id: `evt-arch-${r.id}`,
      kind: isArchive ? 'archived' : 'restored',
      at: r.createdAt.toISOString(),
      phrase: isArchive ? 'Candidate archived' : 'Candidate restored',
      actor: r.userName || null,
    });
  }
  if (archiveRows.length === 0 && candidate.archivedAt) {
    events.push({
      type: 'event',
      id: 'evt-archived',
      kind: 'archived',
      at: candidate.archivedAt.toISOString(),
      phrase: 'Candidate archived',
      actor: null,
    });
  }

  // (f) Overdue reminders — group auto_emails rows sent in the same run
  // (≤ 2 minutes apart) into one event. Phase 74: the Gov onboarding docs
  // rule is grouped separately under its own trigger event and phrase.
  const overdueGroups: { trigger: string; phrase: string }[] = [
    { trigger: 'overdue_reminder', phrase: 'Overdue reminder sent' },
    { trigger: 'gov_docs_overdue_reminder', phrase: 'Overdue Gov onboarding docs reminder sent' },
  ];
  for (const og of overdueGroups) {
    const overdue = autoEmails.filter((e) => e.triggerEvent === og.trigger && e.status === 'sent');
    let group: typeof overdue = [];
    const flushOverdue = () => {
      if (group.length === 0) return;
      const last = group[group.length - 1];
      events.push({
        type: 'event',
        id: `evt-overdue-${group[0].id}`,
        kind: 'overdue_reminder',
        at: last.sentAt.toISOString(),
        phrase: og.phrase,
        detail: `to ${joinNames(group.map((e) => displayName(e.toEmail)))}`,
      });
      group = [];
    };
    for (const e of overdue) {
      if (group.length > 0 && e.sentAt.getTime() - group[group.length - 1].sentAt.getTime() > 2 * 60 * 1000) {
        flushOverdue();
      }
      group.push(e);
    }
    flushOverdue();
  }

  // (g) Update sent via Send update / Quick Send — one event per batch, from
  // the notification_email_sent audit rows this phase starts writing (JSON
  // details with trigger 'personnel_update'). Historical batches predating
  // this phase were never recorded and therefore show no event.
  for (const r of audits) {
    if (r.action !== 'notification_email_sent') continue;
    const d = safeParse(r.details);
    if (d?.trigger !== 'personnel_update') continue;
    const recipients: string[] = Array.isArray(d.recipients) ? d.recipients.map(String).filter(Boolean) : [];
    const labels: string[] = Array.isArray(d.labels) ? d.labels.map(String).filter(Boolean) : [];
    if (labels.length > 0) {
      // Phase 16 (Fix 1): state WHAT was sent — the milestone label(s) and/or
      // free-text note carried in the update — not merely that mail went out.
      // Recipients stay visible. The full text is also placed in `title` for
      // hover so nothing is lost if a long list is visually clipped.
      const content = labels.map(displayMilestoneLabel).join('; ');
      const recipientList = recipients.join(', ');
      events.push({
        type: 'event',
        id: `evt-update-${r.id}`,
        kind: 'update_sent',
        at: r.createdAt.toISOString(),
        phrase: `sent an update — ${content}`,
        detail: recipientList ? `→ ${recipientList}` : null,
        title: recipientList ? `${content} → ${recipientList}` : content,
        actor: r.userName || null,
      });
    } else {
      // No content was recorded for this send — either it predates content
      // capture (Phase 16 Fix 1), or the notification carried no milestone /
      // message text at all. Render that fact honestly rather than the old
      // recipient-only "Update sent to X" wording, so the row never implies a
      // message is being hidden. We NEVER invent content: contentless rows
      // stay contentless by design (Option B, disclosed to COMMAND).
      const names = joinNames(recipients);
      events.push({
        type: 'event',
        id: `evt-update-${r.id}`,
        kind: 'update_sent',
        at: r.createdAt.toISOString(),
        phrase: 'sent a notification — no message text',
        detail: names ? `to ${names}` : null,
        actor: r.userName || null,
      });
    }
  }

  // (g2)/(g3) Phase 20 Fix 1+2 — Timed Milestone timer starts / completes.
  // The Send in the Timed Actions card stamps timerStartedAt only (in-app, no
  // email); "Action complete" stamps timerCompletedAt. The audit rows are the
  // only trace. Per owner request (Aug 6 2026) started rows show only the
  // milestone message — no "ends {date}" suffix.
  //
  // Phase 40 R-40a — conditional rendering: a timer row renders ONLY when the
  // timer is no longer visible on the Timed Actions card — i.e. the timer was
  // cleared, the entry removed, or the row belongs to a superseded
  // start/complete pair from a restarted timer. Suppressed while the timer is
  // live on the card (running or completed). Stated consequence: a timer that
  // is started, runs, and completes normally produces NO feed rows — its whole
  // life is on the card. Actor / wall-clock live in the audit log.
  //
  // Matching is by label (audit rows carry `label`; the JSON entry is
  // label-keyed) with LABEL_MIGRATION applied to both sides. The row that
  // belongs to the CURRENT timer is the LATEST timer_started audit row for the
  // label (and, for completion, the latest timer_completed row written after
  // that start) — ordering by audit id avoids comparing client-stamped
  // timestamps against server clocks.
  const normLabel = (l: unknown) => {
    const raw = typeof l === 'string' ? l.trim() : '';
    return LABEL_MIGRATION[raw] || raw;
  };
  const liveTimers = new Map<string, { started: boolean; completed: boolean }>();
  if (Array.isArray(candidate.clearanceMilestones)) {
    for (const m of candidate.clearanceMilestones as any[]) {
      if (!m || typeof m.label !== 'string' || m.timed !== true) continue;
      const started = typeof m.timerStartedAt === 'string' && m.timerStartedAt.trim().length > 0;
      if (!started) continue;
      const completed = typeof m.timerCompletedAt === 'string' && m.timerCompletedAt.trim().length > 0;
      liveTimers.set(normLabel(m.label), { started, completed });
    }
  }
  const latestStartByLabel = new Map<string, number>();
  const latestCompleteByLabel = new Map<string, number>();
  for (const r of audits) {
    if (r.action !== 'milestone_timer_started' && r.action !== 'milestone_timer_completed') continue;
    const d = safeParse(r.details);
    const key = normLabel(d?.label);
    const map = r.action === 'milestone_timer_started' ? latestStartByLabel : latestCompleteByLabel;
    if ((map.get(key) ?? -1) < r.id) map.set(key, r.id);
  }
  const timerRowSuppressed = (action: string, key: string, auditId: number): boolean => {
    const live = liveTimers.get(key);
    if (!live) return false; // cleared / removed / never started → render
    const curStart = latestStartByLabel.get(key) ?? -1;
    if (action === 'milestone_timer_started') return auditId === curStart;
    // completion: suppressed only when the card shows the completed badge and
    // this is the completion of the CURRENT start.
    if (!live.completed) return false;
    const curComplete = latestCompleteByLabel.get(key) ?? -1;
    return auditId === curComplete && curComplete > curStart;
  };

  for (const r of audits) {
    if (r.action !== 'milestone_timer_started') continue;
    const d = safeParse(r.details);
    const rawLabel = typeof d?.label === 'string' && d.label.trim() ? d.label.trim() : 'milestone';
    if (timerRowSuppressed(r.action, normLabel(rawLabel), r.id)) continue;
    const label = displayMilestoneLabel(rawLabel);
    events.push({
      type: 'event',
      id: `evt-timer-${r.id}`,
      kind: 'timer_started',
      at: r.createdAt.toISOString(),
      phrase: `started a timer — ${label}`,
      detail: null,
      title: label,
      actor: r.userName || null,
    });
  }

  for (const r of audits) {
    if (r.action !== 'milestone_timer_completed') continue;
    const d = safeParse(r.details);
    const rawLabel = typeof d?.label === 'string' && d.label.trim() ? d.label.trim() : 'milestone';
    if (timerRowSuppressed(r.action, normLabel(rawLabel), r.id)) continue;
    const label = displayMilestoneLabel(rawLabel);
    events.push({
      type: 'event',
      id: `evt-timer-done-${r.id}`,
      kind: 'timer_completed',
      at: r.createdAt.toISOString(),
      phrase: `completed a timed action — ${label}`,
      detail: 'action complete',
      title: `${label} — action complete`,
      actor: r.userName || null,
    });
  }

  // (g4) Phase 25C — employee action (milestone event) marked. Derived at
  // read time from the existing 'milestone_marked' audit rows. Feed event
  // ONLY — no email, no push (owner-ordered amendment of the EMITS-NOTHING
  // rule).
  //
  // Phase 61 — UNCONDITIONAL rendering (retires Phase 39 §3). Every
  // milestone_marked audit row renders, same-day or not, live or removed.
  // §3 (Phase 39) suppressed same-day markings of still-live events on the
  // premise that "the tracked list already states it with attribution"; it
  // let a row through only when BACKDATED or when the event had since been
  // REMOVED. WHY RETIRED: Phase 55 rejected that same premise for JSON-only
  // actions (they render unconditionally in (g6)), and it fails harder here —
  // cycle actions are the significant ones, and the two paths must not
  // disagree about whether a recorded action appears in Activity. The feed
  // derives at read time, so historical same-day rows appear retroactively.
  // (g5) removal rows and the R-40a timer suppression are NOT covered by
  // this ruling and are unchanged. No duplication with (g6): its cycle-label
  // skip (isCycleLabel after LABEL_MIGRATION) drops the five cycle keys from
  // the JSON path, and employee-catalog keys never get a JSON twin.
  //
  // Phase 39 §2 — UNCHANGED: the "dated YYYY-MM-DD" detail is emitted only
  // when the marking is backdated (effective date ≠ recording day, compared
  // in America/New_York); on a same-day marking it restated the row's own
  // timestamp.
  for (const r of audits) {
    if (r.action !== 'milestone_marked') continue;
    const d = safeParse(r.details);
    const label = displayMilestoneLabel(employeeMilestoneLabel(typeof d?.key === 'string' ? d.key : '', d?.customLabel));
    const dated = typeof d?.eventDate === 'string' && d.eventDate ? d.eventDate.slice(0, 10) : '';
    const backdated = !!dated && dated !== easternDay(r.createdAt);
    events.push({
      type: 'event',
      id: `evt-empaction-${r.id}`,
      kind: 'milestone_marked',
      at: r.createdAt.toISOString(),
      // Phase 30: candidates run eApp cycles too — the phrase follows the
      // record's current phase (employee/candidate action).
      phrase: `recorded ${(candidate as any).personType === 'employee' ? 'an employee' : 'a candidate'} action — ${label}`,
      detail: backdated ? `dated ${dated}` : null,
      title: dated ? `${label} — ${dated}` : label,
      actor: r.userName || null,
    });
  }

  // (g5) Phase 39 §4 — tracked action removed. One row per removal; when the
  // removal also had a cycle consequence, that is a DETAIL on this row (the
  // cycle_voided audit action stays un-whitelisted — never a second row).
  // Label comes from the before-snapshot in the milestone_removed audit row.
  // Detail wording mirrors the R-38c remove-confirm consequence-by-anchor
  // logic (which mirrors the DELETE route). Feed event ONLY — no email/push.
  for (const r of audits) {
    if (r.action !== 'milestone_removed') continue;
    const d = safeParse(r.details);
    const label = displayMilestoneLabel(
      employeeMilestoneLabel(typeof d?.before?.key === 'string' ? d.before.key : '', d?.before?.customLabel)
    );
    const cc = d?.cycleConsequence;
    let detail: string | null = null;
    if (cc && typeof cc.cycleId === 'number') {
      if (cc.kind === 'voided') detail = `voided eApp cycle #${cc.cycleId}`;
      else if (cc.kind === 'approved_unlinked') detail = `stepped cycle #${cc.cycleId} back to awaiting approval`;
      else if (cc.kind === 'final_unlinked_reopened') detail = `reopened cycle #${cc.cycleId}`;
      // 'final_unlinked' — final anchor removed from a cycle that was NOT
      // closed: nothing reopened, the step is simply no longer anchored.
      else if (cc.kind === 'final_unlinked') detail = `unlinked Final Eligibility from cycle #${cc.cycleId}`;
    }
    events.push({
      type: 'event',
      id: `evt-empaction-removed-${r.id}`,
      kind: 'milestone_removed',
      at: r.createdAt.toISOString(),
      phrase: `removed an action — ${label}`,
      detail,
      title: detail ? `${label} — ${detail}` : label,
      actor: r.userName || null,
    });
  }

  // (g6) Phase 55 — JSON-only actions reach the feed. Derived from the
  // candidate PATCH audit rows (candidate_updated / candidate_status_changed)
  // whose details carry `milestoneDiff` {dated, undated, added, removed}
  // (Phase 44 F-1) and, from Phase 55 on, `addedEntries` [{label, date,
  // timed}] — per-label entry date so a backdated entry can carry the same
  // "dated YYYY-MM-DD" clause as (g4). Rows without addedEntries (pre-P55)
  // render without it. Gate: milestoneDiff present AND added/removed
  // non-empty — `changes` is NOT consulted. Cycle-label skip: an added or
  // removed label in MILESTONE_CYCLE_EVENT_KEYS (after LABEL_MIGRATION) is
  // skipped — those entries are JSON twins of milestone_marked /
  // milestone_removed rows, which stay canonical. No §3 same-day suppression
  // (owner ruling): timed entries are hidden from the tracked list and
  // record-only entries have no attribution row, so every gated row renders.
  // Phrasing, kinds and icons identical to (g4)/(g5). Feed event ONLY.
  const isCycleLabel = (raw: string): boolean => {
    const migrated = LABEL_MIGRATION[raw] || raw;
    return Object.prototype.hasOwnProperty.call(MILESTONE_CYCLE_EVENT_KEYS, migrated);
  };
  for (const r of audits) {
    if (r.action !== 'candidate_updated' && r.action !== 'candidate_status_changed') continue;
    const d = safeParse(r.details);
    const diff = d?.milestoneDiff;
    if (!diff || typeof diff !== 'object') continue;
    const added: string[] = Array.isArray(diff.added) ? diff.added.map(String).filter(Boolean) : [];
    const removed: string[] = Array.isArray(diff.removed) ? diff.removed.map(String).filter(Boolean) : [];
    if (added.length === 0 && removed.length === 0) continue;
    const entryDates = new Map<string, string>();
    if (Array.isArray(d?.addedEntries)) {
      for (const e of d.addedEntries) {
        if (e && typeof e.label === 'string' && typeof e.date === 'string' && e.date) {
          entryDates.set(e.label, e.date.slice(0, 10));
        }
      }
    }
    const personPhrase = (candidate as any).personType === 'employee' ? 'an employee' : 'a candidate';
    added.forEach((raw, i) => {
      if (isCycleLabel(raw)) return; // twin of a milestone_marked row
      const label = displayMilestoneLabel(raw);
      const dated = entryDates.get(raw) || '';
      const backdated = !!dated && dated !== easternDay(r.createdAt);
      events.push({
        type: 'event',
        id: `evt-jsonaction-${r.id}-${i}`,
        kind: 'milestone_marked',
        at: r.createdAt.toISOString(),
        phrase: `recorded ${personPhrase} action — ${label}`,
        detail: backdated ? `dated ${dated}` : null,
        title: dated ? `${label} — ${dated}` : label,
        actor: r.userName || null,
      });
    });
    removed.forEach((raw, i) => {
      if (isCycleLabel(raw)) return; // twin of a milestone_removed row
      const label = displayMilestoneLabel(raw);
      events.push({
        type: 'event',
        id: `evt-jsonaction-removed-${r.id}-${i}`,
        kind: 'milestone_removed',
        at: r.createdAt.toISOString(),
        phrase: `removed an action — ${label}`,
        detail: null,
        title: label,
        actor: r.userName || null,
      });
    });
  }

  // (h) Phase 6B — candidate portal + intake requirement events.
  // One event per successful OTP verification (candidate action, no actor).
  for (const r of audits) {
    if (r.action !== 'portal_otp_verified') continue;
    events.push({
      type: 'event',
      id: `evt-portal-verify-${r.id}`,
      kind: 'portal_verified',
      at: r.createdAt.toISOString(),
      phrase: `${who} verified their email`,
      actor: null,
    });
  }
  // First download per document only (audits are ordered asc, so the first
  // row seen per requirementId is the earliest download).
  const seenDownloads = new Set<string>();
  for (const r of audits) {
    if (r.action !== 'portal_download') continue;
    const d = safeParse(r.details);
    const reqId = String(d?.requirementId || '');
    if (!reqId || seenDownloads.has(reqId)) continue;
    seenDownloads.add(reqId);
    events.push({
      type: 'event',
      id: `evt-portal-dl-${r.id}`,
      kind: 'portal_download',
      at: r.createdAt.toISOString(),
      phrase: `${who} downloaded ${d?.title || 'a form'}`,
      actor: null,
    });
  }
  for (const r of audits) {
    if (r.action !== 'requirement_approved') continue;
    const d = safeParse(r.details);
    events.push({
      type: 'event',
      id: `evt-req-approved-${r.id}`,
      kind: 'requirement_approved',
      at: r.createdAt.toISOString(),
      phrase: `${d?.title || 'Requirement'} approved`,
      actor: r.userName || null,
    });
  }
  // Phase 6C: candidate e-signed (via portal) and staff rejections.
  for (const r of audits) {
    if (r.action !== 'portal_signed') continue;
    const d = safeParse(r.details);
    events.push({
      type: 'event',
      id: `evt-portal-signed-${r.id}`,
      kind: 'portal_signed',
      at: r.createdAt.toISOString(),
      phrase: `${who} signed ${d?.title || 'a document'}`,
      actor: null,
    });
  }
  // Phase 6D: candidate submitted a photographed ink-signed document.
  for (const r of audits) {
    if (r.action !== 'portal_ink_submitted') continue;
    const d = safeParse(r.details);
    const pages = typeof d?.pageCount === 'number' ? d.pageCount : null;
    events.push({
      type: 'event',
      id: `evt-portal-ink-${r.id}`,
      kind: 'portal_ink_submitted',
      at: r.createdAt.toISOString(),
      phrase: `${who} submitted photographed ${d?.title || 'a document'}${pages ? ` (${pages} page${pages === 1 ? '' : 's'})` : ''}`,
      actor: null,
    });
  }
  // Phase 6E: candidate finished a training video (server-verified watch-time;
  // the requirement auto-approved — no separate staff-approval event).
  for (const r of audits) {
    if (r.action !== 'portal_training_completed') continue;
    const d = safeParse(r.details);
    events.push({
      type: 'event',
      id: `evt-training-done-${r.id}`,
      kind: 'training_completed',
      at: r.createdAt.toISOString(),
      phrase: `${who} completed ${d?.title || 'training'}`,
      actor: null,
    });
  }
  // Phase 6H: security-team countersignature on a signed document.
  for (const r of audits) {
    if (r.action !== 'requirement_countersigned') continue;
    const d = safeParse(r.details);
    events.push({
      type: 'event',
      id: `evt-countersign-${r.id}`,
      kind: 'requirement_countersigned',
      at: r.createdAt.toISOString(),
      phrase: `${d?.title || 'Document'} countersigned`,
      actor: r.userName || null,
      bubble: { senderName: r.userName || 'Security team', senderEmail: r.userEmail || null },
    });
  }
  for (const r of audits) {
    if (r.action !== 'requirement_rejected') continue;
    const d = safeParse(r.details);
    events.push({
      type: 'event',
      id: `evt-req-rejected-${r.id}`,
      kind: 'requirement_rejected',
      at: r.createdAt.toISOString(),
      phrase: `${d?.title || 'Requirement'} rejected`,
      detail: d?.reason ? `— ${d.reason}` : null,
      actor: r.userName || null,
    });
  }
  for (const r of audits) {
    if (r.action !== 'intake_requirements_complete') continue;
    events.push({
      type: 'event',
      id: `evt-req-complete-${r.id}`,
      kind: 'requirements_complete',
      at: r.createdAt.toISOString(),
      phrase: 'All intake requirements complete',
      actor: null,
    });
  }

  events.sort((a, b) => a.at.localeCompare(b.at));
  return events;
}

// Per-message delivery receipts, derived from notification_queue rows whose
// messageIds json array contains the message id. Rows are never deleted after
// processing (status flips to sent/failed), so this mapping is durable.
// Historical messages sent before the queue existed simply have no receipt.
export async function buildMessageReceipts(candidateId: number): Promise<Map<number, MessageReceipt>> {
  const rows = await prisma.notificationQueue.findMany({
    where: { candidateId, status: { in: ['sent', 'failed'] } },
    select: { messageIds: true, recipientEmail: true, recipientName: true, sentAt: true, status: true },
  });

  const map = new Map<number, MessageReceipt>();
  for (const row of rows) {
    const ids = Array.isArray(row.messageIds) ? (row.messageIds as any[]).map(Number).filter(Number.isFinite) : [];
    const entry = {
      name: row.recipientName || nameFromEmail(row.recipientEmail),
      email: (row.recipientEmail || '').toLowerCase(),
    };
    for (const mid of ids) {
      const r = map.get(mid) ?? { sentTo: [], failed: [], sentAt: null };
      const bucket = row.status === 'sent' ? r.sentTo : r.failed;
      if (!bucket.some((b) => b.email === entry.email)) bucket.push(entry);
      if (row.status === 'sent' && row.sentAt) {
        const iso = row.sentAt.toISOString();
        if (!r.sentAt || iso > r.sentAt) r.sentAt = iso;
      }
      map.set(mid, r);
    }
  }
  return map;
}