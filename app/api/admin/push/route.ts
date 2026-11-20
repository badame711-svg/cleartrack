export const dynamic = 'force-dynamic';
import { NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { requireUser } from '@/lib/access';
import { forbidden } from '@/lib/auth-guard';
import { logAuditEvent, getRequestMeta } from '@/lib/audit-log';
import { sendPush } from '@/lib/push';

// Push Alerts admin surface — admin only.
// GET: configuration status + last send / last failure (from the audit log,
//      so the state survives restarts). The topic value is NEVER returned.
// POST: send one audited test alert to the shared topic.
export async function GET() {
  const auth = await requireUser();
  if (auth.response) return auth.response;
  if (auth.user.role !== 'admin') return forbidden();

  const [lastSend, lastFailure] = await Promise.all([
    prisma.auditLog.findFirst({
      where: { action: { in: ['push_sent', 'push_test_sent'] } },
      orderBy: { createdAt: 'desc' },
      select: { createdAt: true, details: true, action: true },
    }),
    prisma.auditLog.findFirst({
      where: { action: 'push_failed' },
      orderBy: { createdAt: 'desc' },
      select: { createdAt: true, details: true },
    }),
  ]);

  return NextResponse.json({
    configured: Boolean(process.env.NTFY_TOPIC),
    lastSend: lastSend ? { at: lastSend.createdAt, details: lastSend.details, test: lastSend.action === 'push_test_sent' } : null,
    lastFailure: lastFailure ? { at: lastFailure.createdAt, details: lastFailure.details } : null,
  });
}

export async function POST(request: Request) {
  const auth = await requireUser();
  if (auth.response) return auth.response;
  if (auth.user.role !== 'admin') return forbidden();

  // G3: fixed copy only — no sender name, no candidate data.
  const ok = await sendPush({
    event: 'test',
    clickUrl: `${process.env.NEXTAUTH_URL || 'https://cleartrack.abacusai.app'}/admin`,
  });

  const meta = getRequestMeta(request);
  await logAuditEvent({
    userId: auth.user.id,
    userEmail: auth.user.email,
    userName: auth.user.name ?? undefined,
    action: 'push_test_sent',
    details: `admin test alert — ${ok ? 'delivered to ntfy' : 'FAILED'}`,
    ...meta,
  });

  return NextResponse.json({ ok });
}
