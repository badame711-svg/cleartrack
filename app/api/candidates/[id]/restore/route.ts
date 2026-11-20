export const dynamic = 'force-dynamic';
import { NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { requireUser, resolveCandidateId } from '@/lib/access';
import { forbidden } from '@/lib/auth-guard';
import { logAuditEvent, getRequestMeta } from '@/lib/audit-log';

// POST /api/candidates/[id]/restore — admin-only: undo a soft delete.
export async function POST(request: Request, { params }: { params: { id: string } }) {
  const auth = await requireUser();
  if (auth.response) return auth.response;
  const user = auth.user;

  try {
    if (user.role !== 'admin') return forbidden();

    const id = await resolveCandidateId(params?.id ?? '');
    if (!id) return NextResponse.json({ error: 'Not found' }, { status: 404 });

    const candidate = await prisma.candidate.findUnique({
      where: { id },
      select: { id: true, firstName: true, lastName: true, deletedAt: true },
    });
    if (!candidate) return NextResponse.json({ error: 'Not found' }, { status: 404 });
    if (!candidate.deletedAt) {
      return NextResponse.json({ error: 'Candidate is not deleted' }, { status: 409 });
    }

    await prisma.candidate.update({ where: { id }, data: { deletedAt: null } });

    const { ipAddress, userAgent } = getRequestMeta(request);
    await logAuditEvent({
      userId: user.id, userEmail: user.email, userName: user.name,
      action: 'candidate_restored',
      details: JSON.stringify({ candidateId: id, name: `${candidate.firstName} ${candidate.lastName}`, deletedAt: candidate.deletedAt }),
      ipAddress, userAgent,
    });

    return NextResponse.json({ success: true });
  } catch (error: any) {
    console.error('Restore candidate error:', error);
    return NextResponse.json({ error: 'Failed to restore candidate' }, { status: 500 });
  }
}
