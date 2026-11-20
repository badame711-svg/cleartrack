// Phase 48/67/69/70: "EQIP Timeline" Excel export (one sheet, two cycle tables). Phase 70: renamed from Investigations; audit detail drops the always-zero rows.upgrade.
export const dynamic = 'force-dynamic';
import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { requireUser } from '@/lib/access';
import { forbidden, userHasPerm } from '@/lib/auth-guard';
import { logAuditEvent, getRequestMeta } from '@/lib/audit-log';
import { loadCycleExportData, buildCycleWorkbook, cycleExportFilename } from '@/lib/cycle-export';

export async function GET(req: NextRequest) {
  const auth = await requireUser();
  if (auth.response) return auth.response;
  const user = auth.user;
  if (!userHasPerm(user, 'view_analytics') || !userHasPerm(user, 'export_data')) return forbidden();

  try {
    const data = await loadCycleExportData(prisma);
    const buf = await buildCycleWorkbook(data);
    const filename = cycleExportFilename();

    const { ipAddress, userAgent } = getRequestMeta(req);
    await logAuditEvent({
      userId: user.id, userEmail: user.email, userName: user.name,
      action: 'analytics_export',
      details: JSON.stringify({
        format: 'xlsx', report: 'eqip_timeline',
        rows: { cv: data.cv.length, initial: data.initial.length },
      }),
      ipAddress, userAgent,
    }).catch(() => {});

    return new NextResponse(buf, {
      status: 200,
      headers: {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename="${filename}"`,
        'Cache-Control': 'no-store',
      },
    });
  } catch (e) {
    console.error('[cycles-export] failed', e);
    return NextResponse.json({ error: 'Export failed' }, { status: 500 });
  }
}
