import { prisma } from '@/lib/db';

/**
 * R-S1 (2026-09-10): mute check for system-triggered DIRECT sends.
 *
 * `candidate_mutes` is a per-(user, candidate) row set by the recipient
 * ("stop ambient noise from this record"). The queued path (enqueue.ts)
 * has honoured it since Phase 9; the direct create-time and cleared sends
 * predate the queue and never consulted it (logged defect R-S3).
 *
 * Accepts a linked user id, or an email that is resolved case-insensitively
 * against the users table. Unlinked personnel and the candidate's own
 * personal email have no user row and therefore no mute row — they always
 * return false (unaffected by mute, by construction).
 *
 * Send-update: a FIRST send deliberately does NOT call this; a verified
 * RESEND of already-dated labels does (R-S1 amended, Phase 58 — see
 * send-update/route.ts).
 */
export async function isMuted(
  candidateId: number,
  recipient: { userId?: number | null; email?: string | null },
): Promise<boolean> {
  let userId = recipient.userId ?? null;
  if (userId == null) {
    const email = (recipient.email || '').trim().toLowerCase();
    if (!email) return false;
    // Exact lowercase match first (uses the unique index); case-insensitive
    // fallback mirrors lib/candidate-personnel.ts linking (users table is small).
    const user =
      (await prisma.user.findUnique({ where: { email }, select: { id: true } })) ??
      (await prisma.user.findFirst({ where: { email: { equals: email, mode: 'insensitive' } }, select: { id: true } }));
    if (!user) return false;
    userId = user.id;
  }
  const mute = await prisma.candidateMute.findUnique({
    where: { userId_candidateId: { userId, candidateId } },
    select: { id: true },
  });
  return mute != null;
}
