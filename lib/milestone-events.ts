// Phase 23A: server-side cycle logic for employee milestone events (D.3 + D.3a).
// Phase 26: supersede RETIRED — cycles end exactly two ways: completed (final
// key closes) or cancelled (removing the initiated action voids). Legacy
// 'superseded' rows are read-only history; no new ones can be produced.
//
// EMITS NOTHING: no email, no push, no notification_queue rows — ever (D.5).
// Audit rows are written by the calling routes (they hold the request meta).

import { prisma } from '@/lib/db';
import { Prisma } from '@prisma/client';
import { INITIATED_VARIANTS, APPROVED_KEY, FINAL_KEY, INTERIM_DENIED_KEY, CE_COMPLETED_KEY, CE_CLOSING_VARIANT } from '@/lib/employee-milestones';

export type CycleAction = 'opened' | 'attached' | 'closed' | 'voided' | null;

export type CreateEventOutcome = {
  event: { id: number; key: string; eventDate: Date; note: string | null; cycleId: number | null; suspenseDate?: Date | null };
  cycleAction: CycleAction;
  cycleId: number | null;
};

export function findOpenCycle(candidateId: number) {
  return prisma.eappCycle.findFirst({
    where: { candidateId, state: 'open' },
    orderBy: { id: 'desc' },
  });
}

// Create one milestone event and apply cycle semantics atomically.
//  • initiated-variant key + NO open cycle  -> event + new open cycle
//  • initiated-variant key + open cycle     -> throws OPEN_CYCLE_EXISTS
//    (Phase 26: supersede retired — the POST route returns a plain 409 first;
//    this throw is the guard of last resort and writes nothing.)
//  • APPROVED_KEY  -> attaches to the open cycle when one exists (sets
//    approvedEventId if not already set); plain event otherwise.
//  • FINAL_KEY     -> closes the open cycle when one exists; plain event otherwise.
//  • CE_COMPLETED_KEY (Phase 73 B2) -> closes the open cycle ONLY when its
//    variant is continuous_vetting (same slot/validation as FINAL_KEY); plain
//    event otherwise (no open cycle, or an open cycle of another variant).
//  • INTERIM_DENIED_KEY (Phase 28.2) -> VOIDS the open cycle when one exists
//    (cycle ends CANCELLED; route audits cycle_voided); plain event otherwise.
//  • anything else -> plain dated event, no cycle linkage.
export async function createMilestoneEventWithCycle(opts: {
  candidateId: number;
  key: string;
  eventDate: Date;
  note: string | null;
  markedByUserId: number;
  // Phase 25E: optional suspense/follow-up date (in-app alert only — EMITS NOTHING).
  suspenseDate?: Date | null;
  // Phase 41: label for key === 'custom' (already sanitized by the route).
  // Stored on the row only; it plays no part in the cycle branches below.
  customLabel?: string | null;
  // AUDIT-TX (24C): optional callback invoked INSIDE the transaction after the
  // event/cycle writes succeed. Routes use it to write audit rows atomically
  // with the data change — a failed audit write rolls everything back.
  audit?: (tx: Prisma.TransactionClient, outcome: CreateEventOutcome) => Promise<void>;
}): Promise<CreateEventOutcome> {
  return prisma.$transaction(async (tx) => createMilestoneEventWithCycleTx(tx, opts));
}

