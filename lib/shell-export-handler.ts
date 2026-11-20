// Phase 70: shared handler for the Initial Training Tracker and Crossover Matrix
// exports. Same gate as every analytics export (view_analytics + export_data →
// 403 otherwise); audited as analytics_export with details.report.
// Phase 71 §3: shells replaced by real server-built workbooks
// (lib/analytics-reports-export.ts); audit detail = {format, report, rows:{year:count}}.
import { NextRequest, NextResponse } from 'next/server';
import { requireUser } from '@/lib/access';
import { forbidden, userHasPerm } from '@/lib/auth-guard';
import { logAuditEvent, getRequestMeta } from '@/lib/audit-log';
import { prisma } from '@/lib/db';
import { buildReport, SHELL_REPORTS, type ShellReport } from '@/lib/analytics-reports-export';

export async function handleShellExport(req: NextRequest, report: ShellReport) {
  const auth = await requireUser();
  if (auth.response) return auth.response;
  const user = auth.user;
  if (!userHasPerm(user, 'view_analytics') || !userHasPerm(user, 'export_data')) return forbidden();

  try {
    const { buffer: buf, rows } = await buildReport(prisma, report);
    const { filename } = SHELL_REPORTS[report];

    const { ipAddress, userAgent } = getRequestMeta(req);
    await logAuditEvent({
      userId: user.id, userEmail: user.email, userName: user.name,
      action: 'analytics_export',
      details: JSON.stringify({ format: 'xlsx', report, rows }),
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
    console.error(`[${report}-export] failed`, e);
    return NextResponse.json({ error: 'Export failed' }, { status: 500 });
  }
}
