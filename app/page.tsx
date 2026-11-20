import { redirect } from 'next/navigation';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth-options';
import { getPreviewRole } from '@/lib/preview-role-server';

export default async function Home() {
  const session = await getServerSession(authOptions);
  if (session) {
    const perms: string[] = (session.user as any)?.permissions ?? [];
    // Phase 42: an admin previewing recruiter/manager lands where that role lands.
    if (getPreviewRole((session.user as any)?.role)) redirect('/share');
    // Recruiters/Managers with only Recruiter/Manager View go straight to /share
    if (!perms.includes('view_analytics') && (perms.includes('view_recruiter_view') || perms.includes('view_manager_view'))) {
      redirect('/share');
    }
    redirect('/dashboard');
  } else {
    redirect('/login');
  }
}
