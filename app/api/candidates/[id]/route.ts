export const dynamic = 'force-dynamic';
import { NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { requireUser, requireCandidateAccess, resolveCandidateId, stripInternalFields } from '@/lib/access';
import { forbidden, isSecurityOrAdmin } from '@/lib/auth-guard';
import { parseIntakeInput } from '@/lib/intake';
import { buildPersonnelRows, titleCasePersonnelJson } from '@/lib/candidate-personnel';
import { sendNotificationEmail, emailTemplate } from '@/lib/send-email';
import { sendPush } from '@/lib/push';
import { isMuted } from '@/lib/notifications/mute';
import { logAuditEvent, getRequestMeta } from '@/lib/audit-log';
import { normalizeClearance } from '@/lib/normalize-clearance';
import { geocodeLocation } from '@/lib/geocode';
import { sanitizeFreeText } from '@/lib/sanitize';
import { resolveCandidateStatus } from '@/lib/candidate-status';
import { serializeMilestoneEvent, serializeCycle } from '@/lib/milestone-events';
import { MILESTONE_OPTIONS, LABEL_MIGRATION, MILESTONE_CYCLE_EVENT_KEYS } from '@/lib/milestones';
import { enqueueActionRecorded, toActionNotification, type ActionNotification } from '@/lib/notifications/enqueue';
import { getEmployeeConversionBoundary } from '@/lib/employee-conversion';
import { SENT_LABELS, RECEIVED_LABELS } from '@/lib/overdue';
import { isRecruiterEligible } from '@/lib/permissions';
// Phase 42: READ-ONLY preview helpers. GET only — PATCH/DELETE below never
// read the preview signal.
import { getPreviewRole, getPreviewScope, narrowAccess, previewRecordAccess } from '@/lib/preview-role-server';

// Phase 73 §A4: the only clearanceMilestones labels an employee record accepts.
const EMPLOYEE_EDITABLE_SECDOC_LABELS = new Set<string>([SENT_LABELS[0], RECEIVED_LABELS[0]]);
const EMPLOYEE_SECDOCS_ONLY_ERROR = 'Employee records accept only the two Security Documents dates.';

export async function GET(request: Request, { params }: { params: { id: string } }) {
  const auth = await requireUser();
  if (auth.response) return auth.response;
  const user = auth.user;

  try {
    const id = await resolveCandidateId(params?.id ?? '');
    if (!id) return NextResponse.json({ error: 'Not found' }, { status: 404 });

    let access = await requireCandidateAccess(user, id);
    if (!access) return forbidden();
    // Phase 42 §5: under an admin role preview the response is narrowed to
    // min(real access, previewed role's access) — 'edit' → 'view' at most, or
    // the recruiter's/manager's 403 when they would not see this record.
    const preview = getPreviewRole(user.role);
    if (preview) {
      // Phase 42B §2: 'all records' = read-only over the admin's own set —
      // force 'view', never deny, never raise. 'their' = Phase 42 behaviour.
      if (getPreviewScope(preview) === 'all') {
        access = narrowAccess(access, 'view');
      } else {
        access = narrowAccess(access, await previewRecordAccess(preview, user, id));
      }
      if (!access) return forbidden();
    }

    const candidate = await prisma.candidate.findUnique({
      where: { id },
      include: {
        assignments: { include: { recruiter: { select: { id: true, name: true, email: true } } } },
        messages: { orderBy: { createdAt: 'asc' } },
        createdBy: { select: { id: true, name: true } },
        // Phase 5B: the per-candidate Email History card is retired — auto_emails
        // are no longer fetched here. The admin Email Health panel remains the
        // global delivery/quarantine audit surface, and lifecycle sends surface
        // as timeline events/receipts in the Conversation feed.
      },
    });

    if (!candidate) return NextResponse.json({ error: 'Not found' }, { status: 404 });

    // Phase 23A (D.1b read path): milestone events + eApp cycles ride the
    // detail payload for any reader with access ('view' managers included).
    // Non-deleted events only; ALL cycles (voided/superseded stay listed in
    // history). Phase 30: loaded for candidates AND employees — the eApp
    // cycle machinery is per-person and no longer employee-only.
    const [milestoneEventRows, eappCycleRows] = await Promise.all([
      prisma.milestoneEvent.findMany({
        where: { candidateId: id, deletedAt: null },
        orderBy: [{ eventDate: 'asc' }, { id: 'asc' }],
      }),
      prisma.eappCycle.findMany({ where: { candidateId: id }, orderBy: { id: 'asc' } }),
    ]);

    // Phase 39 §1 (display attribution): resolve marker names for the tracked
    // rows. markedByUserId has no Prisma relation, so a one-shot user lookup
    // maps id → name; markedByName rides the serialized event as an additive
    // presentation field (no schema/API contract change — existing fields are
    // untouched).
    const markerIds = Array.from(
      new Set(
        milestoneEventRows
          .map((e) => e.markedByUserId)
          .filter((v): v is number => typeof v === 'number')
      )
    );
    const markerNameById = new Map<number, string>();
    if (markerIds.length > 0) {
      const markers = await prisma.user.findMany({
        where: { id: { in: markerIds } },
        select: { id: true, name: true, email: true },
      });
      for (const u of markers) markerNameById.set(u.id, u.name || u.email);
    }

    // Phase 25B: on employee records the chat starts fresh at conversion —
    // candidate-phase messages are hidden. Filter the embedded thread + unread
    // count to the employee phase so the header badge matches the feed.
    const chatBoundary =
      candidate.personType === 'employee' ? await getEmployeeConversionBoundary(id) : null;
    if (chatBoundary && Array.isArray(candidate.messages)) {
      candidate.messages = candidate.messages.filter(
        (m: any) => new Date(m.createdAt) >= chatBoundary
      );
    }

    // Compute per-user unread message count
    const readStatus = await prisma.messageReadStatus.findUnique({
      where: { userId_candidateId: { userId: user.id, candidateId: id } },
    });
    const msgs: any[] = Array.isArray(candidate.messages) ? candidate.messages : [];
    const unreadCount = msgs.filter((m: any) => {
      if (m.senderEmail === user.email) return false;
      if (!readStatus?.lastReadAt) return true;
      return new Date(m.createdAt) > new Date(readStatus.lastReadAt);
    }).length;

    // Phase 2A §5.2: mentionable people for the @mention autocomplete.
    // Only personnel linked to a real user account (userId) can be mentioned —
    // mentions are stored as resolved userIds on the message.
    const personnelRows = await prisma.candidatePersonnel.findMany({
      where: { candidateId: id, userId: { not: null } },
      select: { userId: true, name: true, email: true, role: true },
    });
    const seenUserIds = new Set<number>();
    const mentionables = personnelRows.filter((p) => {
      if (p.userId == null || seenUserIds.has(p.userId)) return false;
      seenUserIds.add(p.userId);
      return true;
    });

    // Phase 2A §6: view-level readers must never receive internal-only fields
    // (justification / specialContingency / notes) — stripped server-side.
    // Phase 2B item 2: whether the current user has muted this candidate.
    const myMute = await prisma.candidateMute.findUnique({
      where: { userId_candidateId: { userId: user.id, candidateId: id } },
      select: { id: true },
    });

    // Phase 4B §7.8d: sampled data_access event — at most one candidate_viewed
    // per user per candidate per hour (avoids flooding the audit log).
    try {
      const detailsJson = JSON.stringify({ candidateId: id });
      const recentView = await prisma.auditLog.findFirst({
        where: {
          userId: user.id,
          action: 'candidate_viewed',
          details: detailsJson,
          createdAt: { gte: new Date(Date.now() - 60 * 60 * 1000) },
        },
        select: { id: true },
      });
      if (!recentView) {
        const { ipAddress, userAgent } = getRequestMeta(request);
        await logAuditEvent({
          userId: user.id, userEmail: user.email, userName: user.name,
          action: 'candidate_viewed', details: detailsJson, ipAddress, userAgent,
        });
      }
    } catch { /* sampling failure must never block the read */ }

    const payload = stripInternalFields(
      { ...candidate, _access: access, _unreadMessageCount: unreadCount, _mentionables: mentionables, _muted: !!myMute, _milestoneEvents: milestoneEventRows.map((e) => ({ ...serializeMilestoneEvent(e), markedByName: e.markedByUserId != null ? (markerNameById.get(e.markedByUserId) ?? null) : null })), _eappCycles: eappCycleRows.map(serializeCycle) },
      access
    );
    return NextResponse.json(payload);
  } catch (error: any) {
    console.error('Get candidate error:', error);
    return NextResponse.json({ error: 'Failed to fetch candidate' }, { status: 500 });
  }
}

export async function PATCH(request: Request, { params }: { params: { id: string } }) {
  const auth = await requireUser();
  if (auth.response) return auth.response;
  const user = auth.user;

  try {
    const id = await resolveCandidateId(params?.id ?? '');
    if (!id) return NextResponse.json({ error: 'Not found' }, { status: 404 });

    const access = await requireCandidateAccess(user, id);
    if (access !== 'edit') return forbidden();

    // Phase 65d (owner order): a soft-deleted record is read-only. Refuse every
    // PATCH before any field write or notification enqueue can run. Admins (who
    // can still open deleted records via the Deleted filter) get the same 423.
    const deletedCheck = await prisma.candidate.findUnique({ where: { id }, select: { deletedAt: true } });
    if (deletedCheck?.deletedAt) {
      return NextResponse.json(
        { error: 'This record is deleted. Restore it before making changes.', code: 'record_deleted' },
        { status: 423 }
      );
    }

    const body = await request.json();
    // Phase 7 Stage 2: markIntakeReceived dead param deleted (queued Stage-1 ruling).
    // Phase 49: clearedDate (optional YYYY-MM-DD) is destructured out so it never
    // reaches updateFields/changeNames by accident; honoured only when
    // markCleared === true (see the clearedAt stamp below).
    const { markFormReceived, markAllFormsReceived, markCleared, clearedDate, clearanceMilestones: clearanceMilestonesRaw, securityDocs, archived, expectedUpdatedAt, ...updateFields } = body ?? {};

    // Phase 38 §C4/§C5: harden the clearanceMilestones write path — sanitize
    // free text (label, note) on every entry, and cap the label at 80 chars
    // when it is NOT a catalog label (custom "Other" actions; catalog labels
    // may legitimately exceed 80). Write-path hardening only — the JSON shape
    // and API contract are unchanged.
    const CATALOG_LABELS = new Set<string>(MILESTONE_OPTIONS as readonly string[]);
    const clearanceMilestones =
      Array.isArray(clearanceMilestonesRaw)
        ? clearanceMilestonesRaw.map((m: any) => {
            if (!m || typeof m !== 'object' || Array.isArray(m)) return m;
            const out = { ...m };
            if (typeof out.label === 'string') {
              let label = sanitizeFreeText(out.label);
              const canonical = LABEL_MIGRATION[label] || label;
              if (!CATALOG_LABELS.has(canonical)) label = label.slice(0, 80);
              out.label = label;
            }
            if (typeof out.note === 'string') out.note = sanitizeFreeText(out.note);
            return out;
          })
        : clearanceMilestonesRaw;

    // C.1 (24C): sanitize staff-entered free text at the write path (strips
    // control characters, trims). Same field enumeration as intake POST;
    // applied only when the field is present in this PATCH and is a string.
    const FREE_TEXT_FIELDS = [
      'firstName', 'lastName', 'preferredName', 'phone', 'contractName',
      'businessUnit', 'clearanceRequired', 'clearanceUpgrade', 'internalTitle',
      'externalTitle', 'location', 'manager', 'timesheetApprover',
      'processingType', 'specialContingency', 'notes', 'justification',
    ] as const;
    for (const f of FREE_TEXT_FIELDS) {
      if (typeof updateFields[f] === 'string') {
        updateFields[f] = sanitizeFreeText(updateFields[f]);
      }
    }

    // Normalize clearance fields on update
    if (updateFields.clearanceRequired !== undefined) {
      updateFields.clearanceRequired = normalizeClearance(updateFields.clearanceRequired) || null;
    }
    if (updateFields.clearanceUpgrade !== undefined) {
      updateFields.clearanceUpgrade = normalizeClearance(updateFields.clearanceUpgrade) || null;
    }

    // Re-geocode when location changes (Phase 4A §7.3c: record geocode outcome)
    if (updateFields.location !== undefined) {
      const coords = updateFields.location ? await geocodeLocation(updateFields.location) : null;
      updateFields.latitude = coords?.lat ?? null;
      updateFields.longitude = coords?.lng ?? null;
      updateFields.geocodeStatus = updateFields.location ? (coords ? 'ok' : 'failed') : null;
    }

    // Phase 4A §8.3b: safe title-casing on personnel JSON mirror writes
    if (updateFields.personnel) {
      updateFields.personnel = titleCasePersonnelJson(updateFields.personnel);
    }

    const candidate = await prisma.candidate.findUnique({
      where: { id },
      include: { assignments: { include: { recruiter: { select: { id: true, name: true, email: true } } } } },
    });
    if (!candidate) return NextResponse.json({ error: 'Not found' }, { status: 404 });

    // Phase 22A write gate: personType may only be CHANGED by admin/security.
    // An unchanged echo of the current value is tolerated (dropped, no audit).
    // Reversible in both directions. Conversion emits NOTHING (audit only).
    let personTypeChange: { from: string; to: string } | null = null;
    if (updateFields.personType !== undefined) {
      const requestedType = updateFields.personType;
      if (requestedType !== 'candidate' && requestedType !== 'employee') {
        return NextResponse.json({ error: 'Invalid personType' }, { status: 400 });
      }
      if (requestedType === candidate.personType) {
        delete updateFields.personType; // unchanged echo — tolerated, not audited
      } else if (!isSecurityOrAdmin(user.role)) {
        return forbidden();
      } else {
        personTypeChange = { from: candidate.personType, to: requestedType };
      }
    }
    const effectivePersonType = updateFields.personType ?? candidate.personType;

    // Phase 73 §A4 (owner ruling amending 25D for one narrow case): on a stored
    // EMPLOYEE record a clearanceMilestones write may set / change / clear ONLY
    // the two Security Documents dates (canonical SENT_LABELS[0] /
    // RECEIVED_LABELS[0]). Any other entry added, removed, re-dated or re-noted
    // → 400, zero writes. §A5: timer fields are never written on employees.
    // The conversion PATCH itself (stored type still 'candidate') is not gated.
    let employeeMilestonesWrite: any[] | undefined;
    if (candidate.personType === 'employee' && clearanceMilestones !== undefined) {
      if (!Array.isArray(clearanceMilestones)) {
        return NextResponse.json({ error: EMPLOYEE_SECDOCS_ONLY_ERROR }, { status: 400 });
      }
      const canon = (l: unknown) => (typeof l === 'string' ? (LABEL_MIGRATION[l] || l) : '');
      const summarize = (arr: unknown): Map<string, string> => {
        const out = new Map<string, string>();
        if (!Array.isArray(arr)) return out;
        for (const m of arr as any[]) {
          if (!m || typeof m !== 'object' || Array.isArray(m)) continue;
          const label = canon(m.label);
          if (!label || EMPLOYEE_EDITABLE_SECDOC_LABELS.has(label)) continue;
          const date = typeof m.date === 'string' ? m.date.trim().slice(0, 10) : '';
          // Undated entries carry no history (the client drops inactive ones on
          // every save); only dated candidate-phase entries are frozen.
          if (!date) continue;
          const note = typeof m.note === 'string' ? m.note.trim() : '';
          out.set(label, `${date}|${note}`);
        }
        return out;
      };
      const before = summarize(candidate.clearanceMilestones);
      const after = summarize(clearanceMilestones);
      let differs = before.size !== after.size;
      if (!differs) for (const [k, v] of before) { if (after.get(k) !== v) { differs = true; break; } }
      if (differs) {
        return NextResponse.json({ error: EMPLOYEE_SECDOCS_ONLY_ERROR }, { status: 400 });
      }
      employeeMilestonesWrite = (clearanceMilestones as any[]).map((m) => {
        if (m && typeof m === 'object' && !Array.isArray(m)) {
          const { timed, timerEndDate, timerStartedAt, timerCompletedAt, ...rest } = m;
          return rest;
        }
        return m;
      });
    }

    // Phase 4A §7.4c: optimistic-concurrency guard. When the client sends
    // expectedUpdatedAt and it no longer matches, someone else changed the
    // record since the client last fetched it — reject with 409 so the client
    // can refetch instead of silently overwriting the other edit.
    if (expectedUpdatedAt !== undefined && expectedUpdatedAt !== null) {
      const expected = new Date(expectedUpdatedAt).getTime();
      if (!Number.isFinite(expected) || expected !== candidate.updatedAt.getTime()) {
        return NextResponse.json({ error: 'Updated by someone else' }, { status: 409 });
      }
    }

    const formsList = (candidate.formsList as string[]) ?? [];
    let formsReceived = (candidate.formsReceived as string[]) ?? [];

    // Mark a single form as received
    if (markFormReceived) {
      if (!formsReceived.includes(markFormReceived)) {
        formsReceived = [...formsReceived, markFormReceived];
      }
    }

    // Unmark a form
    if (body?.unmarkFormReceived) {
      formsReceived = formsReceived.filter((f: string) => f !== body.unmarkFormReceived);
    }

    // Mark all forms received
    if (markAllFormsReceived) {
      formsReceived = [...formsList];
    }

    // Phase 14 Fix A (ruling 6): status is resolved by the ONE shared function
    // — every write path (milestone dating/undating from tile toggles or Quick
    // Send, form marks, markCleared, plain field edits) flows through it. The
    // per-callsite forms_complete / forms_sent assignments that used to live
    // above are deleted. 'cleared' stays a manual transition and is never
    // downgraded. A raw `status` in the PATCH body remains inert (overwritten
    // by the resolved value below, as before).
    const effectiveMilestones =
      clearanceMilestones !== undefined ? clearanceMilestones : candidate.clearanceMilestones;
    const newStatus = resolveCandidateStatus({
      currentStatus: candidate.status,
      markCleared: !!markCleared,
      clearanceMilestones: effectiveMilestones,
      formsList,
      formsReceived,
    });

    // Phase 49: optional clearedDate — security/admin only, honoured only when
    // markCleared === true, parsed with the intakeDate guard, future dates
    // rejected. Audited as the field name 'clearedDate' only (no value).
    let clearedDateParsed: Date | undefined = undefined;
    if (markCleared === true && clearedDate !== undefined && clearedDate !== null && clearedDate !== '') {
      if (!isSecurityOrAdmin(user.role)) return forbidden();
      const parsed = parseIntakeInput(clearedDate);
      if (parsed === 'invalid' || parsed === null || parsed === undefined) {
        return NextResponse.json({ error: 'Invalid cleared date' }, { status: 400 });
      }
      // Future guard on the Phase 45 A-2 basis: the latest local calendar day
      // that exists anywhere on Earth right now (UTC now + 14h), so a viewer
      // ahead of UTC is never rejected for "today".
      const latestLocalTodayIso = new Date(Date.now() + 14 * 60 * 60 * 1000).toISOString().slice(0, 10);
      if (parsed.toISOString().slice(0, 10) > latestLocalTodayIso) {
        return NextResponse.json({ error: 'Cleared date cannot be in the future' }, { status: 400 });
      }
      clearedDateParsed = parsed;
    }

    // Auto-set clearedAt timestamp when transitioning to cleared, or clear it when restoring from cleared
    let setClearedAt: Date | null | undefined = undefined;
    if (newStatus === 'cleared' && candidate.status !== 'cleared') {
      setClearedAt = clearedDateParsed ?? new Date();
    } else if (body?.clearedAt === null && candidate.status === 'cleared' && newStatus !== 'cleared') {
      setClearedAt = null;
    }

    // Archive / unarchive (edit-level action; audited separately below)
    let setArchivedAt: Date | null | undefined = undefined;
    if (archived === true && !candidate.archivedAt) setArchivedAt = new Date();
    if (archived === false && candidate.archivedAt) setArchivedAt = null;

    // Handle date field conversions
    const dateFields: Record<string, Date | null> = {};
    // Phase 47: intakeDate is editable by security/admin only; audited as a
    // field name via changeNames (dateFields keys) — no values recorded.
    if (updateFields.intakeDate !== undefined) {
      if (!isSecurityOrAdmin(user.role)) return forbidden();
      const parsed = parseIntakeInput(updateFields.intakeDate);
      if (parsed === 'invalid') return NextResponse.json({ error: 'Invalid intake date' }, { status: 400 });
      dateFields.intakeDate = parsed ?? null;
      delete updateFields.intakeDate;
    }
    if (updateFields.startDate) { dateFields.startDate = new Date(updateFields.startDate); delete updateFields.startDate; }
    if (updateFields.eappInitiatedAt !== undefined) { dateFields.eappInitiatedAt = updateFields.eappInitiatedAt ? new Date(updateFields.eappInitiatedAt) : null; delete updateFields.eappInitiatedAt; }
    if (updateFields.eappCompletedAt !== undefined) { dateFields.eappCompletedAt = updateFields.eappCompletedAt ? new Date(updateFields.eappCompletedAt) : null; delete updateFields.eappCompletedAt; }
    if (updateFields.adjudicationCompletedAt !== undefined) { dateFields.adjudicationCompletedAt = updateFields.adjudicationCompletedAt ? new Date(updateFields.adjudicationCompletedAt) : null; delete updateFields.adjudicationCompletedAt; }
    if (updateFields.securityTrainingSentAt !== undefined) { dateFields.securityTrainingSentAt = updateFields.securityTrainingSentAt ? new Date(updateFields.securityTrainingSentAt) : null; delete updateFields.securityTrainingSentAt; }
    if (updateFields.securityTrainingCompletedAt !== undefined) { dateFields.securityTrainingCompletedAt = updateFields.securityTrainingCompletedAt ? new Date(updateFields.securityTrainingCompletedAt) : null; delete updateFields.securityTrainingCompletedAt; }
    // Phase 71 §1.4: training-date order rule, evaluated on the EFFECTIVE pair
    // (incoming value when present in this PATCH, else the stored value).
    // Completed requires Sent; Completed before Sent is rejected; clearing Sent
    // while Completed stays set is rejected. All three → 400, zero writes.
    if (dateFields.securityTrainingSentAt !== undefined || dateFields.securityTrainingCompletedAt !== undefined) {
      const effSent = dateFields.securityTrainingSentAt !== undefined ? dateFields.securityTrainingSentAt : candidate.securityTrainingSentAt;
      const effCompleted = dateFields.securityTrainingCompletedAt !== undefined ? dateFields.securityTrainingCompletedAt : candidate.securityTrainingCompletedAt;
      if ((effSent && isNaN(effSent.getTime())) || (effCompleted && isNaN(effCompleted.getTime()))) {
        return NextResponse.json({ error: 'Invalid training date' }, { status: 400 });
      }
      if (effCompleted && !effSent) {
        return NextResponse.json({ error: 'Initial Security Training Completed requires an Initial Security Training Sent date.' }, { status: 400 });
      }
      if (effCompleted && effSent && effCompleted.getTime() < effSent.getTime()) {
        return NextResponse.json({ error: 'Initial Security Training Completed cannot be earlier than Initial Security Training Sent.' }, { status: 400 });
      }
    }

    // Sync assignments table when personnel.recruiters changes.
    // Phase 1A: also mirror the full personnel JSON into candidate_personnel
    // (write-through) in the SAME transaction as the candidate update.
    let assignmentSync: any = undefined;
    let personnelRows: Awaited<ReturnType<typeof buildPersonnelRows>> | undefined = undefined;
    if (updateFields.personnel) {
      personnelRows = await buildPersonnelRows(id, updateFields.personnel);
      const newRecruiters: { name: string; email: string }[] = updateFields.personnel?.recruiters ?? [];
      const recruiterEmails = newRecruiters.map((r: any) => r.email?.toLowerCase()).filter(Boolean);
      // Find matching user IDs for the recruiter emails
      // Phase 46: role='recruiter' OR effective act_as_recruiter
      // (isRecruiterEligible mirrors getUserPermissions exactly).
      // Phase 65d (owner ruling): account state is NOT consulted.
      const matchedUsers = recruiterEmails.length > 0
        ? await prisma.user.findMany({
            where: { email: { in: recruiterEmails } },
            select: { id: true, role: true, permissions: true },
          })
        : [];
      const newRecruiterIds = matchedUsers.filter(isRecruiterEligible).map((u) => u.id);
      // Replace all assignments: delete existing, create new
      assignmentSync = {
        deleteMany: {},
        create: newRecruiterIds.map((rid: number) => ({ recruiterId: rid })),
      };
    }

    // 25C: clear timed messages at conversion to employee — strip the timer
    // fields (timed, timerEndDate, timerStartedAt, timerCompletedAt) from every
    // clearanceMilestones JSON entry so timed entries cease to exist on the
    // employee record. The display layer independently hides timed entries on
    // employee records, which covers records converted before this change
    // without mutating their stored data.
    let milestonesWrite: any = employeeMilestonesWrite !== undefined ? employeeMilestonesWrite : clearanceMilestones !== undefined ? clearanceMilestones : undefined;
    if (personTypeChange?.to === 'employee') {
      const src = milestonesWrite !== undefined ? milestonesWrite : candidate.clearanceMilestones;
      if (Array.isArray(src)) {
        milestonesWrite = src.map((m: any) => {
          if (m && typeof m === 'object' && !Array.isArray(m)) {
            const { timed, timerEndDate, timerStartedAt, timerCompletedAt, ...rest } = m;
            return rest;
          }
          return m;
        });
      }
    }

    const updateOp = prisma.candidate.update({
      where: { id },
      data: {
        ...updateFields,
        ...dateFields,
        formsReceived,
        status: newStatus,
        lastActivityAt: new Date(), // Phase 4A §7.4d: data edits bump activity (messages already do)
        ...(milestonesWrite !== undefined ? { clearanceMilestones: milestonesWrite } : {}),
        ...(securityDocs !== undefined ? { securityDocs } : {}),
        ...(setArchivedAt !== undefined ? { archivedAt: setArchivedAt } : {}),
        ...(setClearedAt !== undefined ? { clearedAt: setClearedAt } : {}),
        ...(assignmentSync ? { assignments: assignmentSync } : {}),
      },
      include: {
        assignments: { include: { recruiter: { select: { id: true, name: true, email: true } } } },
        messages: { orderBy: { createdAt: 'asc' } },
        createdBy: { select: { id: true, name: true } },
      },
    });

    // One transaction: candidate update (JSON + assignments mirror) + candidate_personnel mirror
    const [updated] = personnelRows !== undefined
      ? await prisma.$transaction([
          updateOp,
          prisma.candidatePersonnel.deleteMany({ where: { candidateId: id } }),
          prisma.candidatePersonnel.createMany({ data: personnelRows, skipDuplicates: true }),
        ])
      : await prisma.$transaction([updateOp]);

    // Phase 7 Stage 1 (G5.1): the forms_complete status transition remains as
    // inert lifecycle data, but its notification triggers (all_forms_received
    // email AND push) are removed — no code path may compose a notification
    // whose NOTIF_ID no longer exists.

    // Phase 22A: candidate_cleared fires only for personType='candidate'.
    if (newStatus === 'cleared' && candidate.status !== 'cleared' && effectivePersonType === 'candidate') {
      // R-S1: system-triggered ambient send — honours the recipient's mute row.
      for (const assignment of updated?.assignments ?? []) {
        const recruiter = assignment?.recruiter;
        // Phase 65d (owner ruling): account state is NOT consulted — every listed address is notified.
        if (recruiter?.email) {
          if (await isMuted(id, { userId: recruiter.id, email: recruiter.email })) continue;
          const clearedRes = await sendNotificationEmail({
            notificationId: process.env.NOTIF_ID_CANDIDATE_CLEARED || '',
            recipientEmail: recruiter.email,
            subject: `ClearTrack: ${candidate.firstName} ${candidate.lastName} has cleared security`,
            body: emailTemplate('Candidate Cleared', `
              <p>Hi ${recruiter.name},</p>
              <p>The following candidate has <strong>cleared security</strong>:</p>
              <ul>
                <li><strong>Candidate:</strong> ${candidate.firstName} ${candidate.lastName}</li>
                <li><strong>Contract:</strong> ${candidate.contractName || 'N/A'}</li>
                <li><strong>Clearance:</strong> ${candidate.clearanceRequired || 'N/A'}</li>
              </ul>
            `),
          });
          await prisma.autoEmail.create({
            data: { candidateId: id, triggerEvent: 'candidate_cleared', toEmail: recruiter.email, subject: 'Candidate Cleared', body: 'Notification sent', platformResponse: clearedRes.platformResponse ?? null },
          });
        }
      }
      // Phase 44 §4 (O-1): LINKED managers (candidate_personnel role='manager'
      // with a user account) receive the same cleared email. Security is NOT
      // added. Routed through isMuted per R-S1; a manager already emailed as
      // a recruiter is not emailed twice. Best effort — never blocks the PATCH.
      try {
        const emailedLower = new Set<string>(
          (updated?.assignments ?? []).map((a: any) => String(a?.recruiter?.email || '').toLowerCase()).filter(Boolean)
        );
        // Phase 65d (owner ruling): account state is NOT consulted.
        const linkedManagers = await prisma.candidatePersonnel.findMany({
          where: { candidateId: id, role: 'manager', userId: { not: null } },
          select: { userId: true, name: true, email: true },
        });
        for (const manager of linkedManagers) {
          const mEmail = String(manager.email || '').trim();
          if (!mEmail || emailedLower.has(mEmail.toLowerCase())) continue;
          emailedLower.add(mEmail.toLowerCase());
          if (await isMuted(id, { userId: manager.userId ?? undefined, email: mEmail })) continue;
          const clearedRes = await sendNotificationEmail({
            notificationId: process.env.NOTIF_ID_CANDIDATE_CLEARED || '',
            recipientEmail: mEmail,
            subject: `ClearTrack: ${candidate.firstName} ${candidate.lastName} has cleared security`,
            body: emailTemplate('Candidate Cleared', `
              <p>Hi ${manager.name || 'there'},</p>
              <p>The following candidate has <strong>cleared security</strong>:</p>
              <ul>
                <li><strong>Candidate:</strong> ${candidate.firstName} ${candidate.lastName}</li>
                <li><strong>Contract:</strong> ${candidate.contractName || 'N/A'}</li>
                <li><strong>Clearance:</strong> ${candidate.clearanceRequired || 'N/A'}</li>
              </ul>
            `),
          });
          await prisma.autoEmail.create({
            data: { candidateId: id, triggerEvent: 'candidate_cleared', toEmail: mEmail, subject: 'Candidate Cleared', body: 'Notification sent', platformResponse: clearedRes.platformResponse ?? null },
          });
        }
      } catch (e) {
        console.error('candidate_cleared manager email failed:', e);
      }
      // Push alert: one per EVENT (not per recipient). Best effort — never
      // blocks. G3: no clearance level or contract name on the shared topic.
      // R-S1 KNOWN LIMITATION: shared topic, no per-recipient resolution —
      // candidate_mutes cannot apply to this push.
      await sendPush({
        event: 'candidate_cleared',
        candidateName: `${candidate.firstName} ${candidate.lastName}`,
        clickUrl: `${process.env.NEXTAUTH_URL || 'https://cleartrack.abacusai.app'}/candidates/${id}`,
      });
    }

    const { ipAddress, userAgent } = getRequestMeta(request);

    if (setArchivedAt !== undefined) {
      await logAuditEvent({
        userId: user.id, userEmail: user.email, userName: user.name,
        action: setArchivedAt ? 'candidate_archived' : 'candidate_unarchived',
        details: JSON.stringify({ candidateId: id, name: `${candidate.firstName} ${candidate.lastName}` }),
        ipAddress, userAgent,
      });
    }

    // Phase 22A: dedicated audit row for a personType conversion — before/after
    // values are authorized for THIS action only. No email, no push.
    if (personTypeChange) {
      await logAuditEvent({
        userId: user.id, userEmail: user.email, userName: user.name,
        action: 'candidate_type_changed',
        details: JSON.stringify({
          candidateId: id,
          name: `${candidate.firstName} ${candidate.lastName}`,
          from: personTypeChange.from,
          to: personTypeChange.to,
        }),
        ipAddress, userAgent,
      });
    }

    // Phase 44 §2 (F-1): names-only audit enrichment. A milestone-only PATCH
    // used to log changes: [] — now 'clearanceMilestones' is named, the
    // destructured flags are named when true, and a LABEL-LEVEL diff is
    // attached ({dated, undated, added, removed} — labels only, never values).
    // oldByLabel is built once here and reused by the timer audit below.
    type MilestoneAuditFields = { label?: string; date?: string; timed?: boolean; timerStartedAt?: string; timerEndDate?: string; timerCompletedAt?: string };
    const oldByLabel = new Map<string, MilestoneAuditFields>(
      (Array.isArray(candidate.clearanceMilestones) ? (candidate.clearanceMilestones as unknown as MilestoneAuditFields[]) : [])
        .filter((m) => m && typeof m.label === 'string')
        .map((m) => [m.label as string, m])
    );
    const changeNames: string[] = Object.keys({ ...updateFields, ...dateFields });
    let milestoneDiff: { dated: string[]; undated: string[]; added: string[]; removed: string[] } | undefined;
    // Phase 55 (option b): per-label facts for ADDED entries only — the
    // Activity feed derives "recorded a … action" rows from candidate_updated /
    // candidate_status_changed and needs the entry's own date (for the
    // backdated "dated YYYY-MM-DD" clause) and its timed flag. Additive key
    // beside milestoneDiff (which stays labels-only, unchanged). Removals keep
    // the label list — a removed entry has no forward date to report.
    let addedEntries: { label: string; date: string; timed: boolean }[] | undefined;
    if (clearanceMilestones !== undefined) {
      changeNames.push('clearanceMilestones');
      const hasDate = (m?: MilestoneAuditFields) => typeof m?.date === 'string' && m.date.trim().length > 0;
      const newByLabel = new Map<string, MilestoneAuditFields>(
        (Array.isArray(clearanceMilestones) ? (clearanceMilestones as MilestoneAuditFields[]) : [])
          .filter((m) => m && typeof m.label === 'string')
          .map((m) => [m.label as string, m])
      );
      milestoneDiff = { dated: [], undated: [], added: [], removed: [] };
      addedEntries = [];
      for (const [label, m] of newByLabel) {
        const before = oldByLabel.get(label);
        if (!before) {
          milestoneDiff.added.push(label);
          if (hasDate(m)) milestoneDiff.dated.push(label);
          addedEntries.push({ label, date: hasDate(m) ? String(m.date).trim().slice(0, 10) : '', timed: m.timed === true });
          continue;
        }
        if (hasDate(m) && (!hasDate(before) || before.date !== m.date)) milestoneDiff.dated.push(label);
        else if (!hasDate(m) && hasDate(before)) milestoneDiff.undated.push(label);
      }
      for (const label of oldByLabel.keys()) {
        if (!newByLabel.has(label)) milestoneDiff.removed.push(label);
      }
    }
    if (markCleared === true) changeNames.push('markCleared');
    if (clearedDateParsed !== undefined) changeNames.push('clearedDate');
    if (markAllFormsReceived === true) changeNames.push('markAllFormsReceived');
    if (markFormReceived) changeNames.push('markFormReceived');

    // Phase 49 (ANOMALY 1, option a): the old test `updateFields.status` was dead —
    // a raw body status is inert (the resolver decides), so
    // candidate_status_changed never fired. Now the ONE audit row for this PATCH
    // is candidate_status_changed when the resolved status differs from the
    // stored status (from/to are status enum names, not PII), otherwise
    // candidate_updated. One row per PATCH — no double audit; resolver untouched.
    const statusChanged = newStatus !== candidate.status;
    if (statusChanged) changeNames.push('status');
    const auditAction = statusChanged ? 'candidate_status_changed' : 'candidate_updated';
    const patchAuditId = await logAuditEvent({
      userId: user.id, userEmail: user.email, userName: user.name,
      action: auditAction,
      details: JSON.stringify({
        candidateId: id,
        changes: changeNames,
        ...(statusChanged ? { status: { from: candidate.status, to: newStatus } } : {}),
        ...(milestoneDiff ? { milestoneDiff } : {}),
        ...(addedEntries && addedEntries.length > 0 ? { addedEntries } : {}),
      }),
      ipAddress, userAgent,
    });

    // Phase 57: action_recorded emitter for ADDED record-only / custom labels.
    // Cycle labels are skipped (LABEL_MIGRATION → MILESTONE_CYCLE_EVENT_KEYS,
    // the Phase 55 feed rule) — /milestone-events POST is their sole emitter.
    // Removals, date edits and timer-only PATCHes emit nothing. Enqueue only.
    // Phase 73 §A5: on employee records the only reachable added entries are
    // the two Security Documents dates, and they emit nothing (no queue row,
    // no email) — the employee stays outside every notification path here.
    const emitEntries = candidate.personType === 'employee'
      ? []
      : (addedEntries || []).filter((e) => !MILESTONE_CYCLE_EVENT_KEYS[LABEL_MIGRATION[e.label] || e.label]);
    let actionNotification: ActionNotification | null = null; // Phase 65 §3
    if (patchAuditId != null && emitEntries.length > 0) {
      try {
        const enq = await enqueueActionRecorded({ candidateId: id, auditId: patchAuditId, sender: { id: user.id, email: user.email } });
        actionNotification = toActionNotification(enq); // Phase 65 §3
      } catch (enqueueErr) {
        console.error('action_recorded enqueue error (non-fatal):', enqueueErr);
      }
    }

    // Phase 20 Fix 1: a Timed Milestone "Send" only stamps timerStartedAt via
    // this PATCH (in-app only, no email) — so the activity feed had nothing to
    // show for it. Detect each timer-start transition (no timerStartedAt
    // before, one now) and write one audit row per started timer; the
    // Conversation feed derives a "started a timer" event from it.
    if (clearanceMilestones !== undefined) {
      try {
        // Phase 44 §2: oldByLabel hoisted above (shared with the F-1 diff).
        type TimerFields = MilestoneAuditFields;
        const newEntries: TimerFields[] = Array.isArray(clearanceMilestones) ? clearanceMilestones : [];
        for (const m of newEntries) {
          if (!m || typeof m.label !== 'string') continue;
          const before = oldByLabel.get(m.label);
          const startedNow = typeof m.timerStartedAt === 'string' && m.timerStartedAt.trim().length > 0;
          const startedBefore = typeof before?.timerStartedAt === 'string' && before.timerStartedAt.trim().length > 0;
          if (startedNow && !startedBefore) {
            await logAuditEvent({
              userId: user.id, userEmail: user.email, userName: user.name,
              action: 'milestone_timer_started',
              details: JSON.stringify({
                candidateId: id,
                label: m.label,
                timerEndDate: typeof m.timerEndDate === 'string' ? m.timerEndDate : '',
              }),
              ipAddress, userAgent,
            });
          }
          // Phase 20 Fix 2: "Action complete" stops a started timer by stamping
          // timerCompletedAt (in-app only — no email/push). Detect the
          // transition and write one audit row; the Conversation feed derives
          // a green-check "action complete" event from it.
          const completedNow = typeof m.timerCompletedAt === 'string' && m.timerCompletedAt.trim().length > 0;
          const completedBefore = typeof before?.timerCompletedAt === 'string' && before.timerCompletedAt.trim().length > 0;
          if (completedNow && !completedBefore) {
            await logAuditEvent({
              userId: user.id, userEmail: user.email, userName: user.name,
              action: 'milestone_timer_completed',
              details: JSON.stringify({
                candidateId: id,
                label: m.label,
                timerEndDate: typeof m.timerEndDate === 'string' ? m.timerEndDate : '',
              }),
              ipAddress, userAgent,
            });
          }
        }
      } catch (e) {
        console.error('Failed to audit milestone timer start/complete:', e);
      }
    }

    // Phase 65 §3: `actionNotification` is a sibling key, present ONLY when the
    // action_recorded enqueue ran. The client strips it before applyCandidateUpdate.
    return NextResponse.json(actionNotification ? { ...updated, actionNotification } : updated);
  } catch (error: any) {
    console.error('Update candidate error:', error);
    return NextResponse.json({ error: 'Failed to update candidate' }, { status: 500 });
  }
}

export async function DELETE(request: Request, { params }: { params: { id: string } }) {
  const auth = await requireUser();
  if (auth.response) return auth.response;
  const user = auth.user;

  try {
    const id = await resolveCandidateId(params?.id ?? '');
    if (!id) return NextResponse.json({ error: 'Not found' }, { status: 404 });

    // Delete is admin-only (§3.1 / §10.1) and requires edit-level access.
    const access = await requireCandidateAccess(user, id);
    if (user.role !== 'admin' || access !== 'edit') return forbidden();

    const candidate = await prisma.candidate.findUnique({ where: { id } });
    if (!candidate) return NextResponse.json({ error: 'Not found' }, { status: 404 });
    if (candidate.deletedAt) return NextResponse.json({ error: 'Already deleted' }, { status: 409 });

    // Soft delete: record stays for 90 days; admins can restore.
    await prisma.candidate.update({ where: { id }, data: { deletedAt: new Date() } });

    const { ipAddress, userAgent } = getRequestMeta(request);
    await logAuditEvent({
      userId: user.id, userEmail: user.email, userName: user.name,
      action: 'candidate_deleted',
      details: JSON.stringify({ candidateId: id, name: `${candidate.firstName} ${candidate.lastName}`, softDelete: true }),
      ipAddress, userAgent,
    });

    return NextResponse.json({ success: true });
  } catch (error: any) {
    console.error('Delete candidate error:', error);
    return NextResponse.json({ error: 'Failed to delete candidate' }, { status: 500 });
  }
}