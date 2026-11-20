export const dynamic = 'force-dynamic';
import { NextResponse } from 'next/server';
import bcrypt from 'bcryptjs';
import { prisma } from '@/lib/db';
import { toTitleCase } from '@/lib/format';
import { sanitizeFreeText } from '@/lib/sanitize';
import { logAuditEvent, getRequestMeta } from '@/lib/audit-log';



// GET - Validate invitation token
export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const token = searchParams.get('token');
    if (!token) {
      return NextResponse.json({ error: 'Token required' }, { status: 400 });
    }

    const invitation = await prisma.userInvitation.findUnique({ where: { token } });
    if (!invitation) {
      return NextResponse.json({ error: 'Invalid invitation' }, { status: 404 });
    }
    if (invitation.acceptedAt) {
      return NextResponse.json({ error: 'This invitation has already been used' }, { status: 410 });
    }
    if (invitation.expiresAt < new Date()) {
      return NextResponse.json({ error: 'This invitation has expired' }, { status: 410 });
    }

    return NextResponse.json({
      email: invitation.email,
      role: invitation.role,
    });
  } catch (error: any) {
    console.error('Token validation error:', error);
    return NextResponse.json({ error: 'Server error' }, { status: 500 });
  }
}

// POST - Register via invitation token
export async function POST(request: Request) {
  try {
    const body = await request.json();
    const { token, name, password } = body || {};
    const { ipAddress, userAgent } = getRequestMeta(request);

    if (!token || !name || !password) {
      return NextResponse.json({ error: 'All fields are required' }, { status: 400 });
    }
    if (password.length < 8) {
      return NextResponse.json({ error: 'Password must be at least 8 characters' }, { status: 400 });
    }

    const invitation = await prisma.userInvitation.findUnique({ where: { token } });
    if (!invitation) {
      return NextResponse.json({ error: 'Invalid invitation' }, { status: 404 });
    }
    if (invitation.acceptedAt) {
      return NextResponse.json({ error: 'This invitation has already been used' }, { status: 410 });
    }
    if (invitation.expiresAt < new Date()) {
      return NextResponse.json({ error: 'This invitation has expired' }, { status: 410 });
    }

    // Check if email is already taken
    const existingUser = await prisma.user.findUnique({ where: { email: invitation.email } });
    if (existingUser) {
      return NextResponse.json({ error: 'An account with this email already exists' }, { status: 409 });
    }

    const passwordHash = await bcrypt.hash(password, 10);
    const perms = (invitation.permissions as string[]) || [];
    const username = invitation.email.toLowerCase();

    // Create active user (invitation = admin authorization) and mark invitation as accepted
    const [newUser] = await prisma.$transaction([
      prisma.user.create({
        data: {
          // C.1 (24C): sanitize the self-entered name (control chars stripped,
          // trimmed) before Phase 4A §8.3b safe title-casing at user name write.
          name: toTitleCase(sanitizeFreeText(String(name))),
          email: invitation.email,
          username,
          passwordHash,
          role: invitation.role,
          permissions: perms,
          isActive: true,
          lastTwoFaAt: new Date(), // Skip immediate 2FA on first login
        },
      }),
      prisma.userInvitation.update({
        where: { id: invitation.id },
        data: { acceptedAt: new Date() },
      }),
    ]);

    await logAuditEvent({
      userId: newUser.id,
      userEmail: newUser.email,
      userName: newUser.name,
      action: 'invitation_accepted',
      details: JSON.stringify({ invitationId: invitation.id, role: invitation.role, username }),
      ipAddress,
      userAgent,
    });

    // Send welcome email immediately
    try {
      const { sendNotificationEmail, emailTemplate } = await import('@/lib/send-email');
      const appUrl = process.env.NEXTAUTH_URL || '';
      const loginUrl = appUrl ? `${appUrl}/login` : '';
      await sendNotificationEmail({
        notificationId: process.env.NOTIF_ID_WELCOME_EMAIL || '',
        recipientEmail: newUser.email,
        subject: 'Welcome to ClearTrack - Your Account is Ready!',
        body: emailTemplate('Welcome to ClearTrack!', `
          <p>Hello <strong>${newUser.name}</strong>,</p>
          <p>Your account has been created and is ready to use.</p>
          <div style="background: #F4F2EE; padding: 16px; border-radius: 8px; margin: 16px 0;">
            <p style="margin: 0 0 8px; font-size: 13px; color: #6B7280;">Your Account Details</p>
            <p style="margin: 0 0 4px;"><strong>Username:</strong> ${username}</p>
            <p style="margin: 0 0 4px;"><strong>Email:</strong> ${newUser.email}</p>
            <p style="margin: 0;"><strong>Role:</strong> <span style="text-transform: capitalize;">${newUser.role}</span></p>
          </div>
          <p>You can log in using your email address with the password you just created.</p>
          ${loginUrl ? `<p><a href="${loginUrl}" style="display: inline-block; padding: 10px 24px; background: #1E2A45; color: #ffffff; text-decoration: none; border-radius: 8px; font-weight: 600;">Log In to ClearTrack</a></p>` : ''}
        `),
      });
    } catch (e) {
      console.error('Failed to send welcome email:', e);
    }

    return NextResponse.json({ success: true, email: newUser.email, username });
  } catch (error: any) {
    console.error('Registration error:', error);
    return NextResponse.json({ error: 'Registration failed' }, { status: 500 });
  }
}
