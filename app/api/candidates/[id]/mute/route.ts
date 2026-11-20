export const dynamic = 'force-dynamic';
import { NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { requireUser, requireCandidateAccess, resolveCandidateId } from '@/lib/access';
import { forbidden } from '@/lib/auth-guard';
import { logAuditEvent } from '@/lib/audit-log';

// Phase 2B item 2: per-candidate mute. A user manages ONLY their own mutes
// and must have access to the candidate. @mentions override mutes at enqueue.

async function resolveAccess(user: any, idParam: string) {
  const candidateId = await resolveCandidateId(idParam ?? '');
  if (!candidateId) return { error: NextResponse.json({ error: 'Not found' }, { status: 404 }) };
  const access = await requireCandidateAccess(user, candidateId);
  if (!access) return { error: forbidden() };
  return { candidateId };
}

export async function GET(_request: Request, { params }: { params: { id: string } }) {
  const auth = await requireUser();
  if (auth.response) return auth.response;
  const r = await resolveAccess(auth.user, params?.id);
  if ('error' in r) return r.error;
  const mute = await prisma.candidateMute.findUnique({
    where: { userId_candidateId: { userId: auth.user.id, candidateId: r.candidateId! } },
  });
  return NextResponse.json({ muted: !!mute });
}

export async function POST(_request: Request, { params }: { params: { id: string } }) {
  const auth = await requireUser();
  if (auth.response) return auth.response;
  const user = auth.user;
  const r = await resolveAccess(user, params?.id);
  if ('error' in r) return r.error;
  await prisma.candidateMute.upsert({
    where: { userId_candidateId: { userId: user.id, candidateId: r.candidateId! } },
    update: {},
    create: { userId: user.id, candidateId: r.candidateId! },
  });
  await logAuditEvent({
    userId: user.id, userEmail: user.email, userName: user.name,
    action: 'candidate_muted', details: `candidate ${r.candidateId} muted (in-app toggle)`,
  });
  return NextResponse.json({ muted: true });
}

export async function DELETE(_request: Request, { params }: { params: { id: string } }) {
  const auth = await requireUser();
  if (auth.response) return auth.response;
  const user = auth.user;
  const r = await resolveAccess(user, params?.id);
  if ('error' in r) return r.error;
  await prisma.candidateMute.deleteMany({ where: { userId: user.id, candidateId: r.candidateId! } });
  await logAuditEvent({
    userId: user.id, userEmail: user.email, userName: user.name,
    action: 'candidate_unmuted', details: `candidate ${r.candidateId} unmuted (in-app toggle)`,
  });
  return NextResponse.json({ muted: false });
}
