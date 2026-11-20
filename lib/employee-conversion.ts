import { prisma } from '@/lib/db';

// Phase 25B: the employee chat "starts fresh" at conversion. Candidate-phase
// messages and lifecycle events (created BEFORE the candidate→employee
// conversion) are hidden on the employee view; only employee-phase activity
// shows.
//
// The conversion boundary is the timestamp of the FIRST `candidate_type_changed`
// audit row (to=employee) for the record. The audit log is the system of record
// for the conversion: personType can only flip via the PATCH write gate
// introduced in Phase 22A (which also writes this audit row), so every CONVERTED
// employee has exactly such a row. A record created directly as an employee has
// NO such row and returns null — it never had a candidate phase, so nothing is
// hidden.
//
// Reads only (no mutation); safe on the quarantined prod DB via the normal
// audited API path.
export async function getEmployeeConversionBoundary(candidateId: number): Promise<Date | null> {
  const rows = await prisma.auditLog.findMany({
    where: { action: 'candidate_type_changed' },
    orderBy: { createdAt: 'asc' },
    select: { details: true, createdAt: true },
  });
  for (const r of rows) {
    try {
      const d = JSON.parse(r.details || '{}');
      if (d && d.candidateId === candidateId && d.to === 'employee') return r.createdAt;
    } catch {
      /* malformed details row — skip */
    }
  }
  return null;
}
