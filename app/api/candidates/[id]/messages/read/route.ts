export const dynamic = 'force-dynamic';

import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { requireUser, requireCandidateAccess, resolveCandidateId } from '@/lib/access';
import { forbidden } from '@/lib/auth-guard';

// POST: Mark messages as read for the current user on this candidate
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const auth = await requireUser();
  if (auth.response) return auth.response;
  const user = auth.user;

  const candidateId = await resolveCandidateId(params?.id ?? '');
  if (!candidateId) return NextResponse.json({ error: 'Not found' }, { status: 404 });

  const access = await requireCandidateAccess(user, candidateId);
  if (!access) return forbidden();

  await prisma.messageReadStatus.upsert({
    where: { userId_candidateId: { userId: user.id, candidateId } },
    create: { userId: user.id, candidateId, lastReadAt: new Date() },
    update: { lastReadAt: new Date() },
  });

  return NextResponse.json({ ok: true });
}
