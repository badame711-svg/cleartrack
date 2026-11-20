'use client';

// Phase 25A: Employee Milestones card — originally employee records only;
// Phase 30: mounted on candidate records too (candidates run eApp cycles
// identically; user-facing copy adapts to the record's personType).
// The log STARTS FRESH for employees: candidate-era milestones are no longer
// rendered inline. New employee entries are recorded via the "Action" form
// (formerly "Mark milestone"). The complete record — candidate-phase
// milestones first, then employee actions, each in chronological order —
// lives in the "Employee History" popup (large modal with a table), opened
// from the button at the bottom of the card.
//
// Phase 26: supersede RETIRED. An eApp-initiated action while a cycle is
// already open gets a plain 409 from the server; the copy teaches the two
// sanctioned outcomes — complete the cycle, or cancel it by removing its
// 'eApp initiated' action. Legacy 'superseded' cycles render in History
// unchanged (read-only).
//
// EMITS NOTHING: every action here is an audited API call; no email, no push,
// no queue rows are ever produced by milestone marking (D.5).

import React, { useMemo, useState } from 'react';
import { toast } from 'sonner';
import { Shield, CheckCircle2, X, Clock, Pencil, Trash2 } from 'lucide-react';
import { formatDate } from '@/lib/format';
import { EMPLOYEE_MILESTONES, EMPLOYEE_MILESTONE_LABELS, APPROVED_KEY, FINAL_KEY, CE_COMPLETED_KEY, INTERIM_DENIED_KEY, CUSTOM_EVENT_KEY, CUSTOM_LABEL_MAX, employeeEventLabel } from '@/lib/employee-milestones';
import { displayMilestoneLabel } from '@/lib/milestones';
import { actionRecordedToast } from '@/lib/action-toast';
import { sanitizeFreeText } from '@/lib/sanitize';

// Phase 28.3: the action picker groups the catalog visually — cycle actions
// (open, advance, complete, or cancel an eApp cycle) vs record-only events.
// Grouping + teaching copy only; catalog keys/labels and order untouched.
const CYCLE_ACTION_KEYS = new Set<string>([
  'eapp_initiated_upgrade',
  'eapp_initiated_initial',
  'eapp_initiated_continuous_vetting',
  APPROVED_KEY,
  FINAL_KEY,
  CE_COMPLETED_KEY, // Phase 73 B5
  INTERIM_DENIED_KEY,
]);
const CYCLE_ACTION_OPTIONS = EMPLOYEE_MILESTONES.filter((m) => CYCLE_ACTION_KEYS.has(m.key));
const RECORD_ONLY_OPTIONS = EMPLOYEE_MILESTONES.filter((m) => !CYCLE_ACTION_KEYS.has(m.key));

type MilestoneEvent = {
  id: number;
  key: string;
  // Phase 41: per-record free-text label when key === 'custom'; null otherwise.
  customLabel?: string | null;
  eventDate: string; // YYYY-MM-DD
  note: string | null;
  cycleId: number | null;
  // Phase 25E: suspense/follow-up ("set alert" / awaiting a document back).
  suspenseDate?: string | null; // YYYY-MM-DD
  resolvedAt?: string | null;
  // Phase 39 §1: marker attribution — resolved server-side from
  // markedByUserId (additive presentation field on the detail payload).
  markedByName?: string | null;
};

type Cycle = {
  id: number;
  variant: string;
  state: string;
  initiatedEventId: number | null;
  approvedEventId: number | null;
  finalEventId: number | null;
};

// "Instrument, not dashboard" token sheet (2026-08-24 redesign): flat cards,
// hairline structure, one focal left-rule card, restrained type scale.
const CARD = 'rounded-md border border-slate-200 bg-white';
const CARD_FOCAL =
  'rounded-md border border-slate-200 border-l-[3px] border-l-[#1E2A45] bg-white';
const CARD_HEADER = 'flex items-center gap-2 border-b border-slate-100 px-4 py-2.5';
const CARD_TITLE = 'font-heading text-[13.5px] font-semibold tracking-[-0.01em] text-slate-900';
const COUNT_INLINE = 'text-[11.5px] font-normal text-slate-400';
const EYEBROW = 'text-[10px] font-semibold uppercase tracking-[0.05em] text-slate-400';
const FIELD_LABEL = 'text-[11px] font-medium text-slate-500';
const BTN_PRIMARY =
  'inline-flex items-center gap-1.5 rounded-md bg-[#1E2A45] px-3 py-1.5 text-[12.5px] font-semibold text-white hover:bg-[#16223D] disabled:bg-slate-200 disabled:text-slate-400';
const BTN_PRIMARY_SM =
  'inline-flex items-center gap-1.5 rounded-md bg-[#1E2A45] px-2.5 py-1 text-[11.5px] font-semibold text-white hover:bg-[#16223D] disabled:bg-slate-200 disabled:text-slate-400';
const BTN_SECONDARY_SM =
  'inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-2.5 py-1 text-[11.5px] font-medium text-slate-700 hover:border-slate-400 hover:bg-slate-50';
const BTN_GHOST =
  'rounded-md px-2.5 py-1.5 text-[12.5px] font-medium text-slate-500 hover:bg-slate-100 hover:text-slate-700';
const BTN_GHOST_SM =
  'rounded-md px-2.5 py-1 text-[11.5px] font-medium text-slate-400 hover:bg-slate-100 hover:text-slate-600';
