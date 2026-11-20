// Phase 75: owner-triggered demo data (analytics/export testing only).
//
// ZERO-NOTIFICATION GUARANTEE
//  G1. Writes go through the app's internal data functions
//      (buildPersonnelRows, resolveCandidateStatus, createMilestoneEventWithCycleTx)
//      inside ONE transaction. Every emitter (create-time email, push,
//      action_recorded enqueue, cleared email) is bypassed by construction:
//      none of them is called here. The transaction snapshots the max ids of
//      notification_queue / auto_emails and the count of push audit rows
//      before writing and re-checks them before commit — any change rolls
//      everything back.
//  G2. Seeded CANDIDATES carry only COMPLETED sent/received pairs for both
//      overdue rules (security docs 3-day, Gov onboarding docs 5-day), so
//      neither sweep can ever select them. Unfinished pairs exist only on
//      EMPLOYEES, which the sweeps never evaluate (Phase 28.1).
//  G3. Every seeded record is created muted for EVERY user account
//      (candidate_mutes row per user × record).
//
// No schema change. Seeded records are identified by two markers that are
// both set at create: emailPersonal ends with @example.invalid AND notes
// equals DEMO_INTAKE_NOTE. Removal = the app's normal soft delete
// (deletedAt stamp), never a hard delete.

import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { buildPersonnelRows, titleCasePersonnelJson } from '@/lib/candidate-personnel';
import { resolveCandidateStatus } from '@/lib/candidate-status';
import { createMilestoneEventWithCycleTx } from '@/lib/milestone-events';
import { normalizeClearance } from '@/lib/normalize-clearance';
import { isRecruiterEligible } from '@/lib/permissions';
import { MILESTONE_CYCLE_EVENT_KEYS } from '@/lib/milestones';
import { logAuditEvent } from '@/lib/audit-log';
import { geocodeLocation, staticGeocode } from '@/lib/geocode';

export const DEMO_INTAKE_NOTE = 'DEMO RECORD — test data';
export const DEMO_EMAIL_DOMAIN = 'example.invalid';

// Same default list the intake route seeds (app/api/candidates/route.ts).
const DEFAULT_SECURITY_DOCS = [
  'Initial Security Training',
  'CE Forms',
  'Form 4311',
  'Briefed to Program - 4414 sent',
].map((name) => ({ name, sentDate: '', dueDate: '', receivedDate: '', status: '' }));

const PUSH_AUDIT_ACTIONS = ['push_sent', 'push_test_sent', 'push_failed', 'push_blocked'];

// Personnel (owner order): security Emily Buzzi + manager Benjamin Adame on
// all records; recruiter Barbara Hanson on candidates only. Linked to staff
// users by case-insensitive email (lib/candidate-personnel.ts).
const SECURITY = { name: 'Emily Buzzi', email: 'emily.buzzi@sosi.us' };
const MANAGER = { name: 'Benjamin Adame', email: 'benjamin.adame@sosi.us' };
const RECRUITER = { name: 'Barbara Hanson', email: 'barbara.hanson@sosi.us' };

// Candidate record-only labels (lib/milestones.ts MILESTONE_OPTIONS — exact strings).
const L = {
  citizenship: 'Citizenship documentation requested to initiate the clearance process.',
  fingerprints: 'Requested that fingerprints be scheduled to support the clearance processing requirement.',
  secSent: 'Security documents sent to candidate.',
  secRecv: 'Security documents received by Security.',
  interim: 'Interim eligibility granted.',
  reciprocity: 'Reciprocity request has been submitted to the government/awaiting approval.',
  briefed: 'Briefed access in DISS.',
  varSubmitted: 'VAR submitted to the customer for processing.',
  varApproved: 'VAR approved by customer.',
  sciNom: 'SCI nomination package submitted to customer for approval.',
  secPackage: 'Security package submitted to customer for approval.',
  approval: 'Customer approval received.',
  govSent: 'Gov onboarding docs sent to candidate.',
  govRecv: 'Gov onboarding docs received from candidate.',
  // Cycle labels — routed to milestone_events via MILESTONE_CYCLE_EVENT_KEYS.
  eappInitial: 'eApp initiated to support the clearance processing.',
  eappUpgrade: 'eApp initiated for clearance upgrade.',
  eappApproved: 'eApp approved by SOSi security and submitted to the government for processing.',
  final: 'Final eligibility granted.',
} as const;

