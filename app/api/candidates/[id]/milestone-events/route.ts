// Phase 23A: employee milestone events — list + mark (D.1b dedicated route,
// NOT an extension of the main candidate PATCH).
//
// Access model: requireUser then requireCandidateAccess.
//   • GET  — any non-null access ('edit' admin/security, 'view' manager).
//     Recruiters already resolve to null on employee rows (Phase 22A choke
//     point in requireCandidateAccess) and receive 403.
//   • POST — 'edit' access only (admin/security with manage_candidates).
//
// Server validation: key ∈ employee catalog; target personType must be
// 'employee'; eventDate ≤ today (backdatable, never future, defaults today).
//
// Cycle semantics (D.3, amended Phase 26): initiated-variant keys open a
// cycle; ONE open cycle per employee — a new initiated key while a cycle is
// open returns a plain 409 and writes NOTHING. Supersede is RETIRED (26.1):
// cycles end exactly two ways — completed (final key closes) or cancelled
// (removing the initiated action voids). Approved key attaches; final key
// closes.
//
// D.5 REVERSAL (Phase 57): EMITS-NOTHING no longer holds for milestone
// recording. POST enqueues ONE action_recorded notification_queue row per
// resolved recipient (enqueueActionRecorded — enqueue only, no direct send,
// no push). This route is the SOLE emitter for the five cycle keys; the
// candidate PATCH emitter skips cycle labels. Audit rows unchanged:
// milestone_marked (+ cycle_voided when Phase 28.2's interim-denied key voids
// the open cycle). PATCH/DELETE on this route still emit nothing.

import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { requireUser, resolveCandidateId, requireCandidateAccess } from '@/lib/access';
import { forbidden } from '@/lib/auth-guard';
import { logAuditEvent, getRequestMeta } from '@/lib/audit-log';
import { enqueueActionRecorded, toActionNotification, type ActionNotification } from '@/lib/notifications/enqueue';
import { sanitizeFreeText } from '@/lib/sanitize';
import {
  isEmployeeMilestoneKey,
  INITIATED_VARIANTS,
  CUSTOM_EVENT_KEY,
  CUSTOM_LABEL_MAX,
  EMPLOYEE_MILESTONES,
  employeeEventLabel,
} from '@/lib/employee-milestones';
import { displayMilestoneLabel } from '@/lib/milestones';
import {
  createMilestoneEventWithCycle,
  findOpenCycle,
  parseEventDate,
  parseSuspenseDate,
  serializeMilestoneEvent,
  serializeCycle,
} from '@/lib/milestone-events';

export const dynamic = 'force-dynamic';

