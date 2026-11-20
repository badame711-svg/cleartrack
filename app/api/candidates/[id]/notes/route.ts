// Phase 12: security-only candidate notes — list + create.
//
// Access model: requireUser (401 anon / 403 inactive) then
// requireCandidateAccess; ONLY 'edit' access (admin/security with
// manage_candidates) may read or write notes. Recruiters/managers hold at
// most 'view' and receive 403. Notes are NEVER part of the candidate
// payload — this is the only route that serves them.
//
// NO notifications of any kind (R-Z): no queue writes, no email, no push.

import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { requireUser, resolveCandidateId, requireCandidateAccess } from '@/lib/access';
import { forbidden } from '@/lib/auth-guard';
import { logAuditEvent, getRequestMeta } from '@/lib/audit-log';
import { sanitizeFreeText } from '@/lib/sanitize';

export const dynamic = 'force-dynamic';

const NOTE_MAX_LENGTH = 2000;

function serializeNote(n: {
  id: string;
  authorId: number | null;
  authorName: string;
  authorEmail: string;
  body: string;
  editedAt: Date | null;
  createdAt: Date;
}) {
  return {
    id: n.id,
    authorId: n.authorId,
    authorName: n.authorName,
    authorEmail: n.authorEmail,
    body: n.body,
    editedAt: n.editedAt,
    createdAt: n.createdAt,
  };
}

export async function GET(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  const { user, response } = await requireUser();
  if (!user) return response;

  const candidateId = await resolveCandidateId(params.id);
  if (candidateId === null) {
    return NextResponse.json({ error: 'Candidate not found' }, { status: 404 });
  }

  const access = await requireCandidateAccess(user, candidateId);
  if (access !== 'edit') return forbidden();

  const notes = await prisma.candidateNote.findMany({
    where: { candidateId, deletedAt: null },
    orderBy: { createdAt: 'desc' },
  });

  return NextResponse.json({ notes: notes.map(serializeNote) });
}

export async function POST(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  const { user, response } = await requireUser();
  if (!user) return response;

  const candidateId = await resolveCandidateId(params.id);
  if (candidateId === null) {
    return NextResponse.json({ error: 'Candidate not found' }, { status: 404 });
  }

  const access = await requireCandidateAccess(user, candidateId);
  if (access !== 'edit') return forbidden();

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

  const note = await prisma.candidateNote.create({
    data: {
      candidateId,
      authorId: user.id,
      authorName: user.name || user.email,
      authorEmail: user.email,
      body,
    },
  });

  const meta = getRequestMeta(request);
  await logAuditEvent({
    userId: user.id,
    userEmail: user.email,
    userName: user.name,
    action: 'note_created',
    details: `Note ${note.id} created on candidate #${candidateId}: "${body}"`,
    ...meta,
  });

  return NextResponse.json({ note: serializeNote(note) }, { status: 201 });
}
