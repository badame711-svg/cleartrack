export const dynamic = 'force-dynamic';
import { NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { requireUser } from '@/lib/access';
import { securityDocsOverdueInfo, govDocsOverdueInfo } from '@/lib/overdue';

export async function GET() {
  const auth = await requireUser();
  if (auth.response) return auth.response;
  const user = auth.user;

  try {
    // Fetch all candidates with details needed for dashboard
    // Phase 4A archived ruling: archived candidates are OUT of dashboard KPIs.
    // Phase 22A: dashboard KPIs count candidates only (ALL roles).
    const allCandidates = await prisma.candidate.findMany({
      where: { deletedAt: null, archivedAt: null, personType: 'candidate' },
      select: {
        id: true, firstName: true, lastName: true, contractName: true,
        clearanceRequired: true, status: true, location: true,
        latitude: true, longitude: true, geocodeStatus: true,
        clearanceMilestones: true, createdAt: true, updatedAt: true, clearedAt: true,
        personnel: true,
      },
    });

    // Phase 7: milestone-derived overdue info per candidate, computed ONCE from
    // the shared rule (lib/overdue.ts) and reused by every card below (R5).
    const overdueInfoById = new Map<number, ReturnType<typeof securityDocsOverdueInfo>>();
    // Phase 74: the independent Gov onboarding docs 5-day rule, computed the same way.
    const govInfoById = new Map<number, ReturnType<typeof govDocsOverdueInfo>>();
    for (const c of allCandidates) {
      const ms = Array.isArray(c.clearanceMilestones) ? (c.clearanceMilestones as any[]) : [];
      overdueInfoById.set(c.id, securityDocsOverdueInfo(ms));
      govInfoById.set(c.id, govDocsOverdueInfo(ms));
    }

    // Awaiting Documents KPI — non-deleted, non-archived, non-cleared candidates where
    // "Security documents sent to candidate." is dated and "received by Security." is not.
    const awaitingDocuments = allCandidates.filter((c: any) => {
      if (c.status === 'cleared') return false;
      const info = overdueInfoById.get(c.id)!;
      return info.sent && !info.received;
    }).length;

    // Exclude closed/archived candidates (status === 'cleared') from active counts
    const activeCandidates_all = allCandidates.filter(c => c.status !== 'cleared');

    // Status counts (active only)
    const statusCounts = { new: 0, forms_sent: 0, forms_complete: 0, cleared: 0 };
    for (const c of activeCandidates_all) {
      if (c.status in statusCounts) statusCounts[c.status as keyof typeof statusCounts]++;
    }
    const totalCandidates = activeCandidates_all.length;

    // Clearance type breakdown (active only)
    const clearanceMap: Record<string, { total: number; cleared: number }> = {};
    for (const c of activeCandidates_all) {
      const cl = c.clearanceRequired || 'Unspecified';
      if (!clearanceMap[cl]) clearanceMap[cl] = { total: 0, cleared: 0 };
      clearanceMap[cl].total++;
    }
    const clearanceBreakdown = Object.entries(clearanceMap)
      .map(([type, data]) => ({ type, ...data }))
      .sort((a, b) => b.total - a.total);

    // Overall completion stats — Phase 7: milestones only (document checklist removed).
    let totalItems = 0;
    let completedItems = 0;
    for (const c of activeCandidates_all) {
      const milestones = Array.isArray(c.clearanceMilestones) ? c.clearanceMilestones : [];
      totalItems += milestones.length;
      completedItems += (milestones as any[]).filter((m: any) => m.completed || m.date).length;
    }

    // Completed in last 10 days
    const tenDaysAgo = new Date();
    tenDaysAgo.setDate(tenDaysAgo.getDate() - 10);
    tenDaysAgo.setHours(0, 0, 0, 0);
    const completedLast10Days = allCandidates.filter(
      c => c.status === 'cleared' && c.clearedAt && new Date(c.clearedAt) >= tenDaysAgo
    ).length;

    // Overdue — Phase 7 (R5): the ONE shared rule (lib/overdue.ts). The former
    // per-document due-date card and the "docs not received" card are consolidated
    // into this single list; both dashboard surfaces now agree with the push,
    // email sweep, list badge, detail timer, and header progress consumers.
    // Phase 74 §1.3: a candidate is listed when overdue under either rule (or
    // both); `reasons` names each. sentDate/daysSinceSent keep their existing
    // meaning (security-docs rule) and fall back to the Gov rule's values only
    // when the candidate is overdue under the Gov rule alone.
    const overdueCandidates = activeCandidates_all.filter((c: any) => {
      return overdueInfoById.get(c.id)!.overdue || govInfoById.get(c.id)!.overdue;
    }).map((c: any) => {
      const info = overdueInfoById.get(c.id)!;
      const gov = govInfoById.get(c.id)!;
      const primary = info.overdue ? info : gov;
      const reasons: string[] = [];
      if (info.overdue) reasons.push(`Security docs sent ${info.daysSinceSent ?? 0}d ago, not received`);
      if (gov.overdue) reasons.push(`Gov onboarding docs sent ${gov.daysSinceSent ?? 0}d ago, not received`);
      const personnel = (c.personnel && typeof c.personnel === 'object') ? c.personnel : {};
      const managers = Array.isArray((personnel as any).managers) ? (personnel as any).managers : [];
      const managerNames = managers.map((m: any) => m?.name).filter(Boolean);
      return {
        id: c.id, firstName: c.firstName, lastName: c.lastName, contractName: c.contractName,
        sentDate: primary.sentDate || '', daysSinceSent: primary.daysSinceSent ?? 0, managerNames, reasons,
      };
    });

    // Map feed (MAP-RESTORE 2026-09-10 §4): WIDENED to both populations —
    // every non-deleted, non-archived row with a location, candidates AND
    // employees, cleared candidates INCLUDED. Separate read-only query so the
    // KPI strip / Needs attention / clearance bars above (candidate-only,
    // non-cleared) are untouched. Consumed ONLY by the dashboard map.
    const mapRows = await prisma.candidate.findMany({
      where: { deletedAt: null, archivedAt: null, location: { not: null } },
      select: {
        id: true, firstName: true, lastName: true, contractName: true,
        clearanceRequired: true, status: true, location: true, personType: true,
        latitude: true, longitude: true, geocodeStatus: true,
      },
      orderBy: { id: 'asc' },
    });
    const candidateLocations = mapRows
      .filter(c => c.location)
      .map(c => ({
        id: c.id,
        firstName: c.firstName,
        lastName: c.lastName,
        location: c.location,
        latitude: c.latitude,
        longitude: c.longitude,
        geocodeStatus: (c as any).geocodeStatus ?? null,
        clearanceRequired: c.clearanceRequired || 'Unspecified',
        contractName: c.contractName,
        personType: c.personType,
        status: c.status,
      }));

    // Recent candidates
    const recentCandidates = await prisma.candidate.findMany({
      where: { deletedAt: null, archivedAt: null, personType: 'candidate' },
      take: 5,
      orderBy: { createdAt: 'desc' },
      include: {
        assignments: { include: { recruiter: { select: { name: true } } } },
        createdBy: { select: { name: true } },
      },
    });

    // Recent activity
    const recentEmails = await prisma.autoEmail.findMany({
      take: 10,
      orderBy: { sentAt: 'desc' },
      include: { candidate: { select: { firstName: true, lastName: true } } },
    });

    // Unique contracts count (active candidates)
    const uniqueContracts = new Set(activeCandidates_all.map(c => c.contractName).filter(Boolean)).size;

    return NextResponse.json({
      totalCandidates,
      statusCounts,
      clearanceBreakdown,
      completion: { totalItems, completedItems },
      uniqueContracts,
      completedLast10Days,
      awaitingDocuments,
      recentCandidates: recentCandidates ?? [],
      recentEmails: recentEmails ?? [],
      overdueCandidates: overdueCandidates ?? [],
      candidateLocations: candidateLocations ?? [],
    });
  } catch (error: any) {
    console.error('Dashboard error:', error);
    return NextResponse.json({ error: 'Failed to load dashboard' }, { status: 500 });
  }
}
