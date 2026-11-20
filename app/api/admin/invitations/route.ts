export const dynamic = 'force-dynamic';
import { NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { requireUser } from '@/lib/access';
import { forbidden, userHasPerm } from '@/lib/auth-guard';
import { sendNotificationEmail, emailTemplate } from '@/lib/send-email';
import { logAuditEvent, getRequestMeta } from '@/lib/audit-log';
import { DEFAULT_PERMISSIONS } from '@/lib/permissions';

// GET - List all invitations (excluding those whose invitee has already become a user)
export async function GET() {
  const auth = await requireUser();
  if (auth.response) return auth.response;
  const user = auth.user;
  if (!userHasPerm(user, 'manage_users')) return forbidden();

  // Clean up: delete any invitations whose email now belongs to an existing user
  // (covers both invitation-accepted flow and manually-created-user flow)
  const allInvites = await prisma.userInvitation.findMany({ select: { id: true, email: true } });
  const inviteEmails = Array.from(new Set(allInvites.map((i) => i.email)));
  if (inviteEmails.length > 0) {
    const existingUsers = await prisma.user.findMany({
      where: { email: { in: inviteEmails } },
      select: { email: true },
    });
    const userEmailSet = new Set(existingUsers.map((u) => u.email));
    const staleIds = allInvites.filter((i) => userEmailSet.has(i.email)).map((i) => i.id);
    if (staleIds.length > 0) {
      await prisma.userInvitation.deleteMany({ where: { id: { in: staleIds } } });
    }
  }

  const invitations = await prisma.userInvitation.findMany({
    orderBy: { createdAt: 'desc' },
    include: { invitedBy: { select: { name: true, email: true } } },
  });

  return NextResponse.json({ invitations });
}

// POST - Create and send invitation
export async function POST(request: Request) {
  const auth = await requireUser();
  if (auth.response) return auth.response;
  const user = auth.user;
  if (!userHasPerm(user, 'manage_users')) return forbidden();

  const { ipAddress, userAgent } = getRequestMeta(request);

  try {
    const body = await request.json();
    const { email, role, permissions } = body || {};

    if (!email) {
      return NextResponse.json({ error: 'Email is required' }, { status: 400 });
    }

    // Check if an active user already exists
    const existingUser = await prisma.user.findUnique({ where: { email } });
    if (existingUser && existingUser.isActive) {
      return NextResponse.json({ error: 'An active user with this email already exists' }, { status: 409 });
    }

    // If deactivated user exists, remove them to allow fresh re-invitation
    if (existingUser && !existingUser.isActive) {
      await prisma.auditLog.updateMany({ where: { userId: existingUser.id }, data: { userId: null } });
      await prisma.candidate.updateMany({ where: { createdById: existingUser.id }, data: { createdById: user.id } });
      await prisma.user.delete({ where: { id: existingUser.id } });
    }

    // Remove any old invitations for this email (expired or accepted)
    await prisma.userInvitation.deleteMany({
      where: { email, OR: [{ acceptedAt: { not: null } }, { expiresAt: { lt: new Date() } }] },
    });

    // Check for pending invitation
    const existingInvite = await prisma.userInvitation.findFirst({
      where: { email, acceptedAt: null, expiresAt: { gt: new Date() } },
    });
    if (existingInvite) {
      return NextResponse.json({ error: 'A pending invitation already exists for this email' }, { status: 409 });
    }

    const assignedRole = role || 'recruiter';
    const assignedPerms = permissions || DEFAULT_PERMISSIONS[assignedRole] || [];

    // Create invitation (expires in 7 days)
    const invitation = await prisma.userInvitation.create({
      data: {
        email,
        role: assignedRole,
        permissions: assignedPerms,
        invitedById: user.id,
        expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
      },
    });

    // Send invitation email
    const appUrl = process.env.NEXTAUTH_URL || '';
    const registerUrl = `${appUrl}/register/${invitation.token}`;

    const html = emailTemplate(
      'You\'re Invited to ClearTrack',
      `<p>Hello,</p>
       <p><strong>${user.name}</strong> has invited you to join ClearTrack as a <strong>${assignedRole}</strong>.</p>
       <p>ClearTrack is a security clearance recruiting platform used to manage candidates and track clearance processing.</p>
       <div style="text-align: center; margin: 24px 0;">
         <a href="${registerUrl}" style="display: inline-block; background: #1E2A45; color: #ffffff; padding: 12px 32px; border-radius: 8px; text-decoration: none; font-weight: 600;">Create Your Account</a>
       </div>
       <p style="color: #6B7280; font-size: 13px;">This invitation expires in 7 days. If you did not expect this invitation, you can safely ignore this email.</p>`
    );

    await sendNotificationEmail({
      notificationId: process.env.NOTIF_ID_USER_INVITATION || '',
      recipientEmail: email,
      subject: 'You\'re Invited to ClearTrack',
      body: html,
    });

    await logAuditEvent({
      userId: user.id, userEmail: user.email, userName: user.name,
      action: 'invitation_sent',
      details: JSON.stringify({ invitedEmail: email, role: assignedRole }),
      ipAddress, userAgent,
    });

    return NextResponse.json({ success: true, invitation });
  } catch (error: any) {
    console.error('Invitation error:', error);
    return NextResponse.json({ error: 'Failed to send invitation' }, { status: 500 });
  }
}

// DELETE - Revoke invitation
export async function DELETE(request: Request) {
  const auth = await requireUser();
  if (auth.response) return auth.response;
  const user = auth.user;
  if (!userHasPerm(user, 'manage_users')) return forbidden();

  try {
    const { searchParams } = new URL(request.url);
    const id = searchParams.get('id');
    if (!id) return NextResponse.json({ error: 'ID required' }, { status: 400 });

    await prisma.userInvitation.delete({ where: { id: parseInt(id) } });
    return NextResponse.json({ success: true });
  } catch (error: any) {
    console.error('Delete invitation error:', error);
    return NextResponse.json({ error: 'Failed to delete invitation' }, { status: 500 });
  }
}