export type DemoAction = { date: string; label?: string; key?: string };

export type DemoRecord = {
  personType: 'candidate' | 'employee';
  firstName: string;
  lastName: string;
  clearance: 'Secret' | 'Top Secret' | 'TS/SCI';
  processingType: 'Initial' | 'Upgrade' | 'Crossover' | 'Transfer' | 'Periodic Reinvestigation';
  contract: string;
  intake: string;          // YYYY-MM-DD
  clearedAt?: string;      // candidates only — marks the record cleared
  startDate?: string;
  internalTitle: string;
  location: string;
  /** Candidate: dated catalog labels (record-only → JSON; cycle labels → events).
   *  Employee: event keys (lib/employee-milestones.ts) in chronological order;
   *  the two security-docs dates are JSON labels (Phase 73 A). */
  actions: DemoAction[];
};

const C = (label: string, date: string): DemoAction => ({ label, date });
const E = (key: string, date: string): DemoAction => ({ key, date });

// ---------------------------------------------------------------------------
// DATASET — 10 candidates + 10 employees. Every date is in the past and in
// valid order. Candidates: both doc pairs always COMPLETE (G2).
// ---------------------------------------------------------------------------
export const DEMO_DATASET: DemoRecord[] = [
  // ---- CANDIDATES: 5 cleared -----------------------------------------------
  { personType: 'candidate', firstName: 'Marcus', lastName: 'Delgado', clearance: 'Secret', processingType: 'Initial', contract: 'Task Order Kestrel', intake: '2025-10-14', clearedAt: '2025-12-20', internalTitle: 'Systems Analyst', location: 'Reston, VA',
    actions: [C(L.secSent, '2025-10-16'), C(L.secRecv, '2025-10-24'), C(L.fingerprints, '2025-10-28'), C(L.eappInitial, '2025-11-03'), C(L.eappApproved, '2025-11-12'), C(L.final, '2025-12-18'), C(L.secPackage, '2025-12-19')] },
  { personType: 'candidate', firstName: 'Priya', lastName: 'Raman', clearance: 'Top Secret', processingType: 'Upgrade', contract: 'Ironwood Analytics Support', intake: '2025-11-05', clearedAt: '2026-02-10', startDate: '2026-03-02', internalTitle: 'Data Engineer', location: 'Huntsville, AL',
    actions: [C(L.secSent, '2025-11-07'), C(L.secRecv, '2025-11-07'), C(L.eappUpgrade, '2025-11-20'), C(L.eappApproved, '2025-12-02'), C(L.interim, '2026-01-08'), C(L.final, '2026-02-06'), C(L.secPackage, '2026-02-09'), C(L.approval, '2026-02-10')] },
  { personType: 'candidate', firstName: 'Tomas', lastName: 'Okafor', clearance: 'TS/SCI', processingType: 'Crossover', contract: 'Project Halyard', intake: '2026-01-12', clearedAt: '2026-02-05', startDate: '2026-02-16', internalTitle: 'Intelligence Analyst', location: 'Tampa, FL',
    actions: [C(L.secSent, '2026-01-13'), C(L.secRecv, '2026-01-20'), C(L.sciNom, '2026-01-22'), C(L.approval, '2026-02-03'), C(L.briefed, '2026-02-05')] },
  { personType: 'candidate', firstName: 'Hannah', lastName: 'Lindqvist', clearance: 'Secret', processingType: 'Transfer', contract: 'Cobalt Range Operations', intake: '2026-03-02', clearedAt: '2026-07-28', internalTitle: 'Logistics Coordinator', location: 'Colorado Springs, CO',
    actions: [C(L.secSent, '2026-03-04'), C(L.secRecv, '2026-03-24'), C(L.reciprocity, '2026-04-01'), C(L.varSubmitted, '2026-06-15'), C(L.varApproved, '2026-07-20'), C(L.briefed, '2026-07-28')] },
  { personType: 'candidate', firstName: 'Devon', lastName: 'Whitaker', clearance: 'Top Secret', processingType: 'Periodic Reinvestigation', contract: 'Bluewater Fleet Services', intake: '2026-04-20', clearedAt: '2026-06-30', internalTitle: 'Network Engineer', location: 'Norfolk, VA',
    actions: [C(L.secSent, '2026-04-22'), C(L.secRecv, '2026-04-30'), C(L.eappInitial, '2026-05-05'), C(L.eappApproved, '2026-05-15'), C(L.final, '2026-06-26'), C(L.govSent, '2026-06-27'), C(L.govRecv, '2026-06-30')] },
  // ---- CANDIDATES: 5 active ------------------------------------------------
  { personType: 'candidate', firstName: 'Aisha', lastName: 'Thornton', clearance: 'TS/SCI', processingType: 'Initial', contract: 'Meridian Sustainment', intake: '2026-07-08', internalTitle: 'Linguist', location: 'Fort Meade, MD',
    actions: [C(L.secSent, '2026-07-10'), C(L.secRecv, '2026-07-17'), C(L.eappInitial, '2026-07-24'), C(L.fingerprints, '2026-07-30')] },
  { personType: 'candidate', firstName: 'Caleb', lastName: 'Nguyen-Park', clearance: 'Secret', processingType: 'Upgrade', contract: 'Sable Ridge Logistics', intake: '2026-08-11', internalTitle: 'Field Service Technician', location: 'El Paso, TX',
    actions: [C(L.secSent, '2026-08-12'), C(L.secRecv, '2026-08-26'), C(L.eappUpgrade, '2026-09-01'), C(L.eappApproved, '2026-09-10'), C(L.govSent, '2026-09-15'), C(L.govRecv, '2026-09-22')] },
  { personType: 'candidate', firstName: 'Rosa', lastName: 'Villanueva', clearance: 'Top Secret', processingType: 'Crossover', contract: 'Northgate Cyber Ops', intake: '2026-09-15', internalTitle: 'Cyber Analyst', location: 'San Antonio, TX',
    actions: [C(L.citizenship, '2026-09-16'), C(L.secSent, '2026-09-17'), C(L.secRecv, '2026-09-25'), C(L.secPackage, '2026-10-05')] },
  { personType: 'candidate', firstName: 'Ethan', lastName: 'Castellanos', clearance: 'Secret', processingType: 'Transfer', contract: 'Task Order Kestrel', intake: '2026-10-06', internalTitle: 'Help Desk Lead', location: 'Reston, VA',
    actions: [C(L.citizenship, '2026-10-07'), C(L.secSent, '2026-10-08'), C(L.secRecv, '2026-10-15'), C(L.reciprocity, '2026-10-20'), C(L.interim, '2026-11-02')] },
  { personType: 'candidate', firstName: 'Naomi', lastName: 'Fitzgerald', clearance: 'TS/SCI', processingType: 'Initial', contract: 'Ironwood Analytics Support', intake: '2026-11-03', internalTitle: 'Program Analyst', location: 'Arlington, VA',
    actions: [C(L.citizenship, '2026-11-04'), C(L.secSent, '2026-11-04'), C(L.fingerprints, '2026-11-06'), C(L.secRecv, '2026-11-10'), C(L.sciNom, '2026-11-12')] },
  // ---- EMPLOYEES (created directly as employees) ---------------------------
  // CV ×5: 2 closed by CE completed, 1 closed by final eligibility, 1 open at approved, 1 open at initiated.
  { personType: 'employee', firstName: 'Gregory', lastName: 'Mbeki', clearance: 'TS/SCI', processingType: 'Periodic Reinvestigation', contract: 'Project Halyard', intake: '2025-10-20', startDate: '2026-03-09', internalTitle: 'Senior Analyst', location: 'Tampa, FL',
    actions: [C(L.secSent, '2025-10-21'), C(L.secRecv, '2025-10-28'), E('eapp_initiated_continuous_vetting', '2025-10-22'), E('eapp_approved_submitted_gov', '2025-11-04'), E('eapp_completed_ce_date', '2026-01-15'), E('new_pvq_date_diss_cv', '2026-01-16'), E('sci_nom_submitted', '2026-02-02'), E('customer_approval_received', '2026-02-20')] },
  { personType: 'employee', firstName: 'Lauren', lastName: 'Haddad', clearance: 'Secret', processingType: 'Periodic Reinvestigation', contract: 'Cobalt Range Operations', intake: '2025-12-01', internalTitle: 'Operations Specialist', location: 'Colorado Springs, CO',
    actions: [C(L.secSent, '2025-12-02'), E('eapp_initiated_continuous_vetting', '2025-12-03'), E('eapp_approved_submitted_gov', '2025-12-18'), E('eapp_completed_ce_date', '2026-03-02'), E('security_package_submitted', '2026-03-10'), E('customer_approval_received', '2026-03-25')] },
  { personType: 'employee', firstName: 'Victor', lastName: 'Sandoval', clearance: 'Top Secret', processingType: 'Periodic Reinvestigation', contract: 'Bluewater Fleet Services', intake: '2026-02-09', internalTitle: 'Systems Administrator', location: 'Norfolk, VA',
    actions: [C(L.secSent, '2026-02-10'), C(L.secRecv, '2026-02-17'), E('eapp_initiated_continuous_vetting', '2026-02-11'), E('eapp_approved_submitted_gov', '2026-02-25'), E('final_eligibility_granted', '2026-05-20'), E('briefed_access_diss', '2026-05-22')] },
  { personType: 'employee', firstName: 'Mei-Lin', lastName: 'Chao', clearance: 'TS/SCI', processingType: 'Periodic Reinvestigation', contract: 'Meridian Sustainment', intake: '2026-05-04', internalTitle: 'Signals Analyst', location: 'Fort Meade, MD',
    actions: [C(L.secSent, '2026-05-05'), E('eapp_initiated_continuous_vetting', '2026-05-06'), E('eapp_approved_submitted_gov', '2026-05-19'), E('sci_nom_submitted', '2026-06-01')] },
  { personType: 'employee', firstName: 'Andre', lastName: 'Lacroix', clearance: 'Secret', processingType: 'Periodic Reinvestigation', contract: 'Task Order Kestrel', intake: '2026-08-17', internalTitle: 'Software Developer', location: 'Reston, VA',
    actions: [E('eapp_initiated_continuous_vetting', '2026-08-19'), E('fingerprints_requested', '2026-08-20')] },
  // Initial ×2: 1 closed with interim granted, 1 open.
  { personType: 'employee', firstName: 'Simone', lastName: 'Beaulieu', clearance: 'Secret', processingType: 'Initial', contract: 'Ironwood Analytics Support', intake: '2026-01-20', startDate: '2026-04-06', internalTitle: 'Financial Analyst', location: 'Huntsville, AL',
    actions: [C(L.secSent, '2026-01-21'), C(L.secRecv, '2026-01-30'), E('eapp_initiated_initial', '2026-01-22'), E('eapp_approved_submitted_gov', '2026-02-03'), E('interim_eligibility_granted', '2026-02-24'), E('final_eligibility_granted', '2026-04-14'), E('security_package_submitted', '2026-04-20')] },
  { personType: 'employee', firstName: 'Jamal', lastName: 'Okonkwo-Reyes', clearance: 'Top Secret', processingType: 'Initial', contract: 'Sable Ridge Logistics', intake: '2026-09-28', internalTitle: 'Supply Technician', location: 'El Paso, TX',
    actions: [E('eapp_initiated_initial', '2026-09-30'), E('var_submitted', '2026-10-05')] },
  // Upgrade ×2: 1 closed, 1 open.
  { personType: 'employee', firstName: 'Katarina', lastName: 'Volkova', clearance: 'TS/SCI', processingType: 'Upgrade', contract: 'Northgate Cyber Ops', intake: '2026-03-16', internalTitle: 'Threat Analyst', location: 'San Antonio, TX',
    actions: [E('eapp_initiated_upgrade', '2026-03-18'), E('eapp_approved_submitted_gov', '2026-03-30'), E('final_eligibility_granted', '2026-06-22'), E('sci_eligibility_requested', '2026-06-23'), E('sci_indoc_approved', '2026-07-10')] },
  { personType: 'employee', firstName: 'Owen', lastName: 'Pemberton', clearance: 'Top Secret', processingType: 'Upgrade', contract: 'Project Halyard', intake: '2026-06-15', internalTitle: 'Project Scheduler', location: 'Tampa, FL',
    actions: [E('eapp_initiated_upgrade', '2026-06-17'), E('eapp_approved_submitted_gov', '2026-07-01'), E('var_added_existing', '2026-07-15')] },
  // Cancelled cycle (interim denied voids it) followed by a new open one.
  { personType: 'employee', firstName: 'Felix', lastName: 'Arrington', clearance: 'Secret', processingType: 'Crossover', contract: 'Bluewater Fleet Services', intake: '2026-10-19', internalTitle: 'Facilities Technician', location: 'Norfolk, VA',
    actions: [E('eapp_initiated_initial', '2026-10-21'), E('interim_eligibility_denied', '2026-10-30'), E('eapp_initiated_initial', '2026-11-05'), E('reciprocity_submitted', '2026-11-10')] },
];

