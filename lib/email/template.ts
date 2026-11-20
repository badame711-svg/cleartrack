// Phase 2B item 3: conversation email template per spec §5.4/§8.5.
// 600px single-column table · navy #1E2A45 header band · bulletproof
// table-based button · grey quoted-context block with 3px left rule · footer
// meta 12px muted with preference links · ZERO images · plaintext part
// generated from the same content · all links use publicId.

import { redactPii } from '@/lib/env';
import { formatDateTime } from '@/lib/format';

export interface EmailMessage {
  senderName: string;
  senderRole: string; // 'security' | 'manager' | 'recruiter'
  body: string;
  createdAt: Date;
}

export interface CandidateRef {
  publicId: string;
  firstName: string;
  lastName: string;
  contractName?: string | null;
}

export const ROLE_LABELS: Record<string, string> = {
  security: 'Security',
  manager: 'Manager',
  recruiter: 'Recruiter',
};

function esc(s: string): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function fmtDateTime(d: Date): string {
  return formatDateTime(d, { timeZone: 'America/New_York' });
}

export function candidateDisplayName(c: CandidateRef): string {
  if (redactPii()) return `Candidate ${c.publicId.slice(0, 8)}`;
  return `${c.firstName} ${c.lastName}`.trim();
}

// Stable per-candidate subject (aids client-side threading even without
// custom Message-ID headers, which the platform transport does not support).
export function conversationSubject(c: CandidateRef): string {
  const name = candidateDisplayName(c);
  return c.contractName ? `ClearTrack — ${name} (${c.contractName})` : `ClearTrack — ${name}`;
}

function messageBlockHtml(m: EmailMessage): string {
  const role = ROLE_LABELS[m.senderRole] || m.senderRole;
  return `
    <tr><td style="padding:0 0 16px;">
      <p style="margin:0 0 4px;font-size:14px;color:#1E2A45;"><strong>${esc(m.senderName)}</strong>
        <span style="color:#6B7280;font-weight:400;">· ${esc(role)} · ${esc(fmtDateTime(m.createdAt))}</span></p>
      <p style="margin:0;font-size:14px;line-height:1.5;color:#374151;white-space:pre-wrap;">${esc(m.body)}</p>
    </td></tr>`;
}

function quotedBlockHtml(prior: EmailMessage[]): string {
  if (prior.length === 0) return '';
  const rows = prior.map((m) => {
    const role = ROLE_LABELS[m.senderRole] || m.senderRole;
    return `<p style="margin:0 0 2px;font-size:12px;color:#6B7280;"><strong>${esc(m.senderName)}</strong> · ${esc(role)} · ${esc(fmtDateTime(m.createdAt))}</p>
      <p style="margin:0 0 12px;font-size:13px;line-height:1.45;color:#4B5563;white-space:pre-wrap;">${esc(m.body)}</p>`;
  }).join('');
  return `
    <tr><td style="padding:4px 0 16px;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
        <td style="background:#F3F4F6;border-left:3px solid #9CA3AF;padding:12px 14px;">
          <p style="margin:0 0 8px;font-size:11px;text-transform:uppercase;letter-spacing:0.5px;color:#6B7280;">Earlier activity</p>
          ${rows}
        </td>
      </tr></table>
    </td></tr>`;
}

function buttonHtml(href: string, label: string): string {
  // Bulletproof table-based button: table cell, navy bg, white text, 12px/20px padding.
  return `
    <tr><td style="padding:4px 0 20px;">
      <table role="presentation" cellpadding="0" cellspacing="0"><tr>
        <td style="background:#1E2A45;border-radius:6px;">
          <a href="${esc(href)}" target="_blank" style="display:inline-block;padding:12px 20px;font-family:'Segoe UI',Arial,sans-serif;font-size:14px;font-weight:600;color:#ffffff;text-decoration:none;">${esc(label)}</a>
        </td>
      </tr></table>
      <p style="margin:8px 0 0;font-size:12px;color:#6B7280;">Or copy this link: <a href="${esc(href)}" style="color:#2563EB;">${esc(href)}</a></p>
    </td></tr>`;
}

