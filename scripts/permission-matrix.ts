// scripts/permission-matrix.ts — Phase 7 Stage 1 permission-matrix suite.
//
// Rewritten for the descoped surface: intake portal, requirements/e-sign,
// intake-setup and inbound email are REMOVED — those routes must 404 for
// every authenticated role (including admin); messaging is one-way
// (admin/security compose; recruiter/manager read-only). The tombstone page
// /intake/[token] must render 200 unauthenticated with zero token processing.
// Surviving Stage-0 assertions (scoping, field stripping, delete/restore,
// audit-log perms, mute) are retained.
//
// Uses DEDICATED seeded test users (@cleartrack.test) — never real staff.
// Test users are deactivated (passwords scrambled) at teardown; the ephemeral
// test candidates are soft-deleted via the DELETE endpoint as part of the
// matrix itself.
//
// Run (isolated server, notification env neutralized):
//   ABACUSAI_API_KEY='' NOTIF_ID_NEW_MESSAGE_NOTIFICATION='pm-dummy' \
//   NOTIF_ID_PERSONNEL_UPDATE='pm-dummy' NOTIF_ID_OVERDUE_DOCUMENTS_REMINDER='pm-dummy' \
//   NEXT_DIST_DIR=.next-pm yarn next dev -p 3100
//   TEST_BASE_URL=http://localhost:3100 npx tsx --require dotenv/config scripts/permission-matrix.ts

import { PrismaClient } from '@prisma/client';
import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import { muteSignature } from '../lib/email/reply-address';

const prisma = new PrismaClient();
const BASE = process.env.TEST_BASE_URL || 'http://localhost:3000';

const TEST_USERS = [
  { key: 'admin',       email: 'test.admin@cleartrack.test',              name: 'Test Admin',              role: 'admin' },
  { key: 'security',    email: 'test.security@cleartrack.test',           name: 'Test Security',           role: 'security' },
  { key: 'recAssigned', email: 'test.recruiter.assigned@cleartrack.test', name: 'Test Recruiter Assigned', role: 'recruiter' },
  { key: 'recOther',    email: 'test.recruiter.other@cleartrack.test',    name: 'Test Recruiter Other',    role: 'recruiter' },
  { key: 'mgrMatch',    email: 'test.manager.match@cleartrack.test',      name: 'Test Manager Match',      role: 'manager' },
  { key: 'mgrOther',    email: 'test.manager.other@cleartrack.test',      name: 'Test Manager Other',      role: 'manager' },
] as const;

type Jar = Map<string, string>;
function absorb(jar: Jar, res: Response) {
  const setCookies: string[] = (res.headers as any).getSetCookie?.() ?? [];
  for (const sc of setCookies) {
    const [pair] = sc.split(';');
    const eq = pair.indexOf('=');
    if (eq > 0) jar.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
  }
}
function cookieHeader(jar: Jar) {
  return Array.from(jar.entries()).map(([k, v]) => `${k}=${v}`).join('; ');
}

async function login(email: string, password: string): Promise<Jar> {
  const jar: Jar = new Map();
  const csrfRes = await fetch(`${BASE}/api/auth/csrf`);
  absorb(jar, csrfRes);
  const { csrfToken } = await csrfRes.json();
  const res = await fetch(`${BASE}/api/auth/callback/credentials`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', cookie: cookieHeader(jar) },
    body: new URLSearchParams({ csrfToken, email, password, redirect: 'false', json: 'true' }),
    redirect: 'manual',
  });
  absorb(jar, res);
  const hasSession = Array.from(jar.keys()).some((k) => k.includes('session-token'));
  if (!hasSession) throw new Error(`Login failed for ${email} (status ${res.status})`);
  return jar;
}

async function call(jar: Jar | null, method: string, path: string, body?: any): Promise<{ status: number; json: any; text?: string }> {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(jar ? { cookie: cookieHeader(jar) } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    redirect: 'manual',
  });
  let json: any = null;
  let text: string | undefined;
  try {
    text = await res.text();
    json = JSON.parse(text);
  } catch { /* non-JSON body */ }
  return { status: res.status, json, text };
}

