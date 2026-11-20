'use client';
import React from 'react';
import { useSession } from 'next-auth/react';
import { usePathname, useRouter } from 'next/navigation';
import { Menu, X } from 'lucide-react';
import AppSidebar, { SidebarContent } from './app-sidebar';
import { usePreviewRole } from './preview-role-context';
import { previewRoleLabel, previewScopeLabel, type PreviewScope } from '@/lib/preview-role';

// Phase 42 §6: honesty band. Rendered on every page while a role preview is
// active. Muted, hairline, no shadow; the exit control lives on the band.
// Phase 42B §1/§4: carries the two-position data-scope control and the
// count-bearing copy (N = the records the previewed role would ACTUALLY
// receive, computed server-side from the enforced scoping — recruiter:
// candidates; manager: candidates + employees).
type PreviewCounts = { enforced: { candidates: number; employees: number }; all: { candidates: number; employees: number } };

function PreviewBand() {
  const { previewRole, previewScope, setPreviewRole, setPreviewScope } = usePreviewRole();
  const [counts, setCounts] = React.useState<PreviewCounts | null>(null);

  React.useEffect(() => {
    if (!previewRole) { setCounts(null); return; }
    let cancelled = false;
    fetch('/api/preview/counts')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (!cancelled) setCounts(d && d.enforced ? d : null); })
      .catch(() => { if (!cancelled) setCounts(null); });
    return () => { cancelled = true; };
  }, [previewRole, previewScope]);

  if (!previewRole) return null;
  const roleLabel = previewRoleLabel(previewRole);
  const roleLower = roleLabel.toLowerCase();
  const realN = counts
    ? counts.enforced.candidates + (previewRole === 'manager' ? counts.enforced.employees : 0)
    : null;
  const nText = realN === null ? '…' : String(realN);
  const scope: PreviewScope = previewScope ?? 'all';

  const segment = (value: PreviewScope) => {
    const active = scope === value;
    return (
      <button
        key={value}
        type="button"
        role="radio"
        aria-checked={active}
        data-testid={`preview-scope-${value}`}
        onClick={() => { if (!active) setPreviewScope(value); }}
        className={`px-2.5 py-0.5 text-[11px] font-medium leading-5 transition-colors ${
          active ? 'bg-[#1E2A45] text-white' : 'bg-white text-[#1E2A45] hover:bg-slate-50'
        }`}
      >
        {previewScopeLabel(value)}
      </button>
    );
  };

  return (
    <div
      role="status"
      data-testid="preview-band"
      className="mt-12 lg:mt-0 lg:ml-[240px] border-b border-slate-200 bg-white px-4 sm:px-6 lg:px-8 py-2 text-[12px] text-slate-600"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span>
          {scope === 'their' ? (
            <>
              <span className="font-medium text-slate-800">Previewing as {roleLabel}</span>
              {' — their data ('}<span className="tabular-nums">{nText}</span>{' records)'}
            </>
          ) : (
            <>
              <span className="font-medium text-slate-800">Previewing as {roleLabel}</span>
              {' — layout only, showing all records. A real '}{roleLower}{' would see '}
              <span className="tabular-nums">{nText}</span>{'.'}
            </>
          )}
          {' — '}
          <button
            type="button"
            onClick={() => setPreviewRole(null)}
            className="font-medium text-[#1E2A45] underline underline-offset-2 hover:text-slate-900"
          >
            exit preview
          </button>
        </span>
        <span
          role="radiogroup"
          aria-label="Preview data scope"
          data-testid="preview-scope"
          className="inline-flex overflow-hidden rounded border border-[#1E2A45] divide-x divide-[#1E2A45]"
        >
          {segment('their')}
          {segment('all')}
        </span>
        <span className="text-slate-400">
          Not emulated: per-user permission overrides (role defaults shown) · audit attribution (views recorded as you)
        </span>
      </div>
    </div>
  );
}

