'use client';
import React from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useSession, signOut } from 'next-auth/react';
import {
  LayoutDashboard, UserPlus, Users, LogOut, ClipboardList, BarChart3, Share2,
  Settings, FileText, Eye, Bell, Briefcase,
  Database,
} from 'lucide-react';
import { usePreviewRole } from '@/components/preview-role-context';
import { previewRoleLabel, type PreviewRole } from '@/lib/preview-role';

// Phase 42 §2: three-position preview control — admin-only, presentation only.
// Hairline segmented control; the sidebar is itself navy, so the active
// segment is the readable inversion (white fill, navy text). No per-role colour.
function PreviewToggle() {
  const { canPreview, previewRole, setPreviewRole } = usePreviewRole();
  if (!canPreview) return null;
  const positions: { key: PreviewRole | null; label: string }[] = [
    { key: 'recruiter', label: 'Recruiter' },
    { key: null, label: 'Admin' },
    { key: 'manager', label: 'Manager' },
  ];
  return (
    <div className="mb-2 px-1">
      <p className="px-3 pb-1 text-[10px] font-semibold uppercase tracking-[0.05em] text-white/40">Preview as</p>
      <div role="radiogroup" aria-label="Preview as role" className="grid grid-cols-3 rounded-md border border-white/20 p-0.5">
        {positions.map((p) => {
          const active = previewRole === p.key;
          return (
            <button
              key={p.label}
              type="button"
              role="radio"
              aria-checked={active}
              onClick={() => { if (!active) setPreviewRole(p.key); }}
              className={`h-6 rounded-[4px] text-[11px] font-medium transition-colors ${
                active ? 'bg-white text-[#1E2A45]' : 'text-white/60 hover:text-white'
              }`}
            >
              {p.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}

// Phase 5C §1: nav content extracted so the SAME permission-gated links render
// in the fixed desktop sidebar AND the mobile off-canvas drawer.
// TASTE (09-11): optional override for the active nav item. /candidates/[id]
// serves both person types, so the page passes the href matching the record's
// personType ('/employees' for employees) instead of relying on the URL prefix.
// Presentation only — link visibility/permissions untouched.
export function SidebarContent({ onNavigate, activeNav }: { onNavigate?: () => void; activeNav?: string }) {
  const pathname = usePathname();
  const { data: session } = useSession() || {};
  // Phase 42 §3: nav renders for the EFFECTIVE role/perms (previewed role's
  // defaults while previewing; the real session otherwise). Session untouched.
  const { effectiveRole: role, effectivePerms: perms, previewRole, realRole } = usePreviewRole();
  const userName = session?.user?.name ?? 'User';

  const has = (p: string) => perms.includes(p);

  // Build links dynamically based on permissions
  const allLinks: { href: string; label: string; icon: any; show: boolean }[] = [
    { href: '/dashboard', label: 'Dashboard', icon: LayoutDashboard, show: has('view_analytics') },
    { href: '/candidates/new', label: 'New Intake', icon: UserPlus, show: has('manage_candidates') },
    { href: '/candidates', label: (role === 'recruiter' && !has('view_all_candidates')) ? 'My Candidates' : 'Candidates', icon: (role === 'recruiter' && !has('view_all_candidates')) ? ClipboardList : Users, show: has('manage_candidates') || has('view_all_candidates') },
    // Phase 22B B.3: Employees list — admin/security (manage_candidates) + manager (view_manager_view); recruiters never see it.
    { href: '/employees', label: 'Employees', icon: Briefcase, show: has('manage_candidates') || has('view_manager_view') },
    { href: '/share', label: has('view_manager_view') ? 'Manager View' : 'Recruiter View', icon: Share2, show: has('view_recruiter_view') || has('view_manager_view') },
    { href: '/manager-view', label: 'Manager View', icon: Eye, show: has('view_recruiter_view') && has('manage_users') && !has('view_manager_view') },
    { href: '/analytics', label: 'Analytics', icon: BarChart3, show: has('view_analytics') },
    { href: '/admin', label: 'User Management', icon: Settings, show: has('manage_users') },
    { href: '/admin/audit-log', label: 'Audit Log', icon: FileText, show: has('view_audit_log') },
    // Phase 75: admin-only demo dataset instrument (server re-checks role on every call).
    { href: '/admin/demo-data', label: 'Demo Data', icon: Database, show: realRole === 'admin' && !previewRole },
  ];

  const links = allLinks.filter(l => l.show);

  return (
    <div className="flex h-full flex-col justify-between">
      <div>
        <div className="px-6 py-6 flex items-center gap-3">
          <img src="/cleartrack-logo-white.png" alt="ClearTrack logo" className="w-9 h-9 object-contain" />
          <span className="text-white font-heading text-xl font-bold tracking-tight">ClearTrack</span>
        </div>
        <nav className="mt-4 px-3 space-y-1">
          {links.map((link: any) => {
            const isActive = activeNav
              ? link.href === activeNav
              : pathname === link.href || (link.href !== '/dashboard' && link.href !== '/candidates/new' && pathname?.startsWith(link.href));
            return (
              <Link
                key={link.href}
                href={link.href}
                onClick={onNavigate}
                className={`flex items-center gap-3 px-4 py-2.5 rounded-lg text-sm font-medium transition-all ${
                  isActive
                    ? 'bg-white/15 text-white'
                    : 'text-white/60 hover:bg-white/8 hover:text-white'
                }`}
              >
                <link.icon className="w-4.5 h-4.5" />
                {link.label}
              </Link>
            );
          })}
        </nav>
      </div>
      <div className="px-3 pb-6">
        <PreviewToggle />
        <div className="px-4 py-3 rounded-lg bg-white/8">
          {/* Real identity always — never a fabricated one. */}
          <p className="text-white text-sm font-medium truncate">{userName}</p>
          <p className="text-white/50 text-xs capitalize">{realRole}</p>
          {previewRole && (
            <p className="mt-0.5 text-[11px] text-white/40">Previewing as {previewRoleLabel(previewRole)}</p>
          )}
        </div>
        <Link
          href="/settings/notifications"
          onClick={onNavigate}
          className={`mt-2 flex items-center gap-3 w-full px-4 py-2.5 rounded-lg text-sm transition-all ${
            pathname?.startsWith('/settings/notifications')
              ? 'bg-white/15 text-white'
              : 'text-white/60 hover:bg-white/8 hover:text-white'
          }`}
        >
          <Bell className="w-4.5 h-4.5" />
          Notifications
        </Link>
        <button
          onClick={() => signOut({ callbackUrl: '/login' })}
          className="mt-2 flex items-center gap-3 w-full px-4 py-2.5 rounded-lg text-white/60 hover:bg-white/8 hover:text-white text-sm transition-all"
        >
          <LogOut className="w-4.5 h-4.5" />
          Sign Out
        </button>
      </div>
    </div>
  );
}

// Desktop (≥1024px) fixed sidebar — unchanged appearance, now hidden below lg.
export default function AppSidebar({ activeNav }: { activeNav?: string } = {}) {
  return (
    <aside className="hidden lg:flex fixed left-0 top-0 h-full w-[240px] flex-col z-50" style={{ background: '#1E2A45' }}>
      <SidebarContent activeNav={activeNav} />
    </aside>
  );
}
