export const dynamic = 'force-dynamic';
import { NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { requireUser } from '@/lib/access';

export async function GET() {
  const auth = await requireUser();
  if (auth.response) return auth.response;
  const user = auth.user;

  try {
    const securityUsers = await prisma.user.findMany({
      // Assignable pick-list: active accounts only (no name-based exclusions)
      where: { role: { in: ['security', 'admin'] }, isActive: true },
      select: { id: true, name: true, email: true },
      orderBy: { name: 'asc' },
    });
    return NextResponse.json(securityUsers ?? []);
  } catch (error: any) {
    console.error('Get security users error:', error);
    return NextResponse.json({ error: 'Failed to fetch security users' }, { status: 500 });
  }
}
