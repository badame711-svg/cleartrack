'use client';
import React, { useEffect, useState, useCallback, useMemo } from 'react';
import { useSession } from 'next-auth/react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import AppLayout from '@/components/app-layout';
import { usePreviewRole } from '@/components/preview-role-context';
import {
  Users, ChevronDown, ChevronRight,
  CheckCircle2, Clock, AlertTriangle, Search, Filter,
  CalendarDays, UserPlus, Archive, ArrowUpDown, ArrowUp, ArrowDown, Megaphone,
  Briefcase,
} from 'lucide-react';

import { securityDocsTimerInfo, govDocsTimerInfo } from '@/lib/overdue';

interface Milestone {
  label: string;
  date: string;
  addedBy?: string;
}

import { formatDate, formatDateTime as fmtDateTimeShared } from '@/lib/format';

function formatDateTime(d: string | null | undefined): string {
  if (!d) return '—';
  return formatDate(d);
}

// Phase 7 (R5): the ONE overdue rule — lib/overdue.ts. A candidate is overdue
// when "Security documents sent to candidate." is dated >= threshold days ago
// and "Security documents received by Security." has no date.
function getOverdueItems(c: any): string[] {
  // Phase 11 item 6: cleared/archived/deleted suppression lives in the SHARED
  // rule now (was a local status === 'cleared' check hardcoded here).
  const ms = Array.isArray(c?.clearanceMilestones) ? c.clearanceMilestones : [];
  const info = securityDocsTimerInfo(c, ms);
  const items: string[] = [];
  if (info.overdue) items.push(`Security documents (sent ${info.daysSinceSent ?? 0}d ago, not received)`);
  // Phase 74 §1.3: the independent Gov onboarding docs 5-day rule — named separately.
  const gov = govDocsTimerInfo(c, ms);
  if (gov.overdue) items.push(`Gov onboarding docs (sent ${gov.daysSinceSent ?? 0}d ago, not received)`);
  return items;
}

// Server-side unread count helper — uses _unreadMessageCount from API
function getUnreadCount(c: any): number {
  return typeof c._unreadMessageCount === 'number' ? c._unreadMessageCount : 0;
}

// NOTE: read-marking now happens only on the candidate detail page (Conversation UI).
// The status-view expander is a summary only — it never marks messages as read.

// Get the latest message/activity timestamp for a candidate — used for default sorting
function getLatestActivityTs(c: any): number {
  let latest = 0;
  const milestones = Array.isArray(c.clearanceMilestones) ? c.clearanceMilestones : [];
  for (const m of milestones) {
    if (m.date) {
      try { latest = Math.max(latest, new Date(m.date + 'T00:00:00').getTime()); } catch {}
    }
  }
  const docs = Array.isArray(c.securityDocs) ? c.securityDocs : [];
  for (const d of docs) {
    if (d.receivedDate) {
      try { latest = Math.max(latest, new Date(d.receivedDate + 'T00:00:00').getTime()); } catch {}
    }
  }
  const msgs = Array.isArray(c.messages) ? c.messages : [];
  for (const m of msgs) {
    if (m.createdAt) {
      try { latest = Math.max(latest, new Date(m.createdAt).getTime()); } catch {}
    }
  }
  return latest;
}

type SortKey = 'default' | 'activity' | 'name' | 'jobTitle' | 'contract' | 'status' | 'messages' | 'date' | 'assignedTo';
type SortDir = 'asc' | 'desc';

