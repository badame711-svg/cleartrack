// Phase 42: role preview (Recruiter | Admin | Manager).
//
// PRESENTATION + READ-SCOPING ONLY. The preview signal is a plain, non-auth
// cookie (`ct_preview_role`). It is NOT a session artefact: NextAuth,
// middleware and every mutating route ignore it. The signal is honoured ONLY
// when the REAL session role is admin, and it can only ever NARROW what a
// read route returns (recruiter/manager scoping applied ON TOP of the admin
// result, never instead of it). Nothing here grants access.

import { DEFAULT_PERMISSIONS } from '@/lib/permissions';

export const PREVIEW_COOKIE = 'ct_preview_role';

export type PreviewRole = 'recruiter' | 'manager';

export function parsePreviewRole(value: string | null | undefined): PreviewRole | null {
  return value === 'recruiter' || value === 'manager' ? value : null;
}

// Phase 42B: preview DATA SCOPE. Second plain, non-auth cookie
// (`ct_preview_scope`), meaningful ONLY while a role preview is active.
//   'their' — enforced scoping: exactly the records the previewed role would receive.
//   'all'   — layout only: the previewed role's chrome + read-only rendering over
//             the ADMIN's own record set. Narrows nothing, widens nothing.
// Neither value can grant access the real session lacks; middleware, auth and
// every mutating route ignore it. Cleared together with ct_preview_role.
export const PREVIEW_SCOPE_COOKIE = 'ct_preview_scope';

export type PreviewScope = 'their' | 'all';

// §6: first entry into preview in a session defaults to "All records".
export const DEFAULT_PREVIEW_SCOPE: PreviewScope = 'all';

export function parsePreviewScope(value: string | null | undefined): PreviewScope | null {
  return value === 'their' || value === 'all' ? value : null;
}

export function previewScopeLabel(scope: PreviewScope): string {
  return scope === 'all' ? 'All records' : 'Their data';
}

// The only real role allowed to preview. Anyone else: signal ignored.
export function previewAllowedFor(realRole: string | null | undefined): boolean {
  return realRole === 'admin';
}

// Resolve the honoured preview role for a request: cookie value AND real admin.
export function resolvePreviewRole(
  cookieValue: string | null | undefined,
  realRole: string | null | undefined
): PreviewRole | null {
  if (!previewAllowedFor(realRole)) return null;
  return parsePreviewRole(cookieValue);
}

// Role defaults the preview renders with (per-user overrides are NOT emulated).
export function previewPermissions(role: PreviewRole): string[] {
  return [...(DEFAULT_PERMISSIONS[role] ?? [])];
}

export function previewRoleLabel(role: PreviewRole): string {
  return role === 'recruiter' ? 'Recruiter' : 'Manager';
}

// Landing route the previewed role would see after login (server `/` mirrors
// this: no view_analytics + a share permission → /share).
export function previewLanding(role: PreviewRole | null): string {
  return role ? '/share' : '/dashboard';
}

// Cookie attributes shared by set/clear on the client. Plain cookie: readable
// by client + server pages, 30-day cap, never HttpOnly (it is not a secret).
export function previewCookieString(role: PreviewRole | null): string {
  const secure = typeof window !== 'undefined' && window.location.protocol === 'https:' ? '; Secure' : '';
  if (!role) return `${PREVIEW_COOKIE}=; Path=/; Max-Age=0; SameSite=Lax${secure}`;
  return `${PREVIEW_COOKIE}=${role}; Path=/; Max-Age=${60 * 60 * 24 * 30}; SameSite=Lax${secure}`;
}

// Phase 42B §5: scope cookie is a SESSION cookie (no Max-Age) — it lives for
// the browser session and is cleared explicitly on exit preview.
export function previewScopeCookieString(scope: PreviewScope | null): string {
  const secure = typeof window !== 'undefined' && window.location.protocol === 'https:' ? '; Secure' : '';
  if (!scope) return `${PREVIEW_SCOPE_COOKIE}=; Path=/; Max-Age=0; SameSite=Lax${secure}`;
  return `${PREVIEW_SCOPE_COOKIE}=${scope}; Path=/; SameSite=Lax${secure}`;
}
