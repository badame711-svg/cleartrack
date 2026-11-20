// One-click mute link signing.
//
// Phase 7 Stage 1 (descope): inbound email replies were removed — the
// reply-address builder/parser (buildReplyAddress, parseReplyAddress,
// parseReplyToken, verifyReplySignature) is gone with the inbound webhook.
// What remains is the one-click mute link machinery used in notification
// email footers.
//
// INBOUND_HMAC_SECRET is deliberately RETAINED (not asserted at boot any
// more): mute-link signatures are derived from it, and mute links already
// delivered in past emails must keep verifying. Rotating or removing the
// secret would invalidate every previously emailed mute link.

import crypto from 'crypto';

function hmac16(payload: string): string {
  const secret = process.env.INBOUND_HMAC_SECRET;
  if (!secret) throw new Error('INBOUND_HMAC_SECRET is not set');
  return crypto.createHmac('sha256', secret).update(payload).digest('hex').slice(0, 16);
}

// One-click mute links (notification email footers). Distinct HMAC context
// ("mute|...") from the retired reply-address scheme, so historical reply
// tokens can never be replayed as mute tokens.
export function muteSignature(candidatePublicId: string, userId: number): string {
  return hmac16(`mute|${candidatePublicId}|${userId}`);
}

export function buildMuteUrl(baseUrl: string, candidatePublicId: string, userId: number): string {
  const sig = muteSignature(candidatePublicId, userId);
  return `${baseUrl}/api/mute/one-click?c=${encodeURIComponent(candidatePublicId)}&u=${userId}&sig=${sig}`;
}

export function verifyMuteSignature(candidatePublicId: string, userId: number, sig: string): boolean {
  const expected = muteSignature(candidatePublicId, userId);
  try {
    return crypto.timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(sig, 'hex'));
  } catch {
    return false;
  }
}
