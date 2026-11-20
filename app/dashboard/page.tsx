'use client';
import React, { useEffect, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import { useSession } from 'next-auth/react';
import { useRouter } from 'next/navigation';
import AppLayout from '@/components/app-layout';
import { usePreviewRole } from '@/components/preview-role-context';
import { PageHeader } from '@/components/primitives';
import { AlertTriangle, ArrowRight } from 'lucide-react';

const CandidateMap = dynamic(() => import('@/components/candidate-map'), {
  ssr: false,
  loading: () => <div className="h-[380px] rounded-lg bg-black/[0.02] animate-pulse" />,
});

const CLEARANCE_COLORS: Record<string, string> = {
  'Top Secret/SCI': 'bg-purple-500',
  'TS/SCI': 'bg-purple-500',
  'Top Secret': 'bg-blue-500',
  'Secret': 'bg-emerald-500',
  'Confidential': 'bg-amber-500',
  'Public Trust': 'bg-gray-500',
  'default': 'bg-gray-400',
};

export default function DashboardPage() {
  const { status } = useSession() || {};
  const router = useRouter();
  // Phase 42: effective perms = previewed role defaults while an admin previews
  // (memoised in the provider); real session perms otherwise.
  const { effectivePerms: perms } = usePreviewRole();
  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const fetchedRef = useRef(false);

  useEffect(() => {
    if (status !== 'authenticated') return; // don't redirect on the transient empty-perms state during session load
    if (!perms.includes('view_analytics')) {
      router.replace(perms.includes('view_recruiter_view') || perms.includes('view_manager_view') ? '/share' : '/candidates');
      return;
    }
    if (fetchedRef.current) return;
    fetchedRef.current = true;
    fetch('/api/dashboard').then(r => r?.json?.())
      .then(d => setData(d))
      .catch(() => {})
      .finally(() => setLoading(false));
  }, [perms, router, status]);

  if (!perms.includes('view_analytics')) return null;

  const total = data?.totalCandidates ?? 0;
  const clearanceRows = data?.clearanceBreakdown ?? [];
  const maxClearance = clearanceRows.reduce((m: number, r: any) => Math.max(m, r.total), 0) || 1;

  // Phase 7 (R5): "Needs attention" is built ONLY from the API's overdueCandidates
  // list, which is computed server-side from the ONE shared rule (lib/overdue.ts).
  const needsAttention: { id: number; name: string; reason: string }[] = [];
  for (const c of (data?.overdueCandidates ?? [])) {
    const days = typeof c?.daysSinceSent === 'number' ? c.daysSinceSent : 0;
    // Phase 74: the API names each rule the candidate is overdue under; join them.
    const reason = Array.isArray(c?.reasons) && c.reasons.length > 0
      ? c.reasons.join(' · ')
      : `Security docs sent ${days}d ago, not received`;
    needsAttention.push({ id: c.id, name: `${c.firstName} ${c.lastName}`, reason });
  }
  const attentionRows = needsAttention.slice(0, 5);

  const metrics = [
    { label: 'Total Candidates', value: total, accent: 'text-[#1E2A45]' },
    { label: 'Completed · 10 days', value: data?.completedLast10Days ?? 0, accent: 'text-emerald-600' },
    { label: 'Active Contracts', value: data?.uniqueContracts ?? 0, accent: 'text-blue-600' },
    {
      label: 'Awaiting Documents',
      value: data?.awaitingDocuments ?? 0,
      accent: (data?.awaitingDocuments ?? 0) > 0 ? 'text-amber-600' : 'text-[#1E2A45]',
      tip: 'Counts non-deleted, non-archived, non-cleared candidates where the "Security documents sent to candidate" milestone is dated and "Security documents received by Security" is not.',
    },
  ] as Array<{ label: string; value: number; accent: string; tip?: string }>;

  return (
    <AppLayout bgColor="#FFFFFF">
      <div className="max-w-6xl mx-auto px-2 sm:px-4 py-2 pb-12">
        <PageHeader title="Dashboard" subtitle="Real-time pipeline snapshot" />

        {loading ? (
          <div className="space-y-6">
            <div className="h-[72px] bg-black/[0.03] rounded-lg animate-pulse" />
            <div className="h-40 bg-black/[0.03] rounded-lg animate-pulse" />
          </div>
        ) : (
          <>
            {/* KPI strip — §2a: one compact row, 22px tabular numbers, ≤72px tall */}
            <div className="flex border-y border-gray-200/70 divide-x divide-gray-200/70 max-h-[76px]">
              {metrics.map((m) => (
                <div key={m.label} className="flex-1 min-w-0 py-4 px-5 first:pl-1" title={m.tip}>
                  <p className={`font-heading text-[22px] font-bold tabular-nums leading-tight ${m.accent}`}>{m.value}</p>
                  <p className="text-[10.5px] font-medium uppercase tracking-wider text-gray-400 mt-0.5 truncate">{m.label}</p>
                </div>
              ))}
            </div>

            {/* Needs attention — §2c: name · reason · link, max 5 rows */}
            <section className="mt-8">
              <div className="flex items-center gap-2 mb-2">
                <AlertTriangle className="w-3.5 h-3.5 text-amber-500" />
                <h2 className="font-heading text-sm font-semibold text-[#1E2A45]">Needs attention</h2>
                {needsAttention.length > 0 && (
                  <span className="text-xs font-medium text-gray-400 tabular-nums">{needsAttention.length}</span>
                )}
              </div>
              {attentionRows.length === 0 ? (
                <p className="text-xs text-gray-400 py-2 border-t border-gray-200/70">Nothing needs attention.</p>
              ) : (
                <div className="divide-y divide-gray-200/70 border-t border-gray-200/70">
                  {attentionRows.map((r) => (
                    <div
                      key={r.id}
                      onClick={() => router.push(`/candidates/${r.id}`)}
                      className="group flex items-center gap-3 py-2 cursor-pointer"
                    >
                      <span className="text-[13px] font-medium text-[#1E2A45] group-hover:text-amber-700 transition-colors w-44 truncate">{r.name}</span>
                      <span className="text-[13px] text-gray-400 flex-1 truncate">{r.reason}</span>
                      <ArrowRight className="w-3.5 h-3.5 text-gray-300 opacity-0 group-hover:opacity-100 group-hover:translate-x-0.5 transition-all flex-shrink-0" />
                    </div>
                  ))}
                </div>
              )}
            </section>

            {/* Clearance bars — full width */}
            <section className="mt-8">
              <div className="flex items-baseline justify-between mb-3">
                <h2 className="font-heading text-sm font-semibold text-[#1E2A45]">By Clearance Type</h2>
                <span className="text-xs text-gray-400 tabular-nums">{total} total</span>
              </div>
              {clearanceRows.length > 0 ? (
                <div className="space-y-3 max-w-2xl">
                  {clearanceRows.map((row: any) => {
                    const fill = CLEARANCE_COLORS[row.type] || CLEARANCE_COLORS['default'];
                    const typePct = total > 0 ? Math.round((row.total / total) * 100) : 0;
                    return (
                      <div key={row.type} className="flex items-center gap-3">
                        <span className="text-[13px] text-[#1E2A45] font-medium w-36 flex-shrink-0 truncate" title={row.type}>{row.type}</span>
                        <div className="flex-1 h-1.5 rounded-full bg-gray-100 overflow-hidden">
                          <div className={`h-full rounded-full ${fill}`} style={{ width: `${Math.max(4, (row.total / maxClearance) * 100)}%` }} />
                        </div>
                        <span className="text-[13px] font-semibold text-[#1E2A45] tabular-nums w-7 text-right">{row.total}</span>
                        <span className="text-xs text-gray-400 tabular-nums w-9 text-right">{typePct}%</span>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <p className="text-sm text-gray-400 py-4">No clearance data</p>
              )}
            </section>

            {/* Map — full width, underneath. MAP-RESTORE (2026-09-10 owner order):
                OSM tiles, both populations from the widened /api/dashboard feed,
                Candidates · Employees · Both filter on the map header. */}
            <section className="mt-8">
              {(data?.candidateLocations ?? []).length > 0 ? (
                <CandidateMap candidates={data.candidateLocations} height={380} personTypeFilter />
              ) : (
                <p className="text-sm text-gray-400 py-4">No location data available</p>
              )}
            </section>
          </>
        )}
      </div>
    </AppLayout>
  );
}
