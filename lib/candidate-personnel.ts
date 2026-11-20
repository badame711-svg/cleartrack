// lib/candidate-personnel.ts — Phase 1A write-through mirror helper.
//
// The personnel JSON blob on Candidate and the candidate_recruiter_assignments
// table remain the legacy sources this release. Every write that changes a
// candidate's personnel must ALSO update the candidate_personnel table in the
// same transaction. This module builds the normalized rows from the personnel
// JSON so create/update paths (and the seed script) share one implementation.

import { prisma } from '@/lib/db';
import { toTitleCase } from '@/lib/format';

type PersonnelEntry = { name?: string | null; email?: string | null };
type PersonnelJson = {
  managers?: PersonnelEntry[];
  recruiters?: PersonnelEntry[];
  security?: PersonnelEntry[];
};

// Phase 4A §8.3b: safe title-casing applied to the personnel JSON mirror at write.
export function titleCasePersonnelJson(personnel: any): any {
  if (!personnel || typeof personnel !== 'object') return personnel ?? {};
  const out: any = { ...personnel };
  for (const key of ['managers', 'recruiters', 'security']) {
    if (Array.isArray(personnel[key])) {
      out[key] = personnel[key].map((p: any) =>
        p && typeof p === 'object' ? { ...p, name: toTitleCase((p.name || '').trim()) || p.name } : p
      );
    }
  }
  return out;
}

export type CandidatePersonnelRow = {
  candidateId: number;
  role: 'manager' | 'recruiter' | 'security';
  name: string;
  email: string;
  userId: number | null;
};

const ROLE_KEYS: [keyof PersonnelJson, CandidatePersonnelRow['role']][] = [
  ['managers', 'manager'],
  ['recruiters', 'recruiter'],
  ['security', 'security'],
];

// Builds normalized candidate_personnel rows from a personnel JSON blob.
// Emails are lowercased on write so equality comparisons stay case-insensitive
// without needing non-indexable insensitive queries. userId is linked by
// case-insensitive email match against the users table when a match exists.
export async function buildPersonnelRows(
  candidateId: number,
  personnel: PersonnelJson | null | undefined,
  client: { user: { findMany: (args: any) => Promise<{ id: number; email: string }[]> } } = prisma
): Promise<CandidatePersonnelRow[]> {
  if (!personnel) return [];

  const entries: { role: CandidatePersonnelRow['role']; name: string; email: string }[] = [];
  const seen = new Set<string>();
  for (const [key, role] of ROLE_KEYS) {
    for (const p of personnel[key] ?? []) {
      const email = (p?.email || '').trim().toLowerCase();
      if (!email) continue;
      const dedupeKey = `${role}:${email}`;
      if (seen.has(dedupeKey)) continue; // respects @@unique([candidateId, role, email])
      seen.add(dedupeKey);
      // Phase 4A §8.3b: safe title-casing at every personnel name write.
      entries.push({ role, name: toTitleCase((p?.name || '').trim()) || email, email });
    }
  }
  if (entries.length === 0) return [];

  // Link userId by case-insensitive email match (users table is small; match in JS
  // to avoid non-indexable insensitive DB queries).
  const users = await client.user.findMany({ select: { id: true, email: true } });
  const byEmail = new Map(users.map((u) => [u.email.toLowerCase(), u.id]));

  return entries.map((e) => ({
    candidateId,
    role: e.role,
    name: e.name,
    email: e.email,
    userId: byEmail.get(e.email) ?? null,
  }));
}
