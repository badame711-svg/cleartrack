// Phase 42: server-side preview helpers for READ routes only.
// Never import this from a mutating handler (POST/PATCH/PUT/DELETE).

import { cookies } from 'next/headers';
import { prisma } from '@/lib/db';
import type { AuthUser } from '@/lib/auth-guard';
import type { CandidateAccess } from '@/lib/access';
import {
  DEFAULT_PREVIEW_SCOPE, PREVIEW_COOKIE, PREVIEW_SCOPE_COOKIE, parsePreviewScope, resolvePreviewRole,
  type PreviewRole, type PreviewScope,
} from '@/lib/preview-role';

// Read the honoured preview role for the current request (cookie AND real admin).
export function getPreviewRole(realRole: string | null | undefined): PreviewRole | null {
  let raw: string | undefined;
  try {
    raw = cookies().get(PREVIEW_COOKIE)?.value;
  } catch {
    raw = undefined;
  }
  return resolvePreviewRole(raw, realRole);
}

// Phase 42B §5/§6: the data scope for the current request. Null when no role
// preview is honoured (the scope cookie means nothing on its own). Absent or
// invalid cookie while previewing → the §6 default ('all').
//   'their' → callers apply previewListConstraint / previewRecordAccess (Phase 42).
//   'all'   → callers apply NO preview narrowing to the record set, but still
//             force read-only rendering ('view' strip level / narrowAccess 'view').
export function getPreviewScope(preview: PreviewRole | null): PreviewScope | null {
  if (!preview) return null;
  let raw: string | undefined;
  try {
    raw = cookies().get(PREVIEW_SCOPE_COOKIE)?.value;
  } catch {
    raw = undefined;
  }
  return parsePreviewScope(raw) ?? DEFAULT_PREVIEW_SCOPE;
}

// Phase 42B §4: the counts the band reports. Base where MIRRORS the default
// (unfiltered, unpaginated, non-archived, non-deleted, purge-excluded) list in
// GET /api/candidates for an admin; `enforced` ANDs previewListConstraint on
// top exactly as the 'their' mode does. Recruiter employees = 0 structurally
// (Phase 22A: the list is 403 for a real recruiter). Read-only.
export async function previewCounts(role: PreviewRole, user: AuthUser): Promise<{
  enforced: { candidates: number; employees: number };
  all: { candidates: number; employees: number };
}> {
  const twoYearsAgo = new Date();
  twoYearsAgo.setFullYear(twoYearsAgo.getFullYear() - 2);
  const base = (personType: 'candidate' | 'employee'): Record<string, any> => ({
    personType,
    deletedAt: null,
    archivedAt: null,
    NOT: { AND: [{ status: 'cleared' }, { clearedAt: { lt: twoYearsAgo } }] },
  });
  const constraint = previewListConstraint(role, user);
  const [allC, allE, encC, encE] = await Promise.all([
    prisma.candidate.count({ where: base('candidate') }),
    prisma.candidate.count({ where: base('employee') }),
    prisma.candidate.count({ where: { ...base('candidate'), AND: [constraint] } }),
    role === 'recruiter'
      ? Promise.resolve(0)
      : prisma.candidate.count({ where: { ...base('employee'), AND: [constraint] } }),
  ]);
  return { enforced: { candidates: encC, employees: encE }, all: { candidates: allC, employees: allE } };
}

// Additive list constraint for the previewed role — ANDed onto the admin's
// `where`, so the result can only shrink. Mirrors the real recruiter/manager
// branches in GET /api/candidates exactly (default recruiter = no
// view_all_candidates; assignment matched against the ADMIN's own id/email,
// i.e. "me, as a recruiter").
export function previewListConstraint(role: PreviewRole, user: AuthUser): Record<string, any> {
  const emailLower = (user.email || '').toLowerCase();
  if (role === 'recruiter') {
    return {
      personType: 'candidate',
      OR: [
        { personnelEntries: { some: { role: 'recruiter', OR: [{ userId: user.id }, { email: emailLower }] } } },
        { assignments: { some: { recruiterId: user.id } } },
      ],
    };
  }
  return {
    personnelEntries: { some: { role: 'manager', OR: [{ userId: user.id }, { email: emailLower }] } },
  };
}

// Per-record access the previewed role would get for this candidate, computed
// against the ADMIN's own id/email. Returns 'view' or null — never 'edit'.
// Caller combines with the real access as min(real, preview): the preview can
// only downgrade ('edit' → 'view') or deny (→ null), never upgrade.
export async function previewRecordAccess(
  role: PreviewRole,
  user: AuthUser,
  candidateId: number
): Promise<CandidateAccess> {
  const row = await prisma.candidate.findUnique({
    where: { id: candidateId },
    select: { deletedAt: true, personType: true },
  });
  if (!row) return null;
  // Neither previewed role can see soft-deleted rows.
  if (row.deletedAt) return null;
  const emailLower = (user.email || '').toLowerCase();

  if (role === 'recruiter') {
    if (row.personType === 'employee') return null;
    const link = await prisma.candidatePersonnel.findFirst({
      where: { candidateId, role: 'recruiter', OR: [{ userId: user.id }, { email: emailLower }] },
      select: { id: true },
    });
    if (link) return 'view';
    const assignment = await prisma.candidateRecruiterAssignment.findFirst({
      where: { candidateId, recruiterId: user.id },
      select: { id: true },
    });
    return assignment ? 'view' : null;
  }

  const link = await prisma.candidatePersonnel.findFirst({
    where: { candidateId, role: 'manager', OR: [{ userId: user.id }, { email: emailLower }] },
    select: { id: true },
  });
  if (link) return 'view';
  const c = await prisma.candidate.findUnique({ where: { id: candidateId }, select: { personnel: true } });
  const managers: { email?: string }[] = (c?.personnel as any)?.managers ?? [];
  return managers.some((m) => (m.email || '').toLowerCase() === emailLower) ? 'view' : null;
}

// min(real, preview): 'edit' > 'view' > null. Preview never raises.
export function narrowAccess(real: CandidateAccess, preview: CandidateAccess): CandidateAccess {
  if (!real || !preview) return null;
  return real === 'view' || preview === 'view' ? 'view' : 'edit';
}
