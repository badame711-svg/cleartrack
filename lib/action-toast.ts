// Phase 65 §3 / 65c: recorder feedback copy shared by both recorders — the
// candidate-era recorder (candidate-detail-client PATCH / POST paths) and the
// Employee Milestones card (POST /milestone-events). Pure string builder, no
// server imports — safe for client components.
//
//   "Action recorded. Will notify Barbara Hanson."
//   "Action recorded. Will notify Barbara Hanson (digest), Dev Manager."
//   "Action recorded. No one to notify."
//   "Action recorded."  (fallback when the response carried no actionNotification)

export type ActionNotificationView = {
  notified: { name: string; email: string; digest: boolean }[];
};

export function actionRecordedToast(n: ActionNotificationView | null | undefined): string {
  if (!n) return 'Action recorded.';
  const names = n.notified.map(r => (r.digest ? `${r.name} (digest)` : r.name));
  return names.length > 0 ? `Action recorded. Will notify ${names.join(', ')}.` : 'Action recorded. No one to notify.';
}
