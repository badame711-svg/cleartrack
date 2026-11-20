export const dynamic = 'force-dynamic';
import { NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { requireUser } from '@/lib/access';
import { forbidden, userHasPerm } from '@/lib/auth-guard';
import { logAuditEvent, getRequestMeta } from '@/lib/audit-log';

const CSV_EXPORT_CAP = 5000;

function csvEscape(value: unknown): string {
  if (value === null || value === undefined) return '';
  const s = String(value);
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

export async function GET(request: Request) {
  const auth = await requireUser();
  if (auth.response) return auth.response;
  const user = auth.user;
  if (!userHasPerm(user, 'view_audit_log')) return forbidden();

  try {
    const { searchParams } = new URL(request.url);
    const category = searchParams.get('category') || '';
    const action = searchParams.get('action') || '';
    const userId = searchParams.get('userId') || '';
    const userQuery = (searchParams.get('user') || '').trim();
    const from = searchParams.get('from') || '';
    const to = searchParams.get('to') || '';
    const format = searchParams.get('format') || '';
    const cursorParam = searchParams.get('cursor') || '';
    const limit = 50;

    const where: any = {};
    if (category) where.category = category;
    if (action) where.action = action;
    if (userId) where.userId = parseInt(userId);
    if (userQuery) {
      // Free-text match on denormalized name/email columns (not indexed enums)
      where.OR = [
        { userName: { contains: userQuery, mode: 'insensitive' } },
        { userEmail: { contains: userQuery, mode: 'insensitive' } },
      ];
    }
    if (from || to) {
      where.createdAt = {};
      if (from) where.createdAt.gte = new Date(from);
      if (to) where.createdAt.lte = new Date(to + 'T23:59:59.999Z');
    }

    // CSV export path
    if (format === 'csv') {
      const rows = await prisma.auditLog.findMany({
        where,
        orderBy: { id: 'desc' },
        take: CSV_EXPORT_CAP,
      });
      const header = ['ID', 'Timestamp (UTC)', 'User Name', 'User Email', 'Action', 'Category', 'Details', 'IP Address'];
      const lines = [header.join(',')];
      for (const r of rows) {
        lines.push([
          csvEscape(r.id),
          csvEscape(r.createdAt.toISOString()),
          csvEscape(r.userName),
          csvEscape(r.userEmail),
          csvEscape(r.action),
          csvEscape(r.category),
          csvEscape(r.details),
          csvEscape(r.ipAddress),
        ].join(','));
      }
      const csv = lines.join('\r\n') + '\r\n';

      const meta = getRequestMeta(request);
      const appliedFilters: Record<string, string> = {};
      if (category) appliedFilters.category = category;
      if (action) appliedFilters.action = action;
      if (userId) appliedFilters.userId = userId;
      if (userQuery) appliedFilters.user = userQuery;
      if (from) appliedFilters.from = from;
      if (to) appliedFilters.to = to;
      await logAuditEvent({
        userId: user.id,
        userEmail: user.email,
        userName: user.name ?? undefined,
        action: 'audit_export',
        details: JSON.stringify({ format: 'csv', count: rows.length, filters: appliedFilters }),
        ...meta,
      });

      const stamp = new Date().toISOString().slice(0, 10);
      return new NextResponse(csv, {
        headers: {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': `attachment; filename="audit-log-${stamp}.csv"`,
        },
      });
    }

    // Cursor pagination: cursor = id of last row on previous page
    const cursor = cursorParam ? parseInt(cursorParam) : null;
    const pageWhere = cursor && Number.isFinite(cursor) ? { ...where, id: { lt: cursor } } : where;

    const [logs, total] = await Promise.all([
      prisma.auditLog.findMany({
        where: pageWhere,
        orderBy: { id: 'desc' },
        take: limit + 1,
        include: {
          user: { select: { name: true, email: true, role: true } },
        },
      }),
      prisma.auditLog.count({ where }),
    ]);

    const hasMore = logs.length > limit;
    const pageLogs = hasMore ? logs.slice(0, limit) : logs;
    const nextCursor = hasMore ? pageLogs[pageLogs.length - 1].id : null;

    // Get summary stats
    const stats = await prisma.auditLog.groupBy({
      by: ['category'],
      _count: { id: true },
      where: from || to ? where : undefined,
    });

    return NextResponse.json({
      logs: pageLogs,
      total,
      nextCursor,
      totalPages: Math.ceil(total / limit),
      stats: stats.map(s => ({ category: s.category, count: s._count.id })),
    });
  } catch (error: any) {
    console.error('Audit log error:', error);
    return NextResponse.json({ error: 'Failed to fetch audit logs' }, { status: 500 });
  }
}
