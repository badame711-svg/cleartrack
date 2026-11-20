import '@/lib/env'; // boot-time env assertions — refuses to start if required vars are missing
import { Syne, Instrument_Sans } from 'next/font/google';
import './globals.css';
import { Toaster } from 'sonner';
import Providers from './providers';
import { cookies } from 'next/headers';
import { PREVIEW_COOKIE, PREVIEW_SCOPE_COOKIE, parsePreviewRole, parsePreviewScope } from '@/lib/preview-role';

const syne = Syne({ subsets: ['latin'], variable: '--font-display', weight: ['400', '500', '600', '700'] });
const instrumentSans = Instrument_Sans({ subsets: ['latin'], variable: '--font-sans', weight: ['400', '500', '600', '700'] });

export const dynamic = 'force-dynamic';

export async function generateMetadata() {
  const baseUrl = process.env.NEXTAUTH_URL || 'http://localhost:3000';
  return {
    metadataBase: new URL(baseUrl),
    title: 'ClearTrack',
    description: 'Security Clearance Recruiting Platform',
    icons: {
      icon: '/favicon.png',
      shortcut: '/favicon.png',
    },
    openGraph: {
      title: 'ClearTrack',
      description: 'Security Clearance Recruiting Platform',
      images: ['/og-image.png'],
    },
  };
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  // Phase 42: seed the preview context from the plain ct_preview_role cookie so
  // the first client render matches the server routing decision (no flash).
  // The context itself re-gates on the REAL session role being admin.
  const initialPreviewRole = parsePreviewRole(cookies().get(PREVIEW_COOKIE)?.value);
  // Phase 42B: same seeding for the plain ct_preview_scope cookie.
  const initialPreviewScope = parsePreviewScope(cookies().get(PREVIEW_SCOPE_COOKIE)?.value);
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script src="https://apps.abacus.ai/chatllm/appllm-lib.js" />
      </head>
      <body className={`${syne.variable} ${instrumentSans.variable} font-sans antialiased`}>
        <Providers initialPreviewRole={initialPreviewRole} initialPreviewScope={initialPreviewScope}>
          {children}
          <Toaster position="top-right" richColors />
        </Providers>
      </body>
    </html>
  );
}
