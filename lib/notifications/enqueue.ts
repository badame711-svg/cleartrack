// Phase 2B items 1+2: targeting + durable enqueue (replaces the old fan-out).
// Recipients of a Conversation message = the union of the candidate's
// CandidatePersonnel rows (all three roles), minus the sender — NEVER all
// security-role users. Personnel without linked accounts still get email at
// the stored address (immediate; they have no prefs and cannot be muted).
//
// Durability: everything goes through the DB-backed NotificationQueue — no
// in-memory timers own any pending send.
//   immediate    → sendAfter = now + debounce (120s); rapid messages on the
//                  same candidate+recipient coalesce into the pending row
//                  (original sendAfter kept, so the first message is never
//                  delayed beyond one debounce window).
//   hourly_digest→ one pending digest row per candidate+recipient; the
//                  processor groups a recipient's due digest rows across
//                  candidates into ONE email.
//   @mention     → forces an immediate send to that person, overriding both
//                  digest preference and mute.
//
// Phase 57: second queue kind, action_recorded (enqueueActionRecorded below).
// Same recipient-resolution block (resolveRecipients), its own kind, its own
// processor branch. message_ids carries AUDIT LOG ids (not message ids) for
// this kind — an emit whose audit id is already present in the pending row is
// a no-op. Kind-scoped coalescing: action rows never merge into posted-update
// rows and vice versa. No mention override (actions have no mentions).

import { prisma } from '@/lib/db';
import { debounceSeconds, digestSeconds } from '@/lib/env';
import { enqueueGuardActive, logSuppressedEnqueue } from '@/lib/notifications/enqueue-guard';

const isValidEmail = (email: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);

export const ACTION_RECORDED_KIND = 'action_recorded';

export interface EnqueueResult {
  enqueued: number;
  coalesced: number;
  mutedSkipped: number;
  invalidSkipped: number;
}

export interface ActionEnqueueResult extends EnqueueResult {
  /** Phase 57: pending row already carried this audit id — no-op. */
  duplicateSkipped: number;
  /** Phase 65 §3 (additive): who WILL be notified (enqueued or coalesced). */
  notified: { name: string; email: string; digest: boolean }[];
}

type ResolvedRecipient = {
  email: string;
  displayName: string | null;
  userId: number | null;
  user: { id: number; name: string | null; email: string; notificationMode: string | null } | undefined;
  muted: boolean;
};

// Shared recipient-resolution block (Phase 57 extracted it verbatim from
// enqueueMessageNotifications): personnel → dedupe by lowercase email →
// sender removed (id OR email) → linked user rows + mutes loaded. Callers
// apply the per-recipient skips (invalid / muted) themselves so the mention
// override stays a message-path concern. Phase 65c (owner ruling): account
// state is NOT consulted — every listed personnel address is a recipient,
// linked or not; removal from the record is the way to stop mail.
async function resolveRecipients(candidateId: number, sender: { id: number; email: string }): Promise<ResolvedRecipient[]> {
  // Phase 22B B.6.3: on employee rows, recruiter-role personnel are walled
  // off from message notifications (mirrors the send-update recipient wall).
  const candRow = await prisma.candidate.findUnique({
    where: { id: candidateId },
    select: { personType: true },
  });
  const isEmployee = candRow?.personType === 'employee';

  const personnel = await prisma.candidatePersonnel.findMany({
    where: { candidateId, ...(isEmployee ? { role: { not: 'recruiter' as any } } : {}) },
    select: { name: true, email: true, userId: true },
  });

  // Dedupe by lowercase email; prefer entries with a linked user id.
  const byEmail = new Map<string, { name: string; email: string; userId: number | null }>();
  for (const p of personnel) {
    const key = (p.email || '').toLowerCase();
    if (!key) continue;
    const existing = byEmail.get(key);
    if (!existing || (existing.userId == null && p.userId != null)) {
      byEmail.set(key, { name: p.name, email: key, userId: p.userId });
    }
  }

  // Exclude the sender (by user id or lowercase email).
  const senderEmail = sender.email.toLowerCase();
  for (const [key, r] of Array.from(byEmail.entries())) {
    if (r.userId === sender.id || key === senderEmail) byEmail.delete(key);
  }

  const linkedIds = Array.from(byEmail.values()).map((r) => r.userId).filter((v): v is number => v != null);
  const users = linkedIds.length > 0
    ? await prisma.user.findMany({
        where: { id: { in: linkedIds } },
        select: { id: true, name: true, email: true, notificationMode: true },
      })
    : [];
  const userById = new Map(users.map((u) => [u.id, u]));

  const mutes = linkedIds.length > 0
    ? await prisma.candidateMute.findMany({ where: { candidateId, userId: { in: linkedIds } }, select: { userId: true } })
    : [];
  const mutedIds = new Set(mutes.map((m) => m.userId));

  return Array.from(byEmail.values()).map((r) => {
    const user = r.userId != null ? userById.get(r.userId) : undefined;
    return {
      // Display names via linked users where available.
      displayName: user?.name || r.name || null,
      email: (user?.email || r.email).toLowerCase(),
      userId: r.userId,
      user,
      muted: r.userId != null && mutedIds.has(r.userId),
    };
  });
}

