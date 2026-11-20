'use client';
import React, { useState, useEffect, useCallback } from 'react';
import { useSession } from 'next-auth/react';
import { useRouter } from 'next/navigation';
import AppLayout from '@/components/app-layout';
import {
  Users, UserPlus, Shield, Mail, Check, X, ChevronDown, ChevronUp,
  ToggleLeft, ToggleRight, Clock, Send, Trash2, Loader2, AlertTriangle,
  KeyRound, BellRing,
} from 'lucide-react';
import { toast } from 'sonner';
import { ALL_PERMISSIONS, DEFAULT_PERMISSIONS, getUserPermissions } from '@/lib/permissions';
import { formatDate, formatDateTime } from '@/lib/format';
import { PageHeader, PrimaryButton } from '@/components/primitives';

interface UserData {
  id: number;
  name: string;
  email: string;
  username: string | null;
  role: string;
  isActive: boolean;
  permissions: string[];
  lastTwoFaAt: string | null;
  lastLoginAt: string | null;
  createdAt: string;
  activityCount: number;
}

interface Invitation {
  id: number;
  email: string;
  role: string;
  token: string;
  permissions: string[];
  expiresAt: string;
  acceptedAt: string | null;
  createdAt: string;
  invitedBy: { name: string; email: string };
}

// Phase 64 (P1): shape written by serializeSendResult (lib/email/transport.ts).
type PlatformResponse = {
  transport?: string | null;
  httpStatus?: number | null;
  raw?: string | null;
  success?: boolean;
  error?: string | null;
  disabled?: boolean;
  skipped?: string[];
};

function parsePlatformResponse(value: string | null | undefined): PlatformResponse | null {
  if (!value) return null;
  try {
    const parsed = JSON.parse(value);
    if (!parsed || typeof parsed !== 'object') return null;
    return parsed as PlatformResponse;
  } catch {
    // Unparseable: surface the stored text verbatim rather than hiding it.
    return { raw: value };
  }
}

