'use client';
// Phase 11: read-only candidate view for recruiters and managers.
//
// Same data as the admin working page (existing GET /api/candidates/[id],
// which already returns 'view'-level access + stripInternalFields), different
// presentation: NO edit affordances anywhere. Server-side gating is unchanged
// and authoritative — everything here is display-layer only.
import React, { useEffect, useState, useCallback, useMemo } from 'react';
import { useSession } from 'next-auth/react';
import { useRouter, useParams } from 'next/navigation';
import AppLayout from '@/components/app-layout';
import ConversationThread from '@/components/conversation-thread';
import { securityDocsTimerInfo, govDocsTimerInfo, OVERDUE_THRESHOLD_DAYS, GOV_OVERDUE_THRESHOLD_DAYS } from '@/lib/overdue';
import { MILESTONE_OPTIONS, completedOfficialMilestonesWithEvents, timedMilestones, displayMilestoneLabel } from '@/lib/milestones';
import { ArrowLeft, Bell, BellOff, CheckCircle, Archive, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { formatDate } from '@/lib/format';
import EmployeeMilestonesCard from '@/components/employee-milestones-card';

// Compact read-only info cell — mirrors the admin page's Field display mode.
function RField({ label, value, className }: { label: string; value: string | null | undefined; className?: string }) {
  return (
    <div className={className || ''}>
      <p className="text-[11px] font-medium text-slate-500 mb-0.5 leading-tight">{label}</p>
      <p className="text-[13px] text-slate-800 leading-snug">{value || '—'}</p>
    </div>
  );
}

export default function CandidateReadonlyClient() {
  const { data: session } = useSession() || {};
  const router = useRouter();
  const params = useParams();

  const [candidate, setCandidate] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [activityEntryCount, setActivityEntryCount] = useState<number | null>(null);
  // Phase 37 §3f: Assigned Personnel overflow toggle (9-row cap)
  const [showAllPersonnel, setShowAllPersonnel] = useState(false);

  const candidateId = params?.id;

  const fetchCandidate = useCallback(() => {
    if (!candidateId) return;
    fetch(`/api/candidates/${candidateId}`)
      .then((r: any) => r?.json?.())
      .then((d: any) => {
        if (d?.error) {
          toast.error(d.error);
          router.push('/share');
          return;
        }
        setCandidate(d);
      })
      .catch(() => toast.error('Failed to load candidate'))
      .finally(() => setLoading(false));
  }, [candidateId, router]);

  useEffect(() => { fetchCandidate(); }, [fetchCandidate]);

  // —— Live day count (§3) ——
  // Derived from the SHARED rule in lib/overdue.ts — threshold and label
  // matching are not forked. Recomputed client-side from the stored sent date
  // by a lightweight one-minute clock tick, so a page left open rolls over at
  // the day boundary. No polling — no interval API calls are made.
  const [now, setNow] = useState<Date>(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 60_000);
    return () => clearInterval(t);
  }, []);
  // Phase 11 item 6: candidate-state-aware — the shared rule suppresses the
  // timer when the candidate is cleared, archived, or deleted (the sweep's
  // exclusions), showing a terminal state instead of a running count.
  const secDocsTimer = useMemo(
    () => securityDocsTimerInfo(candidate, candidate?.clearanceMilestones, now),
    [candidate, now]
  );
  // Phase 74 §1.4: Gov onboarding docs 5-day pair — same suppression, own threshold.
  const govTimer = useMemo(
    () => govDocsTimerInfo(candidate, candidate?.clearanceMilestones, now),
    [candidate, now]
  );

  // —— Clearance progress (§2e) —— only milestones security has dated;
  // custom-note entries are security-internal and never rendered here.
  // Phase 44 §1 (F-3 c): cycle-keyed labels render from live milestone_events
  // (label+date dedupe against legacy JSON) — one row per cycle.
  const completed = useMemo(
    () => completedOfficialMilestonesWithEvents(candidate?.clearanceMilestones, Array.isArray(candidate?._milestoneEvents) ? candidate._milestoneEvents : []),
    [candidate?.clearanceMilestones, candidate?._milestoneEvents]
  );

  // Phase 20: read-only display of user-timed milestones (in-app only).
  // Must stay above the early returns below so hook order is stable.
  // Phase 25C: timed entries are cleared on employee records — never shown.
  const timedInfos = useMemo(
    () => (candidate?.personType === 'employee' ? [] : timedMilestones(candidate?.clearanceMilestones, now)),
    [candidate?.personType, candidate?.clearanceMilestones, now]
  );

  if (loading) {
    return (
      <AppLayout bgColor="#F5F6F8">
        <div className="flex items-center justify-center py-24">
          <div className="w-6 h-6 border-2 border-[#1E2A45] border-t-transparent rounded-full animate-spin" />
        </div>
      </AppLayout>
    );
  }
  if (!candidate) {
    return (
      <AppLayout bgColor="#F5F6F8">
        <p className="text-[12.5px] text-slate-400 py-24 text-center">Candidate not found.</p>
      </AppLayout>
    );
  }

  // Phase 13: cleared overrides — the Clearance Progress card renders a
  // cleared state over the % view. (Phase 27: the header status treatment
  // was removed by owner direction; header carries identity only.)
  const isCleared = candidate?.status === 'cleared';

  // —— Timer status line (§2f) — same states as the admin page, reworded for a
  // read-only audience. Live day count comes from the shared rule above.
  const timerToneCls: Record<string, string> = {
    red: 'text-red-600 font-semibold',
    amber: 'text-amber-600 font-semibold',
    green: 'text-green-600 font-medium',
    plain: 'text-slate-600 font-medium',
    muted: 'text-slate-400 italic',
  };
  const timerStatus = (): { text: string; tone: string } => {
    if (secDocsTimer.suppressed) {
      const label = secDocsTimer.suppressedReason === 'cleared' ? 'Cleared' : secDocsTimer.suppressedReason === 'archived' ? 'Archived' : 'Deleted';
      return { text: `${label} — timer stopped`, tone: secDocsTimer.suppressedReason === 'cleared' ? 'green' : 'muted' };
    }
    if (secDocsTimer.received) return { text: 'Received by Security — timer stopped', tone: 'green' };
    if (!secDocsTimer.sent || !secDocsTimer.sentDate) return { text: 'No timer — starts when "Security documents sent to candidate" is dated', tone: 'muted' };
    const days = secDocsTimer.daysSinceSent ?? 0;
    const dayWord = `${days} day${days === 1 ? '' : 's'}`;
    if (secDocsTimer.overdue) return { text: `Sent ${formatDate(secDocsTimer.sentDate)} — ${dayWord} ago · overdue`, tone: 'red' };
    if (days >= OVERDUE_THRESHOLD_DAYS - 1) return { text: `Sent ${formatDate(secDocsTimer.sentDate)} — ${dayWord} ago · due soon`, tone: 'amber' };
    return { text: `Sent ${formatDate(secDocsTimer.sentDate)} — ${dayWord} ago`, tone: 'plain' };
  };
  const govTimerStatus = (): { text: string; tone: string } => {
    if (govTimer.suppressed) {
      const label = govTimer.suppressedReason === 'cleared' ? 'Cleared' : govTimer.suppressedReason === 'archived' ? 'Archived' : 'Deleted';
      return { text: `${label} — timer stopped`, tone: govTimer.suppressedReason === 'cleared' ? 'green' : 'muted' };
    }
    if (govTimer.received) return { text: 'Received from candidate — timer stopped', tone: 'green' };
    if (!govTimer.sent || !govTimer.sentDate) return { text: 'No timer — starts when "Gov onboarding docs sent to candidate" is dated', tone: 'muted' };
    const days = govTimer.daysSinceSent ?? 0;
    const dayWord = `${days} day${days === 1 ? '' : 's'}`;
    if (govTimer.overdue) return { text: `Sent ${formatDate(govTimer.sentDate)} — ${dayWord} ago · overdue`, tone: 'red' };
    if (days >= GOV_OVERDUE_THRESHOLD_DAYS - 1) return { text: `Sent ${formatDate(govTimer.sentDate)} — ${dayWord} ago · due soon`, tone: 'amber' };
    return { text: `Sent ${formatDate(govTimer.sentDate)} — ${dayWord} ago`, tone: 'plain' };
  };

  // Phase 20: read-only display of user-timed milestones (in-app only).
  const timedStateDisplay = (info: { state: string; daysLeft: number | null; endDate: string; startedAt: string | null; completedAt?: string | null }): { text: string; tone: string } => {
    if (info.state === 'inactive') return { text: info.startedAt ? 'invalid end date' : 'draft — not started', tone: 'muted' };
    if (info.state === 'completed') return { text: `action complete${info.completedAt ? ` · ${formatDate(info.completedAt.slice(0, 10))}` : ''}`, tone: 'green' };
    if (info.state === 'ended') return { text: `ended ${formatDate(info.endDate)}`, tone: 'red' };
    if (info.state === 'due_soon') return { text: info.daysLeft === 0 ? `ends today (${formatDate(info.endDate)})` : `ends tomorrow (${formatDate(info.endDate)})`, tone: 'amber' };
    return { text: `${info.daysLeft} days left · ends ${formatDate(info.endDate)}`, tone: 'plain' };
  };

  const personnel = candidate?.personnel as any;
  // Phase 25C: employee records show only Managers + Security — no Recruiters
  // group and no legacy recruiter block.
  const isEmployeeRecord = candidate?.personType === 'employee';
  const hasPersonnel = personnel && (personnel.managers?.length > 0 || (!isEmployeeRecord && personnel.recruiters?.length > 0) || personnel.security?.length > 0);
  const legacyAssignments: any[] = isEmployeeRecord ? [] : (candidate?.assignments ?? []);
  const personnelGroups = [
    { key: 'managers', label: 'Managers' },
    { key: 'recruiters', label: 'Recruiters' },
    { key: 'security', label: 'Security' },
  ].filter((g) => !isEmployeeRecord || g.key !== 'recruiters');

  const totalOptions = MILESTONE_OPTIONS.length;
  // Phase 13: next uncompleted official milestone — badged "Cleared" when the
  // candidate is cleared, since clearance overrides the remaining process.
  // Phase 44 §1: a repeated cycle label (cycle 1 + cycle 2) is one distinct
  // milestone for the progress count — count labels, not rows.
  const completedLabels = new Set(completed.map((m) => m.label));
  const completedCount = completedLabels.size;
  const pct = totalOptions > 0 ? Math.round((completedCount / totalOptions) * 100) : 0;
  const nextStep = MILESTONE_OPTIONS.find((o) => !completedLabels.has(o));

  return (
    <AppLayout bgColor="#F5F6F8" activeNav={isEmployeeRecord ? '/employees' : '/candidates'}>
      <div className="w-full">
        {/* §2a header — name, goes-by, contract, clearance, status. No actions. */}
        <div className="sticky top-12 lg:top-0 z-30 -mx-4 sm:-mx-6 lg:-mx-8 -mt-4 sm:-mt-4 lg:-mt-8 px-4 sm:px-6 lg:px-8 mb-5 bg-white border-b border-slate-200/70">
          <div className="min-h-[58px] py-2 sm:py-0 flex items-center gap-x-3">
            <button onClick={() => router.push('/share')} className="p-1.5 hover:bg-slate-100 rounded-md transition-colors flex-shrink-0" title="Back to candidate list">
              <ArrowLeft className="w-[18px] h-[18px]" />
            </button>
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-2.5 min-w-0">
                <h1 className="font-heading text-[19px] font-bold tracking-tight text-[#1E2A45] leading-tight truncate">
                  {candidate?.firstName} {candidate?.lastName}
                </h1>
                {/* Phase 27 (taste channel): header status pill removed — header
                    carries identity only; clearance state lives in the body cards. */}
                {/* Phase 22B B.1: TEXT badge (not color-only) on employee rows */}
                {candidate?.personType === 'employee' && (
                  <span className="inline-flex items-center px-2 py-0.5 rounded-full bg-slate-100 border border-slate-200 text-[#1E2A45] text-[11px] font-semibold flex-shrink-0">
                    Employee
                  </span>
                )}
                {candidate?.archivedAt && (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 text-[11px] font-medium flex-shrink-0">
                    <Archive className="w-3 h-3" /> Archived
                  </span>
                )}
                {candidate?.deletedAt && (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-red-100 text-red-800 text-[11px] font-medium flex-shrink-0">
                    <Trash2 className="w-3 h-3" /> Deleted
                  </span>
                )}
              </div>
              <p className="text-[12px] text-slate-400 leading-tight truncate">
                {[
                  candidate?.preferredName ? `Goes by "${candidate.preferredName}"` : null,
                  candidate?.contractName || null,
                  candidate?.clearanceRequired || null,
                ].filter(Boolean).join(' · ')}
              </p>
            </div>
          </div>
        </div>
        {/* Phase 37 §1: two-column spine — main lg:col-span-8 | rail lg:col-span-4,
            items-start so cards never stretch. Below lg the column wrappers are
            display:contents and the order-N utilities interleave the cards:
            Info → Personnel → Activity → Progress → Actions → Timed. */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-x-6 gap-y-6 lg:gap-y-0 items-start">
          <div className="contents lg:block lg:col-span-8 lg:space-y-6 min-w-0">
            <div className="order-1 min-w-0">
        {/* §2b Candidate Information — same fields as the admin page, read-only. */}
        <div className="rounded-md border border-slate-200 bg-white">
          <div className="flex items-center gap-2 border-b border-slate-100 px-4 py-2.5">
            <h2 className="font-heading text-[13.5px] font-semibold tracking-[-0.01em] text-slate-900">Candidate Information</h2>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-x-4 gap-y-3 p-4">
            <RField label="Contract" value={candidate?.contractName} />
            <RField label="Business Unit" value={candidate?.businessUnit} />
            <RField label="Internal Title" value={candidate?.internalTitle} />
            <RField label="External Title" value={candidate?.externalTitle} />
            <RField label="Clearance Required" value={candidate?.clearanceRequired} />
            <RField label="Clearance Upgrade" value={candidate?.clearanceUpgrade} />
            <RField label="Processing Type" value={candidate?.processingType} />
            <RField label="Start Date" value={candidate?.startDate ? formatDate(candidate.startDate) : null} />
            <RField label="Location" value={candidate?.location} />
            <RField label="Manager" value={candidate?.manager} />
            <RField label="Personal Email" value={candidate?.emailPersonal} />
            <RField label="Phone" value={candidate?.phone} />
          </div>
        </div>
            </div>
            <div className="order-3 min-w-0">
            {/* §2c Activity — Phase 9 log presentation, read-only. No composer, no
                mention entry. Mute emails stays (personal preference). Unread
                divider + read-tracking unchanged inside ConversationThread. */}
            <div className="rounded-md border border-slate-200 bg-white px-5 py-4">
              <div className="flex items-center gap-2 mb-4">
                <h3 className="font-heading text-[13.5px] font-semibold tracking-[-0.01em] text-slate-900">
                  Activity
                  {(() => {
                    const n = activityEntryCount ?? (Array.isArray(candidate?.messages) ? candidate.messages.length : 0);
                    return n > 0 ? (
                      <span className="text-[11.5px] font-normal text-slate-400" title={`${n} ${n === 1 ? 'entry' : 'entries'}`}>{' · '}{n}</span>
                    ) : null;
                  })()}
                </h3>
                {typeof candidate?._unreadMessageCount === 'number' && candidate._unreadMessageCount > 0 && (
                  <span className="rounded-full border border-blue-200 bg-blue-50 px-2 py-0.5 text-[10px] font-semibold text-blue-700">{candidate._unreadMessageCount} New</span>
                )}
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      const muted = !!candidate?._muted;
                      const res = await fetch(`/api/candidates/${candidate.id}/mute`, { method: muted ? 'DELETE' : 'POST' });
                      if (!res.ok) throw new Error('Request failed');
                      toast.success(muted ? 'Emails unmuted for this candidate' : 'Emails muted for this candidate');
                      fetchCandidate();
                    } catch {
                      toast.error('Could not update mute setting');
                    }
                  }}
                  title={candidate?._muted ? 'Unmute emails for this candidate' : 'Mute emails for this candidate'}
                  className={`ml-auto inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-[11.5px] font-medium transition-colors ${candidate?._muted ? 'border-amber-300 bg-amber-50 text-amber-700 hover:bg-amber-100' : 'border-slate-300 bg-white text-slate-700 hover:border-slate-400 hover:bg-slate-50'}`}
                >
                  {candidate?._muted ? <BellOff className="w-3.5 h-3.5" /> : <Bell className="w-3.5 h-3.5" />}
                  {candidate?._muted ? 'Emails muted' : 'Mute emails'}
                </button>
              </div>
              {/* Phase 39 §6: separation-of-concerns subtitle. */}
              <p className="-mt-3 mb-4 text-[12px] font-normal text-slate-400">Everything that happened, newest first</p>
              <ConversationThread
                candidateId={candidate.id}
                mentionables={candidate?._mentionables ?? []}
                unreadCount={typeof candidate?._unreadMessageCount === 'number' ? candidate._unreadMessageCount : 0}
                currentUserEmail={(session?.user as any)?.email || ''}
                isAdmin={false}
                canCompose={false}
                messageCount={Array.isArray(candidate?.messages) ? candidate.messages.length : 0}
                onRefresh={fetchCandidate}
                onFeedCount={setActivityEntryCount}
              />
            </div>
            </div>
            {/* Phase 23B: read-only Employee Milestones card on the manager /view
                path (Phase 11 §1 redirects managers here, so the detail-client
                read-only mount is unreachable for them). Same component,
                canEdit=false — no mark/edit/remove affordances in the DOM. */}
            {/* Phase 31: actions card back to EMPLOYEES ONLY — candidates now
                surface their actions through the unified "Candidate Actions"
                recorder data (Clearance Progress above); the eApp Progress
                card below stays mounted for both person types. */}
            {/* Phase 34: eApp Progress mount removed (owner order). */}
            {candidate && candidate.personType === 'employee' && (
              <div className="order-5 min-w-0">
                <EmployeeMilestonesCard candidate={candidate} canEdit={false} onRefresh={fetchCandidate} />
              </div>
            )}
          </div>
          <div className="contents lg:block lg:col-span-4 lg:space-y-6 min-w-0">
            <div className="order-2 min-w-0">
            {/* §2d Assigned personnel — flat, non-editable: names and roles only.
                Phase 37 §1: promoted to the top of the rail — top edge flush
                with Candidate Information (no mt-* offset, Phase 29 rule). */}
            <div className="rounded-md border border-slate-200 bg-white p-4">
              <div className="flex items-center gap-2 mb-3">
                <h3 className="font-heading text-[13.5px] font-semibold tracking-[-0.01em] text-slate-900">Assigned Personnel</h3>
              </div>
              {!hasPersonnel && legacyAssignments.length === 0 ? (
                <p className="text-[12.5px] text-slate-400">No personnel assigned yet.</p>
              ) : (() => {
                // Phase 37 §3: compact instrument rows — no role dots (green is
                // completion-only), flat chips, email as row title tooltip. Empty
                // groups are hidden; list caps at 9 rows with a text toggle.
                const initialsOf = (name?: string, email?: string) => {
                  const src = (name || email || '?').trim();
                  const parts = src.split(/\s+/).filter(Boolean);
                  return (parts.length >= 2 ? parts[0][0] + parts[parts.length - 1][0] : src.slice(0, 2)).toUpperCase();
                };
                const ROW_CAP = 9;
                const totalRows = hasPersonnel
                  ? personnelGroups.reduce((n, g) => n + ((personnel?.[g.key] ?? []).length), 0)
                  : legacyAssignments.length;
                const capped = !showAllPersonnel && totalRows > ROW_CAP;
                let quota = capped ? ROW_CAP : Infinity;
                const chip = 'flex h-5 w-5 shrink-0 items-center justify-center rounded border border-slate-200 bg-transparent text-[9px] font-semibold text-[#1E2A45]';
                return (
                  <div className="space-y-3">
                    {hasPersonnel && personnelGroups.map((g) => {
                      const members: any[] = personnel?.[g.key] ?? [];
                      if (members.length === 0 || quota <= 0) return null;
                      const shown = members.slice(0, quota);
                      quota -= shown.length;
                      return (
                        <div key={g.key}>
                          <div className="flex items-center gap-1.5 mb-1">
                            <span className="text-[10px] font-semibold uppercase tracking-[0.05em] text-slate-400">{g.label}</span>
                            <span className="text-[10px] font-medium tabular-nums text-slate-400">{members.length}</span>
                          </div>
                          <div className="space-y-0.5">
                            {shown.map((m: any, i: number) => (
                              <div key={`${g.key}-${i}`} title={m?.email || undefined} className="flex h-7 items-center gap-2.5 rounded-md px-2 hover:bg-slate-50">
                                <span className={chip}>{initialsOf(m?.name, m?.email)}</span>
                                <p className="min-w-0 flex-1 text-[13px] font-medium text-slate-800 truncate">{m?.name || m?.email || '—'}</p>
                              </div>
                            ))}
                          </div>
                        </div>
                      );
                    })}
                    {!hasPersonnel && legacyAssignments.length > 0 && (
                      <div>
                        <div className="flex items-center gap-1.5 mb-1">
                          <span className="text-[10px] font-semibold uppercase tracking-[0.05em] text-slate-400">Recruiters</span>
                          <span className="text-[10px] font-medium tabular-nums text-slate-400">{legacyAssignments.length}</span>
                        </div>
                        <div className="space-y-0.5">
                          {legacyAssignments.slice(0, capped ? ROW_CAP : Infinity).map((a: any) => (
                            <div key={a?.id} title={a?.recruiter?.email || undefined} className="flex h-7 items-center gap-2.5 rounded-md px-2 hover:bg-slate-50">
                              <span className={chip}>{initialsOf(a?.recruiter?.name, a?.recruiter?.email)}</span>
                              <p className="min-w-0 flex-1 text-[13px] font-medium text-slate-800 truncate">{a?.recruiter?.name || a?.recruiter?.email || '—'}</p>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                    {/* Phase 37 §3f: overflow toggle — muted text, no nested scrollbar */}
                    {totalRows > ROW_CAP && (
                      <button
                        type="button"
                        onClick={() => setShowAllPersonnel(!showAllPersonnel)}
                        className="rounded-md px-2 py-1 text-[11.5px] font-medium text-slate-400 hover:bg-slate-100 hover:text-slate-600 transition-colors"
                      >
                        {showAllPersonnel ? 'Show fewer' : `Show all (${totalRows})`}
                      </button>
                    )}
                  </div>
                );
              })()}
            </div>
            </div>
            {/* §2e Clearance progress — only milestones security has selected and
                dated. Unselected milestones are never rendered.
                Phase 23B: hidden for employees — candidate-era milestones render
                inside the Employee Milestones card's D.6 history header instead. */}
            {candidate?.personType !== 'employee' && (
            <div className="order-4 min-w-0">
            <div className="rounded-md border border-slate-200 bg-white p-4">
              <div className="flex items-center gap-2 mb-3">
                <h3 className="font-heading text-[13.5px] font-semibold tracking-[-0.01em] text-slate-900">Clearance Progress</h3>
              </div>
              {isCleared ? (
                <>
                  {/* Phase 13: cleared overrides the % / milestone progress. */}
                  <div className="flex items-center gap-2.5 rounded-md bg-green-50 border border-green-200 px-3 py-2.5 mb-3">
                    <CheckCircle className="w-5 h-5 text-green-600 flex-shrink-0" />
                    <div className="min-w-0">
                      <p className="text-[14px] font-bold text-green-800 leading-tight">Cleared by Security</p>
                      <p className="text-[11px] text-green-700 leading-tight mt-0.5">Clearance complete — overrides remaining milestones.</p>
                    </div>
                  </div>
                  <div className="h-1.5 rounded-full bg-slate-100 overflow-hidden mb-4">
                    <div className="h-full bg-green-500 rounded-full transition-all duration-300" style={{ width: '100%' }} />
                  </div>
                  <ol className="relative ml-2 border-l border-slate-200 space-y-4">
                    {completed.map((m, i) => (
                      <li key={`${m.label}-${i}`} className="pl-4 relative">
                        <span className="absolute -left-[7px] top-0.5 w-3.5 h-3.5 rounded-full bg-white border border-green-500 flex items-center justify-center">
                          <CheckCircle className="w-3 h-3 text-green-600" />
                        </span>
                        <p className="text-[12.5px] text-slate-800 leading-snug">{displayMilestoneLabel(m.label)}</p>
                        <p className="text-[11px] text-slate-400 leading-tight mt-0.5">
                          {formatDate(m.date)}{m.addedBy ? ` · marked by ${m.addedBy}` : ''}
                        </p>
                      </li>
                    ))}
                    {nextStep && (
                      <li className="pl-4 relative">
                        <span className="absolute -left-[7px] top-0.5 w-3.5 h-3.5 rounded-full bg-green-600 flex items-center justify-center">
                          <CheckCircle className="w-3 h-3 text-white" />
                        </span>
                        <p className="text-[12.5px] text-slate-800 leading-snug">{displayMilestoneLabel(nextStep)}</p>
                        <span className="inline-flex items-center gap-1 mt-1 px-2 py-0.5 rounded-full bg-green-100 text-green-800 text-[10.5px] font-semibold">
                          <CheckCircle className="w-3 h-3" /> Cleared
                        </span>
                      </li>
                    )}
                  </ol>
                </>
              ) : completed.length === 0 ? (
                <p className="text-[12.5px] text-slate-400">No milestones recorded yet</p>
              ) : (
                <>
                  <div className="flex items-center justify-between mb-1">
                    <span className="text-[11px] font-medium text-slate-500">{completedCount} of {totalOptions} milestones completed</span>
                    <span className="text-[11px] font-semibold text-slate-500">{pct}%</span>
                  </div>
                  <div className="h-1.5 rounded-full bg-slate-100 overflow-hidden mb-4">
                    <div className="h-full bg-[#1E2A45] rounded-full transition-all duration-300" style={{ width: `${pct}%` }} />
                  </div>
                  <ol className="relative ml-2 border-l border-slate-200 space-y-4">
                    {completed.map((m, i) => (
                      <li key={`${m.label}-${i}`} className="pl-4 relative">
                        <span className="absolute -left-[7px] top-0.5 w-3.5 h-3.5 rounded-full bg-white border border-green-500 flex items-center justify-center">
                          <CheckCircle className="w-3 h-3 text-green-600" />
                        </span>
                        <p className="text-[12.5px] text-slate-800 leading-snug">{displayMilestoneLabel(m.label)}</p>
                        <p className="text-[11px] text-slate-400 leading-tight mt-0.5">
                          {formatDate(m.date)}{m.addedBy ? ` · marked by ${m.addedBy}` : ''}
                        </p>
                      </li>
                    ))}
                  </ol>
                </>
              )}
            </div>
            </div>
            )}
            {/* §2f Security Documents Timer — same shared rule as everywhere else
                (lib/overdue.ts); explanatory line reworded for read-only audience.
                Phase 25D: hidden on employee records — timed messages (incl. the
                sec-docs timer rows) are cleared at conversion per owner order. */}
            {candidate?.personType !== 'employee' && (
            <div className="order-6 min-w-0">
            <div className="rounded-md border border-slate-200 bg-white overflow-hidden">
              <div className="flex items-center gap-2 border-b border-slate-100 px-4 py-2.5">
                <h4 className="font-heading text-[13.5px] font-semibold tracking-[-0.01em] text-slate-900">Timed Actions</h4>
              </div>
              {(() => {
                const s = timerStatus();
                return (
                  <div className="px-4 py-2.5">
                    <div className="flex items-start justify-between gap-3">
                      <p className="text-[13px] font-medium text-slate-800 flex-shrink-0">Security documents</p>
                      <p className={`text-[12px] text-right min-w-0 break-words ${timerToneCls[s.tone]}`}>{s.text}</p>
                    </div>
                    <p className="text-[11px] text-slate-400 mt-0.5">
                      Security tracks when documents go out and come back. A candidate shows as overdue once documents were sent {OVERDUE_THRESHOLD_DAYS}+ days ago and Security has not yet recorded them as received.
                    </p>
                  </div>
                );
              })()}
              {govTimer.sent && (() => {
                const g = govTimerStatus();
                return (
                  <div className="px-4 py-2.5 border-t border-slate-100" data-testid="gov-docs-timer-row">
                    <div className="flex items-start justify-between gap-3">
                      <p className="text-[13px] font-medium text-slate-800 flex-shrink-0">Gov onboarding docs</p>
                      <p className={`text-[12px] text-right min-w-0 break-words ${timerToneCls[g.tone]}`}>{g.text}</p>
                    </div>
                    <p className="text-[11px] text-slate-400 mt-0.5">
                      A candidate shows as overdue once Gov onboarding docs were sent {GOV_OVERDUE_THRESHOLD_DAYS}+ days ago and Security has not yet recorded them as received from the candidate.
                    </p>
                  </div>
                );
              })()}
              {/* Phase 20: read-only user-timed milestones */}
              {timedInfos.length > 0 && (
                <div className="border-t border-slate-100">
                  {timedInfos.map((info) => {
                    const disp = timedStateDisplay(info);
                    return (
                      <div key={info.label} className="px-4 py-2.5 flex items-start justify-between gap-3">
                        <p className="text-[13px] font-medium text-slate-800 min-w-0 truncate" title={displayMilestoneLabel(info.label)}>{displayMilestoneLabel(info.label)}</p>
                        <p className={`text-[12px] text-right shrink-0 ${timerToneCls[disp.tone]}`}>{disp.text}</p>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
            </div>
            )}
          </div>
        </div>
      </div>
    </AppLayout>
  );
}