export async function enqueueMessageNotifications(params: {
  candidateId: number;
  messageId: number;
  sender: { id: number; email: string };
  mentionUserIds: number[];
}): Promise<EnqueueResult> {
  const { candidateId, messageId, sender } = params;
  const mentionSet = new Set(params.mentionUserIds);
  const result: EnqueueResult = { enqueued: 0, coalesced: 0, mutedSkipped: 0, invalidSkipped: 0 };

  // Phase 9 item 5: outside production, write NOTHING to the shared queue
  // (no rows, no coalesce updates) — the prod poller drains any sendable row
  // regardless of who created it. Returns the zeroed result; the callsite
  // ignores it. In production this branch is dead and the path is unchanged.
  if (enqueueGuardActive()) {
    logSuppressedEnqueue(
      `message notifications for candidate ${candidateId}, message ${messageId} — 0 queue rows written`
    );
    return result;
  }

  const recipients = await resolveRecipients(candidateId, sender);
  const now = Date.now();

  for (const r of recipients) {
    if (!isValidEmail(r.email)) { result.invalidSkipped++; continue; }
    const { user, displayName, email } = r;
    const mentioned = r.userId != null && mentionSet.has(r.userId);

    if (r.muted && !mentioned) {
      result.mutedSkipped++;
      continue;
    }

    const digest = user?.notificationMode === 'hourly_digest' && !mentioned;
    const kind = digest ? 'digest' : 'immediate';
    const sendAfter = mentioned
      ? new Date(now)
      : new Date(now + (digest ? digestSeconds() : debounceSeconds()) * 1000);

    // Coalesce into an existing pending row for the same candidate+recipient.
    // Phase 57: never into an action_recorded row (kind-scoped coalescing);
    // otherwise unchanged.
    const pending = await prisma.notificationQueue.findFirst({
      where: { candidateId, recipientEmail: email, status: 'pending', kind: { not: ACTION_RECORDED_KIND } },
      orderBy: { createdAt: 'asc' },
    });

    if (pending) {
      const ids: number[] = Array.isArray(pending.messageIds) ? (pending.messageIds as any[]).map(Number) : [];
      if (!ids.includes(messageId)) ids.push(messageId);
      await prisma.notificationQueue.update({
        where: { id: pending.id },
        data: {
          messageIds: ids,
          // A mention pulls the batch forward to "now" and marks it forced;
          // otherwise keep the original sendAfter (bounded delay).
          ...(mentioned ? { sendAfter: new Date(now), forced: true, kind: 'immediate' } : {}),
        },
      });
      result.coalesced++;
    } else {
      await prisma.notificationQueue.create({
        data: {
          recipientEmail: email,
          recipientName: displayName,
          userId: r.userId,
          candidateId,
          messageIds: [messageId],
          kind,
          forced: mentioned,
          sendAfter,
          status: 'pending',
        },
      });
      result.enqueued++;
    }
  }

  return result;
}

// Phase 57: one recorded action (one audit row — milestone_marked from
// /milestone-events POST, or candidate_updated / candidate_status_changed
// from the candidate PATCH when it ADDED non-cycle labels) → one pending
// action_recorded row per recipient, coalescing per candidate+recipient into
// the pending action row only. Digest-mode users get the digest delay on the
// same kind (one email per row either way — no cross-candidate rollup).
/**
 * Phase 65 §3: the client-facing summary returned by the recorder API routes as a
 * SIBLING key (`actionNotification`) next to their existing payload. Null when
 * the enqueue did not run or threw (the toast then falls back to plain
 * "Action recorded.").
 */
export type ActionNotification = {
  notified: { name: string; email: string; digest: boolean }[];
};

export function toActionNotification(r: ActionEnqueueResult): ActionNotification {
  return { notified: r.notified };
}

export async function enqueueActionRecorded(params: {
  candidateId: number;
  auditId: number;
  sender: { id: number; email: string };
}): Promise<ActionEnqueueResult> {
  const { candidateId, auditId, sender } = params;
  const result: ActionEnqueueResult = {
    enqueued: 0, coalesced: 0, mutedSkipped: 0, invalidSkipped: 0, duplicateSkipped: 0,
    notified: [],
  };

  if (enqueueGuardActive()) {
    logSuppressedEnqueue(
      `action recorded for candidate ${candidateId}, audit ${auditId} — 0 queue rows written`
    );
    return result;
  }

  const recipients = await resolveRecipients(candidateId, sender);
  const now = Date.now();

  for (const r of recipients) {
    if (!isValidEmail(r.email)) { result.invalidSkipped++; continue; }
    const { user, displayName, email } = r;
    if (r.muted) { result.mutedSkipped++; continue; }

    const digest = user?.notificationMode === 'hourly_digest';
    // Phase 65 §3: both the create and coalesce branches below count as "will notify"
    // (duplicateSkipped does too — the pending row already carries this recipient).
    result.notified.push({ name: displayName || email, email, digest });
    const sendAfter = new Date(now + (digest ? digestSeconds() : debounceSeconds()) * 1000);

    const pending = await prisma.notificationQueue.findFirst({
      where: { candidateId, recipientEmail: email, status: 'pending', kind: ACTION_RECORDED_KIND },
      orderBy: { createdAt: 'asc' },
    });

    if (pending) {
      const ids: number[] = Array.isArray(pending.messageIds) ? (pending.messageIds as any[]).map(Number) : [];
      if (ids.includes(auditId)) { result.duplicateSkipped++; continue; }
      ids.push(auditId);
      await prisma.notificationQueue.update({ where: { id: pending.id }, data: { messageIds: ids } });
      result.coalesced++;
    } else {
      await prisma.notificationQueue.create({
        data: {
          recipientEmail: email,
          recipientName: displayName,
          userId: r.userId,
          candidateId,
          messageIds: [auditId],
          kind: ACTION_RECORDED_KIND,
          forced: false,
          sendAfter,
          status: 'pending',
        },
      });
      result.enqueued++;
    }
  }

  return result;
}
