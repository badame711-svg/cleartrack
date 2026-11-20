// Phase 75: admin-only demo dataset instrument.
//  GET  -> { activeIds }                      (status for the page)
//  POST { action: 'add' | 'remove' }          (one transaction each)
//  POST { action: 'geocode' }                 (map missing locations, all active records)
// The server re-checks role === 'admin' on EVERY call (preview role ignored:
// requireUser returns the real account). Emits nothing: no email, push or
// notification_queue row is ever produced by this route (see lib/demo-seed.ts).
export const dynamic = 'force-dynamic';

import { NextResponse } from 'next/server';
import { requireUser } from '@/lib/access';
import { forbidden } from '@/lib/auth-guard';
import { getRequestMeta } from '@/lib/audit-log';
import { DemoSeedError, findActiveDemoIds, geocodeMissingLocations, removeDemoRecords, seedDemoRecords } from '@/lib/demo-seed';

export async function GET() {
  const auth = await requireUser();
  if (auth.response) return auth.response;
  if (auth.user.role !== 'admin') return forbidden();
  const activeIds = await findActiveDemoIds();
  return NextResponse.json({ activeIds });
}

export async function POST(request: Request) {
  const auth = await requireUser();
  if (auth.response) return auth.response;
  const user = auth.user;
  if (user.role !== 'admin') return forbidden();

  let body: any = {};
  try { body = await request.json(); } catch { body = {}; }
  const action = body?.action;
  if (action !== 'add' && action !== 'remove' && action !== 'geocode') {
    return NextResponse.json({ error: 'action must be "add", "remove" or "geocode"' }, { status: 400 });
  }

  const meta = getRequestMeta(request);
  const actor = { id: user.id, email: user.email, name: user.name };
  try {
    if (action === 'add') {
      const result = await seedDemoRecords(actor, meta);
      return NextResponse.json({ ok: true, action, ...result }, { status: 201 });
    }
    if (action === 'geocode') {
      const result = await geocodeMissingLocations(actor, meta);
      return NextResponse.json({ ok: true, action, ...result });
    }
    const result = await removeDemoRecords(actor, meta);
    return NextResponse.json({ ok: true, action, ...result });
  } catch (error: any) {
    if (error instanceof DemoSeedError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    console.error('Demo data error:', error);
    return NextResponse.json({ error: 'Demo data operation failed — nothing was written' }, { status: 500 });
  }
}
