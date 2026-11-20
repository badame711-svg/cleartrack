// Phase 2B item 2/5: DB-backed queue processor.
// Scheduling mechanism: rows live in notification_queue (survive restarts);
// an in-process poller (started once at server boot via instrumentation.ts)
// calls processNotificationQueue() every 30 seconds. There are no in-memory
// timers owning pending sends — the poller merely drains whatever is due.
// Rows are claimed with an atomic pending→processing update so concurrent
// pollers can never double-send.
//
// The processor NEVER skips a send because the candidate was soft-deleted
// after the message was posted — history and pending notifications survive.

import { prisma } from '@/lib/db';
import { sendEmail, serializeSendResult } from '@/lib/email/transport';
import {
  renderConversationEmail,
  renderDigestEmail,
  renderActionRecordedEmail,
  conversationSubject,
  type EmailMessage,
  type CandidateRef,
  type DigestCandidateSection,
  type ActionRecordedLine,
} from '@/lib/email/template';
import { ACTION_RECORDED_KIND } from '@/lib/notifications/enqueue';
import { displayMilestoneLabel, LABEL_MIGRATION, MILESTONE_CYCLE_EVENT_KEYS } from '@/lib/milestones';
import { employeeEventLabel } from '@/lib/employee-milestones';
import { buildMuteUrl } from '@/lib/email/reply-address';
import { logAuditEvent } from '@/lib/audit-log';
import { renderOverdueReminderEmail, renderGovDocsOverdueReminderEmail, sweepOverdueReminders } from '@/lib/notifications/overdue';
import { securityDocsOverdueInfo, govDocsOverdueInfo } from '@/lib/overdue';
import { logEnqueueGuardDecisionOnce } from '@/lib/notifications/enqueue-guard';
import { sendPush } from '@/lib/push';

type QueueRow = {
  id: number;
  recipientEmail: string;
  recipientName: string | null;
  userId: number | null;
  candidateId: number;
  messageIds: unknown;
  kind: string;
  forced: boolean;
};

function baseUrl(): string {
  return process.env.NEXTAUTH_URL || 'https://cleartrack.abacusai.app';
}

function msgIds(row: QueueRow): number[] {
  return Array.isArray(row.messageIds) ? (row.messageIds as any[]).map(Number).filter(Number.isFinite) : [];
}

async function loadCandidate(candidateId: number): Promise<(CandidateRef & { id: number; personType: string }) | null> {
  // findUnique by primary key — intentionally ignores soft-delete filters.
  const c = await prisma.candidate.findUnique({
    where: { id: candidateId },
    select: { id: true, publicId: true, firstName: true, lastName: true, contractName: true, personType: true },
  });
  return c;
}

async function loadMessages(ids: number[]): Promise<EmailMessage[]> {
  if (ids.length === 0) return [];
  const rows = await prisma.message.findMany({
    where: { id: { in: ids } },
    orderBy: { createdAt: 'asc' },
    select: { senderName: true, senderRole: true, body: true, createdAt: true },
  });
  return rows.map((m) => ({ senderName: m.senderName, senderRole: m.senderRole as string, body: m.body, createdAt: m.createdAt }));
}

async function loadPriorMessages(candidateId: number, excludeIds: number[], before: Date): Promise<EmailMessage[]> {
  const rows = await prisma.message.findMany({
    where: { candidateId, id: { notIn: excludeIds }, createdAt: { lt: before } },
    orderBy: { createdAt: 'desc' },
    take: 3,
    select: { senderName: true, senderRole: true, body: true, createdAt: true },
  });
  return rows.reverse().map((m) => ({ senderName: m.senderName, senderRole: m.senderRole as string, body: m.body, createdAt: m.createdAt }));
}

