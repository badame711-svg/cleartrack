// Overdue-documents reminder sweep.
// Phase 7 Stage 1 (ruling G2): the overdue predicate is the SHARED milestone
// rule in lib/overdue.ts ("Security documents sent to candidate." dated ≥ 3
// days ago AND "Security documents received by Security." absent/undated).
// The old securityDocs due-date / intake-link-expiry derivations are removed
// with their source surfaces.
//
// A periodic sweep (armed from the notification poller, at most once per hour
// per server process) enqueues kind='overdue_reminder' rows for overdue
// candidates. Suppression is unchanged: a candidate's security contacts are
// reminded at most once every 7 days (AutoEmail lookback on
// triggerEvent='overdue_reminder') and never while a pending reminder row
// already exists. Recipients are the candidate's assigned security personnel.

import { prisma } from '@/lib/db';
import {
  isCandidateOverdue,
  isCandidateGovOverdue,
  securityDocsOverdueInfo,
  OVERDUE_THRESHOLD_DAYS,
  GOV_OVERDUE_THRESHOLD_DAYS,
} from '@/lib/overdue';
import { enqueueGuardActive, logSuppressedEnqueue } from '@/lib/notifications/enqueue-guard';

const SUPPRESSION_DAYS = 7;

// Phase 74 §1.2–1.3: two independent rules sharing one sweep. Each rule has
// its own queue kind == autoEmail triggerEvent, so the 7-day suppression and
// the pending-row skip of one rule can never suppress the other.
export type OverdueRuleKind = 'overdue_reminder' | 'gov_docs_overdue_reminder';

interface OverdueRule {
  kind: OverdueRuleKind;
  isOverdue: (clearanceMilestones: unknown) => boolean;
}

export const OVERDUE_RULES: readonly OverdueRule[] = [
  { kind: 'overdue_reminder', isOverdue: (m) => isCandidateOverdue(m) },
  { kind: 'gov_docs_overdue_reminder', isOverdue: (m) => isCandidateGovOverdue(m) },
];

export interface OverdueSweepTarget {
  candidateId: number;
  kind: OverdueRuleKind;
  recipients: { name: string | null; email: string; userId: number | null }[];
  skipped: 'reminded_recently' | 'pending_row' | null;
}

/**
 * Pure selection half of the sweep — reads only, writes nothing. Returns, per
 * rule, every candidate the sweep would act on and why it would skip. The
 * enqueue half below consumes exactly this list, so a dry run shows the real
 * selection (Phase 74 E1).
 */
export async function selectOverdueReminderTargets(now: Date = new Date()): Promise<{ candidatesChecked: number; targets: OverdueSweepTarget[] }> {
  // NOTE (Phase 11 item 6): this where-clause is the canonical exclusion set;
  // lib/overdue.ts timerSuppressionReason() mirrors it for display surfaces.
  // If one changes, the other MUST change with it.
  // Phase 28.1: the sweep evaluates CANDIDATES ONLY — converted employees keep
  // their candidate-era clearanceMilestones JSON, but are never swept, flagged,
  // or pushed as overdue.
  const candidates = await prisma.candidate.findMany({
    where: { deletedAt: null, archivedAt: null, status: { not: 'cleared' }, personType: 'candidate' },
    select: {
      id: true,
      clearanceMilestones: true,
      personnelEntries: { where: { role: 'security' }, select: { name: true, email: true, userId: true } },
    },
  });

  const cutoff = new Date(now.getTime() - SUPPRESSION_DAYS * 24 * 60 * 60 * 1000);
  const targets: OverdueSweepTarget[] = [];

  for (const c of candidates) {
    if (c.personnelEntries.length === 0) continue; // nobody to remind
    for (const rule of OVERDUE_RULES) {
      if (!rule.isOverdue(c.clearanceMilestones)) continue;

      // Suppression 1: reminded within the last 7 days (this rule's own trigger event).
      const recent = await prisma.autoEmail.findFirst({
        where: { candidateId: c.id, triggerEvent: rule.kind, sentAt: { gte: cutoff }, status: 'sent' },
        select: { id: true },
      });
      // Suppression 2: a reminder of this kind is already queued/in flight.
      const pending = recent
        ? null
        : await prisma.notificationQueue.findFirst({
            where: { candidateId: c.id, kind: rule.kind, status: { in: ['pending', 'processing'] } },
            select: { id: true },
          });

      targets.push({
        candidateId: c.id,
        kind: rule.kind,
        recipients: c.personnelEntries
          .filter((p) => Boolean(p.email))
          .map((p) => ({ name: p.name || null, email: p.email as string, userId: p.userId ?? null })),
        skipped: recent ? 'reminded_recently' : pending ? 'pending_row' : null,
      });
    }
  }

  return { candidatesChecked: candidates.length, targets };
}

