// Boot-time environment validation (spec §4.5, F22).
// Imported from the root layout and the shared DB module so it executes as
// soon as the server starts serving anything. Missing variables refuse
// startup with a named-variable error instead of failing mysteriously later.
// Phase 7 Stage 1 (ruling G6): the required list matches surviving features
// only. Removed asserts: PORTAL_SESSION_SECRET (portal deleted),
// INBOUND_REPLY_ADDRESS (inbound email deleted), NOTIF_ID_CANDIDATE_INTAKE_LINK
// and NOTIF_ID_ALL_FORMS_RECEIVED (notification types retired), and
// INBOUND_HMAC_SECRET — NOTE: that variable is NOT dead; one-click mute-link
// signatures still read it at runtime (lib/email/reply-address.ts) so
// previously emailed mute links keep working. It is simply no longer a boot
// requirement.

const REQUIRED_SERVER_ENV = [
  'NEXTAUTH_URL',
  'ABACUSAI_API_KEY',
  'EMAIL_TRANSPORT',
  'NOTIF_ID_CANDIDATE_ADDED_RECRUITER_NOTIFICATION',
  'NOTIF_ID_CANDIDATE_CLEARED',
  'NOTIF_ID_NEW_MESSAGE_NOTIFICATION',
  'NOTIF_ID_OVERDUE_DOCUMENTS_REMINDER',
  // Phase 74: Gov onboarding docs 5-day reminder type.
  'NOTIF_ID_GOV_ONBOARDING_DOCS_REMINDER',
  'NOTIF_ID_USER_INVITATION',
  'NOTIF_ID_TWOFACTOR_VERIFICATION_CODE',
  'NOTIF_ID_WELCOME_EMAIL',
  'NOTIF_ID_PASSWORD_RESET',
  'NOTIF_ID_PERSONNEL_UPDATE',
  // Phase 64: dedicated action_recorded type (no longer borrows NEW_MESSAGE).
  'NOTIF_ID_CANDIDATE_ACTION_RECORDED',
  // Push alerts: the ntfy topic name IS the credential — it lives only in
  // this env var and must never appear in code, logs, or audit details.
  'NTFY_TOPIC',
] as const;

export function assertServerEnv(): void {
  const missing = REQUIRED_SERVER_ENV.filter((k) => !process.env[k]);
  if (missing.length > 0) {
    const msg = `FATAL: missing required environment variable(s): ${missing.join(', ')}. Refusing to start.`;
    console.error(msg);
    throw new Error(msg);
  }
}

// Email behaviour flags (domain-agnostic: changing sender domain or transport
// is a config change, never a rewrite).
export function emailSenderAddress(): string {
  if (process.env.EMAIL_SENDER) return process.env.EMAIL_SENDER;
  try {
    return `noreply@${new URL(process.env.NEXTAUTH_URL || 'https://cleartrack.abacusai.app').hostname}`;
  } catch {
    return 'noreply@cleartrack.abacusai.app';
  }
}

export function redactPii(): boolean {
  return (process.env.EMAIL_REDACT_PII || '').toLowerCase() === 'true';
}

export function debounceSeconds(): number {
  const n = Number(process.env.NOTIFY_DEBOUNCE_SECONDS);
  return Number.isFinite(n) && n > 0 ? n : 120;
}

export function digestSeconds(): number {
  const n = Number(process.env.NOTIFY_DIGEST_SECONDS);
  return Number.isFinite(n) && n > 0 ? n : 3600;
}

// Run the assertions at import time (root layout + db module import this).
assertServerEnv();

// Arm the DB-backed notification-queue poller once per server process.
// Dynamic import avoids a module cycle (processor → db → env); the guard
// keeps it out of the build phase where no server is running.
if (typeof window === 'undefined' && process.env.NEXT_PHASE !== 'phase-production-build') {
  setTimeout(() => {
    import('@/lib/notifications/processor')
      .then((m) => m.ensureNotificationPoller())
      .catch((e) => console.error('failed to arm notification poller:', e));
  }, 0);
}

// Export something so importing this module is not elided.
export const envChecked = true;