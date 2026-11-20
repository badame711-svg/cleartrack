'use client';
import React, { useEffect, useRef, useState } from 'react';
import { useSession } from 'next-auth/react';
import { useRouter } from 'next/navigation';
import AppLayout from '@/components/app-layout';
import { Users, Search, Clock, RotateCcw, Megaphone, Trash2, Archive, ChevronLeft, ChevronRight } from 'lucide-react';
import { toast } from 'sonner';
import { formatDate } from '@/lib/format';
import { PageHeader, FilterChip, PrimaryButton } from '@/components/primitives';
import { securityDocsTimerInfo, govDocsTimerInfo } from '@/lib/overdue';
import { usePreviewRole } from '@/components/preview-role-context';

// Server-side unread count helper — uses _unreadMessageCount from API
function getUnreadCount(c: any): number {
  return typeof c._unreadMessageCount === 'number' ? c._unreadMessageCount : 0;
}

// Overdue security docs helper — matches logic in candidate-status-view
const NO_DUE_DATE_DOCS = ['Initial Security Training'];
function getOverdueCount(c: any): number {
  if (c?.status === 'cleared') return 0;
  let count = 0;
  const docs = c?.securityDocs;
  if (Array.isArray(docs)) {
    const today = new Date(); today.setHours(0, 0, 0, 0);
    for (const d of docs) {
      if (!d.dueDate) continue;
      if (NO_DUE_DATE_DOCS.includes(d.name)) continue;
      const dueDate = new Date(d.dueDate + 'T00:00:00');
      if (dueDate >= today) continue;
      if (!d.receivedDate) {
        if (d.name === 'Form 4311' && d.status === '4311 approved') continue;
        count++;
      }
    }
  }
  return count;
}

// Phase 28.4: derived-status display retired — no status column, no status
// chips. The resolver stays dormant in lib/candidate-status.ts; "Mark cleared"
// and its audit trail are unaffected.

