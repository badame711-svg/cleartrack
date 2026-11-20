'use client';
import React, { useEffect, useState, useCallback, useRef, useMemo } from 'react';
import { useSession } from 'next-auth/react';
import { useRouter, useParams } from 'next/navigation';
import AppLayout from '@/components/app-layout';
import ConversationThread from '@/components/conversation-thread';
import CandidateNotesPanel from '@/components/candidate-notes-panel';
import { securityDocsTimerInfo, govDocsTimerInfo, OVERDUE_THRESHOLD_DAYS, GOV_OVERDUE_THRESHOLD_DAYS } from '@/lib/overdue';
import { actionRecordedToast, type ActionNotificationView } from '@/lib/action-toast';
import { MILESTONE_OPTIONS, LABEL_MIGRATION, timedMilestones, MILESTONE_CYCLE_EVENT_KEYS, displayMilestoneLabel, mergeCycleEventRows, type MergedCycleRow } from '@/lib/milestones';
import { sanitizeFreeText } from '@/lib/sanitize';

import {
  ArrowLeft, Shield,
  FileText, CheckCircle, Circle, CheckSquare, Award,
  Save, Trash2, Plus, X, Send, Pencil, RefreshCw, History,
  Archive, ArchiveRestore, Copy, Link2, Bell, BellOff, MoreHorizontal, Clock,
  FolderOpen, ChevronDown, Info, Users,
} from 'lucide-react';
import { toast } from 'sonner';
import EmployeeMilestonesCard from '@/components/employee-milestones-card';
import { formatDate, formatDateTime } from '@/lib/format';

// Phase 65d: thrown by patchCandidate on 423 (soft-deleted record) so generic
// catch blocks do not stack a second toast on the server's message.
class DeletedRecordError extends Error {}

const PROCESSING_TYPE_OPTIONS = ['Crossover', 'Initial', 'Upgrade', 'Transfer', 'Periodic Reinvestigation'];

// Phase 38 §C: sentinel value for the "Other — write your own" recorder option.
// The custom branch keys off this VALUE — never the typed text — so a custom
// label can never map to a cycle key or POST /milestone-events (§C2).
const CUSTOM_ACTION_KEY = '__custom__';

// Phase 5A compact info cell — 10.5px uppercase label over 13.5px value, no
// per-field icons. Narrative (long-text) cells use regular weight and a
// textarea in edit mode. Empty values render "—".
function Field({ label, value, fieldKey, type, options, multiline, narrative, className, editing, editForm, setEditForm, children }: {
  label: string; value: string | null | undefined; fieldKey?: string; type?: string;
  options?: string[]; multiline?: boolean; narrative?: boolean; className?: string;
  editing?: boolean; editForm?: Record<string, string>; setEditForm?: React.Dispatch<React.SetStateAction<Record<string, string>>>;
  children?: React.ReactNode;
}) {
  const inputCls = 'w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-[13px] text-slate-800 placeholder:text-slate-400 focus:border-[#1E2A45]/60 focus:outline-none focus:ring-2 focus:ring-[#1E2A45]/10';
  return (
    <div className={className || ''}>
      <p className="text-[11px] font-medium text-slate-500 mb-0.5 leading-tight">{label}</p>
      {editing && fieldKey && editForm && setEditForm ? (
        multiline ? (
          <textarea
            value={editForm[fieldKey] ?? ''}
            onChange={(e) => setEditForm((prev) => ({ ...prev, [fieldKey]: e.target.value }))}
            rows={2}
            className={`${inputCls} resize-none`}
            placeholder={label}
          />
        ) : options ? (
          <select
            value={editForm[fieldKey] ?? ''}
            onChange={(e) => setEditForm((prev) => ({ ...prev, [fieldKey]: e.target.value }))}
            className={inputCls}
          >
            <option value="">— Select —</option>
            {options.map((opt) => (
              <option key={opt} value={opt}>{opt}</option>
            ))}
          </select>
        ) : (
          <input
            type={type || 'text'}
            value={editForm[fieldKey] ?? ''}
            onChange={(e) => setEditForm((prev) => ({ ...prev, [fieldKey]: e.target.value }))}
            className={inputCls}
            placeholder={label}
          />
        )
      ) : (
        <p className={`text-[13px] text-slate-800 leading-snug ${narrative ? '' : 'font-medium'}`}>{value || '—'}</p>
      )}
      {children}
    </div>
  );
}

