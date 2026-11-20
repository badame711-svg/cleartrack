// Phase 23A: edit + soft-delete one employee milestone event (D.3a).
//
// Access: 'edit' only (admin/security with manage_candidates).
//   • PATCH  — edit eventDate and/or note; eventDate ≤ today; audit
//     milestone_updated with { before, after }.
//   • DELETE — SOFT delete only (deletedAt + deletedByUserId; the row is
//     never hard-deleted). Audit milestone_removed with { before }.
//     Cycle consequences:
//       - deleting a cycle-anchoring initiated event VOIDS the cycle
//         (state 'voided', audit cycle_voided). Voided cycles are excluded
//         from analytics but remain listed in history.
//       - deleting an approved event unlinks approvedEventId.
//       - deleting a final event unlinks finalEventId and REOPENS the closed
//         cycle — unless another cycle is already open for the employee, in
//         which case the delete is refused with 409 (one-open-cycle rule).
//
// EMITS NOTHING (D.5): no email, no push, no queue rows — audit rows only.

import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { requireUser, resolveCandidateId, requireCandidateAccess } from '@/lib/access';
import { forbidden } from '@/lib/auth-guard';
import { logAuditEvent, getRequestMeta } from '@/lib/audit-log';
import { sanitizeFreeText } from '@/lib/sanitize';
import { parseEventDate, parseSuspenseDate, serializeMilestoneEvent, validateAnchorEdit } from '@/lib/milestone-events';

export const dynamic = 'force-dynamic';

const NOTE_MAX_LENGTH = 2000;

async function loadEvent(candidateId: number, eventIdParam: string) {
  if (!/^\d+$/.test(eventIdParam)) return null;
  const eventId = parseInt(eventIdParam, 10);
  if (!Number.isSafeInteger(eventId)) return null;
  const event = await prisma.milestoneEvent.findUnique({ where: { id: eventId } });
  if (!event || event.candidateId !== candidateId || event.deletedAt) return null;
  return event;
}

