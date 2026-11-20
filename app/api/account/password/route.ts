export const dynamic = 'force-dynamic';
import { NextResponse } from 'next/server';
import bcrypt from 'bcryptjs';
import { prisma } from '@/lib/db';
import { requireUser } from '@/lib/access';
import { logAuditEvent, getRequestMeta } from '@/lib/audit-log';

// GET — does the signed-in user have to change their password?
// (allowPasswordChangeRequired: this endpoint must work while the flag is set.)
export async function GET() {
  const auth = await requireUser({ allowPasswordChangeRequired: true });
  if (auth.response) return auth.response;
  return NextResponse.json({ mustChangePassword: auth.user.mustChangePassword });
}

// POST — change the signed-in user's password (verifies the current one).
export async function POST(request: Request) {
  const auth = await requireUser({ allowPasswordChangeRequired: true });
  if (auth.response) return auth.response;
  const user = auth.user;

  try {
    const body = await request.json();
    const currentPassword = body?.currentPassword;
    const newPassword = body?.newPassword;

    if (!currentPassword || !newPassword) {
      return NextResponse.json({ error: 'Enter your current password and a new password.' }, { status: 400 });
    }
    if (typeof newPassword !== 'string' || newPassword.length < 8) {
      return NextResponse.json({ error: 'New password must be at least 8 characters.' }, { status: 400 });
    }
    if (newPassword === currentPassword) {
      return NextResponse.json({ error: 'New password must be different from the current one.' }, { status: 400 });
    }

    const dbUser = await prisma.user.findUnique({
      where: { id: user.id },
      select: { passwordHash: true },
    });
    if (!dbUser?.passwordHash) {
      return NextResponse.json({ error: 'Account has no password set. Contact an administrator.' }, { status: 400 });
    }

    const ok = await bcrypt.compare(currentPassword, dbUser.passwordHash);
    if (!ok) {
      return NextResponse.json({ error: 'Current password is incorrect.' }, { status: 403 });
    }

    const passwordHash = await bcrypt.hash(newPassword, 10);
    await prisma.user.update({
      where: { id: user.id },
      data: { passwordHash, mustChangePassword: false },
    });

    const { ipAddress, userAgent } = getRequestMeta(request);
    await logAuditEvent({
      userId: user.id, userEmail: user.email, userName: user.name,
      action: 'password_changed',
      details: JSON.stringify({ selfService: true }),
      ipAddress, userAgent,
    });

    return NextResponse.json({ success: true });
  } catch (error: any) {
    console.error('Change password error:', error);
    return NextResponse.json({ error: 'Failed to change password' }, { status: 500 });
  }
}
