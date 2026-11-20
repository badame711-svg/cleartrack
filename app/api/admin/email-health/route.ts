export const dynamic = 'force-dynamic';
import { NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { requireUser } from '@/lib/access';
import { forbidden } from '@/lib/auth-guard';

// Phase 2B item 5: Email Health — admin only. Last 50 sends (failures
// highlighted client-side) + pending queue depth. Phase 7 Stage 2: inbound
// quarantine surface removed with the reply-by-email feature descope.
export async function GET() {
  const auth = await requireUser();
  if (auth.response) return auth.response;
  if (auth.user.role !== 'admin') return forbidden();

  const [sends, pendingCount] = await Promise.all([
    prisma.autoEmail.findMany({
      orderBy: { sentAt: 'desc' },
      take: 50,
      select: {
        id: true, candidateId: true, triggerEvent: true, toEmail: true,
        subject: true, sentAt: true, status: true, platformResponse: true,
        candidate: { select: { publicId: true, firstName: true, lastName: true } },
      },
    }),
    prisma.notificationQueue.count({ where: { status: 'pending' } }),
  ]);

  return NextResponse.json({
    sends: sends.map((s) => ({
      id: s.id,
      triggerEvent: s.triggerEvent,
      toEmail: s.toEmail,
      subject: s.subject,
      sentAt: s.sentAt,
      status: s.status,
      // Phase 64 (P1): serialized transport response; null on pre-P64 rows.
      platformResponse: s.platformResponse ?? null,
      candidatePublicId: s.candidate?.publicId ?? null,
      candidateName: s.candidate ? `${s.candidate.firstName} ${s.candidate.lastName}`.trim() : null,
    })),
    pendingCount,
  });
}
