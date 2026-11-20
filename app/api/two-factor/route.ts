export const dynamic = 'force-dynamic';
import { NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth-options';
import { prisma } from '@/lib/db';
import { sendNotificationEmail, emailTemplate } from '@/lib/send-email';
import { logAuditEvent, getRequestMeta } from '@/lib/audit-log';
import { rateLimit } from '@/lib/rate-limit';

function generateCode(): string {
  return String(Math.floor(100000 + Math.random() * 900000));
}

// POST - Send 2FA code
export async function POST(request: Request) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    const userId = parseInt((session.user as any).id);
    const userEmail = session.user.email || '';
    const userName = session.user.name || '';
    const { ipAddress, userAgent } = getRequestMeta(request);

    // Resend limit: max 3 code sends per 10 minutes per user
    const rl = rateLimit(`2fa:send:${userId}`, 3, 10 * 60 * 1000);
    if (!rl.allowed) {
      return NextResponse.json(
        { error: 'Too many codes requested. Please wait a few minutes and try again.' },
        { status: 429, headers: { 'Retry-After': String(rl.retryAfterSeconds) } }
      );
    }

    // Invalidate all prior unused codes for this user before issuing a new one
    await prisma.twoFactorCode.updateMany({
      where: { userId, usedAt: null },
      data: { usedAt: new Date() },
    });

    // Generate new code (valid for 10 minutes)
    const code = generateCode();
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000);

    await prisma.twoFactorCode.create({
      data: { userId, code, expiresAt },
    });

    // Send code via email
    const html = emailTemplate(
      'Verification Code',
      `<p>Your ClearTrack verification code is:</p>
       <div style="text-align:center; margin: 24px 0;">
         <span style="font-size: 32px; font-weight: bold; letter-spacing: 8px; color: #1E2A45; background: #F4F2EE; padding: 16px 32px; border-radius: 12px; display: inline-block;">${code}</span>
       </div>
       <p>This code expires in <strong>10 minutes</strong>.</p>
       <p style="color: #6B7280; font-size: 13px;">If you did not request this code, please contact your administrator immediately.</p>`
    );

    await sendNotificationEmail({
      notificationId: process.env.NOTIF_ID_TWOFACTOR_VERIFICATION_CODE || '',
      recipientEmail: userEmail,
      subject: 'ClearTrack - Your Verification Code',
      body: html,
    });

    await logAuditEvent({
      userId, userEmail, userName,
      action: 'two_fa_sent',
      details: JSON.stringify({ method: 'email' }),
      ipAddress, userAgent,
    });

    return NextResponse.json({ success: true, message: 'Verification code sent' });
  } catch (error: any) {
    console.error('2FA send error:', error);
    return NextResponse.json({ error: 'Failed to send code' }, { status: 500 });
  }
}

// PUT - Verify 2FA code
export async function PUT(request: Request) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    const userId = parseInt((session.user as any).id);
    const userEmail = session.user.email || '';
    const userName = session.user.name || '';
    const { ipAddress, userAgent } = getRequestMeta(request);

    const body = await request.json();
    const { code } = body || {};
    if (!code) {
      return NextResponse.json({ error: 'Code is required' }, { status: 400 });
    }

    // Find the user's current active code (regardless of what was typed) so
    // wrong guesses can be counted against it.
    const activeCode = await prisma.twoFactorCode.findFirst({
      where: {
        userId,
        usedAt: null,
        expiresAt: { gt: new Date() },
      },
      orderBy: { createdAt: 'desc' },
    });

    if (!activeCode) {
      await logAuditEvent({
        userId, userEmail, userName,
        action: 'two_fa_failed',
        details: JSON.stringify({ reason: 'invalid_or_expired_code' }),
        ipAddress, userAgent,
      });
      return NextResponse.json({ error: 'Invalid or expired code' }, { status: 400 });
    }

    if (activeCode.code !== String(code)) {
      // Wrong guess: count it. After 5 wrong attempts the code is invalidated.
      const updated = await prisma.twoFactorCode.update({
        where: { id: activeCode.id },
        data: { attempts: { increment: 1 } },
      });
      if (updated.attempts >= 5) {
        await prisma.twoFactorCode.update({
          where: { id: activeCode.id },
          data: { usedAt: new Date() },
        });
        await logAuditEvent({
          userId, userEmail, userName,
          action: '2fa_lockout',
          details: JSON.stringify({ reason: 'max_attempts_exceeded', attempts: updated.attempts }),
          ipAddress, userAgent,
        });
        return NextResponse.json(
          { error: 'Too many incorrect attempts. This code is no longer valid — request a new one.' },
          { status: 429 }
        );
      }
      await logAuditEvent({
        userId, userEmail, userName,
        action: 'two_fa_failed',
        details: JSON.stringify({ reason: 'wrong_code', attempts: updated.attempts }),
        ipAddress, userAgent,
      });
      return NextResponse.json({ error: 'Invalid or expired code' }, { status: 400 });
    }

    const validCode = activeCode;

    // Mark code as used and update user's lastTwoFaAt
    await prisma.$transaction([
      prisma.twoFactorCode.update({
        where: { id: validCode.id },
        data: { usedAt: new Date() },
      }),
      prisma.user.update({
        where: { id: userId },
        data: { lastTwoFaAt: new Date() },
      }),
    ]);

    await logAuditEvent({
      userId, userEmail, userName,
      action: 'two_fa_verified',
      details: JSON.stringify({ method: 'email' }),
      ipAddress, userAgent,
    });

    return NextResponse.json({ success: true, message: 'Verification successful' });
  } catch (error: any) {
    console.error('2FA verify error:', error);
    return NextResponse.json({ error: 'Verification failed' }, { status: 500 });
  }
}
