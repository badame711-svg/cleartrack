import { sendEmail, serializeSendResult } from '@/lib/email/transport';

// Legacy convenience wrapper — Phase 2B routes every send through the single
// transport abstraction in lib/email/transport.ts (EMAIL_TRANSPORT selects
// the driver). Kept so existing call sites need no signature changes.
export async function sendNotificationEmail(params: {
  notificationId: string;
  recipientEmail: string;
  subject: string;
  body: string;
}) {
  const res = await sendEmail({
    to: params.recipientEmail,
    subject: params.subject,
    html: params.body,
    notificationId: params.notificationId,
  });
  // Phase 64 (P1): every return carries the serialised platform response so
  // call sites can persist it on their auto_emails row.
  const platformResponse = serializeSendResult(res);
  if (!res.success) {
    if (res.disabled) return { success: true, disabled: true, platformResponse };
    console.error('Email send failed:', res.error);
    return { success: false, error: res.error, platformResponse };
  }
  return { success: true, platformResponse };
}

export function emailTemplate(title: string, content: string) {
  return `
    <div style="font-family: 'Segoe UI', Arial, sans-serif; max-width: 600px; margin: 0 auto; background: #ffffff;">
      <table width="100%" cellpadding="0" cellspacing="0" style="background: #1E2A45;">
        <tr>
          <td style="padding: 14px 20px;">
            <span style="color: #ffffff; font-size: 16px; font-weight: 700;">ClearTrack</span>
            <span style="color: #94a3b8; font-size: 12px; padding-left: 8px;">${title}</span>
          </td>
        </tr>
      </table>
      <div style="padding: 16px 20px;">
        <div style="color: #374151; line-height: 1.5;">${content}</div>
      </div>
      <table width="100%" cellpadding="0" cellspacing="0" style="background: #f9fafb; border-top: 1px solid #e5e7eb;">
        <tr>
          <td style="padding: 10px 20px; color: #9CA3AF; font-size: 11px;">
            Automated no-reply notification from ClearTrack. Replies to this email are not monitored.
          </td>
        </tr>
      </table>
    </div>
  `;
}
