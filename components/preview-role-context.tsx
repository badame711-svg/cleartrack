'use client';
// Phase 42: role preview context. Presentation only — the real session is
// never touched. `previewRole` is non-null ONLY when the real role is admin
// and the ct_preview_role cookie holds a valid value.
import React, { createContext, useCallback, useContext, useMemo, useState } from 'react';
import { useSession } from 'next-auth/react';
import { useRouter } from 'next/navigation';
import {
  DEFAULT_PREVIEW_SCOPE, previewAllowedFor, previewCookieString, previewLanding, previewPermissions,
  previewScopeCookieString,
  type PreviewRole, type PreviewScope,
} from '@/lib/preview-role';

type PreviewCtx = {
  realRole: string;
  realPerms: string[];
  canPreview: boolean;          // real role is admin
  previewRole: PreviewRole | null;
  // Phase 42B §5: data scope, non-null only while previewRole is non-null.
  previewScope: PreviewScope | null;
  effectiveRole: string;        // previewRole ?? realRole
  effectivePerms: string[];     // role defaults under preview, real perms otherwise
  setPreviewRole: (role: PreviewRole | null) => void;
  setPreviewScope: (scope: PreviewScope) => void;
};

const Ctx = createContext<PreviewCtx>({
  realRole: 'recruiter', realPerms: [], canPreview: false, previewRole: null, previewScope: null,
  effectiveRole: 'recruiter', effectivePerms: [], setPreviewRole: () => {}, setPreviewScope: () => {},
});

export function PreviewRoleProvider({ initialRole, initialScope = null, children }: {
  initialRole: PreviewRole | null;
  initialScope?: PreviewScope | null;
  children: React.ReactNode;
}) {
  const { data: session } = useSession() || {};
  const router = useRouter();
  const realRole: string = (session?.user as any)?.role ?? 'recruiter';
  const realPerms: string[] = (session?.user as any)?.permissions ?? [];
  const [cookieRole, setCookieRole] = useState<PreviewRole | null>(initialRole);
  // §6: remembered for the session via the session cookie; absent → default 'all'.
  const [cookieScope, setCookieScope] = useState<PreviewScope>(initialScope ?? DEFAULT_PREVIEW_SCOPE);

  const canPreview = previewAllowedFor(realRole);
  const previewRole = canPreview ? cookieRole : null;
  const previewScope: PreviewScope | null = previewRole ? cookieScope : null;

  const setPreviewRole = useCallback((role: PreviewRole | null) => {
    if (!canPreview) return;
    document.cookie = previewCookieString(role);
    setCookieRole(role);
    if (role) {
      // §6: first entry in a session → 'all'; later entries keep the last choice
      // (cookieScope already holds it while the session cookie is present).
      document.cookie = previewScopeCookieString(cookieScope);
    } else {
      // §5: exit preview clears the scope cookie together with the role cookie
      // and resets the remembered choice to the default.
      document.cookie = previewScopeCookieString(null);
      setCookieScope(DEFAULT_PREVIEW_SCOPE);
    }
    // Emulate the previewed role's landing (recruiter/manager → /share; admin → /dashboard).
    router.push(previewLanding(role));
    router.refresh();
  }, [canPreview, cookieScope, router]);

  const setPreviewScope = useCallback((scope: PreviewScope) => {
    if (!canPreview || !cookieRole) return;
    document.cookie = previewScopeCookieString(scope);
    setCookieScope(scope);
    router.refresh();
  }, [canPreview, cookieRole, router]);

  const value = useMemo<PreviewCtx>(() => ({
    realRole, realPerms, canPreview, previewRole, previewScope,
    effectiveRole: previewRole ?? realRole,
    effectivePerms: previewRole ? previewPermissions(previewRole) : realPerms,
    setPreviewRole, setPreviewScope,
  }), [realRole, realPerms, canPreview, previewRole, previewScope, setPreviewRole, setPreviewScope]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function usePreviewRole(): PreviewCtx {
  return useContext(Ctx);
}
