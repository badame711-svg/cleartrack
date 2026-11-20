'use client';
import { SessionProvider } from 'next-auth/react';
import React, { useEffect } from 'react';
import { PreviewRoleProvider } from '@/components/preview-role-context';
import type { PreviewRole, PreviewScope } from '@/lib/preview-role';

export default function Providers({ children, initialPreviewRole = null, initialPreviewScope = null }: {
  children: React.ReactNode;
  initialPreviewRole?: PreviewRole | null;
  initialPreviewScope?: PreviewScope | null;
}) {
  useEffect(() => {
    // Auto-recover from stale chunk errors that occur after a new deployment/rebuild.
    // When the served HTML references chunk filenames that no longer exist, dynamic
    // imports throw a ChunkLoadError. We reload the page once to fetch the fresh assets.
    const RELOAD_KEY = 'ct_chunk_reloaded_at';
    const isChunkError = (msg?: string) =>
      !!msg && (/ChunkLoadError/i.test(msg) || /Loading chunk [\w-]+ failed/i.test(msg) || /Loading CSS chunk/i.test(msg));

    const maybeReload = () => {
      try {
        const last = Number(sessionStorage.getItem(RELOAD_KEY) || '0');
        // Only reload once per 10s window to avoid infinite reload loops.
        if (Date.now() - last < 10000) return;
        sessionStorage.setItem(RELOAD_KEY, String(Date.now()));
      } catch {
        // sessionStorage unavailable; reload at most relies on the catch below
      }
      window.location.reload();
    };

    const onError = (e: ErrorEvent) => {
      if (isChunkError(e?.message) || isChunkError((e?.error as any)?.name)) {
        maybeReload();
      }
    };
    const onRejection = (e: PromiseRejectionEvent) => {
      const reason: any = e?.reason;
      if (isChunkError(reason?.message) || isChunkError(reason?.name)) {
        maybeReload();
      }
    };

    window.addEventListener('error', onError);
    window.addEventListener('unhandledrejection', onRejection);
    return () => {
      window.removeEventListener('error', onError);
      window.removeEventListener('unhandledrejection', onRejection);
    };
  }, []);

  return (
    <SessionProvider>
      <PreviewRoleProvider initialRole={initialPreviewRole} initialScope={initialPreviewScope}>{children}</PreviewRoleProvider>
    </SessionProvider>
  );
}