async function recordSend(params: {
  candidateId: number;
  triggerEvent: 'conversation' | 'digest' | 'overdue_reminder' | 'gov_docs_overdue_reminder' | 'action_recorded';
  toEmail: string;
  subject: string;
  body: string;
  status: string;
  // Phase 64 (P1): serialized transport response (httpStatus + truncated raw).
  platformResponse?: string | null;
}) {
  try {
    await prisma.autoEmail.create({
      data: {
        candidateId: params.candidateId,
        triggerEvent: params.triggerEvent,
        toEmail: params.toEmail,
        subject: params.subject,
        body: params.body,
        status: params.status,
        platformResponse: params.platformResponse ?? null,
      },
    });
  } catch (e) {
    console.error('auto_emails write failed:', e);
  }
  try {
    await logAuditEvent({
      userEmail: 'system@cleartrack',
      userName: 'ClearTrack Notifications',
      action: 'notification_email_sent',
      details: `${params.triggerEvent} email to ${params.toEmail} — ${params.status} (candidate ${params.candidateId})`,
    });
  } catch (e) {
    console.error('audit write failed:', e);
  }
}

async function finishRow(id: number, ok: boolean, error?: string) {
  await prisma.notificationQueue.update({
    where: { id },
    data: ok
      ? { status: 'sent', sentAt: new Date() }
      : { status: 'failed', sentAt: new Date(), lastError: (error || 'unknown').slice(0, 500) },
  });
}

// Push alerts ride the SAME queue rows as immediate emails, so notification
// preferences are respected for free: muted candidates and hourly-digest
// users never get an immediate row, therefore never trigger a push. Digest
// rows never push. One push per EVENT (not per recipient) — the pushedEvents
// set dedupes rows that share the same candidate + message batch within a
// drain. Best effort: sendPush never throws and never blocks the email.
async function processImmediateRow(row: QueueRow, pushedEvents: Set<string>): Promise<boolean> {
  const candidate = await loadCandidate(row.candidateId);
  if (!candidate) {
    // Hard-deleted candidate (never happens in prod — soft delete only). Fail the row.
    await finishRow(row.id, false, 'candidate not found');
    return false;
  }
  const newMessages = await loadMessages(msgIds(row));
  if (newMessages.length === 0) {
    await finishRow(row.id, false, 'no messages found');
    return false;
  }
  const prior = await loadPriorMessages(row.candidateId, msgIds(row), newMessages[0].createdAt);
  const muteUrl = row.userId != null ? buildMuteUrl(baseUrl(), candidate.publicId, row.userId) : null;
  const settingsUrl = `${baseUrl()}/settings/notifications`;

  const { subject, html, text } = renderConversationEmail({
    candidate, newMessages, priorMessages: prior, baseUrl: baseUrl(), muteUrl, settingsUrl,
  });

  // Phase 7 Stage 1: messaging is one-way — no Reply-To. Emails are explicit
  // no-reply notifications (copy lives in the templates).
  const res = await sendEmail({
    to: row.recipientEmail,
    subject,
    html,
    text,
    notificationId: process.env.NOTIF_ID_NEW_MESSAGE_NOTIFICATION,
  });

  const status = res.success ? 'sent' : `failed:${res.error || 'unknown'}`;
  await recordSend({ candidateId: row.candidateId, triggerEvent: 'conversation', toEmail: row.recipientEmail, subject, body: html, status, platformResponse: serializeSendResult(res) });
  await finishRow(row.id, res.success, res.error);

  // One push per message batch per candidate (default priority — chat volume
  // must not train people to ignore the high/alarm tier).
  // Ruling G3: payload carries the event label, candidate name, and a deep
  // link only — no message excerpts or sender names.
  // Phase 22A interim rule: NO push referencing an employee row (shared topic).
  const pushKey = `msg:${row.candidateId}:${msgIds(row)[0] ?? 0}`;
  if (!pushedEvents.has(pushKey) && candidate.personType === 'candidate') {
    pushedEvents.add(pushKey);
    await sendPush({
      event: 'new_message',
      candidateName: `${candidate.firstName} ${candidate.lastName}`.trim(),
      clickUrl: `${baseUrl()}/candidates/${candidate.id}`,
    });
  }
  return res.success;
}

