import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth-options';
import { NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { getUserPermissions } from '@/lib/permissions';

export type AuthUser = {
  id: number;
  email: string;
  name: string;
  role: string;
  permissions: string[];
  mustChangePassword: boolean;
};

// Returns:
//   AuthUser    - valid, active user (fields refreshed from a live DB read)
//   null        - no session, or the user no longer exists in the DB (callers return 401)
//   'inactive'  - user exists but isActive=false (callers must return 403 immediately
//                 so deactivation kills live sessions)
export async function getAuthUser(): Promise<AuthUser | null | 'inactive'> {
  const session = await getServerSession(authOptions);
  if (!session?.user) return null;

  const id = parseInt((session.user as any)?.id ?? '0');
  if (!id) return null;

  // Live DB read on every request: deactivated/deleted users are cut off
  // immediately, regardless of what their JWT still claims.
  const dbUser = await prisma.user.findUnique({
    where: { id },
    select: { id: true, email: true, name: true, role: true, isActive: true, permissions: true, mustChangePassword: true },
  });
  if (!dbUser) return null;
  if (!dbUser.isActive) return 'inactive';

  return {
    id: dbUser.id,
    email: dbUser.email,
    name: dbUser.name,
    role: dbUser.role,
    permissions: getUserPermissions(dbUser.role, (dbUser.permissions as string[]) || []),
    mustChangePassword: dbUser.mustChangePassword,
  };
}

// Admin users have all security privileges
export function isSecurityOrAdmin(role: string): boolean {
  return role === 'security' || role === 'admin';
}

export function userHasPerm(user: { permissions: string[] } | null, permission: string): boolean {
  return user?.permissions?.includes(permission) ?? false;
}

export function unauthorized() {
  return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
}

export function forbidden() {
  return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
}
