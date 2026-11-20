export const dynamic = 'force-dynamic';
import { NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { sendNotificationEmail, emailTemplate } from '@/lib/send-email';
import { logAuditEvent, getRequestMeta } from '@/lib/audit-log';
import { rateLimit } from '@/lib/rate-limit';

// POST - Request a password reset link
export async function POST(request: Request) {
  try {
    const body = await request.json();
    const rawEmail = (body?.email || '').toString();
    if (!rawEmail.trim()) {
      return NextResponse.json({ error: 'Email is required' }, { status: 400 });
    }
    const identifier = rawEmail.trim().toLowerCase();
    const { ipAddress, userAgent } = getRequestMeta(request);

    // Rate limit: 3 requests / hour per submitted account identifier.
    // Keyed on the submitted value regardless of whether the account exists,
    // so the limiter itself leaks nothing about account existence.
    const rl = rateLimit(`forgot:acct:${identifier}`, 3, 60 * 60 * 1000);
    if (!rl.allowed) {
      return NextResponse.json(
        { error: 'Too many requests. Please try again later.' },
        { status: 429, headers: { 'Retry-After': String(rl.retryAfterSeconds) } }
      );
    }

    // Find by email first, then username
    let user = await prisma.user.findUnique({ where: { email: identifier } });
    if (!user) {
      user = await prisma.user.findUnique({ where: { username: identifier } });
    }

    // Always return the same generic response to prevent account enumeration
    const genericResponse = NextResponse.json({
      success: true,
      message: 'If an account exists for that email, a reset link has been sent.',
    });

    if (!user || !user.isActive) {
      return genericResponse;
    }

    // Invalidate any existing unused tokens for this user
    await prisma.passwordResetToken.updateMany({
      where: { userId: user.id, usedAt: null },
      data: { usedAt: new Date() },
    });

    // Create a new token, valid for 1 hour
    const reset = await prisma.passwordResetToken.create({
      data: {
        userId: user.id,
        expiresAt: new Date(Date.now() + 60 * 60 * 1000),
      },
    });

    const appUrl = process.env.NEXTAUTH_URL || '';
    const resetUrl = `${appUrl}/reset-password/${reset.token}`;

    await sendNotificationEmail({
      notificationId: process.env.NOTIF_ID_PASSWORD_RESET || '',
      recipientEmail: user.email,
      subject: 'ClearTrack - Reset Your Password',
      body: emailTemplate('Password Reset', `
        <p>Hello <strong>${user.name}</strong>,</p>
        <p>We received a request to reset your ClearTrack password. Click the button below to choose a new password:</p>
        <div style="text-align:center; margin: 24px 0;">
          <a href="${resetUrl}" style="background: #1E2A45; color: #ffffff; padding: 12px 28px; border-radius: 8px; text-decoration: none; font-weight: 600; display: inline-block;">Reset Password</a>
        </div>
        <p style="font-size: 13px; color: #6B7280;">Or copy and paste this link into your browser:</p>
        <p style="font-size: 13px; word-break: break-all;"><a href="${resetUrl}" style="color: #1E2A45;">${resetUrl}</a></p>
        <p>This link expires in <strong>1 hour</strong> and can only be used once.</p>
        <p style="color: #6B7280; font-size: 13px;">If you did not request a password reset, you can safely ignore this email — your password will not change.</p>
      `),
    });

    await logAuditEvent({
      userId: user.id,
      userEmail: user.email,
      userName: user.name,
      action: 'password_reset_requested',
      details: JSON.stringify({ method: 'self_service_email' }),
      ipAddress, userAgent,
    });

    return genericResponse;
  } catch (error: any) {
    console.error('Forgot password error:', error);
    return NextResponse.json({ error: 'Failed to process request' }, { status: 500 });
  }
}
