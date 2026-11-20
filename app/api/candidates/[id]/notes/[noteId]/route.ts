// Phase 12: security-only candidate notes — edit (author only) + soft delete
// (author only). Same access gate as the list/create route: 'edit' candidate
// access required; recruiters/managers get 403, anonymous gets 401.
// Deletion is SOFT only (deletedAt) — never a hard delete.
// NO notifications of any kind (R-Z).

import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { requireUser, resolveCandidateId, requireCandidateAccess } from '@/lib/access';
import { forbidden } from '@/lib/auth-guard';
import { logAuditEvent, getRequestMeta } from '@/lib/audit-log';
import { sanitizeFreeText } from '@/lib/sanitize';

export const dynamic = 'force-dynamic';

const NOTE_MAX_LENGTH = 2000;

async function loadContext(user: any, params: { id: string; noteId: string }) {
  const candidateId = await resolveCandidateId(params.id);
  if (candidateId === null) {
    return { error: NextResponse.json({ error: 'Candidate not found' }, { status: 404 }) };
  }
  const access = await requireCandidateAccess(user, candidateId);
  if (access !== 'edit') return { error: forbidden() };

  const note = await prisma.candidateNote.findUnique({ where: { id: params.noteId } });
  if (!note || note.candidateId !== candidateId || note.deletedAt) {
    return { error: NextResponse.json({ error: 'Note not found' }, { status: 404 }) };
  }
  return { candidateId, note };
}

export async function PATCH(
  request: NextRequest,
  { params }: { params: { id: string; noteId: string } }
) {
  const { user, response } = await requireUser();
  if (!user) return response;

  const ctx = await loadContext(user, params);
  if ('error' in ctx) return ctx.error;
  const { candidateId, note } = ctx;

  // Author-only edit.
  if (note.authorId !== user.id) {
    return NextResponse.json({ error: 'Only the author may edit this note' }, { status: 403 });
  }

  let payload: any;
  try {
    payload = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid request body' }, { status: 400 });
  }

  const raw = typeof payload?.body === 'string' ? payload.body : '';
  const body = sanitizeFreeText(raw);
  if (!body) {
    return NextResponse.json({ error: 'Note text is required' }, { status: 400 });
  }
  if (body.length > NOTE_MAX_LENGTH) {
    return NextResponse.json(
      { error: `Note must be ${NOTE_MAX_LENGTH} characters or fewer` },
      { status: 400 }
    );
  }

  const updated = await prisma.candidateNote.update({
    where: { id: note.id },
    data: { body, editedAt: new Date() },
  });

  const meta = getRequestMeta(request);
  await logAuditEvent({
    userId: user.id,
    userEmail: user.email,
    userName: user.name,
    action: 'note_edited',
    details: `Note ${note.id} edited on candidate #${candidateId}. Original text: "${note.body}" — new text: "${body}"`,
    ...meta,
  });

  return NextResponse.json({
    note: {
      id: updated.id,
      authorId: updated.authorId,
      authorName: updated.authorName,
      authorEmail: updated.authorEmail,
      body: updated.body,
      editedAt: updated.editedAt,
      createdAt: updated.createdAt,
    },
  });
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: { id: string; noteId: string } }
) {
  const { user, response } = await requireUser();
  if (!user) return response;

  const ctx = await loadContext(user, params);
  if ('error' in ctx) return ctx.error;
  const { candidateId, note } = ctx;

  // Author-only soft delete.
  if (note.authorId !== user.id) {
    return NextResponse.json({ error: 'Only the author may delete this note' }, { status: 403 });
  }

  await prisma.candidateNote.update({
    where: { id: note.id },
    data: { deletedAt: new Date() },
  });

  const meta = getRequestMeta(request);
  await logAuditEvent({
    userId: user.id,
    userEmail: user.email,
    userName: user.name,
    action: 'note_deleted',
    details: `Note ${note.id} soft-deleted on candidate #${candidateId}. Text at deletion: "${note.body}"`,
    ...meta,
  });

  return NextResponse.json({ success: true });
}
