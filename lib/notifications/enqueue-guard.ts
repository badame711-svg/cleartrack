// Phase 9 item 5: DEV ENQUEUE GUARD (safety fix — ruling R-K/R-L).
//
// Hazard class: the database (and its NotificationQueue) is shared between
// dev and production; the production poller drains ANY sendable queue row
// regardless of which environment created it. The R1 poller inversion
// stopped dev from SENDING; this guard stops dev from ENQUEUEING.
//
// Chosen variant (the simpler of the two allowed): SUPPRESS — when
// NODE_ENV !== 'production', the enqueue paths write NOTHING to the queue
// (no new rows, no coalesce updates) and log one line per suppressed
// enqueue. No rows in a special state, no new statuses, no schema impact.
//
// Production behavior is byte-identical: enqueueGuardActive() is false when
// NODE_ENV === 'production', so every callsite falls through to the
// pre-existing code unchanged. The only production-visible addition is the
// one boot decision line below (required by the ruling), logged alongside
// the poller decision line.

const g = globalThis as any;

export function enqueueGuardActive(): boolean {
  return process.env.NODE_ENV !== 'production';
}

// One boot/first-use decision line, in the style of the poller decision line.
export function logEnqueueGuardDecisionOnce(): void {
  if (g.__cleartrackEnqueueGuardDecisionLogged) return;
  g.__cleartrackEnqueueGuardDecisionLogged = true;
  if (enqueueGuardActive()) {
    console.log(
      `[cleartrack] notification enqueue guard ACTIVE — reason: NODE_ENV=${process.env.NODE_ENV ?? '(unset)'} (enqueue writes nothing outside production; each suppressed enqueue is logged)`
    );
  } else {
    console.log(
      '[cleartrack] notification enqueue guard INACTIVE — reason: NODE_ENV=production (enqueue path unchanged)'
    );
  }
}

// One line per suppressed enqueue.
export function logSuppressedEnqueue(context: string): void {
  logEnqueueGuardDecisionOnce();
  console.log(`[cleartrack] enqueue SUPPRESSED by dev guard — ${context}`);
}
