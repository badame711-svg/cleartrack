export const dynamic = 'force-dynamic';
import { NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { requireUser, stripInternalFields } from '@/lib/access';
import { forbidden, isSecurityOrAdmin } from '@/lib/auth-guard';
import { parseIntakeInput } from '@/lib/intake';
import { buildPersonnelRows } from '@/lib/candidate-personnel';
import { sendNotificationEmail, emailTemplate } from '@/lib/send-email';
import { sendPush } from '@/lib/push';
import { isMuted } from '@/lib/notifications/mute';
import { logAuditEvent, getRequestMeta } from '@/lib/audit-log';
import { normalizeClearance } from '@/lib/normalize-clearance';
import { geocodeLocation } from '@/lib/geocode';
import { sanitizeFreeText } from '@/lib/sanitize';
import { formatDate } from '@/lib/format';
import { titleCasePersonnelJson } from '@/lib/candidate-personnel';
import { isRecruiterEligible } from '@/lib/permissions';
import { buildConversationEventsBatch } from '@/lib/conversation-feed';
// Phase 42: READ-ONLY preview helpers. Used in GET only — POST below never
// reads the preview signal.
import { getPreviewRole, getPreviewScope, previewListConstraint } from '@/lib/preview-role-server';

// Phase 4A §7.3b: default security docs auto-seeded on create so the progress
// denominator is real from day one. Names match SEC_DOC_OPTIONS in the detail UI.
const DEFAULT_SECURITY_DOCS = [
  'Initial Security Training',
  'CE Forms',
  'Form 4311',
  'Briefed to Program - 4414 sent',
].map((name) => ({ name, sentDate: '', dueDate: '', receivedDate: '', status: '' }));

export async function GET(request: Request) {
  const auth = await requireUser();
  if (auth.response) return auth.response;
  const user = auth.user;
  // Phase 42 §5: role preview (admin only; cookie ignored for every other real
  // role). Applied to the RESPONSE as additional constraints ANDed onto the
  // admin's own where + the 'view' strip level. It can only shrink the result.
  const preview = getPreviewRole(user.role);
  // Phase 42B §1/§2: data scope. 'their' = enforced scoping (below); 'all' =
  // layout only — NO narrowing of the record set, but the 'view' strip level
  // still applies. Never widens beyond the admin's own where.
  const scope = getPreviewScope(preview);
  const enforced = preview !== null && scope === 'their';

  try {
    const { searchParams } = new URL(request.url);
    const status = searchParams.get('status');
    const filter = searchParams.get('filter');
    // Phase 4A §7.2c: server-side pagination when ?page= is present. Legacy
    // callers (share view, deleted section) that omit ?page keep the plain
    // array response shape.
    const pageParam = searchParams.get('page');
    const paginated = pageParam !== null;
    const page = Math.max(1, parseInt(pageParam || '1', 10) || 1);
    const pageSize = 25;
    const search = (searchParams.get('search') || '').trim();
    // Phase 22B B.3/B.4: list type split. Every list is candidate-only unless
    // ?type=employee is requested. The employees list is walled to
    // admin/security/manager — recruiters get 403 (structural exclusion).
    const typeParam = searchParams.get('type');
    if (typeParam !== null && typeParam !== 'candidate' && typeParam !== 'employee') {
      return NextResponse.json({ error: 'Invalid type' }, { status: 400 });
    }
    const listType: 'candidate' | 'employee' = typeParam === 'employee' ? 'employee' : 'candidate';
    if (listType === 'employee' && user.role === 'recruiter') return forbidden();
    // Phase 42: recruiter preview gets the recruiter's 403 on the employees list
    // (Phase 42B §3: only in 'their data' mode — 'all records' renders the
    // admin's employee rows in recruiter chrome with an inline note client-side).
    if (listType === 'employee' && preview === 'recruiter' && enforced) return forbidden();
    let where: any = { personType: listType };
    if (status && status !== 'all') {
      where.status = status;
    }

    // Soft-delete visibility: everyone sees non-deleted records by default;
    // only admins may list deleted ones via ?filter=deleted.
    // Phase 4A §7.2d (archived ruling): archived candidates are OUT of the
    // default list for everyone. Admin/security may list them via
    // ?filter=archived (edit-level, like the admin Deleted filter).
    if (filter === 'deleted') {
      if (user.role !== 'admin') return forbidden();
      if (preview) return forbidden(); // Phase 42: previewed roles cannot list deleted
      where.deletedAt = { not: null };
    } else if (filter === 'archived') {
      if (!isSecurityOrAdmin(user.role)) return forbidden();
      if (preview) return forbidden(); // Phase 42: previewed roles cannot list archived
      where.deletedAt = null;
      where.archivedAt = { not: null };
    } else {
      where.deletedAt = null;
      where.archivedAt = null;
    }

    if (search) {
      where.AND = [
        ...(where.AND || []),
        {
          OR: [
            { firstName: { contains: search, mode: 'insensitive' } },
            { lastName: { contains: search, mode: 'insensitive' } },
            { preferredName: { contains: search, mode: 'insensitive' } },
            { contractName: { contains: search, mode: 'insensitive' } },
            { location: { contains: search, mode: 'insensitive' } },
          ],
        },
      ];
    }

    // Phase 1A scoping: recruiters AND managers are scoped via candidate_personnel
    // (userId match OR email match — emails are stored lowercased, so comparing
    // against the lowercased user email is case-insensitive). The legacy
    // assignments table remains as a recruiter fallback this release.
    const emailLower = (user.email || '').toLowerCase();
    if (user.role === 'recruiter') {
      // Phase 32: view_all_candidates bypasses assignment scoping (still candidate-only).
      if (!user.permissions.includes('view_all_candidates')) {
        where.OR = [
          { personnelEntries: { some: { role: 'recruiter', OR: [{ userId: user.id }, { email: emailLower }] } } },
          { assignments: { some: { recruiterId: user.id } } },
        ];
      }
      // Phase 22A read boundary: recruiters see ZERO employee rows. The
      // top-level filter ANDs with the OR above, so BOTH arms require
      // personType='candidate'. (Redundant with the 22B listType default —
      // kept as defense-in-depth; ?type=employee is already 403 above.)
      where.personType = 'candidate';
    }
    if (user.role === 'manager') {
      where.personnelEntries = { some: { role: 'manager', OR: [{ userId: user.id }, { email: emailLower }] } };
    }
    // Phase 42 §5: preview scoping is ADDITIVE — pushed into where.AND so it can
    // only intersect with (never replace) the constraints already built above.
    // Phase 42B: only in 'their data' scope; 'all records' adds nothing here.
    if (preview && enforced) {
      where.AND = [...(where.AND || []), previewListConstraint(preview, user)];
    }

    // Auto-purge: exclude candidates cleared more than 2 years ago
    const twoYearsAgo = new Date();
    twoYearsAgo.setFullYear(twoYearsAgo.getFullYear() - 2);
    where.NOT = {
      ...(where.NOT || {}),
      AND: [
        { status: 'cleared' },
        { clearedAt: { lt: twoYearsAgo } },
      ],
    };

    // Phase 4A §7.2b: stable sort by last activity (computed on load; the
    // client keeps row order stable for the session).
    const [candidates, total] = await Promise.all([
      prisma.candidate.findMany({
        where,
        include: {
          assignments: { include: { recruiter: { select: { id: true, name: true, email: true } } } },
          createdBy: { select: { id: true, name: true } },
          messages: { orderBy: { createdAt: 'asc' } },
        },
        orderBy: paginated
          ? [{ lastActivityAt: 'desc' }, { id: 'desc' }]
          : { updatedAt: 'desc' },
        ...(paginated ? { skip: (page - 1) * pageSize, take: pageSize } : {}),
      }),
      paginated ? prisma.candidate.count({ where }) : Promise.resolve(0),
    ]);

    const result = candidates ?? [];

    // Compute per-user unread message counts
    const candidateIds = result.map((c: any) => c.id);
    const readStatuses = candidateIds.length > 0
      ? await prisma.messageReadStatus.findMany({
          where: { userId: user.id, candidateId: { in: candidateIds } },
        })
      : [];
    const readMap = new Map(readStatuses.map((rs: any) => [rs.candidateId, rs.lastReadAt]));

    // Phase 16 (Fix 3 / R-AC): the status-view expander shows an ACTIVITY count
    // and preview that must MATCH the read-only conversation feed
    // (feed = human messages + derived lifecycle events). Sourcing this from a
    // per-row fetch would be N+1 on a page of up to 25 candidates, so the whole
    // page's events are derived in ONE batched call (bounded query count, not
    // per candidate) and merged with the already-loaded messages below.
    const feedMap = candidateIds.length > 0
      ? await buildConversationEventsBatch(candidateIds)
      : new Map<number, any[]>();

    const enriched = result.map((c: any) => {
      const lastReadAt = readMap.get(c.id);
      const msgs: any[] = Array.isArray(c.messages) ? c.messages : [];
      // Count messages NOT sent by this user that arrived after lastReadAt.
      // A user never gets an unread badge for their own messages.
      const unreadCount = msgs.filter((m: any) => {
        if ((m.senderEmail || '').toLowerCase() === user.email.toLowerCase()) return false;
        if (!lastReadAt) return true; // never read = all messages are unread
        return new Date(m.createdAt) > new Date(lastReadAt);
      }).length;

      // Unified activity count/preview — identical composition + sort to the
      // conversation feed endpoint (messages.length + events.length; ascending,
      // with events tie-breaking BEFORE messages at the same instant). Events
      // carry no internal-only fields, so this is safe at 'view' access.
      const events: any[] = feedMap.get(c.id) ?? [];
      const activityCount = msgs.length + events.length;
      const items = [
        ...msgs.map((m: any) => ({ at: new Date(m.createdAt).toISOString(), isMessage: true, item: m })),
        ...events.map((e: any) => ({ at: e.at as string, isMessage: false, item: e })),
      ].sort((a, b) => {
        if (a.at !== b.at) return a.at < b.at ? -1 : 1;
        return (a.isMessage ? 1 : 0) - (b.isMessage ? 1 : 0);
      });
      const last = items.length > 0 ? items[items.length - 1] : null;
      let activityPreview: any = null;
      if (last) {
        if (last.isMessage) {
          const body = typeof last.item.body === 'string' ? last.item.body : '';
          activityPreview = {
            isMessage: true,
            at: last.at,
            actor: last.item.senderName || null,
            primary: 'posted an update',
            secondary: body.length > 140 ? body.slice(0, 140) + '…' : body,
          };
        } else {
          activityPreview = {
            isMessage: false,
            at: last.at,
            actor: last.item.actor || null,
            primary: last.item.phrase,
            secondary: last.item.detail || null,
          };
        }
      }

      // Internal-only fields (justification, specialContingency, notes) are
      // stripped for recruiters/managers — same rule as the detail endpoint.
      const stripped = stripInternalFields({ ...c, _unreadMessageCount: unreadCount }, isSecurityOrAdmin(user.role) && !preview ? 'edit' : 'view');
      return { ...stripped, activityCount, activityPreview };
    });

    if (paginated) {
      return NextResponse.json({ candidates: enriched, total, page, pageSize });
    }
    return NextResponse.json(enriched);
  } catch (error: any) {
    console.error('Get candidates error:', error);
    return NextResponse.json({ error: 'Failed to fetch candidates' }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const auth = await requireUser();
  if (auth.response) return auth.response;
  const user = auth.user;
  if (!isSecurityOrAdmin(user.role)) return forbidden();

  try {
    const body = await request.json();
    let {
      firstName, lastName, preferredName, emailPersonal, phone,
      contractName, businessUnit, clearanceRequired, clearanceUpgrade,
      internalTitle, externalTitle, startDate, location,
      manager, timesheetApprover, processingType, specialContingency, notes, justification,
      formsList, recruiterIds, personnel, personType,
      intakeDate: intakeDateRaw, // Phase 47: optional; absent/blank → null (reads default to created_at)
    } = body ?? {};
    const intakeParsed = parseIntakeInput(intakeDateRaw);
    if (intakeParsed === 'invalid') {
      return NextResponse.json({ error: 'Invalid intake date' }, { status: 400 });
    }

    // C.1 (24C): sanitize staff-entered free text at the write path (strips
    // control characters, trims). Enumerated fields only — emailPersonal is
    // regex-validated below, clearances also pass through normalizeClearance,
    // dates/arrays/JSON are typed elsewhere.
    const sanitize = (v: any) => (typeof v === 'string' ? sanitizeFreeText(v) : v);
    firstName = sanitize(firstName);
    lastName = sanitize(lastName);
    preferredName = sanitize(preferredName);
    phone = sanitize(phone);
    contractName = sanitize(contractName);
    businessUnit = sanitize(businessUnit);
    clearanceRequired = sanitize(clearanceRequired);
    clearanceUpgrade = sanitize(clearanceUpgrade);
    internalTitle = sanitize(internalTitle);
    externalTitle = sanitize(externalTitle);
    location = sanitize(location);
    manager = sanitize(manager);
    timesheetApprover = sanitize(timesheetApprover);
    processingType = sanitize(processingType);
    specialContingency = sanitize(specialContingency);
    notes = sanitize(notes);
    justification = sanitize(justification);

    // Phase 22B B.2: intake type. Only 'candidate' | 'employee' accepted.
    // Defense-in-depth: any non-admin/security role is already forbidden above,
    // but the type is still forced to 'candidate' unless the caller is
    // admin/security AND explicitly chose 'employee'.
    if (personType !== undefined && personType !== 'candidate' && personType !== 'employee') {
      return NextResponse.json({ error: 'Invalid personType' }, { status: 400 });
    }
    const effectivePersonType: 'candidate' | 'employee' =
      personType === 'employee' && isSecurityOrAdmin(user.role) ? 'employee' : 'candidate';

    if (!firstName || !lastName) {
      return NextResponse.json({ error: 'First name and last name are required' }, { status: 400 });
    }

    // Phase 6A §7: personal email is required going forward (no backfill of
    // existing records — this only gates NEW intakes).
    const emailTrimmed = String(emailPersonal || '').trim();
    if (!emailTrimmed) {
      return NextResponse.json({ error: 'Personal email is required' }, { status: 400 });
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailTrimmed)) {
      return NextResponse.json({ error: 'Personal email is not a valid email address' }, { status: 400 });
    }

    // Build recruiter assignments: use recruiterIds if provided (legacy), or match personnel.recruiters by email
    let assignmentRecruiterIds: number[] = recruiterIds ?? [];
    if ((!assignmentRecruiterIds || assignmentRecruiterIds.length === 0) && personnel?.recruiters?.length > 0) {
      const recruiterEmails = personnel.recruiters.map((r: any) => r.email?.toLowerCase()).filter(Boolean);
      if (recruiterEmails.length > 0) {
        // Phase 46: role='recruiter' OR effective act_as_recruiter
        // (isRecruiterEligible mirrors getUserPermissions exactly).
        // Phase 65d (owner ruling): account state is NOT consulted — every listed
        // recruiter address is matched and notified.
        const matchedUsers = await prisma.user.findMany({
          where: { email: { in: recruiterEmails } },
          select: { id: true, role: true, permissions: true },
        });
        assignmentRecruiterIds = matchedUsers.filter(isRecruiterEligible).map((u) => u.id);
      }
    }

    const coords = location ? await geocodeLocation(location) : null;
    // §7.3c: record geocode outcome; null when no location was given.
    const geocodeStatus = location ? (coords ? 'ok' : 'failed') : null;
    const personnelJson = titleCasePersonnelJson(personnel);

    // Phase 1A write-through: create the candidate (personnel JSON + assignments
    // mirror) AND its candidate_personnel rows in one transaction.
    const candidate = await prisma.$transaction(async (tx) => {
      const created = await tx.candidate.create({
      data: {
        firstName,
        lastName,
        preferredName: preferredName || null,
        emailPersonal: emailTrimmed,
        phone: phone || null,
        contractName: contractName || null,
        businessUnit: businessUnit || null,
        clearanceRequired: normalizeClearance(clearanceRequired) || null,
        clearanceUpgrade: normalizeClearance(clearanceUpgrade) || null,
        internalTitle: internalTitle || null,
        externalTitle: externalTitle || null,
        startDate: startDate && !isNaN(new Date(startDate).getTime()) ? new Date(startDate) : null,
        intakeDate: intakeParsed ?? null,
        location: location || null,
        latitude: coords?.lat ?? null,
        longitude: coords?.lng ?? null,
        geocodeStatus,
        manager: manager || null,
        timesheetApprover: timesheetApprover || null,
        processingType: processingType || null,
        specialContingency: specialContingency || null,
        notes: notes || null,
        justification: justification || null,
        personnel: personnelJson,
        formsList: formsList ?? [],
        formsReceived: [],
        securityDocs: DEFAULT_SECURITY_DOCS,
        personType: effectivePersonType,
        status: 'new',
        createdById: user.id,
        assignments: {
          create: assignmentRecruiterIds.map((rid: number) => ({ recruiterId: rid })),
        },
      },
      include: {
        assignments: { include: { recruiter: { select: { id: true, name: true, email: true } } } },
      },
      });

      const personnelRows = await buildPersonnelRows(created.id, personnelJson, tx as any);
      if (personnelRows.length > 0) {
        await tx.candidatePersonnel.createMany({ data: personnelRows, skipDuplicates: true });
      }

      return created;
    });

    // Phase 14 Fix A: candidates are created as 'new'. The unconditional
    // overwrite to forms_sent that used to live here is deleted — status now
    // advances only when the "Security documents sent to candidate." milestone
    // is dated (resolved server-side by lib/candidate-status.ts in PATCH).

    // Build professional email content for new candidate notification
    const createdByName = user.name || user.email;
    const securityEntries = (personnelJson?.security ?? []).filter((s: any) => s?.email);
    const assignedToName = securityEntries.map((s: any) => s?.name).filter(Boolean).join(', ') || 'Unassigned';
    // Get recruiter names from assignments first, fall back to personnel.recruiters
    const recruiterNames = (candidate?.assignments ?? [])
      .map((a: any) => a?.recruiter?.name)
      .filter(Boolean)
      .join(', ')
      || (personnel?.recruiters ?? [])
        .map((r: any) => r?.name)
        .filter(Boolean)
        .join(', ')
      || 'None';
    const candidateFullName = `${firstName} ${lastName}`;
    const startDateFormatted = startDate
      ? formatDate(startDate)
      : 'TBD';

    // Helper: 3-column row for the email table
    const lbl = (isLast = false) =>
      `padding: 6px 10px; font-size: 13px; color: #6b7280; font-weight: 600; white-space: nowrap; width: 1%;${isLast ? '' : ' border-bottom: 1px solid #f3f4f6;'}`;
    const val = (isLast = false) =>
      `padding: 6px 4px 6px 0; font-size: 13px; color: #1E2A45; font-weight: 500;${isLast ? '' : ' border-bottom: 1px solid #f3f4f6;'}`;

    // Build rows — 3 pairs per row
    const detailRows = `
      <tr>
        <td style="${lbl()}">Candidate:</td><td style="${val()}">${candidateFullName}</td>
        <td style="${lbl()}">Contract:</td><td style="${val()}">${contractName || 'N/A'}</td>
        <td style="${lbl()}">Title:</td><td style="${val()}">${internalTitle || 'N/A'}</td>
      </tr>
      <tr>
        <td style="${lbl()}">Location:</td><td style="${val()}">${location || 'TBD'}</td>
        <td style="${lbl()}">Start Date:</td><td style="${val()}">${startDateFormatted}</td>
        <td style="${lbl()}">Business Unit:</td><td style="${val()}">${businessUnit || 'N/A'}</td>
      </tr>
      ${clearanceRequired ? `<tr>
        <td style="${lbl()}">Clearance:</td><td colspan="5" style="${val()}">${clearanceRequired}${clearanceUpgrade ? ` → ${clearanceUpgrade}` : ''}</td>
      </tr>` : ''}
      <tr>
        <td style="${lbl(true)}">Created By:</td><td style="${val(true)}">${createdByName}</td>
        <td style="${lbl(true)}">Assigned To:</td><td style="${val(true)}">${assignedToName}</td>
        <td style="${lbl(true)}">Recruiter(s):</td><td style="${val(true)}">${recruiterNames}</td>
      </tr>`;

    // Phase 22B B.6.4: employee intakes use employee wording in the email.
    const personNoun = effectivePersonType === 'employee' ? 'employee' : 'candidate';
    const personNounCap = effectivePersonType === 'employee' ? 'Employee' : 'Candidate';
    const newCandidateEmailBody = emailTemplate(`New ${personNounCap} Intake`, `
      <p style="font-size: 14px; color: #1E2A45; font-weight: 600; margin: 0 0 12px 0;">
        A new ${personNoun} has been added to the ClearTrack pipeline.
      </p>

      <table width="100%" cellpadding="0" cellspacing="0" style="border: 1px solid #e5e7eb; border-radius: 8px; overflow: hidden;">
        ${detailRows}
      </table>

      <p style="font-size: 12px; color: #9ca3af; margin: 14px 0 0 0;">
        Log in to ClearTrack to view full details and manage their clearance process.
      </p>
    `);

    // Send notification to assigned recruiters.
    // Phase 22B B.6.4: recruiter recipients are excluded from create-time
    // emails when the row is created as an employee (recipient wall).
    // R-S1: system-triggered ambient send — honours the recipient's mute row.
    // Unlinked recipients / the candidate's personal email have no mute row
    // and are unaffected.
    const creatorEmailLower = (user.email || '').toLowerCase();
    for (const assignment of (effectivePersonType === 'employee' ? [] : candidate?.assignments ?? [])) {
      const recruiter = assignment?.recruiter;
      // Phase 65d (owner ruling): account state is NOT consulted — every listed address is notified.
      // Phase 46 (A-2): never notify the creator about their own action — same
      // sender exclusion as enqueueMessageNotifications (id OR lowercase email).
      if (recruiter && (recruiter.id === user.id || (recruiter.email || '').toLowerCase() === creatorEmailLower)) continue;
      if (recruiter?.email) {
        if (await isMuted(candidate.id, { userId: recruiter.id, email: recruiter.email })) continue;
        const addedRes = await sendNotificationEmail({
          notificationId: process.env.NOTIF_ID_CANDIDATE_ADDED_RECRUITER_NOTIFICATION || '',
          recipientEmail: recruiter.email,
          subject: `ClearTrack: New Candidate – ${candidateFullName}`,
          body: newCandidateEmailBody,
        });

        await prisma.autoEmail.create({
          data: {
            candidateId: candidate.id,
            triggerEvent: 'candidate_added_recruiter',
            toEmail: recruiter.email,
            subject: `New Candidate – ${candidateFullName}`,
            body: 'Recruiter notified of new candidate',
            platformResponse: addedRes.platformResponse ?? null,
          },
        });
      }
    }

    // Phase 4A §7.3a: security is now multi-select — notify EVERY assigned
    // security user (previously only the first entry was notified).
    const notifiedSecurity = new Set<string>();
    for (const sec of securityEntries) {
      const secEmail = String(sec.email).toLowerCase();
      if (notifiedSecurity.has(secEmail)) continue;
      notifiedSecurity.add(secEmail);
      if (await isMuted(candidate.id, { email: secEmail })) continue; // R-S1
      const addedRes = await sendNotificationEmail({
        notificationId: process.env.NOTIF_ID_CANDIDATE_ADDED_RECRUITER_NOTIFICATION || '',
        recipientEmail: sec.email,
        subject: `ClearTrack: New ${personNounCap} – ${candidateFullName}`,
        body: newCandidateEmailBody,
      });

      await prisma.autoEmail.create({
        data: {
          candidateId: candidate.id,
          triggerEvent: 'candidate_added_assigned',
          toEmail: sec.email,
          subject: `New Candidate – ${candidateFullName}`,
          body: 'Assigned security user notified of new candidate',
          platformResponse: addedRes.platformResponse ?? null,
        },
      });
    }

    // Push alert: one per EVENT (recruiters + security get emails above; the
    // shared topic gets a single push). Best effort — never blocks.
    // Phase 22B B.6.4: suppressed when the row is created as an employee —
    // the shared topic must never announce employee rows (interim rule).
    // R-S1 KNOWN LIMITATION: this push goes to a shared ntfy topic with no
    // per-recipient resolution, so candidate_mutes cannot apply — a staff
    // member who mutes a record still receives the push.
    if (effectivePersonType !== 'employee') {
      await sendPush({
        event: 'candidate_added',
        candidateName: candidateFullName,
        clickUrl: `${process.env.NEXTAUTH_URL || 'https://cleartrack.abacusai.app'}/candidates/${candidate.id}`,
      });
    }

    const { ipAddress, userAgent } = getRequestMeta(request);
    await logAuditEvent({
      userId: user.id, userEmail: user.email, userName: user.name,
      action: 'candidate_created',
      details: JSON.stringify({ candidateId: candidate.id, name: `${firstName} ${lastName}` }),
      ipAddress, userAgent,
    });

    return NextResponse.json(candidate);
  } catch (error: any) {
    console.error('Create candidate error:', error);
    return NextResponse.json({ error: 'Failed to create candidate' }, { status: 500 });
  }
}