// Overdue-documents reminder to a security contact. The overdue state is
// recomputed at send time with the SHARED milestone rule (ruling G2) — if the
// documents were marked received between enqueue and send, the row completes
// without emailing.
async function processOverdueRow(row: QueueRow, pushedEvents: Set<string>): Promise<boolean> {
  const c = await prisma.candidate.findUnique({
    where: { id: row.candidateId },
    select: {
      id: true, publicId: true, firstName: true, lastName: true, contractName: true,
      status: true, deletedAt: true, archivedAt: true, clearanceMilestones: true,
      personType: true,
    },
  });
  if (!c) { await finishRow(row.id, false, 'candidate not found'); return false; }
  if (c.deletedAt || c.archivedAt) { await finishRow(row.id, true); return true; }
  // Phase 28.1: converted to employee between enqueue and send — complete the
  // row without emailing or pushing (employees are outside the overdue system).
  if (c.personType !== 'candidate') { await finishRow(row.id, true); return true; }
  const info = securityDocsOverdueInfo(c.clearanceMilestones);
  if (!info.overdue) { await finishRow(row.id, true); return true; } // resolved before send — nothing to nag about

  const candidateName = `${c.firstName} ${c.lastName}`.trim();
  const { subject, html, text } = renderOverdueReminderEmail({
    candidateName,
    publicId: c.publicId,
    contractName: c.contractName,
    sentDate: info.sentDate || 'an unknown date',
    daysSinceSent: info.daysSinceSent ?? 0,
    candidateUrl: `${baseUrl()}/candidates/${c.id}`,
  });

  const res = await sendEmail({
    to: row.recipientEmail,
    subject,
    html,
    text,
    notificationId: process.env.NOTIF_ID_OVERDUE_DOCUMENTS_REMINDER,
  });

  const status = res.success ? 'sent' : `failed:${res.error || 'unknown'}`;
  await recordSend({ candidateId: c.id, triggerEvent: 'overdue_reminder', toEmail: row.recipientEmail, subject, body: html, status, platformResponse: serializeSendResult(res) });
  if (res.success) {
    try {
      await logAuditEvent({
        userEmail: 'system@cleartrack',
        userName: 'ClearTrack Notifications',
        action: 'overdue_reminder_sent',
        details: `overdue reminder to ${row.recipientEmail} — security documents not received (candidate ${c.id})`,
      });
    } catch (e) {
      console.error('audit write failed:', e);
    }
  }
  await finishRow(row.id, res.success, res.error);

  // Overdue documents is the sole remaining high-priority push class (the
  // priority is applied inside lib/push.ts). One push per candidate per drain.
  // Ruling G3: no counts or contract names in the payload.
  const pushKey = `overdue:${c.id}`;
  if (!pushedEvents.has(pushKey)) {
    pushedEvents.add(pushKey);
    await sendPush({
      event: 'overdue_documents',
      candidateName,
      clickUrl: `${baseUrl()}/candidates/${c.id}`,
    });
  }
  return res.success;
}