function CandidateCard({ c, expandedId, setExpandedId, isArchiveCard, onRefresh, sessionUser }: { c: any; expandedId: number | null; setExpandedId: (id: number | null) => void; isArchiveCard?: boolean; onRefresh?: () => void; sessionUser?: any }) {
  const overdueItems = getOverdueItems(c);
  const chatMessages: any[] = Array.isArray(c.messages) ? c.messages : [];
  const hasOverdue = overdueItems.length > 0;
  const isExpanded = expandedId === c.id;
  // Phase 42: under a role preview the record link goes where the previewed
  // role would go (read-only view). Real recruiters/managers are redirected
  // there server-side anyway; this only skips the bounce.
  const { previewRole: rolePreview } = usePreviewRole();
  const recordHref = rolePreview ? `/candidates/${c.publicId}/view` : `/candidates/${c.publicId}`;
  const isCleared = c.status === 'cleared';

  // Phase 16 (Fix 3 / R-AC): the ACTIVITY total + preview now come from the
  // unified conversation feed (human messages + derived lifecycle events)
  // computed server-side (activityCount / activityPreview), so this expander
  // matches the read-only view EXACTLY. Fall back to chat-message counts for
  // any legacy response that predates those fields. `unreadCount` is unchanged
  // (human messages only — events never count toward unread).
  const messagesCount = typeof c.activityCount === 'number' ? c.activityCount : chatMessages.length;
  const unreadCount = getUnreadCount(c);
  const preview = c.activityPreview || null;
  // Legacy fallback preview (last chat message) only when the server supplied
  // no activityPreview (non-paginated callers).
  const lastMsg = !preview && chatMessages.length > 0 ? chatMessages[chatMessages.length - 1] : null;

  const previewAt: string | undefined = preview?.at || lastMsg?.createdAt;
  let previewTime = '';
  if (previewAt) {
    try { previewTime = fmtDateTimeShared(previewAt); } catch {}
  }
  const previewActor: string | null = preview ? (preview.actor || null) : (lastMsg ? (lastMsg.senderName || 'Unknown') : null);
  const previewPrimary: string = preview ? preview.primary : 'posted an update';
  const previewSecondary: string = preview
    ? (preview.secondary || '')
    : (lastMsg?.body ? (lastMsg.body.length > 140 ? lastMsg.body.slice(0, 140) + '…' : lastMsg.body) : '');
  const hasPreview = !!(preview || lastMsg);

  return (
    <div className={`border-b border-gray-200/70 last:border-b-0 ${hasOverdue ? 'bg-red-50/40' : ''} ${isArchiveCard ? 'opacity-70' : ''}`}>
      {/* Collapsed Row — div (not button) so the candidate-name Link can nest inside */}
      <div
        role="button"
        tabIndex={0}
        onClick={() => setExpandedId(isExpanded ? null : c.id)}
        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setExpandedId(isExpanded ? null : c.id); } }}
        className={`w-full text-left px-2 py-2.5 flex items-center gap-3 hover:bg-gray-50 transition-colors cursor-pointer ${isCleared && !isArchiveCard ? 'opacity-75' : ''}`}
      >
        <div className="flex-shrink-0">
          {isExpanded
            ? <ChevronDown className="w-4 h-4 text-gray-400" />
            : <ChevronRight className="w-4 h-4 text-gray-400" />
          }
        </div>
        <div className="flex-1 min-w-0 grid grid-cols-2 sm:grid-cols-5 lg:grid-cols-7 gap-x-4 gap-y-1 items-center">
          {/* Name (links to candidate detail) + Overdue Badge */}
          <div className="flex items-center gap-2">
            <Link
              href={recordHref}
              onClick={(e) => e.stopPropagation()}
              className="font-medium text-[#1E2A45] text-sm truncate hover:underline"
            >
              {c.firstName} {c.lastName}
            </Link>
            {hasOverdue && (
              <span className="flex items-center gap-0.5 px-1.5 py-0.5 bg-red-100 rounded-full flex-shrink-0" title={overdueItems.join(' · ')}>
                <AlertTriangle className="w-3 h-3 text-red-600" />
                <span className="text-[10px] font-bold text-red-600">{overdueItems.length}</span>
              </span>
            )}
          </div>
          {/* Job Title */}
          <div className="text-gray-500 text-xs truncate hidden sm:block">{c.internalTitle || c.externalTitle || '—'}</div>
          {/* Contract */}
          <div className="text-gray-500 text-xs truncate hidden sm:block">{c.contractName || '—'}</div>
          {/* Status */}
          <div>
            {isCleared
              ? <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold bg-green-50 text-green-700"><CheckCircle2 className="w-3.5 h-3.5" />Complete</span>
              : <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold bg-amber-50 text-amber-700"><Clock className="w-3.5 h-3.5" />In Progress</span>
            }
          </div>
          {/* Activity — blue badge = unread updates only; total shown as secondary text */}
          <div className="hidden sm:flex items-center gap-2">
            {unreadCount > 0 && (
              <span className="relative inline-flex items-center justify-center" title={`${unreadCount} unread`}>
                <Megaphone className="w-5 h-5 text-blue-600" />
                <span className="absolute -top-1.5 -right-2 inline-flex items-center justify-center min-w-[16px] h-[16px] px-1 rounded-full bg-blue-600 text-white text-[9px] font-bold leading-none">
                  {unreadCount}
                </span>
              </span>
            )}
            <span
              className={`text-xs tabular-nums ${messagesCount > 0 ? 'text-gray-500' : 'text-gray-400'}`}
              title={`${messagesCount} activity item${messagesCount === 1 ? '' : 's'}`}
            >
              {unreadCount > 0 ? `${messagesCount} total` : messagesCount}
            </span>
          </div>
          {/* Added (created_at) / Cleared Date for archive */}
          <div className="hidden lg:flex items-center gap-1.5 text-xs text-gray-400">
            <CalendarDays className="w-3 h-3" />
            <span>{isArchiveCard && c.clearedAt ? formatDateTime(c.clearedAt) : formatDateTime(c.createdAt)}</span>
          </div>
          {/* Assigned To */}
          <div className="hidden lg:flex items-center gap-1.5 text-xs text-gray-400">
            <UserPlus className="w-3 h-3" />
            <span className="truncate">{(c.personnel as any)?.security?.[0]?.name || c.createdBy?.name || '—'}</span>
          </div>
        </div>
      </div>

      {/* Expanded Detail — summary only; the full activity log lives on the candidate detail page */}
      {isExpanded && (
        <div className="border-t border-gray-100 px-3 py-4 bg-gray-50/50">
          {/* Pipeline Info Bar */}
          <div className="flex flex-wrap gap-x-6 gap-y-2 text-xs text-gray-500 mb-4 pb-4 border-b border-gray-200">
            <div className="flex items-center gap-1.5">
              <CalendarDays className="w-3.5 h-3.5 text-[#1E2A45]" />
              <span className="font-medium text-[#1E2A45]">Added:</span> {formatDateTime(c.createdAt)}
            </div>
            {isCleared && c.clearedAt && (
              <div className="flex items-center gap-1.5">
                <CheckCircle2 className="w-3.5 h-3.5 text-green-600" />
                <span className="font-medium text-green-700">Cleared:</span> {formatDateTime(c.clearedAt)}
              </div>
            )}
            <div className="flex items-center gap-1.5">
              <UserPlus className="w-3.5 h-3.5 text-[#1E2A45]" />
              <span className="font-medium text-[#1E2A45]">Assigned To:</span> {(c.personnel as any)?.security?.[0]?.name || c.createdBy?.name || '—'}
            </div>
            {c.clearanceRequired && (
              <div>
                <span className="font-medium text-[#1E2A45]">Clearance:</span> {c.clearanceRequired}
              </div>
            )}
            {c.manager && (
              <div>
                <span className="font-medium text-[#1E2A45]">Manager:</span> {c.manager}
              </div>
            )}
            <div>
              <span className="font-medium text-[#1E2A45]">Last Updated:</span> {formatDateTime(c.updatedAt)}
            </div>
          </div>

          {/* Activity summary — read-only; no composer or reply affordance here */}
          <div>
            <div className="flex items-center gap-2 mb-2">
              <h4 className="text-xs font-semibold text-[#1E2A45] uppercase tracking-wider">Activity ({messagesCount})</h4>
              {unreadCount > 0 && (
                <span className="inline-flex items-center justify-center min-w-[18px] h-[18px] px-1.5 rounded-full bg-blue-600 text-white text-[10px] font-bold leading-none">
                  {unreadCount} new
                </span>
              )}
            </div>
            {hasPreview ? (
              <div className="flex items-start gap-2 rounded-md border-l-2 border-[#1E2A45] bg-[#F1F3F7]/70 px-2.5 py-2 mb-3">
                <Megaphone className="w-3.5 h-3.5 text-[#1E2A45]/70 mt-0.5 flex-shrink-0" />
                <div className="flex-1 min-w-0">
                  <div className="flex items-baseline gap-1.5 flex-wrap">
                    {previewActor && <span className="text-[10px] font-medium text-[#1E2A45]">{previewActor}</span>}
                    <span className="text-[10px] text-gray-500">{previewPrimary}</span>
                    <span className="ml-auto pl-2 text-[10px] text-gray-400 whitespace-nowrap">{previewTime}</span>
                  </div>
                  {previewSecondary && <p className="text-xs text-gray-600 mt-0.5">{previewSecondary}</p>}
                </div>
              </div>
            ) : (
              <p className="text-xs text-gray-400 italic mb-3">No activity yet.</p>
            )}
            <Link
              href={recordHref}
              className="inline-flex items-center gap-1 text-sm font-medium text-[#2563EB] hover:underline"
            >
              Open activity →
            </Link>
          </div>
        </div>
      )}
    </div>
  );
}

