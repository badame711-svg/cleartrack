// Phase 14 Fix A (ruling 6): ONE status-resolution function, called from every
// write path that can change candidate.status. No per-callsite logic.
//
// Derivation rules (Phase 14 rulings):
//  - 'cleared' is terminal for this resolver: never downgraded by milestone or
//    forms edits. The manual markCleared transition is the only way in.
//  - The "Security documents sent to candidate." milestone (SENT_LABELS — the
//    exact set the shared overdue rule uses, imported, not forked) gates all
//    forward status:
//      sent-milestone dated + all intake forms received  -> forms_complete
//      sent-milestone dated (forms not all received)     -> forms_sent
//  - forms_complete may ONLY exist while the sent-milestone is dated (ruling 3).
//    All-forms-received with the sent-milestone undated keeps status 'new'; the
//    forms state itself is retained, and dating the milestone later resolves
//    straight to forms_complete.
//  - Revert (edge case 1, accepted): un-dating the sent milestone reverts to
//    'new' only when nothing further has progressed — the received-docs
//    milestone is undated AND no intake forms are marked received. If progress
//    exists, the current status is kept (except a forms_complete whose forms
//    are no longer all received, which steps back to forms_sent).
//  - Custom free-text milestones never match SENT_LABELS — no status effect.
//
// Pure module: no DB, no env — safe on server and in scripts.

import { SENT_LABELS, RECEIVED_LABELS } from './overdue';

export type CandidateStatusValue = 'new' | 'forms_sent' | 'forms_complete' | 'cleared';

export interface ResolveStatusInput {
  /** The candidate's status BEFORE this write. */
  currentStatus: string;
  /** True when this write is the explicit manual mark-cleared action. */
  markCleared?: boolean;
  /** The clearanceMilestones JSON that will be persisted by this write. */
  clearanceMilestones: unknown;
  /** The intake forms list (candidate.formsList). */
  formsList: unknown;
  /** The formsReceived array that will be persisted by this write. */
  formsReceived: unknown;
}

function hasDated(milestones: unknown, labels: string[]): boolean {
  if (!Array.isArray(milestones)) return false;
  return milestones.some(
    (m: any) => m?.label != null && labels.includes(String(m.label)) && m?.date
  );
}

export function resolveCandidateStatus(input: ResolveStatusInput): CandidateStatusValue {
  const current = (input.currentStatus || 'new') as CandidateStatusValue;

  // Cleared: manual transition in, never derived out.
  if (current === 'cleared' || input.markCleared) return 'cleared';

  const sentDated = hasDated(input.clearanceMilestones, SENT_LABELS);
  const receivedDated = hasDated(input.clearanceMilestones, RECEIVED_LABELS);

  const list = Array.isArray(input.formsList) ? (input.formsList as string[]) : [];
  const received = Array.isArray(input.formsReceived) ? (input.formsReceived as string[]) : [];
  const allFormsReceived = list.length > 0 && list.every((f) => received.includes(f));

  if (sentDated) {
    return allFormsReceived ? 'forms_complete' : 'forms_sent';
  }

  // Sent milestone undated. Clean state (no further progress) resolves to 'new'
  // — this is both the creation state and the accepted revert rule.
  if (!receivedDated && received.length === 0) return 'new';

  // Further progress exists: keep the current status (accepted edge case 1),
  // except forms_complete whose forms are no longer all received.
  if (current === 'forms_complete' && !allFormsReceived) return 'forms_sent';
  return current;
}
