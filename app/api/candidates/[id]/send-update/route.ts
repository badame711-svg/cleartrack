export const dynamic = 'force-dynamic';
import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { requireUser, requireCandidateAccess, resolveCandidateId } from '@/lib/access';
import { forbidden } from '@/lib/auth-guard';
import { sendNotificationEmail, emailTemplate } from '@/lib/send-email';
import { sendPush } from '@/lib/push';
import { logAuditEvent, getRequestMeta } from '@/lib/audit-log';
import { sanitizeFreeText } from '@/lib/sanitize';
import { isMuted } from '@/lib/notifications/mute';

import { formatDate } from '@/lib/format';

function fmtDate(d: string | Date | null | undefined): string {
  const str = d instanceof Date ? d.toISOString() : d;
  return formatDate(str);
}

function toSortableTs(d: string | Date | null | undefined): number {
  if (!d) return 0;
  try {
    const str = typeof d === 'string' ? d : d.toISOString();
    return new Date(str.includes('T') ? str : str + 'T00:00:00').getTime();
  } catch { return 0; }
}

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const auth = await requireUser();
  if (auth.response) return auth.response;
  const user = auth.user;

  try {
    // Phase 14 (Fix B): accepts `messages: string[]` for explicit multi-milestone sends.
    // `message` (single string) retained for back-compat.
    const bodyJson = await req.json();
    const { recipients } = bodyJson ?? {};
    // C.1 (24C): sanitize staff-typed/selected milestone label text before it
    // is embedded in outbound email content (strips control chars, trims).
    const message =
      typeof bodyJson?.message === 'string' ? sanitizeFreeText(bodyJson.message) : bodyJson?.message;
    const messages = Array.isArray(bodyJson?.messages)
      ? bodyJson.messages.map((m: unknown) => (typeof m === 'string' ? sanitizeFreeText(m) : m))
      : bodyJson?.messages;
    if (!Array.isArray(recipients) || recipients.length === 0) {
      return NextResponse.json({ error: 'No recipients selected' }, { status: 400 });
    }

    const candidateId = await resolveCandidateId(params?.id ?? '');
    if (!candidateId) return NextResponse.json({ error: 'Not found' }, { status: 404 });

    const access = await requireCandidateAccess(user, candidateId);
    if (access !== 'edit') return forbidden();

    const candidate = await prisma.candidate.findUnique({
      where: { id: candidateId },
      select: {
        publicId: true,
        firstName: true, lastName: true, contractName: true,
        clearanceRequired: true, status: true, personType: true,
        clearanceMilestones: true,
        manager: true, personnel: true,
        createdAt: true,
        createdBy: { select: { name: true } },
      },
    });
    if (!candidate) {
      return NextResponse.json({ error: 'Candidate not found' }, { status: 404 });
    }

    const candidateName = `${candidate.firstName} ${candidate.lastName}`;

    // Phase 22A: on employee rows, recruiter personnel are retained as history
    // but are NOT eligible update recipients (server-side wall; UI mirrors in 22B).
    let eligibleRecipients = recipients as { name?: string; email: string }[];
    if (candidate.personType === 'employee') {
      const recruiterRows = await prisma.candidatePersonnel.findMany({
        where: { candidateId, role: 'recruiter' },
        select: { email: true },
      });
      const recruiterEmails = new Set(
        recruiterRows.map((p) => (p.email || '').toLowerCase()).filter(Boolean)
      );
      eligibleRecipients = eligibleRecipients.filter(
        (r) => !recruiterEmails.has((r.email || '').toLowerCase())
      );
      if (eligibleRecipients.length === 0) {
        return NextResponse.json({ error: 'No eligible recipients' }, { status: 400 });
      }
    }

    const notifId = process.env.NOTIF_ID_PERSONNEL_UPDATE;
    if (!notifId) {
      return NextResponse.json({ error: 'Notification not configured' }, { status: 500 });
    }

    const normalizeName = (raw: string | null | undefined): string => {
      if (!raw) return '—';
      let name = raw.trim();
      if (name.includes('@')) name = name.split('@')[0];
      name = name.replace(/[._-]/g, ' ').trim();
      return name.replace(/\b\w/g, ch => ch.toUpperCase()) || '—';
    };

    const milestoneEntries = (candidate.clearanceMilestones as unknown as { label: string; date: string; addedBy?: string; sentAt?: string; sentTo?: string }[]) || [];
    const completedMilestones = milestoneEntries.filter(m => m.date);
    const personnel = candidate.personnel as any;
    const assignedTo = normalizeName(personnel?.security?.[0]?.name || candidate.createdBy?.name);
    const isCleared = candidate.status === 'cleared';
    const statusLabel = isCleared ? 'Complete' : 'In Progress';
    const statusColor = isCleared ? '#16A34A' : '#D97706';
    const results: { email: string; success: boolean }[] = [];

    // Only include the specific message that was just added/sent
    const senderName = normalizeName(user.name || user.email);
    type TimelineItem = { text: string; sender: string; date: string; ts: number };
    const newMessages: TimelineItem[] = [];

    // Phase 14 (Fix B): explicit selection wins. `messages` (array) takes precedence,
    // then `message` (single, back-compat), then the existing dated-today fallback.
    const selectedLabels: string[] = Array.isArray(messages)
      ? messages.filter((m: unknown): m is string => typeof m === 'string' && m.trim().length > 0)
      : (message && typeof message === 'string' ? [message] : []);

    // Phase 58 §3 — R-S1 AMENDED (2026-09-15): a RESEND of already-dated
    // labels honours candidate_mutes; a first send still ignores them.
    // The client sends `resend: true` only when every selected label was
    // already dated when the modal opened. The flag is ADVISORY: it is
    // honoured only if every selected label exists in clearanceMilestones
    // WITH a date right now; otherwise it is dropped (logged) and first-send
    // semantics apply. Fixed-message / no-selection sends are never resends.
    //
    // REACHABILITY (Phase 59c, fingerprint ct-cb4c9f4257ee, owner ruling): the ONLY
    // remaining caller of this route is the cleared flow (doMarkCleared → modal →
    // submitQuickSend in candidate-detail-client.tsx), which always sends a fixed
    // message and never `resend: true`. This verification branch and the resend-only
    // isMuted check below are therefore currently unreachable. Do NOT remove — this is
    // correct code that is needed again if any non-fixed send path returns.
    const resendRequested = bodyJson?.resend === true;
    const datedLabelSet = new Set(completedMilestones.map((m) => m.label));
    const resendVerified =
      resendRequested &&
      selectedLabels.length > 0 &&
      selectedLabels.every((l) => datedLabelSet.has(l));
    if (resendRequested && !resendVerified) {
      console.warn(
        `[send-update] resend flag dropped for candidate ${candidateId}: ` +
        `${selectedLabels.filter((l) => !datedLabelSet.has(l)).length} of ${selectedLabels.length} selected label(s) not dated — first-send semantics applied`
      );
    }
    const isResend = resendVerified;
    let mutedSkipped = 0;

    if (selectedLabels.length > 0) {
      for (const label of selectedLabels) {
        // Find the specific milestone matching the label text
        const match = completedMilestones.find(m => m.label === label);
        if (match) {
          newMessages.push({
            text: match.label,
            sender: match.addedBy || user.name || 'System',
            date: fmtDate(match.date),
            ts: toSortableTs(match.date),
          });
        } else {
          // Milestone not found in DB, use the text directly
          newMessages.push({
            text: label,
            sender: user.name || 'System',
            date: fmtDate(new Date()),
            ts: Date.now(),
          });
        }
      }
      // Newest first, matching the timeline ordering used elsewhere
      newMessages.sort((a, b) => b.ts - a.ts);
    } else {
      // Fallback: use the most recent milestone added today by the sender
      const todayStr = new Date().toISOString().split('T')[0];
      const todayMessages = completedMilestones
        .filter(m => m.date === todayStr && normalizeName(m.addedBy) === senderName)
        .map(m => ({
          text: m.label,
          sender: m.addedBy || 'System',
          date: fmtDate(m.date),
          ts: toSortableTs(m.date),
        }))
        .sort((a, b) => b.ts - a.ts);
      if (todayMessages.length > 0) {
        newMessages.push(todayMessages[0]); // Only the most recent one
      }
    }

    const senderDisplayName = user.name || user.email || 'ClearTrack';

    const isValidEmail = (email: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email || '');
    for (const r of eligibleRecipients) {
      if (!r.email || !isValidEmail(r.email)) continue;
      // Phase 58 §3: mute applies to RESENDS only (count kept; identity private).
      if (isResend && (await isMuted(candidateId, { email: r.email }))) {
        mutedSkipped += 1;
        continue;
      }
      const subject = `ClearTrack: Update – ${candidateName} | ${candidate.contractName || 'N/A'}`;

      let html = '';

      // Greeting with sender
      html += `<p style="margin:0 0 18px;font-size:14px;color:#374151;line-height:1.6;">Hi ${r.name || 'Team Member'}, <strong style="color:#1E2A45;">${senderDisplayName}</strong> sent you an update for <strong style="color:#1E2A45;">${candidateName}</strong>.</p>`;

      // ── Candidate Card ──
      html += `<table width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #E2E8F0;border-radius:10px;overflow:hidden;margin:0 0 20px;">`;

      // Header with candidate name + status
      html += `
        <tr>
          <td style="background:#1E2A45;padding:16px 20px;">
            <table width="100%" cellpadding="0" cellspacing="0">
              <tr>
                <td>
                  <div style="font-size:17px;font-weight:700;color:#FFFFFF;">${candidateName}</div>
                  <div style="font-size:12px;color:#94A3B8;margin-top:3px;">${candidate.contractName || '—'}${candidate.clearanceRequired ? ` &middot; ${candidate.clearanceRequired}` : ''}</div>
                </td>
                <td style="text-align:right;vertical-align:top;">
                  <div style="display:inline-block;background:${statusColor};color:#FFF;font-size:10px;font-weight:700;padding:4px 10px;border-radius:12px;text-transform:uppercase;letter-spacing:0.04em;">${statusLabel}</div>
                </td>
              </tr>
            </table>
          </td>
        </tr>`;

      // Info row — 4 columns
      html += `
        <tr>
          <td style="background:#F8FAFC;padding:12px 20px;border-bottom:1px solid #E2E8F0;">
            <table width="100%" cellpadding="0" cellspacing="0" style="font-size:11px;color:#64748B;">
              <tr>
                <td style="width:25%;vertical-align:top;padding-right:6px;">
                  <div style="font-size:9px;font-weight:700;color:#94A3B8;text-transform:uppercase;letter-spacing:0.05em;margin-bottom:2px;">Added</div>
                  <div style="color:#1E2A45;font-weight:600;">${fmtDate(candidate.createdAt)}</div>
                </td>
                <td style="width:25%;vertical-align:top;padding:0 6px;">
                  <div style="font-size:9px;font-weight:700;color:#94A3B8;text-transform:uppercase;letter-spacing:0.05em;margin-bottom:2px;">Assigned To</div>
                  <div style="color:#1E2A45;font-weight:600;">${assignedTo}</div>
                </td>
                <td style="width:25%;vertical-align:top;padding:0 6px;">
                  <div style="font-size:9px;font-weight:700;color:#94A3B8;text-transform:uppercase;letter-spacing:0.05em;margin-bottom:2px;">Manager</div>
                  <div style="color:#1E2A45;font-weight:600;">${normalizeName(candidate.manager)}</div>
                </td>
                <td style="width:25%;vertical-align:top;padding-left:6px;">
                  <div style="font-size:9px;font-weight:700;color:#94A3B8;text-transform:uppercase;letter-spacing:0.05em;margin-bottom:2px;">Recruiter</div>
                  <div style="color:#1E2A45;font-weight:600;">${((personnel?.recruiters as any[]) ?? []).map((rc: any) => normalizeName(rc.name)).filter((n: string) => n !== '—').join(', ') || '—'}</div>
                </td>
              </tr>
            </table>
          </td>
        </tr>`;

      // ── New Messages Only ──
      if (newMessages.length > 0) {
        html += `
          <tr>
            <td style="padding:16px 20px 8px;">
              <div style="font-size:10px;font-weight:700;color:#94A3B8;text-transform:uppercase;letter-spacing:0.06em;">Update${newMessages.length > 1 ? 's' : ''}</div>
            </td>
          </tr>`;

        newMessages.forEach((item) => {
          html += `
            <tr>
              <td style="padding:0 20px 6px;">
                <table width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;">
                  <tr>
                    <td style="border-left:4px solid #16A34A;padding:10px 14px;">
                      <table width="100%" cellpadding="0" cellspacing="0" border="0">
                        <tr>
                          <td style="font-size:11px;font-weight:600;color:#15803D;">${item.sender}</td>
                          <td style="text-align:right;font-size:10px;color:#16A34A;font-weight:600;">${item.date}</td>
                        </tr>
                        <tr>
                          <td colspan="2" style="padding-top:4px;">
                            <div style="font-size:13px;color:#1E293B;line-height:1.5;">${item.text}</div>
                          </td>
                        </tr>
                      </table>
                    </td>
                  </tr>
                </table>
              </td>
            </tr>`;
        });
      } else {
        html += `
          <tr>
            <td style="padding:16px 20px;">
              <div style="font-size:12px;color:#94A3B8;font-style:italic;">No new updates.</div>
            </td>
          </tr>`;
      }

      // Status bar at bottom
      if (isCleared) {
        html += `
          <tr>
            <td style="padding:6px 20px 14px;">
              <div style="border-top:1px solid #F1F5F9;padding-top:12px;">
                <table cellpadding="0" cellspacing="0" style="background:#F0FDF4;border-radius:8px;width:100%;">
                  <tr><td style="padding:10px 16px;text-align:center;"><span style="font-size:12px;font-weight:700;color:#15803D;letter-spacing:0.06em;">&#10003; COMPLETE</span></td></tr>
                </table>
              </div>
            </td>
          </tr>`;
      } else {
        html += `
          <tr>
            <td style="padding:6px 20px 14px;">
              <div style="border-top:1px solid #F1F5F9;padding-top:12px;">
                <table cellpadding="0" cellspacing="0" style="background:#FFFBEB;border-radius:8px;width:100%;">
                  <tr><td style="padding:10px 16px;text-align:center;"><span style="font-size:12px;font-weight:700;color:#B45309;letter-spacing:0.06em;">&#9679; IN PROGRESS</span></td></tr>
                </table>
              </div>
            </td>
          </tr>`;
      }

      // Close card
      html += `</table>`;

      // ClearTrack link
      const baseUrl = process.env.NEXTAUTH_URL || 'https://cleartrack.abacusai.app';
      const candidateLink = `${baseUrl}/candidates/${candidate.publicId}`;
      html += `
        <table width="100%" cellpadding="0" cellspacing="0" style="margin: 20px 0 8px;">
          <tr>
            <td>
              <a href="${candidateLink}" style="display: inline-block; background: #1E2A45; color: #ffffff; padding: 10px 24px; border-radius: 6px; text-decoration: none; font-weight: 600; font-size: 14px;">View Candidate &amp; Respond in ClearTrack</a>
            </td>
          </tr>
        </table>
        <p style="margin: 8px 0 0; font-size: 12px; color: #6B7280;">Or copy this link: <a href="${candidateLink}" style="color: #2563EB;">${candidateLink}</a></p>
      `;

      // Sign-off
      html += `<p style="color:#94A3B8;font-size:11px;margin:8px 0 0;">— ${senderDisplayName} via ClearTrack</p>`;

      const body = emailTemplate('Candidate Update', html);

      // R-S1 ruling (2026-09-10): a FIRST send via Send update / Quick Send
      // deliberately IGNORES candidate_mutes. Mute means "stop ambient noise
      // from this record"; a first send is the sender's explicit choice of
      // recipients — the same explicit act as an @mention, which enqueue.ts
      // already lets override mute and digest. The synchronous sent:N
      // response stays truthful. No muted-recipient indicator is shown: mute
      // is private to the recipient.
      // R-S1 AMENDED (Phase 58, 2026-09-15): that reasoning holds for a
      // deliberate first notification and NOT for re-notifying about an
      // already-completed item, which is closer to ambient noise — so a
      // verified RESEND skips muted recipients (see isResend above).
      const result = await sendNotificationEmail({
        notificationId: notifId,
        recipientEmail: r.email,
        subject,
        body,
      });
      results.push({ email: r.email, success: result.success });

      // Phase 5B: record every Send update / Quick Send email in auto_emails
      // (Email Health surface), same as other notification sends.
      try {
        await prisma.autoEmail.create({
          data: {
            candidateId,
            triggerEvent: 'personnel_update',
            toEmail: r.email,
            subject,
            body,
            status: result.success ? 'sent' : 'failed',
            platformResponse: result.platformResponse ?? null,
          },
        });
      } catch (e) {
        console.error('Failed to record personnel_update auto email:', e);
      }
    }

    const sent = results.filter(r => r.success).length;

    // Push alert: one per update batch (not per recipient). Best effort — never blocks.
    // Phase 22A interim rule: NO push referencing an employee row (shared topic).
    if (candidate.personType === 'candidate') {
      await sendPush({
        event: 'personnel_update',
        candidateName,
        clickUrl: `${process.env.NEXTAUTH_URL || 'https://cleartrack.abacusai.app'}/candidates/${candidateId}`,
      });
    }

    // Phase 5B: one audit row per batch — the Conversation timeline derives
    // its "Update sent to X, Y by Z" event from this row.
    try {
      const recipientNames = eligibleRecipients.map((r) =>
        r.name && r.name.trim() ? r.name.trim() : r.email
      );
      const { ipAddress, userAgent } = getRequestMeta(req);
      await logAuditEvent({
        userId: user.id, userEmail: user.email, userName: user.name,
        action: 'notification_email_sent',
        details: JSON.stringify({
          candidateId,
          trigger: 'personnel_update',
          recipients: recipientNames,
          // Phase 16 (Fix 1): record WHAT was sent (the milestone label(s) and/or
          // free-text note that made up this update) so the activity feed can
          // state the content, not merely that mail went out. Historical rows
          // written before this phase carry no `labels` and render unchanged.
          labels: newMessages.map((nm) => nm.text),
          sent,
          failed: results.length - sent,
          // Phase 58 §3: resend batches record the mute skips as a COUNT only.
          ...(isResend ? { resend: true, mutedSkipped } : {}),
        }),
        ipAddress, userAgent,
      });
    } catch (e) {
      console.error('Failed to audit personnel_update batch:', e);
    }

    // Mark the milestone(s) that were just emailed as actually sent.
    // This is what turns them green in the "Message Queue" section.
    if (sent > 0 && newMessages.length > 0) {
      // Build a human-readable summary of who the update went to.
      // If every assigned person was selected, label it "All Assigned Personnel".
      const allPersonnel: { name: string; email: string }[] = [];
      ['managers', 'recruiters', 'security'].forEach(key => {
        ((personnel?.[key] as any[]) ?? []).forEach((m: any) => {
          if (m.email && !allPersonnel.some(p => p.email === m.email)) {
            allPersonnel.push({ name: m.name || '', email: m.email });
          }
        });
      });
      const successfulEmails = new Set(results.filter(r => r.success).map(r => r.email));
      const sentRecipients = eligibleRecipients
        .filter(r => r.email && successfulEmails.has(r.email));
      const allSelected = allPersonnel.length > 0 &&
        allPersonnel.every(p => sentRecipients.some(r => r.email === p.email));
      const recipientName = (r: { name?: string; email: string }) => {
        if (r.name && r.name.trim()) return r.name.trim();
        return normalizeName(r.email);
      };
      const sentTo = allSelected
        ? 'All Assigned Personnel'
        : sentRecipients.map(recipientName).join(', ');

      const sentLabels = new Set(newMessages.map(nm => nm.text));
      let changed = false;
      const nowIso = new Date().toISOString();
      const updatedMilestones = milestoneEntries.map(m => {
        if (m.date && sentLabels.has(m.label)) {
          // Set sentAt the first time; always (re)record who it was sent to.
          changed = true;
          return { ...m, sentAt: m.sentAt || nowIso, sentTo };
        }
        return m;
      });
      if (changed) {
        try {
          await prisma.candidate.update({
            where: { id: candidateId },
            data: { clearanceMilestones: updatedMilestones as any },
          });
        } catch (e) {
          console.error('Failed to mark milestone as sent:', e);
        }
      }
    }

    return NextResponse.json({
      success: true, sent, total: results.length,
      // Phase 58: lets the client word its toast (Sent/Resent). mutedSkipped is a count only.
      ...(isResend ? { resend: true, mutedSkipped } : {}),
    });
  } catch (error: any) {
    console.error('Send update error:', error);
    return NextResponse.json({ error: 'Failed to send update' }, { status: 500 });
  }
}