export default function CandidateStatusView({ adminManagerView = false }: { adminManagerView?: boolean }) {
  const { data: session } = useSession() || {};
  const router = useRouter();
  // Phase 42: effective perms = role defaults while an admin previews a role,
  // real session perms otherwise. Presentation only (isManager / redirect).
  // Phase 42B: previewRole/previewScope are fetch deps — the server re-scopes
  // the list when the data-scope control flips.
  const { effectivePerms: perms, previewRole, previewScope } = usePreviewRole();

  const [candidates, setCandidates] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [viewFilter, setViewFilter] = useState('all');
  const [expandedId, setExpandedId] = useState<number | null>(null);
  const [showArchive, setShowArchive] = useState(false);
  const [sortKey, setSortKey] = useState<SortKey>('default');
  const [sortDir, setSortDir] = useState<SortDir>('desc');
  // Phase 22B B.5: manager mode shows stacked Candidates / Employees sections.
  const [employees, setEmployees] = useState<any[]>([]);
  const [candSectionOpen, setCandSectionOpen] = useState(true);
  const [empSectionOpen, setEmpSectionOpen] = useState(true);

  const toggleSort = (key: SortKey) => {
    if (sortKey === key) {
      setSortDir(prev => prev === 'asc' ? 'desc' : 'asc');
    } else {
      setSortKey(key);
      setSortDir(key === 'name' || key === 'jobTitle' || key === 'contract' || key === 'assignedTo' ? 'asc' : 'desc');
    }
  };

  const isManager = adminManagerView || perms.includes('view_manager_view');

  useEffect(() => {
    if (!adminManagerView && !perms.includes('view_recruiter_view') && !perms.includes('view_manager_view')) {
      router.replace('/dashboard');
    }
  }, [perms, router, adminManagerView]);

  const initialLoadDone = React.useRef(false);
  const fetchCandidates = useCallback(async () => {
    // Only show loading spinner on initial load, not on refresh after sending a message
    if (!initialLoadDone.current) setLoading(true);
    try {
      const res = await fetch(`/api/candidates?status=all&_t=${Date.now()}`);
      if (!res.ok) throw new Error();
      const data = await res.json();
      setCandidates(Array.isArray(data) ? data : []);
    } catch {
      setCandidates([]);
    } finally {
      setLoading(false);
      initialLoadDone.current = true;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [previewRole, previewScope]);

  useEffect(() => { fetchCandidates(); }, [fetchCandidates]);

  // Phase 22B B.5: manager mode fetches the employee list separately
  // (?type=employee — server-scoped exactly like the candidate list; recruiters
  // never issue this request and the API 403s them anyway).
  const fetchEmployees = useCallback(async () => {
    if (!isManager) return;
    try {
      const res = await fetch(`/api/candidates?status=all&type=employee&_t=${Date.now()}`);
      if (!res.ok) throw new Error();
      const data = await res.json();
      setEmployees(Array.isArray(data) ? data : []);
    } catch {
      setEmployees([]);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isManager, previewRole, previewScope]);

  useEffect(() => { fetchEmployees(); }, [fetchEmployees]);

  // Manager scoping (22-PRE / P.2): the server scopes managers via
  // candidate_personnel (role='manager', userId/email match) and is the SINGLE
  // authoritative manager filter. The former client-side re-filter keyed off
  // the legacy `personnel` JSON blob — a divergent source that could only HIDE
  // rows the server already scoped, producing an API-vs-rendered mismatch. It is
  // removed so the rendered list equals the API payload exactly.
  const managerFiltered = candidates;

  // Filter by search — the ONE predicate shared by both sections (B.5).
  const matchesSearch = (c: any) => {
    if (!search) return true;
    const q = search.toLowerCase();
    return (
      `${c.firstName ?? ''} ${c.lastName ?? ''}`.toLowerCase().includes(q) ||
      (c.contractName || '').toLowerCase().includes(q) ||
      (c.manager || '').toLowerCase().includes(q) ||
      (c.internalTitle || '').toLowerCase().includes(q) ||
      (c.externalTitle || '').toLowerCase().includes(q) ||
      (c.clearanceRequired || '').toLowerCase().includes(q)
    );
  };
  const searchFiltered = managerFiltered.filter(matchesSearch);
  // Phase 22B B.5: employees share the same search; grouped by contract.
  const employeesFiltered = employees.filter(matchesSearch);
  const empCleared = employeesFiltered.filter((c: any) => c.status === 'cleared').length;
  const empInProgress = employeesFiltered.length - empCleared;
  const employeesByContract = useMemo(() => {
    const groups = new Map<string, any[]>();
    for (const e of employeesFiltered) {
      const key = e.contractName || 'No contract';
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key)!.push(e);
    }
    const sorted = Array.from(groups.entries()).sort((a, b) => a[0].localeCompare(b[0]));
    for (const [, list] of sorted) {
      list.sort((a, b) => `${a.firstName ?? ''} ${a.lastName ?? ''}`.localeCompare(`${b.firstName ?? ''} ${b.lastName ?? ''}`));
    }
    return sorted;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [employees, search]);

  // Determine if a cleared candidate should be archived (10+ days after clearedAt)
  const isArchived = (c: any): boolean => {
    if (c.status !== 'cleared' || !c.clearedAt) return false;
    const clearedDate = new Date(c.clearedAt);
    const now = new Date();
    const daysSinceCleared = Math.floor((now.getTime() - clearedDate.getTime()) / (1000 * 60 * 60 * 24));
    return daysSinceCleared >= 10;
  };

  // Split into active pipeline (including recently-cleared) vs archived
  const activeCandidates = searchFiltered.filter((c: any) => !isArchived(c));
  const archivedCandidates = searchFiltered.filter((c: any) => isArchived(c));

  // Apply view filter + sorting to active candidates
  const filtered = useMemo(() => {
    let list = [...activeCandidates];
    switch (viewFilter) {
      case 'manager':
        list.sort((a, b) => {
          const aName = (a?.assignments ?? [])[0]?.recruiter?.name ?? 'zzz';
          const bName = (b?.assignments ?? [])[0]?.recruiter?.name ?? 'zzz';
          return aName.localeCompare(bName);
        });
        return list;
      case 'date_complete':
        list = list.filter((c: any) => c.status === 'cleared');
        list.sort((a, b) => {
          const aDate = a?.clearedAt ? new Date(a.clearedAt).getTime() : 0;
          const bDate = b?.clearedAt ? new Date(b.clearedAt).getTime() : 0;
          return bDate - aDate;
        });
        return list;
      default:
        break;
    }

    // Apply column sort
    const dir = sortDir === 'asc' ? 1 : -1;
    list.sort((a, b) => {
      switch (sortKey) {
        case 'default':
        case 'messages': {
          // Tier 1: Alerts (overdue items) first
          const aOverdue = getOverdueItems(a).length;
          const bOverdue = getOverdueItems(b).length;
          if (aOverdue !== bOverdue) return bOverdue - aOverdue; // always most alerts first
          // Tier 2: Unread messages
          const aUnread = getUnreadCount(a);
          const bUnread = getUnreadCount(b);
          if (aUnread !== bUnread) return bUnread - aUnread; // always most unread first
          // Tier 3: Newest candidates first (by createdAt) — new profiles surface
          const aDate = a.createdAt ? new Date(a.createdAt).getTime() : 0;
          const bDate = b.createdAt ? new Date(b.createdAt).getTime() : 0;
          if (aDate !== bDate) return bDate - aDate;
          // Tier 4: Alphabetical A-Z
          const an = `${a.firstName ?? ''} ${a.lastName ?? ''}`.toLowerCase();
          const bn = `${b.firstName ?? ''} ${b.lastName ?? ''}`.toLowerCase();
          return an.localeCompare(bn);
        }
        case 'activity': {
          return dir * (getLatestActivityTs(a) - getLatestActivityTs(b));
        }
        case 'name': {
          const an = `${a.firstName ?? ''} ${a.lastName ?? ''}`.toLowerCase();
          const bn = `${b.firstName ?? ''} ${b.lastName ?? ''}`.toLowerCase();
          return dir * an.localeCompare(bn);
        }
        case 'jobTitle': {
          const aj = (a.internalTitle || a.externalTitle || '').toLowerCase();
          const bj = (b.internalTitle || b.externalTitle || '').toLowerCase();
          return dir * aj.localeCompare(bj);
        }
        case 'contract': {
          return dir * (a.contractName || '').localeCompare(b.contractName || '');
        }
        case 'status': {
          const as = a.status === 'cleared' ? 1 : 0;
          const bs = b.status === 'cleared' ? 1 : 0;
          return dir * (as - bs);
        }
        case 'date': {
          const ad = a.createdAt ? new Date(a.createdAt).getTime() : 0;
          const bd = b.createdAt ? new Date(b.createdAt).getTime() : 0;
          return dir * (ad - bd);
        }
        case 'assignedTo': {
          const aa = ((a.personnel as any)?.security?.[0]?.name || a.createdBy?.name || '').toLowerCase();
          const ba = ((b.personnel as any)?.security?.[0]?.name || b.createdBy?.name || '').toLowerCase();
          return dir * aa.localeCompare(ba);
        }
        default:
          return 0;
      }
    });
    return list;
  }, [activeCandidates, viewFilter, sortKey, sortDir]);

  // Sort archived by most recently cleared first
  const sortedArchived = [...archivedCandidates].sort((a, b) => {
    const aDate = a?.clearedAt ? new Date(a.clearedAt).getTime() : 0;
    const bDate = b?.clearedAt ? new Date(b.clearedAt).getTime() : 0;
    return bDate - aDate;
  });

  // Summary stats
  const totalCleared = searchFiltered.filter((c: any) => c.status === 'cleared').length;
  const totalInProgress = searchFiltered.filter((c: any) => c.status !== 'cleared').length;
  const totalOverdue = searchFiltered.filter((c: any) => getOverdueItems(c).length > 0).length;

  // Column header row. `sortable` true = candidate list (honours sortKey);
  // false = static labels with identical typography (Employees list is
  // contract-grouped, name-ordered and does not honour sortKey).
  const COLUMN_HEADERS: { key: SortKey; label: string; hide: string }[] = [
    { key: 'name', label: 'Name', hide: '' },
    { key: 'jobTitle', label: 'Job Title', hide: 'hidden sm:flex' },
    { key: 'contract', label: 'Contract', hide: 'hidden sm:flex' },
    { key: 'status', label: 'Status', hide: '' },
    { key: 'messages', label: 'Activity', hide: 'hidden sm:flex' },
    { key: 'date', label: 'Added', hide: 'hidden lg:flex' },
    { key: 'assignedTo', label: 'Assigned To', hide: 'hidden lg:flex' },
  ];
  const renderColumnHeaders = (sortable: boolean) => (
    <div className="flex items-center gap-3 px-2 py-2 border-b border-gray-200/70">
      <div className="flex-shrink-0 w-4" />
      <div className="flex-1 min-w-0 grid grid-cols-2 sm:grid-cols-5 lg:grid-cols-7 gap-x-4 items-center">
        {COLUMN_HEADERS.map(col => sortable ? (
          <button
            key={col.key}
            onClick={() => toggleSort(col.key)}
            className={`flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wider transition-colors text-left ${
              sortKey === col.key ? 'text-[#1E2A45]' : 'text-gray-400 hover:text-gray-600'
            } ${col.hide}`}
          >
            {col.label}
            {sortKey === col.key ? (
              sortDir === 'asc' ? <ArrowUp className="w-3 h-3" /> : <ArrowDown className="w-3 h-3" />
            ) : (
              <ArrowUpDown className="w-3 h-3 opacity-40" />
            )}
          </button>
        ) : (
          <span key={col.key} className={`flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wider text-gray-400 ${col.hide}`}>
            {col.label}
          </span>
        ))}
      </div>
    </div>
  );

  if (loading) {
    return (
      <AppLayout bgColor="#FFFFFF">
        <div className="max-w-6xl mx-auto animate-pulse space-y-4">
          <div className="h-8 w-48 bg-gray-200 rounded" />
          <div className="h-64 bg-gray-100 rounded-xl" />
        </div>
      </AppLayout>
    );
  }

  return (
    <AppLayout bgColor="#FFFFFF">
      <div className="max-w-6xl mx-auto">
        {/* Header */}
        <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between mb-6 gap-4">
          <div>
            <h1 className="font-heading text-2xl font-bold tracking-tight text-[#1E2A45]">Candidate Status</h1>
            <p className="text-sm text-gray-400 mt-1">{isManager ? 'Manager view' : 'Recruiter view'} — {filtered.length} active{sortedArchived.length > 0 ? `, ${sortedArchived.length} archived` : ''}</p>
          </div>
          {/* Phase 22B B.5: in manager mode the status chips move into each section header (per-section chips). */}
          {!isManager && (
            <div className="flex items-center gap-2 text-xs flex-wrap">
              {/* Phase 42B taste: standard chip — hairline, no fill, muted label, tabular count. */}
              <span className="flex items-center gap-1 px-2.5 py-1 border border-gray-200 text-gray-500 rounded-full font-medium">
                <CheckCircle2 className="w-3.5 h-3.5" /> <span className="tabular-nums">{totalCleared}</span> Complete
              </span>
              <span className="flex items-center gap-1 px-2.5 py-1 border border-gray-200 text-gray-500 rounded-full font-medium">
                <Clock className="w-3.5 h-3.5" /> <span className="tabular-nums">{totalInProgress}</span> In Progress
              </span>
              {totalOverdue > 0 && (
                <span className="flex items-center gap-1 px-2.5 py-1.5 bg-red-50 text-red-700 rounded-full font-medium">
                  <AlertTriangle className="w-3.5 h-3.5" /> {totalOverdue} Overdue
                </span>
              )}
            </div>
          )}
        </div>

        {/* Search + Filter */}
        <div className="mb-5 flex items-center gap-3 flex-wrap">
          <div className="relative flex-1 min-w-[200px]">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
            <input
              type="text"
              value={search}
              onChange={e => setSearch(e.target.value)}
              placeholder="Search by name, job title, contract, clearance…"
              className="w-full pl-10 pr-4 py-2 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-[#1E2A45]/20"
            />
          </div>
          <div className="flex items-center gap-2">
            <Filter className="w-4 h-4 text-gray-400" />
            <select
              value={viewFilter}
              onChange={(e: any) => setViewFilter(e?.target?.value ?? 'all')}
              className="border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#1E2A45]/20 bg-white"
            >
              <option value="all">All</option>
              <option value="manager">By Manager</option>
              <option value="date_complete">By Date Complete</option>
            </select>
          </div>
        </div>

        {/* Phase 22B B.5: Candidates section — manager mode wraps it in a hairline card with a header band.
            Recruiter mode renders the same inner content unwrapped (untouched). */}
        <div className={isManager ? 'border border-gray-200 rounded-md bg-white overflow-hidden' : undefined}>
        {isManager && (
          <button
            onClick={() => setCandSectionOpen(!candSectionOpen)}
            className={`w-full flex items-center gap-3 px-4 py-3.5 text-left hover:bg-gray-50 transition-colors ${candSectionOpen ? 'border-b border-gray-200' : ''}`}
          >
            {candSectionOpen
              ? <ChevronDown className="w-4 h-4 text-gray-400" />
              : <ChevronRight className="w-4 h-4 text-gray-400" />}
            <Users className="w-4 h-4 text-[#1E2A45]" />
            <span className="font-heading text-base font-semibold tracking-tight text-[#1E2A45]">Candidates</span>
            <span className="text-xs text-gray-500 bg-gray-100 px-2 py-0.5 rounded-full tabular-nums">{filtered.length + sortedArchived.length}</span>
            <span className="ml-auto flex items-center gap-2 text-xs flex-wrap">
              <span className="flex items-center gap-1 px-2 py-0.5 border border-gray-200 text-gray-500 rounded-full font-medium"><CheckCircle2 className="w-3 h-3" /> <span className="tabular-nums">{totalCleared}</span> Complete</span>
              <span className="flex items-center gap-1 px-2 py-0.5 border border-gray-200 text-gray-500 rounded-full font-medium"><Clock className="w-3 h-3" /> <span className="tabular-nums">{totalInProgress}</span> In Progress</span>
              {totalOverdue > 0 && (
                <span className="flex items-center gap-1 px-2 py-1 bg-red-50 text-red-700 rounded-full font-medium"><AlertTriangle className="w-3 h-3" /> {totalOverdue} Overdue</span>
              )}
            </span>
          </button>
        )}

        {(!isManager || candSectionOpen) && (<>
        {/* Overdue Alert Banner — scoped to CANDIDATES only (B.5): computed from the candidate list, rendered inside the Candidates section */}
        {totalOverdue > 0 && (
          <div className={`flex items-center gap-3 px-4 py-3 bg-red-50 ${isManager ? 'border-b border-red-200/70' : 'mb-6 border border-red-200/70 rounded-md'}`}>
            <AlertTriangle className="w-5 h-5 text-red-600 flex-shrink-0" />
            <div>
              <p className="text-sm font-semibold text-red-700">
                {totalOverdue} candidate{totalOverdue === 1 ? ' has' : 's have'} overdue documents
              </p>
              <p className="text-xs text-red-500/80 mt-0.5">Look for the ⚠ icon on candidate rows below.</p>
            </div>
          </div>
        )}

        {/* Sortable Column Headers */}
        {filtered.length > 0 && renderColumnHeaders(true)}

        {/* Candidates */}
        {filtered.length === 0 && sortedArchived.length === 0 ? (
          <div className="py-16 text-center">
            <Users className="w-10 h-10 text-gray-300 mx-auto mb-3" />
            <p className="text-gray-400 text-sm">No candidates found.</p>
            {/* Phase 22B B.5: zero-search hint — manager mode only */}
            {isManager && !search && (
              <p className="text-xs text-gray-400 mt-1">Records moved to Employees appear in the Employees section below.</p>
            )}
          </div>
        ) : filtered.length === 0 ? (
          <div className="py-12 text-center">
            <p className="text-gray-400 text-sm">No active candidates found.</p>
          </div>
        ) : (
          <div>
            {filtered.map((c: any) => <CandidateCard key={c.id} c={c} expandedId={expandedId} setExpandedId={setExpandedId} onRefresh={fetchCandidates} sessionUser={session?.user} />)}
          </div>
        )}
        </>)}
        </div>

        {/* Closed Archive Section — unchanged; sits between the two manager-mode cards, gated by the Candidates section as before */}
        {(!isManager || candSectionOpen) && !loading && sortedArchived.length > 0 && (
          <div className="mt-8">
            <button
              onClick={() => setShowArchive(!showArchive)}
              className="w-full flex items-center gap-3 px-2 py-3 border-t border-gray-200/70 text-left hover:bg-gray-50/60 transition-colors"
            >
              <Archive className="w-4 h-4 text-gray-400" />
              <span className="text-sm font-semibold text-gray-600">Closed Archive</span>
              <span className="text-xs text-gray-400 bg-gray-100 px-2 py-0.5 rounded-full">{sortedArchived.length}</span>
              <span className="text-[10px] text-gray-400 ml-1">Completed 10+ days ago</span>
              <span className="ml-auto">
                {showArchive
                  ? <ChevronDown className="w-4 h-4 text-gray-400" />
                  : <ChevronRight className="w-4 h-4 text-gray-400" />
                }
              </span>
            </button>
            {showArchive && (
              <div className="mt-1">
                {sortedArchived.map((c: any) => <CandidateCard key={c.id} c={c} expandedId={expandedId} setExpandedId={setExpandedId} isArchiveCard onRefresh={fetchCandidates} sessionUser={session?.user} />)}
              </div>
            )}
          </div>
        )}

        {/* Phase 22B B.5: Employees section (manager mode only) — collapsible, grouped by CONTRACT. Same card treatment as Candidates. */}
        {isManager && (
          <div className="mt-6 border border-gray-200 rounded-md bg-white overflow-hidden">
            <button
              onClick={() => setEmpSectionOpen(!empSectionOpen)}
              className={`w-full flex items-center gap-3 px-4 py-3.5 text-left hover:bg-gray-50 transition-colors ${empSectionOpen ? 'border-b border-gray-200' : ''}`}
            >
              {empSectionOpen
                ? <ChevronDown className="w-4 h-4 text-gray-400" />
                : <ChevronRight className="w-4 h-4 text-gray-400" />}
              <Briefcase className="w-4 h-4 text-[#1E2A45]" />
              <span className="font-heading text-base font-semibold tracking-tight text-[#1E2A45]">Employees</span>
              <span className="text-xs text-gray-500 bg-gray-100 px-2 py-0.5 rounded-full tabular-nums">{employeesFiltered.length}</span>
              <span className="ml-auto flex items-center gap-2 text-xs flex-wrap">
                <span className="flex items-center gap-1 px-2 py-0.5 border border-gray-200 text-gray-500 rounded-full font-medium"><CheckCircle2 className="w-3 h-3" /> <span className="tabular-nums">{empCleared}</span> Complete</span>
                <span className="flex items-center gap-1 px-2 py-0.5 border border-gray-200 text-gray-500 rounded-full font-medium"><Clock className="w-3 h-3" /> <span className="tabular-nums">{empInProgress}</span> In Progress</span>
              </span>
            </button>
            {empSectionOpen && (
              employeesFiltered.length === 0 ? (
                <div className="py-10 text-center">
                  <Briefcase className="w-8 h-8 text-gray-300 mx-auto mb-2" />
                  <p className="text-gray-400 text-sm">
                    {search ? 'No employees match the current search.' : 'No employees yet. Employees you manage will appear here.'}
                  </p>
                </div>
              ) : (
                <div>
                  {renderColumnHeaders(false)}
                  {employeesByContract.map(([contract, list], gi) => (
                    // Hairline between contract groups: the last row of a group drops its own border-b (last:border-b-0),
                    // so the divider between it and the next eyebrow lives here. None above the first group, none below the last row.
                    <div key={contract} className={gi > 0 ? 'border-t border-gray-200/70' : ''}>
                      {/* Contract eyebrow — subordinate to the section header: no fill, muted tabular count */}
                      <div className="flex items-center gap-3 px-2 pt-3 pb-1.5">
                        <div className="flex-shrink-0 w-4" />
                        <div className="flex items-baseline gap-2">
                          <span className="text-[11px] font-medium uppercase tracking-wider text-gray-400">{contract}</span>
                          <span className="text-[11px] text-gray-400 tabular-nums">{list.length}</span>
                        </div>
                      </div>
                      {list.map((c: any) => <CandidateCard key={c.id} c={c} expandedId={expandedId} setExpandedId={setExpandedId} onRefresh={fetchEmployees} sessionUser={session?.user} />)}
                    </div>
                  ))}
                </div>
              )
            )}
          </div>
        )}
      </div>
    </AppLayout>
  );
}