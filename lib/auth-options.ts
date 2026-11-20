import { NextAuthOptions } from 'next-auth';
import CredentialsProvider from 'next-auth/providers/credentials';
import bcrypt from 'bcryptjs';
import { prisma } from '@/lib/db';
import { getUserPermissions } from '@/lib/permissions';
import { logAuditEvent } from '@/lib/audit-log';
import { rateLimit, clientIpFromHeaders } from '@/lib/rate-limit';
import { isTwoFaFresh, tokenTwoFaVerified } from '@/lib/two-fa-window';

async function logFailedLogin(identifier: string, reason: string) {
  try {
    await logAuditEvent({
      userId: null,
      userEmail: identifier,
      userName: '',
      action: 'login_failed',
      details: JSON.stringify({ reason }),
    });
  } catch {}
}

export const authOptions: NextAuthOptions = {
  providers: [
    CredentialsProvider({
      name: 'credentials',
      credentials: {
        email: { label: 'Email or Username', type: 'text' },
        password: { label: 'Password', type: 'password' },
      },
      async authorize(credentials, req) {
        if (!credentials?.email || !credentials?.password) return null;
        // Normalize input: trim whitespace and lowercase (all stored emails/usernames are lowercase).
        // This prevents failures from auto-capitalized keyboards or copy-pasted trailing spaces.
        const identifier = credentials.email.trim().toLowerCase();

        // Rate limiting (sliding window): 10 attempts / 15 min per IP AND
        // 5 attempts / 15 min per account identifier. The per-account limit is
        // keyed on the SUBMITTED identifier regardless of whether the account
        // exists, and the error is generic, so nothing leaks about account
        // existence. NOTE: the credentials flow cannot emit a literal HTTP 429;
        // the generic RATE_LIMITED error code is surfaced to the login page.
        const ip = clientIpFromHeaders((req as any)?.headers ?? {});
        const ipCheck = rateLimit(`login:ip:${ip}`, 10, 15 * 60 * 1000);
        const acctCheck = rateLimit(`login:acct:${identifier}`, 5, 15 * 60 * 1000);
        if (!ipCheck.allowed || !acctCheck.allowed) {
          await logFailedLogin(identifier, 'rate_limited');
          throw new Error('RATE_LIMITED');
        }

        try {
          // Try finding by email first, then by username
          let user = await prisma.user.findUnique({
            where: { email: identifier },
          });
          if (!user) {
            user = await prisma.user.findUnique({
              where: { username: identifier },
            });
          }
          if (!user) {
            await logFailedLogin(identifier, 'user_not_found');
            return null;
          }
          // Check if user account is active
          if (!user.isActive) {
            await logFailedLogin(identifier, 'account_deactivated');
            return null;
          }
          const valid = await bcrypt.compare(credentials.password, user.passwordHash);
          if (!valid) {
            await logFailedLogin(identifier, 'wrong_password');
            return null;
          }
          const perms = getUserPermissions(user.role, (user.permissions as string[]) || []);
          // 2FA window: the raw timestamp rides in the JWT so the middleware
          // can re-evaluate the 7-day window on EVERY request. A cached boolean
          // went stale in the cookie (let a lapsed session land on a page before
          // the next session refresh bounced it to /verify).
          const twoFaAt = user.lastTwoFaAt ? user.lastTwoFaAt.getTime() : null;
          return {
            id: String(user.id),
            name: user.name,
            email: user.email,
            role: user.role,
            permissions: perms,
            twoFaAt,
            twoFaRequired: !isTwoFaFresh(twoFaAt),
          };
        } catch {
          return null;
        }
      },
    }),
  ],
  callbacks: {
    async jwt({ token, user, trigger }: any) {
      if (user) {
        token.id = user.id;
        token.role = user.role;
        token.permissions = user.permissions;
        token.twoFaAt = user.twoFaAt ?? null;
        token.twoFaVerified = isTwoFaFresh(token.twoFaAt);
        token.lastRefreshed = Date.now();
      }

      // Refresh permissions from DB on explicit update, every 5 minutes, or if never refreshed
      const shouldRefresh = trigger === 'update' ||
        !token.lastRefreshed ||
        !('twoFaAt' in token) || // legacy cookie minted before the timestamp rode in the JWT
        (Date.now() - token.lastRefreshed > 5 * 60 * 1000);

      if (shouldRefresh && token.id) {
        try {
          const dbUser = await prisma.user.findUnique({ where: { id: parseInt(token.id) } });
          if (dbUser) {
            token.role = dbUser.role;
            token.permissions = getUserPermissions(dbUser.role, (dbUser.permissions as string[]) || []);
            token.twoFaAt = dbUser.lastTwoFaAt ? dbUser.lastTwoFaAt.getTime() : null;
            token.twoFaVerified = isTwoFaFresh(token.twoFaAt);
            token.lastRefreshed = Date.now();
          }
        } catch {}
      }
      return token;
    },
    async session({ session, token }: any) {
      if (session?.user) {
        (session.user as any).id = token.id;
        (session.user as any).role = token.role;
        (session.user as any).permissions = token.permissions || [];
        // Evaluate the window at read time, not from the cached boolean.
        (session.user as any).twoFaVerified = tokenTwoFaVerified(token);
      }
      return session;
    },
  },
  events: {
    async signIn({ user }: any) {
      if (user?.id) {
        try {
          const userId = parseInt(user.id);
          // NOTE: this event fires exactly once per successful credentials
          // callback (verified). Historical "duplicate" login rows were two
          // GENUINE sign-ins seconds apart: the login button re-enabled after
          // a successful signIn() while navigation was still pending, letting
          // the user submit again. That double-submit window is closed in
          // app/login/page.tsx, so no dedupe heuristic is needed here.
          // Phase 1B: stamp User.lastLoginAt in the same transaction as the
          // audit row so the admin screen reads a cheap column, not a scan.
          await prisma.$transaction([
            prisma.user.update({ where: { id: userId }, data: { lastLoginAt: new Date() } }),
            prisma.auditLog.create({
              data: {
                userId,
                userEmail: user.email || '',
                userName: user.name || '',
                action: 'login',
                category: 'auth',
              },
            }),
          ]);
        } catch {}
      }
    },
    async signOut({ token }: any) {
      if (token?.id) {
        try {
          await logAuditEvent({
            userId: parseInt(token.id),
            userEmail: (token as any).email || '',
            userName: (token as any).name || '',
            action: 'logout',
          });
        } catch {}
      }
    },
  },
  pages: {
    signIn: '/login',
  },
  session: { strategy: 'jwt' },
  secret: process.env.NEXTAUTH_SECRET,
};
