import { prisma } from '@/lib/db';
import { Prisma } from '@prisma/client';

export type AuditAction =
  | 'login'
  | 'login_failed'
  | 'logout'
  | 'two_fa_sent'
  | 'two_fa_verified'
  | 'two_fa_failed'
  | '2fa_lockout'
  | 'user_created'
  | 'user_updated'
  | 'user_deactivated'
  | 'user_activated'
  | 'role_changed'
  | 'permission_changed'
  | 'last_admin_guard_rejected'
  | 'invitation_sent'
  | 'invitation_accepted'
  | 'candidate_created'
  | 'candidate_updated'
  | 'candidate_status_changed'
  | 'candidate_deleted'
  | 'message_sent'
  | 'password_reset'
  | 'password_reset_requested'
  | 'share_link_created'
  | 'share_link_deleted'
  | 'candidate_restored'
  | 'candidate_archived'
  | 'candidate_unarchived'
  | 'intake_link_regenerated'
  | 'intake_opened'
  | 'password_changed'
  | 'export_data'
  | 'notification_email_sent'
  | 'notification_email_resent'
  | 'milestone_timer_started'
  | 'milestone_timer_completed'
  | 'candidate_muted'
  | 'candidate_unmuted'
  | 'message_posted'
  | 'note_created'
  | 'note_edited'
  | 'note_deleted'
  | 'notification_pref_changed'
  | 'inbound_message_received'
  | 'inbound_email_quarantined'
  | 'candidate_viewed'
  | 'intake_marked_received'
  | 'audit_export'
  | 'analytics_export'
  | 'overdue_reminder_sent'
  | 'gov_docs_overdue_reminder_sent'
  | 'requirement_template_created'
  | 'requirement_template_updated'
  | 'requirement_template_deleted'
  | 'package_created'
  | 'package_updated'
  | 'package_deleted'
  | 'requirement_assigned'
  | 'requirement_removed'
  | 'requirement_restored'
  | 'portal_otp_sent'
  | 'portal_otp_verified'
  | 'portal_otp_failed'
  | 'portal_otp_lockout'
  | 'portal_download'
  | 'requirement_approved'
  | 'requirement_reverted'
  | 'requirement_reset'
  | 'intake_requirements_complete'
  // Phase 6C: e-signature flow
  | 'portal_signed'
  | 'requirement_rejected'
  // Phase 6H: staff countersign of an esign document
  | 'requirement_countersigned'
  | 'document_rejected_email_sent'
  | 'signed_document_viewed'
  // Document Center: staff downloaded the blank assigned form.
  | 'requirement_form_downloaded'
  // Phase 6D: ink-signed document capture
  | 'portal_page_uploaded'
  | 'portal_page_deleted'
  | 'portal_ink_submitted'
  // Phase 6E: in-house training (video + watch-time + certificates)
  | 'training_video_uploaded'
  | 'training_cert_template_updated'
  | 'portal_video_streamed'
  | 'portal_training_completed'
  | 'portal_certificate_downloaded'
  | 'certificate_viewed'
  | 'training_completed_email_sent'
  // Push alerts (ntfy) — best-effort channel; email remains channel of record.
  | 'push_sent'
  | 'push_failed'
  | 'push_test_sent'
  // Phase 7 Stage 1 (G5.3): a non-allowlisted push event was refused at runtime.
  | 'push_blocked'
  // Phase 7 Stage 1 (ruling A): notification queue hygiene inspection for removed event classes.
  | 'notification_queue_hygiene'
  // Phase 22A: personType (candidate/employee) conversion — audit only, no notifications.
  | 'candidate_type_changed'
  // Phase 23A: employee milestone events + eApp cycles — audit only (D.5),
  // no email/push/queue emissions ever.
  | 'milestone_marked'
  | 'milestone_updated'
  // Phase 25E: suspense/follow-up item marked received/complete — audit only,
  // still no email/push/queue emissions ever.
  | 'milestone_received'
  | 'milestone_removed'
  // Phase 26: supersede retired — 'cycle_superseded' stays DEFINED for reading
  // legacy history rows; no code path produces new rows of it.
  | 'cycle_superseded'
  | 'cycle_voided'
  // Phase 24A: read-only census/monitor endpoint access (cutover integrity reference).
  | 'census_read'
  // Phase 75: owner-triggered demo dataset (admin-only; no email/push/queue ever).
  | 'demo_seed_created'
  | 'demo_seed_removed'
  | 'locations_geocoded'
  // Phase 80: admin-arranged /analytics layout (details = { view, layout }); no emissions.
  | 'analytics_layout_saved'
  | 'analytics_layout_reset';

export type AuditCategory = 'auth' | 'user_management' | 'candidate' | 'communication' | 'data_access' | 'general';

