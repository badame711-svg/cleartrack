// ============================================================================
// DO NOT EXECUTE — HISTORICAL PROVENANCE ONLY (Phase 24A ruling, 2026-08-20).
// This script was already run to completion on 2026-08-03 (Phase 7 Stage 2
// teardown). It is retained solely as the audit-trail record of that
// destructive operation. The tables/columns it drops no longer exist;
// re-running it against any database is forbidden.
// ============================================================================
// Phase 7 Stage 2 teardown runner — AUTHORED during BUILD; DO NOT RUN until:
//   1. Stage 2 deploy is live and verified in production, AND
//   2. The re-list gate has passed (storage objects + table counts match the
//      2026-07-31 Item 0c baseline: 14 objects; counts 23/7/1/3/1/1/30/3), AND
//   3. The architect has given explicit go for teardown.
//
// Safety: refuses to run unless RUN_TEARDOWN=YES is set in the environment.
// Uses raw SQL because the Prisma client no longer has the dropped models.
// Records one audit row per dropped table (with its final row count) plus one
// for the candidates column drop, then verifies audit_logs row count moved by
// exactly the number of rows this script created (audit log otherwise untouched).

import { PrismaClient } from '@prisma/client';
import { readFileSync } from 'fs';
import path from 'path';

const prisma = new PrismaClient();

const TABLES = [
  'training_progress',
  'ink_submission_pages',
  'package_items',
  'candidate_requirements',
  'requirement_templates',
  'contract_packages',
  'portal_otp_codes',
  'inbound_email_rejects',
] as const;

// R1 AMENDMENT: intake_link_token is NOT in this list — it stays in Phase 7
// (NOT NULL column still declared by the deployed Prisma client; Phase 8 drops it).
const CANDIDATE_COLUMNS = [
  'intake_link_sent_at',
  'intake_link_opened_at',
  'intake_link_expires_at',
  'intake_submitted_at',
] as const;

async function count(sql: string): Promise<number> {
  const rows = (await prisma.$queryRawUnsafe(sql)) as Array<{ n: bigint }>;
  return Number(rows[0].n);
}

async function tableExists(table: string): Promise<boolean> {
  const rows = (await prisma.$queryRawUnsafe(
    `SELECT COUNT(*)::bigint AS n FROM information_schema.tables WHERE table_schema='public' AND table_name='${table}'`,
  )) as Array<{ n: bigint }>;
  return Number(rows[0].n) > 0;
}

async function main() {
  if (process.env.RUN_TEARDOWN !== 'YES') {
    console.error('REFUSED: set RUN_TEARDOWN=YES to execute the teardown migration.');
    process.exit(1);
  }

  // ---- Pre-flight: capture per-table counts and audit_logs baseline ----
  const auditBefore = await count('SELECT COUNT(*)::bigint AS n FROM audit_logs');
  console.log(`audit_logs rows BEFORE: ${auditBefore}`);

  const tableCounts: Record<string, number> = {};
  for (const t of TABLES) {
    if (await tableExists(t)) {
      tableCounts[t] = await count(`SELECT COUNT(*)::bigint AS n FROM ${t}`);
    } else {
      tableCounts[t] = -1; // already absent
    }
    console.log(`  ${t}: ${tableCounts[t] === -1 ? 'ABSENT' : tableCounts[t] + ' rows'}`);
  }

  // ---- Audit rows (one per table + one for the column drop) ----
  let auditRowsCreated = 0;
  const auditIds: number[] = [];
  for (const t of TABLES) {
    const row = await prisma.auditLog.create({
      data: {
        userEmail: 'system',
        userName: 'Phase 7 Stage 2 teardown',
        action: 'phase7_teardown_table_dropped',
        category: 'admin',
        details: JSON.stringify({ table: t, rowCountAtDrop: tableCounts[t] }),
      },
    });
    auditIds.push(row.id);
    auditRowsCreated++;
  }
  const colRow = await prisma.auditLog.create({
    data: {
      userEmail: 'system',
      userName: 'Phase 7 Stage 2 teardown',
      action: 'phase7_teardown_columns_dropped',
      category: 'admin',
      details: JSON.stringify({ table: 'candidates', columns: CANDIDATE_COLUMNS }),
    },
  });
  auditIds.push(colRow.id);
  auditRowsCreated++;
  console.log(`teardown audit rows created: ids ${auditIds.join(', ')}`);

  // ---- Execute migration SQL ----
  const sqlPath = path.join(__dirname, 'phase7-stage2-teardown.sql');
  const sql = readFileSync(sqlPath, 'utf8');
  // Strip "--" comments BEFORE splitting on ';' — the header comments contain
  // semicolons, which the previous order turned into bogus statements.
  const statements = sql
    .replace(/--[^\n]*/g, '')
    .split(';')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  for (const stmt of statements) {
    console.log(`EXEC: ${stmt.replace(/\s+/g, ' ').slice(0, 100)}`);
    await prisma.$executeRawUnsafe(stmt);
  }

  // ---- Post-flight verification ----
  for (const t of TABLES) {
    const exists = await tableExists(t);
    console.log(`  ${t}: ${exists ? 'STILL EXISTS — FAIL' : 'dropped OK'}`);
    if (exists) process.exitCode = 1;
  }
  const colCheck = (await prisma.$queryRawUnsafe(
    `SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name='candidates' AND column_name IN (${CANDIDATE_COLUMNS.map((c) => `'${c}'`).join(',')})`,
  )) as Array<{ column_name: string }>;
  console.log(`candidates intake columns remaining: ${colCheck.length === 0 ? 'NONE (OK)' : colCheck.map((c) => c.column_name).join(', ') + ' — FAIL'}`);
  if (colCheck.length > 0) process.exitCode = 1;

  // R1 AMENDMENT verification: intake_link_token must STILL be present.
  const tokenCol = (await prisma.$queryRawUnsafe(
    `SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name='candidates' AND column_name='intake_link_token'`,
  )) as Array<{ column_name: string }>;
  console.log(`intake_link_token column still present: ${tokenCol.length === 1 ? 'YES (OK per R1)' : 'NO — FAIL'}`);
  if (tokenCol.length !== 1) process.exitCode = 1;

  const auditAfter = await count('SELECT COUNT(*)::bigint AS n FROM audit_logs');
  console.log(`audit_logs rows AFTER: ${auditAfter} (expected ${auditBefore + auditRowsCreated})`);
  if (auditAfter !== auditBefore + auditRowsCreated) {
    console.error('AUDIT LOG ROW COUNT MISMATCH — investigate before proceeding.');
    process.exitCode = 1;
  }

  const candidates = await count('SELECT COUNT(*)::bigint AS n FROM candidates');
  console.log(`candidates table intact: ${candidates} rows`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
