export const dynamic = 'force-dynamic';
import { prisma } from '@/lib/db';
import { verifyMuteSignature, buildMuteUrl } from '@/lib/email/reply-address';
import { logAuditEvent } from '@/lib/audit-log';

// Phase 2B item 3: HMAC-signed one-click mute from the email footer.
// Works WITHOUT login: the signature (scoped to candidate+user) is the
// authorization. It can ONLY toggle a per-candidate mute for the exact
// user+candidate pair baked into the signed URL — global notification
// settings are NOT reachable from an unauthenticated link. Audited.

function page(title: string, body: string, status = 200) {
  return new Response(
    `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} · ClearTrack</title></head>
<body style="margin:0;font-family:'Segoe UI',Arial,sans-serif;background:#F4F2EE;">
<div style="max-width:480px;margin:64px auto;background:#fff;border:1px solid #E5E7EB;border-radius:8px;overflow:hidden;">
  <div style="background:#1E2A45;padding:14px 24px;color:#fff;font-weight:700;">ClearTrack</div>
  <div style="padding:24px;color:#374151;font-size:14px;line-height:1.6;">
    <h2 style="margin:0 0 8px;font-size:17px;color:#1E2A45;">${title}</h2>
    ${body}
  </div>
</div>
</body></html>`,
    { status, headers: { 'Content-Type': 'text/html; charset=utf-8' } },
  );
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  const candidatePublicId = url.searchParams.get('c') || '';
  const userIdRaw = url.searchParams.get('u') || '';
  const sig = url.searchParams.get('sig') || '';
  const action = url.searchParams.get('action') === 'unmute' ? 'unmute' : 'mute';

  const userId = Number(userIdRaw);
  if (!candidatePublicId || !Number.isSafeInteger(userId) || !/^[0-9a-f]{16}$/.test(sig)) {
    return page('Invalid link', '<p>This link is malformed or incomplete.</p>', 400);
  }
  if (!verifyMuteSignature(candidatePublicId, userId, sig)) {
    return page('Link not valid', '<p>This link’s signature is invalid or has been tampered with. No changes were made.</p>', 403);
  }

  const candidate = await prisma.candidate.findUnique({
    where: { publicId: candidatePublicId },
    select: { id: true, firstName: true, lastName: true },
  });
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { id: true, email: true, name: true } });
  if (!candidate || !user) {
    return page('Link not valid', '<p>The candidate or account referenced by this link no longer exists.</p>', 404);
  }

  const candidateName = `${candidate.firstName} ${candidate.lastName}`.trim();
  const baseUrl = process.env.NEXTAUTH_URL || 'https://cleartrack.abacusai.app';

  if (action === 'mute') {
    await prisma.candidateMute.upsert({
      where: { userId_candidateId: { userId, candidateId: candidate.id } },
      update: {},
      create: { userId, candidateId: candidate.id },
    });
    await logAuditEvent({
      userId, userEmail: user.email, userName: user.name,
      action: 'candidate_muted', details: `candidate ${candidate.id} muted (one-click email link)`,
    });
    const unmuteUrl = `${buildMuteUrl(baseUrl, candidatePublicId, userId)}&action=unmute`;
    return page(
      'Emails muted',
      `<p>You will no longer receive update emails for <strong>${candidateName}</strong>. @mentions addressed to you will still come through.</p>
       <p><a href="${unmuteUrl}" style="color:#2563EB;">Undo — unmute emails for this candidate</a></p>`,
    );
  }

  await prisma.candidateMute.deleteMany({ where: { userId, candidateId: candidate.id } });
  await logAuditEvent({
    userId, userEmail: user.email, userName: user.name,
    action: 'candidate_unmuted', details: `candidate ${candidate.id} unmuted (one-click email link)`,
  });
  const muteUrl = buildMuteUrl(baseUrl, candidatePublicId, userId);
  return page(
    'Emails restored',
    `<p>You will receive update emails for <strong>${candidateName}</strong> again.</p>
     <p><a href="${muteUrl}" style="color:#2563EB;">Mute emails for this candidate again</a></p>`,
  );
}