const BTN_COMPLETE_SM =
  'inline-flex items-center gap-1.5 rounded-md bg-green-600 px-2.5 py-1 text-[11.5px] font-semibold text-white hover:bg-green-700 disabled:bg-slate-200 disabled:text-slate-400';
const INPUT =
  'rounded border border-slate-300 bg-white px-2.5 py-1.5 text-[13px] text-slate-800 placeholder:text-slate-400 focus:border-[#1E2A45]/60 focus:outline-none focus:ring-2 focus:ring-[#1E2A45]/10';
const TAG = 'rounded border border-slate-200 bg-white px-1.5 py-px text-[10.5px] font-medium text-slate-500';

const VARIANT_LABELS: Record<string, string> = {
  upgrade: 'Upgrade',
  initial: 'Initial',
  continuous_vetting: 'Continuous Vetting',
};

// Phase 25I: the two (three) eApp-initiated types are DIFFERENT processes —
// spell out which one this cycle is right in the stepper's first step.
const INITIATED_TITLES: Record<string, string> = {
  initial: 'eApp Initiated — Initial Clearance Processing',
  upgrade: 'eApp Initiated — Clearance Upgrade',
  continuous_vetting: 'eApp Initiated — Continuous Vetting',
};

const STATE_STYLES: Record<string, string> = {
  open: 'bg-blue-50 text-blue-700 border-blue-200',
  closed: 'bg-green-50 text-green-700 border-green-200',
  superseded: 'bg-amber-50 text-amber-700 border-amber-200',
  voided: 'bg-slate-50 text-slate-500 border-slate-200',
};

// Phase 45: the viewer's LOCAL calendar day (was the UTC day — after 20:00 EDT
// the recorder defaulted to tomorrow and the max-date guard let it through).
function todayIso() {
  const n = new Date();
  const p2 = (v: number) => String(v).padStart(2, '0');
  return `${n.getFullYear()}-${p2(n.getMonth() + 1)}-${p2(n.getDate())}`;
}

// Phase 25H: UTC day math for real elapsed-time counters (no artificial due dates).
function daysBetween(fromIso: string, toIso: string): number {
  return Math.max(
    0,
    Math.round((Date.parse(`${toIso}T00:00:00.000Z`) - Date.parse(`${fromIso}T00:00:00.000Z`)) / 86400000)
  );
}

function daysSince(iso: string): number {
  return daysBetween(iso, todayIso());
}

function daysText(n: number): string {
  return n === 1 ? '1 day' : `${n} days`;
}

// Phase 25H: one row of the eApp progress stepper.
type ProgressStep = {
  key: string;
  title: string;
  fullLabel: string;
  status: 'done' | 'current' | 'upcoming';
  doneDate?: string;
  tookDays?: number;
  runningDays?: number;
  actionKey?: string;
};

// Phase 25E: due-state for an unresolved suspense date — same visual language
// as the candidate-side timers (amber approaching, red overdue).
function suspenseState(iso: string): { text: string; cls: string } {
  const days = Math.round(
    (Date.parse(`${iso}T00:00:00.000Z`) - Date.parse(`${todayIso()}T00:00:00.000Z`)) / 86400000
  );
  if (days < 0) {
    return {
      text: days === -1 ? 'overdue by 1 day' : `overdue by ${-days} days`,
      cls: 'bg-red-50 text-red-700 border-red-200',
    };
  }
  if (days === 0) return { text: 'due today', cls: 'bg-amber-50 text-amber-700 border-amber-200' };
  if (days === 1) return { text: 'due tomorrow', cls: 'bg-amber-50 text-amber-700 border-amber-200' };
  if (days <= 7) return { text: `due in ${days} days`, cls: 'bg-amber-50 text-amber-700 border-amber-200' };
  return { text: `due in ${days} days`, cls: 'bg-blue-50 text-blue-700 border-blue-200' };
}