// Phase 75: the same cycle semantics, runnable INSIDE a caller-owned
// transaction (the demo-data seed creates 20 records and all their events in
// one transaction). createMilestoneEventWithCycle() above is a thin wrapper;
// behaviour and validation are byte-for-byte the same.
export async function createMilestoneEventWithCycleTx(
  tx: Prisma.TransactionClient,
  opts: Parameters<typeof createMilestoneEventWithCycle>[0],
): Promise<CreateEventOutcome> {
  const { candidateId, key, eventDate, note, markedByUserId } = opts;
  const suspenseDate = opts.suspenseDate ?? null;
  const customLabel = opts.customLabel ?? null;
  {
    const outcome = await (async (): Promise<CreateEventOutcome> => {
    const openCycle = await tx.eappCycle.findFirst({
      where: { candidateId, state: 'open' },
      orderBy: { id: 'desc' },
    });

    let cycleAction: CycleAction = null;
    let cycleId: number | null = null;

    const variant = INITIATED_VARIANTS[key];

    if (variant) {
      if (openCycle) {
        // Guard of last resort — the route checks first and returns 409.
        throw new Error('OPEN_CYCLE_EXISTS');
      }
      const event = await tx.milestoneEvent.create({
        data: { candidateId, key, eventDate, note, markedByUserId, suspenseDate },
      });
      const cycle = await tx.eappCycle.create({
        data: { candidateId, variant, initiatedEventId: event.id },
      });
      const linked = await tx.milestoneEvent.update({
        where: { id: event.id },
        data: { cycleId: cycle.id },
      });
      return { event: linked, cycleAction: 'opened', cycleId: cycle.id };
    }

    if (key === APPROVED_KEY && openCycle) {
      // G.1 (23C): intra-cycle date ordering — approved must not precede initiated.
      if (openCycle.initiatedEventId) {
        const init = await tx.milestoneEvent.findUnique({
          where: { id: openCycle.initiatedEventId },
          select: { eventDate: true, deletedAt: true },
        });
        if (init && !init.deletedAt && eventDate < init.eventDate) {
          throw new Error("DATE_ORDER_VIOLATION:approved date cannot precede the cycle's initiated date");
        }
      }
      const event = await tx.milestoneEvent.create({
        data: { candidateId, key, eventDate, note, markedByUserId, suspenseDate, cycleId: openCycle.id },
      });
      if (!openCycle.approvedEventId) {
        await tx.eappCycle.update({
          where: { id: openCycle.id },
          data: { approvedEventId: event.id },
        });
      }
      return { event, cycleAction: 'attached', cycleId: openCycle.id };
    }

    const closesCycle =
      !!openCycle &&
      (key === FINAL_KEY || (key === CE_COMPLETED_KEY && openCycle.variant === CE_CLOSING_VARIANT));
    if (closesCycle && openCycle) {
      // G.1 (23C): final must not precede approved (when present) nor initiated.
      const anchorIds = [openCycle.approvedEventId, openCycle.initiatedEventId].filter(
        (x): x is number => x !== null
      );
      if (anchorIds.length > 0) {
        const anchors = await tx.milestoneEvent.findMany({
          where: { id: { in: anchorIds }, deletedAt: null },
          select: { eventDate: true },
        });
        if (anchors.some((a) => eventDate < a.eventDate)) {
          throw new Error('DATE_ORDER_VIOLATION:final date cannot precede earlier cycle milestones');
        }
      }
      const event = await tx.milestoneEvent.create({
        data: { candidateId, key, eventDate, note, markedByUserId, suspenseDate, cycleId: openCycle.id },
      });
      await tx.eappCycle.update({
        where: { id: openCycle.id },
        data: { state: 'closed', finalEventId: event.id },
      });
      return { event, cycleAction: 'closed', cycleId: openCycle.id };
    }

    // Phase 28.2: interim eligibility denied cancels the open cycle — the
    // employee must restart with a fresh eApp. Same date-order discipline as
    // FINAL_KEY: the denial cannot precede the cycle's earlier milestones.
    if (key === INTERIM_DENIED_KEY && openCycle) {
      const anchorIds = [openCycle.approvedEventId, openCycle.initiatedEventId].filter(
        (x): x is number => x !== null
      );
      if (anchorIds.length > 0) {
        const anchors = await tx.milestoneEvent.findMany({
          where: { id: { in: anchorIds }, deletedAt: null },
          select: { eventDate: true },
        });
        if (anchors.some((a) => eventDate < a.eventDate)) {
          throw new Error('DATE_ORDER_VIOLATION:interim-denied date cannot precede earlier cycle milestones');
        }
      }
      const event = await tx.milestoneEvent.create({
        data: { candidateId, key, eventDate, note, markedByUserId, suspenseDate, cycleId: openCycle.id },
      });
      await tx.eappCycle.update({
        where: { id: openCycle.id },
        data: { state: 'voided' },
      });
      return { event, cycleAction: 'voided', cycleId: openCycle.id };
    }

    const event = await tx.milestoneEvent.create({
      data: { candidateId, key, eventDate, note, markedByUserId, suspenseDate, customLabel },
    });
    return { event, cycleAction: null, cycleId: null };
    })();
    if (opts.audit) await opts.audit(tx, outcome);
    return outcome;
  }
}

