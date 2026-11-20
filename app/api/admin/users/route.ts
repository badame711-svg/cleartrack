export const dynamic = 'force-dynamic';
import { NextResponse } from 'next/server';
import bcrypt from 'bcryptjs';
import { prisma } from '@/lib/db';
import { requireUser } from '@/lib/access';
import { forbidden, userHasPerm } from '@/lib/auth-guard';
import { Prisma } from '@prisma/client';
import { DEFAULT_PERMISSIONS, getUserPermissions } from '@/lib/permissions';
import { logAuditEvent, getRequestMeta } from '@/lib/audit-log';
import { sendNotificationEmail, emailTemplate } from '@/lib/send-email';

// Phase 43 §1: thrown inside the PATCH transaction to abort the write.
class LastAdminError extends Error {
  constructor() { super('last_admin'); this.name = 'LastAdminError'; }
}

function generateTempPassword(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
  let pass = '';
  for (let i = 0; i < 12; i++) {
    pass += chars[Math.floor(Math.random() * chars.length)];
  }
  return pass;
}

// GET - List all users
export async function GET() {
  const auth = await requireUser();
  if (auth.response) return auth.response;
  const user = auth.user;
  if (!userHasPerm(user, 'manage_users')) return forbidden();

  // No filters here: the admin user list must show EVERY account in the
  // system. (A previous hard-coded `name != 'System Test'` filter hid the
  // seeded test account from admins — that was a visibility bug.)
  const users = await prisma.user.findMany({
    select: {
      id: true,
      name: true,
      email: true,
      username: true,
      role: true,
      isActive: true,
      permissions: true,
      lastTwoFaAt: true,
      lastLoginAt: true,
      mustChangePassword: true,
      createdAt: true,
      _count: {
        select: {
          auditLogs: true,
        },
      },
    },
    orderBy: { createdAt: 'desc' },
  });

  // Phase 1B: lastLoginAt is a real column stamped at sign-in (backfilled
  // once from audit rows) — no more per-request audit-log scan.
  const usersWithActivity = users.map(u => ({
    ...u,
    activityCount: u._count.auditLogs,
  }));

  return NextResponse.json({ users: usersWithActivity });
}

