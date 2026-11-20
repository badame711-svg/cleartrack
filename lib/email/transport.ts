// Phase 2B item 0b: single email transport abstraction.
// Every outbound email in the app goes through sendEmail(). Drivers silently
// skip capabilities they do not support; callers never branch on transport.
//
// Drivers (selected by EMAIL_TRANSPORT):
// Phase 7 Stage 1 (descope): messaging is one-way — the replyTo capability
// was removed with the inbound-email system. All mail is no-reply.
//
//   platform  — current hosting-platform notification API (default).
//               Supports: to, subject, html body. Does NOT support custom
//               headers (Message-ID / In-Reply-To / References) or a
//               separate plaintext part — those are silently skipped.
//   postmark  — fully capable driver (headers, text part), stubbed
//               behind env config (POSTMARK_SERVER_TOKEN); unused until
//               Phase 3. Returns a clear error if selected without a token.
//   capture   — test-only driver: appends the full dispatch record as a JSON
//               line to EMAIL_CAPTURE_FILE. Used by acceptance tests so no
//               real staff ever receives test email.

import { emailSenderAddress } from '@/lib/env';

export interface SendEmailInput {
  to: string;
  subject: string;
  html: string;
  text?: string;
  headers?: Record<string, string>;
  // platform driver requires a registered notification id; other drivers ignore it
  notificationId?: string;
}

export interface SendEmailResult {
  success: boolean;
  disabled?: boolean;
  error?: string;
  transport: string;
  // capabilities the active driver could not honour (informational)
  skipped?: string[];
  // Phase 64 (P1): what the remote actually answered. httpStatus is the HTTP
  // status of the driver's API call; raw is the response body, truncated.
  // Undefined when the call never completed (network error) or the driver
  // has no remote (capture).
  httpStatus?: number;
  raw?: string;
}

// Phase 64 (P1): cap on the stored response body — enough for any JSON the
// platform returns, small enough that auto_emails stays cheap to scan.
const RAW_RESPONSE_MAX = 4000;

// Phase 64 (P1): one serialised record per send for auto_emails.platform_response.
// Never includes the request payload (it carries the API key) — response only.
export function serializeSendResult(res: SendEmailResult): string {
  return JSON.stringify({
    transport: res.transport,
    httpStatus: res.httpStatus ?? null,
    raw: res.raw ?? null,
    success: res.success,
    error: res.error ?? null,
    disabled: res.disabled ?? false,
    skipped: res.skipped && res.skipped.length ? res.skipped : undefined,
    capturedAt: new Date().toISOString(),
  });
}

function activeTransport(): string {
  return (process.env.EMAIL_TRANSPORT || 'platform').toLowerCase();
}

async function sendViaPlatform(input: SendEmailInput): Promise<SendEmailResult> {
  const skipped: string[] = [];
  if (input.headers && Object.keys(input.headers).length > 0) skipped.push('headers');
  if (input.text) skipped.push('text');
  try {
    const payload: Record<string, any> = {
      deployment_token: process.env.ABACUSAI_API_KEY,
      app_id: process.env.WEB_APP_ID,
      notification_id: input.notificationId || process.env.NOTIF_ID_NEW_MESSAGE_NOTIFICATION,
      subject: input.subject,
      body: input.html,
      is_html: true,
      recipient_email: input.to,
      sender_email: emailSenderAddress(),
      sender_alias: 'ClearTrack',
    };
    const response = await fetch('https://apps.abacus.ai/api/sendNotificationEmail', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    // Phase 64 (P1): keep the verbatim body (truncated) and HTTP status on
    // every branch — a non-JSON body is retained as text instead of throwing.
    const httpStatus = response.status;
    const rawText = await response.text();
    const raw = rawText.slice(0, RAW_RESPONSE_MAX);
    let result: any = null;
    try { result = JSON.parse(rawText); } catch { result = null; }
    if (!result?.success) {
      if (result?.notification_disabled) {
        return { success: false, disabled: true, error: 'notification_disabled', transport: 'platform', skipped, httpStatus, raw };
      }
      return { success: false, error: result?.message || `send failed (HTTP ${httpStatus})`, transport: 'platform', skipped, httpStatus, raw };
    }
    return { success: true, transport: 'platform', skipped, httpStatus, raw };
  } catch (error: any) {
    return { success: false, error: error?.message || 'network error', transport: 'platform', skipped };
  }
}

// Postmark driver — env-configured stub, activated in Phase 3. Full capability
// (custom headers, plaintext part, replyTo) so threading headers only need a
// transport switch, never caller changes.
async function sendViaPostmark(input: SendEmailInput): Promise<SendEmailResult> {
  const token = process.env.POSTMARK_SERVER_TOKEN;
  if (!token) {
    return { success: false, error: 'postmark transport selected but POSTMARK_SERVER_TOKEN is not set', transport: 'postmark' };
  }
  try {
    const payload: Record<string, any> = {
      From: process.env.POSTMARK_FROM || emailSenderAddress(),
      To: input.to,
      Subject: input.subject,
      HtmlBody: input.html,
      MessageStream: process.env.POSTMARK_MESSAGE_STREAM || 'outbound',
    };
    if (input.text) payload.TextBody = input.text;
    if (input.headers) {
      payload.Headers = Object.entries(input.headers).map(([Name, Value]) => ({ Name, Value }));
    }
    const response = await fetch('https://api.postmarkapp.com/email', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'X-Postmark-Server-Token': token },
      body: JSON.stringify(payload),
    });
    const httpStatus = response.status;
    const rawText = await response.text();
    const raw = rawText.slice(0, RAW_RESPONSE_MAX);
    let result: any = null;
    try { result = JSON.parse(rawText); } catch { result = null; }
    if (result?.ErrorCode && result.ErrorCode !== 0) {
      return { success: false, error: `postmark ${result.ErrorCode}: ${result.Message}`, transport: 'postmark', httpStatus, raw };
    }
    return { success: true, transport: 'postmark', httpStatus, raw };
  } catch (error: any) {
    return { success: false, error: error?.message || 'network error', transport: 'postmark' };
  }
}

async function sendViaCapture(input: SendEmailInput): Promise<SendEmailResult> {
  try {
    const fs = await import('fs');
    const file = process.env.EMAIL_CAPTURE_FILE || '/tmp/cleartrack-email-capture.jsonl';
    fs.appendFileSync(file, JSON.stringify({ ...input, capturedAt: new Date().toISOString() }) + '\n');
    return { success: true, transport: 'capture' };
  } catch (error: any) {
    return { success: false, error: error?.message || 'capture write failed', transport: 'capture' };
  }
}

export async function sendEmail(input: SendEmailInput): Promise<SendEmailResult> {
  const transport = activeTransport();
  if (transport === 'postmark') return sendViaPostmark(input);
  if (transport === 'capture') return sendViaCapture(input);
  return sendViaPlatform(input);
}
