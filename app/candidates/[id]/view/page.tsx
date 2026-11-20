import { permanentRedirect, redirect, notFound } from 'next/navigation';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth-options';
import { prisma } from '@/lib/db';
import { isSecurityOrAdmin } from '@/lib/auth-guard';
import { getPreviewRole } from '@/lib/preview-role-server';
import CandidateReadonlyClient from './candidate-readonly-client';

export const dynamic = 'force-dynamic';

// Phase 11: read-only candidate view for recruiters and managers.
// Display + routing only — data comes from the existing GET /api/candidates/[id]
// (requireCandidateAccess + stripInternalFields remain the enforcement layer).
export default async function CandidateReadonlyPage({ params }: { params: { id: string } }) {
  const param = params.id;
  // Legacy numeric URLs permanently redirect to the public ID URL
  if (/^\d+$/.test(param)) {
    const candidate = await prisma.candidate.findUnique({
      where: { id: parseInt(param, 10) },
      select: { publicId: true },
    });
    if (!candidate?.publicId) notFound();
    permanentRedirect(`/candidates/${candidate.publicId}/view`);
  }
  // Admin/security keep the full working page — one canonical view per role.
  const session = await getServerSession(authOptions);
  const role = (session?.user as any)?.role ?? '';
  // Phase 42 (F-2): an admin with an active role preview stays on the
  // read-only view instead of bouncing to the editable page.
  const preview = getPreviewRole(role);
  if (isSecurityOrAdmin(role) && !preview) {
    redirect(`/candidates/${param}`);
  }
  return <CandidateReadonlyClient />;
}
