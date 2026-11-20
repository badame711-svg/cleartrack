'use client';
// components/conversation-thread.tsx — Phase 9 Activity log.
//
// IMPORTANT (audit trail): entries are IMMUTABLE by design. There is no edit
// or delete affordance anywhere in this component, and none should ever be
// added — the activity log doubles as an audit record of who did what, when.
//
// Phase 9 (display layer only — API contract, Message model, push event keys,
// notification kinds and audit action names are all unchanged):
//   • The feed still comes from GET /api/candidates/[id]/messages — a
//     SERVER-merged timeline of staff updates + derived lifecycle events.
//   • Rendered as a reverse-chronological LEDGER (newest first): one row per
//     entry — leading type icon · actor (medium weight) · action phrase ·
//     detail, with a right-aligned muted timestamp and an optional second
//     muted line for metadata (delivery receipts, attribution).
//   • No chat affordances: no bubbles, no left/right alignment, no avatars,
//     no tails. Staff updates (human-authored) are set off with an accent
//     left bar + tinted background; everything else shares one accent ramp
//     and is distinguished by icon only.
//   • Portal-era historical entries render as recorded, read-only, with a
//     muted "Archived — portal retired" note. No code path emits new rows of
//     those kinds (portal/intake routes were removed in the Phase 7 descope).
//   • Composer sits ABOVE the feed (log is scanned top-down) and renders only
//     for admin/security (canCompose); the API enforces the same rule (403).

import React, { useEffect, useMemo, useRef, useState, useCallback } from 'react';
import {
  Send, RefreshCw, History, UserPlus, Link2, FileCheck2,
  CheckCircle2, Archive, ArchiveRestore, Clock, Mail,
  ShieldCheck, Download, BadgeCheck, ListChecks, PenLine, XCircle, Camera,
  GraduationCap, Megaphone, Trash2,
} from 'lucide-react';
import { formatDate, formatTime, formatDateTime } from '@/lib/format';

const GROUP_TOKENS = ['managers', 'recruiters', 'security'] as const;
const MAX_LEN = 4000;
const COUNTER_AT = 3500;

// Per-kind icons — entry types are distinguished by icon only; a single
// navy/gray accent ramp, no rainbow.
const EVENT_ICONS: Record<string, React.ComponentType<any>> = {
  created: UserPlus,
  intake_sent: Link2,
  intake_regenerated: Link2,
  intake_received: FileCheck2,
  cleared: CheckCircle2,
  archived: Archive,
  restored: ArchiveRestore,
  overdue_reminder: Clock,
  update_sent: Mail,
  portal_verified: ShieldCheck,
  portal_download: Download,
  requirement_approved: BadgeCheck,
  requirements_complete: ListChecks,
  portal_signed: PenLine,
  requirement_rejected: XCircle,
  portal_ink_submitted: Camera,
  training_completed: GraduationCap,
  timer_started: Clock,
  timer_completed: CheckCircle2,
  // Phase 25C: employee action marked — shield-check, matching the Employee
  // Actions card iconography.
  milestone_marked: ShieldCheck,
  // Phase 39 §4: removal of a tracked action — one row per removal, with the
  // cycle consequence (if any) folded into the same row's detail.
  milestone_removed: Trash2,
};

// Phase 20 Fix 2: per-kind icon color overrides. Default stays gray; the
// timer "action complete" event gets a small green check (COMMAND request).
const EVENT_ICON_CLS: Record<string, string> = {
  timer_completed: 'text-green-600',
};

// Historical portal-era entry kinds. These render as recorded (read-only)
// with a muted archived note; no active code path emits new rows of these
// kinds since the Phase 7 portal teardown.
const PORTAL_ERA_KINDS = new Set([
  'intake_sent', 'intake_regenerated', 'intake_received',
  'portal_verified', 'portal_download', 'portal_signed', 'portal_ink_submitted',
  'training_completed', 'requirement_approved', 'requirement_rejected',
  'requirement_countersigned', 'requirements_complete',
]);

export type Mentionable = { userId: number; name: string; email: string; role: string };

type PendingMsg = {
  tempId: string;
  body: string;
  mentions: number[];
  status: 'sending' | 'failed';
};

function timeLabel(iso: string): string {
  try { return formatTime(iso); } catch { return ''; }
}