export default function CandidatesPage() {
  const { data: session } = useSession() || {};
  const router = useRouter();
  // Phase 42: effective role/perms = previewed role defaults while an admin
  // previews; real session values otherwise. Presentation + hrefs only.
  const { effectiveRole: role, effectivePerms: perms, previewRole, previewScope } = usePreviewRole();

  // Managers should only use Manager View (/share)
  useEffect(() => {
    if (role === 'manager') router.replace('/share');
  }, [role, router]);

  const [candidates, setCandidates] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [pageSize, setPageSize] = useState(25);
  const [statusFilter, setStatusFilter] = useState<string>('all'); // 'all' | status | 'archived' | 'deleted'
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState(''); // debounced value actually sent to the server

  // §7.2c: search debounced 300ms
  useEffect(() => {
    const t = setTimeout(() => setSearch(searchInput.trim()), 300);
    return () => clearTimeout(t);
  }, [searchInput]);

  // Reset to first page when the filter or search changes
  useEffect(() => { setPage(1); }, [statusFilter, search]);

  // §7.2: server-side pagination — rows arrive ordered by last activity and are
  // NEVER re-sorted client-side, so row order stays stable for the session.
  const fetchSeq = useRef(0);
  const loadCandidates = (opts?: { silent?: boolean }) => {
    const seq = ++fetchSeq.current;
    if (!opts?.silent) setLoading(true);
    const params = new URLSearchParams();
    params.set('page', String(page));
    if (statusFilter === 'archived') {
      params.set('filter', 'archived');
    } else if (statusFilter !== 'all' && statusFilter !== 'deleted') {
      params.set('status', statusFilter);
    }
    if (search) params.set('search', search);
    params.set('_t', String(Date.now()));
    fetch(`/api/candidates?${params.toString()}`)
      .then((r: any) => r?.json?.())
      .then((d: any) => {
        if (seq !== fetchSeq.current) return; // stale response
        setCandidates(Array.isArray(d?.candidates) ? d.candidates : []);
        setTotal(typeof d?.total === 'number' ? d.total : 0);
        setPageSize(typeof d?.pageSize === 'number' ? d.pageSize : 25);
      })
      .catch(() => { if (seq === fetchSeq.current) { setCandidates([]); setTotal(0); } })
      .finally(() => { if (seq === fetchSeq.current) setLoading(false); });
  };
  useEffect(() => {
    if (statusFilter === 'deleted') { setLoading(false); return; }
    loadCandidates();
    // Phase 42B: refetch when the preview data scope flips (server re-scopes).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, statusFilter, search, previewRole, previewScope]);

  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const rangeStart = (page - 1) * pageSize + 1;
  const rangeEnd = Math.min(page * pageSize, total);

  // ===== Unarchive (admin/security, Archived chip active) =====
  const [unarchiving, setUnarchiving] = useState<number | null>(null);
  const handleUnarchive = async (c: any) => {
    if (unarchiving) return;
    setUnarchiving(c.id);
    try {
      const res = await fetch(`/api/candidates/${c.publicId || c.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ archived: false }),
      });
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        throw new Error(d?.error || 'Failed to unarchive');
      }
      toast.success(`${c.firstName} ${c.lastName} unarchived`);
      loadCandidates({ silent: true });
    } catch (err: any) {
      toast.error(err?.message || 'Failed to unarchive candidate');
    } finally {
      setUnarchiving(null);
    }
  };

  // ===== Admin-only: deleted records (soft-deleted, restorable for 90 days) =====
  const [deletedCandidates, setDeletedCandidates] = useState<any[]>([]);
  const [deletedLoaded, setDeletedLoaded] = useState(false);
  const [restoringDeleted, setRestoringDeleted] = useState<number | null>(null);

  const fetchDeleted = () => {
    fetch(`/api/candidates?filter=deleted&_t=${Date.now()}`)
      .then((r: any) => r?.json?.())
      .then((d: any) => setDeletedCandidates(Array.isArray(d) ? d : []))
      .catch(() => setDeletedCandidates([]))
      .finally(() => setDeletedLoaded(true));
  };

  useEffect(() => {
    if (role === 'admin') fetchDeleted();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [role]);

  const handleRestoreDeleted = async (c: any) => {
    if (restoringDeleted) return;
    setRestoringDeleted(c.id);
    try {
      const res = await fetch(`/api/candidates/${c.publicId || c.id}/restore`, { method: 'POST' });
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        throw new Error(d?.error || 'Could not restore this record. Refresh the page and try again.');
      }
      toast.success(`${c.firstName} ${c.lastName} restored`);
      setDeletedCandidates(prev => prev.filter((x: any) => x.id !== c.id));
      loadCandidates({ silent: true });
    } catch (err: any) {
      toast.error(err?.message || 'Could not restore this record.');
    } finally {
      setRestoringDeleted(null);
    }
  };

  // Security Documents Not Received — sent >= 3 days ago, not yet received
  // (computed from the current page's rows)
  // Phase 7 (R5): consumes the ONE shared overdue rule (lib/overdue.ts).
  // Phase 11 item 6: cleared/archived/deleted suppression moved INTO the
  // shared rule (was a local status/archivedAt check hardcoded here).
  const getDocsNotReceivedDays = (c: any): number | null => {
    const info = securityDocsTimerInfo(c, Array.isArray(c?.clearanceMilestones) ? c.clearanceMilestones : []);
    return info.overdue ? (info.daysSinceSent ?? 0) : null;
  };
  // Phase 74 §1.3: the independent Gov onboarding docs 5-day rule, same shape.
  const getGovDocsNotReceivedDays = (c: any): number | null => {
    const info = govDocsTimerInfo(c, Array.isArray(c?.clearanceMilestones) ? c.clearanceMilestones : []);
    return info.overdue ? (info.daysSinceSent ?? 0) : null;
  };
  const totalDocsNotReceived = candidates.filter((c: any) => getDocsNotReceivedDays(c) !== null || getGovDocsNotReceivedDays(c) !== null).length;

  const canManage = perms.includes('manage_candidates');
  const isArchivedView = statusFilter === 'archived';
  const isDeletedView = statusFilter === 'deleted';
  const showArchivedChip = role === 'admin' || role === 'security';
  const showDeletedChip = role === 'admin';

  // Candidate row renderer — dense variant (§5C.3b): 13px cells, ~44px rows
  const CandidateRow = ({ c }: { c: any }) => {
    const docsNotReceivedDays = getDocsNotReceivedDays(c);
    const govDocsNotReceivedDays = getGovDocsNotReceivedDays(c);
    const anyDocsNotReceived = docsNotReceivedDays !== null || govDocsNotReceivedDays !== null;
    return (
      <tr
        key={c?.id}
        onClick={() => router.push(previewRole ? `/candidates/${c?.publicId || c?.id}/view` : `/candidates/${c?.publicId || c?.id}`)}
        className={`border-b border-gray-200/70 hover:bg-gray-50/50 cursor-pointer transition-colors ${anyDocsNotReceived ? 'bg-amber-50/40' : ''} ${isArchivedView ? 'opacity-75' : ''}`}
      >
        <td className="px-3 py-2.5">
          <div className="flex items-center gap-1.5">
            <p className={`text-[13.5px] font-semibold whitespace-nowrap ${isArchivedView ? 'text-gray-500' : 'text-[#1E2A45]'}`}>{c?.firstName} {c?.lastName}</p>
            {/* Unread badge — tight beside the name */}
            {Array.isArray(c?.messages) && c.messages.length > 0 && (() => {
              const unread = getUnreadCount(c);
              return unread > 0 ? (
                <div className="flex items-center gap-1 px-1.5 py-0.5 bg-blue-50 rounded-full flex-shrink-0" title={`${unread} unread update${unread !== 1 ? 's' : ''}`}>
                  <Megaphone className="w-3 h-3 text-blue-600" />
                  <span className="text-[10px] font-bold text-blue-600 tabular-nums">{unread}</span>
                </div>
              ) : null;
            })()}
            {docsNotReceivedDays !== null && (
              <div className="relative group flex-shrink-0">
                <div className="flex items-center gap-1 px-1.5 py-0.5 bg-amber-100 rounded-full">
                  <Clock className="w-3 h-3 text-amber-700" />
                  <span className="text-[10px] font-bold text-amber-700 tabular-nums">{docsNotReceivedDays}d</span>
                </div>
                <div className="hidden group-hover:block absolute left-0 top-full mt-1 bg-white border border-amber-200 rounded-lg shadow-lg z-30 p-2.5 min-w-[200px]">
                  <p className="text-[10px] font-semibold text-amber-800 uppercase tracking-wider mb-1">Docs Not Received</p>
                  <p className="text-xs text-amber-700">Sent {docsNotReceivedDays} days ago</p>
                </div>
              </div>
            )}
            {govDocsNotReceivedDays !== null && (
              <div className="relative group flex-shrink-0" data-testid="gov-docs-badge">
                <div className="flex items-center gap-1 px-1.5 py-0.5 bg-amber-100 rounded-full">
                  <Clock className="w-3 h-3 text-amber-700" />
                  <span className="text-[10px] font-bold text-amber-700 tabular-nums">Gov {govDocsNotReceivedDays}d</span>
                </div>
                <div className="hidden group-hover:block absolute left-0 top-full mt-1 bg-white border border-amber-200 rounded-lg shadow-lg z-30 p-2.5 min-w-[200px]">
                  <p className="text-[10px] font-semibold text-amber-800 uppercase tracking-wider mb-1">Gov Onboarding Docs Not Received</p>
                  <p className="text-xs text-amber-700">Sent {govDocsNotReceivedDays} days ago</p>
                </div>
              </div>
            )}
          </div>
        </td>
        <td className="px-3 py-2.5 text-[13px] text-gray-600 whitespace-nowrap">{c?.startDate ? formatDate(c.startDate) : '—'}</td>
        <td className="px-3 py-2.5 text-[13px] text-gray-600">{c?.contractName ?? '—'}</td>
        <td className="px-3 py-2.5">
          <div className="flex flex-wrap gap-1">
            {(() => {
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
              const assignmentNames = (c?.assignments ?? []).map((a: any) => a?.recruiter?.name).filter(Boolean);
              const personnelRecruiters: { name: string }[] = (c?.personnel as any)?.recruiters ?? [];
              const names = assignmentNames.length > 0 ? assignmentNames : personnelRecruiters.map(r => r.name).filter(Boolean);
              if (names.length === 0) return <span className="text-xs text-gray-400">—</span>;
              return names.map((name: string, i: number) => (
                <span key={i} className="text-xs bg-gray-100 text-gray-600 px-2 py-0.5 rounded-full">{name}</span>
              ));
            })()}
          </div>
        </td>
        <td className="px-3 py-2.5 text-[13px] text-gray-400 text-right tabular-nums whitespace-nowrap">
          {c?.lastActivityAt ? formatDate(c.lastActivityAt) : (c?.updatedAt ? formatDate(c.updatedAt) : '—')}
        </td>
        {canManage && (
          <td className="px-3 py-2.5 text-right">
            <div className="flex items-center justify-end gap-1">
              {isArchivedView && (
                <button
                  onClick={(e) => { e.stopPropagation(); handleUnarchive(c); }}
                  disabled={unarchiving === c?.id}
                  className="flex items-center gap-1.5 px-2.5 py-1 bg-gray-100 text-gray-700 rounded-lg text-xs font-medium hover:bg-gray-200 transition-colors disabled:opacity-50"
                  title="Unarchive — return to active lists"
                >
                  <RotateCcw className={`w-3.5 h-3.5 ${unarchiving === c?.id ? 'animate-spin' : ''}`} />
                  Unarchive
                </button>
              )}
            </div>
          </td>
        )}
      </tr>
    );
  };

  const TableHead = () => (
    <thead>
      <tr className="border-b border-gray-200/70">
        {['Name', 'Start Date', 'Contract', 'Manager', 'Recruiters'].map((label) => (
          <th key={label} className="text-left px-3 py-2 text-[10.5px] font-semibold text-gray-400 uppercase tracking-wider whitespace-nowrap">{label}</th>
        ))}
        <th className="text-right px-3 py-2 text-[10.5px] font-semibold text-gray-400 uppercase tracking-wider whitespace-nowrap">Last activity</th>
        {canManage && <th className="text-right px-3 py-2 text-[10.5px] font-semibold text-gray-400 uppercase tracking-wider w-24"></th>}
      </tr>
    </thead>
  );

  return (
    <AppLayout bgColor="#FFFFFF">
      <div className="max-w-6xl mx-auto">
        <PageHeader
          title={canManage ? 'All Candidates' : 'My Candidates'}
          subtitle={canManage ? 'Manage all candidates in the pipeline' : 'View candidates assigned to you'}
          actions={canManage ? (
            <PrimaryButton onClick={() => router.push('/candidates/new')}>+ New Intake</PrimaryButton>
          ) : undefined}
        />

        {/* One-row filter bar (§5C.3a): search + status chips + Archived + Deleted */}
        <div className="flex items-center gap-2 flex-wrap mb-5">
          <div className="relative w-full sm:w-auto sm:flex-none sm:max-w-[260px] sm:min-w-[200px]">
            <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-gray-400" />
            <input
              type="text"
              value={searchInput}
              onChange={(e: any) => setSearchInput(e?.target?.value ?? '')}
              placeholder="Search candidates..."
              className="w-full h-8 pl-8 pr-3 border border-gray-200 rounded-lg text-[13px] focus:outline-none focus:ring-2 focus:ring-[#1E2A45]/20"
            />
          </div>
          <FilterChip active={statusFilter === 'all'} onClick={() => setStatusFilter('all')}>All</FilterChip>
          {showArchivedChip && (
            <FilterChip active={isArchivedView} onClick={() => setStatusFilter('archived')}>
              <span className="inline-flex items-center gap-1"><Archive className="w-3 h-3" />Archived</span>
            </FilterChip>
          )}
          {showDeletedChip && (
            <FilterChip active={isDeletedView} onClick={() => { setStatusFilter('deleted'); fetchDeleted(); }}>
              <span className="inline-flex items-center gap-1"><Trash2 className="w-3 h-3" />Deleted{deletedLoaded && deletedCandidates.length > 0 ? ` (${deletedCandidates.length})` : ''}</span>
            </FilterChip>
          )}
        </div>

        {isDeletedView ? (
          /* Deleted Records view (admin only) — soft-deleted, restorable for 90 days */
          <div>
            <p className="text-xs text-gray-400 mb-3">Deleted records are restorable for 90 days after deletion.</p>
            {!deletedLoaded ? (
              <div className="p-8 text-center">
                <div className="animate-pulse space-y-3">
                  {[1, 2, 3].map((i: number) => <div key={i} className="h-11 bg-gray-100 rounded" />)}
                </div>
              </div>
            ) : deletedCandidates.length === 0 ? (
              <div className="p-12 text-center">
                <Trash2 className="w-10 h-10 mx-auto text-gray-300 mb-3" />
                <p className="text-gray-400 text-sm">No deleted records</p>
              </div>
            ) : (
              <div>
                {deletedCandidates.map((c: any) => (
                  <div key={c?.id} className="flex items-center gap-3 px-3 py-2.5 border-b border-gray-200/70">
                    <div className="flex-1 min-w-0">
                      <p className="text-[13.5px] font-semibold text-gray-500 truncate">{c?.firstName} {c?.lastName}</p>
                      <p className="text-xs text-gray-400 truncate">
                        {c?.contractName || 'No contract'}
                        {c?.deletedAt && <> · deleted {formatDate(c.deletedAt)}</>}
                      </p>
                    </div>
                    <button
                      onClick={() => handleRestoreDeleted(c)}
                      disabled={restoringDeleted === c?.id}
                      className="flex items-center gap-1.5 px-3 py-1.5 bg-gray-100 text-gray-700 rounded-lg text-xs font-medium hover:bg-gray-200 transition-colors disabled:opacity-50 flex-shrink-0"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      {restoringDeleted === c?.id ? 'Restoring...' : 'Restore'}
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        ) : (
          <>
            {/* Security Documents Not Received Banner (current page rows) */}
            {!loading && totalDocsNotReceived > 0 && (
              <div className="flex items-center gap-2.5 px-3 py-2 mb-5 bg-gradient-to-r from-amber-100 to-transparent">
                <Clock className="w-4 h-4 text-amber-600 flex-shrink-0" />
                <p className="text-[13px] text-amber-700">
                  <span className="font-semibold tabular-nums">{totalDocsNotReceived}</span> candidate{totalDocsNotReceived === 1 ? '' : 's'} on this page — security documents sent 3+ days ago or Gov onboarding docs sent 5+ days ago, not received
                </p>
              </div>
            )}

            {/* Candidate Table — wrapped so any overflow scrolls inside, never the page */}
            <div className="overflow-x-auto">
              {loading ? (
                <div className="p-8 text-center">
                  <div className="animate-pulse space-y-3">
                    {[1, 2, 3].map((i: number) => <div key={i} className="h-11 bg-gray-100 rounded" />)}
                  </div>
                </div>
              ) : candidates.length === 0 ? (
                <div className="p-12 text-center">
                  <Users className="w-12 h-12 mx-auto text-gray-300 mb-3" />
                  <p className="text-gray-400">
                    {search || statusFilter !== 'all' ? 'No candidates match the current filters' : 'No candidates found'}
                  </p>
                  {/* 22C C.P.4: zero-state hint on All Candidates (admin/security) — records moved to Employees are not lost, they live on the Employees page. */}
                  {!search && statusFilter === 'all' && (role === 'admin' || role === 'security') && (
                    <p className="text-xs text-gray-400 mt-1.5">Records moved to Employees appear on the Employees page.</p>
                  )}
                </div>
              ) : (
                <table className="w-full">
                  <TableHead />
                  <tbody>
                    {candidates.map((c: any) => <CandidateRow key={c?.id} c={c} />)}
                  </tbody>
                </table>
              )}
            </div>

            {/* Pagination footer (§5C.3c): "X–Y of N" left · Prev/Next right · 40px tall */}
            {!loading && total > 0 && (
              <div className="h-10 flex items-center justify-between px-1 border-t border-gray-200/70">
                <p className="text-xs text-gray-400 tabular-nums">
                  {rangeStart}–{rangeEnd} of {total}
                </p>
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
          </>
        )}
      </div>
    </AppLayout>
  );
}