export default function AppLayout({ children, bgColor = '#F4F2EE', activeNav }: { children: React.ReactNode; bgColor?: string; activeNav?: string }) {
  const { data: session, status } = useSession() || {};
  const router = useRouter();
  const pathname = usePathname();
  const [drawerOpen, setDrawerOpen] = React.useState(false);
  const userName = session?.user?.name ?? 'User';

  React.useEffect(() => {
    if (status === 'unauthenticated') {
      router.replace('/login');
    }
  }, [status, router]);

  // Phase 1B: users flagged mustChangePassword are routed to the forced
  // password-change screen (all other APIs reject them with 403 anyway).
  React.useEffect(() => {
    if (status !== 'authenticated') return;
    let cancelled = false;
    fetch('/api/account/password')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!cancelled && d?.mustChangePassword) router.replace('/account/password');
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [status, router]);

  // Phase 5C §1: drawer closes on route change, Escape, and backdrop click;
  // body scroll locks while it is open.
  React.useEffect(() => { setDrawerOpen(false); }, [pathname]);
  React.useEffect(() => {
    if (!drawerOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setDrawerOpen(false); };
    document.addEventListener('keydown', onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = prev;
    };
  }, [drawerOpen]);

  if (status === 'loading') {
    return (
      <div className="min-h-screen flex items-center justify-center" style={{ background: '#F4F2EE' }}>
        <div className="animate-pulse flex items-center gap-3">
          <div className="w-8 h-8 bg-[#1E2A45] rounded-lg" />
          <span className="text-lg font-heading font-semibold text-[#1E2A45]">ClearTrack</span>
        </div>
      </div>
    );
  }

  if (!session) return null;

  return (
    <div className="min-h-screen" style={{ background: bgColor }}>
      {/* Desktop fixed sidebar (≥1024px only) */}
      <AppSidebar activeNav={activeNav} />

      {/* Mobile top bar (<1024px): menu · wordmark · user */}
      <header className="lg:hidden fixed top-0 left-0 right-0 h-12 z-40 flex items-center gap-3 px-3" style={{ background: '#1E2A45' }}>
        <button
          type="button"
          aria-label="Open menu"
          onClick={() => setDrawerOpen(true)}
          className="p-2 -ml-1 rounded-lg text-white/80 hover:text-white hover:bg-white/10 transition-colors"
        >
          <Menu className="w-5 h-5" />
        </button>
        <div className="flex items-center gap-2 min-w-0">
          <img src="/cleartrack-logo-white.png" alt="ClearTrack logo" className="w-6 h-6 object-contain" />
          <span className="text-white font-heading text-base font-bold tracking-tight">ClearTrack</span>
        </div>
        <span className="ml-auto text-white/60 text-xs truncate max-w-[40%]">{userName}</span>
      </header>

      {/* Mobile off-canvas drawer */}
      {drawerOpen && (
        <div className="lg:hidden fixed inset-0 z-50">
          <div
            className="absolute inset-0 bg-black/40"
            aria-hidden="true"
            onClick={() => setDrawerOpen(false)}
          />
          <aside
            role="dialog"
            aria-label="Navigation"
            className="absolute left-0 top-0 h-full w-[260px] max-w-[80vw] flex flex-col shadow-2xl"
            style={{ background: '#1E2A45' }}
          >
            <button
              type="button"
              aria-label="Close menu"
              onClick={() => setDrawerOpen(false)}
              className="absolute top-4 right-3 p-1.5 rounded-lg text-white/70 hover:text-white hover:bg-white/10 transition-colors"
            >
              <X className="w-4.5 h-4.5" />
            </button>
            <div className="flex-1 overflow-y-auto">
              <SidebarContent onNavigate={() => setDrawerOpen(false)} activeNav={activeNav} />
            </div>
          </aside>
        </div>
      )}

      {/* overflow-x-clip (not hidden): prevents horizontal overflow without creating a
          scroll container, so position:sticky inside pages keeps working. */}
      <PreviewBand />
      <main className="lg:ml-[240px] p-4 sm:p-6 lg:p-8 pt-16 sm:pt-16 lg:pt-8 overflow-x-clip">
        {children}
      </main>
    </div>
  );
}