// Phase 74 §1.3: Gov onboarding docs reminder row — the security-docs row
// processor with rule, item name, trigger event, audit action and push event
// substituted. Same recompute-at-send, same employee/deleted/archived exits.
async function processGovOverdueRow(row: QueueRow, pushedEvents: Set<string>): Promise<boolean> {
  const c = await prisma.candidate.findUnique({
    where: { id: row.candidateId },
    select: {
      id: true, publicId: true, firstName: true, lastName: true, contractName: true,
      status: true, deletedAt: true, archivedAt: true, clearanceMilestones: true,
      personType: true,
    },
  });
  if (!c) { await finishRow(row.id, false, 'candidate not found'); return false; }
  if (c.deletedAt || c.archivedAt) { await finishRow(row.id, true); return true; }
  if (c.personType !== 'candidate') { await finishRow(row.id, true); return true; }
  const info = govDocsOverdueInfo(c.clearanceMilestones);
  if (!info.overdue) { await finishRow(row.id, true); return true; }

  const candidateName = `${c.firstName} ${c.lastName}`.trim();
  const { subject, html, text } = renderGovDocsOverdueReminderEmail({
    candidateName,
    publicId: c.publicId,
    contractName: c.contractName,
    sentDate: info.sentDate || 'an unknown date',
    daysSinceSent: info.daysSinceSent ?? 0,
    candidateUrl: `${baseUrl()}/candidates/${c.id}`,
  });

  const res = await sendEmail({
    to: row.recipientEmail,
    subject,
    html,
    text,
    notificationId: process.env.NOTIF_ID_GOV_ONBOARDING_DOCS_REMINDER,
  });

  const status = res.success ? 'sent' : `failed:${res.error || 'unknown'}`;
  await recordSend({ candidateId: c.id, triggerEvent: 'gov_docs_overdue_reminder', toEmail: row.recipientEmail, subject, body: html, status, platformResponse: serializeSendResult(res) });
  if (res.success) {
    try {
      await logAuditEvent({
        userEmail: 'system@cleartrack',
        userName: 'ClearTrack Notifications',
        action: 'gov_docs_overdue_reminder_sent',
        details: `overdue reminder to ${row.recipientEmail} — Gov onboarding docs not received (candidate ${c.id})`,
      });
    } catch (e) {
      console.error('audit write failed:', e);
    }
  }
  await finishRow(row.id, res.success, res.error);

  const pushKey = `overdue_gov:${c.id}`;
  if (!pushedEvents.has(pushKey)) {
    pushedEvents.add(pushKey);
    await sendPush({
      event: 'overdue_gov_documents',
      candidateName,
      clickUrl: `${baseUrl()}/candidates/${c.id}`,
    });
  }
  return res.success;
}

// Phase 57: action_recorded row. message_ids are AUDIT LOG ids: milestone_marked
// (from /milestone-events POST — cycle keys, employee catalog, custom) and
// candidate_updated / candidate_status_changed (from the candidate PATCH, whose
// addedEntries carry the record-only / custom labels). Cycle labels inside a
// PATCH row are skipped here too (same LABEL_MIGRATION → MILESTONE_CYCLE_EVENT_KEYS
// rule as the emitter and the Phase 55 feed) so a cycle action can never render
// twice. No push. One email per row.
async function processActionRecordedRow(row: QueueRow): Promise<boolean> {
  const candidate = await loadCandidate(row.candidateId);
  if (!candidate) {
    await finishRow(row.id, false, 'candidate not found');
    return false;
  }
  const ids = msgIds(row);
  const audits = ids.length > 0
    ? await prisma.auditLog.findMany({
        where: { id: { in: ids } },
        orderBy: { createdAt: 'asc' },
        select: { id: true, action: true, details: true, userName: true, userEmail: true, createdAt: true },
      })
    : [];

  const lines: ActionRecordedLine[] = [];
  for (const a of audits) {
    let d: any = null;
    try { d = a.details ? JSON.parse(a.details) : null; } catch { d = null; }
    if (!d || typeof d !== 'object') continue;
    const recorder = a.userName || a.userEmail || 'Unknown';
    if (a.action === 'milestone_marked') {
      const key = typeof d.key === 'string' ? d.key : '';
      lines.push({
        label: displayMilestoneLabel(employeeEventLabel({ key, customLabel: typeof d.customLabel === 'string' ? d.customLabel : null })),
        entryDate: typeof d.eventDate === 'string' ? d.eventDate.slice(0, 10) : '',
        recorder,
        recordedAt: a.createdAt,
      });
    } else if (a.action === 'candidate_updated' || a.action === 'candidate_status_changed') {
      const entries: any[] = Array.isArray(d.addedEntries) ? d.addedEntries : [];
      for (const e of entries) {
        if (!e || typeof e.label !== 'string') continue;
        const raw = e.label as string;
        if (MILESTONE_CYCLE_EVENT_KEYS[LABEL_MIGRATION[raw] || raw]) continue; // cycle key → /milestone-events is the sole emitter
        lines.push({
          label: displayMilestoneLabel(raw),
          entryDate: typeof e.date === 'string' ? e.date.slice(0, 10) : '',
          recorder,
          recordedAt: a.createdAt,
        });
      }
    }
  }
  if (lines.length === 0) {
    await finishRow(row.id, false, 'no actions found');
    return false;
  }

  const muteUrl = row.userId != null ? buildMuteUrl(baseUrl(), candidate.publicId, row.userId) : null;
  const settingsUrl = `${baseUrl()}/settings/notifications`;
  const { subject, html, text } = renderActionRecordedEmail({ candidate, lines, baseUrl: baseUrl(), muteUrl, settingsUrl });

  const res = await sendEmail({
    to: row.recipientEmail,
    subject,
    html,
    text,
    // Phase 64: dedicated type (was NEW_MESSAGE_NOTIFICATION borrow).
    notificationId: process.env.NOTIF_ID_CANDIDATE_ACTION_RECORDED,
  });

  const status = res.success ? 'sent' : `failed:${res.error || 'unknown'}`;
  await recordSend({ candidateId: row.candidateId, triggerEvent: 'action_recorded', toEmail: row.recipientEmail, subject, body: html, status, platformResponse: serializeSendResult(res) });
  await finishRow(row.id, res.success, res.error);
  return res.success;
}