export function demoEmail(r: { firstName: string; lastName: string }): string {
  const clean = (s: string) => s.toLowerCase().replace(/[^a-z]/g, '');
  return `${clean(r.firstName)}.${clean(r.lastName)}@${DEMO_EMAIL_DOMAIN}`;
}

function utcDate(iso: string): Date {
  return new Date(`${iso}T00:00:00.000Z`);
}

// Active (non-deleted) seeded records — the "refuse while active" check and
// the removal target. Both markers must match.
export async function findActiveDemoIds(client: Prisma.TransactionClient | typeof prisma = prisma): Promise<number[]> {
  const rows = await client.candidate.findMany({
    where: { deletedAt: null, notes: DEMO_INTAKE_NOTE, emailPersonal: { endsWith: `@${DEMO_EMAIL_DOMAIN}` } },
    select: { id: true },
    orderBy: { id: 'asc' },
  });
  return rows.map((r) => r.id);
}

export type SeedActor = { id: number; email: string; name?: string | null };

export type SeedRow = { id: number; publicId: string; personType: string; name: string; status: string; events: number; cycles: number };

export class DemoSeedError extends Error {
  constructor(message: string, public status: number) { super(message); }
}

export async function seedDemoRecords(actor: SeedActor, meta: { ipAddress?: string; userAgent?: string }): Promise<{ ids: number[]; rows: SeedRow[]; muteRows: number }> {
  const actorName = actor.name || actor.email;
  return prisma.$transaction(async (tx) => {
    const active = await findActiveDemoIds(tx);
    if (active.length > 0) {
      throw new DemoSeedError(`Demo records from a prior run are still active (${active.length}). Remove them first.`, 409);
    }

    // G1 snapshot — re-checked before commit.
    const [q0, ae0, push0] = await Promise.all([
      tx.notificationQueue.aggregate({ _max: { id: true } }),
      tx.autoEmail.aggregate({ _max: { id: true } }),
      tx.auditLog.count({ where: { action: { in: PUSH_AUDIT_ACTIONS } } }),
    ]);

    const users = await tx.user.findMany({ select: { id: true, email: true, role: true, permissions: true } });
    const byEmail = new Map(users.map((u) => [u.email.toLowerCase(), u]));

    const ids: number[] = [];
    const rows: SeedRow[] = [];
    let muteRows = 0;

    for (const r of DEMO_DATASET) {
      const isEmployee = r.personType === 'employee';
      const personnel = titleCasePersonnelJson({
        managers: [MANAGER],
        recruiters: isEmployee ? [] : [RECRUITER],
        security: [SECURITY],
      });
      // Recruiter assignments mirror: same eligibility rule as the intake route.
      const assignmentRecruiterIds = isEmployee
        ? []
        : (personnel.recruiters as { email: string }[])
            .map((p) => byEmail.get(p.email.toLowerCase()))
            .filter((u): u is NonNullable<typeof u> => !!u && isRecruiterEligible(u))
            .map((u) => u.id);

      // Split actions: record-only labels → clearanceMilestones JSON; cycle
      // labels / employee keys → milestone_events (same function the routes use).
      const jsonEntries: { label: string; date: string; addedBy: string; completedAt: string }[] = [];
      const eventActions: { key: string; date: string }[] = [];
      for (const a of r.actions) {
        if (a.key) { eventActions.push({ key: a.key, date: a.date }); continue; }
        const label = a.label as string;
        const cycleKey = MILESTONE_CYCLE_EVENT_KEYS[label];
        if (cycleKey) eventActions.push({ key: cycleKey, date: a.date });
        else jsonEntries.push({ label, date: a.date, addedBy: actorName, completedAt: utcDate(a.date).toISOString() });
      }
      if (isEmployee) {
        // Phase 73 A: employee records hold only the two Security Documents dates.
        const allowed = new Set<string>([L.secSent, L.secRecv]);
        for (const e of jsonEntries) if (!allowed.has(e.label)) throw new Error(`Employee ${r.lastName}: label not allowed on employees: ${e.label}`);
      }
      eventActions.sort((a, b) => a.date.localeCompare(b.date));
      const lastDate = r.actions.reduce((m, a) => (a.date > m ? a.date : m), r.intake);

      const status = isEmployee
        ? resolveCandidateStatus({ currentStatus: 'new', clearanceMilestones: jsonEntries, formsList: [], formsReceived: [] })
        : resolveCandidateStatus({ currentStatus: 'new', markCleared: !!r.clearedAt, clearanceMilestones: jsonEntries, formsList: [], formsReceived: [] });

      const coords = staticGeocode(r.location);
      const created = await tx.candidate.create({
        data: {
          firstName: r.firstName,
          lastName: r.lastName,
          emailPersonal: demoEmail(r),
          phone: `555-01${String(ids.length + 10).padStart(2, '0')}`,
          contractName: r.contract,
          clearanceRequired: normalizeClearance(r.clearance) || r.clearance,
          internalTitle: r.internalTitle,
          startDate: r.startDate ? utcDate(r.startDate) : null,
          intakeDate: utcDate(r.intake),
          location: r.location,
          // Static lookup only (no network inside the transaction) so demo
          // records plot on the locations map like any other record.
          latitude: coords?.lat ?? null,
          longitude: coords?.lng ?? null,
          geocodeStatus: coords ? 'ok' : 'failed',
          processingType: r.processingType,
          notes: DEMO_INTAKE_NOTE,
          personnel,
          clearanceMilestones: jsonEntries,
          formsList: [],
          formsReceived: [],
          securityDocs: DEFAULT_SECURITY_DOCS,
          personType: r.personType,
          status,
          clearedAt: r.clearedAt ? utcDate(r.clearedAt) : null,
          lastActivityAt: utcDate(lastDate),
          createdById: actor.id,
          assignments: { create: assignmentRecruiterIds.map((rid) => ({ recruiterId: rid })) },
        },
        select: { id: true, publicId: true, status: true },
      });

      const personnelRows = await buildPersonnelRows(created.id, personnel, tx as any);
      if (personnelRows.length > 0) await tx.candidatePersonnel.createMany({ data: personnelRows, skipDuplicates: true });

      // G3: muted for every user account.
      if (users.length > 0) {
        const res = await tx.candidateMute.createMany({ data: users.map((u) => ({ userId: u.id, candidateId: created.id })), skipDuplicates: true });
        muteRows += res.count;
      }

      let cycles = 0;
      for (const ev of eventActions) {
        const outcome = await createMilestoneEventWithCycleTx(tx, {
          candidateId: created.id, key: ev.key, eventDate: utcDate(ev.date), note: null, markedByUserId: actor.id,
        });
        if (outcome.cycleAction === 'opened') cycles++;
      }

      ids.push(created.id);
      rows.push({ id: created.id, publicId: created.publicId, personType: r.personType, name: `${r.firstName} ${r.lastName}`, status: created.status, events: eventActions.length, cycles });
    }

    // G1 assertion — any emission rolls the whole run back.
    const [q1, ae1, push1] = await Promise.all([
      tx.notificationQueue.aggregate({ _max: { id: true } }),
      tx.autoEmail.aggregate({ _max: { id: true } }),
      tx.auditLog.count({ where: { action: { in: PUSH_AUDIT_ACTIONS } } }),
    ]);
    if ((q1._max.id ?? 0) !== (q0._max.id ?? 0) || (ae1._max.id ?? 0) !== (ae0._max.id ?? 0) || push1 !== push0) {
      throw new DemoSeedError('Zero-notification assertion failed — demo seed rolled back.', 500);
    }

    await logAuditEvent({
      tx,
      userId: actor.id, userEmail: actor.email, userName: actor.name ?? undefined,
      action: 'demo_seed_created',
      details: JSON.stringify({ ids, count: ids.length, muteRows }),
      ipAddress: meta.ipAddress, userAgent: meta.userAgent,
    });

    return { ids, rows, muteRows };
  }, { timeout: 120_000, maxWait: 15_000 });
}

