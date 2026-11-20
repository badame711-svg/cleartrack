export const dynamic = 'force-dynamic';
// Phase 42B §4: READ-ONLY counts for the preview band. GET only. Returns the
// enforced ("their data") and admin ("all records") counts for the honoured
// preview role. No preview → 400. Writes nothing, grants nothing.
import { NextResponse } from 'next/server';
import { requireUser } from '@/lib/access';
import { getPreviewRole, getPreviewScope, previewCounts } from '@/lib/preview-role-server';

export async function GET() {
  const auth = await requireUser();
  if (auth.response) return auth.response;
  const user = auth.user;
  const preview = getPreviewRole(user.role);
  if (!preview) return NextResponse.json({ error: 'No role preview active' }, { status: 400 });
  try {
    const counts = await previewCounts(preview, user);
    return NextResponse.json({ role: preview, scope: getPreviewScope(preview), ...counts });
  } catch (error) {
    console.error('Error computing preview counts:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