function shell(emailType: string, innerRows: string, footerLinksHtml: string): string {
  return `<!DOCTYPE html>
<html><body style="margin:0;padding:0;background:#F4F2EE;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#F4F2EE;"><tr><td align="center" style="padding:16px;">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="width:600px;max-width:100%;background:#ffffff;font-family:'Segoe UI',Arial,sans-serif;">
  <tr><td style="background:#1E2A45;padding:14px 24px;">
    <span style="color:#ffffff;font-size:16px;font-weight:700;">ClearTrack</span>
    <span style="color:#94A3B8;font-size:12px;padding-left:10px;">${esc(emailType)}</span>
  </td></tr>
  <tr><td style="padding:20px 24px 8px;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
      ${innerRows}
    </table>
  </td></tr>
  <tr><td style="padding:14px 24px;border-top:1px solid #E5E7EB;background:#F9FAFB;">
    <p style="margin:0;font-size:12px;color:#9CA3AF;line-height:1.6;">Automated no-reply notification from ClearTrack. Replies to this email are not monitored.${footerLinksHtml}</p>
  </td></tr>
</table>
</td></tr></table>
</body></html>`;
}

export interface ConversationEmailInput {
  candidate: CandidateRef;
  newMessages: EmailMessage[];
  priorMessages: EmailMessage[]; // last 3, oldest first
  baseUrl: string;
  muteUrl?: string | null; // one-click signed URL (linked users only)
  settingsUrl: string; // normal app link, requires login
}

export function renderConversationEmail(input: ConversationEmailInput): { subject: string; html: string; text: string } {
  const name = candidateDisplayName(input.candidate);
  const subject = conversationSubject(input.candidate);
  const link = `${input.baseUrl}/candidates/${input.candidate.publicId}`;

  const intro = input.newMessages.length === 1
    ? `New update on <strong>${esc(name)}</strong>`
    : `${input.newMessages.length} new updates on <strong>${esc(name)}</strong>`;

  const rows = [
    `<tr><td style="padding:0 0 14px;"><p style="margin:0;font-size:15px;color:#1E2A45;">${intro}${input.candidate.contractName && !redactPii() ? ` <span style=\"color:#6B7280;\">· ${esc(input.candidate.contractName)}</span>` : ''}</p></td></tr>`,
    ...input.newMessages.map(messageBlockHtml),
    buttonHtml(link, 'Open in ClearTrack'),
    quotedBlockHtml(input.priorMessages),
  ].join('');

  const footerLinks = [
    input.muteUrl ? `<a href="${esc(input.muteUrl)}" style="color:#6B7280;">Mute emails for this candidate</a>` : null,
    `<a href="${esc(input.settingsUrl)}" style="color:#6B7280;">Notification settings</a>`,
  ].filter(Boolean).join(' · ');

  const html = shell('New update', rows, `<br/>${footerLinks}`);

  const textParts: string[] = [
    `ClearTrack — New update`,
    ``,
    input.newMessages.length === 1 ? `New update on ${name}` : `${input.newMessages.length} new updates on ${name}`,
    ``,
    ...input.newMessages.map((m) => `${m.senderName} (${ROLE_LABELS[m.senderRole] || m.senderRole}) · ${fmtDateTime(m.createdAt)}\n${m.body}\n`),
    `Open in ClearTrack: ${link}`,
  ];
  if (input.priorMessages.length > 0) {
    textParts.push(``, `Earlier activity:`);
    for (const m of input.priorMessages) {
      textParts.push(`> ${m.senderName} (${ROLE_LABELS[m.senderRole] || m.senderRole}) · ${fmtDateTime(m.createdAt)}`, ...m.body.split('\n').map((l) => `> ${l}`), `>`);
    }
  }
  textParts.push(``, `--`);
  if (input.muteUrl) textParts.push(`Mute emails for this candidate: ${input.muteUrl}`);
  textParts.push(`Notification settings: ${input.settingsUrl}`);

  return { subject, html, text: textParts.join('\n') };
}

export interface DigestCandidateSection {
  candidate: CandidateRef;
  messages: EmailMessage[];
}

