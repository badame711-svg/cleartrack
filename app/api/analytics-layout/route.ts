// Phase 80 (owner order): saved /analytics arrangement, one row per view in
// app_settings (analytics_layout.candidates / analytics_layout.employees).
//  GET    ?view=   -> { view, layout, isDefault }   any role with view_analytics
//  PUT    { view, layout: [{ key, span }] }           admin only (real account; the
//  DELETE ?view=   -> back to default                  preview role is ignored server-side)
// Validation is server-side (lib/analytics-layout.ts): known keys only, each exactly
// once, width allowed and >= minSpan — anything else is 400 and nothing is written.
// Audited as analytics_layout_saved / analytics_layout_reset carrying the view and
// the arrangement. Emits nothing: no email, push or notification_queue row.
export const dynamic = 'force-dynamic';

import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { requireUser } from '@/lib/access';
import { forbidden, userHasPerm } from '@/lib/auth-guard';
import { logAuditEvent, getRequestMeta } from '@/lib/audit-log';
import {
  defaultLayout, isDefaultLayout, layoutSettingKey, normalizeLayout, parseLayoutView, validateLayout,
} from '@/lib/analytics-layout';

function badView() {
  return NextResponse.json({ error: 'view must be "candidates" or "employees"' }, { status: 400 });
}

export async function GET(req: NextRequest) {
  const auth = await requireUser();
  if (auth.response) return auth.response;
  if (!userHasPerm(auth.user, 'view_analytics')) return forbidden();
  const view = parseLayoutView(new URL(req.url).searchParams.get('view'));
  if (!view) return badView();
  const row = await prisma.appSetting.findUnique({ where: { key: layoutSettingKey(view) } });
  const layout = row ? normalizeLayout(view, row.value) : defaultLayout(view);
  return NextResponse.json({ view, layout, isDefault: !row || isDefaultLayout(view, layout) });
}

export async function PUT(req: NextRequest) {
  const auth = await requireUser();
  if (auth.response) return auth.response;
  const user = auth.user;
  if (user.role !== 'admin') return forbidden();
  let body: any = {};
  try { body = await req.json(); } catch { body = {}; }
  const view = parseLayoutView(body?.view);
  if (!view) return badView();
  const checked = validateLayout(view, body?.layout);
  if (checked.ok === false) return NextResponse.json({ error: checked.error }, { status: 400 });
  const key = layoutSettingKey(view);
  const now = new Date();
  await prisma.appSetting.upsert({
    where: { key },
    create: { key, value: checked.layout, updatedBy: user.id, updatedAt: now },
    update: { value: checked.layout, updatedBy: user.id, updatedAt: now },
  });
  const meta = getRequestMeta(req);
  await logAuditEvent({
    userId: user.id, userEmail: user.email, userName: user.name ?? undefined,
    action: 'analytics_layout_saved',
    details: JSON.stringify({ view, layout: checked.layout }),
    ipAddress: meta.ipAddress, userAgent: meta.userAgent,
  });
  return NextResponse.json({ view, layout: checked.layout, isDefault: isDefaultLayout(view, checked.layout) });
}

export async function DELETE(req: NextRequest) {
  const auth = await requireUser();
  if (auth.response) return auth.response;
  const user = auth.user;
  if (user.role !== 'admin') return forbidden();
  const view = parseLayoutView(new URL(req.url).searchParams.get('view'));
  if (!view) return badView();
  await prisma.appSetting.deleteMany({ where: { key: layoutSettingKey(view) } });
  const layout = defaultLayout(view);
  const meta = getRequestMeta(req);
  await logAuditEvent({
    userId: user.id, userEmail: user.email, userName: user.name ?? undefined,
    action: 'analytics_layout_reset',
    details: JSON.stringify({ view, layout }),
    ipAddress: meta.ipAddress, userAgent: meta.userAgent,
  });
  return NextResponse.json({ view, layout, isDefault: true });
}