export default function EmployeeMilestonesCard({
  candidate,
  canEdit,
  onRefresh,
  section = 'actions',
}: {
  candidate: any;
  canEdit: boolean;
  onRefresh: () => void;
  /** 'actions' = the Employee Actions card (default); 'progress' = ONLY the eApp Progress card (right-column mount). */
  section?: 'actions' | 'progress';
}) {
  // Phase 30: copy adapts to the record's phase — the same card runs eApp
  // cycles for candidates and employees alike.
  const isEmployee = candidate?.personType === 'employee';
  const phaseWord = isEmployee ? 'Employee' : 'Candidate';
  const events: MilestoneEvent[] = candidate?._milestoneEvents ?? [];
  const cycles: Cycle[] = candidate?._eappCycles ?? [];
  const cycleById = useMemo(() => {
    const m = new Map<number, Cycle>();
    for (const c of cycles) m.set(c.id, c);
    return m;
  }, [cycles]);

  // ----- Add ("Action") recorder -----
  // Phase 38 §B: always-open progressive — the Action select is the only
  // control at rest; picking an action reveals the rest (no showAdd toggle,
  // no two-step alert). dateTouched stops the select from re-stamping a date
  // the user already edited by hand.
  const [addKey, setAddKey] = useState('');
  const [addDate, setAddDate] = useState(todayIso());
  const [addNote, setAddNote] = useState('');
  const [addSuspense, setAddSuspense] = useState('');
  const [dateTouched, setDateTouched] = useState(false);
  const [saving, setSaving] = useState(false);
  // Phase 41: "Other — write your own" action name + inline error (mirrors the
  // candidate mount's Phase 38 §C recorder).
  const [addCustomName, setAddCustomName] = useState('');
  const [addCustomError, setAddCustomError] = useState('');
  // Phase 38 §D6: tracked rows cap at 9 with a muted "Show all (N)" toggle.
  const [showAllEvents, setShowAllEvents] = useState(false);

  // ----- Employee History popup -----
  const [showHistory, setShowHistory] = useState(false);


  // ----- Edit / remove (R-38c: hover controls on the tracked rows at rest) -----
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editDate, setEditDate] = useState('');
  const [editNote, setEditNote] = useState('');
  const [editSuspense, setEditSuspense] = useState('');
  const [removingId, setRemovingId] = useState<number | null>(null);
  const [receivingId, setReceivingId] = useState<number | null>(null);
  const [markingKey, setMarkingKey] = useState<string | null>(null);

  const base = `/api/candidates/${candidate?.id}/milestone-events`;

  const resetAdd = () => {
    setAddKey('');
    setAddDate(todayIso());
    setAddNote('');
    setAddSuspense('');
    setDateTouched(false);
    setAddCustomName('');
    setAddCustomError('');
  };

  const markAction = async () => {
    if (saving) return;
    if (!addKey) {
      toast.error('Pick an action first');
      return;
    }
    const body: { key: string; eventDate: string; note?: string; suspenseDate?: string; customLabel?: string } = { key: addKey, eventDate: addDate };
    // Phase 41 §C guard rails (client half; the route enforces the same):
    // sanitize + 80-char cap, then case-insensitive collision vs catalog labels
    // and actions already tracked on THIS record — inline error, nothing sent.
    // The branch is on the sentinel VALUE, never the typed text.
    if (addKey === CUSTOM_EVENT_KEY) {
      const name = sanitizeFreeText(addCustomName).slice(0, CUSTOM_LABEL_MAX);
      if (!name) { setAddCustomError('Give the action a short name first.'); return; }
      const norm = (s: string) => displayMilestoneLabel(s.trim()).toLowerCase();
      const wanted = norm(name);
      const collision =
        EMPLOYEE_MILESTONES.some((m) => norm(m.label) === wanted) ||
        events.some((e) => norm(employeeEventLabel(e)) === wanted);
      if (collision) { setAddCustomError('That action already exists — pick it from the list.'); return; }
      body.customLabel = name;
    }
    if (addNote.trim()) body.note = addNote.trim();
    if (addSuspense) body.suspenseDate = addSuspense;
    setSaving(true);
    try {
      const res = await fetch(base, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (res.status === 201) {
        // Phase 65 §3: name who will be notified (actionNotification from the
        // 201 body; null when the enqueue did not run → plain "Action recorded.").
        toast.success(actionRecordedToast(data?.actionNotification ?? null));
        resetAdd();
        onRefresh();
      } else {
        toast.error(data?.error || 'Failed to record action');
      }
    } catch {
      toast.error('Failed to record action');
    } finally {
      setSaving(false);
    }
  };

  // Phase 25H: mark the next eApp step complete directly from the stepper.
  const quickMark = async (key: string) => {
    setSaving(true);
    setMarkingKey(key);
    try {
      const res = await fetch(base, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key, eventDate: todayIso() }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.status === 201) {
        toast.success('Step marked complete');
        onRefresh();
      } else {
        toast.error(data?.error || 'Failed to mark step');
      }
    } catch {
      toast.error('Failed to mark step');
    } finally {
      setSaving(false);
      setMarkingKey(null);
    }
  };

  const startEdit = (e: MilestoneEvent) => {
    setEditingId(e.id);
    setEditDate(e.eventDate);
    setEditNote(e.note ?? '');
    setEditSuspense(e.suspenseDate ?? '');
  };

  const saveEdit = async () => {
    if (editingId === null) return;
    setSaving(true);
    try {
      const res = await fetch(`${base}/${editingId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ eventDate: editDate, note: editNote.trim() || null, suspenseDate: editSuspense || null }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        toast.success('Action updated');
        setEditingId(null);
        onRefresh();
      } else {
        toast.error(data?.error || 'Failed to update action');
      }
    } catch {
      toast.error('Failed to update action');
    } finally {
      setSaving(false);
    }
  };

  const removeEvent = async (id: number) => {
    setSaving(true);
    try {
      const res = await fetch(`${base}/${id}`, { method: 'DELETE' });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        const kind = data?.cycleConsequence?.kind;
        toast.success(
          kind
            ? `Action removed — cycle #${data.cycleConsequence.cycleId} ${String(kind).replace(/_/g, ' ')}`
            : 'Action removed'
        );
        setRemovingId(null);
        onRefresh();
      } else {
        toast.error(data?.error || 'Failed to remove action');
        setRemovingId(null);
      }
    } catch {
      toast.error('Failed to remove action');
    } finally {
      setSaving(false);
    }
  };

  // Phase 25E: mark a suspense/follow-up item received (PATCH received:true).
  const markReceived = async (id: number) => {
    setReceivingId(id);
    setSaving(true);
    try {
      const res = await fetch(`${base}/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ received: true }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        toast.success('Marked received');
        onRefresh();
      } else {
        toast.error(data?.error || 'Failed to mark received');
      }
    } catch {
      toast.error('Failed to mark received');
    } finally {
      setSaving(false);
      setReceivingId(null);
    }
  };

  // ----- Candidate-phase history (read-only, frozen; popup only) -----
  const legacy: any[] = Array.isArray(candidate?.clearanceMilestones) ? candidate.clearanceMilestones : [];
  const legacyDated = useMemo(
    () =>
      legacy
        .filter((m) => m && m.label && m.date)
        .sort((a, b) => String(a.date).localeCompare(String(b.date))),
    [legacy]
  );

  const sortedEvents = useMemo(
    () => [...events].sort((a, b) => (a.eventDate === b.eventDate ? a.id - b.id : a.eventDate.localeCompare(b.eventDate))),
    [events]
  );

  // R-38b (Phase 38 follow-on): History holds ONLY entries not already rendered
  // as rows at rest — i.e. the frozen legacy candidate-phase entries. Employee
  // events are dropped from both its contents and its count.
  const historyCount = legacyDated.length;

  // Phase 25H: eApp progress — a three-step workflow derived from the single
  // OPEN cycle. No artificial due dates: pending steps show a real elapsed
  // counter running from the previous completed step, and each remaining step
  // is clickable so it can be marked complete in place.
  const eventById = useMemo(() => {
    const m = new Map<number, MilestoneEvent>();
    for (const e of events) m.set(e.id, e);
    return m;
  }, [events]);

  const activeCycle = useMemo(() => {
    const open = cycles.filter((c) => c.state === 'open');
    if (open.length === 0) return null;
    return open.reduce((a, b) => (b.id > a.id ? b : a));
  }, [cycles]);

  const progressSteps = useMemo<ProgressStep[]>(() => {
    if (!activeCycle) return [];
    const initEvent = activeCycle.initiatedEventId != null ? eventById.get(activeCycle.initiatedEventId) : undefined;
    const apprEvent = activeCycle.approvedEventId != null ? eventById.get(activeCycle.approvedEventId) : undefined;
    const initDate = initEvent?.eventDate;
    const apprDate = apprEvent?.eventDate;
    const steps: ProgressStep[] = [
      {
        key: 'initiated',
        title: INITIATED_TITLES[activeCycle.variant] || 'eApp Initiated',
        fullLabel: initEvent ? EMPLOYEE_MILESTONE_LABELS[initEvent.key] || initEvent.key : 'eApp initiated',
        status: 'done',
        doneDate: initDate,
      },
    ];
    if (apprEvent) {
      steps.push({
        key: 'approved',
        title: 'eApp Approved',
        fullLabel: EMPLOYEE_MILESTONE_LABELS[APPROVED_KEY] || 'eApp approved',
        status: 'done',
        doneDate: apprDate,
        tookDays: initDate && apprDate ? daysBetween(initDate, apprDate) : undefined,
      });
      steps.push({
        key: 'final',
        title: 'Final Eligibility Granted',
        fullLabel: EMPLOYEE_MILESTONE_LABELS[FINAL_KEY] || 'Final eligibility granted',
        status: 'current',
        runningDays: apprDate ? daysSince(apprDate) : undefined,
        actionKey: FINAL_KEY,
      });
    } else {
      steps.push({
        key: 'approved',
        title: 'eApp Approved',
        fullLabel: EMPLOYEE_MILESTONE_LABELS[APPROVED_KEY] || 'eApp approved',
        status: 'current',
        runningDays: initDate ? daysSince(initDate) : undefined,
        actionKey: APPROVED_KEY,
      });
      steps.push({
        key: 'final',
        title: 'Final Eligibility Granted',
        fullLabel: EMPLOYEE_MILESTONE_LABELS[FINAL_KEY] || 'Final eligibility granted',
        status: 'upcoming',
        actionKey: FINAL_KEY,
      });
    }
    return steps;
  }, [activeCycle, eventById]);

  // Phase 25E follow-ups (document sent, awaiting return) — manual dates the
  // user set, kept with their real due pill and "Mark received".
  const manualFollowUps = useMemo(
    () =>
      sortedEvents
        .filter((e) => e.suspenseDate && !e.resolvedAt)
        .map((e) => ({ event: e, dueIso: String(e.suspenseDate) }))
        .sort((a, b) => a.dueIso.localeCompare(b.dueIso)),
    [sortedEvents]
  );

  // Phase 25I: the eApp Progress card is its OWN card, mounted in the RIGHT
  // column beside Employee Actions (section="progress") once a cycle has been
  // selected/opened. Real elapsed timers only — no artificial due dates.
  const progressSection =
    progressSteps.length > 0 || manualFollowUps.length > 0 ? (
      <div className={CARD_FOCAL}>
        {progressSteps.length > 0 && activeCycle && (
          <>
          <div className={CARD_HEADER}>
            <h3 className={CARD_TITLE}>eApp Progress</h3>
            <span className={`ml-auto whitespace-nowrap ${TAG}`}>
              {VARIANT_LABELS[activeCycle.variant] || activeCycle.variant}
            </span>
          </div>
          <div className="px-4 py-3.5">
            <ol>
              {progressSteps.map((step, i) => {
                const isLast = i === progressSteps.length - 1;
                return (
                  <li key={step.key} className="relative flex gap-3 pb-4 last:pb-0">
                    {!isLast && (
                      <span
                        className={`absolute left-[9px] top-[22px] bottom-0 w-px ${step.status === 'done' ? 'bg-green-200' : 'bg-slate-200'}`}
                      />
                    )}
                    <span className="relative z-10 flex-shrink-0 mt-0.5">
                      {step.status === 'done' ? (
                        <CheckCircle2 className="h-[18px] w-[18px] text-green-600" />
                      ) : step.status === 'current' ? (
                        <span className="flex h-[18px] w-[18px] items-center justify-center rounded-full border-2 border-[#1E2A45] bg-white">
                          <span className="h-1.5 w-1.5 rounded-full bg-[#1E2A45]" />
                        </span>
                      ) : (
                        <span className="block h-[18px] w-[18px] rounded-full border-2 border-slate-300 bg-white" />
                      )}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <span
                          className={`text-[13px] leading-tight ${step.status === 'upcoming' ? 'font-medium text-slate-400' : 'font-semibold text-slate-900'}`}
                          title={step.fullLabel}
                        >
                          {step.title}
                        </span>
                        {step.status !== 'done' && step.actionKey && canEdit && (
                          <button
                            type="button"
                            disabled={saving}
                            onClick={() => quickMark(step.actionKey!)}
                            title={`Record "${step.fullLabel}" as of today`}
                            className={
                              step.status === 'current'
                                ? `flex-shrink-0 ${BTN_PRIMARY_SM}`
                                : `flex-shrink-0 ${BTN_GHOST_SM}`
                            }
                          >
                            {markingKey === step.actionKey ? 'Saving...' : 'Mark complete'}
                          </button>
                        )}
                      </div>
                      <div className="mt-0.5 text-[11px] text-slate-500">
                        {step.status === 'done' && step.doneDate && (
                          <>
                            Completed {formatDate(step.doneDate)}
                            {typeof step.tookDays === 'number' ? ` · took ${daysText(step.tookDays)}` : ''}
                          </>
                        )}
                        {step.status === 'current' && (
                          <>In progress{typeof step.runningDays === 'number' ? ` · ${daysText(step.runningDays)} elapsed` : ''}</>
                        )}
                        {step.status === 'upcoming' && <>Up next</>}
                      </div>
                    </div>
                  </li>
                );
              })}
            </ol>
          </div>
          </>
        )}

        {manualFollowUps.length > 0 && (
          <div className={`px-4 py-3 ${progressSteps.length > 0 ? 'border-t border-slate-100' : ''}`}>
            <div className="flex items-center gap-1.5 mb-2">
              <Clock className="h-3.5 w-3.5 text-slate-400" />
              <span className={EYEBROW}>Awaiting documents</span>
            </div>
            <div className="flex flex-col gap-1.5">
              {manualFollowUps.map(({ event: e, dueIso }) => {
                const s = suspenseState(dueIso);
                return (
                  <div
                    key={`fu-${e.id}`}
                    className="flex items-center gap-2 rounded-md border border-slate-200 px-3 py-2"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="text-[12px] text-slate-700 leading-snug" title={e.key}>
                        {displayMilestoneLabel(employeeEventLabel(e))}
                      </div>
                      <div className="mt-1 flex items-center gap-1.5 flex-wrap">
                        <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-medium ${s.cls}`}>
                          <Clock className="w-3 h-3" />
                          {s.text} · {formatDate(dueIso)}
                        </span>
                        <span className="text-[10px] text-slate-400">sent/marked {formatDate(e.eventDate)}</span>
                      </div>
                    </div>
                    {canEdit && (
                      <button
                        type="button"
                        disabled={saving}
                        onClick={() => markReceived(e.id)}
                        className={`flex-shrink-0 ${BTN_COMPLETE_SM}`}
                        title="Mark this follow-up as received/complete"
                      >
                        <CheckCircle2 className="w-3 h-3" />
                        {receivingId === e.id ? 'Saving...' : 'Mark received'}
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>
    ) : (
      /* Phase 25L: designed ZERO-CYCLE empty state — the right column renders
         a real card ALWAYS (two-column lower band, no stranded whitespace).
         Presentation only: no due dates, no cycles strip, no supersede copy. */
      <div className={CARD_FOCAL}>
        <div className={CARD_HEADER}>
          <h3 className={CARD_TITLE}>eApp Progress</h3>
        </div>
        <div className="px-4 py-3.5">
          <div className="flex flex-col items-center text-center px-2 pb-1">
            <span className="flex h-9 w-9 items-center justify-center rounded-md bg-slate-100">
              <Shield className="h-[18px] w-[18px] text-slate-500" />
            </span>
            <div className="mt-2.5 text-[13px] font-semibold text-slate-900">No eApp cycle in progress</div>
            <p className="mt-1 text-[11.5px] leading-relaxed text-slate-500 max-w-[300px]">
              {canEdit
                ? 'Recording an eApp Initiated action starts a cycle and tracks it here through Approval and Final Eligibility.'
                : 'When an eApp Initiated action is recorded, the cycle is tracked here through Approval and Final Eligibility.'}
            </p>
          </div>
          <div className="mt-3 pt-3 border-t border-slate-100">
            <div className={`${EYEBROW} mb-1.5`}>Cycle types</div>
            <ul className="flex flex-col gap-1">
              {(['initial', 'upgrade', 'continuous_vetting'] as const).map((v) => (
                <li key={v} className="flex items-center gap-2 text-[11.5px] text-slate-600">
                  <span className="w-1.5 h-1.5 rounded-full bg-[#1E2A45]/30 flex-shrink-0" />
                  {INITIATED_TITLES[v].replace('eApp Initiated — ', '')}
                </li>
              ))}
            </ul>
          </div>
        </div>
      </div>
    );

  // section="progress" — render ONLY the eApp Progress card (right column mount).
  if (section === 'progress') return progressSection;
  return (
    <div className={CARD}>
      <div className={CARD_HEADER}>
        <div className="min-w-0">
          <h2 className={CARD_TITLE}>
            {phaseWord} Actions
            {/* Phase 40 §3: identical count wording on both mounts — "· N tracked". */}
            {sortedEvents.length > 0 && (
              <span className={`${COUNT_INLINE} tabular-nums`}>
                {' '}· {sortedEvents.length} tracked
              </span>
            )}
          </h2>
          {/* Phase 39 §6: separation-of-concerns subtitle. */}
          <p className="text-[12px] font-normal text-slate-400">Current record — one row per action</p>
        </div>
        <div className="ml-auto flex items-center gap-2">
          {/* R-38b: control hidden entirely when there are no legacy entries. */}
          {historyCount > 0 && (
            <button
              type="button"
              onClick={() => setShowHistory(true)}
              className={BTN_SECONDARY_SM}
            >
              Candidate history
              <span className={`${TAG} tabular-nums`}>{historyCount}</span>
            </button>
          )}
        </div>
      </div>

      <div className="px-4 py-3.5">
      {sortedEvents.length === 0 && (
        <p className="text-[12px] text-slate-400 mb-3">
          No {isEmployee ? 'employee' : 'candidate'} actions recorded yet{canEdit ? ' — record one below.' : '.'}
        </p>
      )}

      {/* Phase 38 §D: tracked actions render at rest (previously History-only —
          §U1 "suppressed at rest" ruling). Premium single-line rows: icon ·
          label · date, tabular numerals, one shared gutter, 9-row cap with a
          muted toggle. Phase 39 §1 correction: recorded-by IS serialized
          (markedByUserId on serializeMilestoneEvent); the detail route now
          resolves it to markedByName and rows render date · name in the
          right gutter, matching the candidate row pattern. R-38c: per-event
          edit/remove restored as
          hover controls on the rows at rest (revived from the pre-38F History
          handlers), matching the candidate-row hover pattern — canEdit mounts
          only; read-only mounts render the bare rows unchanged. */}
      {sortedEvents.length > 0 && (
        <div className="-mx-1 divide-y divide-slate-100">
          {(showAllEvents ? sortedEvents : sortedEvents.slice(0, 9)).map((e) =>
            canEdit && editingId === e.id ? (
              /* R-38c: inline edit — revived startEdit/saveEdit fields (date ·
                 alert · note), previously mounted in the History modal. */
              <div key={e.id} className="px-1 py-2">
                <div className="flex flex-wrap items-end gap-2">
                  <div className="w-[150px]">
                    <label className={`block mb-1 ${FIELD_LABEL}`}>Date of action</label>
                    <input
                      type="date"
                      value={editDate}
                      max={todayIso()}
                      onChange={(ev) => setEditDate(ev.target.value)}
                      className={`w-full ${INPUT} tabular-nums`}
                    />
                  </div>
                  <div className="w-[150px]">
                    <label className={`block mb-1 ${FIELD_LABEL}`}>Alert <span className="font-normal text-slate-400">optional</span></label>
                    <input
                      type="date"
                      value={editSuspense}
                      onChange={(ev) => setEditSuspense(ev.target.value)}
                      className={`w-full ${INPUT} tabular-nums`}
                      title="Follow-up/alert date (leave empty for none)"
                    />
                  </div>
                  <div className="min-w-[160px] flex-1">
                    <label className={`block mb-1 ${FIELD_LABEL}`}>Note <span className="font-normal text-slate-400">optional</span></label>
                    <input
                      type="text"
                      value={editNote}
                      onChange={(ev) => setEditNote(ev.target.value)}
                      className={`w-full ${INPUT}`}
                    />
                  </div>
                  <div className="flex items-center gap-1 pb-0.5">
                    <button type="button" disabled={saving} onClick={saveEdit} className={BTN_PRIMARY_SM}>
                      {saving ? 'Saving' : 'Save'}
                    </button>
                    <button type="button" onClick={() => setEditingId(null)} className={BTN_GHOST_SM}>
                      Cancel
                    </button>
                  </div>
                </div>
              </div>
            ) : (
              <div
                key={e.id}
                className={`group flex h-8 items-center gap-2 rounded px-1 ${canEdit ? 'hover:bg-slate-50 transition-colors' : ''}`}
                title={`${displayMilestoneLabel(employeeEventLabel(e))}${e.note ? ` — ${e.note}` : ''}`}
              >
                <CheckCircle2 className="h-[15px] w-[15px] flex-shrink-0 text-green-600" />
                <span className="min-w-0 flex-1 truncate text-[12.5px] text-slate-800">
                  {displayMilestoneLabel(employeeEventLabel(e))}
                </span>
                {canEdit && (
                  /* Hover-reveal icon actions — same reveal pattern as the
                     candidate tracked rows (opacity-0 → group-hover). */
                  <div className="flex flex-shrink-0 items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
                    <button
                      type="button"
                      onClick={() => startEdit(e)}
                      className="flex items-center rounded p-1 text-slate-300 transition-colors hover:text-slate-600"
                      title="Edit date/note"
                    >
                      <Pencil className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setRemovingId(e.id)}
                      className="flex items-center rounded p-1 text-slate-300 transition-colors hover:text-slate-600"
                      title="Remove action"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}
                <span className="flex-shrink-0 text-[11.5px] text-slate-500 tabular-nums">{formatDate(e.eventDate)}{e.markedByName ? <span className="text-slate-400">{` · ${e.markedByName}`}</span> : null}</span>
              </div>
            )
          )}
          {sortedEvents.length > 9 && (
            <button
              type="button"
              onClick={() => setShowAllEvents((v) => !v)}
              className="mt-0.5 px-1 text-[11.5px] font-medium text-slate-400 hover:text-slate-600"
            >
              {showAllEvents ? 'Show fewer' : `Show all (${sortedEvents.length})`}
            </button>
          )}
        </div>
      )}

      {/* Phase 38 §B: always-open progressive recorder — the Action select is
          the only control at rest; picking an action reveals Date · Alert,
          then Note · Record action. Phase 41: Custom optgroup ("Other — write
          your own") mirrors the candidate mount — sentinel key 'custom',
          record-only always, label stored per record in custom_label. Enter
          records; Escape clears; clearing the select collapses and discards. */}
      {canEdit && (
        <div
          className={sortedEvents.length > 0 ? 'mt-2 border-t border-slate-100 pt-3' : ''}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.target as HTMLElement).tagName !== 'TEXTAREA') {
              e.preventDefault();
              markAction();
            } else if (e.key === 'Escape') {
              resetAdd();
            }
          }}
        >
          <select
            value={addKey}
            onChange={(e) => {
              const v = e.target.value;
              if (!v) { resetAdd(); return; }
              setAddKey(v);
              if (!dateTouched) setAddDate(todayIso());
            }}
            className={`w-full ${INPUT}`}
          >
            <option value="">Select an action</option>
            <optgroup label="Cycle actions — open, advance, complete, or cancel an eApp cycle">
              {CYCLE_ACTION_OPTIONS.map((m) => (
                <option key={m.key} value={m.key}>{displayMilestoneLabel(m.label)}</option>
              ))}
            </optgroup>
            <optgroup label="Record-only events — dated history entries, no cycle effect">
              {RECORD_ONLY_OPTIONS.map((m) => (
                <option key={m.key} value={m.key}>{displayMilestoneLabel(m.label)}</option>
              ))}
            </optgroup>
            <optgroup label="Custom">
              <option value={CUSTOM_EVENT_KEY}>Other — write your own</option>
            </optgroup>
          </select>

          {addKey && (
            <div className="mt-3 space-y-3 motion-safe:animate-[recorder-reveal_130ms_ease-out]">
              {addKey === CUSTOM_EVENT_KEY && (
                <div>
                  <label className={`block mb-1 ${FIELD_LABEL}`}>Action name</label>
                  <input
                    type="text"
                    value={addCustomName}
                    maxLength={CUSTOM_LABEL_MAX}
                    onChange={(e) => { setAddCustomName(e.target.value); setAddCustomError(''); }}
                    placeholder="Short name, e.g. Polygraph scheduled"
                    className={`w-full ${INPUT}`}
                  />
                  {addCustomError && (
                    <p className="mt-1 text-[11.5px] text-red-600">{addCustomError}</p>
                  )}
                </div>
              )}
              <div className="flex flex-wrap gap-3">
                <div className="w-[150px]">
                  <label className={`block mb-1 ${FIELD_LABEL}`}>Date of action</label>
                  <input
                    type="date"
                    value={addDate}
                    max={todayIso()}
                    onClick={(e) => { try { (e.currentTarget as any).showPicker?.(); } catch {} }}
                    onChange={(e) => { setAddDate(e.target.value); setDateTouched(true); }}
                    className={`w-full ${INPUT} tabular-nums`}
                  />
                </div>
                <div className="w-[150px]">
                  <label className={`block mb-1 ${FIELD_LABEL}`}>Alert <span className="font-normal text-slate-400">optional</span></label>
                  <input
                    type="date"
                    value={addSuspense}
                    min={todayIso()}
                    onClick={(e) => { try { (e.currentTarget as any).showPicker?.(); } catch {} }}
                    onChange={(e) => setAddSuspense(e.target.value)}
                    className={`w-full ${INPUT} tabular-nums`}
                    title="In-app follow-up alert — shows as awaiting until marked received"
                  />
                </div>
              </div>
              <div className="flex flex-col sm:flex-row sm:items-end gap-3">
                <div className="flex-1 min-w-0">
                  <label className={`block mb-1 ${FIELD_LABEL}`}>Note <span className="font-normal text-slate-400">optional</span></label>
                  <input
                    type="text"
                    value={addNote}
                    onChange={(e) => setAddNote(e.target.value)}
                    placeholder={addKey === CUSTOM_EVENT_KEY ? 'Describe what happened' : CYCLE_ACTION_KEYS.has(addKey) ? 'Why this cycle step happened — kept in the audit trail' : 'Any detail worth keeping with this date'}
                    className={`w-full ${INPUT}`}
                  />
                </div>
                <button
                  type="button"
                  onClick={markAction}
                  className={`flex-shrink-0 ${BTN_PRIMARY}`}
                >
                  {saving ? 'Saving' : 'Record action'}
                </button>
              </div>
              <p className="text-right text-[12px] text-slate-400">Appears in Activity. No email is sent.</p>
            </div>
          )}
        </div>
      )}
      </div>

      {/* R-38b: Candidate history popup — frozen legacy candidate-phase entries ONLY. */}
      {showHistory && (
        <div className="fixed inset-0 z-40 flex items-center justify-center">
          <div className="absolute inset-0 bg-slate-900/45" onClick={() => setShowHistory(false)} />
          <div
            className="relative flex w-full max-w-3xl mx-3 sm:mx-4 max-h-[85vh] flex-col rounded-lg border border-slate-200 bg-white shadow-xl"
          >
            <div className="flex items-center justify-between border-b border-slate-100 px-5 py-3.5">
              <h3 className="text-[14px] font-semibold text-slate-900">Candidate history</h3>
              <button type="button" onClick={() => setShowHistory(false)} className="p-1.5 rounded-md text-slate-400 hover:text-slate-600 hover:bg-slate-100" title="Close">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="overflow-y-auto px-5 py-4">
              {historyCount === 0 ? (
                <p className="text-[12.5px] text-slate-400 italic">No history on record yet.</p>
              ) : (
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200">
                      <th className="py-2 pr-4 text-[10.5px] uppercase tracking-[0.05em] font-semibold text-slate-400 whitespace-nowrap">Date</th>
                      <th className="py-2 pr-4 text-[10.5px] uppercase tracking-[0.05em] font-semibold text-slate-400 whitespace-nowrap">Phase</th>
                      <th className="py-2 pr-4 text-[10.5px] uppercase tracking-[0.05em] font-semibold text-slate-400">Entry</th>
                      <th className="py-2 pr-4 text-[10.5px] uppercase tracking-[0.05em] font-semibold text-slate-400">Note</th>
                      {canEdit && <th className="py-2 text-[10.5px] uppercase tracking-[0.05em] font-semibold text-slate-400" />}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {legacyDated.map((m: any, i: number) => (
                      <tr key={`legacy-${i}`}>
                        <td className="py-2 pr-4 text-[12px] text-slate-600 whitespace-nowrap align-top">{formatDate(m.date)}</td>
                        <td className="py-2 pr-4 align-top">
                          <span className={TAG}>Candidate</span>
                        </td>
                        <td className="py-2 pr-4 text-[12px] text-slate-700 align-top">
                          <span className="inline-flex items-center gap-1.5">
                            <CheckCircle2 className="h-3.5 w-3.5 text-green-600 flex-shrink-0" />
                            {displayMilestoneLabel(m.label)}
                          </span>
                        </td>
                        <td className="py-2 pr-4 text-[11.5px] text-slate-500 align-top">{m.note ? m.note : '—'}</td>
                        {canEdit && <td className="py-2 align-top text-[10px] text-slate-300 whitespace-nowrap">read-only</td>}
                      </tr>
                    ))}
                    {/* R-38b: employee events removed from History — they render as
                        tracked rows at rest in the card body. */}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Remove confirm dialog */}
      {removingId !== null && (
        <div className="fixed inset-0 z-50 flex items-center justify-center">
          <div className="absolute inset-0 bg-slate-900/45" onClick={() => !saving && setRemovingId(null)} />
          <div className="relative w-full max-w-sm mx-3 sm:mx-4 max-h-[85vh] overflow-y-auto rounded-lg border border-slate-200 bg-white shadow-xl">
            <div className="border-b border-slate-100 px-5 py-3.5">
              <h3 className="text-[14px] font-semibold text-slate-900">Remove action?</h3>
            </div>
            <p className="px-5 py-4 text-[12.5px] text-slate-600">
              {(() => {
                // R-38c: state the ACTUAL cycle consequence (mirrors the DELETE
                // route): initiated anchor → cycle voided (final, R-28b);
                // approved anchor → step unlinked; final anchor on a closed
                // cycle → cycle reopens; otherwise no cycle effect.
                const ev = sortedEvents.find((e) => e.id === removingId);
                const label = ev ? displayMilestoneLabel(employeeEventLabel(ev)) : '';
                const anchored = ev
                  ? cycles.find(
                      (c) =>
                        c.initiatedEventId === ev.id ||
                        c.approvedEventId === ev.id ||
                        c.finalEventId === ev.id
                    )
                  : undefined;
                let consequence: React.ReactNode = 'It has no cycle effect.';
                if (anchored && ev) {
                  if (anchored.initiatedEventId === ev.id) {
                    consequence = (
                      <>It opened eApp cycle #{anchored.id} — removing it <span className="font-semibold">voids that cycle, and voiding is final</span>.</>
                    );
                  } else if (anchored.approvedEventId === ev.id) {
                    consequence = <>It anchors the eApp Approved step of cycle #{anchored.id} — removing it steps that cycle back to awaiting approval.</>;
                  } else if (anchored.finalEventId === ev.id) {
                    consequence =
                      anchored.state === 'closed' ? (
                        <>It anchors Final Eligibility on cycle #{anchored.id} — removing it reopens that cycle.</>
                      ) : (
                        <>It anchors Final Eligibility on cycle #{anchored.id} — removing it unlinks that step.</>
                      );
                  }
                }
                return (
                  <>The entry <span className="font-semibold">{label}</span> will be removed from the log. {consequence} This is recorded in the audit log.</>
                );
              })()}
            </p>
            <div className="flex justify-end gap-2 border-t border-slate-100 px-5 py-3">
              <button
                type="button"
                disabled={saving}
                onClick={() => setRemovingId(null)}
                className={`${BTN_GHOST} disabled:opacity-50`}
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => removeEvent(removingId)}
                className="inline-flex items-center gap-1.5 rounded-md bg-red-600 px-3 py-1.5 text-[12.5px] font-semibold text-white hover:bg-red-700 disabled:bg-slate-200 disabled:text-slate-400"
              >
                {saving ? 'Removing...' : 'Remove'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