export async function PATCH(
  request: NextRequest,
  { params }: { params: { id: string; eventId: string } }
) {
  const { user, response } = await requireUser();
  if (!user) return response;

  const candidateId = await resolveCandidateId(params.id);
  if (candidateId === null) {
    return NextResponse.json({ error: 'Candidate not found' }, { status: 404 });
  }

  const access = await requireCandidateAccess(user, candidateId);
  if (access !== 'edit') return forbidden();

  const event = await loadEvent(candidateId, params.eventId);
  if (!event) {
    return NextResponse.json({ error: 'Milestone event not found' }, { status: 404 });
  }

  let payload: any;
  try {
    payload = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid request body' }, { status: 400 });
  }

  const data: {
    eventDate?: Date;
    note?: string | null;
    suspenseDate?: Date | null;
    resolvedAt?: Date | null;
    resolvedByUserId?: number | null;
  } = {};
  let newIso: string | null = null;
  // Phase 25E: 'received' marks the suspense/follow-up item resolved (in-app
  // only — EMITS NOTHING). received:false reopens it (undo).
  let receivedChange: boolean | null = null;

  if (payload?.eventDate !== undefined) {
    const parsed = parseEventDate(payload.eventDate);
    if ('error' in parsed) {
      return NextResponse.json({ error: parsed.error }, { status: 400 });
    }
    data.eventDate = parsed.date;
    newIso = parsed.iso;
  }

  if (payload?.note !== undefined) {
    if (payload.note === null || payload.note === '') {
      data.note = null;
    } else if (typeof payload.note !== 'string') {
      return NextResponse.json({ error: 'note must be a string' }, { status: 400 });
    } else {
      const note = sanitizeFreeText(payload.note) || null;
      if (note && note.length > NOTE_MAX_LENGTH) {
        return NextResponse.json(
          { error: `Note must be ${NOTE_MAX_LENGTH} characters or fewer` },
          { status: 400 }
        );
      }
      data.note = note;
    }
  }

  // Phase 25E: set or clear the suspense/follow-up date (future allowed).
  if (payload?.suspenseDate !== undefined) {
    const suspense = parseSuspenseDate(payload.suspenseDate);
    if ('error' in suspense) {
      return NextResponse.json({ error: suspense.error }, { status: 400 });
    }
    data.suspenseDate = suspense.date;
    if (suspense.date === null) {
      // Clearing the suspense also clears any resolution state.
      data.resolvedAt = null;
      data.resolvedByUserId = null;
    }
  }

  // Phase 25E: mark received / reopen.
  if (payload?.received !== undefined) {
    if (typeof payload.received !== 'boolean') {
      return NextResponse.json({ error: 'received must be a boolean' }, { status: 400 });
    }
    if (payload.received && !event.suspenseDate && data.suspenseDate === undefined) {
      return NextResponse.json(
        { error: 'This action has no follow-up date to mark received' },
        { status: 400 }
      );
    }
    receivedChange = payload.received;
    if (payload.received) {
      data.resolvedAt = new Date();
      data.resolvedByUserId = user.id;
    } else {
      data.resolvedAt = null;
      data.resolvedByUserId = null;
    }
  }

  if (
    data.eventDate === undefined &&
    data.note === undefined &&
    data.suspenseDate === undefined &&
    receivedChange === null
  ) {
    return NextResponse.json({ error: 'Nothing to update' }, { status: 400 });
  }

  // G.1 (23C): editing a cycle-anchor date must keep initiated ≤ approved ≤ final.
  if (data.eventDate !== undefined) {
    const orderError = await validateAnchorEdit({ id: event.id, cycleId: event.cycleId }, data.eventDate);
    if (orderError) {
      return NextResponse.json({ error: orderError }, { status: 400 });
    }
  }

  const before = {
    eventDate: event.eventDate.toISOString().slice(0, 10),
    note: event.note,
    suspenseDate: event.suspenseDate ? event.suspenseDate.toISOString().slice(0, 10) : null,
    resolvedAt: event.resolvedAt,
  };

  const updated = await prisma.milestoneEvent.update({
    where: { id: event.id },
    data,
  });

  const after = {
    eventDate: updated.eventDate.toISOString().slice(0, 10),
    note: updated.note,
    suspenseDate: updated.suspenseDate ? updated.suspenseDate.toISOString().slice(0, 10) : null,
    resolvedAt: updated.resolvedAt,
  };

  const meta = getRequestMeta(request);
  await logAuditEvent({
    userId: user.id,
    userEmail: user.email,
    userName: user.name,
    // Phase 25E: marking received gets its own audit action; everything else
    // stays milestone_updated. Both are audit-only — EMITS NOTHING.
    action: receivedChange === true ? 'milestone_received' : 'milestone_updated',
    details: JSON.stringify({ candidateId, eventId: event.id, key: event.key, before, after }),
    ...meta,
  });

  return NextResponse.json({ event: serializeMilestoneEvent(updated) });
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: { id: string; eventId: string } }
) {
  const { user, response } = await requireUser();
  if (!user) return response;

  const candidateId = await resolveCandidateId(params.id);
  if (candidateId === null) {
    return NextResponse.json({ error: 'Candidate not found' }, { status: 404 });
  }

  const access = await requireCandidateAccess(user, candidateId);
  if (access !== 'edit') return forbidden();

  const event = await loadEvent(candidateId, params.eventId);
  if (!event) {
    return NextResponse.json({ error: 'Milestone event not found' }, { status: 404 });
  }

  // Cycle linkage checks (the event may anchor a cycle by role).
  const anchoredCycle = await prisma.eappCycle.findFirst({
    where: {
      OR: [
        { initiatedEventId: event.id },
        { approvedEventId: event.id },
        { finalEventId: event.id },
      ],
    },
  });

  let cycleConsequence:
    | { kind: 'voided'; cycleId: number }
    | { kind: 'approved_unlinked'; cycleId: number }
    | { kind: 'final_unlinked_reopened'; cycleId: number }
    | { kind: 'final_unlinked'; cycleId: number }
    | null = null;

  if (anchoredCycle && anchoredCycle.finalEventId === event.id && anchoredCycle.state === 'closed') {
    // Reopening the cycle must not violate the one-open-cycle rule.
    const otherOpen = await prisma.eappCycle.findFirst({
      where: { candidateId, state: 'open', id: { not: anchoredCycle.id } },
      select: { id: true },
    });
    if (otherOpen) {
      return NextResponse.json(
        {
          error:
            'Removing this final event would reopen its cycle, but another eApp cycle is already open for this employee',
        },
        { status: 409 }
      );
    }
  }

  const before = {
    key: event.key,
    // Phase 41: the feed's "removed an action" row labels from this snapshot;
    // custom events carry their label here (null on catalog events).
    ...(event.customLabel ? { customLabel: event.customLabel } : {}),
    eventDate: event.eventDate.toISOString().slice(0, 10),
    note: event.note,
    cycleId: event.cycleId,
  };

  await prisma.$transaction(async (tx) => {
    await tx.milestoneEvent.update({
      where: { id: event.id },
      data: { deletedAt: new Date(), deletedByUserId: user.id },
    });

    if (!anchoredCycle) return;

    if (anchoredCycle.initiatedEventId === event.id) {
      // Soft-deleting a cycle-anchoring initiated event VOIDS the cycle.
      await tx.eappCycle.update({
        where: { id: anchoredCycle.id },
        data: { state: 'voided' },
      });
      cycleConsequence = { kind: 'voided', cycleId: anchoredCycle.id };
    } else if (anchoredCycle.approvedEventId === event.id) {
      await tx.eappCycle.update({
        where: { id: anchoredCycle.id },
        data: { approvedEventId: null },
      });
      cycleConsequence = { kind: 'approved_unlinked', cycleId: anchoredCycle.id };
    } else if (anchoredCycle.finalEventId === event.id) {
      const reopen = anchoredCycle.state === 'closed';
      await tx.eappCycle.update({
        where: { id: anchoredCycle.id },
        data: reopen ? { finalEventId: null, state: 'open' } : { finalEventId: null },
      });
      cycleConsequence = reopen
        ? { kind: 'final_unlinked_reopened', cycleId: anchoredCycle.id }
        : { kind: 'final_unlinked', cycleId: anchoredCycle.id };
    }
  });

  const meta = getRequestMeta(request);
  await logAuditEvent({
    userId: user.id,
    userEmail: user.email,
    userName: user.name,
    action: 'milestone_removed',
    details: JSON.stringify({ candidateId, eventId: event.id, before, cycleConsequence }),
    ...meta,
  });

  if (cycleConsequence !== null && (cycleConsequence as any).kind === 'voided') {
    await logAuditEvent({
      userId: user.id,
      userEmail: user.email,
      userName: user.name,
      action: 'cycle_voided',
      details: JSON.stringify({
        candidateId,
        cycleId: (cycleConsequence as any).cycleId,
        voidedByRemovingEventId: event.id,
      }),
      ...meta,
    });
  }

  return NextResponse.json({ ok: true, cycleConsequence });
}