// Soft delete exactly the active seeded ids — same semantics as
// DELETE /api/candidates/[id] (deletedAt stamp; nothing else touched).
export async function removeDemoRecords(actor: SeedActor, meta: { ipAddress?: string; userAgent?: string }): Promise<{ ids: number[] }> {
  return prisma.$transaction(async (tx) => {
    const ids = await findActiveDemoIds(tx);
    if (ids.length === 0) throw new DemoSeedError('No active demo records to remove.', 409);
    const now = new Date();
    await tx.candidate.updateMany({ where: { id: { in: ids }, deletedAt: null }, data: { deletedAt: now } });
    await logAuditEvent({
      tx,
      userId: actor.id, userEmail: actor.email, userName: actor.name ?? undefined,
      action: 'demo_seed_removed',
      details: JSON.stringify({ ids, count: ids.length, softDelete: true }),
      ipAddress: meta.ipAddress, userAgent: meta.userAgent,
    });
    return { ids };
  }, { timeout: 60_000, maxWait: 15_000 });
}

// Map missing locations: geocode every active record whose location has no
// verified coordinates (never attempted, failed, or stale coords without the
// 'ok' flag). Static table first, then the remote geocoder, same as intake.
// Rows that still cannot be resolved are stamped 'failed'. Emits nothing.
export async function geocodeMissingLocations(actor: SeedActor, meta: { ipAddress?: string; userAgent?: string }): Promise<{ mapped: number[]; failed: number[] }> {
  const rows = await prisma.candidate.findMany({
    where: {
      deletedAt: null, archivedAt: null, location: { not: null },
      OR: [{ geocodeStatus: { not: 'ok' } }, { geocodeStatus: null }, { latitude: null }, { longitude: null }],
    },
    select: { id: true, location: true },
    orderBy: { id: 'asc' },
  });
  const mapped: number[] = [];
  const failed: number[] = [];
  for (const row of rows) {
    const coords = row.location ? await geocodeLocation(row.location) : null;
    await prisma.candidate.update({
      where: { id: row.id },
      data: { latitude: coords?.lat ?? null, longitude: coords?.lng ?? null, geocodeStatus: coords ? 'ok' : 'failed' },
    });
    (coords ? mapped : failed).push(row.id);
  }
  await logAuditEvent({
    userId: actor.id, userEmail: actor.email, userName: actor.name ?? undefined,
    action: 'locations_geocoded',
    details: JSON.stringify({ attempted: rows.length, mapped, failed }),
    ipAddress: meta.ipAddress, userAgent: meta.userAgent,
  });
  return { mapped, failed };
}