const NOTE_MAX_LENGTH = 2000;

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
  if (!access) return forbidden();

  const [events, cycles] = await Promise.all([
    prisma.milestoneEvent.findMany({
      where: { candidateId, deletedAt: null },
      orderBy: [{ eventDate: 'asc' }, { id: 'asc' }],
    }),
    prisma.eappCycle.findMany({
      where: { candidateId },
      orderBy: { id: 'asc' },
    }),
  ]);

  return NextResponse.json({
    events: events.map(serializeMilestoneEvent),
    cycles: cycles.map(serializeCycle),
  });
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

  // Phase 65d (owner order): soft-deleted records refuse milestone writes and
  // therefore never enqueue action_recorded notifications.
  const deletedCheck = await prisma.candidate.findUnique({ where: { id: candidateId }, select: { deletedAt: true } });
  if (deletedCheck?.deletedAt) {
    return NextResponse.json(
      { error: 'This record is deleted. Restore it before making changes.', code: 'record_deleted' },
      { status: 423 }
    );
  }

  // Phase 30: the employee-only gate is removed — candidates run eApp cycles
  // too, identically to employees. Cycles are keyed per person (candidateId),
  // so they carry across a later candidate→employee conversion unchanged.

  let payload: any;
  try {
    payload = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid request body' }, { status: 400 });
  }

  const key = typeof payload?.key === 'string' ? payload.key : '';
  const isCustom = key === CUSTOM_EVENT_KEY;
  if (!isCustom && !isEmployeeMilestoneKey(key)) {
    return NextResponse.json({ error: 'Unknown milestone key' }, { status: 400 });
  }

  // Phase 41: the ONE added validation branch — key === 'custom' requires a
  // non-empty sanitized custom_label (≤ 80 chars, Phase 38 §C5 sanitizer) that
  // does not collide, trimmed + case-insensitively, with a catalog label or an
  // action already tracked on THIS record (§C guard rails, per-record only).
  // 'custom' is in none of INITIATED_VARIANTS / APPROVED_KEY / FINAL_KEY /
  // INTERIM_DENIED_KEY, so it is record-only by construction — the cycle code
  // below is untouched and never sees the label text.
  let customLabel: string | null = null;
  if (isCustom) {
    if (typeof payload?.customLabel !== 'string') {
      return NextResponse.json({ error: 'Give the action a short name first.' }, { status: 400 });
    }
    customLabel = sanitizeFreeText(payload.customLabel);
    if (!customLabel) {
      return NextResponse.json({ error: 'Give the action a short name first.' }, { status: 400 });
    }
    if (customLabel.length > CUSTOM_LABEL_MAX) {
      return NextResponse.json(
        { error: `Action name must be ${CUSTOM_LABEL_MAX} characters or fewer` },
        { status: 400 }
      );
    }
    const norm = (s: string) => displayMilestoneLabel(s.trim()).toLowerCase();
    const wanted = norm(customLabel);
    const catalogHit = EMPLOYEE_MILESTONES.some((m) => norm(m.label) === wanted);
    let trackedHit = false;
    if (!catalogHit) {
      const live = await prisma.milestoneEvent.findMany({
        where: { candidateId, deletedAt: null },
        select: { key: true, customLabel: true },
      });
      trackedHit = live.some((e) => norm(employeeEventLabel(e)) === wanted);
    }
    if (catalogHit || trackedHit) {
      return NextResponse.json(
        { error: 'That action already exists — pick it from the list.' },
        { status: 400 }
      );
    }
  }

  const parsed = parseEventDate(payload?.eventDate);
  if ('error' in parsed) {
    return NextResponse.json({ error: parsed.error }, { status: 400 });
  }

  // Phase 25E: optional suspense/follow-up date (future allowed — in-app alert only).
  const suspense = parseSuspenseDate(payload?.suspenseDate);
  if ('error' in suspense) {
    return NextResponse.json({ error: suspense.error }, { status: 400 });
  }

  let note: string | null = null;
  if (payload?.note !== undefined && payload?.note !== null && payload?.note !== '') {
    if (typeof payload.note !== 'string') {
      return NextResponse.json({ error: 'note must be a string' }, { status: 400 });
    }
    note = sanitizeFreeText(payload.note) || null;
    if (note && note.length > NOTE_MAX_LENGTH) {
      return NextResponse.json(
        { error: `Note must be ${NOTE_MAX_LENGTH} characters or fewer` },
        { status: 400 }
      );
    }
  }

  // ONE open cycle per person (Phase 26: supersede retired; Phase 30: applies
  // to candidates and employees alike). A new
  // initiated key while a cycle is open is a plain 409 — zero writes.
  if (INITIATED_VARIANTS[key]) {
    const openCycle = await findOpenCycle(candidateId);
    if (openCycle) {
      return NextResponse.json(
        {
          error:
            "An eApp cycle is already in progress. Complete it, or cancel it by removing its 'eApp initiated' action, before starting a new one.",
        },
        { status: 409 }
      );
    }
  }

  let outcome;
  try {
    outcome = await createMilestoneEventWithCycle({
      candidateId,
      key,
      eventDate: parsed.date,
      note,
      markedByUserId: user.id,
      suspenseDate: suspense.date,
      customLabel,
    });
  } catch (e: any) {
    // G.1 (23C): intra-cycle date-order violations → 400 (nothing written;
    // the throw aborts the transaction).
    const msg = String(e?.message || '');
    if (msg.startsWith('DATE_ORDER_VIOLATION:')) {
      return NextResponse.json({ error: msg.slice('DATE_ORDER_VIOLATION:'.length) }, { status: 400 });
    }
    throw e;
  }

  const meta = getRequestMeta(request);
  const markedAuditId = await logAuditEvent({
    userId: user.id,
    userEmail: user.email,
    userName: user.name,
    action: 'milestone_marked',
    details: JSON.stringify({
      candidateId,
      eventId: outcome.event.id,
      key,
      // Phase 41: the Activity feed derives the row label from this audit row;
      // a catalog key resolves via the catalog, 'custom' needs its label here.
      ...(customLabel ? { customLabel } : {}),
      eventDate: parsed.iso,
      suspenseDate: suspense.iso,
      cycleId: outcome.cycleId,
      cycleAction: outcome.cycleAction,
    }),
    ...meta,
  });

  // Phase 57: enqueue the action_recorded notification (never fails the request).
  let actionNotification: ActionNotification | null = null; // Phase 65 §3
  if (markedAuditId != null) {
    try {
      const enq = await enqueueActionRecorded({ candidateId, auditId: markedAuditId, sender: { id: user.id, email: user.email } });
      actionNotification = toActionNotification(enq);
    } catch (enqueueErr) {
      console.error('action_recorded enqueue error (non-fatal):', enqueueErr);
    }
  }

  // Phase 28.2: interim-denied voided the open cycle — audit it with the same
  // action the cancel-by-removal path writes (cycle_voided).
  if (outcome.cycleAction === 'voided') {
    await logAuditEvent({
      userId: user.id,
      userEmail: user.email,
      userName: user.name,
      action: 'cycle_voided',
      details: JSON.stringify({
        candidateId,
        cycleId: outcome.cycleId,
        voidedByInterimDeniedEventId: outcome.event.id,
      }),
      ...meta,
    });
  }

  return NextResponse.json(
    {
      event: serializeMilestoneEvent(outcome.event as any),
      cycleId: outcome.cycleId,
      cycleAction: outcome.cycleAction,
      // Phase 65 §3: sibling key; null when the enqueue did not run.
      actionNotification,
    },
    { status: 201 }
  );
}
