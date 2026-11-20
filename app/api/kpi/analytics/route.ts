export const dynamic = 'force-dynamic';
import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { requireUser } from '@/lib/access';
import { forbidden, userHasPerm } from '@/lib/auth-guard';
import { fiscalQuarter } from '@/lib/format';
import { logAuditEvent, getRequestMeta } from '@/lib/audit-log';
import { effectiveIntake, utcDayStart } from '@/lib/intake';
import { employeeEventLabel } from '@/lib/employee-milestones';
import { securityDocsDates, utcDayFromString } from '@/lib/security-docs-dates';

type Milestone = { date?: string; label?: string; addedBy?: string; eventId?: number | string | null };
type SecDoc = { name?: string; status?: string; dueDate?: string; sentDate?: string; receivedDate?: string };

export async function GET(req: NextRequest) {
  const auth = await requireUser();
  if (auth.response) return auth.response;
  const user = auth.user;
  if (!userHasPerm(user, 'view_analytics')) return forbidden();

  try {
    const { searchParams } = new URL(req.url);
    const from = searchParams.get('from');
    const to = searchParams.get('to');

    const fromDate = from ? new Date(from) : null;
    const toDate = to ? new Date(to + 'T23:59:59.999Z') : null;

    const inRange = (d: Date | null | undefined) => {
      if (!d) return false;
      if (fromDate && d < fromDate) return false;
      if (toDate && d > toDate) return false;
      return true;
    };

    // Fetch every candidate + assignment metadata
    const allCandidatesRaw = await prisma.candidate.findMany({
      where: { deletedAt: null, personType: 'candidate' }, // Phase 22A: analytics are candidate-only
      select: {
        id: true,
        firstName: true,
        lastName: true,
        clearanceRequired: true,
        contractName: true,
        processingType: true,
        status: true,
        createdAt: true,
        intakeDate: true, // Phase 47
        updatedAt: true,
        clearedAt: true,
        clearanceMilestones: true,
        securityDocs: true,
        location: true,
        latitude: true,
        longitude: true,
        geocodeStatus: true,
        assignments: {
          include: { recruiter: { select: { id: true, name: true, email: true } } },
        },
      },
      orderBy: { createdAt: 'asc' },
    });

    // Scope filter: candidate is in range if intake (Phase 47: effectiveIntake =
    // COALESCE(intake_date, created_at)) OR completion falls inside the window
    const candidates = allCandidatesRaw.filter((c) => {
      if (!fromDate && !toDate) return true;
      return inRange(effectiveIntake(c)) || inRange(c.clearedAt);
    });

    // --- Helpers ---
    const normClearance = (c: string | null) => {
      const cl = (c || '').toLowerCase().trim();
      if (cl.includes('ts/sci') || cl.includes('tssci')) return 'TS/SCI';
      if (cl.includes('top secret') || cl === 'ts') return 'Top Secret';
      if (cl.includes('secret')) return 'Secret';
      if (!cl) return 'Unspecified';
      return 'Other';
    };

    const daysBetween = (a: Date | string | null | undefined, b: Date | string | null | undefined) => {
      if (!a || !b) return null;
      const ta = new Date(a).getTime();
      const tb = new Date(b).getTime();
      if (isNaN(ta) || isNaN(tb)) return null;
      const diff = Math.round((tb - ta) / 86400000);
      return diff >= 0 ? diff : null;
    };

    // Phase 78 (owner ruling): every average of days is a mean rounded to one
    // decimal place (the page/export drop a trailing ".0"). null = no data.
    const avg = (arr: number[]) =>
      arr.length === 0 ? null : Math.round((arr.reduce((a, b) => a + b, 0) / arr.length) * 10) / 10;

    // Retained for completionByClearance only (Phase 78 §2.5: no longer rendered).
    const median = (arr: number[]) => {
      if (arr.length === 0) return null;
      const s = [...arr].sort((a, b) => a - b);
      const mid = Math.floor(s.length / 2);
      return s.length % 2 ? s[mid] : Math.round((s[mid - 1] + s[mid]) / 2);
    };

    // Build per-candidate rows
    const rows = candidates.map((c) => {
      const milestones: Milestone[] = Array.isArray(c.clearanceMilestones) ? (c.clearanceMilestones as any) : [];
      const docs: SecDoc[] = Array.isArray(c.securityDocs) ? (c.securityDocs as any) : [];
      const assignees = c.assignments.map((a) => a.recruiter?.name).filter(Boolean).join(', ');
      const intake = effectiveIntake(c);
      const daysToComplete = daysBetween(intake, c.clearedAt);
      const daysActive = c.clearedAt ? null : daysBetween(intake, new Date());
      return {
        id: c.id,
        name: `${c.firstName} ${c.lastName}`,
        clearanceGroup: normClearance(c.clearanceRequired),
        clearanceRequired: c.clearanceRequired,
        contractName: c.contractName,
        status: c.status,
        assignees,
        createdAt: c.createdAt.toISOString(),
        intakeDate: intake.toISOString(), // Phase 47: effective intake (COALESCE)
        clearedAt: c.clearedAt ? c.clearedAt.toISOString() : null,
        updatedAt: c.updatedAt.toISOString(),
        taskCount: milestones.length,
        docCount: docs.length,
        docsReceived: docs.filter((d) => d.receivedDate).length,
        daysToComplete,
        daysActive,
      };
    });

    // --- Overall metrics ---
    const completedRows = rows.filter((r) => r.clearedAt && r.daysToComplete !== null);
    const completionTimes = completedRows.map((r) => r.daysToComplete as number);
    const activeCount = rows.filter((r) => r.status !== 'cleared').length;
    const completeCount = rows.filter((r) => r.status === 'cleared').length;

    // §7.6: average days from security training sent → completed (Phase 78: mean, was median).
    // Phase 72 (owner ruling): the pair is the Timed Actions "Security documents
    // sent to candidate." → "Security documents received by Security." entries
    // (the value the card displays), UTC calendar days; scope, whole-day rule
    // (daysBetween), caption and empty behaviour unchanged.
    const securityTrainingTimes = candidates
      .map((c) => {
        const docs = securityDocsDates(c.clearanceMilestones);
        return daysBetween(utcDayFromString(docs.sent), utcDayFromString(docs.received));
      })
      .filter((d): d is number => d !== null);

    const overall = {
      totalCandidates: rows.length,
      activeCount,
      completeCount,
      avgDaysToComplete: avg(completionTimes),
      avgDaysSecurityTraining: avg(securityTrainingTimes),
      securityTrainingCount: securityTrainingTimes.length,
      avgTasksPerCandidate: rows.length
        ? Math.round((rows.reduce((s, r) => s + r.taskCount, 0) / rows.length) * 10) / 10
        : 0,
    };

    // --- Monthly time series: created vs completed, plus rolling avg days-to-complete ---
    const monthMap: Record<string, { created: number; completed: number; completions: number[] }> = {};
    const monthKey = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    // Phase 79 §3.2: time-bucketed charts are clipped to the selected window. A record
    // enters scope when intake OR cleared date is inside the window, so its OTHER
    // anchor may fall outside it; that anchor is not bucketed here (no month, quarter
    // or FY outside the window). Tiles and non-time charts keep the scope rule.
    for (const r of rows) {
      const created = new Date(r.intakeDate); // Phase 47: effective intake
      if (inRange(created)) {
        const kCreate = monthKey(created);
        if (!monthMap[kCreate]) monthMap[kCreate] = { created: 0, completed: 0, completions: [] };
        monthMap[kCreate].created++;
      }
      if (r.clearedAt && r.daysToComplete !== null && inRange(new Date(r.clearedAt))) {
        const done = new Date(r.clearedAt);
        const kDone = monthKey(done);
        if (!monthMap[kDone]) monthMap[kDone] = { created: 0, completed: 0, completions: [] };
        monthMap[kDone].completed++;
        monthMap[kDone].completions.push(r.daysToComplete);
      }
    }
    const timeSeries = Object.entries(monthMap)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([month, d]) => ({
        month,
        created: d.created,
        completed: d.completed,
        avgDaysToComplete: avg(d.completions),
      }));

    // --- Volume by Quarter / FY / Clearance / Contract / Status ---
    const volumeByQuarter: Record<string, number> = {};
    const volumeByFY: Record<string, number> = {};
    const volumeByClearance: Record<string, number> = {};
    const volumeByContract: Record<string, number> = {};
    const volumeByProcessingType: Record<string, number> = {};
    const statusBreakdown: Record<string, number> = { new: 0, forms_sent: 0, forms_complete: 0, cleared: 0 };
    for (const c of candidates) {
      const d = effectiveIntake(c); // Phase 47
      // §7.6b: fiscal-quarter keys only (FY26 · Q4) — never calendar quarters
      // Phase 79 §3.2: Candidate Volume buckets by intake; a record in scope only via
      // its cleared date (intake outside the window) is not bucketed.
      if (inRange(d)) {
        const fq = fiscalQuarter(d);
        volumeByQuarter[fq.label] = (volumeByQuarter[fq.label] || 0) + 1;
        const fyKey = `FY${String(fq.fy).slice(-2)}`;
        volumeByFY[fyKey] = (volumeByFY[fyKey] || 0) + 1;
      }
      const g = normClearance(c.clearanceRequired);
      volumeByClearance[g] = (volumeByClearance[g] || 0) + 1;
      const ct = (c.contractName || 'Unassigned').trim() || 'Unassigned';
      volumeByContract[ct] = (volumeByContract[ct] || 0) + 1;
      const pt = ((c as any).processingType || 'Not Specified').trim() || 'Not Specified';
      volumeByProcessingType[pt] = (volumeByProcessingType[pt] || 0) + 1;
      const s = (c.status || 'new') as string;
      if (statusBreakdown[s] !== undefined) statusBreakdown[s]++;
    }

    // --- Completion time by clearance group ---
    const byGroup: Record<string, number[]> = {};
    for (const r of completedRows) {
      const g = r.clearanceGroup;
      if (!byGroup[g]) byGroup[g] = [];
      byGroup[g].push(r.daysToComplete as number);
    }
    const completionByClearance = Object.entries(byGroup).map(([group, arr]) => ({
      group,
      avgDays: avg(arr),
      medianDays: median(arr),
      count: arr.length,
    }));

    // --- Distribution histogram of days-to-complete ---
    const buckets = [
      { bucket: '0–30', min: 0, max: 30 },
      { bucket: '31–60', min: 31, max: 60 },
      { bucket: '61–90', min: 61, max: 90 },
      { bucket: '91–120', min: 91, max: 120 },
      { bucket: '121–180', min: 121, max: 180 },
      { bucket: '180+', min: 181, max: Infinity },
    ];
    const completionDistribution = buckets.map((b) => ({
      bucket: b.bucket,
      count: completionTimes.filter((d) => d >= b.min && d <= b.max).length,
    }));

    // --- Task analytics ---
    // Phase 47 §6a: milestone dates are date-only (UTC midnight); compare them
    // against the intake's UTC calendar day, not the intake instant — otherwise
    // a same-day milestone reads negative and is dropped silently. Same-day = 0.
    // Genuinely pre-intake dates are still dropped, but COUNTED and reported.
    // Phase 47 §6b: employee milestone_events (key → catalog label; 'custom' →
    // custom_label) were invisible here — they are unioned in with the
    // candidate clearanceMilestones JSON.
    const taskBucket: Record<string, { count: number; daysFromIntake: number[] }> = {};
    let excludedPreIntake = 0;
    const addTask = (label: string, intake: Date, when: Date | string | null | undefined) => {
      if (!taskBucket[label]) taskBucket[label] = { count: 0, daysFromIntake: [] };
      taskBucket[label].count++;
      if (!when) return;
      const diff = daysBetween(utcDayStart(intake), when);
      if (diff !== null) taskBucket[label].daysFromIntake.push(diff);
      else if (!isNaN(new Date(when).getTime())) excludedPreIntake++;
    };
    for (const c of candidates) {
      const ms: Milestone[] = Array.isArray(c.clearanceMilestones) ? (c.clearanceMilestones as any) : [];
      const intake = effectiveIntake(c);
      for (const m of ms) {
        if (!m?.label) continue;
        // Phase 51: a JSON entry carrying an eventId is the Phase 31 dual-write
        // twin of a milestone_event that is unioned in below — the event row is
        // canonical, so skip the JSON copy. Entries without an eventId are
        // pre-Phase-31 legacy and remain counted.
        if (m.eventId) continue;
        addTask(m.label.trim(), intake, m.date);
      }
    }
    // §6b: live milestone_events on every in-scope candidate record plus every
    // non-deleted employee record (employees are outside the candidate query
    // above). Employee records follow the same scope rule as candidates:
    // in range when effective intake OR clearedAt falls inside the window.
    const inScopeCandidateIds = new Set(candidates.map((c) => c.id));
    const eventRows = await prisma.milestoneEvent.findMany({
      where: { deletedAt: null, candidate: { deletedAt: null } },
      select: {
        key: true,
        customLabel: true,
        eventDate: true,
        candidate: { select: { id: true, personType: true, createdAt: true, intakeDate: true, clearedAt: true } },
      },
    });
    // Phase 74 §2.2: Most Frequent Tasks counts CANDIDATE records only — the
    // employee union of §6b moved to the Employees view (employeeView below).
    let employeeEventCount = 0;
    const employeeTaskBucket: Record<string, number> = {};
    for (const e of eventRows) {
      const rec = e.candidate;
      if (rec.personType === 'employee') {
        const lbl = employeeEventLabel(e).trim();
        employeeTaskBucket[lbl] = (employeeTaskBucket[lbl] || 0) + 1;
        continue;
      }
      if (!inScopeCandidateIds.has(rec.id)) continue;
      employeeEventCount++;
      addTask(employeeEventLabel(e).trim(), effectiveIntake(rec), e.eventDate);
    }
    const taskFrequency = Object.entries(taskBucket)
      .map(([label, data]) => ({
        label,
        count: data.count,
        avgDaysFromIntake: avg(data.daysFromIntake),
      }))
      .sort((a, b) => b.count - a.count);

    // --- Document turnaround ---
    const docBucket: Record<string, {
      sent: number;
      received: number;
      overdue: number;
      turnarounds: number[];
    }> = {};
    const today = new Date();
    for (const c of candidates) {
      const docs: SecDoc[] = Array.isArray(c.securityDocs) ? (c.securityDocs as any) : [];
      for (const d of docs) {
        const name = (d.name || '').trim();
        if (!name) continue;
        if (!docBucket[name]) docBucket[name] = { sent: 0, received: 0, overdue: 0, turnarounds: [] };
        if (d.sentDate) docBucket[name].sent++;
        if (d.receivedDate) docBucket[name].received++;
        const NO_DUE_DATE_DOCS = ['Initial Security Training'];
        const isOverdue = d.dueDate && !d.receivedDate && !NO_DUE_DATE_DOCS.includes(name) && new Date(d.dueDate) < today;
        if (isOverdue) docBucket[name].overdue++;
        if (d.sentDate && d.receivedDate) {
          const diff = daysBetween(d.sentDate, d.receivedDate);
          if (diff !== null) docBucket[name].turnarounds.push(diff);
        }
      }
    }
    const docTurnaround = Object.entries(docBucket)
      .map(([name, d]) => ({
        name,
        sent: d.sent,
        received: d.received,
        overdue: d.overdue,
        avgTurnaroundDays: avg(d.turnarounds),
        pending: Math.max(d.sent - d.received, 0),
      }))
      .sort((a, b) => b.received - a.received);

    // --- Recruiter workload ---
    const recruiterBucket: Record<string, { active: number; complete: number; completionTimes: number[] }> = {};
    for (const c of candidates) {
      if (c.assignments.length === 0) continue;
      const completionDays = daysBetween(effectiveIntake(c), c.clearedAt); // Phase 47
      for (const a of c.assignments) {
        const key = a.recruiter?.name || 'Unknown';
        if (!recruiterBucket[key]) recruiterBucket[key] = { active: 0, complete: 0, completionTimes: [] };
        if (c.status === 'cleared') {
          recruiterBucket[key].complete++;
          if (completionDays !== null) recruiterBucket[key].completionTimes.push(completionDays);
        } else {
          recruiterBucket[key].active++;
        }
      }
    }
    const recruiterWorkload = Object.entries(recruiterBucket)
      .map(([name, d]) => ({
        name,
        active: d.active,
        complete: d.complete,
        total: d.active + d.complete,
        avgDaysToComplete: avg(d.completionTimes),
      }))
      .sort((a, b) => b.total - a.total);

    // Phase 4A §7.1b: shared candidate map on Analytics. Historical scope —
    // includes archived candidates (deletedAt null only), respecting the
    // date-range filter applied above.
    const candidateLocations = candidates
      .filter((c: any) => c.location)
      .map((c: any) => ({
        id: c.id,
        firstName: c.firstName,
        lastName: c.lastName,
        location: c.location,
        latitude: c.latitude,
        longitude: c.longitude,
        geocodeStatus: c.geocodeStatus ?? null,
        clearanceRequired: c.clearanceRequired || 'Unspecified',
        contractName: c.contractName,
      }));

    // ---- Phase 23B: Employee Analytics (D.4) ----
    // Separate query path: the candidate KPIs above are personType='candidate'
    // (Phase 22A); employee eApp-cycle analytics come from eapp_cycles +
    // milestone_events. All-time scope (the from/to filter above is
    // candidate-intake-scoped and does not apply here). Whole-day math on
    // day-level dates. Voided/superseded cycles are EXCLUDED from aggregates
    // but remain visible in the per-employee listing (COMMAND ruling, 23B).
    const allCycles = await prisma.eappCycle.findMany({
      where: { candidate: { deletedAt: null, personType: 'employee' } },
      include: {
        candidate: { select: { id: true, firstName: true, lastName: true } },
        initiatedEvent: { select: { eventDate: true, deletedAt: true } },
        approvedEvent: { select: { eventDate: true, deletedAt: true } },
        finalEvent: { select: { eventDate: true, deletedAt: true } },
      },
      orderBy: { id: 'asc' },
    });

    const wholeDays = (a: Date | null | undefined, b: Date | null | undefined) => {
      if (!a || !b) return null;
      return Math.round((new Date(b).getTime() - new Date(a).getTime()) / 86400000);
    };
    // Phase 78: averages only (one decimal) — medians removed from the response.
    const avgWhole = (xs: number[]) => avg(xs);
    const anchorDate = (e: { eventDate: Date; deletedAt: Date | null } | null) =>
      e && !e.deletedAt ? e.eventDate : null;
    const todayUtc = new Date(new Date().toISOString().slice(0, 10) + 'T00:00:00.000Z');

    const cycleRows = allCycles.map((c) => {
      const initiated = anchorDate(c.initiatedEvent);
      const approved = anchorDate(c.approvedEvent);
      const final = anchorDate(c.finalEvent);
      return {
        id: c.id,
        candidateId: c.candidateId,
        employeeName: `${c.candidate.firstName} ${c.candidate.lastName}`.trim(),
        variant: c.variant as string,
        state: c.state as string,
        initiatedDate: initiated ? initiated.toISOString().slice(0, 10) : null,
        approvedDate: approved ? approved.toISOString().slice(0, 10) : null,
        finalDate: final ? final.toISOString().slice(0, 10) : null,
        seg1Days: wholeDays(initiated, approved),
        seg2Days: wholeDays(approved, final),
        totalDays: wholeDays(initiated, final),
        openAgeDays: c.state === 'open' ? wholeDays(initiated, todayUtc) : null,
      };
    });

    // Aggregates: open + closed cycles only (voided/superseded excluded).
    const aggregable = cycleRows.filter((c) => c.state === 'open' || c.state === 'closed');
    const variants = ['upgrade', 'initial', 'continuous_vetting'] as const;
    const byVariant = variants.map((variant) => {
      const vs = aggregable.filter((c) => c.variant === variant);
      const seg1 = vs.map((c) => c.seg1Days).filter((n): n is number => n !== null);
      const seg2 = vs.map((c) => c.seg2Days).filter((n): n is number => n !== null);
      const total = vs.map((c) => c.totalDays).filter((n): n is number => n !== null);
      return {
        variant,
        count: vs.length,
        closedCount: vs.filter((c) => c.state === 'closed').length,
        openCount: vs.filter((c) => c.state === 'open').length,
        avgSeg1: avgWhole(seg1),
        avgSeg2: avgWhole(seg2),
        avgTotal: avgWhole(total),
      };
    });

    const openCycles = cycleRows
      .filter((c) => c.state === 'open')
      .map((c) => ({ id: c.id, employeeName: c.employeeName, candidateId: c.candidateId, variant: c.variant, initiatedDate: c.initiatedDate, ageDays: c.openAgeDays }));

    // Per-employee listing: ALL cycles, every state visible.
    const employeeCycleMap = new Map<number, { candidateId: number; name: string; cycles: typeof cycleRows }>();
    for (const c of cycleRows) {
      if (!employeeCycleMap.has(c.candidateId)) {
        employeeCycleMap.set(c.candidateId, { candidateId: c.candidateId, name: c.employeeName, cycles: [] });
      }
      employeeCycleMap.get(c.candidateId)!.cycles.push(c);
    }
    const employeeCount = await prisma.candidate.count({ where: { deletedAt: null, personType: 'employee' } });

    // Phase 74 §2.3: Employees view — all-time, non-deleted employee records.
    const employeeRecords = await prisma.candidate.findMany({
      where: { deletedAt: null, personType: 'employee' },
      select: { id: true, clearanceRequired: true, contractName: true },
    });
    const openCycleEmployeeIds = new Set(aggregable.filter((c) => c.state === 'open').map((c) => c.candidateId));
    const closedAgg = aggregable.filter((c) => c.state === 'closed');
    const sosiReviewDays = aggregable.map((c) => c.seg1Days).filter((n): n is number => n !== null);
    const govProcessingDays = closedAgg.map((c) => c.seg2Days).filter((n): n is number => n !== null);
    const employeeByClearance: Record<string, number> = {};
    const employeeByContract: Record<string, number> = {};
    for (const e of employeeRecords) {
      const g = normClearance(e.clearanceRequired);
      employeeByClearance[g] = (employeeByClearance[g] || 0) + 1;
      const ct = (e.contractName || 'Unassigned').trim() || 'Unassigned';
      employeeByContract[ct] = (employeeByContract[ct] || 0) + 1;
    }
    const employeeView = {
      totalEmployees: employeeRecords.length,
      employeesWithOpenCycle: openCycleEmployeeIds.size,
      cycles: { total: aggregable.length, open: aggregable.length - closedAgg.length, closed: closedAgg.length },
      avgSosiReview: { days: avgWhole(sosiReviewDays), cycles: sosiReviewDays.length },
      avgGovProcessing: { days: avgWhole(govProcessingDays), cycles: govProcessingDays.length },
      byClearance: employeeByClearance,
      byContract: employeeByContract,
      actionFrequency: Object.entries(employeeTaskBucket)
        .map(([label, count]) => ({ label, count }))
        .sort((a, b) => b.count - a.count),
    };

    // Phase 78 §2: candidate-side cycle timing. Cycles belonging to the
    // candidate records already in scope (same person type + date-filter rule
    // as the rest of the Candidates view), state 'closed' only (open, voided and
    // superseded excluded), variants initial / upgrade. Days = final − initiated,
    // whole days; a cycle whose initiated or final anchor is missing/deleted is
    // skipped. Grouped by the candidate's clearance group; sorted by avg desc.
    const candidateCycles = await prisma.eappCycle.findMany({
      where: {
        state: 'closed',
        variant: { in: ['initial', 'upgrade'] },
        candidateId: { in: Array.from(inScopeCandidateIds) },
      },
      select: {
        id: true,
        candidateId: true,
        variant: true,
        initiatedEvent: { select: { eventDate: true, deletedAt: true } },
        finalEvent: { select: { eventDate: true, deletedAt: true } },
      },
      orderBy: { id: 'asc' },
    });
    const clearanceGroupById = new Map(candidates.map((c) => [c.id, normClearance(c.clearanceRequired)]));
    const cycleTimingByGroup = (variant: 'initial' | 'upgrade') => {
      const groups: Record<string, number[]> = {};
      for (const cy of candidateCycles) {
        if (cy.variant !== variant) continue;
        const d = wholeDays(anchorDate(cy.initiatedEvent), anchorDate(cy.finalEvent));
        if (d === null) continue;
        const g = clearanceGroupById.get(cy.candidateId) || 'Unspecified';
        (groups[g] ||= []).push(d);
      }
      return Object.entries(groups)
        .map(([group, xs]) => ({ group, avgDays: avg(xs) as number, count: xs.length }))
        .sort((a, b) => b.avgDays - a.avgDays);
    };
    const initialClearanceTiming = cycleTimingByGroup('initial');
    const upgradeClearanceTiming = cycleTimingByGroup('upgrade');

    // Phase 81 (owner order): Employees view — "Average Days for CE Processing".
    // Closed cycles of variant continuous_vetting (open, voided and superseded
    // excluded), all-time, non-deleted employee records (same scope as the rest
    // of the Employees view). Days = closing date − approved/submitted date,
    // whole days: the cycle's approved anchor is the "eApp approved by SOSi
    // security and submitted to the government" event; the final anchor is
    // "eApp completed for a CE date in DISS" or "Final eligibility granted"
    // (whichever closed the cycle). A cycle whose approved or final anchor is
    // missing/deleted is skipped. Overall row + one row per clearance group with
    // data, sorted by average descending.
    const employeeClearanceById = new Map(employeeRecords.map((e) => [e.id, normClearance(e.clearanceRequired)]));
    const ceDays: number[] = [];
    const ceGroups: Record<string, number[]> = {};
    for (const c of allCycles) {
      if (c.variant !== 'continuous_vetting' || c.state !== 'closed') continue;
      const d = wholeDays(anchorDate(c.approvedEvent), anchorDate(c.finalEvent));
      if (d === null) continue;
      ceDays.push(d);
      const g = employeeClearanceById.get(c.candidateId) || 'Unspecified';
      (ceGroups[g] ||= []).push(d);
    }
    const ceProcessingTiming = {
      overall: { avgDays: avg(ceDays), count: ceDays.length },
      groups: Object.entries(ceGroups)
        .map(([group, xs]) => ({ group, avgDays: avg(xs) as number, count: xs.length }))
        .sort((a, b) => b.avgDays - a.avgDays),
    };

    const employeeAnalytics = {
      employeeCount,
      cyclesTotal: cycleRows.length,
      aggregatedCycles: aggregable.length,
      excludedFromAggregates: cycleRows.length - aggregable.length,
      byVariant,
      openCycles,
      employees: Array.from(employeeCycleMap.values()).sort((a, b) => a.name.localeCompare(b.name)),
    };

    return NextResponse.json({
      rows,
      overall,
      employeeAnalytics,
      employeeView,
      candidateLocations,
      timeSeries,
      volumeByQuarter,
      volumeByFY,
      volumeByClearance,
      volumeByContract,
      volumeByProcessingType,
      statusBreakdown,
      completionByClearance,
      initialClearanceTiming,
      upgradeClearanceTiming,
      ceProcessingTiming,
      completionDistribution,
      taskFrequency,
      // Phase 47 §6a/§6b: dated tasks dropped because they pre-date the intake
      // day (surfaced, not silent) and the count of milestone_events unioned in.
      taskStats: { excludedPreIntake, milestoneEventCount: employeeEventCount },
      docTurnaround,
      recruiterWorkload,
    });
  } catch (error: any) {
    console.error('KPI analytics error:', error);
    return NextResponse.json({ error: 'Failed to fetch KPI analytics' }, { status: 500 });
  }
}

// §7.8c: the client calls this after generating the Excel workbook so the
// export is recorded as a data_access event in the audit log.
export async function POST(req: NextRequest) {
  const auth = await requireUser();
  if (auth.response) return auth.response;
  const user = auth.user;
  if (!userHasPerm(user, 'view_analytics') || !userHasPerm(user, 'export_data')) return forbidden();

  try {
    const body = await req.json().catch(() => ({}));
    const { ipAddress, userAgent } = getRequestMeta(req);
    await logAuditEvent({
      userId: user.id, userEmail: user.email, userName: user.name,
      action: 'analytics_export',
      details: JSON.stringify({ format: 'xlsx', report: 'analytics_summary', range: body?.range ?? 'all_time' }), // Phase 70: report key
      ipAddress, userAgent,
    });
    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json({ ok: false }, { status: 500 });
  }
}
