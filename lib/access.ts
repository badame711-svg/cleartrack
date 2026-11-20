// lib/access.ts — Phase 1A central authorization core.
//
// requireUser(): the ONE place that produces 401 (no session / unknown user)
// and 403 (deactivated user). Every API route calls this instead of doing its
// own `user === 'inactive'` branching.
//
// requireCandidateAccess(): the ONE place that decides per-candidate access.
// Returns "edit" | "view" | null.
//   - admin / security        -> "edit"
//   - recruiter               -> "view" when linked to the candidate via
//                                CandidatePersonnel (userId match OR
//                                case-insensitive email match, role=recruiter)
//                                or a legacy assignment row
//   - manager                 -> "view" when linked via CandidatePersonnel
//                                (role=manager) or the legacy personnel JSON
//   - anything else / no link -> null

import { NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { getAuthUser, unauthorized, forbidden, type AuthUser } from '@/lib/auth-guard';

export type { AuthUser };

export type RequireUserResult =
  | { user: AuthUser; response: null }
  | { user: null; response: NextResponse };

// Single choke point for authentication + active-status enforcement.
// 401 when there is no session or the user row is gone;
// 403 when the user exists but has been deactivated (kills live sessions).
export async function requireUser(
  options?: { allowPasswordChangeRequired?: boolean }
): Promise<RequireUserResult> {
  const user = await getAuthUser();
  if (user === 'inactive') return { user: null, response: forbidden() };
  if (!user) return { user: null, response: unauthorized() };
  if (user.mustChangePassword && !options?.allowPasswordChangeRequired) {
    return {
      user: null,
      response: NextResponse.json(
        { error: 'Password change required', code: 'PASSWORD_CHANGE_REQUIRED' },
        { status: 403 }
      ),
    };
  }
  return { user, response: null };
}

// Resolve a candidate route param to the internal numeric id.
// Numeric strings are legacy ids; anything else is treated as a publicId.
// Returns null when no candidate matches.
export async function resolveCandidateId(param: string): Promise<number | null> {
  if (/^\d+$/.test(param)) {
    const id = parseInt(param, 10);
    return Number.isSafeInteger(id) ? id : null;
  }
  const candidate = await prisma.candidate.findUnique({
    where: { publicId: param },
    select: { id: true },
  });
  return candidate?.id ?? null;
}

export type CandidateAccess = 'edit' | 'view' | null;

// Central per-candidate authorization decision.
export async function requireCandidateAccess(
  user: AuthUser,
  candidateId: number
): Promise<CandidateAccess> {
  // Soft-deleted candidates are invisible to everyone except admins.
  const candidateRow = await prisma.candidate.findUnique({
    where: { id: candidateId },
    select: { deletedAt: true, personType: true },
  });
  if (!candidateRow) return null;
  if (candidateRow.deletedAt && user.role !== 'admin') return null;

  if (user.role === 'admin' || user.role === 'security') {
    // §3.1: edit requires the manage_candidates permission; otherwise view-only.
    return user.permissions.includes('manage_candidates') ? 'edit' : 'view';
  }

  const emailLower = (user.email || '').toLowerCase();

  if (user.role === 'recruiter') {
    // Phase 22A read boundary: recruiters have NO access to employee rows
    // (single choke point — covers detail, messages, and send surfaces).
    if (candidateRow.personType === 'employee') return null;
    // Phase 32: view_all_candidates grants read-only access to every candidate.
    if (user.permissions.includes('view_all_candidates')) return 'view';
    const link = await prisma.candidatePersonnel.findFirst({
      where: {
        candidateId,
        role: 'recruiter',
        OR: [{ userId: user.id }, { email: emailLower }],
      },
      select: { id: true },
    });
    if (link) return 'view';
    // Legacy mirror: assignment table (kept in sync as a write-through this release)
    const assignment = await prisma.candidateRecruiterAssignment.findFirst({
      where: { candidateId, recruiterId: user.id },
      select: { id: true },
    });
    return assignment ? 'view' : null;
  }

  if (user.role === 'manager') {
    const link = await prisma.candidatePersonnel.findFirst({
      where: {
        candidateId,
        role: 'manager',
        OR: [{ userId: user.id }, { email: emailLower }],
      },
      select: { id: true },
    });
    if (link) return 'view';
    // Legacy mirror: personnel JSON managers list
    const c = await prisma.candidate.findUnique({
      where: { id: candidateId },
      select: { personnel: true },
    });
    const managers: { email?: string }[] = (c?.personnel as any)?.managers ?? [];
    return managers.some((m) => (m.email || '').toLowerCase() === emailLower) ? 'view' : null;
  }

  return null;
}

// ---------------------------------------------------------------------------
// Phase 2A §6: internal-only candidate fields.
//
// justification / specialContingency / notes are internal security notes and
// must NEVER leave the server for a view-level reader. Only these roles may
// receive them (they are the only roles that can hold "edit" access):
export const INTERNAL_FIELD_ROLES = ['admin', 'security'] as const;
export const INTERNAL_ONLY_FIELDS = ['justification', 'specialContingency', 'notes'] as const;

// Server-side stripping — remove internal-only fields from a candidate payload
// unless the caller has edit access. Mutates a shallow copy, never the input.
export function stripInternalFields<T extends Record<string, any>>(
  candidate: T,
  access: CandidateAccess
): T {
  if (access === 'edit') return candidate;
  const copy: Record<string, any> = { ...candidate };
  for (const field of INTERNAL_ONLY_FIELDS) delete copy[field];
  return copy as T;
}
