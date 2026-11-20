// Phase 23A: employee milestone catalog (D.7, 20 items).
//
// F.2 BINDING RULE: KEY IS IDENTITY, LABEL IS DISPLAY. The snake_case keys
// below were derived ONCE from the D.7 catalog and are permanent — renaming a
// label must never change its key, and NO label-matching logic may ever be
// written against milestone_events. This catalog is SEPARATE from the
// candidate-era MILESTONE_OPTIONS (lib/milestones.ts): zero reuse, zero
// migration of candidate labels.
//
// Cycle checkpoints (D.3):
//   • items 1–3 (the three "eApp initiated" variants) OPEN an eApp cycle
//   • item 8 (eApp approved/submitted to gov) ATTACHES to the open cycle
//   • item 7 (Final eligibility granted) CLOSES the open cycle
// Phase 28.2: "Interim eligibility denied" VOIDS the open cycle (audited by
// the route as cycle_voided — same mechanism as cancel-by-removal). Plain
// dated event when no cycle is open. NEW markings only; existing cycles are
// never touched retroactively.
// All other items are plain dated events with no cycle linkage.

export type EappVariant = 'upgrade' | 'initial' | 'continuous_vetting';

export const EMPLOYEE_MILESTONES: ReadonlyArray<{ key: string; label: string }> = [
  { key: 'eapp_initiated_upgrade', label: 'eApp initiated for clearance upgrade.' },
  { key: 'eapp_initiated_initial', label: 'eApp initiated to support initial clearance processing.' },
  { key: 'eapp_initiated_continuous_vetting', label: 'eApp initiated for Continuous Vetting requirement.' },
  { key: 'fingerprints_requested', label: 'Requested that fingerprints be scheduled to support the clearance process.' },
  { key: 'interim_eligibility_granted', label: 'Interim eligibility granted.' },
  { key: 'interim_eligibility_denied', label: 'Interim eligibility denied, must wait for final eligibility to be granted.' },
  { key: 'final_eligibility_granted', label: 'Final eligibility granted.' },
  // Phase 73 B1: employees only (never in the candidate catalog). Closes an OPEN
  // continuous_vetting cycle exactly like final_eligibility_granted; on any
  // other open variant, or no open cycle, it is a plain dated event.
  { key: 'eapp_completed_ce_date', label: 'eApp completed for a CE date in DISS.' },
  { key: 'eapp_approved_submitted_gov', label: 'eApp approved by SOSi security and submitted to the government for processing.' },
  { key: 'new_pvq_date_diss_cv', label: 'New PVQ date added in DISS for Continuous Vetting requirement.' },
  { key: 'sci_nom_submitted', label: 'SCI NOM packet submitted to customer for approval.' },
  { key: 'sci_indoc_approved', label: 'SCI indoc request approved by the customer.' },
  { key: 'security_package_submitted', label: 'Security package submitted to customer for approval.' },
  // Phase 71 §2.1: record-only; behaves exactly like security_package_submitted.
  { key: 'customer_approval_received', label: 'Customer approval received.' },
  { key: 'briefed_access_diss', label: 'Briefed access in DISS.' },
  { key: 'var_submitted', label: 'VAR submitted to the customer for processing.' },
  { key: 'var_added_existing', label: 'Employee has been added to an existing VAR on file with the customer.' },
  { key: 'var_approved', label: 'VAR approved by customer.' },
  { key: 'reciprocity_submitted', label: 'Reciprocity request has been submitted to the government/awaiting approval.' },
  { key: 'sci_eligibility_requested', label: 'Submitted request to government for SCI eligibility.' },
  { key: 'recertify_eligibility_requested', label: 'Submitted request to recertify eligibility.' },
  { key: 'eligibility_granted_diss', label: 'Eligibility granted in DISS.' },
] as const;

export const EMPLOYEE_MILESTONE_LABELS: Record<string, string> = Object.fromEntries(
  EMPLOYEE_MILESTONES.map((m) => [m.key, m.label])
);

export function isEmployeeMilestoneKey(key: string): boolean {
  return Object.prototype.hasOwnProperty.call(EMPLOYEE_MILESTONE_LABELS, key);
}

// Phase 41: sentinel key for a per-record free-text employee action. NOT a
// catalog member (isEmployeeMilestoneKey('custom') === false) and NOT in
// INITIATED_VARIANTS / APPROVED_KEY / FINAL_KEY / INTERIM_DENIED_KEY below —
// so createMilestoneEventWithCycle treats it as "anything else": a plain dated
// event, no cycle linkage, regardless of the label text. Label lives in
// milestone_events.custom_label, per record only — never joins the catalog.
export const CUSTOM_EVENT_KEY = 'custom';
export const CUSTOM_LABEL_MAX = 80;

// Display resolver — key is identity, label is display (F.2). Custom events
// carry their own label; everything else is a catalog lookup by key.
export function employeeEventLabel(e: { key: string; customLabel?: string | null }): string {
  if (e.key === CUSTOM_EVENT_KEY) return e.customLabel || 'Custom action';
  return EMPLOYEE_MILESTONE_LABELS[e.key] || e.key;
}

// Phase 25F: automatic timer on eApp-initiated actions. An initiated action
// whose cycle has not yet reached "approved" shows an automatic follow-up
// timer on the Employee Actions card, due this many days after the event
// date. DERIVED AT DISPLAY TIME (no stored field) so it applies retroactively
// and clears itself the moment the approved action is marked.
export const EAPP_AUTO_TIMER_DAYS = 7;

// Phase 25G: stage-2 automatic timer — once "eApp approved" is marked, a new
// timer starts on the approved action, awaiting "Final eligibility granted"
// (which closes the cycle). Same display-time derivation, no stored field.
export const EAPP_APPROVED_TIMER_DAYS = 7;

// The three cycle-opening keys and their EappCycleVariant.
export const INITIATED_VARIANTS: Record<string, EappVariant> = {
  eapp_initiated_upgrade: 'upgrade',
  eapp_initiated_initial: 'initial',
  eapp_initiated_continuous_vetting: 'continuous_vetting',
};

// Attaches to the open cycle (does not close it).
export const APPROVED_KEY = 'eapp_approved_submitted_gov';
// Closes the open cycle. NOTE: 'eligibility_granted_diss' is a DISTINCT event
// and does NOT close the cycle.
export const FINAL_KEY = 'final_eligibility_granted';
// Phase 73 B2: second closing key — closes the open cycle ONLY when its
// variant is 'continuous_vetting'; otherwise a plain event (no cycle effect).
export const CE_COMPLETED_KEY = 'eapp_completed_ce_date';
export const CE_CLOSING_VARIANT: EappVariant = 'continuous_vetting';
// Phase 28.2: voids the open cycle (cycle ends CANCELLED, not completed).
export const INTERIM_DENIED_KEY = 'interim_eligibility_denied';
