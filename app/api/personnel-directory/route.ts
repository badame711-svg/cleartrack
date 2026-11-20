export const dynamic = 'force-dynamic';
import { NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { requireUser } from '@/lib/access';
import { isRecruiterEligible } from '@/lib/permissions';

// Directory of people that can be quickly assigned as candidate personnel:
// - active app users with manager/recruiter roles
// - people previously used as managers/recruiters on existing candidates
export async function GET() {
  const auth = await requireUser();
  if (auth.response) return auth.response;
  const user = auth.user;

  try {
    // Assignable pick-list: active accounts only (no name-based exclusions).
    // Phase 46: recruiters group = role='recruiter' OR effective act_as_recruiter
    // (isRecruiterEligible mirrors getUserPermissions exactly); managers group
    // unchanged (role='manager').
    const activeUsers = await prisma.user.findMany({
      where: { isActive: true },
      select: { name: true, email: true, role: true, permissions: true },
      orderBy: { name: 'asc' },
    });
    const users = activeUsers.filter((u) => u.role === 'manager' || isRecruiterEligible(u));

    const byEmail = new Map<string, { name: string; email: string; group: 'managers' | 'recruiters' }>();
    for (const u of users) {
      byEmail.set(u.email.toLowerCase(), {
        name: u.name,
        email: u.email,
        group: u.role === 'manager' ? 'managers' : 'recruiters',
      });
    }

    // Add previously used personnel from candidate records
    const candidates = await prisma.candidate.findMany({ where: { deletedAt: null }, select: { personnel: true } });
    for (const c of candidates) {
      const personnel = c.personnel as any;
      if (!personnel) continue;
      for (const group of ['managers', 'recruiters'] as const) {
        for (const p of personnel[group] ?? []) {
          const email = (p?.email || '').toLowerCase();
          if (!email || !email.includes('@') || byEmail.has(email)) continue;
          byEmail.set(email, { name: p.name || '', email: p.email, group });
        }
      }
    }

    // Phase 65c §3: within a group, two distinct emails sharing a display name
    // get the email appended to the chip label so they can be told apart.
    // Account state is NOT consulted (owner ruling: inactive accounts may be assigned).
    const nameCount = new Map<string, number>();
    for (const p of byEmail.values()) {
      const k = `${p.group}|${(p.name || '').trim().toLowerCase()}`;
      if (!p.name) continue;
      nameCount.set(k, (nameCount.get(k) ?? 0) + 1);
    }
    const directory = Array.from(byEmail.values())
      .map((p) => {
        const k = `${p.group}|${(p.name || '').trim().toLowerCase()}`;
        const label = p.name && (nameCount.get(k) ?? 0) > 1 ? `${p.name} (${p.email})` : (p.name || p.email);
        return { ...p, label };
      })
      .sort((a, b) => (a.name || a.email).localeCompare(b.name || b.email));
    return NextResponse.json(directory);
  } catch (error: any) {
    console.error('Get personnel directory error:', error);
    return NextResponse.json({ error: 'Failed to fetch personnel directory' }, { status: 500 });
  }
}
