export const dynamic = 'force-dynamic';
import { NextResponse } from 'next/server';
import { requireUser } from '@/lib/access';
import { forbidden } from '@/lib/auth-guard';
import { processNotificationQueue } from '@/lib/notifications/processor';
import { sweepOverdueReminders } from '@/lib/notifications/overdue';

// Manual drain of the notification queue. The 30s in-process poller is the
// primary mechanism; this route exists for tests and operational nudges.
// Phase 3 item 4b: admin-only (processing is idempotent — rows are claimed
// atomically — but drain remains an operational action, not a user one).
// Phase 4B §7.5: pass { sweepOverdue: true } to run the overdue-reminder
// sweep (enqueue) before draining — used by tests for deterministic timing.
export async function POST(request: Request) {
  const auth = await requireUser();
  if (auth.response) return auth.response;
  if (auth.user.role !== 'admin') return forbidden();
  let sweep: { candidatesChecked: number; enqueued: number } | undefined;
  try {
    const body = await request.json().catch(() => ({}));
    if (body?.sweepOverdue === true) sweep = await sweepOverdueReminders();
  } catch { /* no body — plain drain */ }
  const stats = await processNotificationQueue();
  return NextResponse.json(sweep ? { ...stats, sweep } : stats);
}