// PATCH - Update user role/permissions/status
export async function PATCH(request: Request) {
  const auth = await requireUser();
  if (auth.response) return auth.response;
  const user = auth.user;
  if (!userHasPerm(user, 'manage_users')) return forbidden();

  const { ipAddress, userAgent } = getRequestMeta(request);

  try {
    const body = await request.json();
    const { userId, role, permissions, isActive, action: bodyAction } = body || {};

    if (!userId) {
      return NextResponse.json({ error: 'User ID required' }, { status: 400 });
    }

    const targetUser = await prisma.user.findUnique({ where: { id: userId } });
    if (!targetUser) {
      return NextResponse.json({ error: 'User not found' }, { status: 404 });
    }

    // Handle password reset
    if (bodyAction === 'reset_password') {
      const tempPassword = generateTempPassword();
      const passwordHash = await bcrypt.hash(tempPassword, 10);
      await prisma.user.update({
        where: { id: userId },
        // Force a password change at next sign-in: the temp password is
        // transmitted by email, so it must not become a permanent credential.
        data: { passwordHash, mustChangePassword: true },
      });

      // Send password reset email
      const appUrl = process.env.NEXTAUTH_URL || '';
      const loginUrl = appUrl ? `${appUrl}/login` : '';
      try {
        await sendNotificationEmail({
          notificationId: process.env.NOTIF_ID_PASSWORD_RESET || '',
          recipientEmail: targetUser.email,
          subject: 'ClearTrack - Your Password Has Been Reset',
          body: emailTemplate('Password Reset', `
            <p>Hello <strong>${targetUser.name}</strong>,</p>
            <p>Your password has been reset by an administrator. Please use the following temporary password to log in:</p>
            <div style="background: #F4F2EE; padding: 16px; border-radius: 8px; margin: 16px 0; text-align: center;">
              <p style="margin: 0 0 4px; font-size: 12px; color: #6B7280;">Temporary Password</p>
              <p style="margin: 0; font-size: 20px; font-weight: 700; color: #1E2A45; letter-spacing: 1px;">${tempPassword}</p>
            </div>
            <p>Your username is: <strong>${targetUser.username || targetUser.email}</strong></p>
            ${loginUrl ? `<p><a href="${loginUrl}" style="color: #1E2A45; text-decoration: underline;">Click here to log in</a></p>` : ''}
            <p style="color: #DC2626; font-size: 13px;">⚠️ Please change your password after logging in.</p>
          `),
        });
      } catch (e) {
        console.error('Failed to send password reset email:', e);
      }

      await logAuditEvent({
        userId: user.id, userEmail: user.email, userName: user.name,
        action: 'password_reset',
        details: JSON.stringify({ targetUserId: userId, targetEmail: targetUser.email }),
        ipAddress, userAgent,
      });

      return NextResponse.json({ success: true, message: 'Password reset and emailed to user' });
    }

    // Prevent self-demotion from admin (retained per Phase 43 §2; the
    // last-admin guard below subsumes it but both are kept).
    if (userId === user.id && role && role !== 'admin') {
      return NextResponse.json({ error: 'Cannot change your own admin role' }, { status: 400 });
    }

    // Phase 43 A-3 ruling: no admin may deactivate their own account, last
    // holder or not. Self-departure is another admin's action.
    if (userId === user.id && isActive === false) {
      return NextResponse.json({ error: 'Cannot deactivate your own account. Another administrator must do this.' }, { status: 400 });
    }

    const updateData: any = {};
    const changes: string[] = [];

    if (role !== undefined && role !== targetUser.role) {
      updateData.role = role;
      changes.push(`role: ${targetUser.role} → ${role}`);
    }
    if (permissions !== undefined) {
      if (!Array.isArray(permissions) || permissions.some((p: unknown) => typeof p !== 'string')) {
        return NextResponse.json({ error: 'permissions must be an array of strings' }, { status: 400 });
      }
      updateData.permissions = permissions;
      changes.push('permissions updated');
    }
    if (isActive !== undefined && isActive !== targetUser.isActive) {
      updateData.isActive = isActive;
      changes.push(isActive ? 'account activated' : 'account deactivated');
    }

    if (Object.keys(updateData).length === 0) {
      return NextResponse.json({ error: 'No changes provided' }, { status: 400 });
    }

    // Phase 43 §1 — LAST-ADMIN PROTECTION (server-authoritative, self or other).
    // "Administrative capability" = is_active AND EFFECTIVE permissions ∋
    // 'manage_users', where effective = stored array if non-empty, else the
    // role defaults (mirrors getUserPermissions / the session + requireUser path).
    // The write may not remove the last such user by any of: stripping
    // manage_users, changing role away from admin, or deactivating.
    // Race safety: the capability set is read with SELECT ... FOR UPDATE inside
    // the same transaction as the write, so concurrent PATCHes serialize on
    // those rows and the second re-evaluates against the first's commit.
    const holdsCapability = (role: string, perms: unknown, active: boolean) =>
      active && getUserPermissions(role, (perms as string[]) || []).includes('manage_users');
    const targetHoldsNow = holdsCapability(targetUser.role, targetUser.permissions, targetUser.isActive);
    const targetHoldsAfter = holdsCapability(
      updateData.role ?? targetUser.role,
      updateData.permissions ?? targetUser.permissions,
      updateData.isActive ?? targetUser.isActive,
    );
    const wouldRemoveCapability = targetHoldsNow && !targetHoldsAfter;
    const rolesWithDefaultManageUsers = Object.keys(DEFAULT_PERMISSIONS)
      .filter((r) => DEFAULT_PERMISSIONS[r].includes('manage_users'));

    let updated;
    try {
      updated = await prisma.$transaction(async (tx) => {
        if (wouldRemoveCapability) {
          const holders = await tx.$queryRaw<{ id: number }[]>`
            SELECT id FROM users
            WHERE is_active = true AND (
              permissions @> '["manage_users"]'::jsonb
              OR (jsonb_array_length(COALESCE(permissions, '[]'::jsonb)) = 0
                  AND role::text IN (${Prisma.join(rolesWithDefaultManageUsers)}))
            )
            FOR UPDATE`;
          const targetHolds = holders.some((h) => h.id === userId);
          if (targetHolds && holders.length <= 1) {
            throw new LastAdminError();
          }
        }
        return tx.user.update({
          where: { id: userId },
          data: updateData,
          select: { id: true, name: true, email: true, username: true, role: true, isActive: true, permissions: true },
        });
      });
    } catch (e) {
      if (e instanceof LastAdminError) {
        await logAuditEvent({
          userId: user.id, userEmail: user.email, userName: user.name,
          action: 'last_admin_guard_rejected',
          details: JSON.stringify({ targetUserId: userId, targetEmail: targetUser.email, changes }),
          ipAddress, userAgent,
        });
        return NextResponse.json(
          { error: 'Rejected: this is the last active user with Manage Users. Grant Manage Users to another active user first.' },
          { status: 409 },
        );
      }
      throw e;
    }

    // Log the appropriate audit event
    if (updateData.role !== undefined) {
      await logAuditEvent({
        userId: user.id, userEmail: user.email, userName: user.name,
        action: 'role_changed',
        details: JSON.stringify({ targetUserId: userId, targetEmail: targetUser.email, changes }),
        ipAddress, userAgent,
      });
    }
    if (updateData.permissions !== undefined) {
      await logAuditEvent({
        userId: user.id, userEmail: user.email, userName: user.name,
        action: 'permission_changed',
        details: JSON.stringify({ targetUserId: userId, targetEmail: targetUser.email, permissions }),
        ipAddress, userAgent,
      });
    }
    if (updateData.isActive !== undefined) {
      await logAuditEvent({
        userId: user.id, userEmail: user.email, userName: user.name,
        action: isActive ? 'user_activated' : 'user_deactivated',
        details: JSON.stringify({ targetUserId: userId, targetEmail: targetUser.email }),
        ipAddress, userAgent,
      });

    }

    return NextResponse.json({ success: true, user: updated });
  } catch (error: any) {
    console.error('User update error:', error);
    return NextResponse.json({ error: 'Failed to update user' }, { status: 500 });
  }
}

// Phase 4B §7.7: the DELETE method (hard user delete) has been removed.
// Hard-deleting a user destroyed audit attribution and candidate ownership
// history. Deactivation (PATCH { isActive: false }) is the supported way to
// retire an account — it blocks sign-in while preserving all history.
// Requests to DELETE now receive the framework's 405 Method Not Allowed.
