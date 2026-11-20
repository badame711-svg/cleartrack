export const dynamic = 'force-dynamic';
import { NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { requireUser } from '@/lib/access';
import { forbidden } from '@/lib/auth-guard';
import { sendEmail, serializeSendResult } from '@/lib/email/transport';
import { notificationTypeForTrigger } from '@/lib/email/notification-type';
import { logAuditEvent } from '@/lib/audit-log';

// Phase 2B item 5: resend a previously recorded email (admin only).
// Re-dispatches the stored subject/body to the stored recipient through the
// transport and records the outcome as a NEW auto_emails row.
export async function POST(request: Request) {
  const auth = await requireUser();
  if (auth.response) return auth.response;
  const user = auth.user;
  if (user.role !== 'admin') return forbidden();

  try {
    const body = await request.json();
    const id = Number(body?.id);
    if (!Number.isSafeInteger(id)) return NextResponse.json({ error: 'id is required' }, { status: 400 });

    const original = await prisma.autoEmail.findUnique({ where: { id } });
    if (!original) return NextResponse.json({ error: 'Not found' }, { status: 404 });

    // Phase 64 (A-4): resend under the ORIGINAL notification type, derived
    // from the stored trigger_event. Unknown trigger → refuse (no borrow).
    const type = notificationTypeForTrigger(original.triggerEvent);
    if (!type) {
      return NextResponse.json({ error: `No notification type known for trigger '${original.triggerEvent}'` }, { status: 422 });
    }

    const res = await sendEmail({
      to: original.toEmail,
      subject: original.subject,
      html: original.body,
      notificationId: type.notificationId,
    });

    const status = res.success ? 'sent' : `failed:${res.error || 'unknown'}`;
    const row = await prisma.autoEmail.create({
      data: {
        candidateId: original.candidateId,
        triggerEvent: original.triggerEvent,
        toEmail: original.toEmail,
        subject: original.subject,
        body: original.body,
        status,
        platformResponse: serializeSendResult(res),
      },
    });
    await logAuditEvent({
      userId: user.id, userEmail: user.email, userName: user.name,
      action: 'notification_email_resent',
      details: `resend of auto_email #${id} to ${original.toEmail} — ${status}`,
    });
    return NextResponse.json({ success: res.success, status, id: row.id });
  } catch (error) {
    console.error('resend error:', error);
    return NextResponse.json({ error: 'Failed to resend' }, { status: 500 });
  }
}
