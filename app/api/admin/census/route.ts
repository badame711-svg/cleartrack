// Phase 24A (A.1): read-only census/monitor endpoint.
//
// Purpose: authenticated integrity reference for the production-DB split
// (24B verification gate compares PRE/POST counts through THIS endpoint) and
// standing post-split monitoring of the production database — the dev VM
// never holds the prod credential, so prod census answers come from here.
//
// Access: role admin, or the dedicated `view_census` permission (granted to
// the MONITOR fixture account). Read-only; every read is audited
// (`census_read`, category data_access).
//
// pushAudit uses the F24.2 pinned 4-action set:
// push_sent + push_test_sent + push_failed + push_blocked.
export const dynamic = 'force-dynamic';

import { NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { requireUser } from '@/lib/access';
import { forbidden, userHasPerm } from '@/lib/auth-guard';
import { logAuditEvent, getRequestMeta } from '@/lib/audit-log';
import { BUILD_ID } from '@/lib/version';

const PUSH_AUDIT_ACTIONS = ['push_sent', 'push_test_sent', 'push_failed', 'push_blocked'];

export async function GET(request: Request) {
  const auth = await requireUser();
  if (auth.response) return auth.response;
  const user = auth.user;

  if (user.role !== 'admin' && !userHasPerm(user, 'view_census')) return forbidden();

  try {
    const [dbRow, candidateRaw, candidateNonDeleted, byPersonTypeRows, userCount, queueCount, queueMaxRow, auditCount, auditMaxRow, pushAuditCount] = await Promise.all([
      prisma.$queryRaw<Array<{ db: string }>>`SELECT current_database() AS db`,
      prisma.candidate.count(),
      prisma.candidate.count({ where: { deletedAt: null } }),
      prisma.candidate.groupBy({ by: ['personType'], where: { deletedAt: null }, _count: { _all: true } }),
      prisma.user.count(),
      prisma.notificationQueue.count(),
      prisma.notificationQueue.aggregate({ _max: { id: true } }),
      prisma.auditLog.count(),
      prisma.auditLog.aggregate({ _max: { id: true } }),
      prisma.auditLog.count({ where: { action: { in: PUSH_AUDIT_ACTIONS } } }),
    ]);

    const byPersonType: Record<string, number> = {};
    for (const row of byPersonTypeRows) {
      byPersonType[row.personType] = row._count._all;
    }

    const meta = getRequestMeta(request);
    await logAuditEvent({
      userId: user.id,
      userEmail: user.email,
      userName: user.name,
      action: 'census_read',
      details: `Census read via /api/admin/census (db=${dbRow[0]?.db ?? 'unknown'})`,
      ...meta,
    });

    return NextResponse.json({
      currentDatabase: dbRow[0]?.db ?? null,
      candidates: {
        raw: candidateRaw,
        nonDeleted: candidateNonDeleted,
        byPersonType,
      },
      userCount,
      notificationQueue: { count: queueCount, maxId: queueMaxRow._max.id ?? null },
      auditLog: { count: auditCount, maxId: auditMaxRow._max.id ?? null },
      pushAudit: pushAuditCount,
      buildId: BUILD_ID,
      generatedAt: new Date().toISOString(),
    });
  } catch (error) {
    console.error('Census endpoint failed:', error);
    return NextResponse.json({ error: 'Census read failed' }, { status: 500 });
  }
}
