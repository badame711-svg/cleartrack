export const dynamic = 'force-dynamic';
import { NextResponse } from 'next/server';
import bcrypt from 'bcryptjs';
import { prisma } from '@/lib/db';
import { logAuditEvent, getRequestMeta } from '@/lib/audit-log';

async function findValidToken(token: string) {
  if (!token) return null;
  const record = await prisma.passwordResetToken.findUnique({
    where: { token },
    include: { user: true },
  });
  if (!record) return null;
  if (record.usedAt) return null;
  if (record.expiresAt < new Date()) return null;
  if (!record.user?.isActive) return null;
  return record;
}

// GET - Validate a reset token (used by the reset page on load)
export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const token = searchParams.get('token') || '';
    const record = await findValidToken(token);
    if (!record) {
      return NextResponse.json({ valid: false }, { status: 400 });
    }
    // Mask the email for display: em***@sosi.us
    const email = record.user.email;
    const [local, domain] = email.split('@');
    const masked = `${local.slice(0, 2)}***@${domain}`;
    return NextResponse.json({ valid: true, email: masked });
  } catch (error: any) {
    console.error('Reset token validation error:', error);
    return NextResponse.json({ valid: false }, { status: 500 });
  }
}

// POST - Set a new password using a valid token
export async function POST(request: Request) {
  try {
    const body = await request.json();
    const { token, password } = body || {};
    if (!token || !password) {
      return NextResponse.json({ error: 'Token and password are required' }, { status: 400 });
    }
    if (String(password).length < 8) {
      return NextResponse.json({ error: 'Password must be at least 8 characters' }, { status: 400 });
    }

    const record = await findValidToken(String(token));
    if (!record) {
      return NextResponse.json({ error: 'This reset link is invalid or has expired. Please request a new one.' }, { status: 400 });
    }

    const { ipAddress, userAgent } = getRequestMeta(request);
    const passwordHash = await bcrypt.hash(String(password), 10);

    await prisma.$transaction([
      prisma.user.update({
        where: { id: record.userId },
        data: { passwordHash },
      }),
      prisma.passwordResetToken.update({
        where: { id: record.id },
        data: { usedAt: new Date() },
      }),
    ]);

    await logAuditEvent({
      userId: record.userId,
      userEmail: record.user.email,
      userName: record.user.name,
      action: 'password_reset',
      details: JSON.stringify({ method: 'self_service_email' }),
      ipAddress, userAgent,
    });

    return NextResponse.json({ success: true, message: 'Password updated successfully' });
  } catch (error: any) {
    console.error('Reset password error:', error);
    return NextResponse.json({ error: 'Failed to reset password' }, { status: 500 });
  }
}