async function processDigestGroup(recipientEmail: string, rows: QueueRow[]): Promise<void> {
  const sections: DigestCandidateSection[] = [];
  const perCandidate: { row: QueueRow; candidate: CandidateRef & { id: number } }[] = [];
  for (const row of rows) {
    const candidate = await loadCandidate(row.candidateId);
    if (!candidate) { await finishRow(row.id, false, 'candidate not found'); continue; }
    const messages = await loadMessages(msgIds(row));
    if (messages.length === 0) { await finishRow(row.id, false, 'no messages found'); continue; }
    sections.push({ candidate, messages });
    perCandidate.push({ row, candidate });
  }
  if (sections.length === 0) return;

  const settingsUrl = `${baseUrl()}/settings/notifications`;
  const { subject, html, text } = renderDigestEmail({ sections, baseUrl: baseUrl(), settingsUrl });

  const res = await sendEmail({
    to: recipientEmail,
    subject,
    html,
    text,
    notificationId: process.env.NOTIF_ID_NEW_MESSAGE_NOTIFICATION,
  });

  const status = res.success ? 'sent' : `failed:${res.error || 'unknown'}`;
  // One auto_emails row PER candidate covered (same toEmail/subject).
  for (const { row, candidate } of perCandidate) {
    await recordSend({ candidateId: candidate.id, triggerEvent: 'digest', toEmail: recipientEmail, subject, body: html, status, platformResponse: serializeSendResult(res) });
    await finishRow(row.id, res.success, res.error);
  }
}