export function renderDigestEmail(input: {
  sections: DigestCandidateSection[];
  baseUrl: string;
  settingsUrl: string;
}): { subject: string; html: string; text: string } {
  const n = input.sections.length;
  const subject = `ClearTrack — Hourly digest (${n} candidate${n === 1 ? '' : 's'})`;
  const rows = input.sections.map((s) => {
    const name = candidateDisplayName(s.candidate);
    const link = `${input.baseUrl}/candidates/${s.candidate.publicId}`;
    return `
      <tr><td style="padding:0 0 6px;"><p style="margin:0;font-size:15px;color:#1E2A45;"><strong>${esc(name)}</strong>${s.candidate.contractName && !redactPii() ? ` <span style=\"color:#6B7280;font-weight:400;\">· ${esc(s.candidate.contractName)}</span>` : ''}</p></td></tr>
      ${s.messages.map(messageBlockHtml).join('')}
      ${buttonHtml(link, 'Open in ClearTrack')}
      <tr><td style="padding:0 0 18px;border-bottom:1px solid #E5E7EB;"></td></tr>
      <tr><td style="padding:0 0 18px;"></td></tr>`;
  }).join('');

  const footerLinks = `<a href="${esc(input.settingsUrl)}" style="color:#6B7280;">Notification settings</a>`;
  const html = shell('Hourly digest', rows, `<br/>${footerLinks}`);

  const textParts: string[] = [`ClearTrack — Hourly digest`, ``];
  for (const s of input.sections) {
    const name = candidateDisplayName(s.candidate);
    textParts.push(`## ${name}`);
    for (const m of s.messages) {
      textParts.push(`${m.senderName} (${ROLE_LABELS[m.senderRole] || m.senderRole}) · ${fmtDateTime(m.createdAt)}`, m.body, ``);
    }
    textParts.push(`Open in ClearTrack: ${input.baseUrl}/candidates/${s.candidate.publicId}`, ``);
  }
  textParts.push(`--`, `Notification settings: ${input.settingsUrl}`);
  return { subject, html, text: textParts.join('\n') };
}

// Phase 57: action_recorded email — same shell/shape as the update template.
// One line per recorded action: label · entry date · recorder. Record name
// and contract in the intro (contract hidden under EMAIL_REDACT_PII, like the
// update template). Short by design.
export interface ActionRecordedLine {
  label: string;
  entryDate: string; // YYYY-MM-DD or '' (no date recorded)
  recorder: string;
  recordedAt: Date;
}

export function renderActionRecordedEmail(input: {
  candidate: CandidateRef;
  lines: ActionRecordedLine[];
  baseUrl: string;
  muteUrl?: string | null;
  settingsUrl: string;
}): { subject: string; html: string; text: string } {
  const name = candidateDisplayName(input.candidate);
  const subject = `${conversationSubject(input.candidate)} — action recorded`;
  const link = `${input.baseUrl}/candidates/${input.candidate.publicId}`;
  const contract = input.candidate.contractName && !redactPii() ? input.candidate.contractName : null;

  const intro = input.lines.length === 1
    ? `Action recorded on <strong>${esc(name)}</strong>`
    : `${input.lines.length} actions recorded on <strong>${esc(name)}</strong>`;

  const lineHtml = (l: ActionRecordedLine) => `
    <tr><td style="padding:0 0 14px;">
      <p style="margin:0 0 4px;font-size:14px;color:#1E2A45;"><strong>${esc(l.label)}</strong>
        ${l.entryDate ? `<span style="color:#6B7280;font-weight:400;">· dated ${esc(l.entryDate)}</span>` : ''}</p>
      <p style="margin:0;font-size:13px;color:#6B7280;">Recorded by ${esc(l.recorder)} · ${esc(fmtDateTime(l.recordedAt))}</p>
    </td></tr>`;

  const rows = [
    `<tr><td style="padding:0 0 14px;"><p style="margin:0;font-size:15px;color:#1E2A45;">${intro}${contract ? ` <span style="color:#6B7280;">· ${esc(contract)}</span>` : ''}</p></td></tr>`,
    ...input.lines.map(lineHtml),
    buttonHtml(link, 'Open in ClearTrack'),
  ].join('');

  const footerLinks = [
    input.muteUrl ? `<a href="${esc(input.muteUrl)}" style="color:#6B7280;">Mute emails for this candidate</a>` : null,
    `<a href="${esc(input.settingsUrl)}" style="color:#6B7280;">Notification settings</a>`,
  ].filter(Boolean).join(' · ');

  const html = shell('Action recorded', rows, `<br/>${footerLinks}`);

  const textParts: string[] = [
    `ClearTrack — Action recorded`,
    ``,
    `${input.lines.length === 1 ? 'Action recorded on' : `${input.lines.length} actions recorded on`} ${name}${contract ? ` (${contract})` : ''}`,
    ``,
    ...input.lines.map((l) => `${l.label}${l.entryDate ? ` · dated ${l.entryDate}` : ''}\nRecorded by ${l.recorder} · ${fmtDateTime(l.recordedAt)}\n`),
    `Open in ClearTrack: ${link}`,
    ``,
    `--`,
  ];
  if (input.muteUrl) textParts.push(`Mute emails for this candidate: ${input.muteUrl}`);
  textParts.push(`Notification settings: ${input.settingsUrl}`);

  return { subject, html, text: textParts.join('\n') };
}
