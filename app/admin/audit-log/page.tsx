'use client';
import React, { useState, useEffect, useCallback } from 'react';
import { useSession } from 'next-auth/react';
import { useRouter } from 'next/navigation';
import AppLayout from '@/components/app-layout';
import {
  FileText, Filter, ChevronLeft, ChevronRight, Clock,
  Shield, Users, MessageSquare, Database, Search, Download,
} from 'lucide-react';
import { toast } from 'sonner';
import { formatDateTime } from '@/lib/format';
import { PageHeader } from '@/components/primitives';

const CATEGORY_CONFIG: Record<string, { label: string; icon: any; color: string }> = {
  auth: { label: 'Authentication', icon: Shield, color: 'bg-blue-100 text-blue-700' },
  user_management: { label: 'User Management', icon: Users, color: 'bg-purple-100 text-purple-700' },
  candidate: { label: 'Candidate', icon: FileText, color: 'bg-emerald-100 text-emerald-700' },
  communication: { label: 'Communication', icon: MessageSquare, color: 'bg-amber-100 text-amber-700' },
  data_access: { label: 'Data Access', icon: Database, color: 'bg-rose-100 text-rose-700' },
  general: { label: 'General', icon: Clock, color: 'bg-gray-100 text-gray-700' },
};

const ACTION_LABELS: Record<string, string> = {
  login: 'User Login',
  login_failed: 'Failed Login',
  logout: 'User Logout',
  two_fa_sent: '2FA Code Sent',
  two_fa_verified: '2FA Verified',
  two_fa_failed: '2FA Failed',
  user_created: 'User Created',
  user_updated: 'User Updated',
  user_deactivated: 'User Deactivated',
  user_activated: 'User Activated',
  role_changed: 'Role Changed',
  permission_changed: 'Permission Changed',
  last_admin_guard_rejected: 'Last-Admin Guard Rejected',
  invitation_sent: 'Invitation Sent',
  invitation_accepted: 'Invitation Accepted',
  candidate_created: 'Candidate Created',
  candidate_updated: 'Candidate Updated',
  candidate_status_changed: 'Status Changed',
  candidate_type_changed: 'Type Changed',
  candidate_deleted: 'Candidate Deleted',
  message_sent: 'Message Sent',
  share_link_created: 'Share Link Created',
  share_link_deleted: 'Share Link Deleted',
  export_data: 'Data Exported',
  candidate_viewed: 'Candidate Viewed',
  intake_marked_received: 'Intake Marked Received',
  audit_export: 'Audit Log Exported',
  analytics_export: 'Analytics Exported',
  overdue_reminder_sent: 'Overdue Reminder Sent',
  gov_docs_overdue_reminder_sent: 'Gov Onboarding Docs Reminder Sent',
  demo_seed_created: 'Demo Records Added',
  demo_seed_removed: 'Demo Records Removed',
  locations_geocoded: 'Locations Mapped',
  analytics_layout_saved: 'Analytics Layout Saved',
  analytics_layout_reset: 'Analytics Layout Reset',
};

interface AuditEntry {
  id: number;
  userId: number | null;
  userEmail: string;
  userName: string | null;
  action: string;
  category: string;
  details: string | null;
  ipAddress: string | null;
  userAgent: string | null;
  createdAt: string;
  user: { name: string; email: string; role: string } | null;
}

