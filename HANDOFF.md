# ClearTrack — source hand-off (export of live build ct-ea759104205d, 2026-11-20)

Stack: Next.js 14.2 (App Router) · React 18 · TypeScript 5 · Tailwind 3 · Prisma 6.7 · PostgreSQL · NextAuth (credentials + bcrypt + email 2FA).

Single deployable: `yarn install && yarn prisma generate && yarn build && yarn start` (Node 20/22).
Schema = `prisma/schema.prisma` (17 tables, 9 enums). Live DB was managed with `prisma db push`; no migration history exists — generate a baseline with `prisma migrate diff` before first deploy.

Secrets are NOT in this package: `.env.example` lists every variable name. Data is NOT in this package (database export is delivered separately as schema DDL + per-table CSV).

`data/` holds reference PDFs/photos used by the intake forms and training pages (11 MB) — keep.

## Platform-specific items to replace before running outside Abacus.AI
1. Email transport `lib/send-email.ts` (calls apps.abacus.ai) → AWS SES. Remove ABACUSAI_API_KEY, WEB_APP_ID, NOTIF_ID_*.
2. `next.config.js`: remove the client-error reporter injection (`__abacus_error_reporter.js`, `/__abacus/client-error`).
3. `app/layout.tsx`: remove `<script src="https://apps.abacus.ai/chatllm/appllm-lib.js">`.
4. `prisma/schema.prisma` line 4: generator `output` is an absolute path — delete that line.
5. Hard-coded `cleartrack.abacusai.app` fallbacks → your hostname (grep for it).
6. Egress: OpenStreetMap tiles + Nominatim geocoding (public, keyless) in `components/candidate-map.tsx` / `lib/geocode.ts`; ntfy.sh push (NTFY_TOPIC) can be dropped.
7. Notification poller `lib/notifications/processor.ts` runs in-process on an interval → move to one scheduled worker (EventBridge/cron) if running more than one container instance.