const results: { name: string; pass: boolean; detail: string }[] = [];
function check(name: string, pass: boolean, detail: string) {
  results.push({ name, pass, detail });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}  ${detail}`);
}

const ANON_BLOCKED = [401, 302, 307];

async function main() {
  // ── Setup: dedicated test users ──
  const passwords = new Map<string, string>();
  // Stage 2 (R2): analytics-export family permission fixtures.
  // Empty permissions array → role DEFAULTS apply (lib/permissions.ts):
  // admin defaults include view_analytics + export_data → authorized.
  // test.security gets its role defaults MINUS export_data (explicit
  // non-empty array overrides defaults) → 403 on export POST while all
  // other security assertions keep passing.
  const PERMS: Record<string, string[]> = {
    security: ['manage_candidates', 'view_analytics', 'view_recruiter_view'],
  };
  for (const u of TEST_USERS) {
    const pw = crypto.randomBytes(18).toString('base64url');
    passwords.set(u.key, pw);
    const passwordHash = await bcrypt.hash(pw, 10);
    const permissions = PERMS[u.key] ?? [];
    await prisma.user.upsert({
      where: { email: u.email },
      update: { passwordHash, role: u.role as any, isActive: true, lastTwoFaAt: new Date(), name: u.name, permissions },
      create: { email: u.email, name: u.name, passwordHash, role: u.role as any, isActive: true, lastTwoFaAt: new Date(), permissions },
    });
  }
  console.log('Seeded 6 dedicated test users (@cleartrack.test)');

  // ── Setup: two ephemeral test candidates ──
  const personnelJson = {
    managers:   [{ name: 'Test Manager Match', email: 'Test.Manager.Match@ClearTrack.Test' }],
    recruiters: [{ name: 'Test Recruiter Assigned', email: 'Test.Recruiter.Assigned@ClearTrack.Test' }],
    security:   [{ name: 'Test Security', email: 'test.security@cleartrack.test' }],
  };
  const users = await prisma.user.findMany({ select: { id: true, email: true } });
  const byEmail = new Map(users.map((x) => [x.email.toLowerCase(), x.id]));
  const recAssignedId = byEmail.get('test.recruiter.assigned@cleartrack.test')!;

  async function makeCandidate(lastName: string): Promise<number> {
    const c = await prisma.candidate.create({
      data: {
        firstName: 'PermMatrix', lastName,
        status: 'new', personnel: personnelJson, formsList: [], formsReceived: [],
        assignments: { create: [{ recruiterId: recAssignedId }] },
      },
    });
    const rows: any[] = [];
    for (const [key, role] of [['managers', 'manager'], ['recruiters', 'recruiter'], ['security', 'security']] as const) {
      for (const p of (personnelJson as any)[key] ?? []) {
        const email = p.email.trim().toLowerCase();
        rows.push({ candidateId: c.id, role, name: p.name, email, userId: byEmail.get(email) ?? null });
      }
    }
    await prisma.candidatePersonnel.createMany({ data: rows, skipDuplicates: true });
    return c.id;
  }
  const candA = await makeCandidate('TestA');
  const candB = await makeCandidate('TestB');
  console.log(`Created test candidates ${candA} (A) and ${candB} (B)`);

  try {
    // ── Logins ──
    const jars = new Map<string, Jar>();
    for (const u of TEST_USERS) {
      jars.set(u.key, await login(u.email, passwords.get(u.key)!));
    }
    console.log('All 6 test users logged in');

    // ── SECTION 1: removed routes → 404 for EVERY authenticated role (incl. admin) ──
    const REMOVED: [string, string, any][] = [
      ['GET',  `/api/candidates/${candA}/requirements`, undefined],
      ['POST', `/api/candidates/${candA}/requirements`, {}],
      ['POST', `/api/candidates/${candA}/regenerate-intake-link`, {}],
      ['GET',  '/api/intake-setup/templates', undefined],
      ['POST', '/api/intake-setup/templates', {}],
      ['GET',  '/api/intake-setup/packages', undefined],
      ['POST', '/api/intake-setup/packages', {}],
      ['GET',  '/api/intake/pm-matrix-nonexistent-token', undefined],
      ['POST', '/api/intake/pm-matrix-nonexistent-token/submit', {}],
      ['POST', '/api/inbound-email', {}],
      ['GET',  '/api/shared/pm-matrix-nonexistent-token', undefined],
    ];
    for (const [m, p, b] of REMOVED) {
      for (const key of ['admin', 'security', 'recAssigned', 'mgrMatch'] as const) {
        const r = await call(jars.get(key)!, m, p, b);
        check(`removed ${m} ${p} [${key}] → 404`, r.status === 404, `status=${r.status}`);
      }
      // Anon: removed public carves now hit the auth wall (307) or 404 — both
      // mean zero handler execution; owner accepted the auth-wall shape (R4).
      const rAnon = await call(null, m, p, b);
      check(`removed ${m} ${p} [anon] → 404/auth-wall`, [...ANON_BLOCKED, 404].includes(rAnon.status), `status=${rAnon.status}`);
    }
    {
      const r = await call(null, 'POST', '/api/signup', { email: 'x@y.z', password: 'p' });
      check('POST /api/signup [anon] → 404 (hard-disabled)', r.status === 404, `status=${r.status}`);
    }

    // ── SECTION 2: tombstone page — 200 unauthenticated, zero token processing ──
    {
      const res = await fetch(`${BASE}/intake/pm-matrix-tombstone-check-token`, { redirect: 'manual' });
      const html = await res.text();
      const ok = res.status === 200 && /no longer in service/i.test(html);
      check('tombstone GET /intake/<any-token> [anon] → 200 + notice', ok, `status=${res.status} hasNotice=${/no longer in service/i.test(html)}`);
      // The token must not appear in any RENDERED markup. (Next.js reflects the
      // request URL inside framework <script> payloads for every route — that is
      // URL echo, not token processing; the page component takes no params.)
      const visible = html.replace(/<script[\s\S]*?<\/script>/gi, '');
      check('tombstone visible markup does not render the token', !visible.includes('pm-matrix-tombstone-check-token'), `renderedEcho=${visible.includes('pm-matrix-tombstone-check-token')}`);
    }

    // ── SECTION 3: one-way messaging — compose admin/security only ──
    for (const [key, exp] of [['admin', 200], ['security', 200], ['recAssigned', 403], ['recOther', 403], ['mgrMatch', 403], ['mgrOther', 403]] as const) {
      const r = await call(jars.get(key)!, 'POST', `/api/candidates/${candA}/messages`, { message: `pm stage1 message from ${key}` });
      let ok = r.status === exp;
      let detail = `status=${r.status} expected=${exp}`;
      if (exp === 200 && ok) {
        ok = r.json?.senderRole === 'security';
        detail += ` senderRole=${r.json?.senderRole} expected=security`;
      }
      check(`POST messages [${key}]`, ok, detail);
    }
    {
      const rAnon = await call(null, 'POST', `/api/candidates/${candA}/messages`, { message: 'x' });
      check('POST messages [anon] blocked', ANON_BLOCKED.includes(rAnon.status), `status=${rAnon.status}`);
      const rLong = await call(jars.get('admin')!, 'POST', `/api/candidates/${candA}/messages`, { message: 'x'.repeat(4001) });
      check('POST messages >4000 chars → 400', rLong.status === 400, `status=${rLong.status}`);
    }
    // Read access survives for recruiter/manager (history + unread badges)
    for (const key of ['recAssigned', 'mgrMatch'] as const) {
      const r = await call(jars.get(key)!, 'GET', `/api/candidates/${candA}/messages`);
      const feed: any[] = Array.isArray(r.json?.feed) ? r.json.feed : [];
      const hasCreated = feed.some((i) => i.type === 'event' && i.kind === 'created');
      const hasMessages = feed.some((i) => i.type === 'message');
      check(`GET messages feed [${key}] → 200 typed feed`, r.status === 200 && hasCreated && hasMessages, `status=${r.status} feed=${feed.length} created=${hasCreated} msgs=${hasMessages}`);
      const rRead = await call(jars.get(key)!, 'POST', `/api/candidates/${candA}/messages/read`);
      check(`POST messages/read [${key}] → 200`, rRead.status === 200, `status=${rRead.status}`);
    }
    for (const key of ['recOther', 'mgrOther'] as const) {
      const r = await call(jars.get(key)!, 'GET', `/api/candidates/${candA}/messages`);
      check(`GET messages feed [${key}] → 403`, r.status === 403, `status=${r.status}`);
    }

    // ── SECTION 4: surviving core assertions ──
    for (const [m, p] of [['GET', '/api/candidates'], ['GET', `/api/candidates/${candA}`], ['PATCH', `/api/candidates/${candA}`], ['DELETE', `/api/candidates/${candA}`], ['GET', `/api/candidates/${candA}/messages`], ['POST', `/api/candidates/${candA}/send-update`]] as const) {
      const r = await call(null, m, p, m === 'GET' || m === 'DELETE' ? undefined : {});
      check(`unauth ${m} ${p} blocked`, ANON_BLOCKED.includes(r.status), `status=${r.status}`);
    }
    const listExpect: [string, boolean][] = [['admin', true], ['security', true], ['recAssigned', true], ['recOther', false], ['mgrMatch', true], ['mgrOther', false]];
    for (const [key, shouldSee] of listExpect) {
      const r = await call(jars.get(key)!, 'GET', '/api/candidates');
      const ids = Array.isArray(r.json) ? r.json.map((c: any) => c.id) : [];
      const sees = ids.includes(candA);
      check(`list scoping [${key}]`, r.status === 200 && sees === shouldSee, `status=${r.status} sees=${sees} expected=${shouldSee}`);
    }
    for (const [key, exp] of [['admin', 200], ['security', 200], ['recAssigned', 200], ['recOther', 403], ['mgrMatch', 200], ['mgrOther', 403]] as const) {
      const r = await call(jars.get(key)!, 'GET', `/api/candidates/${candA}`);
      check(`GET detail [${key}]`, r.status === exp, `status=${r.status} expected=${exp}`);
    }
    for (const [key, exp] of [['admin', 200], ['security', 200], ['recAssigned', 403], ['mgrMatch', 403]] as const) {
      const r = await call(jars.get(key)!, 'PATCH', `/api/candidates/${candA}`, { notes: `pm-${key}` });
      check(`PATCH detail [${key}]`, r.status === exp, `status=${r.status} expected=${exp}`);
    }
    const INTERNAL = ['justification', 'specialContingency', 'notes'];
    for (const key of ['recAssigned', 'mgrMatch'] as const) {
      const r = await call(jars.get(key)!, 'GET', `/api/candidates/${candA}`);
      const present = INTERNAL.filter((f) => r.json && f in r.json);
      check(`internal-field stripping [${key}]`, r.status === 200 && present.length === 0 && r.json?._access === 'view', `status=${r.status} present=[${present.join(',')}] access=${r.json?._access}`);
    }
    for (const [key, exp] of [['admin', 200], ['recAssigned', 403]] as const) {
      const r = await call(jars.get(key)!, 'POST', `/api/candidates/${candA}/send-update`, { recipients: [{ name: 'x', email: 'not-an-email' }] });
      check(`POST send-update [${key}]`, r.status === exp, `status=${r.status} expected=${exp}`);
    }
    // publicId resolution survives
    {
      const rDet = await call(jars.get('admin')!, 'GET', `/api/candidates/${candB}`);
      const publicId: string | undefined = rDet.json?.publicId;
      check('publicId present on detail GET', !!publicId, `publicId=${publicId}`);
      if (publicId) {
        const rPub = await call(jars.get('admin')!, 'GET', `/api/candidates/${publicId}`);
        check('GET /api/candidates/[publicId]', rPub.status === 200 && rPub.json?.id === candB, `status=${rPub.status} id=${rPub.json?.id}`);
      }
      const rBad = await call(jars.get('admin')!, 'GET', '/api/candidates/nonexistent-public-id');
      check('GET unknown publicId → 404', rBad.status === 404, `status=${rBad.status}`);
    }
    // audit log admin-only
    {
      const rAdm = await call(jars.get('admin')!, 'GET', '/api/admin/audit-log');
      check('GET audit-log [admin] → 200', rAdm.status === 200 && Array.isArray(rAdm.json?.logs), `status=${rAdm.status}`);
      const rSec = await call(jars.get('security')!, 'GET', '/api/admin/audit-log');
      check('GET audit-log [security] → 403', rSec.status === 403, `status=${rSec.status}`);
      const rAnon = await call(null, 'GET', '/api/admin/audit-log');
      check('GET audit-log [anon] blocked', ANON_BLOCKED.includes(rAnon.status), `status=${rAnon.status}`);
    }
    // notifications/process admin-only
    {
      const rRec = await call(jars.get('recAssigned')!, 'POST', '/api/notifications/process');
      check('POST notifications/process [recruiter] → 403', rRec.status === 403, `status=${rRec.status}`);
      const rAdm = await call(jars.get('admin')!, 'POST', '/api/notifications/process');
      check('POST notifications/process [admin] → 200', rAdm.status === 200, `status=${rAdm.status}`);
    }
    // one-click mute (R2 — the surviving INBOUND_HMAC_SECRET consumer): no login required
    {
      const rDet = await call(jars.get('admin')!, 'GET', `/api/candidates/${candA}`);
      const publicId: string | undefined = rDet.json?.publicId;
      if (!publicId) {
        check('one-click mute valid sig', false, 'no publicId on candidate A');
      } else {
        const sig = muteSignature(publicId, recAssignedId);
        const rOk = await fetch(`${BASE}/api/mute/one-click?c=${publicId}&u=${recAssignedId}&sig=${sig}`, { redirect: 'manual' });
        const row = await prisma.candidateMute.findFirst({ where: { candidateId: candA, userId: recAssignedId } });
        check('one-click mute valid sig, NO login → 200 + mute row', rOk.status === 200 && !!row, `status=${rOk.status} row=${!!row}`);
        // well-formed (16-hex) but WRONG signature → 403
        const rBad = await fetch(`${BASE}/api/mute/one-click?c=${publicId}&u=${recAssignedId}&sig=0000000000000000`, { redirect: 'manual' });
        check('one-click mute tampered sig → 403', rBad.status === 403, `status=${rBad.status}`);
        await prisma.candidateMute.deleteMany({ where: { candidateId: candA, userId: recAssignedId } });
      }
    }
    // Deactivated user → 403 with live session
    {
      await prisma.user.update({ where: { email: 'test.recruiter.other@cleartrack.test' }, data: { isActive: false } });
      const deadJar = jars.get('recOther')!;
      const r = await call(deadJar, 'GET', '/api/candidates');
      check('deactivated user GET /api/candidates → 403', r.status === 403, `status=${r.status}`);
    }
    // DELETE perms + soft delete + restore
    {
      const rSec = await call(jars.get('security')!, 'DELETE', `/api/candidates/${candB}`);
      check('DELETE [security] → 403', rSec.status === 403, `status=${rSec.status}`);
      const rDel = await call(jars.get('admin')!, 'DELETE', `/api/candidates/${candB}`);
      check('DELETE [admin] → 200 (soft)', rDel.status === 200, `status=${rDel.status}`);
      const rList = await call(jars.get('admin')!, 'GET', '/api/candidates');
      const still = Array.isArray(rList.json) && rList.json.some((c: any) => c.id === candB);
      check('deleted candidate absent from default list', rList.status === 200 && !still, `present=${still}`);
      const rRestore = await call(jars.get('admin')!, 'POST', `/api/candidates/${candB}/restore`);
      check('POST restore [admin] → 200', rRestore.status === 200, `status=${rRestore.status}`);
    }
    // ── SECTION 5 (Stage 2, R2): push-alerts admin surface + analytics export ──
    // NOTE: POST /api/admin/push [admin] sends ONE REAL push to the owner's
    // ntfy topic and writes a push_test_sent audit row attributed to
    // test.admin@cleartrack.test — its audit row id is logged below so it is
    // never confused with the owner's smoke-f test press.
    {
      for (const [key, exp] of [['admin', 200], ['security', 403], ['recAssigned', 403]] as const) {
        const r = await call(jars.get(key)!, 'GET', '/api/admin/push');
        check(`GET admin/push [${key}]`, r.status === exp, `status=${r.status} expected=${exp}`);
      }
      const rAnonGet = await call(null, 'GET', '/api/admin/push');
      check('GET admin/push [anon] blocked', ANON_BLOCKED.includes(rAnonGet.status), `status=${rAnonGet.status}`);

      for (const [key, exp] of [['security', 403], ['recAssigned', 403]] as const) {
        const r = await call(jars.get(key)!, 'POST', '/api/admin/push', {});
        check(`POST admin/push [${key}]`, r.status === exp, `status=${r.status} expected=${exp}`);
      }
      const rAnonPost = await call(null, 'POST', '/api/admin/push', {});
      check('POST admin/push [anon] blocked', ANON_BLOCKED.includes(rAnonPost.status), `status=${rAnonPost.status}`);
      // Admin POST last — fires the real (audited) test push.
      const rAdmPost = await call(jars.get('admin')!, 'POST', '/api/admin/push', {});
      check('POST admin/push [admin] → 200', rAdmPost.status === 200, `status=${rAdmPost.status} ok=${rAdmPost.json?.ok}`);
      const pushAudit = await prisma.auditLog.findFirst({
        where: { action: 'push_test_sent', userEmail: 'test.admin@cleartrack.test' },
        orderBy: { createdAt: 'desc' },
        select: { id: true, createdAt: true },
      });
      check('POST admin/push [admin] audited (push_test_sent)', !!pushAudit, `auditRowId=${pushAudit?.id} at=${pushAudit?.createdAt.toISOString()} (MATRIX-generated — not the owner's smoke-f press)`);
    }
    {
      for (const [key, exp] of [['admin', 200], ['recAssigned', 403]] as const) {
        const r = await call(jars.get(key)!, 'GET', '/api/kpi/analytics');
        check(`GET kpi/analytics [${key}]`, r.status === exp, `status=${r.status} expected=${exp}`);
      }
      const rAnonGet = await call(null, 'GET', '/api/kpi/analytics');
      check('GET kpi/analytics [anon] blocked', ANON_BLOCKED.includes(rAnonGet.status), `status=${rAnonGet.status}`);

      // Export POST: admin (view_analytics+export_data) authorized; security
      // (view_analytics only, lacks export_data) → 403; anon blocked.
      const rAdm = await call(jars.get('admin')!, 'POST', '/api/kpi/analytics', { range: 'all_time' });
      check('POST kpi/analytics export [admin, has export_data] → 200', rAdm.status === 200, `status=${rAdm.status}`);
      const rSec = await call(jars.get('security')!, 'POST', '/api/kpi/analytics', { range: 'all_time' });
      check('POST kpi/analytics export [security, lacks export_data] → 403', rSec.status === 403, `status=${rSec.status}`);
      const rAnon = await call(null, 'POST', '/api/kpi/analytics', { range: 'all_time' });
      check('POST kpi/analytics export [anon] blocked', ANON_BLOCKED.includes(rAnon.status), `status=${rAnon.status}`);
    }

    // ── SECTION 5 (Phase 11): read-only candidate view routing ──
    // Recruiters/managers hitting the admin detail PAGE are redirected to
    // /candidates/[id]/view (same data, correct presentation — not a 403);
    // admin/security keep the full working page; /view bounces admin/security
    // back to the working page. Display/routing layer only — the API-level
    // enforcement asserted above is unchanged.
    {
      const page = async (jarKey: string | null, path: string) => {
        const res = await fetch(`${BASE}${path}`, {
          headers: jarKey ? { cookie: cookieHeader(jars.get(jarKey)!) } : {},
          redirect: 'manual',
        });
        return { status: res.status, location: res.headers.get('location') || '' };
      };
      const rDet = await call(jars.get('admin')!, 'GET', `/api/candidates/${candA}`);
      const pubA: string | undefined = rDet.json?.publicId;
      check('view-routing: publicId available for candA', !!pubA, `publicId=${pubA}`);
      if (pubA) {
        for (const key of ['recAssigned', 'mgrMatch'] as const) {
          const r = await page(key, `/candidates/${pubA}`);
          check(`PAGE /candidates/[id] [${key}] → redirect to /view`, r.status === 307 && r.location.includes(`/candidates/${pubA}/view`), `status=${r.status} location=${r.location}`);
          const rv = await page(key, `/candidates/${pubA}/view`);
          check(`PAGE /candidates/[id]/view [${key}] → 200`, rv.status === 200, `status=${rv.status}`);
        }
        for (const key of ['admin', 'security'] as const) {
          const r = await page(key, `/candidates/${pubA}`);
          check(`PAGE /candidates/[id] [${key}] → full page (no redirect)`, r.status === 200, `status=${r.status} location=${r.location}`);
          const rv = await page(key, `/candidates/${pubA}/view`);
          check(`PAGE /candidates/[id]/view [${key}] → redirect to working page`, rv.status === 307 && rv.location.includes(`/candidates/${pubA}`) && !rv.location.includes('/view'), `status=${rv.status} location=${rv.location}`);
        }
        const rAnon = await page(null, `/candidates/${pubA}/view`);
        check('PAGE /candidates/[id]/view [anon] blocked', ANON_BLOCKED.includes(rAnon.status), `status=${rAnon.status} location=${rAnon.location}`);
      }
    }

    // ── SECTION 6 (Phase 12): security-only candidate notes ──
    // Notes live behind dedicated endpoints gated on 'edit' candidate access:
    // admin/security 200, recruiter/manager 403, anon 401. Author-only
    // edit/soft-delete. 2,000-char cap + control-char stripping server-side.
    // ZERO notification activity (queue count unchanged across the section).
    {
      const queueBefore = await prisma.notificationQueue.count();
      const autoBefore = await prisma.autoEmail.count();

      // Create: admin 201, security 201, recruiter/manager 403, anon blocked
      const created: Record<string, string> = {};
      for (const [key, exp] of [['admin', 201], ['security', 201], ['recAssigned', 403], ['mgrMatch', 403]] as const) {
        const r = await call(jars.get(key)!, 'POST', `/api/candidates/${candA}/notes`, { body: `pm note by ${key}` });
        check(`POST note [${key}]`, r.status === exp, `status=${r.status} expected=${exp}`);
        if (r.status === 201 && r.json?.note?.id) created[key] = r.json.note.id;
      }
      const rAnonPost = await call(null, 'POST', `/api/candidates/${candA}/notes`, { body: 'anon' });
      check('POST note [anon] blocked', ANON_BLOCKED.includes(rAnonPost.status), `status=${rAnonPost.status}`);

      // List: admin/security 200 (newest first), recruiter/manager 403, anon blocked
      for (const [key, exp] of [['admin', 200], ['security', 200], ['recAssigned', 403], ['mgrMatch', 403]] as const) {
        const r = await call(jars.get(key)!, 'GET', `/api/candidates/${candA}/notes`);
        check(`GET notes [${key}]`, r.status === exp, `status=${r.status} expected=${exp}`);
      }
      const rAnonGet = await call(null, 'GET', `/api/candidates/${candA}/notes`);
      check('GET notes [anon] blocked', ANON_BLOCKED.includes(rAnonGet.status), `status=${rAnonGet.status}`);

      // Validation: >2000 chars → 400; empty → 400; control chars stripped
      const rLong = await call(jars.get('admin')!, 'POST', `/api/candidates/${candA}/notes`, { body: 'x'.repeat(2001) });
      check('POST note >2000 chars → 400', rLong.status === 400, `status=${rLong.status}`);
      const rEmpty = await call(jars.get('admin')!, 'POST', `/api/candidates/${candA}/notes`, { body: '   ' });
      check('POST note empty → 400', rEmpty.status === 400, `status=${rEmpty.status}`);
      const rCtl = await call(jars.get('admin')!, 'POST', `/api/candidates/${candA}/notes`, { body: 'ab\u0007cd\u001Bef' });
      check('POST note control chars stripped', rCtl.status === 201 && rCtl.json?.note?.body === 'abcdef', `status=${rCtl.status} body=${JSON.stringify(rCtl.json?.note?.body)}`);

      // Edit: author-only. Admin edits own → 200 + editedAt; security edits admin's → 403; recruiter → 403; anon blocked
      if (created.admin) {
        const rEdit = await call(jars.get('admin')!, 'PATCH', `/api/candidates/${candA}/notes/${created.admin}`, { body: 'pm note by admin (edited)' });
        check('PATCH own note [admin] → 200 + editedAt', rEdit.status === 200 && !!rEdit.json?.note?.editedAt, `status=${rEdit.status} editedAt=${rEdit.json?.note?.editedAt}`);
        const rSecEdit = await call(jars.get('security')!, 'PATCH', `/api/candidates/${candA}/notes/${created.admin}`, { body: 'hijack' });
        check('PATCH other author note [security] → 403', rSecEdit.status === 403, `status=${rSecEdit.status}`);
        const rRecEdit = await call(jars.get('recAssigned')!, 'PATCH', `/api/candidates/${candA}/notes/${created.admin}`, { body: 'hijack' });
        check('PATCH note [recAssigned] → 403', rRecEdit.status === 403, `status=${rRecEdit.status}`);
        const rAnonEdit = await call(null, 'PATCH', `/api/candidates/${candA}/notes/${created.admin}`, { body: 'x' });
        check('PATCH note [anon] blocked', ANON_BLOCKED.includes(rAnonEdit.status), `status=${rAnonEdit.status}`);
      }

      // Delete: author-only soft delete. Security deletes admin's → 403; admin deletes own → 200; gone from list
      if (created.admin) {
        const rSecDel = await call(jars.get('security')!, 'DELETE', `/api/candidates/${candA}/notes/${created.admin}`);
        check('DELETE other author note [security] → 403', rSecDel.status === 403, `status=${rSecDel.status}`);
        const rRecDel = await call(jars.get('recAssigned')!, 'DELETE', `/api/candidates/${candA}/notes/${created.admin}`);
        check('DELETE note [recAssigned] → 403', rRecDel.status === 403, `status=${rRecDel.status}`);
        const rAnonDel = await call(null, 'DELETE', `/api/candidates/${candA}/notes/${created.admin}`);
        check('DELETE note [anon] blocked', ANON_BLOCKED.includes(rAnonDel.status), `status=${rAnonDel.status}`);
        const rDel = await call(jars.get('admin')!, 'DELETE', `/api/candidates/${candA}/notes/${created.admin}`);
        check('DELETE own note [admin] → 200 (soft)', rDel.status === 200, `status=${rDel.status}`);
        const row = await prisma.candidateNote.findUnique({ where: { id: created.admin }, select: { deletedAt: true } });
        check('deleted note row retained with deletedAt (soft)', !!row?.deletedAt, `deletedAt=${row?.deletedAt?.toISOString()}`);
        const rList = await call(jars.get('admin')!, 'GET', `/api/candidates/${candA}/notes`);
        const stillThere = Array.isArray(rList.json?.notes) && rList.json.notes.some((n: any) => n.id === created.admin);
        check('deleted note absent from list', rList.status === 200 && !stillThere, `present=${stillThere}`);
      }

      // Candidate payload NEVER carries note entries (any role)
      for (const key of ['admin', 'recAssigned', 'mgrMatch'] as const) {
        const r = await call(jars.get(key)!, 'GET', `/api/candidates/${candA}`);
        if (r.status !== 200) { check(`candidate payload carries no note entries [${key}]`, key !== 'admin' ? r.status === 403 : false, `status=${r.status} (view-blocked role)`); continue; }
        const leak = r.json && ('noteEntries' in r.json || 'candidateNotes' in r.json);
        check(`candidate payload carries no note entries [${key}]`, !leak, `keys=${Object.keys(r.json ?? {}).filter((k) => k.toLowerCase().includes('note')).join(',') || 'none'}`);
      }

      // Audit rows written for create/edit/delete
      for (const action of ['note_created', 'note_edited', 'note_deleted'] as const) {
        const row = await prisma.auditLog.findFirst({ where: { action, userEmail: 'test.admin@cleartrack.test' }, orderBy: { createdAt: 'desc' }, select: { id: true } });
        check(`audit row exists: ${action}`, !!row, `auditRowId=${row?.id}`);
      }

      // ZERO notification activity from the whole section
      const queueAfter = await prisma.notificationQueue.count();
      const autoAfter = await prisma.autoEmail.count();
      check('notes section: notification queue unchanged', queueAfter === queueBefore, `before=${queueBefore} after=${queueAfter}`);
      check('notes section: AutoEmail unchanged', autoAfter === autoBefore, `before=${autoBefore} after=${autoAfter}`);
    }
  } finally {
    // ── Teardown ──
    const jarAdmin = await login('test.admin@cleartrack.test', passwords.get('admin')!).catch(() => null);
    for (const id of [candA, candB]) {
      if (jarAdmin) await call(jarAdmin, 'DELETE', `/api/candidates/${id}`);
    }
    const cancelled = await prisma.notificationQueue.updateMany({ where: { recipientEmail: { endsWith: '@cleartrack.test' }, status: { in: ['pending', 'processing'] } }, data: { status: 'cancelled' } });
    console.log(`Teardown: cancelled ${cancelled.count} queued test notifications`);
    // Phase 11 item 9: remove this run's own CandidatePersonnel rows (scoped exactly as the item 7 cleanup: matrix emails only, on this run's candidates).
    const orphans = await prisma.candidatePersonnel.deleteMany({ where: { email: { in: TEST_USERS.map((u) => u.email) }, candidateId: { in: [candA, candB] } } });
    console.log(`Teardown: deleted ${orphans.count} CandidatePersonnel rows for this run`);
    // Phase 12: soft-delete this run's notes (never hard-delete).
    const notesHidden = await prisma.candidateNote.updateMany({ where: { candidateId: { in: [candA, candB] }, deletedAt: null }, data: { deletedAt: new Date() } }).catch(() => ({ count: -1 }));
    console.log(`Teardown: soft-deleted ${notesHidden.count} candidate notes for this run`);
    for (const u of TEST_USERS) {
      const scrambled = await bcrypt.hash(crypto.randomBytes(32).toString('hex'), 10);
      await prisma.user.updateMany({ where: { email: u.email }, data: { isActive: false, passwordHash: scrambled, permissions: [] } });
    }
    const activeTest = await prisma.user.count({ where: { email: { endsWith: '@cleartrack.test' }, isActive: true } });
    const remainingCands = await prisma.candidate.count({ where: { firstName: 'PermMatrix', deletedAt: null } });
    console.log(`Teardown: active @cleartrack.test users = ${activeTest} (expected 0); non-deleted test candidates = ${remainingCands} (expected 0)`);
  }

  const failed = results.filter((r) => !r.pass);
  console.log(`\n=== PERMISSION MATRIX (Stage 1): ${results.length - failed.length}/${results.length} passed ===`);
  if (failed.length > 0) {
    console.log('FAILURES:');
    for (const f of failed) console.log(`  - ${f.name}: ${f.detail}`);
    process.exitCode = 1;
  }
}

main()
  .catch((e) => { console.error(e); process.exitCode = 1; })
  .finally(() => prisma.$disconnect());
