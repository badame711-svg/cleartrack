'use client';
// Phase 12: security-only Notes panel — rendered ONLY for edit-level users
// (admin/security) on the working candidate page, directly below Assigned
// Personnel. Data comes exclusively from /api/candidates/[id]/notes (edit-
// access gated server-side); notes are never part of the candidate payload.
// No notifications are sent for any note action (R-Z).
import React, { useEffect, useState, useCallback } from 'react';
import { Pencil, Trash2, X, Check } from 'lucide-react';
import { toast } from 'sonner';
import { formatDateTime } from '@/lib/format';

const NOTE_MAX_LENGTH = 2000;

type Note = {
  id: string;
  authorId: number | null;
  authorName: string;
  authorEmail: string;
  body: string;
  editedAt: string | null;
  createdAt: string;
};

export default function CandidateNotesPanel({
  candidateId,
  currentUserId,
  refined = false,
}: {
  candidateId: number | string;
  currentUserId: number | null;
  /** Visual identity pass (pilot): elevated card shell + composer that rests
      as a one-line input and expands on focus. Presentation only. */
  refined?: boolean;
}) {
  const [notes, setNotes] = useState<Note[]>([]);
  const [loading, setLoading] = useState(true);
  const [draft, setDraft] = useState('');
  const [composerOpen, setComposerOpen] = useState(false);
  const composerExpanded = composerOpen || draft.trim().length > 0;
  const [saving, setSaving] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState('');
  const [editSaving, setEditSaving] = useState(false);

  const fetchNotes = useCallback(async () => {
    try {
      const res = await fetch(`/api/candidates/${candidateId}/notes`);
      if (!res.ok) throw new Error('Request failed');
      const data = await res.json();
      setNotes(Array.isArray(data?.notes) ? data.notes : []);
    } catch {
      // Silent: panel is auxiliary; errors surface on user actions.
    } finally {
      setLoading(false);
    }
  }, [candidateId]);

  useEffect(() => { fetchNotes(); }, [fetchNotes]);

  const handleAdd = async () => {
    const body = draft.trim();
    if (!body || saving) return;
    setSaving(true);
    try {
      const res = await fetch(`/api/candidates/${candidateId}/notes`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ body }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        throw new Error(data?.error || 'Could not add note');
      }
      setDraft('');
      await fetchNotes();
    } catch (e: any) {
      toast.error(e?.message || 'Could not add note');
    } finally {
      setSaving(false);
    }
  };

  const handleSaveEdit = async (noteId: string) => {
    const body = editDraft.trim();
    if (!body || editSaving) return;
    setEditSaving(true);
    try {
      const res = await fetch(`/api/candidates/${candidateId}/notes/${noteId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ body }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        throw new Error(data?.error || 'Could not save note');
      }
      setEditingId(null);
      setEditDraft('');
      await fetchNotes();
    } catch (e: any) {
      toast.error(e?.message || 'Could not save note');
    } finally {
      setEditSaving(false);
    }
  };

  const handleDelete = async (noteId: string) => {
    if (!confirm('Delete this note? It will be hidden from the panel (audit trail keeps the text).')) return;
    try {
      const res = await fetch(`/api/candidates/${candidateId}/notes/${noteId}`, { method: 'DELETE' });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        throw new Error(data?.error || 'Could not delete note');
      }
      await fetchNotes();
    } catch (e: any) {
      toast.error(e?.message || 'Could not delete note');
    }
  };

  // Phase 37: external mt-4 removed — the rail spine owns inter-card spacing.
  return (
    <div className="rounded-md border border-slate-200 bg-white">
      <div className="flex items-center gap-2 border-b border-slate-100 px-4 py-2.5">
        <h3 className="font-heading text-[13.5px] font-semibold tracking-[-0.01em] text-slate-900">
          Notes
          {notes.length > 0 && (
            <span className="text-[11.5px] font-normal text-slate-400"> · {notes.length}</span>
          )}
        </h3>
      </div>

      <div className="px-4 py-3">
        {/* Composer: rests as a one-line input, expands on focus */}
        <div className="mb-3">
          <textarea
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            rows={composerExpanded ? 3 : 1}
            onFocus={() => setComposerOpen(true)}
            onBlur={() => { if (!draft.trim()) setComposerOpen(false); }}
            maxLength={NOTE_MAX_LENGTH}
            placeholder="Add a note…"
            className="w-full resize-none rounded border border-slate-300 bg-white px-2.5 py-1.5 text-[13px] text-slate-800 placeholder:text-slate-400 focus:border-[#1E2A45]/60 focus:outline-none focus:ring-2 focus:ring-[#1E2A45]/10 transition"
          />
          {composerExpanded && (
          <div className="mt-1.5 flex items-center justify-between">
            <span className="text-[11px] font-medium text-slate-500">{draft.length > 0 ? `${draft.length}/${NOTE_MAX_LENGTH}` : ''}</span>
            <button
              type="button"
              onClick={handleAdd}
              disabled={saving || !draft.trim()}
              className="inline-flex items-center gap-1.5 rounded-md bg-[#1E2A45] px-2.5 py-1 text-[11.5px] font-semibold text-white hover:bg-[#16223D] disabled:bg-slate-200 disabled:text-slate-400"
            >
              {saving ? 'Adding…' : 'Add note'}
            </button>
          </div>
          )}
        </div>

        {/* Saved notes: flat divided list, newest first */}
        {loading ? (
          <p className="text-[12.5px] text-slate-400">Loading…</p>
        ) : notes.length === 0 ? (
          <p className="text-[12.5px] text-slate-400">No notes yet.</p>
        ) : (
          <div className="max-h-[320px] divide-y divide-slate-100 overflow-y-auto pr-1">
            {notes.map((n) => {
              const isOwn = currentUserId !== null && n.authorId === currentUserId;
              const isEditing = editingId === n.id;
              const initials = (() => {
                const src = (n.authorName || n.authorEmail || '?').trim();
                const parts = src.split(/\s+/).filter(Boolean);
                return (parts.length >= 2 ? parts[0][0] + parts[parts.length - 1][0] : src.slice(0, 2)).toUpperCase();
              })();
              return (
                <div key={n.id} className="py-2.5">
                  <div className="flex items-center gap-2.5">
                    <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded bg-slate-100 text-[10px] font-semibold text-slate-600">
                      {initials}
                    </span>
                    <span className="truncate text-[12.5px] font-medium text-slate-800" title={n.authorEmail}>{n.authorName}</span>
                    <span className="ml-auto whitespace-nowrap text-[10.5px] text-slate-400">{formatDateTime(n.createdAt)}</span>
                  </div>
                  {isEditing ? (
                    <div className="mt-1.5 pl-8">
                      <textarea
                        value={editDraft}
                        onChange={(e) => setEditDraft(e.target.value)}
                        rows={3}
                        maxLength={NOTE_MAX_LENGTH}
                        className="w-full resize-none rounded border border-slate-300 bg-white px-2.5 py-1.5 text-[13px] text-slate-800 placeholder:text-slate-400 focus:border-[#1E2A45]/60 focus:outline-none focus:ring-2 focus:ring-[#1E2A45]/10 transition"
                      />
                      <div className="mt-1 flex items-center justify-end gap-1.5">
                        <button
                          type="button"
                          onClick={() => { setEditingId(null); setEditDraft(''); }}
                          className="rounded-md p-1.5 text-slate-300 transition-colors hover:bg-slate-100 hover:text-slate-600"
                          title="Cancel"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleSaveEdit(n.id)}
                          disabled={editSaving || !editDraft.trim()}
                          className="rounded-md p-1.5 text-slate-300 transition-colors hover:bg-green-50 hover:text-green-700 disabled:opacity-40"
                          title="Save"
                        >
                          <Check className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  ) : (
                    <>
                      <p className="mt-1 whitespace-pre-wrap break-words pl-8 text-[12.5px] text-slate-700">{n.body}</p>
                      {(n.editedAt || isOwn) && (
                      <div className="mt-1 flex items-center gap-1.5 pl-8">
                        {n.editedAt && (
                          <span className="text-[10.5px] italic text-slate-400">edited {formatDateTime(n.editedAt)}</span>
                        )}
                        {isOwn && (
                          <span className="ml-auto flex items-center gap-0.5">
                            <button
                              type="button"
                              onClick={() => { setEditingId(n.id); setEditDraft(n.body); }}
                              className="rounded-md p-1.5 text-slate-300 transition-colors hover:bg-slate-100 hover:text-slate-600"
                              title="Edit note"
                            >
                              <Pencil className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDelete(n.id)}
                              className="rounded-md p-1.5 text-slate-300 transition-colors hover:bg-red-50 hover:text-red-600"
                              title="Delete note"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </span>
                        )}
                      </div>
                      )}
                    </>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