export default function AuditLogPage() {
  const { data: session, status } = useSession() || {};
  const router = useRouter();
  const role = (session?.user as any)?.role ?? 'recruiter';
  const perms: string[] = (session?.user as any)?.permissions ?? [];

  const [logs, setLogs] = useState<AuditEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [total, setTotal] = useState(0);
  const [stats, setStats] = useState<{ category: string; count: number }[]>([]);

  // Cursor pagination: stack of cursors for pages we've navigated past
  const [cursorStack, setCursorStack] = useState<number[]>([]);
  const [nextCursor, setNextCursor] = useState<number | null>(null);

  // Filters
  const [filterCategory, setFilterCategory] = useState('');
  const [filterAction, setFilterAction] = useState('');
  const [filterFrom, setFilterFrom] = useState('');
  const [filterTo, setFilterTo] = useState('');
  const [userQuery, setUserQuery] = useState('');
  const [filterUser, setFilterUser] = useState('');
  const [expandedLog, setExpandedLog] = useState<number | null>(null);

  // Debounce the user search input
  useEffect(() => {
    const t = setTimeout(() => {
      const next = userQuery.trim();
      setFilterUser((prev) => {
        if (prev !== next) setCursorStack([]);
        return next;
      });
    }, 300);
    return () => clearTimeout(t);
  }, [userQuery]);

  useEffect(() => {
    if (status !== 'authenticated') return; // don't redirect on the transient empty-perms state during session load
    if (!perms.includes('view_audit_log')) {
      router.replace('/dashboard');
    }
  }, [perms, router, status]);

  const buildFilterParams = useCallback(() => {
    const params = new URLSearchParams();
    if (filterCategory) params.set('category', filterCategory);
    if (filterAction) params.set('action', filterAction);
    if (filterUser) params.set('user', filterUser);
    if (filterFrom) params.set('from', filterFrom);
    if (filterTo) params.set('to', filterTo);
    return params;
  }, [filterCategory, filterAction, filterUser, filterFrom, filterTo]);

  const fetchLogs = useCallback(async () => {
    setLoading(true);
    try {
      const params = buildFilterParams();
      const cursor = cursorStack.length > 0 ? cursorStack[cursorStack.length - 1] : null;
      if (cursor) params.set('cursor', String(cursor));

      const res = await fetch(`/api/admin/audit-log?${params}`);
      if (res.ok) {
        const data = await res.json();
        setLogs(data.logs || []);
        setTotal(data.total || 0);
        setNextCursor(data.nextCursor ?? null);
        setStats(data.stats || []);
      }
    } catch {
      toast.error('Failed to load audit logs');
    } finally {
      setLoading(false);
    }
  }, [buildFilterParams, cursorStack]);

  const handleExportCsv = () => {
    const params = buildFilterParams();
    params.set('format', 'csv');
    const a = document.createElement('a');
    a.href = `/api/admin/audit-log?${params}`;
    a.download = 'audit-log.csv';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    toast.success('Audit log export started');
  };

  useEffect(() => { fetchLogs(); }, [fetchLogs]);

  const parseDetails = (details: string | null) => {
    if (!details) return null;
    try {
      return JSON.parse(details);
    } catch {
      return details;
    }
  };

  const DETAIL_LABELS: Record<string, string> = {
    targetUserId: 'Target User',
    targetEmail: 'Target',
    invitedEmail: 'Invited',
    candidateId: 'Candidate ID',
    candidateName: 'Candidate',
    role: 'Role',
    newRole: 'New Role',
    oldRole: 'Previous Role',
    method: 'Method',
    reason: 'Reason',
    changes: 'Changes',
    permissions: 'Permissions',
    status: 'Status',
    oldStatus: 'Previous Status',
    newStatus: 'New Status',
    name: 'Name',
    from: 'Previous Type',
    to: 'New Type',
    filterType: 'Filter Type',
    label: 'Label',
    format: 'Format',
    count: 'Records',
  };

  const renderDetailValue = (key: string, value: any): React.ReactNode => {
    if (value === null || value === undefined) return <span className="text-gray-400">—</span>;
    if (key === 'changes' && Array.isArray(value)) {
      return (
        <div className="flex flex-wrap gap-1.5 mt-0.5">
          {value.map((change: string, i: number) => {
            const isArrow = change.includes('→');
            return (
              <span key={i} className={`inline-flex items-center text-xs px-2 py-0.5 rounded-full ${
                isArrow ? 'bg-amber-50 text-amber-700 border border-amber-200' : 'bg-blue-50 text-blue-700 border border-blue-200'
              }`}>
                {change}
              </span>
            );
          })}
        </div>
      );
    }
    if (key === 'permissions' && Array.isArray(value)) {
      return (
        <div className="flex flex-wrap gap-1 mt-0.5">
          {value.map((p: string, i: number) => (
            <span key={i} className="text-xs bg-gray-100 text-gray-600 px-1.5 py-0.5 rounded">
              {p.replace(/_/g, ' ')}
            </span>
          ))}
        </div>
      );
    }
    if (Array.isArray(value)) {
      return <span className="text-gray-700">{value.join(', ')}</span>;
    }
    if (typeof value === 'boolean') return <span className="text-gray-700">{value ? 'Yes' : 'No'}</span>;
    return <span className="text-gray-700">{String(value)}</span>;
  };

  const renderDetails = (details: any) => {
    if (!details) return null;
    if (typeof details === 'string') return <span className="text-gray-700">{details}</span>;
    if (typeof details !== 'object') return <span className="text-gray-700">{String(details)}</span>;

    const entries = Object.entries(details).filter(([k]) => k !== 'targetUserId');
    if (entries.length === 0) return null;

    return (
      <div className="space-y-1.5">
        {entries.map(([key, value]) => (
          <div key={key} className="flex gap-2">
            <span className="text-gray-400 text-xs w-24 flex-shrink-0 pt-0.5">{DETAIL_LABELS[key] || key.replace(/([A-Z])/g, ' $1').replace(/^./, s => s.toUpperCase())}</span>
            <div className="text-xs flex-1 min-w-0">{renderDetailValue(key, value)}</div>
          </div>
        ))}
      </div>
    );
  };

  return (
    <AppLayout>
      <div className="max-w-6xl mx-auto">
        <PageHeader
          title="Audit Log"
          subtitle={<>Complete activity trail for compliance and auditing · <span className="tabular-nums">{total}</span> events</>}
        />

        {/* Stats */}
        <div className="grid grid-cols-2 md:grid-cols-6 gap-3 mb-6">
          {Object.entries(CATEGORY_CONFIG).map(([key, cfg]) => {
            const stat = stats.find(s => s.category === key);
            const Icon = cfg.icon;
            return (
              <button
                key={key}
                onClick={() => {
                  setFilterCategory(filterCategory === key ? '' : key);
                  setCursorStack([]);
                }}
                className={`p-3 rounded-xl text-left transition-all ${
                  filterCategory === key ? 'ring-2 ring-[#1E2A45] bg-white' : 'bg-white hover:bg-gray-50'
                }`}
                style={{ boxShadow: 'var(--shadow-sm)' }}
              >
                <Icon className={`w-4 h-4 mb-1 ${cfg.color.split(' ')[1]}`} />
                <div className="text-lg font-bold text-gray-900">{stat?.count || 0}</div>
                <div className="text-xs text-gray-500">{cfg.label}</div>
              </button>
            );
          })}
        </div>

        {/* Filters */}
        <div className="flex flex-wrap items-center gap-3 mb-4">
          <div className="relative">
            <Search className="w-4 h-4 text-gray-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={userQuery}
              onChange={(e) => setUserQuery(e.target.value)}
              className="pl-8 pr-3 py-1.5 border border-gray-200 rounded-lg text-sm w-64"
              placeholder="Filter by user name or email…"
            />
          </div>
          <select
            value={filterAction}
            onChange={(e) => { setFilterAction(e.target.value); setCursorStack([]); }}
            className="px-3 py-1.5 border border-gray-200 rounded-lg text-sm bg-white"
          >
            <option value="">All Actions</option>
            {Object.entries(ACTION_LABELS).map(([k, v]) => (
              <option key={k} value={k}>{v}</option>
            ))}
          </select>
          <input
            type="date"
            value={filterFrom}
            onChange={(e) => { setFilterFrom(e.target.value); setCursorStack([]); }}
            className="px-3 py-1.5 border border-gray-200 rounded-lg text-sm"
            placeholder="From date"
          />
          <input
            type="date"
            value={filterTo}
            onChange={(e) => { setFilterTo(e.target.value); setCursorStack([]); }}
            className="px-3 py-1.5 border border-gray-200 rounded-lg text-sm"
            placeholder="To date"
          />
          {(filterCategory || filterAction || filterUser || userQuery || filterFrom || filterTo) && (
            <button
              onClick={() => {
                setFilterCategory(''); setFilterAction(''); setFilterFrom(''); setFilterTo('');
                setUserQuery(''); setFilterUser('');
                setCursorStack([]);
              }}
              className="px-3 py-1.5 text-sm text-gray-600 hover:text-gray-800"
            >
              Clear Filters
            </button>
          )}
          <button
            onClick={handleExportCsv}
            className="ml-auto flex items-center gap-1.5 px-3 py-1.5 text-sm border border-gray-200 rounded-lg bg-white hover:bg-gray-50 text-gray-700"
          >
            <Download className="w-4 h-4" /> Export CSV
          </button>
        </div>

        {/* Log entries */}
        {loading ? (
          <div className="bg-white rounded-xl overflow-hidden" style={{ boxShadow: 'var(--shadow-sm)' }}>
            <div className="divide-y divide-gray-100">
              {Array.from({ length: 8 }).map((_, i) => (
                <div key={i} className="flex items-center gap-3 p-3 animate-pulse">
                  <div className="w-8 h-8 rounded-lg bg-gray-100 flex-shrink-0" />
                  <div className="flex-1 space-y-2">
                    <div className="h-3 bg-gray-100 rounded w-1/3" />
                    <div className="h-2.5 bg-gray-100 rounded w-1/4" />
                  </div>
                  <div className="h-3 bg-gray-100 rounded w-24 flex-shrink-0" />
                </div>
              ))}
            </div>
          </div>
        ) : logs.length === 0 ? (
          <div className="text-center py-12 bg-white rounded-xl" style={{ boxShadow: 'var(--shadow-sm)' }}>
            <Search className="w-10 h-10 text-gray-300 mx-auto mb-3" />
            <p className="text-gray-500 text-sm">No audit events found</p>
          </div>
        ) : (
          <div className="bg-white rounded-xl overflow-hidden" style={{ boxShadow: 'var(--shadow-sm)' }}>
            <div className="divide-y divide-gray-100">
              {logs.map((log) => {
                const catCfg = CATEGORY_CONFIG[log.category] || CATEGORY_CONFIG.general;
                const CatIcon = catCfg.icon;
                const details = parseDetails(log.details);
                const isExpanded = expandedLog === log.id;

                return (
                  <div key={log.id}>
                    <div
                      className="flex items-center gap-3 p-3 hover:bg-gray-50 cursor-pointer transition-colors"
                      onClick={() => setExpandedLog(isExpanded ? null : log.id)}
                    >
                      <div className={`w-8 h-8 rounded-lg flex items-center justify-center flex-shrink-0 ${catCfg.color}`}>
                        <CatIcon className="w-4 h-4" />
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="text-sm font-medium text-gray-900">
                            {log.action === 'candidate_type_changed' && details && typeof details === 'object' && details.from && details.to
                              ? `Type changed: ${String(details.from).charAt(0).toUpperCase() + String(details.from).slice(1)} → ${String(details.to).charAt(0).toUpperCase() + String(details.to).slice(1)}`
                              : (ACTION_LABELS[log.action] || log.action)}
                          </span>
                          <span className={`text-xs px-1.5 py-0.5 rounded ${catCfg.color}`}>
                            {catCfg.label}
                          </span>
                        </div>
                        <div className="text-xs text-gray-500 truncate">
                          {log.userName || log.userEmail}
                          {details && typeof details === 'object' && details.targetEmail && ` → ${details.targetEmail}`}
                          {details && typeof details === 'object' && details.invitedEmail && ` → ${details.invitedEmail}`}
                        </div>
                      </div>
                      <div className="text-xs text-gray-400 flex-shrink-0">
                        {formatDateTime(log.createdAt)}
                      </div>
                    </div>
                    {isExpanded && (
                      <div className="px-14 pb-3 space-y-1">
                        <div className="text-xs space-y-0.5">
                          <div><span className="text-gray-500">Email:</span> <span className="text-gray-700">{log.userEmail}</span></div>
                          <div><span className="text-gray-500">IP:</span> <span className="text-gray-700">{log.ipAddress || 'N/A'}</span></div>
                          <div><span className="text-gray-500">User Agent:</span> <span className="text-gray-700 break-all">{log.userAgent || 'N/A'}</span></div>
                          {details && (
                            <div className="mt-2 bg-gray-50 rounded-lg p-3 border border-gray-100">
                              {renderDetails(details)}
                            </div>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Pagination */}
        {(cursorStack.length > 0 || nextCursor !== null) && (
          <div className="flex items-center justify-between mt-4">
            <div className="text-sm text-gray-500">
              Page {cursorStack.length + 1} ({total} events)
            </div>
            <div className="flex gap-2">
              <button
                onClick={() => setCursorStack((s) => s.slice(0, -1))}
                disabled={cursorStack.length === 0 || loading}
                className="flex items-center gap-1 px-3 py-1.5 text-sm border border-gray-200 rounded-lg disabled:opacity-50 hover:bg-gray-50"
              >
                <ChevronLeft className="w-4 h-4" /> Previous
              </button>
              <button
                onClick={() => { if (nextCursor !== null) setCursorStack((s) => [...s, nextCursor]); }}
                disabled={nextCursor === null || loading}
                className="flex items-center gap-1 px-3 py-1.5 text-sm border border-gray-200 rounded-lg disabled:opacity-50 hover:bg-gray-50"
              >
                Next <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}
      </div>
    </AppLayout>
  );
}