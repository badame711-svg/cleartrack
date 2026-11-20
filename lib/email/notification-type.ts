// Phase 64 (A-4): recover the platform notification type for a stored
// auto_emails row from its trigger_event. auto_emails does not store the
// notification id that was used at send time; the trigger_event value maps
// 1:1 onto the type each sender uses, so the Email Health Resend route can
// re-dispatch under the ORIGINAL type instead of a hard-coded NEW_MESSAGE.
//
// Every trigger_event value present in production auto_emails (8 values) is
// covered. An unknown value returns null so the caller can refuse rather than
// silently borrow another type.

export type TriggerTypeResolution = {
  envName: string;
  notificationId: string | undefined;
};

const TRIGGER_TO_ENV: Record<string, string> = {
  conversation: 'NOTIF_ID_NEW_MESSAGE_NOTIFICATION',
  digest: 'NOTIF_ID_NEW_MESSAGE_NOTIFICATION',
  action_recorded: 'NOTIF_ID_CANDIDATE_ACTION_RECORDED',
  overdue_reminder: 'NOTIF_ID_OVERDUE_DOCUMENTS_REMINDER',
  gov_docs_overdue_reminder: 'NOTIF_ID_GOV_ONBOARDING_DOCS_REMINDER',
  personnel_update: 'NOTIF_ID_PERSONNEL_UPDATE',
  candidate_added_recruiter: 'NOTIF_ID_CANDIDATE_ADDED_RECRUITER_NOTIFICATION',
  candidate_added_assigned: 'NOTIF_ID_CANDIDATE_ADDED_RECRUITER_NOTIFICATION',
  candidate_cleared: 'NOTIF_ID_CANDIDATE_CLEARED',
};

export function notificationTypeForTrigger(triggerEvent: string): TriggerTypeResolution | null {
  const envName = TRIGGER_TO_ENV[triggerEvent];
  if (!envName) return null;
  return { envName, notificationId: process.env[envName] };
}
