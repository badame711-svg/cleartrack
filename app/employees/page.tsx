'use client';
// Phase 22B B.4: Employees list — thin variant of the candidates list.
// Server does ALL scoping: GET /api/candidates?type=employee (managers get only
// rows where they are candidate_personnel role=manager; recruiters are 403'd).
import React, { useEffect, useRef, useState } from 'react';
import { useSession } from 'next-auth/react';
import { useRouter } from 'next/navigation';
import AppLayout from '@/components/app-layout';
import { Briefcase, Search, Megaphone, ChevronLeft, ChevronRight } from 'lucide-react';
import { formatDate } from '@/lib/format';
import { PageHeader } from '@/components/primitives';
import { usePreviewRole } from '@/components/preview-role-context';

function getUnreadCount(c: any): number {
  return typeof c._unreadMessageCount === 'number' ? c._unreadMessageCount : 0;
}

export default function EmployeesPage() {
  const { data: session, status } = useSession() || {};
  const router = useRouter();
  const role = (session?.user as any)?.role ?? 'recruiter';
  const perms: string[] = (session?.user as any)?.permissions ?? [];

  // Recruiters never see the employees list (client guard; API wall is the real
  // gate). Only act once the session has resolved — while it is still loading the
  // role fallback is 'recruiter', which must not trigger a redirect.
  useEffect(() => {
    if (status === 'authenticated' && role === 'recruiter') router.replace('/candidates');
  }, [status, role, router]);

  // Phase 42: while an admin previews a role, hrefs/labels follow the previewed
  // role's default perms. The API applies the same preview to its RESPONSE
  // (recruiter preview → the recruiter's 403), which is rendered, not bypassed.
  const { effectivePerms, previewRole, previewScope } = usePreviewRole();
  // Phase 42B §3: recruiter preview + "All records" — the server returns the
  // admin's employee rows (a real recruiter is 403'd); say so inline, do not hide it.
  const recruiterLayoutOnly = previewRole === 'recruiter' && previewScope === 'all';
  const canManage = effectivePerms.includes('manage_candidates');
  const [forbidden, setForbidden] = useState(false);

  const [employees, setEmployees] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [pageSize, setPageSize] = useState(25);
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');

  useEffect(() => {
    const t = setTimeout(() => setSearch(searchInput.trim()), 300);
    return () => clearTimeout(t);
  }, [searchInput]);

  useEffect(() => { setPage(1); }, [search]);

  const fetchSeq = useRef(0);
  useEffect(() => {
    if (status !== 'authenticated' || role === 'recruiter') return;
    const seq = ++fetchSeq.current;
    setLoading(true);
    const params = new URLSearchParams();
    params.set('type', 'employee');
    params.set('page', String(page));
    if (search) params.set('search', search);
    params.set('_t', String(Date.now()));
    fetch(`/api/candidates?${params.toString()}`)
      .then((r: any) => { if (seq === fetchSeq.current) setForbidden(r?.status === 403); return r?.json?.(); })
      .then((d: any) => {
        if (seq !== fetchSeq.current) return;
        setEmployees(Array.isArray(d?.candidates) ? d.candidates : []);
        setTotal(typeof d?.total === 'number' ? d.total : 0);
        setPageSize(typeof d?.pageSize === 'number' ? d.pageSize : 25);
      })
      .catch(() => { if (seq === fetchSeq.current) { setEmployees([]); setTotal(0); } })
      .finally(() => { if (seq === fetchSeq.current) setLoading(false); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, search, role, status, previewRole, previewScope]);

  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const rangeStart = (page - 1) * pageSize + 1;
  const rangeEnd = Math.min(page * pageSize, total);

  if (status === 'authenticated' && role === 'recruiter') return null;

  const EmployeeRow = ({ c }: { c: any }) => (
    <tr
      key={c?.id}
      onClick={() => router.push(canManage ? `/candidates/${c?.publicId || c?.id}` : `/candidates/${c?.publicId || c?.id}/view`)}
      className="border-b border-gray-200/70 hover:bg-gray-50/50 cursor-pointer transition-colors"
    >
      <td className="px-3 py-2.5">
        <div className="flex items-center gap-1.5">
          <p className="text-[13.5px] font-semibold whitespace-nowrap text-[#1E2A45]">{c?.firstName} {c?.lastName}</p>
          <span className="px-1.5 py-0.5 rounded-full text-[10px] font-semibold bg-gray-100 border border-gray-200 text-[#1E2A45] flex-shrink-0">Employee</span>
          {Array.isArray(c?.messages) && c.messages.length > 0 && (() => {
            const unread = getUnreadCount(c);
            return unread > 0 ? (
              <div className="flex items-center gap-1 px-1.5 py-0.5 bg-blue-50 rounded-full flex-shrink-0" title={`${unread} unread update${unread !== 1 ? 's' : ''}`}>
                <Megaphone className="w-3 h-3 text-blue-600" />
                <span className="text-[10px] font-bold text-blue-600 tabular-nums">{unread}</span>
              </div>
            ) : null;
          })()}
        </div>
      </td>
      {/* C.3 (24C): Job Title parity — existing internalTitle field, same plain-text
          presentation as the Contract column. */}
      <td className="px-3 py-2.5 text-[13px] text-gray-600">{c?.internalTitle || '—'}</td>
      <td className="px-3 py-2.5 text-[13px] text-gray-600 whitespace-nowrap">{c?.startDate ? formatDate(c.startDate) : '—'}</td>
      <td className="px-3 py-2.5 text-[13px] text-gray-600">{c?.contractName ?? '—'}</td>
      <td className="px-3 py-2.5">
        <div className="flex flex-wrap gap-1">
          {(() => {
            // 22C C.P.2: Manager column — same renderer as the candidates table (parity).
            const managers: { name: string }[] = (c?.personnel as any)?.managers ?? [];
            const names = managers.map(m => m?.name).filter(Boolean);
            const legacyManager = (c as any)?.manager;
            if (names.length === 0 && legacyManager) names.push(legacyManager);
            if (names.length === 0) return <span className="text-xs text-gray-400">—</span>;
            return names.map((name: string, i: number) => (
              <span key={i} className="text-xs bg-indigo-50 text-indigo-700 px-2 py-0.5 rounded-full">{name}</span>
            ));
          })()}
        </div>
      </td>
      <td className="px-3 py-2.5">
        <div className="flex flex-wrap gap-1">
          {(() => {
            // ASSIGNED TO — security personnel on the record (spec B.4).
            const security: { name: string; email?: string }[] = (c?.personnel as any)?.security ?? [];
            const names = security.map(s => s?.name || s?.email).filter(Boolean);
            if (names.length === 0) return <span className="text-xs text-gray-400">—</span>;
            return names.map((name: string, i: number) => (
              <span key={i} className="text-xs bg-violet-50 text-violet-700 px-2 py-0.5 rounded-full">{name}</span>
            ));
          })()}
        </div>
      </td>
      <td className="px-3 py-2.5 text-[13px] text-gray-400 text-right tabular-nums whitespace-nowrap">
        {c?.lastActivityAt ? formatDate(c.lastActivityAt) : (c?.updatedAt ? formatDate(c.updatedAt) : '—')}
      </td>
    </tr>
  );

  return (
    <AppLayout bgColor="#FFFFFF">
      <div className="max-w-6xl mx-auto">
        <PageHeader
          title="Employees"
          subtitle={canManage ? 'Cleared and converted personnel — no longer in the candidate pipeline' : 'Employees you manage'}
        />

        {/* Filter bar — search only; no candidate pipeline chrome (no status chips, no overdue banner) */}
        <div className="flex items-center gap-2 flex-wrap mb-5">
          <div className="relative w-full sm:w-auto sm:flex-none sm:max-w-[260px] sm:min-w-[200px]">
            <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-gray-400" />
            <input
              type="text"
              value={searchInput}
              onChange={(e: any) => setSearchInput(e?.target?.value ?? '')}
              placeholder="Search employees..."
              className="w-full h-8 pl-8 pr-3 border border-gray-200 rounded-lg text-[13px] focus:outline-none focus:ring-2 focus:ring-[#1E2A45]/20"
            />
          </div>
        </div>

        {recruiterLayoutOnly && !loading && !forbidden && (
          <p
            data-testid="employees-recruiter-layout-note"
            className="mb-3 px-3 py-2 border border-gray-200 rounded-lg text-[12px] text-gray-500"
          >
            Layout only: a real recruiter is 403&apos;d on this page. These are your own employee records, shown read-only in recruiter chrome.
          </p>
        )}
        <div className="overflow-x-auto">
          {loading ? (
            <div className="p-8 text-center">
              <div className="animate-pulse space-y-3">
                {[1, 2, 3].map((i: number) => <div key={i} className="h-11 bg-gray-100 rounded" />)}
              </div>
            </div>
          ) : forbidden ? (
            <div className="p-12 text-center" data-testid="employees-forbidden">
              <Briefcase className="w-12 h-12 mx-auto text-gray-300 mb-3" />
              <p className="text-gray-400">Recruiters do not have access to Employees.</p>
              <p className="mt-1 text-[12px] text-gray-400">The server returned 403 for this role.</p>
            </div>
          ) : employees.length === 0 ? (
            <div className="p-12 text-center">
              <Briefcase className="w-12 h-12 mx-auto text-gray-300 mb-3" />
              <p className="text-gray-400">
                {search
                  ? 'No employees match the current search'
                  : canManage
                    ? 'No employees yet — move a candidate to Employees from their detail page, or create one from New Intake.'
                    : 'No employees yet. Employees you manage will appear here.'}
              </p>
            </div>
          ) : (
            <table className="w-full">
              <thead>
                <tr className="border-b border-gray-200/70">
                  {['Name', 'Job Title', 'Start Date', 'Contract', 'Manager', 'Assigned To'].map((label) => (
                    <th key={label} className="text-left px-3 py-2 text-[10.5px] font-semibold text-gray-400 uppercase tracking-wider whitespace-nowrap">{label}</th>
                  ))}
                  <th className="text-right px-3 py-2 text-[10.5px] font-semibold text-gray-400 uppercase tracking-wider whitespace-nowrap">Last activity</th>
                </tr>
              </thead>
              <tbody>
                {employees.map((c: any) => <EmployeeRow key={c?.id} c={c} />)}
              </tbody>
            </table>
          )}
        </div>

        {!loading && total > 0 && (
          <div className="h-10 flex items-center justify-between px-1 border-t border-gray-200/70">
            <p className="text-xs text-gray-400 tabular-nums">{rangeStart}–{rangeEnd} of {total}</p>
            <div className="flex items-center gap-2">
              <button
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                disabled={page <= 1}
                className="flex items-center gap-1 h-7 px-2.5 rounded-lg text-xs font-medium border border-gray-200 text-gray-600 hover:bg-gray-50 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
              >
                <ChevronLeft className="w-3.5 h-3.5" /> Prev
              </button>
              <button
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                disabled={page >= totalPages}
                className="flex items-center gap-1 h-7 px-2.5 rounded-lg text-xs font-medium border border-gray-200 text-gray-600 hover:bg-gray-50 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
              >
                Next <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}
      </div>
    </AppLayout>
  );
}
