-- ============================================================================
-- DO NOT EXECUTE — HISTORICAL PROVENANCE ONLY (Phase 24A ruling, 2026-08-20).
-- This migration was already applied on 2026-08-03 (Phase 7 Stage 2 teardown).
-- Retained solely as the audit-trail record of that destructive operation.
-- The tables/columns it drops no longer exist; re-running is forbidden.
-- ============================================================================
-- Phase 7 Stage 2 teardown migration — AUTHORED for review; run ONLY via
-- scripts/migrations/run-phase7-stage2-teardown.ts, ONLY after the Stage 2
-- deploy is live and verified, and ONLY after the re-list gate passes
-- (baseline 2026-07-31 Item 0c: 14 storage objects; table counts
-- 23/7/1/3/1/1/30/3).
--
-- Drops the 8 removed-feature tables (dependency order: children first)
-- and 4 intake-link columns on candidates.
-- R1 AMENDMENT (Stage 2 build review, 2026-08-03): intake_link_token is NOT
-- dropped in Phase 7 — the column is NOT NULL and the deployed Prisma client
-- still declares the field; dropping it here would break every candidate
-- read/create (P2022). Final removal is Phase 8 (schema field removal →
-- deploy → micro-migration dropping the column, in that order).
-- R2: no DROP TYPE statements — the three requirement enums' DB types stay;
-- schema and DB remain in sync. Both removed together in Phase 8.
-- Audit rows (audit_logs) are NEVER touched by this migration.

-- 1. Children of candidate_requirements
DROP TABLE IF EXISTS training_progress;
DROP TABLE IF EXISTS ink_submission_pages;

-- 2. Children of contract_packages / requirement_templates
DROP TABLE IF EXISTS package_items;

-- 3. candidate_requirements (references requirement_templates, candidates)
DROP TABLE IF EXISTS candidate_requirements;

-- 4. Parents
DROP TABLE IF EXISTS requirement_templates;
DROP TABLE IF EXISTS contract_packages;

-- 5. Standalone removed-feature tables
DROP TABLE IF EXISTS portal_otp_codes;
DROP TABLE IF EXISTS inbound_email_rejects;

-- 6. Intake-link columns on candidates (intake_link_token EXCLUDED per R1)
ALTER TABLE candidates
  DROP COLUMN IF EXISTS intake_link_sent_at,
  DROP COLUMN IF EXISTS intake_link_opened_at,
  DROP COLUMN IF EXISTS intake_link_expires_at,
  DROP COLUMN IF EXISTS intake_submitted_at;
