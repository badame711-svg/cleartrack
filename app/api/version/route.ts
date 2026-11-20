export const dynamic = 'force-dynamic';

import { NextResponse } from 'next/server';
import { BUILD_ID, BUILT_AT } from '@/lib/version';

// P.1 build fingerprint — UNAUTHENTICATED by design.
// Returns ONLY the opaque build id and its build timestamp. No phase names,
// no commit text, no environment data. The id -> phase mapping lives in the
// ledger, not in this response.
export async function GET() {
  return NextResponse.json(
    { buildId: BUILD_ID, builtAt: BUILT_AT },
    { headers: { 'Cache-Control': 'no-store' } },
  );
}