const actionCategoryMap: Record<string, AuditCategory> = {
  login: 'auth',
  login_failed: 'auth',
  logout: 'auth',
  two_fa_sent: 'auth',
  two_fa_verified: 'auth',
  two_fa_failed: 'auth',
  user_created: 'user_management',
  user_updated: 'user_management',
  user_deactivated: 'user_management',
  user_activated: 'user_management',
  role_changed: 'user_management',
  permission_changed: 'user_management',
  last_admin_guard_rejected: 'user_management',
  invitation_sent: 'user_management',
  invitation_accepted: 'user_management',
  password_reset: 'user_management',
  password_reset_requested: 'auth',
  candidate_created: 'candidate',
  candidate_updated: 'candidate',
  candidate_status_changed: 'candidate',
  candidate_deleted: 'candidate',
  message_sent: 'communication',
  share_link_created: 'data_access',
  share_link_deleted: 'data_access',
  candidate_restored: 'candidate',
  candidate_archived: 'candidate',
  candidate_unarchived: 'candidate',
  intake_link_regenerated: 'candidate',
  intake_opened: 'data_access',
  password_changed: 'user_management',
  export_data: 'data_access',
  notification_email_sent: 'communication',
  notification_email_resent: 'communication',
  milestone_timer_started: 'candidate',
  milestone_timer_completed: 'candidate',
  candidate_muted: 'communication',
  message_posted: 'communication',
  note_created: 'candidate',
  note_edited: 'candidate',
  note_deleted: 'candidate',
  candidate_unmuted: 'communication',
  notification_pref_changed: 'communication',
  inbound_message_received: 'communication',
  inbound_email_quarantined: 'communication',
  candidate_viewed: 'data_access',
  intake_marked_received: 'candidate',
  audit_export: 'data_access',
  analytics_export: 'data_access',
  overdue_reminder_sent: 'communication',
  gov_docs_overdue_reminder_sent: 'communication',
  requirement_template_created: 'candidate',
  requirement_template_updated: 'candidate',
  requirement_template_deleted: 'candidate',
  package_created: 'candidate',
  package_updated: 'candidate',
  package_deleted: 'candidate',
  requirement_assigned: 'candidate',
  requirement_removed: 'candidate',
  requirement_restored: 'candidate',
  portal_otp_sent: 'auth',
  portal_otp_verified: 'auth',
  portal_otp_failed: 'auth',
  portal_otp_lockout: 'auth',
  portal_download: 'data_access',
  requirement_approved: 'candidate',
  requirement_reverted: 'candidate',
  requirement_reset: 'candidate',
  intake_requirements_complete: 'candidate',
  // Phase 6C: e-signature flow
  portal_signed: 'data_access',
  requirement_rejected: 'candidate',
  // Phase 6H: staff countersign of an esign document
  requirement_countersigned: 'candidate',
  document_rejected_email_sent: 'communication',
  signed_document_viewed: 'data_access',
  requirement_form_downloaded: 'data_access',
  // Phase 6D: ink-signed document capture
  portal_page_uploaded: 'data_access',
  portal_page_deleted: 'data_access',
  portal_ink_submitted: 'data_access',
  // Phase 6E: in-house training (video + watch-time + certificates)
  training_video_uploaded: 'candidate',
  training_cert_template_updated: 'candidate',
  portal_video_streamed: 'data_access',
  portal_training_completed: 'candidate',
  portal_certificate_downloaded: 'data_access',
  certificate_viewed: 'data_access',
  training_completed_email_sent: 'communication',
  // Push alerts (ntfy)
  push_sent: 'communication',
  push_failed: 'communication',
  push_test_sent: 'communication',
  push_blocked: 'communication',
  notification_queue_hygiene: 'communication',
  // Phase 23B (F23.1 ruling): spec'd in 22A, missed in implementation + review;
  // mapped here. Historical row 3625 keeps 'general' — audit rows are immutable.
  candidate_type_changed: 'candidate',
  // Phase 23A: employee milestone events — ALL mapped (nothing falls to 'general').
  milestone_marked: 'candidate',
  milestone_updated: 'candidate',
  milestone_received: 'candidate',
  milestone_removed: 'candidate',
  cycle_superseded: 'candidate',
  cycle_voided: 'candidate',
  // Phase 24A: census endpoint reads are data access.
  census_read: 'data_access',
  demo_seed_created: 'candidate',
  demo_seed_removed: 'candidate',
  locations_geocoded: 'candidate',
  analytics_layout_saved: 'general',
  analytics_layout_reset: 'general',
};

export async function logAuditEvent(params: {
  userId?: number | null;
  userEmail: string;
  userName?: string;
  action: AuditAction;
  details?: string;
  ipAddress?: string;
  userAgent?: string;
  // AUDIT-TX (24C): pass a transaction client to write the audit row inside
  // an open transaction. In-tx writes do NOT swallow errors — a failed audit
  // write rolls the whole transaction back (atomicity is the point).
  tx?: Prisma.TransactionClient;
  // Phase 57: resolves to the created audit row id (null when the out-of-tx
  // write was swallowed). Additive — every existing caller awaits and ignores it.
}): Promise<number | null> {
  const client = params.tx ?? prisma;
  const write = () =>
    client.auditLog.create({
      data: {
        userId: params.userId ?? null,
        userEmail: params.userEmail,
        userName: params.userName ?? null,
        action: params.action,
        category: actionCategoryMap[params.action] || 'general',
        details: params.details ?? null,
        ipAddress: params.ipAddress ?? null,
        userAgent: params.userAgent ?? null,
      },
    });
  if (params.tx) {
    const row = await write();
    return row.id;
  }
  try {
    const row = await write();
    return row.id;
  } catch (error) {
    console.error('Failed to write audit log:', error);
    return null;
  }
}

// Helper to extract IP and UA from request headers
export function getRequestMeta(request: Request) {
  const ip = request.headers.get('x-forwarded-for')?.split(',')?.[0]?.trim()
    || request.headers.get('x-real-ip')
    || 'unknown';
  const ua = request.headers.get('user-agent') || 'unknown';
  return { ipAddress: ip, userAgent: ua };
}