export default function AdminPage() {
  const { data: session, status } = useSession() || {};
  const router = useRouter();
  const role = (session?.user as any)?.role ?? 'recruiter';
  const perms: string[] = (session?.user as any)?.permissions ?? [];

  const [users, setUsers] = useState<UserData[]>([]);
  const [invitations, setInvitations] = useState<Invitation[]>([]);
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState<'users' | 'invitations' | 'email'>('users');
  const [expandedUser, setExpandedUser] = useState<number | null>(null);
  // §7.7: show ALL accounts with status badges; search + status filter are client-side.
  const [userSearch, setUserSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'inactive'>('all');

  // Email Health (Phase 2B §5.5) — admin-only card
  const [emailHealth, setEmailHealth] = useState<{
    sends: Array<{ id: number; triggerEvent?: string; toEmail?: string; subject?: string; sentAt?: string; status?: string; platformResponse?: string | null; candidatePublicId?: string | null; candidateName?: string | null }>;
    pendingCount: number;
  } | null>(null);
  const [emailHealthLoading, setEmailHealthLoading] = useState(false);
  const [resendingId, setResendingId] = useState<number | null>(null);

  // Push Alerts (ntfy) — admin-only card on the Email Health tab.
  const [pushStatus, setPushStatus] = useState<{
    configured: boolean;
    lastSend: { at: string; details?: string | null; test?: boolean } | null;
    lastFailure: { at: string; details?: string | null } | null;
  } | null>(null);
  const [pushTesting, setPushTesting] = useState(false);

  const fetchPushStatus = useCallback(async () => {
    try {
      const res = await fetch('/api/admin/push');
      if (res.ok) setPushStatus(await res.json());
    } catch {
      // status card is best-effort
    }
  }, []);

  const sendTestPush = async () => {
    setPushTesting(true);
    try {
      const res = await fetch('/api/admin/push', { method: 'POST' });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.ok) toast.success('Test alert sent — check your phone');
      else toast.error('Test alert failed — see last failure below');
      await fetchPushStatus();
    } catch {
      toast.error('Test alert failed');
    } finally {
      setPushTesting(false);
    }
  };

  const fetchEmailHealth = useCallback(async () => {
    setEmailHealthLoading(true);
    try {
      const res = await fetch('/api/admin/email-health');
      if (res.ok) setEmailHealth(await res.json());
      else toast.error('Failed to load email health');
    } catch {
      toast.error('Failed to load email health');
    } finally {
      setEmailHealthLoading(false);
    }
  }, []);

  useEffect(() => {
    if (activeTab === 'email' && role === 'admin') {
      fetchEmailHealth();
      fetchPushStatus();
    }
  }, [activeTab, role, fetchEmailHealth, fetchPushStatus]);

  const handleResend = async (id: number) => {
    if (resendingId) return;
    setResendingId(id);
    try {
      const res = await fetch('/api/admin/email-health/resend', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id }),
      });
      if (res.ok) {
        toast.success('Email resent');
        fetchEmailHealth();
      } else {
        const d = await res.json().catch(() => null);
        toast.error(d?.error || 'Resend failed');
      }
    } catch {
      toast.error('Resend failed');
    } finally {
      setResendingId(null);
    }
  };

  // Invite form state
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState('recruiter');
  const [invitePerms, setInvitePerms] = useState<string[]>(DEFAULT_PERMISSIONS['recruiter']);
  const [sendingInvite, setSendingInvite] = useState(false);
  const [showInviteForm, setShowInviteForm] = useState(false);

  useEffect(() => {
    if (status !== 'authenticated') return; // don't redirect on the transient empty-perms state during session load
    if (!perms.includes('manage_users')) {
      router.replace('/candidates');
    }
  }, [perms, router, status]);

  const fetchData = useCallback(async () => {
    try {
      const [usersRes, invitesRes] = await Promise.all([
        fetch('/api/admin/users'),
        fetch('/api/admin/invitations'),
      ]);
      if (usersRes.ok) {
        const data = await usersRes.json();
        setUsers(data.users || []);
      }
      if (invitesRes.ok) {
        const data = await invitesRes.json();
        setInvitations(data.invitations || []);
      }
    } catch {
      toast.error('Failed to load data');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { fetchData(); }, [fetchData]);

  const handleRoleChange = async (userId: number, newRole: string) => {
    try {
      const res = await fetch('/api/admin/users', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId, role: newRole, permissions: DEFAULT_PERMISSIONS[newRole] }),
      });
      if (res.ok) {
        toast.success('Role updated');
        fetchData();
      } else {
        const data = await res.json();
        toast.error(data?.error || 'Failed to update role');
      }
    } catch {
      toast.error('Failed to update role');
    }
  };

  const handleToggleActive = async (userId: number, currentActive: boolean) => {
    try {
      const res = await fetch('/api/admin/users', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId, isActive: !currentActive }),
      });
      if (res.ok) {
        toast.success(currentActive ? 'User deactivated' : 'User activated');
        fetchData();
      } else {
        const data = await res.json();
        toast.error(data?.error || 'Failed to update');
      }
    } catch {
      toast.error('Failed to update');
    }
  };

  const handleUpdatePermissions = async (userId: number, permissions: string[]) => {
    try {
      const res = await fetch('/api/admin/users', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId, permissions }),
      });
      if (res.ok) {
        toast.success('Permissions updated');
        fetchData();
      } else {
        const data = await res.json();
        toast.error(data?.error || 'Failed to update');
      }
    } catch {
      toast.error('Failed to update permissions');
    }
  };

  const handleSendInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!inviteEmail) return;
    setSendingInvite(true);
    try {
      const res = await fetch('/api/admin/invitations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: inviteEmail, role: inviteRole, permissions: invitePerms }),
      });
      if (res.ok) {
        toast.success(`Invitation sent to ${inviteEmail}`);
        setInviteEmail('');
        setShowInviteForm(false);
        fetchData();
      } else {
        const data = await res.json();
        toast.error(data?.error || 'Failed to send invitation');
      }
    } catch {
      toast.error('Failed to send invitation');
    } finally {
      setSendingInvite(false);
    }
  };

  const handleResetPassword = async (userId: number, userName: string) => {
    if (!confirm(`Are you sure you want to reset the password for ${userName}? A temporary password will be emailed to them.`)) return;
    try {
      const res = await fetch('/api/admin/users', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId, action: 'reset_password' }),
      });
      if (res.ok) {
        toast.success(`Password reset. Temporary password emailed to ${userName}.`);
      } else {
        const data = await res.json();
        toast.error(data?.error || 'Failed to reset password');
      }
    } catch {
      toast.error('Failed to reset password');
    }
  };

  const handleDeleteInvite = async (id: number) => {
    try {
      const res = await fetch(`/api/admin/invitations?id=${id}`, { method: 'DELETE' });
      if (res.ok) {
        toast.success('Invitation revoked');
        fetchData();
      }
    } catch {
      toast.error('Failed to revoke');
    }
  };

  // §7.7: hard user delete removed — the API's DELETE method no longer exists.
  // Deactivation is the supported way to retire an account.

  const currentUserId = parseInt((session?.user as any)?.id || '0');

  // Phase 43 §1 client mirror of the server last-admin guard (server is
  // authoritative; this only pre-empts a guaranteed 409 with clear feedback).
  // Effective perms = stored array if non-empty, else role defaults (getUserPermissions).
  const adminHolders = users.filter(
    (x) => x.isActive && getUserPermissions(x.role, (x.permissions as string[]) || []).includes('manage_users')
  );
  const isLastAdmin = (u: UserData) =>
    adminHolders.length <= 1 && adminHolders.some((h) => h.id === u.id);
  const SELF_DEACTIVATE_MSG = 'Cannot deactivate your own account. Another administrator must do this.';
  const LAST_ADMIN_MSG =
    'Rejected: this is the last active user with Manage Users. Grant Manage Users to another active user first.';

  // §7.7: dormant = active account whose last sign-in (or creation, if never
  // signed in) is more than 30 days ago.
  const DORMANT_MS = 30 * 24 * 60 * 60 * 1000;
  const isDormant = (u: UserData) => {
    if (!u.isActive) return false;
    const ref = u.lastLoginAt ? new Date(u.lastLoginAt).getTime() : new Date(u.createdAt).getTime();
    return Date.now() - ref > DORMANT_MS;
  };
  const visibleUsers = users.filter(u => {
    if (statusFilter === 'active' && !u.isActive) return false;
    if (statusFilter === 'inactive' && u.isActive) return false;
    const q = userSearch.trim().toLowerCase();
    if (!q) return true;
    return (
      (u.name || '').toLowerCase().includes(q) ||
      (u.email || '').toLowerCase().includes(q) ||
      (u.username || '').toLowerCase().includes(q)
    );
  });

  if (loading) {
    return (
      <AppLayout>
        {/* §8.2: skeleton, not a spinner */}
        <div className="max-w-6xl mx-auto animate-pulse space-y-3">
          <div className="h-8 w-56 bg-gray-200 rounded" />
          <div className="h-4 w-72 bg-gray-100 rounded" />
          {[0, 1, 2, 3].map(i => (
            <div key={i} className="h-16 bg-gray-100 rounded-xl" />
          ))}
        </div>
      </AppLayout>
    );
  }

  return (
    <AppLayout>
      <div className="max-w-6xl mx-auto">
        <PageHeader
          title="User Administration"
          subtitle="Manage users, roles, permissions, and invitations"
          actions={perms.includes('manage_users') ? (
            <PrimaryButton onClick={() => setShowInviteForm(!showInviteForm)}>
              <UserPlus className="w-4 h-4" />
              Invite User
            </PrimaryButton>
          ) : undefined}
        />

        {/* Invite Form */}
        {showInviteForm && (
          <div className="bg-white rounded-xl p-6 mb-6" style={{ boxShadow: 'var(--shadow-md)' }}>
            <h3 className="font-heading text-lg font-semibold mb-4">Send Invitation</h3>
            <form onSubmit={handleSendInvite} className="space-y-4">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Email Address</label>
                  <input
                    type="email"
                    value={inviteEmail}
                    onChange={(e) => setInviteEmail(e.target.value)}
                    className="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-[#1E2A45]/20"
                    placeholder="user@company.com"
                    required
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Role</label>
                  <select
                    value={inviteRole}
                    onChange={(e) => {
                      setInviteRole(e.target.value);
                      setInvitePerms(DEFAULT_PERMISSIONS[e.target.value] || []);
                    }}
                    className="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-[#1E2A45]/20 bg-white"
                  >
                    <option value="recruiter">Recruiter</option>
                    <option value="manager">Manager</option>
                    <option value="security">Security</option>
                    <option value="admin">Admin</option>
                  </select>
                </div>
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">Permissions</label>
                <div className="grid grid-cols-2 md:grid-cols-3 gap-2">
                  {ALL_PERMISSIONS.map((perm) => (
                    <label key={perm.key} className="flex items-center gap-2 text-sm cursor-pointer">
                      <input
                        type="checkbox"
                        checked={invitePerms.includes(perm.key)}
                        onChange={(e) => {
                          if (e.target.checked) {
                            setInvitePerms([...invitePerms, perm.key]);
                          } else {
                            setInvitePerms(invitePerms.filter(p => p !== perm.key));
                          }
                        }}
                        className="rounded border-gray-300"
                      />
                      <span className="text-gray-700">{perm.label}</span>
                    </label>
                  ))}
                </div>
              </div>
              <div className="flex justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setShowInviteForm(false)}
                  className="px-4 py-2 text-sm text-gray-600 hover:text-gray-800"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={sendingInvite}
                  className="flex items-center gap-2 px-4 py-2 bg-[#1E2A45] text-white rounded-lg text-sm font-medium hover:bg-[#2a3a5a] disabled:opacity-50"
                >
                  <Send className="w-4 h-4" />
                  {sendingInvite ? 'Sending...' : 'Send Invitation'}
                </button>
              </div>
            </form>
          </div>
        )}

        {/* Tabs */}
        <div className="flex gap-1 mb-6 bg-gray-100 p-1 rounded-lg w-fit">
          <button
            onClick={() => setActiveTab('users')}
            className={`px-4 py-2 rounded-md text-sm font-medium transition-colors ${
              activeTab === 'users' ? 'bg-white text-[#1E2A45] shadow-sm' : 'text-gray-500 hover:text-gray-700'
            }`}
          >
            <Users className="w-4 h-4 inline mr-1.5" />
            Users ({users.length})
          </button>
          <button
            onClick={() => setActiveTab('invitations')}
            className={`px-4 py-2 rounded-md text-sm font-medium transition-colors ${
              activeTab === 'invitations' ? 'bg-white text-[#1E2A45] shadow-sm' : 'text-gray-500 hover:text-gray-700'
            }`}
          >
            <Mail className="w-4 h-4 inline mr-1.5" />
            Invitations ({invitations.length})
          </button>
          {role === 'admin' && (
            <button
              onClick={() => setActiveTab('email')}
              className={`px-4 py-2 rounded-md text-sm font-medium transition-colors ${
                activeTab === 'email' ? 'bg-white text-[#1E2A45] shadow-sm' : 'text-gray-500 hover:text-gray-700'
              }`}
            >
              <Send className="w-4 h-4 inline mr-1.5" />
              Email Health
            </button>
          )}
        </div>

        {/* Users Tab */}
        {activeTab === 'users' && (
          <div className="space-y-3">
            {/* §7.7: search + status filter toolbar */}
            <div className="flex flex-col sm:flex-row gap-2 sm:items-center">
              <input
                type="text"
                value={userSearch}
                onChange={(e) => setUserSearch(e.target.value)}
                placeholder="Search by name or email…"
                className="w-full sm:w-72 px-3 py-2 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-[#1E2A45]/20"
              />
              <div className="flex gap-1 bg-gray-100 p-1 rounded-lg w-fit">
                {(['all', 'active', 'inactive'] as const).map(f => (
                  <button
                    key={f}
                    onClick={() => setStatusFilter(f)}
                    className={`px-3 py-1.5 rounded-md text-xs font-medium capitalize transition-colors ${
                      statusFilter === f ? 'bg-white text-[#1E2A45] shadow-sm' : 'text-gray-500 hover:text-gray-700'
                    }`}
                  >
                    {f}
                  </button>
                ))}
              </div>
              <span className="text-xs text-gray-400 sm:ml-auto">{visibleUsers.length} of {users.length} accounts</span>
            </div>
            {visibleUsers.length === 0 && (
              <div className="text-center py-10 text-sm text-gray-400 bg-white rounded-xl" style={{ boxShadow: 'var(--shadow-sm)' }}>
                No accounts match this search/filter.
              </div>
            )}
            {visibleUsers.map((u) => (
              <div key={u.id} className={`bg-white rounded-xl overflow-hidden ${u.isActive ? '' : 'opacity-75'}`} style={{ boxShadow: 'var(--shadow-sm)' }}>
                <div
                  className="flex items-center justify-between p-4 cursor-pointer hover:bg-gray-50 transition-colors"
                  onClick={() => setExpandedUser(expandedUser === u.id ? null : u.id)}
                >
                  <div className="flex items-center gap-4">
                    <div className={`w-10 h-10 rounded-full flex items-center justify-center text-white text-sm font-semibold ${
                      u.role === 'admin' ? 'bg-purple-600' : u.role === 'security' ? 'bg-[#1E2A45]' : 'bg-emerald-600'
                    }`}>
                      {u.name?.charAt(0)?.toUpperCase() || '?'}
                    </div>
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="font-medium text-sm text-gray-900">{u.name}</span>
                        {u.id === currentUserId && (
                          <span className="text-xs bg-blue-100 text-blue-700 px-2 py-0.5 rounded-full">You</span>
                        )}
                        <span className={`text-xs font-medium px-2 py-0.5 rounded-full ${
                          u.isActive ? 'bg-green-100 text-green-700' : 'bg-gray-200 text-gray-600'
                        }`}>
                          {u.isActive ? 'Active' : 'Inactive'}
                        </span>
                        {isDormant(u) && (
                          <span className="text-xs font-medium px-2 py-0.5 rounded-full bg-amber-100 text-amber-700" title="No sign-in in the last 30 days">
                            Dormant 30+ days
                          </span>
                        )}
                      </div>
                      <div className="text-xs text-gray-500">
                        {/* §7.7: show the email once — the username only appears when it differs */}
                        {u.username && u.username !== u.email && <span className="text-gray-700 font-medium">{u.username}</span>}
                        {u.username && u.username !== u.email && ' · '}
                        {u.email}
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-4">
                    <span className={`text-xs font-medium px-2.5 py-1 rounded-full capitalize ${
                      u.role === 'admin' ? 'bg-purple-100 text-purple-700'
                        : u.role === 'security' ? 'bg-blue-100 text-blue-700'
                        : 'bg-emerald-100 text-emerald-700'
                    }`}>
                      {u.role}
                    </span>
                    <div className="text-xs text-gray-400">
                      {u.lastLoginAt ? `Last login: ${formatDate(u.lastLoginAt)}` : 'Never logged in'}
                    </div>
                    {expandedUser === u.id ? <ChevronUp className="w-4 h-4 text-gray-400" /> : <ChevronDown className="w-4 h-4 text-gray-400" />}
                  </div>
                </div>

                {expandedUser === u.id && (
                  <div className="border-t border-gray-100 p-4 bg-gray-50/50">
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
                      {/* User Info */}
                      <div>
                        <h4 className="text-xs font-semibold text-gray-500 uppercase mb-2">Account Details</h4>
                        <div className="space-y-1.5 text-sm">
                          <div className="flex justify-between">
                            <span className="text-gray-500">Username</span>
                            <span className="text-gray-900">{u.username || '—'}</span>
                          </div>
                          <div className="flex justify-between">
                            <span className="text-gray-500">Created</span>
                            <span className="text-gray-900">{formatDate(u.createdAt)}</span>
                          </div>
                          <div className="flex justify-between">
                            <span className="text-gray-500">Last 2FA</span>
                            <span className="text-gray-900">{u.lastTwoFaAt ? formatDateTime(u.lastTwoFaAt) : 'Never'}</span>
                          </div>
                          <div className="flex justify-between">
                            <span className="text-gray-500">Audit Events</span>
                            <span className="text-gray-900">{u.activityCount}</span>
                          </div>
                        </div>
                      </div>

                      {/* Role & Status */}
                      {perms.includes('manage_users') && (
                        <div>
                          <h4 className="text-xs font-semibold text-gray-500 uppercase mb-2">Role & Status</h4>
                          {isLastAdmin(u) && (
                            <p className="text-xs text-slate-600 mb-2">Last active user with Manage Users — role change, deactivation and removal of Manage Users are blocked.</p>
                          )}
                          <div className="space-y-3">
                            <div>
                              <label className="block text-xs text-gray-500 mb-1">Role</label>
                              <select
                                value={u.role}
                                onChange={(e) => {
                                  if (isLastAdmin(u) && e.target.value !== 'admin') { toast.error(LAST_ADMIN_MSG); return; }
                                  handleRoleChange(u.id, e.target.value);
                                }}
                                className="w-full px-3 py-1.5 border border-gray-200 rounded-lg text-sm bg-white"
                              >
                                <option value="recruiter">Recruiter</option>
                                <option value="manager">Manager</option>
                                <option value="security">Security</option>
                                <option value="admin">Admin</option>
                              </select>
                            </div>
                            <button
                              onClick={() => {
                                if (u.isActive && u.id === currentUserId) { toast.error(SELF_DEACTIVATE_MSG); return; }
                                if (u.isActive && isLastAdmin(u)) { toast.error(LAST_ADMIN_MSG); return; }
                                handleToggleActive(u.id, u.isActive);
                              }}
                              disabled={u.isActive && (u.id === currentUserId || isLastAdmin(u))}
                              title={u.isActive && u.id === currentUserId ? SELF_DEACTIVATE_MSG : undefined}
                              className={`flex items-center gap-2 text-sm font-medium px-3 py-1.5 rounded-lg w-full justify-center disabled:opacity-50 disabled:cursor-not-allowed ${
                                u.isActive
                                  ? 'bg-red-50 text-red-700 hover:bg-red-100'
                                  : 'bg-green-50 text-green-700 hover:bg-green-100'
                              }`}
                            >
                              {u.isActive ? <ToggleRight className="w-4 h-4" /> : <ToggleLeft className="w-4 h-4" />}
                              {u.isActive ? 'Deactivate Account' : 'Approve & Activate'}
                            </button>
                            <button
                              onClick={() => handleResetPassword(u.id, u.name)}
                              className="flex items-center gap-2 text-sm font-medium px-3 py-1.5 rounded-lg w-full justify-center bg-amber-50 text-amber-700 hover:bg-amber-100"
                            >
                              <KeyRound className="w-4 h-4" />
                              Reset Password
                            </button>
                          </div>
                        </div>
                      )}

                      {/* Permissions */}
                      {perms.includes('manage_users') && (
                        <div>
                          <h4 className="text-xs font-semibold text-gray-500 uppercase mb-2">Permissions</h4>
                          <div className="space-y-1.5">
                            {ALL_PERMISSIONS.map((perm) => {
                              const perms = (u.permissions as string[]) || [];
                              const has = perms.includes(perm.key);
                              // 3b ruling: admins hold census access by role (role-first grant in
                              // /api/admin/census); the stored flag is non-authoritative for them.
                              const censusByRole = perm.key === 'view_census' && u.role === 'admin';
                              return (
                                <label key={perm.key} className={`flex items-center gap-2 text-xs ${censusByRole ? 'cursor-default' : 'cursor-pointer'}`}>
                                  <input
                                    type="checkbox"
                                    checked={censusByRole ? true : has}
                                    onChange={(e) => {
                                      if (!e.target.checked && perm.key === 'manage_users' && isLastAdmin(u)) { toast.error(LAST_ADMIN_MSG); return; }
                                      const newPerms = e.target.checked
                                        ? [...perms, perm.key]
                                        : perms.filter(p => p !== perm.key);
                                      handleUpdatePermissions(u.id, newPerms);
                                    }}
                                    className="rounded border-gray-300 disabled:opacity-50"
                                    disabled={censusByRole || (perm.key === 'manage_users' && has && isLastAdmin(u))}
                                  />
                                  <span className={has || censusByRole ? 'text-gray-900' : 'text-gray-500'}>{perm.label}</span>
                                  {censusByRole && (
                                    <span className="text-slate-500">— held by role; admins have census access regardless of this flag</span>
                                  )}
                                </label>
                              );
                            })}
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}

        {/* Invitations Tab */}
        {activeTab === 'invitations' && (
          <div className="bg-white rounded-xl overflow-hidden" style={{ boxShadow: 'var(--shadow-sm)' }}>
            {invitations.length === 0 ? (
              <div className="text-center py-12">
                <Mail className="w-10 h-10 text-gray-300 mx-auto mb-3" />
                <p className="text-gray-500 text-sm">No invitations sent yet</p>
              </div>
            ) : (
              <div className="divide-y divide-gray-100">
                {invitations.map((inv) => {
                  const isPending = !inv.acceptedAt && new Date(inv.expiresAt) > new Date();
                  const isExpired = !inv.acceptedAt && new Date(inv.expiresAt) <= new Date();
                  const isAccepted = !!inv.acceptedAt;
                  return (
                    <div key={inv.id} className="p-4 flex items-center justify-between">
                      <div className="flex items-center gap-3">
                        <div className={`w-8 h-8 rounded-full flex items-center justify-center ${
                          isAccepted ? 'bg-green-100' : isExpired ? 'bg-red-100' : 'bg-amber-100'
                        }`}>
                          {isAccepted ? <Check className="w-4 h-4 text-green-600" /> :
                           isExpired ? <X className="w-4 h-4 text-red-600" /> :
                           <Clock className="w-4 h-4 text-amber-600" />}
                        </div>
                        <div>
                          <div className="text-sm font-medium text-gray-900">{inv.email}</div>
                          <div className="text-xs text-gray-500">
                            <span className="capitalize">{inv.role}</span> · Invited by {inv.invitedBy?.name} · {formatDate(inv.createdAt)}
                          </div>
                        </div>
                      </div>
                      <div className="flex items-center gap-3">
                        <span className={`text-xs font-medium px-2 py-0.5 rounded-full ${
                          isAccepted ? 'bg-green-100 text-green-700'
                            : isExpired ? 'bg-red-100 text-red-700'
                            : 'bg-amber-100 text-amber-700'
                        }`}>
                          {isAccepted ? 'Accepted' : isExpired ? 'Expired' : 'Pending'}
                        </span>
                        {isPending && perms.includes('manage_users') && (
                          <button
                            onClick={() => handleDeleteInvite(inv.id)}
                            className="text-gray-400 hover:text-red-600 transition-colors"
                            title="Revoke invitation"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* Email Health Tab — Phase 2B §5.5 (admin-only) */}
        {activeTab === 'email' && role === 'admin' && (
          <div className="space-y-4">
            {/* Push Alerts card (ntfy) — status + audited test button. The topic
                itself is a secret and is never shown here. */}
            <div className="bg-white rounded-xl p-4" style={{ boxShadow: 'var(--shadow-sm)' }}>
              <div className="flex items-start justify-between gap-3 flex-wrap">
                <div className="flex items-start gap-3">
                  <BellRing className="w-5 h-5 text-[#1E2A45] mt-0.5" strokeWidth={1.75} />
                  <div>
                    <p className="font-heading font-semibold text-[#1E2A45] text-sm">Push alerts</p>
                    <p className="text-xs text-gray-500 mt-0.5">
                      Real-time phone alerts via the ntfy app. Email remains the channel of record — pushes are best-effort.
                    </p>
                    <div className="mt-2 flex items-center gap-2 flex-wrap text-xs">
                      <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border ${pushStatus?.configured ? 'border-emerald-300 text-emerald-700' : 'border-amber-300 text-amber-700'}`}>
                        {pushStatus ? (pushStatus.configured ? 'Configured' : 'Not configured') : '…'}
                      </span>
                      {pushStatus?.lastSend && (
                        <span className="text-gray-500">
                          Last send: {new Date(pushStatus.lastSend.at).toLocaleString('en-US', { timeZone: 'America/New_York' })}{pushStatus.lastSend.test ? ' (test)' : ''}
                        </span>
                      )}
                      {pushStatus?.lastFailure && (
                        <span className="text-red-600">
                          Last failure: {new Date(pushStatus.lastFailure.at).toLocaleString('en-US', { timeZone: 'America/New_York' })}
                        </span>
                      )}
                    </div>
                  </div>
                </div>
                <button
                  onClick={sendTestPush}
                  disabled={pushTesting || !pushStatus?.configured}
                  className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg border border-[#1E2A45] text-[#1E2A45] text-xs font-semibold hover:bg-[#1E2A45] hover:text-white transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  {pushTesting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <BellRing className="w-3.5 h-3.5" strokeWidth={1.75} />}
                  Send test alert
                </button>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="bg-white rounded-xl p-4" style={{ boxShadow: 'var(--shadow-sm)' }}>
                <p className="text-xs text-gray-500 mb-1">Recent sends (last 50)</p>
                <p className="font-heading text-2xl font-bold text-[#1E2A45]">{emailHealth?.sends?.length ?? '—'}</p>
              </div>
              <div className="bg-white rounded-xl p-4" style={{ boxShadow: 'var(--shadow-sm)' }}>
                <p className="text-xs text-gray-500 mb-1">Pending in queue</p>
                <p className="font-heading text-2xl font-bold text-[#1E2A45]">{emailHealth?.pendingCount ?? '—'}</p>
              </div>
            </div>

            <div className="bg-white rounded-xl overflow-hidden" style={{ boxShadow: 'var(--shadow-sm)' }}>
              {emailHealthLoading && !emailHealth ? (
                <div className="p-4 animate-pulse space-y-3">
                  {[0, 1, 2, 3].map(i => (
                    <div key={i} className="h-10 bg-gray-100 rounded-lg" />
                  ))}
                </div>
              ) : !emailHealth || emailHealth.sends.length === 0 ? (
                <div className="text-center py-12">
                  <Send className="w-10 h-10 text-gray-300 mx-auto mb-3" />
                  <p className="text-gray-500 text-sm">No emails sent yet</p>
                </div>
              ) : (
                <div className="divide-y divide-gray-100">
                  {emailHealth.sends.map((e) => {
                    const failed = !!e.status && e.status !== 'sent';
                    return (
                      <div key={e.id} className={`p-4 flex items-center justify-between gap-3 ${failed ? 'bg-red-50' : ''}`}>
                        <div className="min-w-0 flex-1">
                          <div className={`text-sm font-medium truncate ${failed ? 'text-red-700' : 'text-gray-900'}`}>{e.subject || '(no subject)'}</div>
                          <div className={`text-xs truncate ${failed ? 'text-red-600/80' : 'text-gray-500'}`}>
                            To: {e.toEmail || '—'}
                            {e.candidateName ? ` · ${e.candidateName}` : ''}
                            {e.triggerEvent ? ` · ${e.triggerEvent}` : ''}
                            {failed ? ` · ${e.status}` : ''}
                          </div>
                          {/* Phase 64 (P1): platform response (httpStatus + truncated raw) */}
                          {(() => {
                            const pr = parsePlatformResponse(e.platformResponse);
                            if (!pr) {
                              return <div className="text-[11px] text-gray-400 mt-1">Response: not captured</div>;
                            }
                            return (
                              <details className="mt-1">
                                <summary className={`text-[11px] cursor-pointer select-none ${failed ? 'text-red-600/80' : 'text-gray-500'}`}>
                                  Response: {pr.transport ?? '—'} · HTTP {pr.httpStatus ?? '—'}
                                  {pr.disabled ? ' · disabled' : ''}{pr.skipped ? ' · skipped' : ''}
                                </summary>
                                <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap break-all rounded border border-gray-200 bg-gray-50 p-2 text-[11px] leading-snug text-gray-700 font-mono">{pr.raw ?? (pr.error ? `error: ${pr.error}` : '(empty body)')}</pre>
                              </details>
                            );
                          })()}
                        </div>
                        <div className="flex items-center gap-3 flex-shrink-0">
                          <span className={`text-xs font-medium px-2 py-0.5 rounded-full ${failed ? 'bg-red-100 text-red-700' : 'bg-green-100 text-green-700'}`}>
                            {failed ? 'Failed' : 'Sent'}
                          </span>
                          <span className="text-xs text-gray-400">
                            {e.sentAt ? formatDateTime(e.sentAt) : ''}
                          </span>
                          <button
                            onClick={() => handleResend(e.id)}
                            disabled={resendingId !== null}
                            className="flex items-center gap-1 text-xs font-medium text-[#1E2A45] border border-gray-200 rounded-lg px-2.5 py-1.5 hover:bg-gray-50 transition-colors disabled:opacity-50"
                            title="Resend this email"
                          >
                            {resendingId === e.id ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                            Resend
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </AppLayout>
  );
}