// Phase 47: scoped intake date. candidates.intake_date is nullable and never
// backfilled — every analytics read resolves the intake through this ONE
// helper: COALESCE(intake_date, created_at). The "Added" column/label still
// reads created_at directly (it is not an intake concept).

export type IntakeSource = { intakeDate?: Date | string | null; createdAt: Date | string };

export function effectiveIntake(c: IntakeSource): Date {
  if (c.intakeDate) {
    const d = new Date(c.intakeDate);
    if (!isNaN(d.getTime())) return d;
  }
  return new Date(c.createdAt);
}

/** UTC calendar-day anchor (T00:00:00.000Z) of an instant — for whole-day
 *  comparisons against date-only milestone values (6a). */
export function utcDayStart(d: Date): Date {
  return new Date(d.toISOString().slice(0, 10) + 'T00:00:00.000Z');
}

/** Parse a client-supplied intake value (YYYY-MM-DD or ISO). Returns
 *  undefined when absent, null when present-but-empty, Date when valid,
 *  and 'invalid' when unparseable. */
export function parseIntakeInput(v: unknown): Date | null | undefined | 'invalid' {
  if (v === undefined) return undefined;
  if (v === null || v === '') return null;
  if (typeof v !== 'string') return 'invalid';
  const d = new Date(v);
  return isNaN(d.getTime()) ? 'invalid' : d;
}