// G.1 (23C): validate an eventDate edit on a cycle-anchor event. Returns an
// error string when the new date would break initiated ≤ approved ≤ final
// within the event's cycle; null when the edit is fine (or the event is not
// an anchor / not cycle-linked). Whole ordering re-checked with substitution.
export async function validateAnchorEdit(
  event: { id: number; cycleId: number | null },
  newDate: Date
): Promise<string | null> {
  if (!event.cycleId) return null;
  const cycle = await prisma.eappCycle.findUnique({ where: { id: event.cycleId } });
  if (!cycle) return null;
  const isAnchor =
    cycle.initiatedEventId === event.id ||
    cycle.approvedEventId === event.id ||
    cycle.finalEventId === event.id;
  if (!isAnchor) return null;
  const otherIds = [cycle.initiatedEventId, cycle.approvedEventId, cycle.finalEventId].filter(
    (x): x is number => x !== null && x !== event.id
  );
  const rows = otherIds.length
    ? await prisma.milestoneEvent.findMany({
        where: { id: { in: otherIds }, deletedAt: null },
        select: { id: true, eventDate: true },
      })
    : [];
  const dateOf = (id: number | null): Date | null => {
    if (id === null) return null;
    if (id === event.id) return newDate;
    return rows.find((r) => r.id === id)?.eventDate ?? null;
  };
  const seq = [dateOf(cycle.initiatedEventId), dateOf(cycle.approvedEventId), dateOf(cycle.finalEventId)]
    .filter((d): d is Date => d !== null);
  for (let i = 1; i < seq.length; i++) {
    if (seq[i] < seq[i - 1]) {
      return 'Cycle milestone dates must be ordered: initiated ≤ approved ≤ final';
    }
  }
  return null;
}

// Parse and validate a milestone event date: 'YYYY-MM-DD', backdatable, never
// in the future, defaults to today (UTC day) when absent.
//
// Phase 45 A-2: the client guard (employee-milestones-card todayIso()) uses the
// VIEWER'S LOCAL calendar day. The server cannot observe the viewer's clock, so
// the future guard is anchored to the latest local calendar day that exists
// anywhere on Earth right now (UTC+14:00). Any date a viewer's local-day guard
// accepts is therefore accepted here, in every time zone; only dates that are
// "tomorrow" for everyone are rejected.
const MAX_UTC_OFFSET_MS = 14 * 60 * 60 * 1000;
export function parseEventDate(raw: unknown): { date: Date; iso: string } | { error: string } {
  const now = Date.now();
  const todayIso = new Date(now).toISOString().slice(0, 10);
  const latestLocalTodayIso = new Date(now + MAX_UTC_OFFSET_MS).toISOString().slice(0, 10);
  if (raw === undefined || raw === null || raw === '') {
    return { date: new Date(`${todayIso}T00:00:00.000Z`), iso: todayIso };
  }
  if (typeof raw !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    return { error: 'eventDate must be a YYYY-MM-DD date string' };
  }
  const d = new Date(`${raw}T00:00:00.000Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== raw) {
    return { error: 'eventDate is not a valid calendar date' };
  }
  if (raw > latestLocalTodayIso) {
    return { error: 'eventDate cannot be in the future' };
  }
  return { date: d, iso: raw };
}

export function serializeMilestoneEvent(e: {
  id: number; candidateId: number; key: string; eventDate: Date; note: string | null;
  cycleId: number | null; markedByUserId: number | null; createdAt: Date; updatedAt: Date;
  suspenseDate?: Date | null; resolvedAt?: Date | null; resolvedByUserId?: number | null;
  customLabel?: string | null;
}) {
  return {
    id: e.id,
    candidateId: e.candidateId,
    key: e.key,
    // Phase 41: present only on key === 'custom'; null on every catalog event.
    customLabel: e.customLabel ?? null,
    eventDate: e.eventDate.toISOString().slice(0, 10),
    note: e.note,
    cycleId: e.cycleId,
    markedByUserId: e.markedByUserId,
    // Phase 25E: suspense/alert fields (in-app only).
    suspenseDate: e.suspenseDate ? e.suspenseDate.toISOString().slice(0, 10) : null,
    resolvedAt: e.resolvedAt ?? null,
    resolvedByUserId: e.resolvedByUserId ?? null,
    createdAt: e.createdAt,
    updatedAt: e.updatedAt,
  };
}

// Phase 25E: parse an optional suspense/follow-up date. Unlike eventDate this
// MAY be in the future (that is its purpose); absent/empty means "no suspense".
export function parseSuspenseDate(raw: unknown): { date: Date | null; iso: string | null } | { error: string } {
  if (raw === undefined || raw === null || raw === '') {
    return { date: null, iso: null };
  }
  if (typeof raw !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    return { error: 'suspenseDate must be a YYYY-MM-DD date string' };
  }
  const d = new Date(`${raw}T00:00:00.000Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== raw) {
    return { error: 'suspenseDate is not a valid calendar date' };
  }
  return { date: d, iso: raw };
}

export function serializeCycle(c: {
  id: number; candidateId: number; variant: string; state: string;
  initiatedEventId: number | null; approvedEventId: number | null; finalEventId: number | null;
  createdAt: Date; updatedAt: Date;
}) {
  return {
    id: c.id,
    candidateId: c.candidateId,
    variant: c.variant,
    state: c.state,
    initiatedEventId: c.initiatedEventId,
    approvedEventId: c.approvedEventId,
    finalEventId: c.finalEventId,
    createdAt: c.createdAt,
    updatedAt: c.updatedAt,
  };
}