export async function processNotificationQueue(): Promise<{ claimed: number; sent: number; failed: number }> {
  const due = await prisma.notificationQueue.findMany({
    where: { status: 'pending', sendAfter: { lte: new Date() } },
    orderBy: { sendAfter: 'asc' },
    take: 50,
  });

  const claimed: QueueRow[] = [];
  for (const row of due) {
    const r = await prisma.notificationQueue.updateMany({
      where: { id: row.id, status: 'pending' },
      data: { status: 'processing' },
    });
    if (r.count === 1) claimed.push(row as unknown as QueueRow);
  }

  let sent = 0; let failed = 0;
  const pushedEvents = new Set<string>(); // one push per event per drain

  const immediate = claimed.filter((r) => r.kind !== 'digest' && r.kind !== 'overdue_reminder' && r.kind !== 'gov_docs_overdue_reminder' && r.kind !== ACTION_RECORDED_KIND);
  const digest = claimed.filter((r) => r.kind === 'digest');
  const overdue = claimed.filter((r) => r.kind === 'overdue_reminder');
  const govOverdue = claimed.filter((r) => r.kind === 'gov_docs_overdue_reminder');
  const actions = claimed.filter((r) => r.kind === ACTION_RECORDED_KIND);

  for (const row of immediate) {
    try {
      (await processImmediateRow(row, pushedEvents)) ? sent++ : failed++;
    } catch (e: any) {
      console.error('processImmediateRow error:', e);
      await finishRow(row.id, false, e?.message).catch(() => {});
      failed++;
    }
  }

  for (const row of overdue) {
    try {
      (await processOverdueRow(row, pushedEvents)) ? sent++ : failed++;
    } catch (e: any) {
      console.error('processOverdueRow error:', e);
      await finishRow(row.id, false, e?.message).catch(() => {});
      failed++;
    }
  }

  for (const row of govOverdue) {
    try {
      (await processGovOverdueRow(row, pushedEvents)) ? sent++ : failed++;
    } catch (e: any) {
      console.error('processGovOverdueRow error:', e);
      await finishRow(row.id, false, e?.message).catch(() => {});
      failed++;
    }
  }

  for (const row of actions) {
    try {
      (await processActionRecordedRow(row)) ? sent++ : failed++;
    } catch (e: any) {
      console.error('processActionRecordedRow error:', e);
      await finishRow(row.id, false, e?.message).catch(() => {});
      failed++;
    }
  }

  // One hourly rollup per recipient across candidates.
  const byRecipient = new Map<string, QueueRow[]>();
  for (const row of digest) {
    const list = byRecipient.get(row.recipientEmail) || [];
    list.push(row);
    byRecipient.set(row.recipientEmail, list);
  }
  for (const [email, rows] of Array.from(byRecipient.entries())) {
    try {
      await processDigestGroup(email, rows);
      sent += rows.length;
    } catch (e: any) {
      console.error('processDigestGroup error:', e);
      for (const row of rows) await finishRow(row.id, false, e?.message).catch(() => {});
      failed += rows.length;
    }
  }

  return { claimed: claimed.length, sent, failed };
}

// Poller singleton — safe to call from anywhere; only the first call arms it.
// Phase 7 Stage 2 (R1): the poller is OPT-IN. It arms ONLY when
// NODE_ENV=production AND NOTIFY_POLLER_DISABLED is unset, so tool-restarted
// dev servers are safe by default. The kill-switch flag always wins, even in
// production. Every boot logs the armed/disarmed decision with its reason.
const g = globalThis as any;
function logPollerDecisionOnce(msg: string): void {
  if (g.__cleartrackPollerDecisionLogged) return;
  g.__cleartrackPollerDecisionLogged = true;
  console.log(msg);
}
export function ensureNotificationPoller(): void {
  // Phase 9 item 5: log the enqueue-guard decision at boot, alongside the
  // poller decision line (same style, same once-per-process semantics).
  logEnqueueGuardDecisionOnce();
  if (process.env.NOTIFY_POLLER_DISABLED) {
    logPollerDecisionOnce('[cleartrack] notification poller DISARMED — reason: NOTIFY_POLLER_DISABLED kill-switch is set');
    return;
  }
  if (process.env.NODE_ENV !== 'production') {
    logPollerDecisionOnce(`[cleartrack] notification poller DISARMED — reason: NODE_ENV=${process.env.NODE_ENV ?? '(unset)'} (poller arms only in production)`);
    return;
  }
  if (g.__cleartrackNotifPoller) return;
  g.__cleartrackNotifPoller = setInterval(() => {
    // Phase 4B §7.5: overdue-reminder sweep piggybacks on the poller, at most
    // once per hour per process. The 7-day AutoEmail suppression inside the
    // sweep keeps per-candidate cadence sane even across restarts.
    const now = Date.now();
    if (!g.__cleartrackLastOverdueSweep || now - g.__cleartrackLastOverdueSweep >= 60 * 60 * 1000) {
      g.__cleartrackLastOverdueSweep = now;
      sweepOverdueReminders().catch((e) => console.error('overdue sweep error:', e));
    }
    processNotificationQueue().catch((e) => console.error('notification poller error:', e));
  }, 30_000);
  if (typeof g.__cleartrackNotifPoller.unref === 'function') g.__cleartrackNotifPoller.unref();
  logPollerDecisionOnce('[cleartrack] notification queue poller ARMED (30s interval) — reason: NODE_ENV=production and NOTIFY_POLLER_DISABLED unset');
}