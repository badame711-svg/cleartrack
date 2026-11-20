'use client';
// Phase 75: admin-only "Demo data" instrument. Plain styling; two actions.
import React, { useCallback, useEffect, useState } from 'react';
import { useSession } from 'next-auth/react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import AppLayout from '@/components/app-layout';
import { PageHeader, Card, PrimaryButton, GhostButton } from '@/components/primitives';

type SeedRow = { id: number; publicId: string; personType: string; name: string; status: string; events: number; cycles: number };

export default function DemoDataPage() {
  const { data: session, status } = useSession() || {};
  const router = useRouter();
  const role = (session?.user as any)?.role ?? '';
  const [activeIds, setActiveIds] = useState<number[] | null>(null);
  const [busy, setBusy] = useState<'add' | 'remove' | 'geocode' | null>(null);
  const [lastRows, setLastRows] = useState<SeedRow[] | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/admin/demo-data');
      if (!res.ok) { setActiveIds([]); return; }
      const data = await res.json();
      setActiveIds(Array.isArray(data?.activeIds) ? data.activeIds : []);
    } catch {
      setActiveIds([]);
    }
  }, []);

  useEffect(() => {
    if (status !== 'authenticated') return;
    if (role !== 'admin') { router.replace('/dashboard'); return; }
    load();
  }, [status, role, router, load]);

  const run = async (action: 'add' | 'remove' | 'geocode') => {
    setBusy(action);
    try {
      const res = await fetch('/api/admin/demo-data', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
      });
      const data: any = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data?.error || `Demo data ${action} failed`);
        return;
      }
      if (action === 'add') {
        setLastRows(Array.isArray(data?.rows) ? data.rows : null);
        toast.success(`Added ${data?.ids?.length ?? 0} demo records — nothing was emailed.`);
      } else if (action === 'geocode') {
        const mapped = data?.mapped?.length ?? 0;
        const failed = data?.failed?.length ?? 0;
        if (mapped === 0 && failed === 0) toast.success('Every record with a location is already mapped.');
        else if (failed === 0) toast.success(`Mapped ${mapped} record${mapped === 1 ? '' : 's'}.`);
        else toast.warning(`Mapped ${mapped}; ${failed} could not be resolved (ids ${data.failed.join(', ')}).`);
      } else {
        setLastRows(null);
        toast.success(`Removed ${data?.ids?.length ?? 0} demo records (soft delete).`);
      }
      await load();
    } catch {
      toast.error(`Demo data ${action} failed`);
    } finally {
      setBusy(null);
    }
  };

  const activeCount = activeIds?.length ?? 0;

  return (
    <AppLayout>
      <div className="max-w-3xl" data-testid="demo-data-page">
        <PageHeader title="Demo data" subtitle="Fictional records for testing analytics and exports · nothing is emailed" />

        <Card className="p-5 space-y-5">
          <div className="text-sm text-gray-700" data-testid="demo-data-status">
            {activeIds === null ? 'Checking…' : activeCount > 0 ? `${activeCount} demo records are active (ids ${activeIds!.join(', ')}).` : 'No demo records are active.'}
          </div>

          <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between border-t border-gray-200/70 pt-4">
            <p className="text-sm text-gray-600 sm:max-w-md">
              <span className="font-medium text-gray-800">Add demo records</span> — creates 10 fictional candidates and 10 fictional employees in one transaction, all muted. Nothing is emailed. Refused while a prior set is still active.
            </p>
            <PrimaryButton onClick={() => run('add')} disabled={busy !== null || activeIds === null || activeCount > 0}>
              {busy === 'add' ? 'Adding…' : 'Add demo records'}
            </PrimaryButton>
          </div>

          <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between border-t border-gray-200/70 pt-4">
            <p className="text-sm text-gray-600 sm:max-w-md">
              <span className="font-medium text-gray-800">Remove demo records</span> — soft-deletes exactly the demo records (recoverable, never a hard delete). Nothing is emailed.
            </p>
            <GhostButton onClick={() => run('remove')} disabled={busy !== null || activeIds === null || activeCount === 0} className="h-8">
              {busy === 'remove' ? 'Removing…' : 'Remove demo records'}
            </GhostButton>
          </div>

          <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between border-t border-gray-200/70 pt-4">
            <p className="text-sm text-gray-600 sm:max-w-md">
              <span className="font-medium text-gray-800">Map missing locations</span> — looks up coordinates for every active record whose location is not yet on the dashboard map (demo or real). Nothing is emailed.
            </p>
            <GhostButton onClick={() => run('geocode')} disabled={busy !== null}>
              {busy === 'geocode' ? 'Mapping…' : 'Map missing locations'}
            </GhostButton>
          </div>
        </Card>

        {lastRows && lastRows.length > 0 && (
          <Card className="p-5 mt-6">
            <div className="text-xs uppercase tracking-wide text-gray-500 mb-3">Last run</div>
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs text-gray-500">
                  <th className="py-1 pr-3">ID</th><th className="py-1 pr-3">Name</th><th className="py-1 pr-3">Type</th><th className="py-1 pr-3">Status</th><th className="py-1 pr-3">Events</th><th className="py-1">Cycles</th>
                </tr>
              </thead>
              <tbody>
                {lastRows.map((r) => (
                  <tr key={r.id} className="border-t border-gray-100">
                    <td className="py-1 pr-3 tabular-nums">{r.id}</td>
                    <td className="py-1 pr-3">{r.name}</td>
                    <td className="py-1 pr-3">{r.personType}</td>
                    <td className="py-1 pr-3">{r.status}</td>
                    <td className="py-1 pr-3 tabular-nums">{r.events}</td>
                    <td className="py-1 tabular-nums">{r.cycles}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        )}
      </div>
    </AppLayout>
  );
}
