import { withAuth } from 'next-auth/middleware';
import { NextResponse } from 'next/server';
import { tokenTwoFaVerified } from '@/lib/two-fa-window';

export default withAuth(
  function middleware(req) {
    const path = req.nextUrl.pathname;
    const token = (req as any).nextauth?.token;

    // Signup is permanently removed. Return a hard 404 (route no longer exists)
    // instead of redirecting anonymous callers to the sign-in page.
    if (path === '/api/signup') {
      return new NextResponse(JSON.stringify({ error: 'Not found' }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    // 2FA state is re-evaluated from the timestamp in the token on every
    // request (7-day window) — never trusted from a cached boolean, which let
    // a lapsed session land on a page before being bounced to /verify.
    const twoFaOk = token ? tokenTwoFaVerified(token) : null;

    // If user is logged in but 2FA not verified, redirect to /verify (except for /verify itself and auth routes)
    if (
      token &&
      twoFaOk === false &&
      !path.startsWith('/verify') &&
      !path.startsWith('/api/auth') &&
      !path.startsWith('/api/two-factor') &&
      path !== '/login'
    ) {
      return NextResponse.redirect(new URL('/verify', req.url));
    }

    // If user is on /verify but already verified, redirect to dashboard
    if (token && twoFaOk === true && path === '/verify') {
      return NextResponse.redirect(new URL('/dashboard', req.url));
    }

    return NextResponse.next();
  },
  {
    callbacks: {
      authorized: ({ token, req }) => {
        const path = req?.nextUrl?.pathname ?? '';
        // /api/signup is removed; let the middleware function above return 404
        if (path === '/api/signup') return true;
        // Allow public pages. Phase 7 descope: the candidate portal is removed.
        // The ONLY surviving portal-era public carve is the /intake/[token]
        // tombstone PAGE (static, unauthenticated, zero token processing).
        // The former /api/intake* and /api/inbound-email carves are pruned —
        // those routes no longer exist, so anonymous callers hit the normal
        // auth wall like any other unknown path.
        if (
          path.startsWith('/intake/') || // tombstone page only
          path === '/login' ||
          path === '/forgot-password' ||
          path.startsWith('/reset-password') ||
          path === '/api/forgot-password' ||
          path === '/api/reset-password' ||
          path.startsWith('/api/auth') ||
          path === '/api/version' || // P.1 build fingerprint — unauthenticated by design
          path === '/api/mute/one-click' || // signed one-click mute links from emails
          path.startsWith('/register/') ||
          path.startsWith('/api/register')
        ) {
          return true;
        }
        return !!token;
      },
    },
  }
);

export const config = {
  matcher: [
    '/((?!_next/static|_next/image|favicon.ico|public|.*\.(?:jpg|jpeg|png|gif|svg|webp|ico|css|js|woff|woff2|ttf)$).*)',
  ],
};
