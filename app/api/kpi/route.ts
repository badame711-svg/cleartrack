export const dynamic = 'force-dynamic';
import { NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { requireUser } from '@/lib/access';
import { forbidden, userHasPerm } from '@/lib/auth-guard';

export async function GET() {
  const auth = await requireUser();
  if (auth.response) return auth.response;
  const user = auth.user;
  if (!userHasPerm(user, 'view_analytics')) return forbidden();

  try {
    // Get all candidates that have at least eappInitiatedAt set
    const candidates = await prisma.candidate.findMany({
      where: {
        eappInitiatedAt: { not: null },
        deletedAt: null,
        personType: 'candidate', // Phase 22A: KPIs are candidate-only (ALL roles)
      },
      select: {
        id: true,
        firstName: true,
        lastName: true,
        clearanceRequired: true,
        eappInitiatedAt: true,
        eappCompletedAt: true,
        adjudicationCompletedAt: true,
        status: true,
      },
    });

    // Calculate individual KPIs
    const kpiData = candidates.map((c) => {
      const initiated = c.eappInitiatedAt ? new Date(c.eappInitiatedAt).getTime() : null;
      const completed = c.eappCompletedAt ? new Date(c.eappCompletedAt).getTime() : null;
      const adjudicated = c.adjudicationCompletedAt ? new Date(c.adjudicationCompletedAt).getTime() : null;

      const eappDays = initiated && completed ? Math.round((completed - initiated) / (1000 * 60 * 60 * 24)) : null;
      const adjudicationDays = completed && adjudicated ? Math.round((adjudicated - completed) / (1000 * 60 * 60 * 24)) : null;
      const totalDays = initiated && adjudicated ? Math.round((adjudicated - initiated) / (1000 * 60 * 60 * 24)) : null;

      // Normalize clearance type for grouping
      const cl = (c.clearanceRequired || '').toLowerCase().trim();
      let clearanceGroup = 'Other';
      if (cl.includes('ts/sci') || cl.includes('tssci')) clearanceGroup = 'TS/SCI';
      else if (cl.includes('top secret') || cl === 'ts') clearanceGroup = 'Top Secret';
      else if (cl.includes('secret')) clearanceGroup = 'Secret';

      return {
        id: c.id,
        name: `${c.firstName} ${c.lastName}`,
        clearanceRequired: c.clearanceRequired,
        clearanceGroup,
        eappDays,
        adjudicationDays,
        totalDays,
        status: c.status,
      };
    });

    // Calculate averages by clearance group
    const groups: Record<string, { eappDays: number[]; adjDays: number[]; totalDays: number[]; count: number }> = {};

    for (const k of kpiData) {
      if (!groups[k.clearanceGroup]) {
        groups[k.clearanceGroup] = { eappDays: [], adjDays: [], totalDays: [], count: 0 };
      }
      groups[k.clearanceGroup].count++;
      if (k.eappDays !== null) groups[k.clearanceGroup].eappDays.push(k.eappDays);
      if (k.adjudicationDays !== null) groups[k.clearanceGroup].adjDays.push(k.adjudicationDays);
      if (k.totalDays !== null) groups[k.clearanceGroup].totalDays.push(k.totalDays);
    }

    const avg = (arr: number[]) => arr.length === 0 ? null : Math.round(arr.reduce((a, b) => a + b, 0) / arr.length);

    const averages = Object.entries(groups).map(([group, data]) => ({
      clearanceGroup: group,
      count: data.count,
      avgEappDays: avg(data.eappDays),
      avgAdjudicationDays: avg(data.adjDays),
      avgTotalDays: avg(data.totalDays),
      samplesEapp: data.eappDays.length,
      samplesAdj: data.adjDays.length,
      samplesTotal: data.totalDays.length,
    }));

    // Overall averages
    const allEapp = kpiData.filter(k => k.eappDays !== null).map(k => k.eappDays as number);
    const allAdj = kpiData.filter(k => k.adjudicationDays !== null).map(k => k.adjudicationDays as number);
    const allTotal = kpiData.filter(k => k.totalDays !== null).map(k => k.totalDays as number);

    const overall = {
      avgEappDays: avg(allEapp),
      avgAdjudicationDays: avg(allAdj),
      avgTotalDays: avg(allTotal),
      totalCandidates: kpiData.length,
    };

    return NextResponse.json({ candidates: kpiData, averages, overall });
  } catch (error: any) {
    console.error('KPI error:', error);
    return NextResponse.json({ error: 'Failed to fetch KPI data' }, { status: 500 });
  }
}
