// Phase 70 shell; Phase 71: real Initial Training Tracker export (lib/analytics-reports-export.ts).
export const dynamic = 'force-dynamic';
import { NextRequest } from 'next/server';
import { handleShellExport } from '@/lib/shell-export-handler';

export async function GET(req: NextRequest) {
  return handleShellExport(req, 'initial_training_tracker');
}
