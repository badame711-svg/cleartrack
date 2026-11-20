export const dynamic = 'force-dynamic';
import { NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { requireUser, requireCandidateAccess, resolveCandidateId } from '@/lib/access';
import { forbidden } from '@/lib/auth-guard';
import { enqueueMessageNotifications } from '@/lib/notifications/enqueue';
import { sanitizeFreeText } from '@/lib/sanitize';
import { buildConversationEvents, buildMessageReceipts } from '@/lib/conversation-feed';
import { getEmployeeConversionBoundary } from '@/lib/employee-conversion';
import { logAuditEvent, getRequestMeta } from '@/lib/audit-log';

// Phase 5B: the Conversation feed is a unified timeline of human messages +
// derived lifecycle events, merged SERVER-SIDE into one sorted feed with a
// `type` field — clients never assemble it. Events are identical at both
// access levels and excluded from unread/message counts.
export async function GET(request: Request, { params }: { params: { id: string } }) {
  const auth = await requireUser();
  if (auth.response) return auth.response;
  const user = auth.user;

  try {
    const candidateId = await resolveCandidateId(params?.id ?? '');
    if (!candidateId) return NextResponse.json({ error: 'Not found' }, { status: 404 });

    const access = await requireCandidateAccess(user, candidateId);
    if (!access) return forbidden();

    // Phase 25B: on employee records the chat starts fresh at conversion —
    // candidate-phase messages/events are hidden. Boundary is derived from the
    // conversion audit row (null for records that were never candidates).
    const person = await prisma.candidate.findUnique({
      where: { id: candidateId },
      select: { personType: true },
    });
    const boundary =
      person?.personType === 'employee' ? await getEmployeeConversionBoundary(candidateId) : null;

    const [messagesAll, events, receipts] = await Promise.all([
      prisma.message.findMany({ where: { candidateId }, orderBy: { createdAt: 'asc' } }),
      buildConversationEvents(candidateId),
      buildMessageReceipts(candidateId),
    ]);
    const messages = boundary
      ? messagesAll.filter((m) => m.createdAt >= boundary)
      : messagesAll;

    const feed: any[] = [
      ...messages.map((m) => ({
        type: 'message',
        id: m.id,
        senderRole: m.senderRole,
        senderName: m.senderName,
        senderEmail: m.senderEmail,
        body: m.body,
        channel: m.channel,
        mentions: m.mentions,
        createdAt: m.createdAt.toISOString(),
        receipt: receipts.get(m.id) ?? null,
      })),
      ...(boundary ? events.filter((e: any) => new Date(e.at) >= boundary) : events),
    ].sort((a: any, b: any) => {
      const ta: string = a.type === 'message' ? a.createdAt : a.at;
      const tb: string = b.type === 'message' ? b.createdAt : b.at;
      if (ta !== tb) return ta < tb ? -1 : 1;
      // Tie-break: events before messages at the same instant.
      return (a.type === 'event' ? 0 : 1) - (b.type === 'event' ? 0 : 1);
    });

    // messageCount = human messages only (events never count).
    return NextResponse.json({ feed, messageCount: messages.length });
  } catch (error: any) {
    console.error('Conversation feed error:', error);
    return NextResponse.json({ error: 'Failed to load conversation' }, { status: 500 });
  }
}

export async function POST(request: Request, { params }: { params: { id: string } }) {
  const auth = await requireUser();
  if (auth.response) return auth.response;
  const user = auth.user;

  try {
    const candidateId = await resolveCandidateId(params?.id ?? '');
    if (!candidateId) return NextResponse.json({ error: 'Not found' }, { status: 404 });

    const access = await requireCandidateAccess(user, candidateId);
    if (!access) return forbidden();

    // Phase 7 Stage 1: messaging is ONE-WAY — only admin and security may
    // post. Recruiters and managers keep read access (history, unread badges)
    // but receive 403 on any compose attempt. Anonymous callers never reach
    // here (requireUser → 401).
    if (user.role !== 'admin' && user.role !== 'security') {
      return forbidden();
    }

    const body = await request.json();
    const { mentions } = body ?? {};
    // C.1 (24C): sanitize the message body at the write path (strips control
    // characters except \n\t, trims). Length limit applies to the sanitized text.
    const message =
      typeof body?.message === 'string' ? sanitizeFreeText(body.message) : '';
    if (!message) {
      return NextResponse.json({ error: 'Message is required' }, { status: 400 });
    }
    if (message.length > 4000) {
      return NextResponse.json({ error: 'Message exceeds 4,000 character limit' }, { status: 400 });
    }

    // Phase 2A §5.2: mentions arrive as resolved userIds. Validate server-side
    // against the candidate's linked personnel so a client can't mention
    // arbitrary users. Invalid ids are dropped, not rejected.
    let validMentions: number[] = [];
    if (Array.isArray(mentions) && mentions.length > 0) {
      const requested = Array.from(new Set(mentions.filter((m: any) => Number.isSafeInteger(m))));
      if (requested.length > 0) {
        const rows = await prisma.candidatePersonnel.findMany({
          where: { candidateId, userId: { in: requested as number[] } },
          select: { userId: true },
        });
        const allowed = new Set(rows.map((r) => r.userId));
        validMentions = (requested as number[]).filter((id) => allowed.has(id));
      }
    }

    const candidate = await prisma.candidate.findUnique({
      where: { id: candidateId },
      include: { assignments: { include: { recruiter: { select: { id: true, name: true, email: true } } } } },
    });
    if (!candidate) return NextResponse.json({ error: 'Candidate not found' }, { status: 404 });

    // Phase 7 Stage 1: all outbound updates are posted as 'security' — the
    // only composing roles are admin (maps to security) and security.
    // Historical rows keep their original senderRole values for rendering.
    const msg = await prisma.message.create({
      data: {
        candidateId,
        senderRole: 'security' as any,
        senderName: user.name,
        senderEmail: user.email,
        body: message,
        mentions: validMentions,
      },
    });

    // Touch candidate updatedAt so it sorts to top across all views
    await prisma.candidate.update({
      where: { id: candidateId },
      data: { updatedAt: new Date() },
    });

    // Auto-mark the conversation as read for the sender so they never see an
    // unread badge for their own message. Only the other assigned personnel
    // should be notified of new messages.
    await prisma.messageReadStatus.upsert({
      where: { userId_candidateId: { userId: user.id, candidateId } },
      update: { lastReadAt: msg.createdAt },
      create: { userId: user.id, candidateId, lastReadAt: msg.createdAt },
    });

    // Phase 44 §3 (F-2): one audit row per posted update — ids and counts
    // only, never the body. Best effort; the message is already saved.
    try {
      const { ipAddress, userAgent } = getRequestMeta(request);
      await logAuditEvent({
        userId: user.id, userEmail: user.email, userName: user.name,
        action: 'message_posted',
        details: JSON.stringify({ candidateId, messageId: msg.id, length: message.length, mentionCount: validMentions.length }),
        ipAddress, userAgent,
      });
    } catch (auditErr) {
      console.error('message_posted audit failed (non-fatal):', auditErr);
    }

    // Phase 2B §5.3: recipients = union of this candidate's CandidatePersonnel
    // rows (all roles) minus the sender — never all security users. Sends are
    // enqueued in the DB-backed NotificationQueue (debounce/digest/mention
    // handling lives there) and dispatched by the queue processor.
    try {
      await enqueueMessageNotifications({
        candidateId,
        messageId: msg.id,
        sender: { id: user.id, email: user.email },
        mentionUserIds: validMentions,
      });
    } catch (emailErr) {
      // Never fail the request because of notification issues — the message is saved.
      console.error('Notification enqueue error (non-fatal):', emailErr);
    }

    return NextResponse.json(msg);
  } catch (error: any) {
    console.error('Message error:', error);
    return NextResponse.json({ error: 'Failed to send message' }, { status: 500 });
  }
}
