export const dynamic = 'force-dynamic';
import { NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { requireUser } from '@/lib/access';
import { logAuditEvent } from '@/lib/audit-log';

// Phase 2B item 2: notification preferences — a user can read/change ONLY
// their own settings. No admin override, no user-id parameter.

export async function GET() {
  const auth = await requireUser();
  if (auth.response) return auth.response;
  const me = await prisma.user.findUnique({
    where: { id: auth.user.id },
    select: { notificationMode: true },
  });
  return NextResponse.json({ notificationMode: me?.notificationMode ?? 'immediate' });
}

export async function PATCH(request: Request) {
  const auth = await requireUser();
  if (auth.response) return auth.response;
  const user = auth.user;
  try {
    const body = await request.json();
    const mode = body?.notificationMode;
    if (mode !== 'immediate' && mode !== 'hourly_digest') {
      return NextResponse.json({ error: 'notificationMode must be "immediate" or "hourly_digest"' }, { status: 400 });
    }
    await prisma.user.update({ where: { id: user.id }, data: { notificationMode: mode } });
    await logAuditEvent({
      userId: user.id,
      userEmail: user.email,
      userName: user.name,
      action: 'notification_pref_changed',
      details: `notificationMode → ${mode}`,
    });
    return NextResponse.json({ notificationMode: mode });
  } catch (error) {
    console.error('preferences PATCH error:', error);
    return NextResponse.json({ error: 'Failed to update preferences' }, { status: 500 });
  }
}