export default function CandidateDetailClient() {
  const { data: session } = useSession() || {};
  const router = useRouter();
  const params = useParams();
  const role = (session?.user as any)?.role ?? 'recruiter';
  const perms: string[] = (session?.user as any)?.permissions ?? [];

  // Phase 2A §6: managers and recruiters now get a read-only candidate detail
  // page (no redirect). Edit affordances are driven by the server-supplied
  // _access flag, never by client-side role guesses.
  const [candidate, setCandidate] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  // Server-driven edit capability (§6): 'edit' only for admin/security with
  // manage_candidates. Everything edit-related is REMOVED from the DOM (not
  // just disabled) when canEdit is false.
  const canEdit = candidate?._access === 'edit';
  // Phase 47: intake date is a security/admin-only edit (server-enforced in PATCH).
  const canEditIntake = role === 'admin' || role === 'security';
  const [editingInfo, setEditingInfo] = useState(false);
  const [editForm, setEditForm] = useState<Record<string, string>>({});
  const [savingInfo, setSavingInfo] = useState(false);

  // Phase 5A sticky header: subtle shadow once the page has scrolled, and a
  // ⋯ overflow menu holding Archive / Delete (spec §4.3 — off the top level).
  const [scrolled, setScrolled] = useState(false);
  const [showOverflow, setShowOverflow] = useState(false);
  const overflowRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 8);
    window.addEventListener('scroll', onScroll, { passive: true });
    onScroll();
    return () => window.removeEventListener('scroll', onScroll);
  }, []);
  useEffect(() => {
    if (!showOverflow) return;
    const onDown = (e: MouseEvent) => {
      if (overflowRef.current && !overflowRef.current.contains(e.target as Node)) setShowOverflow(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setShowOverflow(false); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey); };
  }, [showOverflow]);

  const candidateId = params?.id;

  // Phase 56 §3: monotonically increasing feed-refresh signal for
  // <ConversationThread />. Bumped on every candidate refetch and every
  // successful PATCH so recorded actions surface in Activity without a reload.
  const [feedVersion, setFeedVersion] = useState(0);

  const fetchCandidate = useCallback(() => {
    if (!candidateId) return;
    fetch(`/api/candidates/${candidateId}`)
      .then((r: any) => r?.json?.())
      .then((d: any) => {
        if (d?.error) {
          toast.error(d.error);
          router.push('/candidates');
          return;
        }
        setCandidate(d);
        // Phase 56 §3: any server refetch is a feed-refresh signal too.
        setFeedVersion((v) => v + 1);
      })
      .catch(() => toast.error('Failed to load candidate'))
      .finally(() => setLoading(false));
  }, [candidateId, router]);

  useEffect(() => {
    fetchCandidate();
  }, [fetchCandidate]);

  // Phase 20: on load, warn once per candidate about any timed milestone that is
  // due within 1 day or already ended. IN-APP ONLY (decision A) — a toast, no
  // email/push. Mirrors how the security-docs timer surfaces due-soon state.
  const timerWarnRef = useRef<string | null>(null);
  useEffect(() => {
    if (!candidate?.id) return;
    const key = String(candidate.id);
    if (timerWarnRef.current === key) return;
    timerWarnRef.current = key;
    for (const info of timedMilestones(candidate.clearanceMilestones)) {
      if (info.state === 'due_soon') {
        toast.warning(info.daysLeft === 0 ? `“${displayMilestoneLabel(info.label)}” timer ends today` : `“${displayMilestoneLabel(info.label)}” timer ends tomorrow`);
      } else if (info.state === 'ended') {
        toast.warning(`“${displayMilestoneLabel(info.label)}” timer has ended`);
      }
    }
  }, [candidate?.id, candidate?.clearanceMilestones]);

  // PATCH responses omit the _-prefixed metadata (_access, _mentionables, _muted,
  // _unreadMessageCount) that GET includes. Merge updates over the previous state
  // so edit chrome and messaging UI don't vanish after a save.
  const applyCandidateUpdate = (updated: any) => {
    // Phase 56 §3: every successful PATCH (recorded action, row edit, timer
    // change, removal) may have written audit rows the Activity feed derives
    // from. messageCount does not move on those, so signal the thread directly.
    setFeedVersion((v) => v + 1);
    setCandidate((prev: any) => {
      if (!prev) return updated;
      return {
        ...updated,
        _access: updated?._access ?? prev._access,
        _mentionables: updated?._mentionables ?? prev._mentionables,
        _unreadMessageCount: updated?._unreadMessageCount ?? prev._unreadMessageCount,
        _muted: updated?._muted ?? prev._muted,
      };
    });
  };

  const handleMarkForm = async (formName: string, received: boolean) => {
    try {
      const res = await fetch(`/api/candidates/${candidateId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(received ? { markFormReceived: formName } : { unmarkFormReceived: formName }),
      });
      if (!res.ok) throw new Error();
      const updated = await res.json();
      applyCandidateUpdate(updated);
      toast.success(received ? `"${formName}" marked as received` : `"${formName}" unmarked`);
    } catch (e) {
      if (!(e instanceof DeletedRecordError)) toast.error('Failed to update form status');
    }
  };

  const handleMarkAllForms = async () => {
    try {
      const res = await fetch(`/api/candidates/${candidateId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ markAllFormsReceived: true }),
      });
      if (!res.ok) throw new Error();
      const updated = await res.json();
      applyCandidateUpdate(updated);
      toast.success('All forms marked as received');
    } catch (e) {
      if (!(e instanceof DeletedRecordError)) toast.error('Failed to mark all forms');
    }
  };

  // ===== Delete (soft) with typed-last-name confirmation =====
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [deleteConfirmText, setDeleteConfirmText] = useState('');
  const [deleting, setDeleting] = useState(false);

  const handleDeleteCandidate = async () => {
    if (deleteConfirmText.trim().toLowerCase() !== (candidate?.lastName || '').trim().toLowerCase()) return;
    setDeleting(true);
    try {
      const res = await fetch(`/api/candidates/${candidateId}`, { method: 'DELETE' });
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        toast.error(d?.error || 'Could not delete this record. Refresh the page and try again.');
        return;
      }
      toast.success('Record deleted. Admins can restore it for 90 days.');
      router.push('/candidates');
    } catch (e) {
      if (!(e instanceof DeletedRecordError)) toast.error('Could not delete this record. Check your connection and try again.');
    } finally {
      setDeleting(false);
    }
  };

  // ===== Archive / Unarchive =====
  const [archiving, setArchiving] = useState(false);
  const handleToggleArchive = async () => {
    const target = !candidate?.archivedAt;
    setArchiving(true);
    try {
      const res = await fetch(`/api/candidates/${candidateId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ archived: target }),
      });
      if (!res.ok) throw new Error();
      const updated = await res.json();
      applyCandidateUpdate(updated);
      toast.success(target ? 'Record archived. It stays visible with an Archived badge.' : 'Record unarchived.');
    } catch (e) {
      if (!(e instanceof DeletedRecordError)) toast.error('Could not update the archive state. Refresh the page and try again.');
    } finally {
      setArchiving(false);
    }
  };


  const [showClearedConfirm, setShowClearedConfirm] = useState(false);
  const [clearingCandidate, setClearingCandidate] = useState(false);
  // Phase 49: optional cleared date (security/admin only), viewer's LOCAL
  // calendar day as YYYY-MM-DD. Set when the dialog opens (event handler, no
  // SSR involvement) and sent as `clearedDate` alongside markCleared.
  const [clearedDateInput, setClearedDateInput] = useState('');
  const localTodayIso = () => {
    const d = new Date();
    const p = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  };
  const openClearedConfirm = () => {
    setClearedDateInput(localTodayIso());
    setShowClearedConfirm(true);
  };

  // Phase 22B B.1: person-type change (Candidate ⇄ Employee). The dropdown is
  // controlled by candidate.personType — changing it only opens the confirm
  // dialog; nothing is written until the dialog is confirmed. No notifications
  // are sent on conversion (server-enforced; the PATCH write gate audits it).
  const [typeConfirm, setTypeConfirm] = useState<'candidate' | 'employee' | null>(null);
  const [changingType, setChangingType] = useState(false);
  const doChangeType = async (target: 'candidate' | 'employee') => {
    setChangingType(true);
    try {
      const updated = await patchCandidate({ personType: target });
      if (updated) toast.success(target === 'employee' ? 'Moved to Employees' : 'Moved to Candidates');
    } catch (e) {
      if (!(e instanceof DeletedRecordError)) toast.error('Failed to change record type');
    } finally {
      setChangingType(false);
      setTypeConfirm(null);
    }
  };

  const doMarkCleared = async (notifyPersonnel: boolean) => {
    setClearingCandidate(true);
    try {
      const res = await fetch(`/api/candidates/${candidateId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          markCleared: true,
          ...(canEditIntake && clearedDateInput ? { clearedDate: clearedDateInput } : {}),
        }),
      });
      if (!res.ok) throw new Error();
      const updated = await res.json();
      applyCandidateUpdate(updated);
      toast.success('Candidate marked as cleared');

      if (notifyPersonnel) {
        // Gather all assigned personnel
        const p = (updated?.personnel as any) || {};
        const allPeople: { name: string; email: string }[] = [];
        ['managers', 'recruiters', 'security'].forEach(key => {
          ((p?.[key] as any[]) ?? []).forEach((m: any) => {
            if (m.email) allPeople.push({ name: m.name || '', email: m.email });
          });
        });
        ((updated?.assignments ?? []) as any[]).forEach((a: any) => {
          if (a?.recruiter?.email && !allPeople.some(pp => pp.email === a.recruiter.email)) {
            allPeople.push({ name: a.recruiter.name || '', email: a.recruiter.email });
          }
        });

        if (allPeople.length > 0) {
          // Phase 14 (Fix C): no blind send. Open the shared send-confirmation
          // modal with the cleared message fixed and all personnel pre-selected;
          // nothing is emailed until the user confirms there.
          const all: Record<string, boolean> = {};
          allPeople.forEach(pp => { all[pp.email] = true; });
          setQuickSendRecipients(all);
          setSendFixedMessage(`${updated.firstName} ${updated.lastName} has cleared security.`);
          setSendSelectedLabels({});
          setSendModalSource('cleared');
          setSendModalOpen(true);
        } else {
          toast.info('No personnel assigned to notify');
        }
      }
    } catch (e) {
      if (!(e instanceof DeletedRecordError)) toast.error('Failed to mark as cleared');
    } finally {
      setClearingCandidate(false);
      setShowClearedConfirm(false);
    }
  };

  // Clearance milestones — Phase 11: catalog moved to lib/milestones.ts (shared
  // with the read-only candidate view). Behavior unchanged.

  // Notifications: 3 states per item — inactive, active (selected), complete (has date)
  // All MILESTONE_OPTIONS always shown. Only active/complete items are persisted.
  type MilestoneEntry = { label: string; date: string; addedBy?: string; active?: boolean; sentAt?: string; sentTo?: string; completedAt?: string; timed?: boolean; timerEndDate?: string; timerStartedAt?: string; timerCompletedAt?: string; note?: string; eventId?: number };
  // Phase 44 §1: a rendered Candidate Actions row — a JSON entry, or a live
  // milestone_event (fromEvent) with any JSON counterpart folded in.
  type ActionRow = MergedCycleRow<MilestoneEntry> & { rowKey: string };
  const [notifItems, setNotifItems] = useState<MilestoneEntry[]>([]);
  // Phase 38 §B: always-open progressive recorder (replaces the Phase 31
  // "+ Record action" toggle) — the Action select IS the resting state; the
  // other fields render only once an action is chosen. Cycle labels still
  // dual-write a milestone_event so the eApp machinery binds.
  const [recKey, setRecKey] = useState('');
  const [recDate, setRecDate] = useState(() => new Date().toISOString().split('T')[0]);
  // Phase 40 §1: pencil inline edit on candidate tracked rows (date · alert ·
  // note), mirroring the employee card's R-38c pattern. Label-keyed in-place
  // write through saveMilestonesToDB → patchCandidate (stale-write guard
  // unchanged). No before-snapshot: candidate_updated audit carries field
  // names only, and widening it would be an API change (out of scope).
  // Phase 44 §1 (F-3 option c): the editor is keyed by ROW (`label#eventId`),
  // not by label — two cycles of the same label are now two rows.
  const [editingLabel, setEditingLabel] = useState<string | null>(null);
  // Phase 73 §A1: which employee Security Documents row has its date input open.
  const [empSecDocEditing, setEmpSecDocEditing] = useState<string | null>(null);
  const [editingRow, setEditingRow] = useState<ActionRow | null>(null);
  const [editDate, setEditDate] = useState('');
  const [editAlert, setEditAlert] = useState('');
  const [editNote, setEditNote] = useState('');
  const [editSaving, setEditSaving] = useState(false);
  const [recDateTouched, setRecDateTouched] = useState(false);
  const [recAlert, setRecAlert] = useState('');
  const [recNote, setRecNote] = useState('');
  const [recSaving, setRecSaving] = useState(false);
  // Phase 38 §C: "Other — write your own" custom action name + inline error.
  const [recCustomName, setRecCustomName] = useState('');
  const [recCustomError, setRecCustomError] = useState('');
  // Phase 38 §D6: tracked-list 9-row cap toggle (one state — only one of the
  // editable / read-only candidate variants renders per user).
  const [showAllActions, setShowAllActions] = useState(false);


  // Label migration map — Phase 11: moved to lib/milestones.ts (shared).


  // Build the full list from options + saved data on load
  useEffect(() => {
    if (candidate) {
      const stored = candidate.clearanceMilestones;
      const savedMap = new Map<string, MilestoneEntry>();
      if (Array.isArray(stored) && stored.length > 0) {
        stored.forEach((m: any) => {
          const migratedLabel = LABEL_MIGRATION[m.label] || m.label || '';
          savedMap.set(migratedLabel, { label: migratedLabel, date: m.date || '', addedBy: m.addedBy || '', active: true, sentAt: m.sentAt || '', sentTo: m.sentTo || '', completedAt: m.completedAt || '', timed: m.timed === true, timerEndDate: m.timerEndDate || '', timerStartedAt: m.timerStartedAt || '', timerCompletedAt: m.timerCompletedAt || '', note: m.note || '', eventId: typeof m.eventId === 'number' ? m.eventId : undefined });
        });
      }
      const fullList: MilestoneEntry[] = MILESTONE_OPTIONS.map(opt => {
        if (savedMap.has(opt)) return savedMap.get(opt)!;
        return { label: opt, date: '', addedBy: '', active: false };
      });
      // Add any saved custom ones not in options
      savedMap.forEach((val, key) => {
        if (!MILESTONE_OPTIONS.includes(key)) fullList.push(val);
      });
      // Sort: complete first → active second → inactive last
      fullList.sort((a, b) => {
        const aScore = a.date ? 2 : a.active ? 1 : 0;
        const bScore = b.date ? 2 : b.active ? 1 : 0;
        return bScore - aScore;
      });
      setNotifItems(fullList);
    }
  }, [candidate]);

  const currentUserName = session?.user?.name || session?.user?.email || 'Unknown';

  // Click an inactive item → activate it (means "candidate needs this")
  // Click an active item → deactivate it (clears completion too)
  // Phase 4A §7.4c: concurrency-guarded PATCH. Every data edit carries
  // expectedUpdatedAt; on 409 the server rejected a stale write — toast,
  // refetch, and return null so callers can bail out.
  const patchCandidate = async (body: Record<string, any>): Promise<any | null> => {
    const expectedUpdatedAt = candidate?.updatedAt ? new Date(candidate.updatedAt).getTime() : undefined;
    const res = await fetch(`/api/candidates/${candidateId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...body, expectedUpdatedAt }),
    });
    if (res.status === 409) {
      toast.error('Updated by someone else — refreshed');
      await fetchCandidate();
      return null;
    }
    // Phase 65d: 423 Locked = soft-deleted record. Surface the server's message
    // once; callers' generic catch blocks skip their own toast for this error.
    if (res.status === 423) {
      const d: any = await res.json().catch(() => ({}));
      toast.error(d?.error || 'This record is deleted. Restore it before making changes.');
      throw new DeletedRecordError();
    }
    if (!res.ok) {
      // Phase 71 §1.4: carry the server's plain 400 message (training-date rule)
      // on the thrown error; only saveEditInfo displays it, other callers keep
      // their generic toasts.
      const d = res.status === 400 ? await res.json().catch(() => null) : null;
      throw new Error(typeof d?.error === 'string' ? d.error : '');
    }
    // Phase 65 §3: `actionNotification` is a sibling key the server adds ONLY when
    // the action_recorded enqueue ran. Strip it so applyCandidateUpdate never
    // sees it; hand it back on the returned object for the recorder toast.
    const { actionNotification, ...updated } = await res.json();
    applyCandidateUpdate(updated);
    return actionNotification ? { ...updated, actionNotification } : updated;
  };

  // Phase 65 §3: recorder toast copy lives in lib/action-toast.ts (shared
  // with the Employee Milestones card). Verb is "Will notify".
  type ActionNotification = ActionNotificationView;

  // Helper: persist milestones to DB from a given items array.
  // Phase 65 §3: returns the PATCH's actionNotification (undefined when the
  // server emitted none) — only recordCandidateAction reads it.
  const saveMilestonesToDB = async (items: MilestoneEntry[]): Promise<ActionNotification | undefined> => {
    const sorted = [...items].sort((a, b) => {
      const aScore = a.date ? 2 : a.active ? 1 : 0;
      const bScore = b.date ? 2 : b.active ? 1 : 0;
      return bScore - aScore;
    });
    setNotifItems(sorted);
    const toSave = sorted
      .filter(m => m.active || m.date || m.timed)
      .map(({ label, date, addedBy, sentAt, sentTo, completedAt, timed, timerEndDate, timerStartedAt, timerCompletedAt, note, eventId }) => ({ label, date, addedBy, sentAt, sentTo, completedAt, timed, timerEndDate, timerStartedAt, timerCompletedAt, note, eventId }));
    const updated = await patchCandidate({ clearanceMilestones: toSave });
    return updated?.actionNotification ?? undefined;
  };

  // Phase 31: entries recorded through a cycle action carry a linked
  // milestone_event (eventId). Removing/unchecking such an entry DELETEs the
  // event FIRST (server-side cancel parity: deleting an initiated event voids
  // its cycle); on failure the local entry is left untouched.
  const deleteLinkedEvent = async (entry: MilestoneEntry): Promise<boolean> => {
    if (!entry.eventId) return true;
    try {
      const res = await fetch(`/api/candidates/${candidateId}/milestone-events/${entry.eventId}`, { method: 'DELETE' });
      if (!res.ok && res.status !== 404) {
        const data = await res.json().catch(() => ({}));
        toast.error((data as any)?.error || 'Failed to remove the linked eApp action');
        return false;
      }
      return true;
    } catch (e) {
      if (!(e instanceof DeletedRecordError)) toast.error('Failed to remove the linked eApp action');
      return false;
    }
  };

  const toggleNotifActive = async (label: string) => {
    const target = notifItems.find(m => m.label === label);
    if (target && (target.active || target.date)) {
      const ok = await deleteLinkedEvent(target);
      if (!ok) return;
    }
    const newItems = notifItems.map(m => {
      if (m.label !== label) return m;
      if (m.active || m.date) {
        // Phase 20: removing a milestone also clears any timer state so an
        // inactive row can never linger in the Timed Milestones card.
        return { ...m, active: false, date: '', addedBy: '', timed: false, timerEndDate: '', timerStartedAt: '', timerCompletedAt: '', note: '', eventId: undefined };
      }
      return { ...m, active: true };
    });
    setNotifItems(newItems);
    try { await saveMilestonesToDB(newItems); } catch (e) { if (!(e instanceof DeletedRecordError)) toast.error('Failed to save'); }
    // Refresh cycles/progress when a linked event was deleted (cancel parity).
    if (target?.eventId) fetchCandidate();
  };

  // Check/uncheck completion on an active item
  const toggleNotifComplete = async (label: string) => {
    const target = notifItems.find(m => m.label === label);
    // Phase 31: unchecking an entry with a linked milestone_event removes the
    // event first (voids the cycle if it anchored one); checking a CYCLE label
    // records the event first so the eApp machinery stays in step. Either API
    // failure (e.g. one-open-cycle 409) aborts the local change.
    let newEventId: number | undefined;
    if (target?.date) {
      const ok = await deleteLinkedEvent(target);
      if (!ok) return;
    } else if (target && MILESTONE_CYCLE_EVENT_KEYS[label]) {
      let res: Response | null = null;
      try {
        res = await fetch(`/api/candidates/${candidateId}/milestone-events`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ key: MILESTONE_CYCLE_EVENT_KEYS[label], eventDate: new Date().toISOString().split('T')[0] }),
        });
      } catch { res = null; }
      const data: any = res ? await res.json().catch(() => ({})) : {};
      if (!res || res.status !== 201) {
        toast.error(data?.error || 'Failed to record the eApp action');
        return;
      }
      newEventId = data?.event?.id;
    }
    const newItems = notifItems.map(m => {
      if (m.label !== label) return m;
      if (m.date) {
        return { ...m, date: '', addedBy: '', completedAt: '', eventId: undefined };
      } else {
        const today = new Date().toISOString().split('T')[0];
        // Phase 19.1: stamp the precise selection time so the header reflects the
        // milestone most recently selected, even among same-day completions.
        return { ...m, date: today, addedBy: currentUserName, active: true, completedAt: new Date().toISOString(), eventId: newEventId ?? m.eventId };
      }
    });
    setNotifItems(newItems);
    // Track the toggled item if it was just completed
    const toggled = newItems.find(m => m.label === label);
    if (toggled?.date) setLastAddedMessage(label);
    try { await saveMilestonesToDB(newItems); } catch (e) { if (!(e instanceof DeletedRecordError)) toast.error('Failed to save'); }
    if (target?.eventId || newEventId) fetchCandidate();
  };

  // Track the last added/toggled message for emailing
  const [lastAddedMessage, setLastAddedMessage] = useState<string | null>(null);

  // ===== Phase 31/38: Candidate Actions recorder =====
  // Phase 38 §B10/§B11: clearing the select (or Escape, or a successful save)
  // collapses the revealed fields and discards their values.
  const resetRecorder = () => {
    setRecKey('');
    setRecDate(new Date().toISOString().split('T')[0]);
    setRecDateTouched(false);
    setRecAlert('');
    setRecNote('');
    setRecCustomName('');
    setRecCustomError('');
  };

  // Record an action from the unified form. Cycle labels (MILESTONE_CYCLE_EVENT_KEYS)
  // POST a milestone_event FIRST — the same API employees use, so one-open-cycle,
  // date-order, interim-denied-voids and restart rules bind identically; any
  // non-201 aborts (nothing is written locally). The dated entry then rides on
  // clearanceMilestones like every other milestone. A "Set alert" date arms the
  // existing in-app timer — the row moves to the Timed Milestones card and the
  // due-soon warning fires there (no email, no push — EMITS rule).
  const recordCandidateAction = async () => {
    if (recSaving) return;
    if (!recKey) { toast.error('Pick an action first'); return; }
    // Phase 38 §C2 HARD RULE: the custom path branches on the sentinel VALUE,
    // never on the typed text — a custom label never maps to a cycle key and
    // never POSTs /milestone-events, regardless of what the user typed.
    const isCustom = recKey === CUSTOM_ACTION_KEY;
    let entryLabel = recKey;
    if (isCustom) {
      // §C4/§C5: 80-char cap + sanitize (control/HTML-char strip) on write.
      const name = sanitizeFreeText(recCustomName).slice(0, 80);
      if (!name) { setRecCustomError('Give the action a short name first.'); return; }
      // §C3 collision guard: trimmed, case-insensitive vs catalog labels AND
      // already-tracked entries — inline error, nothing saved.
      const lower = name.toLowerCase();
      const collision = MILESTONE_OPTIONS.some(o => o.toLowerCase() === lower)
        || notifItems.some(m => (m.active || m.date || m.timed) && m.label.toLowerCase() === lower);
      if (collision) { setRecCustomError('That action already exists — pick it from the list.'); return; }
      entryLabel = name;
    }
    setRecSaving(true);
    try {
      let eventId: number | undefined;
      // Phase 65 §3: cycle labels notify from /milestone-events POST (the PATCH
      // filters them out); record-only/custom labels notify from the PATCH.
      let notification: ActionNotification | null | undefined;
      const cycleKey = isCustom ? undefined : MILESTONE_CYCLE_EVENT_KEYS[recKey];
      if (cycleKey) {
        let res: Response | null = null;
        try {
          res = await fetch(`/api/candidates/${candidateId}/milestone-events`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ key: cycleKey, eventDate: recDate, ...(recNote.trim() ? { note: recNote.trim() } : {}) }),
          });
        } catch { res = null; }
        const data: any = res ? await res.json().catch(() => ({})) : {};
        if (!res || res.status !== 201) {
          toast.error(data?.error || 'Failed to record action');
          return;
        }
        eventId = data?.event?.id;
        notification = data?.actionNotification ?? null;
      }
      const nowIso = new Date().toISOString();
      const trimmedNote = recNote.trim();
      let found = false;
      let newItems = notifItems.map(m => {
        if (m.label !== entryLabel) return m;
        found = true;
        const next: MilestoneEntry = { ...m, active: true, date: recDate, addedBy: currentUserName, completedAt: nowIso, note: trimmedNote || m.note, eventId: eventId ?? m.eventId };
        if (recAlert) { next.timed = true; next.timerEndDate = recAlert; next.timerStartedAt = nowIso; next.timerCompletedAt = ''; }
        return next;
      });
      if (!found) {
        newItems = [...newItems, { label: entryLabel, date: recDate, addedBy: currentUserName, active: true, completedAt: nowIso, note: trimmedNote || undefined, eventId, ...(recAlert ? { timed: true, timerEndDate: recAlert, timerStartedAt: nowIso } : {}) }];
      }
      setNotifItems(newItems);
      setLastAddedMessage(entryLabel);
      try {
        const fromPatch = await saveMilestonesToDB(newItems);
        if (fromPatch) notification = fromPatch;
      } catch (e) { if (!(e instanceof DeletedRecordError)) toast.error('Failed to save'); return; }
      toast.success(actionRecordedToast(notification));
      resetRecorder();
      // Refresh cycles/progress when a cycle event was created.
      if (cycleKey) fetchCandidate();
    } finally {
      setRecSaving(false);
    }
  };

  // Phase 9: total Activity entry count (updates + events) reported by the
  // log component after it loads the feed. Falls back to the update count.
  const [activityEntryCount, setActivityEntryCount] = useState<number | null>(null);

  // Phase 38 §C7: the free-text custom-note textarea (+ Add button) is deleted —
  // the recorder's "Other — write your own" path replaces it (same JSON shape).

  // ===== Phase 20: per-milestone deadline timer handlers =====
  // Moving a milestone into the Timed Milestones card (its clock button). The
  // row leaves the Milestones list and appears in Timed Milestones as a draft
  // (timed:true, no end date) until an end date is set — Phase 56 §2: setting
  // the end date arms the timer in one step; there is no separate Send press.
  // Custom notes use the same handler because they live in notifItems like any
  // other milestone.
  const toggleMilestoneTimed = async (label: string) => {
    const newItems = notifItems.map(m => (m.label === label ? { ...m, active: true, timed: true } : m));
    setNotifItems(newItems);
    try { await saveMilestonesToDB(newItems); } catch (e) { if (!(e instanceof DeletedRecordError)) toast.error('Failed to save'); }
  };

  // Move a timed milestone back to the Milestones list — clears its timer.
  const moveMilestoneBackToList = async (label: string) => {
    const newItems = notifItems.map(m => (m.label === label ? { ...m, timed: false, timerEndDate: '', timerStartedAt: '', timerCompletedAt: '' } : m));
    setNotifItems(newItems);
    try { await saveMilestonesToDB(newItems); } catch (e) { if (!(e instanceof DeletedRecordError)) toast.error('Failed to save'); }
  };

  // Set/clear the end date on a timed milestone. Phase 56 §2 (one-step arm):
  // setting a date on a not-yet-started row stamps timerStartedAt in the same
  // save — the same shape the recorder's alert path writes (timed, end date,
  // startedAt together) — so the server sees the timerStartedAt transition
  // and writes milestone_timer_started. IN-APP ONLY: no email, no push.
  // Clearing the date on a started row also clears the start so the row goes
  // back to draft rather than sitting as "started" with no end. Started rows
  // that merely change date keep their original start. Completed rows are
  // never touched here (the input is disabled once timerCompletedAt is set).
  const updateTimerEndDate = async (label: string, value: string) => {
    const newItems = notifItems.map(m => {
      if (m.label !== label) return m;
      if (m.timerCompletedAt) return m;
      if (value && !m.timerStartedAt) {
        return { ...m, timerEndDate: value, timerStartedAt: new Date().toISOString(), timerCompletedAt: '' };
      }
      if (!value && m.timerStartedAt) {
        return { ...m, timerEndDate: '', timerStartedAt: '' };
      }
      return { ...m, timerEndDate: value };
    });
    const armed = !!value && !notifItems.find(m => m.label === label)?.timerStartedAt;
    setNotifItems(newItems);
    try {
      await saveMilestonesToDB(newItems);
      if (armed) toast.success('Timer started');
    } catch (e) { if (!(e instanceof DeletedRecordError)) toast.error('Failed to save'); }
  };

  // Phase 20 Fix 2: "Action complete" stops a started timer. IN-APP ONLY —
  // stamps timerCompletedAt (the server writes a milestone_timer_completed
  // audit row which surfaces in Notifications with a green check). It does NOT
  // date the milestone itself, send an email, or send a push.
  const completeMilestoneTimer = async (label: string) => {
    const item = notifItems.find(m => m.label === label);
    if (!item || !item.timerStartedAt) return;
    const newItems = notifItems.map(m => (m.label === label ? { ...m, timerCompletedAt: new Date().toISOString() } : m));
    setNotifItems(newItems);
    try {
      await saveMilestonesToDB(newItems);
      toast.success('Action complete — timer stopped');
    } catch (e) { if (!(e instanceof DeletedRecordError)) toast.error('Failed to save'); }
  };

  // ===== Phase 44 §1 (F-3 option c): Candidate Actions rows =====
  // Cycle-keyed labels render one row per LIVE milestone_event; a JSON entry
  // is folded into the event row it belongs to (eventId, else label+date).
  // notifItems stays the persistence source for JSON; actionRows is the
  // display list. Pure derivation — see lib/milestones.ts mergeCycleEventRows.
  const actionRows: ActionRow[] = useMemo(() => {
    const events = Array.isArray(candidate?._milestoneEvents) ? candidate._milestoneEvents : [];
    return mergeCycleEventRows(notifItems, events).rows.map((r) => ({ ...r, rowKey: `${r.label}#${r.fromEvent ? r.eventId : 'j'}` }));
  }, [notifItems, candidate?._milestoneEvents]);

  // Remove an event-backed row: DELETE the milestone_event (cancel parity —
  // deleting an initiated event voids its cycle), then clear the JSON
  // counterpart that carried this eventId (if any) exactly as toggleNotifActive
  // does; no counterpart → nothing to save. Refresh reloads events/cycles.
  const removeEventRow = async (row: ActionRow) => {
    if (!row.eventId) return;
    const ok = await deleteLinkedEvent({ label: row.label, date: row.date, eventId: row.eventId });
    if (!ok) return;
    const hasJson = notifItems.some(m => m.eventId === row.eventId);
    if (hasJson) {
      const newItems = notifItems.map(m => (m.eventId === row.eventId
        ? { ...m, active: false, date: '', addedBy: '', timed: false, timerEndDate: '', timerStartedAt: '', timerCompletedAt: '', note: '', eventId: undefined }
        : m));
      setNotifItems(newItems);
      try { await saveMilestonesToDB(newItems); } catch (e) { if (!(e instanceof DeletedRecordError)) toast.error('Failed to save'); }
    }
    fetchCandidate();
  };

  // Phase 40 §1: open the inline editor on a tracked row.
  // Phase 44 §1: keyed by rowKey so only ONE row of a repeated label edits.
  const startRowEdit = (row: ActionRow) => {
    setEditingLabel(row.rowKey);
    setEditingRow(row);
    setEditDate(row.date || '');
    setEditAlert('');
    setEditNote(row.note || '');
  };

  // Phase 40 §1: save the inline edit in place (same JSON entry, same label).
  // Alert follows the recorder exactly: setting one lifts the row to Timed
  // Actions (timed + timerEndDate + timerStartedAt), and the server's existing
  // transition detection writes the timer_started audit row.
  // Phase 44 §1: an event-backed row PATCHes its milestone_event FIRST (date /
  // note — the same API the employee card uses, so date-order rules bind; a
  // non-2xx aborts), then updates the JSON counterpart matched by eventId.
  const saveRowEdit = async () => {
    if (!editingLabel || !editingRow) return;
    const row = editingRow;
    const trimmedNote = editNote.trim();
    const nowIso = new Date().toISOString();
    setEditSaving(true);
    try {
      if (row.fromEvent && row.eventId) {
        const res = await fetch(`/api/candidates/${candidateId}/milestone-events/${row.eventId}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...(editDate ? { eventDate: editDate } : {}), note: trimmedNote || null }),
        });
        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          toast.error((data as any)?.error || 'Failed to update the eApp action');
          return;
        }
      }
      const matches = (m: MilestoneEntry) => (row.fromEvent ? m.eventId === row.eventId : m.label === row.label);
      const hasJson = notifItems.some(matches);
      if (hasJson) {
        const newItems = notifItems.map(m => {
          if (!matches(m)) return m;
          const next: MilestoneEntry = { ...m, note: trimmedNote || undefined };
          if (editDate) {
            next.date = editDate;
            if (!m.date) { next.active = true; next.addedBy = currentUserName; next.completedAt = nowIso; }
          }
          if (editAlert) { next.timed = true; next.timerEndDate = editAlert; next.timerStartedAt = nowIso; next.timerCompletedAt = ''; }
          return next;
        });
        await saveMilestonesToDB(newItems);
        setNotifItems(newItems);
      } else if (row.fromEvent && editAlert) {
        // Event row with no JSON counterpart: an alert needs a JSON entry to
        // ride on — create the linked entry (same shape the recorder writes).
        const newItems = [...notifItems, { label: row.label, date: editDate || row.date, addedBy: currentUserName, active: true, completedAt: nowIso, note: trimmedNote || undefined, eventId: row.eventId, timed: true, timerEndDate: editAlert, timerStartedAt: nowIso }];
        await saveMilestonesToDB(newItems);
        setNotifItems(newItems);
      }
      setEditingLabel(null);
      setEditingRow(null);
      toast.success('Action updated');
      if (row.fromEvent) fetchCandidate();
    } catch (e) { if (!(e instanceof DeletedRecordError)) toast.error('Failed to save'); }
    finally { setEditSaving(false); }
  };

  // For sidebar summary — only active/complete items
  const milestones = notifItems.filter(m => m.active || m.date);

  // ===== Security-documents timer (Phase 7 Stage 1) =====
  // The per-document "Security Docs Sent" tracker and the intake-link timer
  // were removed with the document system. What remains is ONE timer derived
  // from the two security-documents milestones via the SHARED overdue rule in
  // lib/overdue.ts — the same rule that drives the overdue push, the reminder
  // email sweep, the dashboard card, and the status-view badges.
  // Phase 11 item 6: candidate-state-aware — the shared rule suppresses the
  // timer (no day count, no overdue styling) when the candidate is cleared,
  // archived, or deleted, matching the reminder sweep's exclusions exactly.
  const secDocsTimer = securityDocsTimerInfo(candidate, notifItems);
  const timerToneCls: Record<string, string> = {
    red: 'text-red-600 font-semibold',
    amber: 'text-amber-600 font-semibold',
    green: 'text-green-600 font-medium',
    plain: 'text-slate-600 font-medium',
    muted: 'text-slate-400 italic',
  };
  const secDocsTimerStatus = (): { text: string; tone: string } => {
    if (secDocsTimer.suppressed) {
      const label = secDocsTimer.suppressedReason === 'cleared' ? 'Cleared' : secDocsTimer.suppressedReason === 'archived' ? 'Archived' : 'Deleted';
      return { text: `${label} — timer stopped`, tone: secDocsTimer.suppressedReason === 'cleared' ? 'green' : 'muted' };
    }
    if (secDocsTimer.received) return { text: 'Received by Security — timer stopped', tone: 'green' };
    if (!secDocsTimer.sent || !secDocsTimer.sentDate) return { text: 'No timer — starts when "Security documents sent to candidate" is dated', tone: 'muted' };
    const days = secDocsTimer.daysSinceSent ?? 0;
    if (secDocsTimer.overdue) return { text: `Sent ${formatDate(secDocsTimer.sentDate)} — ${days} day${days === 1 ? '' : 's'} ago · overdue`, tone: 'red' };
    if (days >= OVERDUE_THRESHOLD_DAYS - 1) return { text: `Sent ${formatDate(secDocsTimer.sentDate)} — ${days} day${days === 1 ? '' : 's'} ago · due soon`, tone: 'amber' };
    return { text: `Sent ${formatDate(secDocsTimer.sentDate)} — ${days} day${days === 1 ? '' : 's'} ago`, tone: 'plain' };
  };

  // Phase 74 §1.4: the Gov onboarding docs 5-day pair — same copy pattern and
  // states as the security-docs line; rendered only once the sent action is dated.
  const govTimer = govDocsTimerInfo(candidate, notifItems);
  const govTimerStatus = (): { text: string; tone: string } => {
    if (govTimer.suppressed) {
      const label = govTimer.suppressedReason === 'cleared' ? 'Cleared' : govTimer.suppressedReason === 'archived' ? 'Archived' : 'Deleted';
      return { text: `${label} — timer stopped`, tone: govTimer.suppressedReason === 'cleared' ? 'green' : 'muted' };
    }
    if (govTimer.received) return { text: 'Received from candidate — timer stopped', tone: 'green' };
    if (!govTimer.sent || !govTimer.sentDate) return { text: 'No timer — starts when "Gov onboarding docs sent to candidate" is dated', tone: 'muted' };
    const days = govTimer.daysSinceSent ?? 0;
    if (govTimer.overdue) return { text: `Sent ${formatDate(govTimer.sentDate)} — ${days} day${days === 1 ? '' : 's'} ago · overdue`, tone: 'red' };
    if (days >= GOV_OVERDUE_THRESHOLD_DAYS - 1) return { text: `Sent ${formatDate(govTimer.sentDate)} — ${days} day${days === 1 ? '' : 's'} ago · due soon`, tone: 'amber' };
    return { text: `Sent ${formatDate(govTimer.sentDate)} — ${days} day${days === 1 ? '' : 's'} ago`, tone: 'plain' };
  };

  // Phase 20: state text + tone for a single user-timed milestone (shared by the
  // editable Timed Actions card and the read-only timer panel below).
  const timedStateDisplay = (info?: { state: string; daysLeft: number | null; endDate: string; startedAt: string | null; completedAt?: string | null }): { text: string; tone: string } => {
    if (!info || info.state === 'inactive') {
      return { text: info?.startedAt ? 'invalid end date' : 'draft — not started', tone: 'muted' };
    }
    if (info.state === 'completed') {
      return { text: `action complete${info.completedAt ? ` · ${formatDate(info.completedAt.slice(0, 10))}` : ''}`, tone: 'green' };
    }
    if (info.state === 'ended') return { text: `ended ${formatDate(info.endDate)}`, tone: 'red' };
    if (info.state === 'due_soon') {
      return { text: info.daysLeft === 0 ? `ends today (${formatDate(info.endDate)})` : `ends tomorrow (${formatDate(info.endDate)})`, tone: 'amber' };
    }
    return { text: `${info.daysLeft} days left · ends ${formatDate(info.endDate)}`, tone: 'plain' };
  };

  const dueDateTimersPanel = (
    <div className="rounded-md border border-slate-200 bg-white overflow-hidden">
      <div className="flex items-center gap-2 border-b border-slate-100 px-4 py-2.5">
        <h4 className="font-heading text-[13.5px] font-semibold tracking-[-0.01em] text-slate-900">Timed Actions</h4>
      </div>
      {(() => {
        const s = secDocsTimerStatus();
        return (
          <div className="px-4 py-2.5">
            <div className="flex items-start justify-between gap-3">
              <p className="text-[12.5px] text-slate-700 min-w-0">Security documents</p>
              <p className={`text-[12px] text-right shrink-0 ${timerToneCls[s.tone]}`}>{s.text}</p>
            </div>
            <p className="text-[11px] text-slate-400 mt-0.5">Overdue when &quot;Security documents sent to candidate&quot; was dated {OVERDUE_THRESHOLD_DAYS}+ days ago and &quot;Security documents received by Security&quot; has no date.</p>
          </div>
        );
      })()}
      {govTimer.sent && (() => {
        const g = govTimerStatus();
        return (
          <div className="px-4 py-2.5 border-t border-slate-100" data-testid="gov-docs-timer-row">
            <div className="flex items-start justify-between gap-3">
              <p className="text-[12.5px] text-slate-700 min-w-0">Gov onboarding docs</p>
              <p className={`text-[12px] text-right shrink-0 ${timerToneCls[g.tone]}`}>{g.text}</p>
            </div>
            <p className="text-[11px] text-slate-400 mt-0.5">Overdue when &quot;Gov onboarding docs sent to candidate&quot; was dated {GOV_OVERDUE_THRESHOLD_DAYS}+ days ago and &quot;Gov onboarding docs received from candidate&quot; has no date.</p>
          </div>
        );
      })()}
      {/* Phase 20: read-only view of user-timed milestones (in-app only).
          Phase 25C: timed entries are cleared on employee records — never shown. */}
      {(() => {
        const infos = candidate?.personType === 'employee' ? [] : timedMilestones(notifItems);
        if (infos.length === 0) return null;
        return (
          <div className="border-t border-slate-100">
            {infos.map((info) => {
              const disp = timedStateDisplay(info);
              return (
                <div key={info.label} className="px-4 py-2.5 flex items-start justify-between gap-3">
                  <p className="text-[12.5px] text-slate-700 min-w-0 truncate" title={displayMilestoneLabel(info.label)}>{displayMilestoneLabel(info.label)}</p>
                  <p className={`text-[12px] text-right shrink-0 ${timerToneCls[disp.tone]}`}>{disp.text}</p>
                </div>
              );
            })}
          </div>
        );
      })()}
      <p className="px-4 py-2.5 text-[11px] text-slate-400 border-t border-slate-100">
        Security-documents timer: overdue candidates surface on the dashboard and email assigned security personnel (at most once every 7 days), and it stops when the candidate is Cleared, archived, or deleted. Milestone timers are in-app only.
      </p>
    </div>
  );

  // ===== Security Documents consolidated card (Phase 16, Fix 2) =====
  // The two security-documents milestones ("...sent to candidate." and
  // "...received by Security.") are the SENT/RECEIVED pair that drives the
  // shared overdue timer. Phase 16 renders them together in ONE card with the
  // timer state, so "Mark forms received" fills the received line IN PLACE
  // instead of spawning a second tile in the milestone grid.
  //
  // RENDERING CONSOLIDATION ONLY: this reads/writes the exact same notifItems
  // entries via the exact same handlers (toggleNotifComplete / toggleNotifActive;
  // the per-row openQuickSend control was removed in Phase 59). No label is renamed, forked, or restructured; the
  // SENT_LABELS/RECEIVED_LABELS matched by lib/overdue.ts are untouched. The
  // two label spellings below cover the canonical form plus the legacy
  // pre-migration casing, mirroring the matching done elsewhere in this file.
  const SEC_SENT_LABELS = ['Security documents sent to candidate.', 'Security Documents Sent to Candidate'];
  const SEC_RECEIVED_LABELS = ['Security documents received by Security.', 'Security Documents Received by Security'];
  const isSecDocLabel = (label: string) => SEC_SENT_LABELS.includes(label) || SEC_RECEIVED_LABELS.includes(label);

  const securityDocsCard = (() => {
    const sentItem = notifItems.find(n => SEC_SENT_LABELS.includes(n.label));
    const receivedItem = notifItems.find(n => SEC_RECEIVED_LABELS.includes(n.label));
    const s = secDocsTimerStatus();
    // Phase 20: user-timed milestones (any non-security-doc milestone the user
    // moved here with the clock button). Live state comes from the pure helper.
    // Phase 25C: timed entries are cleared on employee records — never shown.
    const timedItems = candidate?.personType === 'employee' ? [] : notifItems.filter(n => n.timed && !isSecDocLabel(n.label));
    const timedInfoByLabel = new Map(timedMilestones(notifItems).map(t => [t.label, t]));
    const pillCls: Record<string, string> = {
      red: 'bg-red-50 text-red-700 border-red-200',
      amber: 'bg-amber-50 text-amber-700 border-amber-200',
      green: 'bg-green-50 text-green-700 border-green-200',
      plain: 'bg-slate-50 text-slate-600 border-slate-200',
      muted: 'bg-slate-50 text-slate-400 border-slate-200',
    };
    // Per-line affordance kept for each dated entry: its OWN remove (deselect)
    // control — identical handler to the milestone tiles. Phase 59: the per-row
    // Notify… control was removed (Phase 57 emails assigned personnel on every
    // recorded action; a manual path was redundant).
    const datedControls = (item: MilestoneEntry) => (
      <div className="flex items-center gap-1 flex-shrink-0 self-center">
        <button
          type="button"
          onClick={() => toggleNotifActive(item.label)}
          className="p-0.5 rounded text-slate-300 hover:text-slate-600 transition-colors"
          title="Remove this milestone"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
    );
    return (
      <div className="rounded-md border border-slate-200 bg-white overflow-hidden">
        <div className="flex items-center justify-between gap-2 border-b border-slate-100 px-4 py-2.5">
          <div className="flex items-center gap-2">
            <h4 className="font-heading text-[13.5px] font-semibold tracking-[-0.01em] text-slate-900">Timed Actions</h4>
            <span
              className="inline-flex cursor-help"
              title={`Overdue when "Security documents sent to candidate" was dated ${OVERDUE_THRESHOLD_DAYS}+ days ago and "Security documents received by Security" has no date. Overdue candidates surface on the dashboard and email assigned security personnel (at most once every 7 days). The timer stops when the candidate is Cleared, archived, or deleted.`}
            >
              <Info className="w-3.5 h-3.5 text-slate-300 hover:text-slate-500" />
            </span>
          </div>
          <span className={`text-[11px] font-medium px-2 py-0.5 rounded-full border ${pillCls[s.tone] || pillCls.plain}`}>{s.text}</span>
        </div>

        {/* SENT line */}
        <div className="px-4 py-2 border-b border-slate-100">
          {sentItem?.date ? (
            <div className="flex items-start gap-2">
              <button
                type="button"
                onClick={() => toggleNotifComplete(sentItem.label)}
                className="w-[15px] h-[15px] min-w-[15px] mt-[1px] rounded bg-green-600 border border-green-600 hover:bg-green-700 flex-shrink-0 flex items-center justify-center transition-colors"
                title="Undo — clear the sent date"
              >
                <CheckCircle className="w-3 h-3 text-white" />
              </button>
              <div className="flex-1 min-w-0">
                <p className="text-[12.5px] text-slate-500">Security docs sent to candidate</p>
                <p className="text-[10.5px] text-green-700 leading-tight mt-0.5">
                  {formatDate(sentItem.date)}{sentItem.addedBy ? ` · ${sentItem.addedBy}` : ''}
                </p>
              </div>
              {datedControls(sentItem)}
            </div>
          ) : (
            <div className="flex items-center justify-between gap-2">
              <p className="text-[12.5px] text-slate-700">Security docs sent to candidate</p>
              {sentItem && (
                <button
                  type="button"
                  onClick={() => toggleNotifComplete(sentItem.label)}
                  className="inline-flex items-center gap-1.5 rounded-md bg-[#1E2A45] px-2.5 py-1 text-[11.5px] font-semibold text-white hover:bg-[#16223D] transition-colors"
                  title="Marks documents sent with today's date — starts the return timer"
                >
                  <CheckCircle className="w-3 h-3" />
                  Mark sent
                </button>
              )}
            </div>
          )}
        </div>

        {/* RECEIVED line — filled IN PLACE by "Mark forms received"; never a new tile */}
        <div className="px-4 py-2">
          {receivedItem?.date ? (
            <div className="flex items-start gap-2">
              <button
                type="button"
                onClick={() => toggleNotifComplete(receivedItem.label)}
                className="w-[15px] h-[15px] min-w-[15px] mt-[1px] rounded bg-green-600 border border-green-600 hover:bg-green-700 flex-shrink-0 flex items-center justify-center transition-colors"
                title="Undo — clear the received date"
              >
                <CheckCircle className="w-3 h-3 text-white" />
              </button>
              <div className="flex-1 min-w-0">
                <p className="text-[12.5px] text-slate-500">Received by Security</p>
                <p className="text-[10.5px] text-green-700 leading-tight mt-0.5">
                  {formatDate(receivedItem.date)}{receivedItem.addedBy ? ` · ${receivedItem.addedBy}` : ''}
                </p>
              </div>
              {datedControls(receivedItem)}
            </div>
          ) : sentItem?.date ? (
            (() => {
              const t0 = new Date(); t0.setHours(0, 0, 0, 0);
              const days = Math.floor((t0.getTime() - new Date(sentItem.date + 'T00:00:00').getTime()) / 86400000);
              return (
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <p className="text-[12.5px] text-slate-700">Received by Security</p>
                  <div className="flex items-center gap-2 flex-wrap">
                    {!secDocsTimer.suppressed && (
                      <span className={`text-[10.5px] leading-tight ${days >= 5 ? 'text-amber-600 font-semibold' : 'text-slate-400'}`}>
                        awaiting return · {days} day{days === 1 ? '' : 's'}
                      </span>
                    )}
                    {receivedItem && (
                      <button
                        type="button"
                        onClick={() => toggleNotifComplete(receivedItem.label)}
                        className="inline-flex items-center gap-1.5 rounded-md bg-green-600 px-2.5 py-1 text-[11.5px] font-semibold text-white hover:bg-green-700 transition-colors"
                        title={`Marks “${displayMilestoneLabel(receivedItem.label)}” complete with today's date`}
                      >
                        <CheckCircle className="w-3 h-3" />
                        Mark forms received
                      </button>
                    )}
                  </div>
                </div>
              );
            })()
          ) : (
            <p className="text-[12.5px] text-slate-400 italic">Received by Security — available once documents are sent</p>
          )}
        </div>

        {/* Phase 74 §1.4: Gov onboarding docs status line — shown only once the sent action is recorded (Candidate Actions dropdown). */}
        {govTimer.sent && (() => {
          const g = govTimerStatus();
          return (
            <div className="px-4 py-2.5 border-t border-slate-100" data-testid="gov-docs-timer-row">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <p className="text-[12.5px] text-slate-700">Gov onboarding docs</p>
                <span className={`text-[11px] font-medium px-2 py-0.5 rounded-full border ${pillCls[g.tone] || pillCls.plain}`}>{g.text}</span>
              </div>
              <p className="text-[11px] text-slate-400 mt-0.5">Overdue when &quot;Gov onboarding docs sent to candidate&quot; was dated {GOV_OVERDUE_THRESHOLD_DAYS}+ days ago and &quot;Gov onboarding docs received from candidate&quot; has no date.</p>
            </div>
          );
        })()}

        {/* Phase 20: user-timed milestones — each with an end-date field; Phase 56 §2: setting the date starts the timer (in-app only) */}
        <div className="border-t border-slate-100">
          <div className="px-4 py-2 flex items-center gap-2">
            <span className="text-[10px] font-semibold uppercase tracking-[0.05em] text-slate-400">Timed actions</span>
            <span
              className="inline-flex cursor-help"
              title="Add a timer to any action with its clock button. Entering an end date starts it. A warning appears in-app one day before it ends."
            >
              <Info className="w-3.5 h-3.5 text-slate-300 hover:text-slate-500" />
            </span>
          </div>
          {timedItems.length === 0 ? (
            <p className="px-4 py-2.5 text-[11px] text-slate-400 italic">No timed actions — use the clock button on an action to add one.</p>
          ) : (
            <div className="flex flex-col divide-y divide-slate-100">
              {timedItems.map((item) => {
                const info = timedInfoByLabel.get(LABEL_MIGRATION[item.label] || item.label);
                const disp = timedStateDisplay(info);
                const started = !!item.timerStartedAt;
                const timerDone = !!item.timerCompletedAt;
                return (
                  <div key={item.label} className="px-4 py-2.5 flex items-start gap-2 flex-wrap">
                    <div className="flex-1 min-w-0">
                      <p className="text-[12.5px] text-slate-700 truncate" title={displayMilestoneLabel(item.label)}>{displayMilestoneLabel(item.label)}</p>
                      <p className={`text-[11px] mt-0.5 ${timerToneCls[disp.tone]}`}>{disp.text}</p>
                    </div>
                    {/* Phase 56 A-1: max-w-full + flex-wrap — the started-state cluster
                        (date · started · Action complete · ×) wraps inside the card
                        instead of overflowing it and clipping the × at 1440. */}
                    <div className="flex flex-wrap items-center justify-end gap-1.5 flex-shrink-0 max-w-full">
                      <input
                        type="date"
                        value={item.timerEndDate || ''}
                        onChange={(e) => updateTimerEndDate(item.label, e.target.value)}
                        className="rounded border border-slate-300 bg-white px-1.5 py-1 text-[11px] text-slate-800 focus:border-[#1E2A45]/60 focus:outline-none focus:ring-2 focus:ring-[#1E2A45]/10"
                        title={started ? 'End date for this timer' : 'Set an end date to start this timer'}
                        disabled={timerDone}
                      />
                      {!started ? null : !timerDone ? (
                        <>
                          <span
                            className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-1.5 py-px text-[10.5px] font-medium text-slate-500"
                            title={`Timer started ${formatDate(item.timerStartedAt!.slice(0, 10))}`}
                          >
                            <Clock className="w-3 h-3" /> started
                          </span>
                          <button
                            type="button"
                            onClick={() => completeMilestoneTimer(item.label)}
                            className="inline-flex items-center gap-1.5 rounded-md bg-green-600 px-2.5 py-1 text-[11.5px] font-semibold text-white hover:bg-green-700 transition-colors"
                            title="Stop the timer — marks this timed action complete"
                          >
                            <CheckCircle className="w-3 h-3" />
                            Action complete
                          </button>
                        </>
                      ) : (
                        <span
                          className="inline-flex items-center gap-1 rounded border border-green-200 bg-green-50 px-1.5 py-px text-[10.5px] font-medium text-green-700"
                          title={`Action completed ${formatDate(item.timerCompletedAt!.slice(0, 10))}`}
                        >
                          <CheckCircle className="w-3 h-3" /> action complete
                        </span>
                      )}
                      <button
                        type="button"
                        onClick={() => moveMilestoneBackToList(item.label)}
                        className="p-0.5 rounded text-slate-300 hover:text-slate-600 transition-colors"
                        title="Move back to Milestones (removes the timer)"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    );
  })();
  // ===== Phase 73 §A1 (owner ruling amending 25D for one narrow case) =====
  // Employee records show and edit EXACTLY the two Security Documents dates as
  // plain dates: set (today) / change (date input) / clear. No timers, no clock
  // buttons, no timed-action list, no status chip. Same clearanceMilestones
  // entries and canonical labels as the candidate card (§A3); the server accepts
  // only these two labels on an employee record (§A4) and emits nothing (§A5).
  const setEmployeeSecDocDate = async (label: string, date: string) => {
    if (!date) return;
    const nowIso = new Date().toISOString();
    const exists = notifItems.some(m => m.label === label);
    const base = exists ? notifItems : [...notifItems, { label, date: '', addedBy: '', active: false }];
    const newItems = base.map(m => (m.label === label ? { ...m, date, addedBy: currentUserName, active: true, completedAt: nowIso } : m));
    setNotifItems(newItems);
    setEmpSecDocEditing(null);
    try { await saveMilestonesToDB(newItems); }
    catch (e) { if (!(e instanceof DeletedRecordError)) toast.error((e as Error)?.message || 'Failed to save'); fetchCandidate(); }
  };
  const clearEmployeeSecDocDate = async (label: string) => {
    const newItems = notifItems.map(m => (m.label === label ? { ...m, date: '', addedBy: '', completedAt: '', active: false, note: '' } : m));
    setNotifItems(newItems);
    setEmpSecDocEditing(null);
    try { await saveMilestonesToDB(newItems); }
    catch (e) { if (!(e instanceof DeletedRecordError)) toast.error((e as Error)?.message || 'Failed to save'); fetchCandidate(); }
  };
  const employeeSecurityDocsBlock = (() => {
    const todayIso = new Date().toISOString().split('T')[0];
    const sentItem = notifItems.find(n => SEC_SENT_LABELS.includes(n.label));
    const receivedItem = notifItems.find(n => SEC_RECEIVED_LABELS.includes(n.label));
    const row = (displayLabel: string, canonical: string, item: MilestoneEntry | undefined, enabled: boolean, disabledHint: string) => {
      const editing = empSecDocEditing === canonical;
      return (
        <div className="px-4 py-2 flex items-start gap-2" data-testid={`emp-secdoc-row-${canonical === SEC_SENT_LABELS[0] ? 'sent' : 'received'}`}>
          <div className="flex-1 min-w-0">
            <p className={`text-[12.5px] ${item?.date ? 'text-slate-500' : enabled ? 'text-slate-700' : 'text-slate-400 italic'}`}>{displayLabel}{!item?.date && !enabled ? ` — ${disabledHint}` : ''}</p>
            {item?.date && !editing && (
              <p className="text-[10.5px] text-green-700 leading-tight mt-0.5">{formatDate(item.date)}{item.addedBy ? ` · ${item.addedBy}` : ''}</p>
            )}
            {editing && (
              <input
                type="date"
                max={todayIso}
                defaultValue={item?.date || todayIso}
                autoFocus
                aria-label={`${displayLabel} date`}
                onChange={(e) => { if (e.target.value) setEmployeeSecDocDate(canonical, e.target.value); }}
                onKeyDown={(e) => { if (e.key === 'Escape') setEmpSecDocEditing(null); }}
                className="mt-1 h-7 rounded border border-slate-200 px-1.5 text-[12px] text-slate-800 focus:border-[#1E2A45] outline-none"
              />
            )}
          </div>
          <div className="flex items-center gap-1 flex-shrink-0 self-center">
            {item?.date ? (
              <>
                <button type="button" onClick={() => setEmpSecDocEditing(editing ? null : canonical)} className="rounded px-1.5 py-0.5 text-[11px] font-medium text-slate-500 hover:text-slate-800 hover:bg-slate-50 transition-colors" title="Change the date">{editing ? 'Cancel' : 'Change'}</button>
                <button type="button" onClick={() => clearEmployeeSecDocDate(canonical)} className="p-0.5 rounded text-slate-300 hover:text-slate-600 transition-colors" title="Clear this date"><X className="w-3.5 h-3.5" /></button>
              </>
            ) : enabled ? (
              <>
                <button type="button" onClick={() => setEmployeeSecDocDate(canonical, todayIso)} className="inline-flex items-center gap-1.5 rounded-md bg-[#1E2A45] px-2.5 py-1 text-[11.5px] font-semibold text-white hover:bg-[#16223D] transition-colors" title="Set with today's date"><CheckCircle className="w-3 h-3" />Set</button>
                <button type="button" onClick={() => setEmpSecDocEditing(editing ? null : canonical)} className="rounded px-1.5 py-0.5 text-[11px] font-medium text-slate-500 hover:text-slate-800 hover:bg-slate-50 transition-colors" title="Pick a date">{editing ? 'Cancel' : 'Pick date'}</button>
              </>
            ) : null}
          </div>
        </div>
      );
    };
    return (
      <div className="rounded-md border border-slate-200 bg-white overflow-hidden" data-testid="employee-security-documents">
        <div className="flex items-center gap-2 border-b border-slate-100 px-4 py-2.5">
          <h4 className="font-heading text-[13.5px] font-semibold tracking-[-0.01em] text-slate-900">Security Documents</h4>
        </div>
        <div className="border-b border-slate-100">{row('Security docs sent to candidate', SEC_SENT_LABELS[0], sentItem, true, '')}</div>
        {row('Received by Security', SEC_RECEIVED_LABELS[0], receivedItem, Boolean(sentItem?.date) || Boolean(receivedItem?.date), 'available once documents are sent')}
      </div>
    );
  })();

  // Phase 2A: unread highlighting, read-marking and the reply composer moved
  // into <ConversationThread /> (components/conversation-thread.tsx).
  // ===== Add Personnel =====
  const [showAddPersonnel, setShowAddPersonnel] = useState(false);
  // Phase 37 §3f: Assigned Personnel overflow toggle (9-row cap)
  const [showAllPersonnel, setShowAllPersonnel] = useState(false);
  const [newPersonnelEmail, setNewPersonnelEmail] = useState('');
  const [newPersonnelName, setNewPersonnelName] = useState('');
  const [nameManuallyEdited, setNameManuallyEdited] = useState(false);
  const [newPersonnelRole, setNewPersonnelRole] = useState<'managers' | 'recruiters' | 'security'>('recruiters');
  const [savingPersonnel, setSavingPersonnel] = useState(false);

  // Auto-derive name from email: "benjamin.adame@sosi.us" → "Benjamin Adame"
  const deriveNameFromEmail = (email: string): string => {
    if (!email || !email.includes('@')) return '';
    const local = email.split('@')[0];
    return local.replace(/[._-]/g, ' ').trim().replace(/\b\w/g, ch => ch.toUpperCase());
  };

  const handleEmailChange = (email: string) => {
    setNewPersonnelEmail(email);
    if (!nameManuallyEdited) {
      setNewPersonnelName(deriveNameFromEmail(email));
    }
  };

  const handleAddPersonnel = async () => {
    const email = newPersonnelEmail.trim();
    if (!email || !email.includes('@')) {
      toast.error('Enter a valid email address');
      return;
    }
    const p = (candidate?.personnel as any) || {};
    const updated = {
      managers: [...(p.managers || [])],
      recruiters: [...(p.recruiters || [])],
      security: [...(p.security || [])],
    };
    // Check for duplicate across all groups
    const allExisting = [...updated.managers, ...updated.recruiters, ...updated.security];
    if (allExisting.some((m: any) => m.email?.toLowerCase() === email.toLowerCase())) {
      toast.error('This email is already assigned');
      return;
    }
    updated[newPersonnelRole].push({ name: newPersonnelName.trim() || email.split('@')[0], email });
    setSavingPersonnel(true);
    try {
      const res = await fetch(`/api/candidates/${candidateId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ personnel: updated }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || 'Failed to save');
      applyCandidateUpdate(data);
      setNewPersonnelEmail('');
      setNewPersonnelName('');
      setNameManuallyEdited(false);
      setShowAddPersonnel(false);
      toast.success('Personnel added');
    } catch (err: any) {
      toast.error(err.message || 'Failed to add personnel');
    } finally {
      setSavingPersonnel(false);
    }
  };

  const handleRemovePersonnel = async (groupKey: string, email: string) => {
    const p = (candidate?.personnel as any) || {};
    const updated = {
      managers: [...(p.managers || [])],
      recruiters: [...(p.recruiters || [])],
      security: [...(p.security || [])],
    };
    (updated as any)[groupKey] = ((updated as any)[groupKey] || []).filter((m: any) => m.email !== email);
    try {
      const res = await fetch(`/api/candidates/${candidateId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ personnel: updated }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || 'Failed to save');
      applyCandidateUpdate(data);
      setSelectedRecipients(prev => { const n = { ...prev }; delete n[email]; return n; });
      toast.success('Personnel removed');
    } catch (err: any) {
      toast.error(err.message || 'Failed to remove personnel');
    }
  };

  // ===== Send Update to Personnel (quick-send cluster) =====
  // REACHABILITY, as of fingerprint ct-cb4c9f4257ee / Phase 59c (owner ruling: RETAIN, comments only).
  //  - The send-update modal (submitQuickSend / closeQuickSend / toggleQuickRecipient /
  //    resendInfo, and the JSX modal below) is reachable ONLY from doMarkCleared (the
  //    cleared flow), which always sets a fixed message via setSendFixedMessage.
  //  - Therefore resendInfo(...).isResend is always false, the client never emits
  //    `resend: true`, and the server's resend verification plus its resend-only
  //    isMuted check in /api/candidates/[id]/send-update never fire.
  //  - openQuickSend, handleSendUpdate, toggleRecipient, selectAllPersonnel and
  //    deselectAllPersonnel have ZERO callers. selectedRecipients is still read by
  //    handleRemovePersonnel and by the 'personnel' branch of submitQuickSend.
  //  - The four Notify... controls that opened this modal were removed in Phase 59
  //    (and the personnel-box checkboxes / Select all footer in Phase 59b); Phase 57
  //    emails assigned personnel automatically on every recorded action.
  //  Do NOT delete: correct code, retained so a non-fixed send path can return without
  //  separating live from dead selectedRecipients references (eApp-card precedent).
  const [selectedRecipients, setSelectedRecipients] = useState<Record<string, boolean>>({});

  const toggleRecipient = (email: string) => {
    setSelectedRecipients(prev => ({ ...prev, [email]: !prev[email] }));
  };

  const selectAllPersonnel = () => {
    const p = candidate?.personnel as any;
    const all: Record<string, boolean> = {};
    ['managers', 'recruiters', 'security'].forEach(key => {
      ((p?.[key] as any[]) ?? []).forEach((m: any) => {
        if (m.email) all[m.email] = true;
      });
    });
    // legacy
    ((candidate?.assignments ?? []) as any[]).forEach((a: any) => {
      if (a?.recruiter?.email) all[a.recruiter.email] = true;
    });
    setSelectedRecipients(all);
  };

  const deselectAllPersonnel = () => setSelectedRecipients({});

  // Phase 14 (Fix C): the personnel-box "Send update" no longer posts blind.
  // It validates recipients, then opens the shared send-confirmation modal
  // seeded with the selected recipients. Milestone selection is seeded from
  // the last milestone dated this session (if it is dated), else empty —
  // the user chooses explicitly what goes out.
  const handleSendUpdate = () => {
    const allPeople = getAllPeople();
    const recipients = allPeople.filter(pp => selectedRecipients[pp.email]);
    if (recipients.length === 0) {
      toast.error('Select at least one recipient');
      return;
    }
    const sel: Record<string, boolean> = {};
    recipients.forEach(pp => { sel[pp.email] = true; });
    setQuickSendRecipients(sel);
    setSendFixedMessage(null);
    const seed: Record<string, boolean> = {};
    if (lastAddedMessage && notifItems.some(m => m.label === lastAddedMessage && m.date)) {
      seed[lastAddedMessage] = true;
    }
    setSendSelectedLabels(seed);
    setSendModalSource('personnel');
    setSendModalOpen(true);
  };

  // ===== Quick Send (popup from a message row) =====
  // Returns the deduped list of every assigned person on this candidate.
  const getAllPeople = (): { name: string; email: string }[] => {
    const p = candidate?.personnel as any;
    const people: { name: string; email: string }[] = [];
    ['managers', 'recruiters', 'security'].forEach(key => {
      ((p?.[key] as any[]) ?? []).forEach((m: any) => {
        if (m.email && !people.some(pp => pp.email === m.email)) {
          people.push({ name: m.name || '', email: m.email });
        }
      });
    });
    ((candidate?.assignments ?? []) as any[]).forEach((a: any) => {
      if (a?.recruiter?.email && !people.some(pp => pp.email === a.recruiter.email)) {
        people.push({ name: a.recruiter.name || '', email: a.recruiter.email });
      }
    });
    return people;
  };

  // Phase 14 (Fix B/C): ONE generalized send-confirmation modal serves all
  // three send paths (message-tile Quick Send, personnel-box Send update,
  // mark-cleared notify). No path posts blind — every send is confirmed in
  // the modal, which shows the exact update text(s), the full recipient list,
  // and the recipient count before anything is emailed.
  const [sendModalOpen, setSendModalOpen] = useState(false);
  const [sendModalSource, setSendModalSource] = useState<'quick' | 'personnel' | 'cleared'>('quick');
  // Fixed free-text message (mark-cleared path) — shown verbatim, not selectable.
  const [sendFixedMessage, setSendFixedMessage] = useState<string | null>(null);
  // Explicit multi-select of milestone labels to include in the email.
  const [sendSelectedLabels, setSendSelectedLabels] = useState<Record<string, boolean>>({});
  const [quickSendRecipients, setQuickSendRecipients] = useState<Record<string, boolean>>({});
  const [quickSending, setQuickSending] = useState(false);

  // Open from a message tile. All personnel selected; that label pre-selected.
  const openQuickSend = (label: string) => {
    const all: Record<string, boolean> = {};
    getAllPeople().forEach(p => { if (p.email) all[p.email] = true; });
    setQuickSendRecipients(all);
    setSendFixedMessage(null);
    setSendSelectedLabels({ [label]: true });
    setSendModalSource('quick');
    setSendModalOpen(true);
  };

  const closeQuickSend = () => {
    setSendModalOpen(false);
    setSendFixedMessage(null);
    setSendSelectedLabels({});
    setQuickSendRecipients({});
  };

  const toggleQuickRecipient = (email: string) => {
    setQuickSendRecipients(prev => ({ ...prev, [email]: !prev[email] }));
  };

  // Phase 58 §2/§3: a batch is a RESEND iff it is not a fixed-message send and
  // EVERY selected label is already dated in the current milestone state (i.e.
  // before submitQuickSend's date-today pass). Any undated/newly dated label in
  // the selection makes the whole batch a first send. Evaluated against
  // `notifItems`, so the modal and the submit agree.
  const resendInfo = (labels: string[]): { isResend: boolean; dated: { label: string; date: string }[] } => {
    if (sendFixedMessage || labels.length === 0) return { isResend: false, dated: [] };
    const dated: { label: string; date: string }[] = [];
    let all = true;
    for (const label of labels) {
      const m = notifItems.find(x => x.label === label);
      if (m?.date) dated.push({ label, date: m.date });
      else all = false;
    }
    return { isResend: all, dated };
  };

  const submitQuickSend = async () => {
    const people = getAllPeople();
    const recipients = people.filter(p => quickSendRecipients[p.email]);
    if (recipients.length === 0) {
      toast.error('Select at least one recipient');
      return;
    }
    const labels = sendFixedMessage
      ? [sendFixedMessage]
      : Object.keys(sendSelectedLabels).filter(l => sendSelectedLabels[l]);
    const { isResend } = resendInfo(labels);
    setQuickSending(true);
    try {
      // Any selected milestone not yet dated is dated today before the send
      // (preserves the pre-Phase-14 Quick Send behavior). The server-side
      // status resolver runs on this save, so status advances automatically.
      if (!sendFixedMessage && labels.length > 0) {
        const today = new Date().toISOString().split('T')[0];
        let items = notifItems;
        let changed = false;
        for (const label of labels) {
          const existing = items.find(m => m.label === label);
          if (!existing) {
            items = [...items, { label, date: today, addedBy: currentUserName, active: true, completedAt: new Date().toISOString() }];
            changed = true;
          } else if (!existing.date) {
            items = items.map(m => m.label === label ? { ...m, active: true, date: today, addedBy: currentUserName, completedAt: new Date().toISOString() } : m);
            changed = true;
          }
        }
        if (changed) {
          setNotifItems(items);
          try { await saveMilestonesToDB(items); } catch { /* continue, send still attempts */ }
        }
      }

      const res = await fetch(`/api/candidates/${candidateId}/send-update`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        // Phase 14 (Fix B): explicit selection goes out as `messages: string[]`.
        // With no selection the field is omitted and the server's "dated today
        // by me" fallback applies unchanged.
        body: JSON.stringify({
          recipients,
          ...(labels.length > 0 ? { messages: labels } : {}),
          // Phase 58 §3: advisory flag; the server re-verifies every label is
          // dated before honouring it (resend ⇒ mute applies, R-S1 amended).
          ...(isResend ? { resend: true } : {}),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || 'Failed');
      const n = data.sent;
      toast.success(`${data.resend ? 'Resent' : 'Sent'} to ${n} recipient${n === 1 ? '' : 's'}`);
      if (sendModalSource === 'personnel') setSelectedRecipients({});
      closeQuickSend();
      // Refresh candidate so the Message Queue shows it as sent + recipients
      try {
        const refreshRes = await fetch(`/api/candidates/${candidateId}`);
        if (refreshRes.ok) setCandidate(await refreshRes.json());
      } catch { /* ignore */ }
    } catch (err: any) {
      toast.error(err?.message || 'Failed to send');
    } finally {
      setQuickSending(false);
    }
  };

  // §8.2: Escape closes whichever inline modal is open (unless a request is in flight).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (showDeleteConfirm && !deleting) setShowDeleteConfirm(false);
      else if (showClearedConfirm && !clearingCandidate) setShowClearedConfirm(false);
      else if (typeConfirm && !changingType) setTypeConfirm(null);
      else if (sendModalOpen && !quickSending) closeQuickSend();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showDeleteConfirm, deleting, showClearedConfirm, clearingCandidate, typeConfirm, changingType, sendModalOpen, quickSending]);

  if (loading) {
    return (
      <AppLayout bgColor="#F5F6F8">
        <div className="max-w-6xl mx-auto animate-pulse space-y-4">
          <div className="h-8 w-48 bg-slate-200 rounded" />
          <div className="h-64 bg-slate-100 rounded-md" />
        </div>
      </AppLayout>
    );
  }

  const startEditInfo = () => {
    setEditForm({
      emailPersonal: candidate?.emailPersonal ?? '',
      phone: candidate?.phone ?? '',
      contractName: candidate?.contractName ?? '',
      businessUnit: candidate?.businessUnit ?? '',
      internalTitle: candidate?.internalTitle ?? '',
      externalTitle: candidate?.externalTitle ?? '',
      clearanceRequired: candidate?.clearanceRequired ?? '',
      clearanceUpgrade: candidate?.clearanceUpgrade ?? '',
      startDate: candidate?.startDate ? new Date(candidate.startDate).toISOString().split('T')[0] : '',
      // Phase 47: scoped intake date (stored value only — blank when unset).
      intakeDate: candidate?.intakeDate ? new Date(candidate.intakeDate).toISOString().split('T')[0] : '',
      location: candidate?.location ?? '',
      manager: candidate?.manager ?? '',
      processingType: candidate?.processingType ?? '',
      specialContingency: candidate?.specialContingency ?? '',
      justification: candidate?.justification ?? '',
      notes: candidate?.notes ?? '',
    });
    setEditingInfo(true);
  };

  const cancelEditInfo = () => {
    setEditingInfo(false);
    setEditForm({});
  };

  const saveEditInfo = async () => {
    setSavingInfo(true);
    try {
      const payload: Record<string, any> = {};
      const fieldKeys = [
        'emailPersonal', 'phone', 'contractName', 'businessUnit',
        'internalTitle', 'externalTitle', 'clearanceRequired', 'clearanceUpgrade',
        'location', 'manager', 'processingType', 'specialContingency', 'justification', 'notes',
      ];
      for (const key of fieldKeys) {
        const newVal = (editForm[key] ?? '').trim();
        const oldVal = (candidate?.[key] ?? '').trim();
        if (newVal !== oldVal) {
          payload[key] = newVal || null;
        }
      }
      // Handle startDate separately
      const newDate = editForm.startDate || null;
      const oldDate = candidate?.startDate ? new Date(candidate.startDate).toISOString().split('T')[0] : null;
      if (newDate !== oldDate) {
        payload.startDate = newDate;
      }
      // Phase 47: intakeDate — security/admin only (server enforces too)
      if (canEditIntake) {
        const newIntake = editForm.intakeDate || null;
        const oldIntake = candidate?.intakeDate ? new Date(candidate.intakeDate).toISOString().split('T')[0] : null;
        if (newIntake !== oldIntake) payload.intakeDate = newIntake;
      }

      if (Object.keys(payload).length === 0) {
        setEditingInfo(false);
        return;
      }

      const updated = await patchCandidate(payload);
      if (!updated) { setEditingInfo(false); return; }
      setEditingInfo(false);
      toast.success('Candidate information updated');
    } catch (e: any) {
      if (!(e instanceof DeletedRecordError)) toast.error(e?.message || 'Failed to save changes');
    } finally {
      setSavingInfo(false);
    }
  };

  if (!candidate) return null;

  // Visual identity pass (pilot — EMPLOYEE detail only): subtle cool page
  // tint so white cards read as cards; candidate pages keep the 25M look
  // until the owner approves app-wide rollout.
  const empVisual = candidate?.personType === 'employee';
  // "Instrument" identity: one flat card token for BOTH person types.
  const cardShell = 'rounded-md border border-slate-200 bg-white';

  return (
    <AppLayout bgColor="#F5F6F8" activeNav={empVisual ? '/employees' : '/candidates'}>
      <div className="w-full">
        {/* Phase 5A §1: sticky compact header — 58px, hairline bottom, subtle
            shadow once scrolled. Archive/Delete live in the ⋯ overflow menu
            (spec §4.3); Delete keeps its typed-confirmation modal. */}
        <div className={`sticky top-12 lg:top-0 z-30 -mx-4 sm:-mx-6 lg:-mx-8 -mt-4 sm:-mt-4 lg:-mt-8 px-4 sm:px-6 lg:px-8 mb-5 bg-white border-b transition-colors ${scrolled ? 'border-slate-300' : 'border-slate-200'}`}>
          <div className="min-h-[58px] py-2 sm:py-0 flex flex-wrap sm:flex-nowrap items-center gap-x-3 gap-y-1.5">
            {/* Left zone — mirrors the right zone (flex-1 basis-0) so the bar sits centered */}
            <div className="flex items-center gap-x-3 flex-1 basis-0 min-w-0">
            <button onClick={() => router.push('/candidates')} className="p-1.5 hover:bg-slate-100 rounded-md transition-colors flex-shrink-0" title="Back to All Candidates">
              <ArrowLeft className="w-[18px] h-[18px]" />
            </button>
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-2.5 min-w-0">
                <h1 className="font-heading text-[18px] font-bold tracking-tight text-slate-900 leading-tight truncate">
                  {candidate?.firstName} {candidate?.lastName}
                </h1>
                {/* Phase 22B B.1: TEXT badge (not color-only) on employee rows */}
                {candidate?.personType === 'employee' && (
                  <span className="inline-flex items-center rounded border border-slate-200 bg-white px-1.5 py-px text-[10.5px] font-medium text-slate-500 flex-shrink-0">
                    Employee
                  </span>
                )}
                {candidate?.archivedAt && (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 text-[11px] font-medium flex-shrink-0">
                    <Archive className="w-3 h-3" />
                    Archived
                  </span>
                )}
                {candidate?.deletedAt && (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-red-100 text-red-800 text-[11px] font-medium flex-shrink-0">
                    <Trash2 className="w-3 h-3" />
                    Deleted
                  </span>
                )}
              </div>
              <p className="text-[12px] text-slate-400 leading-tight truncate">
                {[
                  candidate?.preferredName ? `Goes by “${candidate.preferredName}”` : null,
                  candidate?.contractName || null,
                  candidate?.clearanceRequired || null,
                ].filter(Boolean).join(' · ')}
              </p>
            </div>
            </div>
            {/* Phase 27 (taste channel): header carries identity only — the status
                pill and center progress block were removed by owner direction; the
                vacated center is deliberate whitespace. */}
            {/* Right zone — always rendered so actions stay right-aligned even when read-only */}
            <div className="flex flex-1 basis-0 justify-end items-center min-w-fit">
            {canEdit && (
              <div className="flex flex-wrap items-center justify-end gap-2 sm:flex-shrink-0">
                {candidate?.status !== 'cleared' && candidate?.personType !== 'employee' && (
                  <button
                    onClick={openClearedConfirm}
                    className="inline-flex items-center gap-1.5 rounded-md bg-green-600 px-3 py-1.5 text-[12.5px] font-semibold text-white hover:bg-green-700 transition-colors"
                  >
                    <Award className="w-3.5 h-3.5" />
                    Mark as Complete
                  </button>
                )}
                <div className="relative" ref={overflowRef}>
                  <button
                    onClick={() => setShowOverflow(v => !v)}
                    className="p-1.5 rounded-md text-slate-500 hover:bg-slate-100 hover:text-slate-700 transition-colors"
                    title="More actions"
                    aria-haspopup="menu"
                    aria-expanded={showOverflow}
                  >
                    <MoreHorizontal className="w-[18px] h-[18px]" />
                  </button>
                  {showOverflow && (
                    <div className="absolute right-0 top-full mt-1 w-56 bg-white border border-slate-200 rounded-md shadow-lg py-1.5 z-40" role="menu">
                      <button
                        onClick={() => { setShowOverflow(false); handleToggleArchive(); }}
                        disabled={archiving}
                        className="w-full text-left px-4 py-2 text-[13px] text-slate-700 hover:bg-slate-50 transition-colors flex items-center gap-2 disabled:opacity-50"
                        role="menuitem"
                      >
                        {candidate?.archivedAt ? <ArchiveRestore className="w-3.5 h-3.5 text-slate-400" /> : <Archive className="w-3.5 h-3.5 text-slate-400" />}
                        {candidate?.archivedAt ? 'Unarchive' : 'Archive'}
                      </button>
                      {role === 'admin' && !candidate?.deletedAt && (
                        <button
                          onClick={() => { setShowOverflow(false); setDeleteConfirmText(''); setShowDeleteConfirm(true); }}
                          className="w-full text-left px-4 py-2 text-[13px] text-red-600 hover:bg-red-50 transition-colors flex items-center gap-2"
                          role="menuitem"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          Delete
                        </button>
                      )}
                    </div>
                  )}
                </div>
              </div>
            )}
            </div>
          </div>
        </div>

        {/* Phase 37 §1: two-column spine — main lg:col-span-8 | rail lg:col-span-4,
            items-start so cards never stretch. Below lg the column wrappers are
            display:contents and the order-N utilities interleave the cards:
            Info → Personnel → Actions → Activity → Notes → Security/Timed.
            (Phase 38 §A: Actions sits directly above Activity in the main column.) */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-x-6 gap-y-6 lg:gap-y-0 items-start">
          <div className="contents lg:block lg:col-span-8 lg:space-y-6 min-w-0">
            <div className="order-1 min-w-0">
            {/* Phase 5A §2: Candidate Information — one unified compact grid,
                no divider, no separate narrative strip. Internal-only fields
                (§6): justification / specialContingency / notes are stripped
                server-side for view-level readers and absent from the DOM. */}
            <div className={`${cardShell} px-5 py-4`}>
              <div className="flex items-center justify-between mb-3">
                <div className="flex items-center min-w-0">
                  <h2 className="font-heading text-[13.5px] font-semibold tracking-[-0.01em] text-slate-900">
                    {candidate?.personType === 'employee' ? 'Employee Information' : 'Candidate Information'}
                  </h2>
                  {/* Phase 22B B.1: person-type dropdown — editable for edit-level
                      (admin/security) users, read-only text for everyone else. */}
                  <span className="flex items-center gap-1.5 pl-3 ml-3 border-l border-slate-200">
                    <label htmlFor="person-type-select" className="text-[11px] font-medium text-slate-500">Type</label>
                    {canEdit ? (
                      <select
                        id="person-type-select"
                        aria-label="Record type"
                        disabled={changingType}
                        value={candidate?.personType === 'employee' ? 'employee' : 'candidate'}
                        onChange={(e) => {
                          const v = e.target.value as 'candidate' | 'employee';
                          const cur = candidate?.personType === 'employee' ? 'employee' : 'candidate';
                          if (v !== cur) setTypeConfirm(v);
                        }}
                        className="rounded border border-slate-300 bg-white pl-2 pr-6 py-1 text-[12.5px] font-medium text-slate-800 hover:border-slate-400 focus:border-[#1E2A45]/60 focus:outline-none focus:ring-2 focus:ring-[#1E2A45]/10 transition-colors disabled:opacity-50"
                      >
                        <option value="candidate">Candidate</option>
                        <option value="employee">Employee</option>
                      </select>
                    ) : (
                      <span className="text-[12.5px] font-medium text-slate-800">
                        {candidate?.personType === 'employee' ? 'Employee' : 'Candidate'}
                      </span>
                    )}
                  </span>
                </div>
                {canEdit && !editingInfo && (
                  <button
                    onClick={startEditInfo}
                    className="rounded-md px-2.5 py-1 text-[11.5px] font-medium text-slate-500 hover:bg-slate-100 hover:text-slate-700 inline-flex items-center gap-1.5 transition-colors"
                  >
                    <Pencil className="w-3.5 h-3.5" />
                    Edit
                  </button>
                )}
                {editingInfo && (
                  <div className="flex items-center gap-2">
                    <button
                      onClick={cancelEditInfo}
                      className="rounded-md px-2.5 py-1 text-[11.5px] font-medium text-slate-500 hover:bg-slate-100 hover:text-slate-700 inline-flex items-center gap-1 transition-colors"
                    >
                      <X className="w-3.5 h-3.5" />
                      Cancel
                    </button>
                    <button
                      onClick={saveEditInfo}
                      disabled={savingInfo}
                      className="inline-flex items-center gap-1 rounded-md bg-[#1E2A45] px-2.5 py-1 text-[11.5px] font-semibold text-white hover:bg-[#16223D] transition-colors disabled:bg-slate-200 disabled:text-slate-400"
                    >
                      <Save className="w-3.5 h-3.5" />
                      {savingInfo ? 'Saving...' : 'Save'}
                    </button>
                  </div>
                )}
              </div>
              <div className="grid grid-cols-2 md:grid-cols-3 gap-x-5 gap-y-3.5">
                {/* Phase 37 §2: 13 short fields flow in the 3-col grid */}
                <Field label="Contract" value={candidate?.contractName} fieldKey="contractName" editing={editingInfo} editForm={editForm} setEditForm={setEditForm} />
                <Field label="Business Unit" value={candidate?.businessUnit} fieldKey="businessUnit" editing={editingInfo} editForm={editForm} setEditForm={setEditForm} />
                <Field label="Internal Title" value={candidate?.internalTitle} fieldKey="internalTitle" editing={editingInfo} editForm={editForm} setEditForm={setEditForm} />
                <Field label="External Title" value={candidate?.externalTitle} fieldKey="externalTitle" editing={editingInfo} editForm={editForm} setEditForm={setEditForm} />
                <Field label="Clearance Required" value={candidate?.clearanceRequired} fieldKey="clearanceRequired" editing={editingInfo} editForm={editForm} setEditForm={setEditForm} />
                <Field label="Clearance Upgrade" value={candidate?.clearanceUpgrade} fieldKey="clearanceUpgrade" editing={editingInfo} editForm={editForm} setEditForm={setEditForm} />
                <Field label="Processing Type" value={candidate?.processingType} fieldKey="processingType" options={PROCESSING_TYPE_OPTIONS} editing={editingInfo} editForm={editForm} setEditForm={setEditForm} />
                <Field label="Start Date" value={candidate?.startDate ? formatDate(candidate.startDate) : null} fieldKey="startDate" type="date" editing={editingInfo} editForm={editForm} setEditForm={setEditForm} />
                {/* Phase 72: the Phase 71 training-date inputs are withdrawn (owner ruling —
                    the Timed Actions sent/received pair is the training source). Columns + PATCH untouched. */}
                {/* Phase 47: effective intake = intake_date, else created_at. Editable by security/admin only. */}
                <Field label="Intake Date" value={formatDate(candidate?.intakeDate || candidate?.createdAt)} fieldKey="intakeDate" type="date" editing={editingInfo && canEditIntake} editForm={editForm} setEditForm={setEditForm} />
                <Field label="Location" value={candidate?.location} fieldKey="location" editing={editingInfo} editForm={editForm} setEditForm={setEditForm}>
                  {candidate?.geocodeStatus === 'failed' && candidate?.location && !editingInfo && (
                    <p className="text-[11px] text-amber-600 mt-0.5">Location saved — couldn&apos;t map it</p>
                  )}
                </Field>
                <Field label="Manager" value={candidate?.manager} fieldKey="manager" editing={editingInfo} editForm={editForm} setEditForm={setEditForm} />
                <Field label="Personal Email" value={candidate?.emailPersonal} fieldKey="emailPersonal" type="email" editing={editingInfo} editForm={editForm} setEditForm={setEditForm} />
                <Field label="Phone" value={candidate?.phone} fieldKey="phone" type="tel" editing={editingInfo} editForm={editForm} setEditForm={setEditForm} />
                {canEdit && (
                  <Field label="Special Contingency" value={candidate?.specialContingency} fieldKey="specialContingency" multiline narrative editing={editingInfo} editForm={editForm} setEditForm={setEditForm} />
                )}
              </div>
              {/* Phase 37 §2: narrative long-fields moved out of the main grid
                  into a full-span 2-up sub-row under a hairline divider. Internal-
                  only (§6): stripped server-side for view-level readers. */}
              {canEdit && (
                <div className="mt-4 pt-4 border-t border-slate-100 grid grid-cols-1 md:grid-cols-2 gap-x-5 gap-y-3.5">
                  <Field label="Justification for Clearance" value={candidate?.justification} fieldKey="justification" multiline narrative editing={editingInfo} editForm={editForm} setEditForm={setEditForm} />
                  {/* Phase 12 §3: display label only — field/API key remains "notes" */}
                  <Field label="Intake notes" value={candidate?.notes} fieldKey="notes" multiline narrative editing={editingInfo} editForm={editForm} setEditForm={setEditForm} />
                </div>
              )}
            </div>
            </div>
            <div className="order-3 min-w-0">
            {/* Milestones tracker — editable variant, edit-level only (§6).
                Phase 37 §1: full-width in the main column — the Phase-18.1
                side-by-side grid is retired; Security Documents now lives in
                the rail (order-6). */}
            {canEdit && (
              <div className="min-w-0">
                {/* Phase 23B (D.1a): employee records get the Employee Milestones
                    card (milestone_events + cycles + D.6 candidate-phase history)
                    in place of the candidate-era editable milestone list —
                    candidate-phase data is frozen read-only history once the
                    record is an employee. */}
                {candidate?.personType === 'employee' ? (
                  <EmployeeMilestonesCard candidate={candidate} canEdit onRefresh={fetchCandidate} />
                ) : (<div className="rounded-md border border-slate-200 bg-white px-5 py-4">
                <div className="mb-4">
                  <h2 className="font-heading text-[13.5px] font-semibold tracking-[-0.01em] text-slate-900">
                    Candidate Actions
                    {(() => {
                      const activeCount = actionRows.filter(n => (n.active || n.date) && !isSecDocLabel(n.label) && !n.timed).length;
                      return activeCount > 0 ? (
                        <span className="text-[11.5px] font-normal text-slate-400 tabular-nums">{' · '}{activeCount} tracked</span>
                      ) : null;
                    })()}
                  </h2>
                  {/* Phase 39 §6: separation-of-concerns subtitle. */}
                  <p className="text-[12px] font-normal text-slate-400">Current record — one row per action</p>
                </div>

                {/* Overdue state for the two security-documents milestones is now
                    shown solely inside the consolidated Security Documents card
                    below (its timer pill + amber "awaiting return" line), per
                    Phase 16 Fix 2. The former standalone amber "Not Received"
                    banner was removed to avoid a duplicate overdue indicator. */}

                {/* Phase 18: active/complete milestones render as compact single-line
                    rows; the full catalog lives behind the "Add milestone" dropdown
                    instead of an always-open 21-tile grid. Same notifItems +
                    handlers — no behavioral change to what a send does. */}
                {(() => {
                  // Phase 18.2: milestones listed in alphabetical order (display-only;
                  // DB save order in saveMilestonesToDB is unchanged).
                  // Phase 20: timed milestones are lifted out of this list — they
                  // render in the Timed Milestones card instead.
                  // Phase 44 §1 (F-3 c): rows derive from actionRows — cycle-keyed
                  // labels one row per live event; repeated labels sort by date.
                  const active = actionRows.filter(item => (item.active || item.date) && !isSecDocLabel(item.label) && !item.timed).sort((a, b) => a.label.localeCompare(b.label) || (a.date || '').localeCompare(b.date || ''));
                  const cycleLabels = Object.keys(MILESTONE_CYCLE_EVENT_KEYS);
                  const recordOnly = notifItems.filter(item => !(item.active || item.date) && !isSecDocLabel(item.label) && !cycleLabels.includes(item.label) && MILESTONE_OPTIONS.includes(item.label)).sort((a, b) => a.label.localeCompare(b.label));
                  return (
                    <>
                      {/* Phase 38 §D7: skeleton rows at the exact final row height
                          while the candidate payload loads — no layout shift. */}
                      {notifItems.length === 0 ? (
                        <div className="divide-y divide-slate-100">
                          {[0, 1, 2].map((i) => (
                            <div key={i} className="flex h-8 items-center">
                              <div className="h-3 w-2/3 animate-pulse rounded bg-slate-100" />
                            </div>
                          ))}
                        </div>
                      ) : active.length === 0 ? (
                        <p className="text-[12.5px] text-slate-400 mb-3">No actions tracked yet — record one below.</p>
                      ) : null}

                      {active.length > 0 && (() => {
                        // Phase 38 §D6: cap at 9 visible rows — muted text toggle,
                        // no nested scrollbar.
                        const shown = showAllActions ? active : active.slice(0, 9);
                        return (
                          <>
                            <div className="divide-y divide-slate-100">
                              {shown.map((item) => {
                                const isComplete = !!item.date;
                                if (editingLabel === item.rowKey) {
                                  /* Phase 40 §1: inline edit — date · alert · note · Save / Cancel
                                     (employee-card pattern, same tokens). */
                                  return (
                                    <div key={item.rowKey} className="px-1 py-2">
                                      <div className="flex flex-wrap items-end gap-2">
                                        <div className="w-[150px]">
                                          <label className="block mb-1 text-[11px] font-medium text-slate-500">Date of action</label>
                                          <input
                                            type="date"
                                            value={editDate}
                                            max={new Date().toISOString().split('T')[0]}
                                            onChange={(ev) => setEditDate(ev.target.value)}
                                            className="w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-[13px] text-slate-800 placeholder:text-slate-400 focus:border-[#1E2A45]/60 focus:outline-none focus:ring-2 focus:ring-[#1E2A45]/10 tabular-nums"
                                          />
                                        </div>
                                        <div className="w-[150px]">
                                          <label className="block mb-1 text-[11px] font-medium text-slate-500">Alert <span className="font-normal text-slate-400">optional</span></label>
                                          <input
                                            type="date"
                                            value={editAlert}
                                            onChange={(ev) => setEditAlert(ev.target.value)}
                                            className="w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-[13px] text-slate-800 placeholder:text-slate-400 focus:border-[#1E2A45]/60 focus:outline-none focus:ring-2 focus:ring-[#1E2A45]/10 tabular-nums"
                                            title="Follow-up/alert date (leave empty for none) — moves this to Timed Actions"
                                          />
                                        </div>
                                        <div className="min-w-[160px] flex-1">
                                          <label className="block mb-1 text-[11px] font-medium text-slate-500">Note <span className="font-normal text-slate-400">optional</span></label>
                                          <input
                                            type="text"
                                            value={editNote}
                                            onChange={(ev) => setEditNote(ev.target.value)}
                                            className="w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-[13px] text-slate-800 placeholder:text-slate-400 focus:border-[#1E2A45]/60 focus:outline-none focus:ring-2 focus:ring-[#1E2A45]/10"
                                          />
                                        </div>
                                        <div className="flex items-center gap-1 pb-0.5">
                                          <button type="button" disabled={editSaving} onClick={saveRowEdit} className="inline-flex items-center gap-1.5 rounded-md bg-[#1E2A45] px-2.5 py-1 text-[11.5px] font-semibold text-white hover:bg-[#16223D] disabled:bg-slate-200 disabled:text-slate-400">
                                            {editSaving ? 'Saving' : 'Save'}
                                          </button>
                                          <button type="button" onClick={() => { setEditingLabel(null); setEditingRow(null); }} className="rounded-md px-2.5 py-1 text-[11.5px] font-medium text-slate-400 hover:bg-slate-100 hover:text-slate-600">
                                            Cancel
                                          </button>
                                        </div>
                                      </div>
                                    </div>
                                  );
                                }
                                return (
                                  <div
                                    key={item.rowKey}
                                    className="group flex h-8 items-center gap-2.5 hover:bg-slate-50 transition-colors"
                                  >
                                    {/* Completion checkbox — §E2: the one green element.
                                        Phase 44 §1: an event-backed row un-checks by removing
                                        its event (same path as the X). */}
                                    <button
                                      type="button"
                                      onClick={() => (item.fromEvent ? removeEventRow(item) : toggleNotifComplete(item.label))}
                                      className={`w-[15px] h-[15px] min-w-[15px] rounded border flex-shrink-0 flex items-center justify-center transition-colors cursor-pointer ${isComplete ? 'bg-green-600 border-green-600 hover:bg-green-700' : 'border-slate-300 bg-white hover:border-green-600'}`}
                                      title={isComplete ? 'Undo complete' : 'Mark complete'}
                                    >
                                      {isComplete && <CheckCircle className="w-3 h-3 text-white" />}
                                    </button>

                                    {/* Single-line label — note folds into the tooltip (§D1) */}
                                    <span
                                      className={`flex-1 min-w-0 truncate text-[12.5px] leading-snug ${isComplete ? 'text-slate-500' : 'text-slate-700'}`}
                                      title={item.note ? `${displayMilestoneLabel(item.label)} — ${item.note}` : displayMilestoneLabel(item.label)}
                                    >
                                      {displayMilestoneLabel(item.label)}
                                    </span>

                                    {/* Hover-reveal icon actions — behavior unchanged (§D1) */}
                                    <div className="flex flex-shrink-0 items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
                                      {/* Phase 40 §1: pencil — inline edit (date · alert · note) */}
                                      <button
                                        type="button"
                                        onClick={() => startRowEdit(item)}
                                        className="flex items-center rounded p-1 text-slate-300 transition-colors hover:text-slate-600"
                                        title="Edit this action"
                                      >
                                        <Pencil className="w-3.5 h-3.5" />
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => toggleMilestoneTimed(item.label)}
                                        className="flex items-center rounded p-1 text-slate-300 transition-colors hover:text-slate-600"
                                        title="Add a timer — moves this to Timed Actions"
                                      >
                                        <Clock className="w-3.5 h-3.5" />
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => (item.fromEvent ? removeEventRow(item) : toggleNotifActive(item.label))}
                                        className="rounded p-1 text-slate-300 transition-colors hover:text-slate-600"
                                        title="Remove this milestone"
                                      >
                                        <X className="w-3.5 h-3.5" />
                                      </button>
                                    </div>

                                    {/* Trailing meta: date · recorded by (§D2 tabular-nums) */}
                                    {isComplete && item.date && (
                                      <span className="flex-shrink-0 whitespace-nowrap text-[11px] text-slate-500 tabular-nums">
                                        {formatDate(item.date)}{item.addedBy ? <span className="text-slate-400">{` · ${item.addedBy}`}</span> : null}
                                      </span>
                                    )}
                                  </div>
                                );
                              })}
                            </div>
                            {active.length > 9 && (
                              <button
                                type="button"
                                onClick={() => setShowAllActions(v => !v)}
                                className="mt-1.5 text-[11.5px] font-medium text-slate-400 tabular-nums transition-colors hover:text-slate-600"
                              >
                                {showAllActions ? 'Show fewer' : `Show all (${active.length})`}
                              </button>
                            )}
                          </>
                        );
                      })()}

                      {/* Phase 38 §B: always-open progressive recorder — the Action
                          select is the resting state; Date / Alert / Note / submit
                          reveal only once an action is chosen. Cycle actions still
                          dual-write to milestone_events; record-only labels stay
                          JSON-only. §C: "Other — write your own" records a custom,
                          record-only entry (sentinel value — never a cycle key). */}
                      <div
                        className="mt-3 border-t border-slate-100 pt-3"
                        onKeyDown={(e) => {
                          // §D8: Enter records, Escape clears the select.
                          if (e.key === 'Enter' && (e.target as HTMLElement).tagName !== 'TEXTAREA') { e.preventDefault(); recordCandidateAction(); }
                          if (e.key === 'Escape') resetRecorder();
                        }}
                      >
                        <label className="block mb-1 text-[11px] font-medium text-slate-500">Action</label>
                        <select
                          value={recKey}
                          onChange={(e) => {
                            const v = e.target.value;
                            setRecKey(v);
                            setRecCustomError('');
                            if (!v) {
                              // §B10: back to placeholder — collapse and discard values.
                              resetRecorder();
                            } else if (!recDateTouched) {
                              setRecDate(new Date().toISOString().split('T')[0]);
                            }
                          }}
                          className="w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-[13px] text-slate-800 focus:border-[#1E2A45]/60 focus:outline-none focus:ring-2 focus:ring-[#1E2A45]/10"
                        >
                          <option value="">Select an action</option>
                          <optgroup label="Cycle actions — open, advance, complete, or cancel an eApp cycle">
                            {cycleLabels.map((label) => (
                              <option key={label} value={label}>{displayMilestoneLabel(label)}</option>
                            ))}
                          </optgroup>
                          <optgroup label="Record-only milestones — dated history entries, no cycle effect">
                            {recordOnly.map((item) => (
                              <option key={item.label} value={item.label}>{displayMilestoneLabel(item.label)}</option>
                            ))}
                          </optgroup>
                          <optgroup label="Custom">
                            <option value={CUSTOM_ACTION_KEY}>Other — write your own</option>
                          </optgroup>
                        </select>
                        {recKey && (
                          <div className="motion-safe:animate-[recorder-reveal_130ms_ease-out]">
                            {recKey === CUSTOM_ACTION_KEY && (
                              <div className="mt-3">
                                <label className="block mb-1 text-[11px] font-medium text-slate-500">Action name</label>
                                <input
                                  type="text"
                                  value={recCustomName}
                                  maxLength={80}
                                  onChange={(e) => { setRecCustomName(e.target.value); setRecCustomError(''); }}
                                  placeholder="Short name, e.g. Polygraph scheduled"
                                  className="w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-[13px] text-slate-800 placeholder:text-slate-400 focus:border-[#1E2A45]/60 focus:outline-none focus:ring-2 focus:ring-[#1E2A45]/10"
                                />
                                {recCustomError && (
                                  <p className="mt-1 text-[11.5px] text-red-600">{recCustomError}</p>
                                )}
                              </div>
                            )}
                            <div className="mt-3 flex flex-wrap gap-3">
                              <div className="w-[150px]">
                                <label className="block mb-1 text-[11px] font-medium text-slate-500">Date</label>
                                <input
                                  type="date"
                                  value={recDate}
                                  max={new Date().toISOString().split('T')[0]}
                                  onClick={(e) => { try { (e.currentTarget as any).showPicker?.(); } catch {} }}
                                  onChange={(e) => { setRecDate(e.target.value); setRecDateTouched(true); }}
                                  className="w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-[13px] text-slate-800 tabular-nums focus:border-[#1E2A45]/60 focus:outline-none focus:ring-2 focus:ring-[#1E2A45]/10"
                                />
                              </div>
                              <div className="w-[150px]">
                                <label className="block mb-1 text-[11px] font-medium text-slate-500">Alert <span className="font-normal text-slate-400">optional</span></label>
                                <input
                                  type="date"
                                  value={recAlert}
                                  min={new Date().toISOString().split('T')[0]}
                                  onClick={(e) => { try { (e.currentTarget as any).showPicker?.(); } catch {} }}
                                  onChange={(e) => setRecAlert(e.target.value)}
                                  title="In-app follow-up alert — arms a timer in Timed Actions."
                                  className="w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-[13px] text-slate-800 tabular-nums focus:border-[#1E2A45]/60 focus:outline-none focus:ring-2 focus:ring-[#1E2A45]/10"
                                />
                              </div>
                            </div>
                            <div className="mt-3 flex items-end gap-3">
                              <div className="flex-1 min-w-0">
                                <label className="block mb-1 text-[11px] font-medium text-slate-500">Note <span className="font-normal text-slate-400">optional</span></label>
                                <input
                                  type="text"
                                  value={recNote}
                                  onChange={(e) => setRecNote(e.target.value)}
                                  placeholder={recKey === CUSTOM_ACTION_KEY ? 'Describe what happened' : cycleLabels.includes(recKey) ? 'Why this cycle step happened — kept in the audit trail' : 'Any detail worth keeping with this date'}
                                  className="w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-[13px] text-slate-800 placeholder:text-slate-400 focus:border-[#1E2A45]/60 focus:outline-none focus:ring-2 focus:ring-[#1E2A45]/10"
                                />
                              </div>
                              <button
                                type="button"
                                onClick={recordCandidateAction}
                                className="flex-shrink-0 rounded-md bg-[#1E2A45] px-3 py-1.5 text-[12.5px] font-semibold text-white transition-colors hover:bg-[#16223D]"
                              >
                                {recSaving ? 'Saving...' : 'Record action'}
                              </button>
                            </div>
                            {/* R-38a: group-conditional microcopy — cycle actions surface in the
                                Activity feed; record-only + custom entries land only in the tracked
                                list. "No email is sent." is mandatory in every variant. */}
                            <p className="mt-1.5 text-right text-[12px] text-slate-400">{cycleLabels.includes(recKey) ? 'Appears in Activity. No email is sent.' : 'Added to the list below. No email is sent.'}</p>
                          </div>
                        )}
                      </div>
                    </>
                  );
                })()}

                {/* Phase 38 §C7: free-text custom-note textarea deleted — the
                    recorder's "Other — write your own" path replaces it. */}
                </div>)}
                {/* Phase 31: the Phase-30 stacked employee-catalog actions card is
                    retired on candidates — the renamed Candidate Actions card above
                    now hosts the unified recorder (cycle actions dual-write to
                    milestone_events; record-only labels stay JSON-only). */}
              </div>
            )}

            {/* Phase 23B: read-only Employee Milestones card for non-editors
                (managers). Same component, canEdit=false — no mark/edit/remove
                affordances in the DOM. */}
            {/* Phase 30: mounted for candidates AND employees — both run eApp cycles. */}
            {/* Phase 34: eApp Progress mount removed (owner order); grid is now
                employee-only since it only holds the actions card. */}
            {/* Phase 25D: no Timed Milestones panel on employee records — timed
                messages are cleared at conversion per owner order. */}
            {!canEdit && candidate && candidate.personType === 'employee' && (
              <EmployeeMilestonesCard candidate={candidate} canEdit={false} onRefresh={fetchCandidate} />
            )}

            {/* Milestones — read-only variant (§6): static chips, no selection,
                no Quick Send, no completion toggles. */}
            {!canEdit && candidate && candidate.personType !== 'employee' && (
              <div className="rounded-md border border-slate-200 bg-white px-5 py-4">
                <div className="mb-4">
                  <h2 className="font-heading text-[13.5px] font-semibold tracking-[-0.01em] text-slate-900">
                    Candidate Actions
                    {(() => {
                      // Phase 40 §3: count follows the rendered rows of this mount.
                      const n = notifItems.filter(m => m.active || m.date).length;
                      return n > 0 ? (
                        <span className="text-[11.5px] font-normal text-slate-400 tabular-nums">{' · '}{n} tracked</span>
                      ) : null;
                    })()}
                  </h2>
                  {/* Phase 39 §6: separation-of-concerns subtitle. */}
                  <p className="text-[12px] font-normal text-slate-400">Current record — one row per action</p>
                </div>
                {(() => {
                  // Phase 18.2: alphabetical order (display-only).
                  // Phase 38 §D: chips → single-line rows, 9-row cap + muted toggle.
                  // Phase 44 §1 (F-3 c): same event-merged rows as the editable list.
                  const visible = actionRows.filter(n => n.active || n.date).sort((a, b) => a.label.localeCompare(b.label) || (a.date || '').localeCompare(b.date || ''));
                  if (visible.length === 0) {
                    return <p className="text-[12.5px] text-slate-400 italic">No actions tracked yet.</p>;
                  }
                  const shown = showAllActions ? visible : visible.slice(0, 9);
                  return (
                    <>
                      <div className="divide-y divide-slate-100">
                        {shown.map((item) => {
                          const isComplete = !!item.date;
                          return (
                            <div key={item.rowKey} className="flex h-8 items-center gap-2.5 hover:bg-slate-50 transition-colors">
                              {isComplete
                                ? <CheckCircle className="w-[15px] h-[15px] text-green-600 flex-shrink-0" />
                                : <Circle className="w-[15px] h-[15px] text-slate-300 flex-shrink-0" />}
                              <span
                                className={`flex-1 min-w-0 truncate text-[12.5px] leading-snug ${isComplete ? 'text-slate-500' : 'text-slate-700'}`}
                                title={item.note ? `${displayMilestoneLabel(item.label)} — ${item.note}` : displayMilestoneLabel(item.label)}
                              >
                                {displayMilestoneLabel(item.label)}
                              </span>
                              {isComplete && item.date && (
                                <span className="flex-shrink-0 whitespace-nowrap text-[11px] text-slate-500 tabular-nums">
                                  {formatDate(item.date)}{item.addedBy ? <span className="text-slate-400">{` · ${item.addedBy}`}</span> : null}
                                </span>
                              )}
                            </div>
                          );
                        })}
                      </div>
                      {visible.length > 9 && (
                        <button
                          type="button"
                          onClick={() => setShowAllActions(v => !v)}
                          className="mt-1.5 text-[11.5px] font-medium text-slate-400 tabular-nums transition-colors hover:text-slate-600"
                        >
                          {showAllActions ? 'Show fewer' : `Show all (${visible.length})`}
                        </button>
                      )}
                    </>
                  );
                })()}

                {/* Security documents timer — shared overdue rule (Phase 7 Stage 1).
                    Phase 38 §D4: one hairline (slate-100) for internal separators. */}
                <div className="mt-6 pt-6 border-t border-slate-100">
                  {dueDateTimersPanel}
                </div>
              </div>
            )}
            </div>
            <div className="order-4 min-w-0">
        {/* Activity — Phase 9 log presentation (reverse-chronological rows,
            day separators, "New since your last visit" divider, @mentions as
            notification targeting). Entries are immutable. */}
        <div className={`${cardShell} px-5 py-4`}>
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
                } catch (e) {
                  if (!(e instanceof DeletedRecordError)) toast.error('Could not update mute setting');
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
            isAdmin={role === 'admin'}
            canCompose={role === 'admin' || role === 'security'}
            messageCount={Array.isArray(candidate?.messages) ? candidate.messages.length : 0}
            refreshKey={feedVersion}
            onRefresh={fetchCandidate}
            onFeedCount={setActivityEntryCount}
          />
        </div>
            </div>
          </div>
          <div className="contents lg:block lg:col-span-4 lg:space-y-6 min-w-0">
            <div className="order-2 min-w-0">
            {/* Assigned Personnel */}
            <div className={`${cardShell} p-4`}>
              <div className="flex items-center justify-between mb-3">
                <div className="flex items-center gap-2">
                  <h3 className="font-heading text-[13.5px] font-semibold tracking-[-0.01em] text-slate-900">Assigned Personnel</h3>
                </div>
                {canEdit && !showAddPersonnel && (
                  <button
                    type="button"
                    onClick={() => {
                      setShowAddPersonnel(true);
                      // Phase 25C: employees have no recruiters — never default to that role.
                      if (candidate?.personType === 'employee' && newPersonnelRole === 'recruiters') setNewPersonnelRole('managers');
                    }}
                    className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 py-1 text-[11.5px] font-medium text-slate-700 hover:border-slate-400 hover:bg-slate-50 transition-colors"
                  >
                    <Plus className="w-3.5 h-3.5" /> Add
                  </button>
                )}
              </div>

              {/* Add Personnel Form (25K: labeled fields on a soft inset panel) */}
              {showAddPersonnel && (
                <div className="rounded-md border border-slate-200 p-3 mb-4 space-y-2.5">
                  <div>
                    <label className="block text-[11px] font-medium text-slate-500 mb-1">
                      Email <span className="text-slate-400">*</span>
                    </label>
                    <input
                      type="email"
                      placeholder="name@company.com"
                      value={newPersonnelEmail}
                      onChange={(e) => handleEmailChange(e.target.value)}
                      className="w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-[13px] text-slate-800 placeholder:text-slate-400 focus:border-[#1E2A45]/60 focus:outline-none focus:ring-2 focus:ring-[#1E2A45]/10 transition"
                    />
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <div>
                      <label className="block text-[11px] font-medium text-slate-500 mb-1">
                        Name <span className="font-normal text-slate-400">(auto-filled)</span>
                      </label>
                      <input
                        type="text"
                        placeholder="Full name"
                        value={newPersonnelName}
                        onChange={(e) => { setNewPersonnelName(e.target.value); setNameManuallyEdited(true); }}
                        className="w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-[13px] text-slate-800 placeholder:text-slate-400 focus:border-[#1E2A45]/60 focus:outline-none focus:ring-2 focus:ring-[#1E2A45]/10 transition"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-slate-500 mb-1">
                        Role
                      </label>
                      <select
                        value={newPersonnelRole}
                        onChange={(e) => setNewPersonnelRole(e.target.value as any)}
                        className="w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-[13px] text-slate-800 focus:border-[#1E2A45]/60 focus:outline-none focus:ring-2 focus:ring-[#1E2A45]/10 transition"
                      >
                        <option value="managers">Manager</option>
                        {/* Phase 25C: no Recruiter role on employee records */}
                        {candidate?.personType !== 'employee' && <option value="recruiters">Recruiter</option>}
                        <option value="security">Security</option>
                      </select>
                    </div>
                  </div>
                  <div className="flex justify-end gap-2 pt-0.5">
                    <button
                      type="button"
                      onClick={() => { setShowAddPersonnel(false); setNewPersonnelEmail(''); setNewPersonnelName(''); }}
                      className="rounded-md px-2.5 py-1 text-[11.5px] font-medium text-slate-500 hover:bg-slate-100 hover:text-slate-700 transition-colors"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      onClick={handleAddPersonnel}
                      disabled={savingPersonnel}
                      className="inline-flex items-center gap-1.5 rounded-md bg-[#1E2A45] px-3 py-1.5 text-[12.5px] font-semibold text-white hover:bg-[#16223D] disabled:bg-slate-200 disabled:text-slate-400 transition-colors"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      {savingPersonnel ? 'Adding...' : 'Add personnel'}
                    </button>
                  </div>
                </div>
              )}

              {(() => {
                const p = candidate?.personnel as any;
                // Phase 25C: employee records show only Managers + Security — no
                // Recruiters group, no legacy recruiter block, no Send update.
                const isEmp = candidate?.personType === 'employee';
                const hasPersonnel = p && (p.managers?.length > 0 || (!isEmp && p.recruiters?.length > 0) || p.security?.length > 0);
                const hasLegacy = !isEmp && (candidate?.assignments ?? []).length > 0;
                if (!hasPersonnel && !hasLegacy) {
                  return <p className="text-[12.5px] text-slate-400">No personnel assigned yet. Click &quot;Add&quot; to assign someone.</p>;
                }
                // Phase 37 §3: compact instrument rows — no role dots (green is
                // completion-only), flat chips, email as row title tooltip. Empty
                // groups are hidden; list caps at 9 rows with a text toggle.
                const groups = [
                  { key: 'managers', label: 'Managers' },
                  { key: 'recruiters', label: 'Recruiters' },
                  { key: 'security', label: 'Security' },
                ].filter(g => !isEmp || g.key !== 'recruiters');
                const initialsOf = (name?: string, email?: string) => {
                  const src = (name || email || '?').trim();
                  const parts = src.split(/\s+/).filter(Boolean);
                  return (parts.length >= 2 ? parts[0][0] + parts[parts.length - 1][0] : src.slice(0, 2)).toUpperCase();
                };
                const ROW_CAP = 9;
                const totalRows = hasPersonnel
                  ? groups.reduce((n, g) => n + (((p as any)?.[g.key] ?? []).length), 0)
                  : (candidate?.assignments ?? []).length;
                const capped = !showAllPersonnel && totalRows > ROW_CAP;
                let quota = capped ? ROW_CAP : Infinity;
                const chip = 'flex h-5 w-5 shrink-0 items-center justify-center rounded border border-slate-200 bg-transparent text-[9px] font-semibold text-[#1E2A45]';
                return (
                  <div className="space-y-3">
                    {hasPersonnel && groups.map(g => {
                      const members = (p as any)?.[g.key] ?? [];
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
                            {/* Phase 37 §3b: single-line 28px rows — chip · name · ×-on-hover.
                                Phase 59b: the per-row selection checkbox was removed (no consumer). */}
                            {shown.map((m: any, i: number) => (
                              <div key={i} title={m.email || undefined} className="group flex h-7 items-center gap-2.5 rounded-md px-2 transition-colors hover:bg-slate-50">
                                <span className={chip}>
                                  {initialsOf(m.name, m.email)}
                                </span>
                                <span className="min-w-0 flex-1 text-[13px] font-medium text-slate-800 truncate">{m.name || m.email}</span>
                                {canEdit && (
                                  <button
                                    type="button"
                                    onClick={(e) => { e.preventDefault(); e.stopPropagation(); handleRemovePersonnel(g.key, m.email); }}
                                    className="flex-shrink-0 p-1 rounded text-slate-300 hover:text-slate-600 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 transition-opacity"
                                    title="Remove"
                                  >
                                    <X className="w-3 h-3" />
                                  </button>
                                )}
                              </div>
                            ))}
                          </div>
                        </div>
                      );
                    })}
                    {/* Legacy recruiter assignments */}
                    {!hasPersonnel && hasLegacy && (
                      <div>
                        <div className="flex items-center gap-1.5 mb-1">
                          <span className="text-[10px] font-semibold uppercase tracking-[0.05em] text-slate-400">Recruiters</span>
                          <span className="text-[10px] font-medium tabular-nums text-slate-400">{(candidate?.assignments ?? []).length}</span>
                        </div>
                        <div className="space-y-0.5">
                          {(candidate?.assignments ?? []).slice(0, capped ? ROW_CAP : Infinity).map((a: any) => (
                            <div key={a?.id} title={a?.recruiter?.email || undefined} className="group flex h-7 items-center gap-2.5 rounded-md px-2 transition-colors hover:bg-slate-50">
                              <span className={chip}>
                                {initialsOf(a?.recruiter?.name, a?.recruiter?.email)}
                              </span>
                              <span className="min-w-0 flex-1 text-[13px] font-medium text-slate-800 truncate">{a?.recruiter?.name ?? a?.recruiter?.email ?? 'Unknown'}</span>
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
                    {/* Phase 59: the footer Notify… (N) control was removed.
                        Phase 59b: the Select all / Deselect all footer was removed (no consumer). */}
                  </div>
                );
              })()}
            </div>
            </div>
            {/* Phase 12 §2: security-only Notes panel — admin/security (edit
                access) only; never rendered for view-level users and never on
                /view. Server enforces the same gate on the note endpoints. */}
            {canEdit && (
              <div className="order-5 min-w-0">
              <CandidateNotesPanel
                candidateId={candidate.id}
                currentUserId={(() => { const v = parseInt((session?.user as any)?.id ?? '', 10); return Number.isFinite(v) ? v : null; })()}
                refined={empVisual}
              />
              </div>
            )}
            {/* Phase 5B: Email History card retired — lifecycle sends now surface
                as Conversation timeline events + per-message receipts; the admin
                Email Health panel remains the global delivery audit surface. */}
            {/* Phase 37 §1: Security Documents (with Timed Actions) — rail,
                order-6. Phase 25D: hidden on employee records. For read-only
                candidates the timed panel stays inside the chips card (main). */}
            {canEdit && candidate?.personType !== 'employee' && (
              <div className="order-6 min-w-0">
                {securityDocsCard}
              </div>
            )}
            {/* Phase 73 §A1: employee records get the compact Security Documents
                block (two plain dates) in the same slot. 25D stands for everything
                else — no timers, no timed-action list, no status chip. */}
            {canEdit && candidate?.personType === 'employee' && (
              <div className="order-6 min-w-0">
                {employeeSecurityDocsBlock}
              </div>
            )}
          </div>
        </div>
      </div>
      {/* Delete confirmation modal (soft delete) */}
      {showDeleteConfirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center">
          <div className="absolute inset-0 bg-slate-900/45" onClick={() => !deleting && setShowDeleteConfirm(false)} />
          <div className="relative rounded-lg border border-slate-200 bg-white shadow-xl p-6 w-full max-w-md mx-3 max-h-[85vh] overflow-y-auto">
            <div className="mb-4">
              <h3 className="text-[14px] font-semibold text-slate-900">Delete record</h3>
              <p className="text-xs text-slate-500">{candidate?.firstName} {candidate?.lastName}</p>
            </div>
            <p className="text-sm text-slate-600 mb-4">This hides the record and all its activity. Admins can restore for 90 days.</p>
            <label className="block text-[11px] font-medium text-slate-500 mb-1.5">
              Type the candidate&apos;s last name (<span className="font-semibold">{candidate?.lastName}</span>) to confirm:
            </label>
            <input
              type="text"
              value={deleteConfirmText}
              onChange={(e) => setDeleteConfirmText(e.target.value)}
              placeholder={candidate?.lastName || ''}
              className="w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-[13px] text-slate-800 placeholder:text-slate-400 mb-5 focus:outline-none focus:ring-2 focus:ring-red-500/30 focus:border-red-400"
              autoFocus
            />
            <div className="flex items-center gap-3">
              <button
                disabled={deleting || deleteConfirmText.trim().toLowerCase() !== (candidate?.lastName || '').trim().toLowerCase()}
                onClick={handleDeleteCandidate}
                className="flex-1 inline-flex items-center justify-center rounded-md bg-red-600 px-3 py-2 text-[12.5px] font-semibold text-white hover:bg-red-700 transition-colors disabled:opacity-40"
              >
                {deleting ? 'Deleting...' : 'Delete record'}
              </button>
              <button
                disabled={deleting}
                onClick={() => setShowDeleteConfirm(false)}
                className="flex-1 inline-flex items-center justify-center rounded-md border border-slate-300 bg-white px-3 py-2 text-[12.5px] font-medium text-slate-700 hover:border-slate-400 hover:bg-slate-50 transition-colors disabled:opacity-50"
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Mark as Complete confirmation modal */}
      {showClearedConfirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center">
          <div className="absolute inset-0 bg-slate-900/45" onClick={() => !clearingCandidate && setShowClearedConfirm(false)} />
          <div className="relative rounded-lg border border-slate-200 bg-white shadow-xl p-6 w-full max-w-md mx-3 max-h-[85vh] overflow-y-auto">
            <div className="mb-4">
              <h3 className="text-[14px] font-semibold text-slate-900">Mark as Complete</h3>
              <p className="text-xs text-slate-500">
                {candidate?.firstName} {candidate?.lastName}
              </p>
            </div>
            {(() => {
              const incMilestones = notifItems.filter(m => m.active && !m.date).length;
              return (
                <div className="mb-6">
                  {incMilestones > 0 && (
                    <p className="text-sm text-amber-700 font-medium mb-2">
                      {incMilestones} milestone{incMilestones === 1 ? '' : 's'} {incMilestones === 1 ? 'is' : 'are'} incomplete — mark cleared anyway?
                    </p>
                  )}
                  <p className="text-sm text-slate-600">
                    Would you like to notify all assigned personnel that this candidate has been completed?
                  </p>
                  {canEditIntake && (
                    <div className="mt-4">
                      <label htmlFor="cleared-date-input" className="block text-xs font-medium text-slate-600 mb-1">
                        Cleared date
                      </label>
                      <input
                        id="cleared-date-input"
                        type="date"
                        value={clearedDateInput}
                        max={localTodayIso()}
                        disabled={clearingCandidate}
                        onChange={(e) => setClearedDateInput(e.target.value)}
                        className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-900 focus:border-slate-400 focus:outline-none disabled:opacity-50"
                      />
                      <p className="mt-1 text-[11px] text-slate-500">Defaults to today. Future dates are rejected.</p>
                    </div>
                  )}
                </div>
              );
            })()}
            <div className="flex items-center gap-3">
              <button
                disabled={clearingCandidate}
                onClick={() => doMarkCleared(true)}
                className="flex-1 inline-flex items-center justify-center rounded-md bg-green-600 px-3 py-2 text-[12.5px] font-semibold text-white hover:bg-green-700 transition-colors disabled:opacity-50"
              >
                {clearingCandidate ? 'Processing...' : 'Yes, Notify Personnel'}
              </button>
              <button
                disabled={clearingCandidate}
                onClick={() => doMarkCleared(false)}
                className="flex-1 inline-flex items-center justify-center rounded-md border border-slate-300 bg-white px-3 py-2 text-[12.5px] font-medium text-slate-700 hover:border-slate-400 hover:bg-slate-50 transition-colors disabled:opacity-50"
              >
                {clearingCandidate ? 'Processing...' : 'No, Just Complete'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Phase 22B B.1: person-type confirm dialog — both directions. Nothing
          is written until confirmed; the copy states that no notifications are
          sent (server suppresses all conversion notifications). */}
      {typeConfirm && (() => {
        const toEmployee = typeConfirm === 'employee';
        const fullName = `${candidate?.firstName ?? ''} ${candidate?.lastName ?? ''}`.trim();
        return (
          <div className="fixed inset-0 z-50 flex items-center justify-center">
            <div className="absolute inset-0 bg-slate-900/45" onClick={() => !changingType && setTypeConfirm(null)} />
            <div
              role="dialog"
              aria-modal="true"
              aria-labelledby="type-confirm-title"
              className="relative rounded-lg border border-slate-200 bg-white shadow-xl p-6 w-full max-w-md mx-3 max-h-[85vh] overflow-y-auto"
              onKeyDown={(e) => {
                // Focus trap: cycle Tab between the dialog's buttons.
                if (e.key !== 'Tab') return;
                const nodes = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('button:not([disabled])'));
                if (nodes.length === 0) return;
                const first = nodes[0];
                const last = nodes[nodes.length - 1];
                const active = document.activeElement as HTMLElement | null;
                if (e.shiftKey && (active === first || !e.currentTarget.contains(active))) {
                  e.preventDefault(); last.focus();
                } else if (!e.shiftKey && (active === last || !e.currentTarget.contains(active))) {
                  e.preventDefault(); first.focus();
                }
              }}
            >
              <div className="mb-4">
                <h3 id="type-confirm-title" className="text-[14px] font-semibold text-slate-900">
                  {toEmployee ? 'Move to Employees' : 'Move to Candidates'}
                </h3>
                <p className="text-xs text-slate-500">{fullName}</p>
              </div>
              <p className="text-sm text-slate-600 mb-6">
                {toEmployee
                  ? `${fullName} will move out of the candidate pipeline and appear under Employees. Recruiters will no longer see this record. No notifications are sent.`
                  : `${fullName} will move back into the candidate pipeline and appear under All Candidates. No notifications are sent.`}
              </p>
              <div className="flex items-center gap-3">
                <button
                  autoFocus
                  disabled={changingType}
                  onClick={() => setTypeConfirm(null)}
                  className="flex-1 inline-flex items-center justify-center rounded-md border border-slate-300 bg-white px-3 py-2 text-[12.5px] font-medium text-slate-700 hover:border-slate-400 hover:bg-slate-50 transition-colors disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  disabled={changingType}
                  onClick={() => doChangeType(typeConfirm)}
                  className="flex-1 inline-flex items-center justify-center rounded-md bg-[#1E2A45] px-3 py-2 text-[12.5px] font-semibold text-white hover:bg-[#16223D] transition-colors disabled:opacity-50"
                >
                  {changingType ? 'Moving...' : toEmployee ? 'Move to Employees' : 'Move to Candidates'}
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Phase 14 (Fix B/C): generalized send-confirmation modal — the single
          confirm surface for tile Quick Send, personnel-box Send update and the
          mark-cleared notify path. Shows exact update text(s), full recipient
          list and counts before anything is emailed. */}
      {sendModalOpen && (() => {
        const people = getAllPeople();
        const selectedCount = people.filter(p => quickSendRecipients[p.email]).length;
        const allSelected = people.length > 0 && selectedCount === people.length;
        // Selectable updates: every dated milestone, plus any label already in
        // the selection (e.g. an undated tile the user clicked Send on — it
        // will be dated today on confirm).
        // Phase 20 Fix 2: timed milestones are in-app only (decision A) — never
        // offered as content in the send-update modal.
        const labelSet = new Set(notifItems.filter(m => m.date && !m.timed).map(m => m.label));
        Object.keys(sendSelectedLabels).forEach(l => labelSet.add(l));
        const selectableLabels = Array.from(labelSet).map(label => ({
          label,
          date: notifItems.find(m => m.label === label)?.date || '',
        }));
        const selectedLabelCount = selectableLabels.filter(s => !!sendSelectedLabels[s.label]).length;
        // Explicit choice required when there is something to choose from.
        const needsLabelSelection = !sendFixedMessage && selectableLabels.length > 0 && selectedLabelCount === 0;
        // Phase 58 §2: resend guard — every selected label already dated.
        const modalSelected = sendFixedMessage ? [sendFixedMessage] : Object.keys(sendSelectedLabels).filter(l => sendSelectedLabels[l]);
        const { isResend: modalIsResend, dated: modalDated } = resendInfo(modalSelected);
        const verb = modalIsResend ? 'Resend' : 'Send';
        const roleOf = (email: string): string => {
          const p = candidate?.personnel as any;
          if (((p?.managers as any[]) ?? []).some((m: any) => m.email === email)) return 'Manager';
          if (((p?.security as any[]) ?? []).some((m: any) => m.email === email)) return 'Security';
          return 'Recruiter';
        };
        return (
          <div className="fixed inset-0 z-50 flex items-center justify-center">
            <div className="absolute inset-0 bg-slate-900/45" onClick={() => !quickSending && closeQuickSend()} />
            <div className="relative rounded-lg border border-slate-200 bg-white shadow-xl w-full max-w-md mx-3 flex flex-col max-h-[85vh]">
              <div className="px-5 py-3.5 border-b border-slate-100">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <h3 className="text-[14px] font-semibold text-slate-900 leading-tight">{verb} update to...</h3>
                    <p className="text-[11px] text-slate-500">{candidate?.firstName} {candidate?.lastName}</p>
                  </div>
                  <button type="button" onClick={() => !quickSending && closeQuickSend()} className="p-1 rounded text-slate-300 hover:text-slate-600 flex-shrink-0">
                    <X className="w-4 h-4" />
                  </button>
                </div>
                {sendFixedMessage ? (
                  <div className="mt-3 px-3 py-2 rounded-md border border-slate-200">
                    <p className="text-[10px] font-semibold uppercase tracking-[0.05em] text-slate-400 mb-0.5">Update</p>
                    <p className="text-[13px] text-slate-800 leading-snug">{displayMilestoneLabel(sendFixedMessage)}</p>
                  </div>
                ) : (
                  <div className="mt-3 px-3 py-2 rounded-md border border-slate-200">
                    <p className="text-[10px] font-semibold uppercase tracking-[0.05em] text-slate-400 mb-1.5">
                      {selectableLabels.length > 0 ? `Updates to include (${selectedLabelCount} of ${selectableLabels.length} selected)` : 'Updates to include'}
                    </p>
                    {selectableLabels.length === 0 ? (
                      <p className="text-[12px] text-amber-700 leading-snug">No dated updates yet — the email will say there are no new updates.</p>
                    ) : (
                      <div className="space-y-1 max-h-36 overflow-y-auto">
                        {selectableLabels.map(({ label, date }) => {
                          const checked = !!sendSelectedLabels[label];
                          return (
                            <button
                              key={label}
                              type="button"
                              onClick={() => setSendSelectedLabels(prev => ({ ...prev, [label]: !prev[label] }))}
                              className={`w-full flex items-center gap-2 px-2 py-1.5 rounded-md text-left transition-colors ${checked ? 'bg-[#1E2A45]/[0.06]' : 'hover:bg-slate-50'}`}
                            >
                              <span className={`w-[16px] h-[16px] min-w-[16px] rounded border flex items-center justify-center transition-colors ${checked ? 'bg-[#1E2A45] border-[#1E2A45]' : 'border-slate-300 bg-white'}`}>
                                {checked && <CheckCircle className="w-2.5 h-2.5 text-white" />}
                              </span>
                              <span className="flex-1 min-w-0 text-[12px] text-slate-700 leading-snug">{displayMilestoneLabel(label)}</span>
                              <span className="text-[10px] text-slate-400 flex-shrink-0">{date || 'will be dated today'}</span>
                            </button>
                          );
                        })}
                      </div>
                    )}
                    {needsLabelSelection && (
                      <p className="mt-1.5 text-[11px] text-amber-700">Select at least one update to send.</p>
                    )}
                    {/* Phase 58 §2: resend guard — names each already-recorded label and
                        its date so the sender knows what they are re-sending. */}
                    {modalIsResend && modalDated.length > 0 && (
                      <div className="mt-2 rounded-md border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-[11px] text-amber-800 leading-snug" data-testid="resend-guard">
                        {modalDated.map(({ label, date }) => (
                          <p key={label}>
                            <span className="font-medium">{displayMilestoneLabel(label)}</span> — This was recorded on {date}.
                          </p>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>

              <div className="px-5 py-3 overflow-y-auto flex-1">
                <div className="flex items-center justify-between mb-2">
                  <p className="text-[10px] font-semibold uppercase tracking-[0.05em] text-slate-400">Assigned Personnel</p>
                  {people.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        if (allSelected) { setQuickSendRecipients({}); }
                        else { const all: Record<string, boolean> = {}; people.forEach(p => { all[p.email] = true; }); setQuickSendRecipients(all); }
                      }}
                      className="rounded-md px-2 py-1 text-[11px] font-medium text-slate-500 hover:bg-slate-100 hover:text-slate-700 transition-colors"
                    >
                      {allSelected ? 'Deselect all' : 'Select all'}
                    </button>
                  )}
                </div>
                {people.length === 0 ? (
                  <p className="text-xs text-slate-400 italic py-4 text-center">No assigned personnel. Add personnel below to send updates.</p>
                ) : (
                  <div className="space-y-1">
                    {people.map((p) => {
                      const checked = !!quickSendRecipients[p.email];
                      return (
                        <button
                          key={p.email}
                          type="button"
                          onClick={() => toggleQuickRecipient(p.email)}
                          className={`w-full flex items-center gap-2.5 px-2.5 py-2 rounded-md text-left transition-colors ${checked ? 'bg-[#1E2A45]/[0.06]' : 'hover:bg-slate-50'}`}
                        >
                          <span className={`w-[18px] h-[18px] min-w-[18px] rounded border flex items-center justify-center transition-colors ${checked ? 'bg-[#1E2A45] border-[#1E2A45]' : 'border-slate-300 bg-white'}`}>
                            {checked && <CheckCircle className="w-3 h-3 text-white" />}
                          </span>
                          <div className="flex-1 min-w-0">
                            <p className="text-[13px] text-slate-800 font-medium leading-tight truncate">{p.name || p.email}</p>
                            <p className="text-[10px] text-slate-400 leading-tight truncate">{p.email}</p>
                          </div>
                          <span className="text-[10px] text-slate-400 flex-shrink-0">{roleOf(p.email)}</span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              <div className="px-5 py-3 border-t border-slate-100 flex items-center gap-2">
                <button
                  type="button"
                  disabled={quickSending}
                  onClick={closeQuickSend}
                  className="inline-flex items-center rounded-md border border-slate-300 bg-white px-3 py-2 text-[12.5px] font-medium text-slate-700 hover:border-slate-400 hover:bg-slate-50 transition-colors disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={quickSending || selectedCount === 0 || needsLabelSelection}
                  onClick={submitQuickSend}
                  className="flex-1 flex items-center justify-center gap-2 rounded-md bg-[#1E2A45] px-3 py-2 text-[12.5px] font-semibold text-white hover:bg-[#16223D] transition-colors disabled:opacity-50"
                >
                  <Send className="w-3.5 h-3.5" />
                  {quickSending ? (modalIsResend ? 'Resending...' : 'Sending...') : allSelected ? `${verb} to All Assigned Personnel` : `${verb} to ${selectedCount} ${selectedCount === 1 ? 'person' : 'people'}`}
                </button>
              </div>
            </div>
          </div>
        );
      })()}
    </AppLayout>
  );
}