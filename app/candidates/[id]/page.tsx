import { permanentRedirect, redirect, notFound } from 'next/navigation';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth-options';
import { prisma } from '@/lib/db';
import { isSecurityOrAdmin } from '@/lib/auth-guard';
import { getPreviewRole } from '@/lib/preview-role-server';
import CandidateDetailClient from './candidate-detail-client';

export const dynamic = 'force-dynamic';

export default async function CandidateDetailPage({ params }: { params: { id: string } }) {
  const param = params.id;
  // Legacy numeric URLs permanently redirect to the public ID URL
  if (/^\d+$/.test(param)) {
    const candidate = await prisma.candidate.findUnique({
      where: { id: parseInt(param, 10) },
      select: { publicId: true },
    });
    if (!candidate?.publicId) notFound();
    permanentRedirect(`/candidates/${candidate.publicId}`);
  }
  // Phase 11 §1: recruiters and managers get the read-only view — same data,
  // correct presentation (redirect, not 403). Admin/security unchanged.
  const session = await getServerSession(authOptions);
  const role = (session?.user as any)?.role ?? '';
  // Phase 42 (F-2, routing not auth): an admin previewing a role is routed to
  // the read-only view the previewed role would land on. Narrowing only.
  const preview = getPreviewRole(role);
  if (session && (!isSecurityOrAdmin(role) || preview)) {
    redirect(`/candidates/${param}/view`);
  }
  return <CandidateDetailClient />;
}