function dayKey(iso: string): string {
  const d = new Date(iso);
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

function dayLabel(iso: string): string {
  const d = new Date(iso);
  const now = new Date();
  if (dayKey(iso) === dayKey(now.toISOString())) return 'Today';
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (dayKey(iso) === `${yesterday.getFullYear()}-${yesterday.getMonth()}-${yesterday.getDate()}`) return 'Yesterday';
  return formatDate(d);
}

function itemTs(item: any): string {
  return item.type === 'event' ? item.at : item.createdAt;
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Render an update body with @mention tokens visually highlighted.
function MessageBody({ body, mentionTokens }: { body: string; mentionTokens: string[] }) {
  const parts = useMemo(() => {
    if (mentionTokens.length === 0) return [{ text: body, mention: false }];
    const pattern = new RegExp(`(${mentionTokens.map((t) => escapeRegex('@' + t)).join('|')})`, 'g');
    return body.split(pattern).filter((p) => p !== '').map((p) => ({
      text: p,
      mention: p.startsWith('@') && mentionTokens.includes(p.slice(1)),
    }));
  }, [body, mentionTokens]);
  return (
    <p className="text-[12.5px] text-slate-600 whitespace-pre-wrap break-words mt-0.5">
      {parts.map((p, i) =>
        p.mention ? (
          <span key={i} className="text-[#2563EB] font-medium bg-blue-50 rounded px-0.5">{p.text}</span>
        ) : (
          <React.Fragment key={i}>{p.text}</React.Fragment>
        )
      )}
    </p>
  );
}

// Second-line delivery metadata under a staff update: 12px muted
// "✓ Emailed to N" (tooltip: recipient names + sent time). Failed sends
// render amber; admins get a link to the Email Health panel.
function ReceiptLine({ receipt, isAdmin }: { receipt: any; isAdmin: boolean }) {
  if (!receipt) return null;
  const sentTo: any[] = Array.isArray(receipt.sentTo) ? receipt.sentTo : [];
  const failed: any[] = Array.isArray(receipt.failed) ? receipt.failed : [];
  if (sentTo.length === 0 && failed.length === 0) return null;
  const tooltip = [
    sentTo.length > 0 ? `Emailed to ${sentTo.map((r) => r.name).join(', ')}${receipt.sentAt ? ` · ${formatDateTime(receipt.sentAt)}` : ''}` : '',
    failed.length > 0 ? `Failed: ${failed.map((r) => r.name).join(', ')}` : '',
  ].filter(Boolean).join(' — ');
  return (
    <div className="mt-1 flex items-center gap-2 text-[10.5px] leading-none text-slate-400" title={tooltip}>
      {sentTo.length > 0 && <span>✓ Emailed to {sentTo.length}</span>}
      {failed.length > 0 && (
        isAdmin ? (
          <a href="/admin" className="text-amber-600 font-medium hover:underline" title="Open Email Health">
            {failed.length} failed
          </a>
        ) : (
          <span className="text-amber-600 font-medium">{failed.length} failed</span>
        )
      )}
    </div>
  );
}

export default function ConversationThread({
  candidateId,
  mentionables,
  unreadCount,
  currentUserEmail,
  isAdmin,
  messageCount,
  onRefresh,
  canCompose,
  onFeedCount,
  refreshKey,
}: {
  candidateId: number;
  mentionables: Mentionable[];
  unreadCount: number;
  currentUserEmail: string;
  isAdmin: boolean;
  messageCount: number;
  onRefresh: () => void;
  // Phase 7 Stage 1: one-way messaging — only admin/security see the composer.
  canCompose: boolean;
  // Phase 9: reports the total ENTRY count (updates + events) so the parent
  // heading chip can show it. Optional; display-layer only.
  onFeedCount?: (n: number) => void;
  // Phase 56 §3: parent-driven refetch signal. Recorded actions write audit
  // rows (not messages), so messageCount never moves for them; the parent
  // bumps this after any save/refetch and the feed reloads. Optional.
  refreshKey?: number;
}) {
  const [text, setText] = useState('');
  const [pending, setPending] = useState<PendingMsg[]>([]);
  const [feed, setFeed] = useState<any[] | null>(null);
  const [mentionQuery, setMentionQuery] = useState<string | null>(null);
  const [mentionIndex, setMentionIndex] = useState(0);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const loadedOnceRef = useRef(false);

  const emailLower = (currentUserEmail || '').toLowerCase();

  // —— Server-merged feed (API unchanged) ——
  const onFeedCountRef = useRef(onFeedCount);
  onFeedCountRef.current = onFeedCount;
  const loadFeed = useCallback(async () => {
    try {
      const res = await fetch(`/api/candidates/${candidateId}/messages`);
      if (!res.ok) return;
      const data = await res.json();
      if (Array.isArray(data?.feed)) {
        setFeed(data.feed);
        onFeedCountRef.current?.(data.feed.length);
      }
    } catch { /* keep previous feed */ }
  }, [candidateId]);

  useEffect(() => { loadFeed(); }, [loadFeed]);
  // Refetch when the parent's message count changes (e.g. after a refresh).
  useEffect(() => { if (loadedOnceRef.current) loadFeed(); }, [messageCount, loadFeed]);
  // Phase 56 §3: refetch when the parent signals a recorded action / refetch.
  useEffect(() => { if (loadedOnceRef.current) loadFeed(); }, [refreshKey, loadFeed]);

  const messagesOnly = useMemo(
    () => (feed || []).filter((i: any) => i.type === 'message'),
    [feed]
  );

  // —— "New since your last visit" divider: capture the first-unread update
  // id ONCE per page open. Events are excluded — the divider anchors on
  // staff updates only. Read-tracking API unchanged.
  const firstUnreadIdRef = useRef<number | null | undefined>(undefined);
  if (firstUnreadIdRef.current === undefined && feed !== null) {
    if (unreadCount > 0) {
      const others = messagesOnly.filter((m: any) => (m.senderEmail || '').toLowerCase() !== emailLower);
      const firstUnread = others.slice(-unreadCount)[0];
      firstUnreadIdRef.current = firstUnread?.id ?? null;
    } else {
      firstUnreadIdRef.current = null;
    }
  }
  const firstUnreadId = firstUnreadIdRef.current ?? null;

  // Mark read on open. Newest entries render first, so the log stays scrolled
  // to the top — no auto-scroll needed.
  const readMarkedRef = useRef(false);
  useEffect(() => {
    if (feed === null) return;
    if (!loadedOnceRef.current) {
      loadedOnceRef.current = true;
      if (!readMarkedRef.current) {
        readMarkedRef.current = true;
        fetch(`/api/candidates/${candidateId}/messages/read`, { method: 'POST' }).catch(() => {});
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [feed, candidateId]);

  // —— Mention machinery (@mention = notification targeting; unchanged) ——
  const mentionOptions = useMemo(() => {
    const groups = GROUP_TOKENS.map((g) => ({ kind: 'group' as const, token: g, label: `@${g}`, role: g === 'managers' ? 'manager' : g === 'recruiters' ? 'recruiter' : 'security' }));
    const people = (mentionables || []).map((p) => ({ kind: 'person' as const, token: p.name, label: `@${p.name}`, role: p.role, userId: p.userId, email: p.email }));
    return [...groups, ...people];
  }, [mentionables]);

  const filteredMentions = useMemo(() => {
    if (mentionQuery === null) return [];
    const q = mentionQuery.toLowerCase();
    return mentionOptions.filter((o) => o.token.toLowerCase().includes(q)).slice(0, 8);
  }, [mentionQuery, mentionOptions]);

  const allTokens = useMemo(
    () => [...GROUP_TOKENS as readonly string[], ...(mentionables || []).map((p) => p.name).filter(Boolean)],
    [mentionables]
  );

  const resolveMentions = useCallback((body: string): number[] => {
    const ids = new Set<number>();
    for (const p of mentionables || []) {
      if (p.name && body.includes(`@${p.name}`)) ids.add(p.userId);
    }
    const byRole = (role: string) => (mentionables || []).filter((p) => p.role === role).map((p) => p.userId);
    if (body.includes('@managers')) byRole('manager').forEach((id) => ids.add(id));
    if (body.includes('@recruiters')) byRole('recruiter').forEach((id) => ids.add(id));
    if (body.includes('@security')) byRole('security').forEach((id) => ids.add(id));
    return Array.from(ids);
  }, [mentionables]);

  const updateMentionState = (value: string, caret: number) => {
    const upToCaret = value.slice(0, caret);
    const match = upToCaret.match(/@([\w .-]{0,30})$/);
    if (match && (match.index === 0 || /[\s(]/.test(upToCaret[match.index! - 1] || ''))) {
      setMentionQuery(match[1]);
      setMentionIndex(0);
    } else {
      setMentionQuery(null);
    }
  };

  const insertMention = (option: (typeof mentionOptions)[number]) => {
    const ta = textareaRef.current;
    const caret = ta ? ta.selectionStart : text.length;
    const upToCaret = text.slice(0, caret);
    const match = upToCaret.match(/@([\w .-]{0,30})$/);
    if (!match) return;
    const before = text.slice(0, match.index!);
    const after = text.slice(caret);
    const inserted = `@${option.token} `;
    const next = before + inserted + after;
    setText(next);
    setMentionQuery(null);
    requestAnimationFrame(() => {
      if (ta) {
        ta.focus();
        const pos = (before + inserted).length;
        ta.setSelectionRange(pos, pos);
      }
    });
  };

  // —— Optimistic post with retry. The body is sent exactly as typed —
  // message.trim() server-side; no suffix or portal-era decoration is ever
  // appended anywhere on this path. ——
  const doSend = useCallback(async (body: string, mentions: number[], tempId: string) => {
    try {
      const res = await fetch(`/api/candidates/${candidateId}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: body, mentions }),
      });
      if (!res.ok) throw new Error();
      setPending((prev) => prev.filter((p) => p.tempId !== tempId));
      await loadFeed();
      onRefresh();
    } catch {
      setPending((prev) => prev.map((p) => (p.tempId === tempId ? { ...p, status: 'failed' } : p)));
    }
  }, [candidateId, onRefresh, loadFeed]);

  const handleSend = () => {
    const body = text.trim();
    if (!body || body.length > MAX_LEN) return;
    const mentions = resolveMentions(body);
    const tempId = `tmp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    setPending((prev) => [...prev, { tempId, body, mentions, status: 'sending' }]);
    setText('');
    setMentionQuery(null);
    if (textareaRef.current) textareaRef.current.style.height = '34px';
    // Newest-first log: new posts appear at the top.
    requestAnimationFrame(() => {
      if (scrollRef.current) scrollRef.current.scrollTop = 0;
    });
    doSend(body, mentions, tempId);
  };

  const retrySend = (p: PendingMsg) => {
    setPending((prev) => prev.map((x) => (x.tempId === p.tempId ? { ...x, status: 'sending' } : x)));
    doSend(p.body, p.mentions, p.tempId);
  };

  const overCounter = text.length > COUNTER_AT;
  const overLimit = text.length > MAX_LEN;

  // —— Row renderers ————————————————————————————————————————————————

  // Staff update (human-authored): accent left bar + tinted background.
  // Leading icon · actor (medium) · action phrase; right-aligned muted time;
  // body below; optional second muted line for delivery metadata.
  const renderUpdateRow = (msg: any, pendingState?: PendingMsg) => (
    <div
      key={pendingState?.tempId ?? `msg-${msg.id}`}
      className={`flex items-start gap-2.5 py-1.5 pl-2.5 border-l-2 border-[#1E2A45] ${pendingState?.status === 'failed' ? 'opacity-70 ring-1 ring-red-300' : ''}`}
    >
      <Megaphone className="h-3.5 w-3.5 text-slate-400 mt-0.5 flex-shrink-0" />
      <div className="flex-1 min-w-0">
        <div className="flex items-baseline gap-1.5">
          <span className="text-[12.5px] font-medium text-slate-800 truncate">{msg.senderName}</span>
          <span className="text-[12.5px] text-slate-500 whitespace-nowrap">posted an update</span>
          {msg.channel === 'email' && (
            <span className="rounded border border-slate-200 bg-white px-1.5 py-px text-[10.5px] font-medium text-slate-500 whitespace-nowrap" title="Posted by replying to a notification email">
              via email
            </span>
          )}
          <span className="ml-auto pl-2 text-[10.5px] text-slate-400 tabular-nums whitespace-nowrap">
            {pendingState ? (pendingState.status === 'sending' ? 'Sending…' : '') : timeLabel(msg.createdAt)}
          </span>
        </div>
        <MessageBody body={msg.body} mentionTokens={allTokens} />
        {!pendingState && <ReceiptLine receipt={msg.receipt} isAdmin={isAdmin} />}
        {pendingState?.status === 'failed' && (
          <button onClick={() => retrySend(pendingState)} className="mt-1 flex items-center gap-1 text-[11px] font-medium text-red-600 hover:text-red-700">
            <RefreshCw className="w-3 h-3" /> Failed to post — Retry
          </button>
        )}
      </div>
    </div>
  );

  // Lifecycle/system event: one quiet row on the same accent ramp,
  // distinguished by icon. Historical phrases render exactly as recorded.
  // Portal-era kinds get a muted archived note on the second line.
  const renderEventRow = (ev: any) => {
    const Icon = EVENT_ICONS[ev.kind] || History;
    const actor = ev.bubble?.senderName || ev.actor || null;
    const archived = PORTAL_ERA_KINDS.has(ev.kind);
    return (
      <div key={ev.id} className="flex items-start gap-2.5 px-2.5 py-1.5">
        <Icon className={`h-3.5 w-3.5 mt-0.5 flex-shrink-0 ${EVENT_ICON_CLS[ev.kind] || 'text-slate-400'}`} />
        <div className="flex-1 min-w-0">
          <div className="flex items-baseline gap-1.5 text-[12.5px] leading-snug">
            {actor && <span className="font-medium text-slate-800 whitespace-nowrap">{actor}</span>}
            <span className="text-slate-600" title={ev.title || undefined}>
              {ev.phrase}
              {ev.detail ? <span className="text-slate-400"> {ev.detail}</span> : null}
            </span>
            <span className="ml-auto pl-2 text-[10.5px] text-slate-400 tabular-nums whitespace-nowrap">{timeLabel(ev.at)}</span>
          </div>
          {archived && (
            <p className="text-[10.5px] text-slate-400 italic mt-0.5">Archived — portal retired</p>
          )}
        </div>
      </div>
    );
  };

  // —— Build render list: newest first, with day separators and the
  // "New since your last visit" divider below the oldest unread update ——
  const items: React.ReactNode[] = [];

  // Pending (just-posted) rows render at the very top.
  for (const p of [...pending].reverse()) {
    items.push(renderUpdateRow({ body: p.body, senderName: 'You', senderRole: 'security', senderEmail: currentUserEmail, createdAt: new Date().toISOString() }, p));
  }

  const ordered = [...(feed || [])].reverse();
  let lastDay = '';
  for (const item of ordered) {
    const ts = itemTs(item);
    const dk = dayKey(ts);
    if (dk !== lastDay) {
      lastDay = dk;
      items.push(
        <div key={`day-${dk}`} className="flex items-center gap-3 py-1 my-1.5">
          <span className="text-[10px] font-semibold uppercase tracking-[0.05em] text-slate-400">{dayLabel(ts)}</span>
          <div className="flex-1 border-t border-slate-100" />
        </div>
      );
    }
    if (item.type === 'event') {
      items.push(renderEventRow(item));
      continue;
    }
    items.push(renderUpdateRow(item));
    // Newest-first: the divider sits BELOW the oldest unread update.
    if (firstUnreadId !== null && item.id === firstUnreadId) {
      items.push(
        <div key="new-divider" className="flex items-center gap-3 my-3">
          <div className="flex-1 h-px bg-[#2563EB]/40" />
          <span className="text-[10px] font-bold uppercase tracking-wider text-[#2563EB] whitespace-nowrap">New since your last visit</span>
          <div className="flex-1 h-px bg-[#2563EB]/40" />
        </div>
      );
    }
  }

  return (
    <div className="px-2.5 sm:px-4 pt-2 pb-1">
      {/* Composer — ABOVE the feed (the log is scanned top-down). Rendered
          ONLY for admin/security (canCompose); recruiters and managers get
          the read-only log. The API enforces the same rule server-side (403). */}
      {canCompose && (
      <div className="pb-3 mb-3 border-b border-slate-100">
        <p className="text-[10px] font-semibold uppercase tracking-[0.05em] text-slate-400 mb-1.5">Post an update</p>
        <div className="relative">
          {/* Mention autocomplete dropdown — opens BELOW the field now that the
              composer sits above the feed. */}
          {mentionQuery !== null && filteredMentions.length > 0 && (
            <div className="absolute top-full left-0 mt-1 w-72 max-h-56 overflow-y-auto bg-white border border-slate-200 rounded-md shadow-lg z-20 py-1">
              {filteredMentions.map((o, i) => (
                <button
                  key={`${o.kind}-${o.token}`}
                  onMouseDown={(e) => { e.preventDefault(); insertMention(o); }}
                  className={`w-full flex items-center gap-2 px-3 py-1.5 text-left text-[13px] hover:bg-slate-50 ${i === mentionIndex ? 'bg-slate-50' : ''}`}
                >
                  <span className="w-5 h-5 rounded-full flex items-center justify-center text-[9px] font-bold text-white flex-shrink-0 bg-[#1E2A45]">
                    {o.kind === 'group' ? '@' : o.token.slice(0, 2).toUpperCase()}
                  </span>
                  <span className="font-medium text-slate-800 truncate">{o.label}</span>
                  <span className="ml-auto text-[10px] text-slate-400 capitalize">{o.kind === 'group' ? 'group' : o.role}</span>
                </button>
              ))}
            </div>
          )}
          <div className="flex items-end gap-2">
            <textarea
              ref={textareaRef}
              value={text}
              onChange={(e) => {
                setText(e.target.value);
                updateMentionState(e.target.value, e.target.selectionStart ?? e.target.value.length);
              }}
              placeholder="Post an update — visible to assigned staff, sent by email"
              rows={1}
              maxLength={MAX_LEN + 200}
              className="flex-1 min-w-0 h-[34px] min-h-[34px] resize-none rounded border border-slate-300 bg-white px-2.5 py-[7px] text-[13px] text-slate-800 placeholder:text-slate-400 focus:border-[#1E2A45]/60 focus:outline-none focus:ring-2 focus:ring-[#1E2A45]/10"
              onKeyDown={(e) => {
                if (mentionQuery !== null && filteredMentions.length > 0) {
                  if (e.key === 'ArrowDown') { e.preventDefault(); setMentionIndex((i) => Math.min(i + 1, filteredMentions.length - 1)); return; }
                  if (e.key === 'ArrowUp') { e.preventDefault(); setMentionIndex((i) => Math.max(i - 1, 0)); return; }
                  if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); insertMention(filteredMentions[mentionIndex]); return; }
                  if (e.key === 'Escape') { setMentionQuery(null); return; }
                }
                if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); handleSend(); }
              }}
              onInput={(e) => {
                const t = e.target as HTMLTextAreaElement;
                t.style.height = '34px';
                t.style.height = Math.max(34, Math.min(t.scrollHeight, 140)) + 'px';
              }}
            />
            <button
              onClick={handleSend}
              disabled={!text.trim() || overLimit}
              className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-md bg-[#1E2A45] text-white transition-colors hover:bg-[#16223D] disabled:bg-slate-200 disabled:text-slate-400 disabled:cursor-not-allowed"
              title="Post update"
            >
              <Send className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
        <div className="flex items-center justify-between mt-1">
          <p className="text-[10.5px] leading-none text-slate-400">Enter to post · Shift+Enter for new line · @mention emails the named staff</p>
          {overCounter && (
            <p className={`text-[10.5px] font-medium ${overLimit ? 'text-red-600' : 'text-amber-600'}`}>
              {text.length.toLocaleString()} / {MAX_LEN.toLocaleString()}
            </p>
          )}
        </div>
      </div>
      )}

      {/* Activity log surface — newest first, internal scroll (≈470px / 60vh cap) */}
      <div className="mb-1">
        <div
          ref={scrollRef}
          className="overflow-y-auto py-1"
          style={{ maxHeight: 'min(470px, 60vh)' }}
        >
          {feed === null ? (
            <div className="py-8 text-center">
              <p className="text-[11px] text-slate-400 italic">Loading activity…</p>
            </div>
          ) : items.length === 0 ? (
            <div className="py-8 text-center">
              <History className="w-8 h-8 text-slate-200 mx-auto mb-2" />
              <p className="text-[11px] text-slate-400 italic">No activity yet.</p>
            </div>
          ) : items}
        </div>
      </div>
    </div>
  );
}