// Enqueue reminder rows. Returns count of queue rows created.
export async function sweepOverdueReminders(): Promise<{ candidatesChecked: number; enqueued: number }> {
  // Phase 9 item 5: same dev enqueue guard as message notifications. The
  // sweep is normally poller-armed (production only), but scripts or future
  // callers must not be able to enqueue from dev either.
  if (enqueueGuardActive()) {
    logSuppressedEnqueue('overdue-reminder sweep — 0 queue rows written');
    return { candidatesChecked: 0, enqueued: 0 };
  }

  const { candidatesChecked, targets } = await selectOverdueReminderTargets();
  let enqueued = 0;

  for (const t of targets) {
    if (t.skipped) continue;
    for (const p of t.recipients) {
      await prisma.notificationQueue.create({
        data: {
          recipientEmail: p.email,
          recipientName: p.name,
          userId: p.userId,
          candidateId: t.candidateId,
          messageIds: [],
          kind: t.kind,
          sendAfter: new Date(),
        },
      });
      enqueued++;
    }
  }

  return { candidatesChecked, enqueued };
}

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function renderOverdueReminderEmail(params: {
  candidateName: string;
  publicId: string;
  contractName: string | null;
  sentDate: string;
  daysSinceSent: number;
  candidateUrl: string;
}): { subject: string; html: string; text: string } {
  const { candidateName, publicId, contractName, sentDate, daysSinceSent, candidateUrl } = params;
  const subject = `Overdue documents — ${candidateName} (${publicId})`;
  const line = `Security documents were sent to the candidate on ${esc(sentDate)} (${daysSinceSent} day${daysSinceSent === 1 ? '' : 's'} ago) and have not been marked received by Security.`;
  const html = `
<div style="font-family:Arial,Helvetica,sans-serif;max-width:560px;margin:0 auto;color:#1E2A45;">
  <h2 style="font-size:18px;margin:16px 0 8px;">Overdue documents reminder</h2>
  <p style="font-size:14px;line-height:1.5;"><strong>${esc(candidateName)}</strong>${contractName ? ` (${esc(contractName)})` : ''}: ${line}</p>
  <p style="font-size:14px;"><a href="${candidateUrl}" style="color:#4F46E5;">Open the candidate record</a> to review or mark the milestone complete.</p>
  <p style="font-size:12px;color:#6b7280;">You are receiving this because you are an assigned security contact. Reminders are sent at most once every ${SUPPRESSION_DAYS} days per candidate. Candidates are flagged when documents were sent ${OVERDUE_THRESHOLD_DAYS} or more days ago without being received. This is an automated no-reply notification — replies to this email are not monitored.</p>
</div>`;
  const text = `Overdue documents reminder\n\n${candidateName}${contractName ? ` (${contractName})` : ''}: ${line.replace(/&[a-z]+;/g, '')}\n\nReview: ${candidateUrl}\n\nThis is an automated no-reply notification — replies to this email are not monitored.`;
  return { subject, html, text };
}

/** Phase 74 §1.5: the existing wording with item name + day count substituted. */
export function renderGovDocsOverdueReminderEmail(params: {
  candidateName: string;
  publicId: string;
  contractName: string | null;
  sentDate: string;
  daysSinceSent: number;
  candidateUrl: string;
}): { subject: string; html: string; text: string } {
  const { candidateName, publicId, contractName, sentDate, daysSinceSent, candidateUrl } = params;
  const subject = `Overdue Gov onboarding docs — ${candidateName} (${publicId})`;
  const line = `Gov onboarding docs were sent to the candidate on ${esc(sentDate)} (${daysSinceSent} day${daysSinceSent === 1 ? '' : 's'} ago) and have not been marked received from the candidate.`;
  const html = `
<div style="font-family:Arial,Helvetica,sans-serif;max-width:560px;margin:0 auto;color:#1E2A45;">
  <h2 style="font-size:18px;margin:16px 0 8px;">Overdue Gov onboarding docs reminder</h2>
  <p style="font-size:14px;line-height:1.5;"><strong>${esc(candidateName)}</strong>${contractName ? ` (${esc(contractName)})` : ''}: ${line}</p>
  <p style="font-size:14px;"><a href="${candidateUrl}" style="color:#4F46E5;">Open the candidate record</a> to review or mark the milestone complete.</p>
  <p style="font-size:12px;color:#6b7280;">You are receiving this because you are an assigned security contact. Reminders are sent at most once every ${SUPPRESSION_DAYS} days per candidate. Candidates are flagged when Gov onboarding docs were sent ${GOV_OVERDUE_THRESHOLD_DAYS} or more days ago without being received. This is an automated no-reply notification — replies to this email are not monitored.</p>
</div>`;
  const text = `Overdue Gov onboarding docs reminder\n\n${candidateName}${contractName ? ` (${contractName})` : ''}: ${line.replace(/&[a-z]+;/g, '')}\n\nReview: ${candidateUrl}\n\nThis is an automated no-reply notification — replies to this email are not monitored.`;
  return { subject, html, text };
}

export { securityDocsOverdueInfo };
