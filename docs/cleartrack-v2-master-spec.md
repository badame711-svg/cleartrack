# ClearTrack v2 — Master Rebuild Specification

**Status:** Authoritative. Where this document conflicts with existing code, prior docs, or `.project_instructions.md`, this document wins.
**Audience:** The build agent. Every requirement is written to be executable without further clarification.
**Traceability:** Audit findings are referenced as **F1–F37** (map in Appendix A). Each requirement tags the findings it closes.
**External dependencies** that require humans (IT/DNS/provider signup) are tagged **ED-1 / ED-2** and listed in §9.4. Build everything else without waiting on them.

---

## 1. Scope & engineering principles

**Keep unchanged:** stack (React app-router + TypeScript, Prisma, JWT sessions + email 2FA, Tailwind + shadcn, recharts, leaflet), the candidate lifecycle (intake → forms → clearance → cleared), invite-only auth, the brand (Syne headings, Instrument Sans body, navy `#1E2A45`, flat hairline-divider aesthetic).

**Principles that govern every change (violations are bugs):**

1. **Single-source authorization.** One module (`lib/access.ts`) is the only code path that answers "can this user touch this candidate, and at what level." No route re-implements the check. (Replaces the fragile "replicate checks in EVERY route" convention. F4, F15)
2. **Least-privilege notifications.** Emails go to people assigned to the candidate — never to a whole role. (F10)
3. **Nothing is ever hard-deleted by one click.** Soft delete everywhere; destructive actions are typed-confirmation, admin-gated, and audit-logged. (F6)
4. **Normalized identity data.** Emails are lowercased at every write boundary; person names are Title Cased at every write boundary. Comparisons are case-insensitive. (F4, F18, F28)
5. **Optimistic concurrency on shared records.** Blind last-write-wins PATCHes are forbidden. (F7)
6. **Every public surface expires.** Any tokenized unauthenticated URL has an expiry, a single-use or lock rule, and a revoke/regenerate path. (F2)
7. **Config is validated at boot.** Missing env = refuse to start, not silently dropped emails. (F22, F30)
8. **Every access to candidate PII is observable.** Views and exports write `data_access` audit rows. (F33)
9. **One vocabulary.** A concept has exactly one name across UI, API, and email (see §5.1). (F16)

---

## 2. Data model v2 (Prisma deltas)

Apply as migrations in the order given in §9. Everything not mentioned here is unchanged.

```prisma
enum SenderRole      { security recruiter manager }        // + manager (F9, F37)
enum MessageChannel  { app email }
enum PersonnelRole   { manager recruiter security }
enum NotificationMode{ immediate hourly_digest }

model Candidate {
  // NEW fields
  publicId            String    @unique @default(cuid())   // used in ALL urls & emails (F36)
  deletedAt           DateTime?                            // soft delete (F6)
  archivedAt          DateTime?                            // archive ≠ delete (F6)
  lastActivityAt      DateTime  @default(now())            // chat bumps THIS, not updatedAt (F11)
  intakeLinkExpiresAt DateTime?                            // 14 days from send (F2)
  intakeSubmittedAt   DateTime?                            // set on submit; locks the link (F2)
  geocodeStatus       String?                              // "ok" | "failed" | null (F8)

  personnelRows       CandidatePersonnel[]                 // replaces personnel Json (F4)
  // `personnel Json` is kept as a read-mirror for ONE release, then dropped.
  // `notesLog Json` (legacy, UI removed) is dropped in Phase 1.
}

model CandidatePersonnel {                                  // canonical personnel source (F4, F10)
  id          String        @id @default(cuid())
  candidateId String
  role        PersonnelRole
  name        String        // Title Cased at write
  email       String        // lowercased at write
  userId      String?       // set when email matches a users row; re-linked on user create
  candidate   Candidate     @relation(fields: [candidateId], references: [id], onDelete: Cascade)
  @@unique([candidateId, role, email])
  @@index([email])
  @@index([userId])
}
// CandidateRecruiterAssignment becomes a derived mirror of rows where role=recruiter
// (kept in sync in the same transaction) for ONE release, then dropped.

model Message {
  senderRole     SenderRole                                 // manager now valid (F9, F37)
  channel        MessageChannel @default(app)               // "via email" support
  emailMessageId String?        @unique                     // inbound dedupe key
  mentions       Json           @default("[]")              // userIds mentioned (F19)
}

model User {
  lastLoginAt        DateTime?                              // set on login AND register auto-login (F27)
  mustChangePassword Boolean  @default(false)               // set by admin temp-reset (F5)
  notificationMode   NotificationMode @default(immediate)   // messaging prefs (§5.3)
}

model CandidateMute {                                       // per-candidate mute (§5.3)
  userId      String
  candidateId String
  @@unique([userId, candidateId])
}

model TwoFactorCode {
  attempts Int @default(0)                                  // brute-force cap (F3)
}

model InboundEmailReject {                                  // quarantine record (§5.5)
  id         String   @id @default(cuid())
  fromEmail  String
  toAddress  String
  reason     String   // bad_hmac | from_mismatch | no_access | auto_reply | empty | rate_limited
  excerpt    String?  // first 200 chars, PII-minimal
  createdAt  DateTime @default(now())
}
```

**Removals (Phase 1):** `ShareLink` model + `/shared/[token]` page + `/api/shared` (export existing rows to CSV first, then drop) (F2); `POST /api/signup` route entirely (F1); `Candidate.notesLog`.

---

## 3. Authorization core

### 3.1 `lib/access.ts` — the only authorization path

```ts
// getAuthUser(req): decode JWT → LIVE db read of user.
//   !user → 401. !user.isActive → 403 immediately, even mid-session. (F5)
//   user.mustChangePassword → every route except /api/account/password returns 403
//   with code "PASSWORD_CHANGE_REQUIRED"; client redirects to a forced-change screen.

// requireCandidateAccess(user, candidateId): Promise<"edit" | "view" | null>
//   candidate.deletedAt != null            → null (404 to non-admins)
//   admin | security with manage_candidates → "edit"
//   admin | security without                → "view"
//   recruiter → "view" iff CandidatePersonnel(candidateId, role=recruiter,
//               userId = user.id OR email = lower(user.email)) exists
//   manager   → "view" iff same with role=manager
//   otherwise → null → route returns 403
```

**Consumed by every candidate-scoped route:** `GET/PATCH/DELETE /api/candidates/[id]`, `POST .../messages`, `POST .../messages/read`, `POST .../send-update`, and `POST /api/inbound-email`. `PATCH`/`DELETE`/`send-update` additionally require `"edit"`.

### 3.2 Middleware public-route list v2

Public: `/intake/[token]` + `/api/intake/*`, `/login`, `/verify` flow, `/forgot-password`, `/reset-password`, `/register/[token]` + `/api/register`, `/api/auth/*`, `/api/two-factor`, `/api/forgot-password`, `/api/reset-password`, **`/api/inbound-email`** (authenticated by webhook signature + HMAC token, not session — §5.5).
**Removed from public list:** `/api/signup` (route deleted) (F1); `/shared/[token]` + `/api/shared` (feature deleted) (F2).

---

## 4. Security hardening

### 4.1 Rate limits & attempt caps (F3)
| Surface | Limit | On breach |
|---|---|---|
| Login | 10 / 15 min / IP **and** 5 / 15 min / account | 429 + generic error (no user enumeration) |
| Forgot password | 3 / hr / account | Silent success response (no enumeration) |
| 2FA verify | 5 attempts per code, then code invalidated | Force resend; audit `2fa_lockout` |
| 2FA resend | 3 sends / 10 min; each send invalidates all prior unused codes | 429 |
| Inbound email webhook | 10 / min / sender address | Quarantine `rate_limited` |
| Intake token GET/POST | 30 / hr / IP | 429 |

### 4.2 Intake link lifecycle (F2)
Create → email link → **expires 14 days** after send (`intakeLinkExpiresAt`). Open stamps `intakeLinkOpenedAt` + audits `data_access`. Submit stamps `intakeSubmittedAt`, audits, and **locks the token** (further GET/POST → friendly "already submitted — contact your recruiter" page). Candidate detail gets a **Regenerate link** action (edit-level): invalidates old token, issues new UUID + new expiry, optionally re-emails, audits. Expired token → friendly expiry page, never a stack trace.

### 4.3 Destructive-action pattern (F6)
- `DELETE /api/candidates/[id]` performs **soft delete** (`deletedAt = now`), edit-level + admin-only, audited.
- List rows have **no delete icon**. Candidate detail header: primary actions only; **Archive** and **Delete** live in a `⋯` overflow menu. Delete opens a modal requiring the candidate's **last name typed** to confirm, and states "This hides the record and all messages. Admins can restore for 90 days."
- Soft-deleted candidates: excluded from every list/KPI/export; visible to admins under All Candidates → filter "Deleted", with **Restore**. Retention (24C ruling): soft-deleted records are **never hard-deleted** — no purge script or endpoint exists. Long-term archival/export of aged soft-deleted records is a future owner decision.

### 4.4 Accounts (F5, F27)
- Admin temp-password reset sets `mustChangePassword = true` (enforced in §3.1).
- `lastLoginAt` written on credential login **and** on register auto-login, in the same transaction as the audit row — exactly one `User Login` audit event per session establishment (F31).
- Admin list surfaces dormancy so unused privileged accounts get caught (§7.7).

### 4.5 Config validation & email health (F22, F30)
- `lib/env.ts` runs at boot: asserts `NEXTAUTH_URL`, every `NOTIF_ID_*`, email-domain vars, `INBOUND_HMAC_SECRET`. Missing → process refuses to start with a named-variable error.
- Every send writes `auto_emails` with `status` (`sent | failed:<reason>`). New **Admin → Email Health** card: last 50 sends, failures highlighted red, inbound quarantine count, "resend" for failed lifecycle emails. This makes the F30 class of silent failure impossible to miss.

### 4.6 Identifiers (F36)
`candidate.publicId` (cuid) replaces numeric ids in **all** URLs (`/candidates/[publicId]`) and email links. Numeric id remains internal FK only. Old numeric URLs 301-redirect for one release.
---

## 5. Messaging system v2 (the centerpiece)

### 5.1 Vocabulary (F16)
One name per concept, everywhere (UI headings, code, emails):
- **Conversation** — the staff chat thread (Message model).
- **Milestones** — the tile grid formerly headed "Messages" (clearanceMilestones).
- **Email History** — the per-candidate log formerly "Messages Sent" (auto_emails filtered to candidate).
Rename all three headings on candidate detail; the status-view expander's "MESSAGES (n)" becomes "CONVERSATION (n)".

### 5.2 Conversation UI (candidate detail + status-view quick reply)
- **Bubbles:** own messages right-aligned on `#1E2A45/[0.04]`; others left on white with hairline border. 28px initials avatar with a 2px role ring — manager `#2563EB`, recruiter `#16A34A`, security `#7C3AED` (same trio as the personnel card). Header line: `Name · RoleBadge · h:mm a`; role badge renders `manager` correctly once the enum lands (F9, F37).
- **Structure:** day separators ("Today", "Jul 27"); a single **"New"** divider rule above the first unread message (replaces per-row highlighting); auto-scroll to the divider on open.
- **Provenance:** messages with `channel=email` show a small "via email" chip. Each sent message shows a quiet delivery hint on hover: "Emailed to 3 · in-app for 1".
- **Immutability:** no edit, no delete. On a clearance-audit platform the record is the feature. State this in code comments so future agents don't "improve" it.
- **Composer:** Enter sends, Shift+Enter newline (unchanged); 4,000-char cap with live counter after 3,500; optimistic send with a retry state on failure — never silently drop a message.
- **Unread model (F14):** unchanged mechanics (`MessageReadStatus.lastReadAt`), but display is standardized everywhere: **blue badge = unread count only**; total count appears in a tooltip/secondary text ("12 total"). Opening a thread posts `messages/read`. No column may mix the two numbers.
- **@Mentions (F19):** typing `@` opens autocomplete over the candidate's assigned personnel plus group tokens (`@managers`, `@recruiters`, `@security`). Stored as plain text + resolved `mentions: userId[]` on the Message. A mention **forces an immediate email** to that person, overriding digest/mute. Users are already typing `@manager @barbara` into the void — this makes it real.

### 5.3 Notification targeting & preferences (F10)
- **Recipients of a Conversation message:** the union of the candidate's `CandidatePersonnel` rows (all three roles), resolved to users where possible, **minus the sender**. Never "all security-role users."
- **Per-user preference** (`notificationMode`): `immediate` (default) → a 120-second debounce batches rapid messages on the same candidate into one email; `hourly_digest` → one rollup email per hour across candidates with any activity. **Mute** is per-candidate (`CandidateMute`, toggle in the thread header). Mentions bypass all three.
- Recipients without user accounts (personnel added by email only) still receive `immediate` emails — they can reply by email (§5.5 requires a matching user, so their replies quarantine with reason `no_access`; the quarantine surface in Email Health tells admins who to invite).

### 5.4 Outbound email (F34, F35, F36, F37)
- **From:** `ClearTrack <notifications@cleartrack.sosi.us>` with SPF/DKIM/DMARC aligned; SOSi IT allowlists the domain so the [CAUTION] external banner disappears (**ED-1**). This is step zero — every later feature depends on the notification being trusted and reply-able.
- **Reply-To:** `reply+c{candidatePublicId}.u{userPublicId}.{sig}@in.cleartrack.sosi.us`, where `sig` = first 16 hex chars of `HMAC-SHA256(INBOUND_HMAC_SECRET, candidateId + "|" + userId)`. The signature — not the From header — is what authenticates a reply.
- **Threading:** stable per-candidate subject `ClearTrack — {Candidate Name} ({Contract})`; unique `Message-ID` per send; `In-Reply-To`/`References` chain per candidate so Outlook/Gmail thread the whole conversation. Config flag `EMAIL_REDACT_PII=true` swaps the name for `Candidate {publicId-short}` if SOSi policy requires it.
- **Body (template rewrite, F35):** 600px table layout; navy `#1E2A45` header band; sender name + correct role label; the new message; the **last 3 prior messages** quoted in grey so the recipient can reply intelligently without opening the app; **bulletproof table-based button** ("Open in ClearTrack" — Outlook ignores CSS padding/radius on links); **zero images** (kills both the broken-image box and the "download pictures" warning); a plaintext MIME part; footer links: "Notification settings" and "Mute this candidate" (signed one-click URLs).

### 5.5 Inbound — reply-by-email
**Infrastructure (ED-2):** an inbound-capable provider (Postmark Inbound, SendGrid Inbound Parse, Mailgun Routes, or SES) receives MX for `in.cleartrack.sosi.us` and webhooks parsed mail to `POST /api/inbound-email`. The current notification API is outbound-only; check whether the hosting platform (abacusai.app) offers inbound before adding a provider.

**Handler pipeline — execute strictly in order:**
1. Verify the provider's webhook signature; reject otherwise (401, no body processing).
2. Parse the recipient token → `candidatePublicId`, `userPublicId`, `sig`. Recompute HMAC; mismatch → quarantine `bad_hmac`.
3. From address must equal that user's email (case-insensitive); mismatch → quarantine `from_mismatch` + audit (never silently drop — forwarded-token abuse must be visible).
4. Live checks: user exists, `isActive`, and `requireCandidateAccess(user, candidate) !== null` (§3.1 — this route is bound by the same guard as everything else, and catches people removed from a candidate after the email went out). Fail → quarantine `no_access`.
5. **Loop filters — drop silently (log only):** `Auto-Submitted != no`, `X-Auto-Response-Suppress` present, `Precedence: bulk|junk|auto_reply`, From matches `MAILER-DAEMON|postmaster@`, null `Return-Path`. Without this, one out-of-office creates an infinite notification loop.
6. Dedupe: inbound `Message-ID` already in `Message.emailMessageId` → 200, no-op (providers retry webhooks).
7. Body: prefer `text/plain`; strip quoted history, signatures, legal disclaimers, and [CAUTION]-style banners with an email-reply-parser library; trim; cap 4,000 chars with `[truncated]`; empty after stripping → quarantine `empty`.
8. Attachments: dropped in v1; append line "📎 Attachment omitted — upload it in ClearTrack."
9. Create `Message { channel: email, emailMessageId, senderRole: mapped from user role (admin→security; manager→manager) }`.
10. Side effects **identical to an in-app post**: bump `candidate.lastActivityAt`; upsert sender's read status; fan out per §5.3 excluding sender; audit under `communication`.
Rate limit per §4.1; quarantines surface in Email Health.

### 5.6 Messaging acceptance tests (Phase 2/3 exit criteria)
1. Manager posts in-app → stored + displayed as **manager**, not recruiter.
2. Message on a candidate with 1 manager + 1 recruiter + 1 assigned security → exactly 2 emails (sender excluded); an unrelated security-role user receives **nothing**.
3. Reply from the notified address with valid token → appears in thread ≤60s, "via email" chip, correct sender/role.
4. Same email replayed (same Message-ID) → no duplicate.
5. Reply from a different address using a stolen token → quarantined `from_mismatch`, visible in Email Health, audited.
6. Out-of-office auto-reply → dropped; no notification loop.
7. Reply containing full quoted history + signature → only the new text is stored.
8. Deactivated user replies → quarantined `no_access`.
9. `@barbara` mention while Barbara is on hourly digest → she gets an immediate email anyway.
10. Two messages 30s apart to the same recipient (immediate mode) → **one** batched email.
11. Chat activity reorders by `lastActivityAt` on next visit but never re-sorts rows mid-session under the user's cursor (F11).
12. Every send and every accepted inbound message has an `auto_emails`/audit `communication` row (F30 verification).

---

## 6. Read-only candidate detail for recruiters & managers (requested feature)

Reuse `/candidates/[publicId]` — no parallel page.
- `canEdit = userHasPerm("manage_candidates")` (derives from §3.1 level).
- **When `canEdit` is false, remove (not disable):** Edit, Delete/Archive menu, Mark as Complete, intake-link controls (send/regenerate), Add Document, Save, milestone selection/Quick Send, Send Update checkboxes + button.
- **Render read-only:** Milestones as static chips (green + date + addedBy when complete, grey otherwise); Security Docs as a plain table; Personnel as a list without checkboxes; progress bar visible.
- **Hidden fields for recruiter/manager viewers:** Justification, Special Contingency, internal Notes (security-internal content). Constant `INTERNAL_FIELD_ROLES = ["admin","security"]` so the product owner can widen later.
- **Conversation stays fully live** — composer, mentions, read-marking. This is the "messaging from it" requirement.
- **Entry points:** candidate names in Recruiter View / Manager View link to the detail page. The expandable row is simplified to a summary (pipeline facts + last message + unread badge + "Open conversation →") so the full thread lives in one place, not two.

---

## 7. Page-by-page requirements

### 7.1 Dashboard
- **Awaiting Documents KPI (F20):** count of non-deleted candidates where (intake link sent AND `intakeSubmittedAt` null) OR (any security doc with `dateSent` and no `dateReceived`). Label tooltip states the definition.
- **Map (F8):** plot only `geocodeStatus="ok"` with non-null lat/lng — a failed geocode is never plotted (no more Pacific Ocean markers). Cluster markers within ~30px zoom-dependent radius (several East Coast dots currently stack). Caption: "6 mapped · 1 unmappable" with the unmappable list on click.

### 7.2 All Candidates
- Add **Status column** + filter chips (New / Forms Sent / Forms Complete / Cleared) per the original docs (F13).
- "Updated" column → **"Last activity"** driven by `lastActivityAt`; data edits also bump it. Sort is computed on load and stable for the session — rows never jump while the user reads (F11).
- Unread badge per §5.2 standard (F14). Row delete icon removed (F6). Pagination: 25/page, server-side, with the existing search debounced 300ms.

### 7.3 New Intake
- Security becomes a **multi-select group** identical to Managers/Recruiters (chips, email-parse assignment), replacing the single dropdown; all three groups write `CandidatePersonnel` rows (F21, F4).
- On create: **auto-seed the four default security docs** (Initial Security Training, CE Forms, Form 4311, Briefed to program 4414 sent) so the progress denominator is real from day one (F12).
- Geocode: store `geocodeStatus`; on failure save the location string, null coordinates, show "Location saved — couldn't map it" inline (F8).

### 7.4 Candidate detail (edit mode)
- Section order unchanged; headings renamed per §5.1.
- **Progress (F12):** if total items = 0 → replace the bar with an empty-state line: "Nothing tracked yet — add milestones or documents." (With §7.3 seeding, this state only occurs on legacy records.) **Mark as Complete** opens a confirm modal listing every unchecked item ("3 milestones and 2 documents are incomplete — mark cleared anyway?").
- **Autosave (F7):** milestones + docs PATCH is debounced 1.5s after last change; request carries `expectedUpdatedAt`; server returns **409** on mismatch → client toasts "Updated by someone else — refreshed" and refetches. The manual Save button becomes a saved/saving indicator.
- Header actions: primary = Mark as Complete; Archive/Delete in `⋯` per §4.3.

### 7.5 Recruiter View / Manager View
- Names link to read-only detail (§6); expander simplified (§6).
- "DATE" column → **"Started"**; all dates via the shared formatter (§8.3) (F17).
- Summary pills stay; **Overdue** pill becomes computed: any security doc past due, or intake link expired without submission — same definition feeds a nightly reminder email to assigned security (uses existing due-date data; closes the loop the manual "candidate did not complete documents" tile hints at).

### 7.6 Analytics
- KPI card renamed **"Median days to complete"** — pick median, drop "avg" (long-tailed clearance timelines make the distinction real) (F23).
- Restore the **4th KPI: Median days — security training** (`securityTrainingSentAt → securityTrainingCompletedAt`) (F25).
- **One** time control: segmented `All time | Fiscal year ⟨FY26⟩ | Custom range` — the current four competing indicators collapse into this (F24).
- Fiscal math: federal FY = Oct 1–Sep 30. Shared `fiscalQuarter(date)` util; July 2026 labels as **"FY26 · Q4"**, never "2026 Q3" (F24). Volume chart axis uses it.
- Keep the existing empty states — they're the house standard (§8.4).

### 7.7 User Administration
- Email rendered **once**; username shown only if it differs (F26).
- **Active/Inactive badge**, status filter, and name/email search (F29).
- "Never logged in" is trustworthy once §4.4 lands (F27); add a subtle "Dormant 30+ days" tag on privileged (admin/security) accounts — the Wendy Mills case.
- Invite/edit/deactivate flows unchanged; temp reset sets `mustChangePassword` (§4.4).

### 7.8 Audit Log
- Add **user filter** (name/email), make the six category cards **clickable filters**, add **CSV export** (audited as `data_access`), cursor pagination (F32).
- New `data_access` events: candidate detail view, analytics Excel export, audit CSV export, intake open/submit (F33).
- Login writes exactly one event per session (§4.4) (F31).

### 7.9 Public intake page `/intake/[token]` (spec'd defensively — not yet reviewed)
- States: valid → form; expired → friendly expiry page with "contact your recruiter"; submitted → locked confirmation page. No stack traces, no candidate data echoed beyond first name + the fields being collected.
- Client + server validation; success page confirms what was received; open/submit audited (§4.2). Rate limited (§4.1).

---

## 8. Design system v2 — "professional" codified

The direction is already chosen and correct: Syne + Instrument Sans, navy `#1E2A45`, flat Linear/Stripe-style surfaces with hairline dividers instead of cards. v2 does not restyle — it **enforces** this system so every screen, state, and email looks deliberate. The signature element is the navy sidebar + hairline rhythm; everything else stays quiet.

### 8.1 Tokens (single source: `lib/design-tokens.ts` + Tailwind config)
- **Color:** navy `#1E2A45` (primary/sidebar); ink `#0F172A`; body `#334155`; muted `#94A3B8`; hairline `border-gray-200/70`; page `#FFFFFF`. Status: green `#16A34A` (received/cleared/complete), amber `#D97706` (pending/in-progress), red `#DC2626` (missing/overdue/destructive). Role trio (avatars, rings, badges — everywhere): manager `#2563EB`, recruiter `#16A34A`, security `#7C3AED`.
- **Type:** Syne 600 — 28px page titles, 20px section heads, 16px card heads. Instrument Sans — 14px body, 13px secondary, 12px meta. Labels: 11px uppercase `tracking-wider text-gray-400`. All numerals `tabular-nums`.
- **Rhythm:** 4/8px grid; sections `mt-12`, subsections `mt-8`; list rows `py-3` with `border-b border-gray-200/70 last:border-b-0`; radius 8px (inputs/buttons) / 10px (tiles); progress bars 1.5px.

### 8.2 Component rules
- **Buttons:** primary navy/white; secondary white/hairline; destructive is **outline red at rest**, solid only inside a typed-confirmation modal — a solid red Delete never sits beside a primary action again (F6).
- **Badges:** status pills exactly as the status views render them today (icon + tint) — reuse one `<StatusPill>` everywhere including All Candidates (F13).
- **Tiles (Milestones):** keep the three documented states (inactive dashed / active navy-tint / complete green); complete shows `MMM d · addedBy`.
- **Chat bubble, unread divider, via-email chip:** per §5.2.
- **Focus & motion floor:** visible keyboard focus (2px navy ring) on all interactive elements; `prefers-reduced-motion` respected; the only animations are 150ms fades and the unread-divider settle.

### 8.3 Shared formatters (delete all inline formatting)
`formatDate → "Jul 27, 2026"`, `formatDateTime → "Jul 27, 1:12 PM"`, `formatDateShort → "7/27/26"` (dense tables only, one style per table) — `en-US`, used everywhere (F17). `toTitleCase(name)` applied at every personnel/user write (F18, F28) + one-time backfill. `fiscalQuarter(date)` per §7.6.

### 8.4 State patterns
- **Empty states are invitations, not zeros:** icon + one plain sentence + one action ("No security docs tracked yet → Add the standard four"). "0 of 0 · 0%" is banned (F12). Analytics' current empty states are the reference standard.
- **Errors say what happened and what to do**, never apologize vaguely. **Toasts** confirm with the same verb as the button ("Archived", "Link regenerated").
- **Loading:** skeleton rows matching final layout — no spinners on lists.

### 8.5 Email template (implements §5.4)
600px single-column table; navy header band with "ClearTrack" + email type; body per §5.4; bulletproof button (table cell, navy bg, white text, 12px/20px padding); grey quoted-context block with 3px left rule; footer meta 12px muted with preference links. Zero images; plaintext part generated from the same content. Test matrix: Outlook desktop (the [CAUTION] environment), Outlook web, Gmail, iOS Mail.

---

## 9. Migration & rollout

### Phase 0 — Stop the bleeding (no schema changes; ship immediately)
Delete `/api/signup` + middleware entry (F1) · live `isActive` check in `getAuthUser` (F5) · rate limits + 2FA attempt caps (F3) · boot env validation (F22) · single login audit event (F31) · remove row-level delete icons (F6 interim).
**Done when:** anonymous POST to `/api/signup` = 404; deactivated session = 403 within one request; 6th 2FA attempt invalidates the code; boot fails loudly with an env var unset.

### Phase 1 — Data integrity
Migrations in order: add new columns/enums → backfill `publicId` → lowercase all emails (users, personnel JSON, invitations) → backfill `CandidatePersonnel` from `personnel` JSON (Title Casing names) → backfill `lastActivityAt = updatedAt` → switch all reads to new sources (JSON + assignment table kept as write-through mirrors for one release) → soft-delete swap + restore UI → export & drop ShareLink, drop `notesLog` → publicId URLs with 301s.
**Done when:** permission matrix (§10.1) passes green; a mixed-case manager email sees her candidates (F4); numeric candidate URLs redirect.

### Phase 2 — Messaging v2, outbound + UI (needs **ED-1**)
Sending domain + template rewrite + threading headers + targeting/preferences/mentions + Conversation UI + Email Health panel + section renames.
**Done when:** acceptance tests §5.6 #1, #2, #9, #10, #12 pass; a test notification in SOSi Outlook shows **no [CAUTION] banner, no broken image, a real button**.

### Phase 3 — Reply-by-email (needs **ED-2**)
Inbound provider + `/api/inbound-email` pipeline + quarantine surfacing.
**Done when:** §5.6 #3–#8 pass.

### Phase 4 — Pages, analytics, polish
§7 remainder: status column/filters, autosave + 409 handling, progress/Mark-as-Complete gating, doc seeding, map fixes, fiscal quarters, median rename + 4th KPI, admin & audit upgrades, intake pages, overdue automation, formatter/title-case sweep.
**Done when:** every F1–F37 row in Appendix A maps to a shipped requirement and §10 checklists pass.

### 9.4 External dependencies (humans required)
- **ED-1:** `cleartrack.sosi.us` sending domain — DNS (SPF/DKIM/DMARC), SOSi IT allowlist. Owner: SOSi IT. Blocks Phase 2's banner fix; template work can proceed in parallel.
- **ED-2:** Inbound email provider + MX for `in.cleartrack.sosi.us`. Check the hosting platform's inbound support first; otherwise Postmark/SES. Blocks Phase 3 only.

---

## 10. Test & acceptance matrix

### 10.1 Permission matrix — automate this; run on every release
Legend: E = 200 edit-level · V = 200 view-only · ✗ = 403 · − = 404/removed. "R-a" recruiter assigned to the candidate, "R-o" not; "M-m" manager whose email is in personnel, "M-o" not; Anon = no session (expect 401).

| Endpoint | Admin | Security | R-a | R-o | M-m | M-o | Anon |
|---|---|---|---|---|---|---|---|
| GET /api/candidates (list scope) | all | all | assigned | empty | matched | empty | 401 |
| GET /api/candidates/[id] | E | E | V | ✗ | V | ✗ | 401 |
| PATCH /api/candidates/[id] | E | E | ✗ | ✗ | ✗ | ✗ | 401 |
| DELETE (soft) /api/candidates/[id] | E | ✗ | ✗ | ✗ | ✗ | ✗ | 401 |
| POST .../messages | ✓ | ✓ | ✓ | ✗ | ✓ | ✗ | 401 |
| POST .../messages/read | ✓ | ✓ | ✓ | ✗ | ✓ | ✗ | 401 |
| POST .../send-update | ✓ | ✓ | ✗ | ✗ | ✗ | ✗ | 401 |
| GET /api/kpi, /api/dashboard, analytics | ✓ | ✓ | ✗ | ✗ | ✗ | ✗ | 401 |
| /api/admin/* | ✓ | ✗ | ✗ | ✗ | ✗ | ✗ | 401 |
| GET /api/admin/audit-log | ✓ | ✗ | ✗ | ✗ | ✗ | ✗ | 401 |
| POST /api/inbound-email (bad sig) | 401 | 401 | 401 | 401 | 401 | 401 | 401 |
| POST /api/signup | − | − | − | − | − | − | − |
| GET /api/shared/[token] | − | − | − | − | − | − | − |
Also assert: sidebar renders only permitted links per role; permission-array overrides beat role defaults; admin's Manager View either honors documented defaults or the defaults doc is updated — pick one and test it (F15).

### 10.2 Security checklist
Intake token: expires at 14d · locked after submit · regenerate invalidates old (F2). Login/forgot/2FA limits per §4.1 with no user enumeration (F3). Temp reset forces password change (F5). Soft-deleted candidates absent from lists/KPIs/exports; restore works (F6). Concurrent PATCH → second gets 409, no silent overwrite (F7). All URLs/emails use publicId (F36).

### 10.3 UX regression checklist
No "0 of 0 · 0%" anywhere (F12) · Mark as Complete confirms incomplete items (F12) · status column + chips on All Candidates (F13) · badges = unread only (F14) · one date format per context via shared formatters (F17) · names Title Cased in chips, chat, admin (F18/F28) · Awaiting Documents matches its tooltip definition (F20) · security multi-select on intake (F21) · "Median days" label + 4 KPI cards (F23/F25) · "FY26 · Q4" labeling (F24) · admin email shown once + active badges + search (F26/F29) · map: no failed-geocode markers, cluster + unmappable count (F8) · rows never re-sort mid-session (F11).

---

## Appendix A — Finding → requirement map

| F | Finding | Resolved by |
|---|---|---|
| F1 | /api/signup publicly reachable | §3.2, §9 P0 |
| F2 | Intake/shared tokens never expire, no revoke | §4.2, §2 removals |
| F3 | No brute-force protection (login/2FA/forgot) | §4.1 |
| F4 | Manager email matching fragile; dual recruiter sources | §1.4, §2 CandidatePersonnel, §3.1 |
| F5 | Deactivation vs JWT; temp passwords persist | §3.1, §4.4 |
| F6 | One-click hard delete cascades records | §4.3, §8.2 |
| F7 | Concurrent JSON PATCH last-write-wins | §7.4 autosave + 409 |
| F8 | Pacific-Ocean marker; stacked markers | §7.1, §7.3 |
| F9 | Managers stored as "recruiter" senderRole | §2 SenderRole, §5.2 |
| F10 | Fan-out emails ALL security users | §5.3 |
| F11 | Chat bumps updatedAt; rows jump mid-session | §2 lastActivityAt, §7.2, §5.6 #11 |
| F12 | "0 of 0 · 0%"; Mark Complete ungated; no seeded docs | §7.3, §7.4, §8.4 |
| F13 | All Candidates missing status column/filter | §7.2 |
| F14 | Messages column mixes unread vs total | §5.2 |
| F15 | Admin Manager View vs documented defaults | §10.1 |
| F16 | "Messages" means three things | §5.1 |
| F17 | Inconsistent date formats; ambiguous DATE column | §8.3, §7.5 |
| F18 | Name casing inconsistent in UI | §8.3 |
| F19 | Users typing @mentions that don't exist | §5.2 |
| F20 | Awaiting Documents = 0 with 7 new candidates | §7.1 |
| F21 | Intake security is single-select vs docs | §7.3 |
| F22 | NOTIF_ID_* not validated; silent send failures | §4.5 |
| F23 | "Avg" card labeled median | §7.6 |
| F24 | FY26 vs "2026 Q3"; competing time controls | §7.6, §8.3 |
| F25 | 4th KPI (security training) missing | §7.6 |
| F26 | Email printed twice per admin row | §7.7 |
| F27 | "Never logged in" untrustworthy; dormant admin | §4.4, §7.7 |
| F28 | Lowercase names at the user record source | §8.3 backfill |
| F29 | No active badge/search on user list | §7.7 |
| F30 | Communication audit apparently zero | §4.5 Email Health, §5.6 #12 |
| F31 | Double login audit events | §4.4 |
| F32 | Audit log lacks user filter/export/pagination | §7.8 |
| F33 | data_access never logged (views/exports) | §7.8 |
| F34 | External [CAUTION] banner on own notifications | §5.4, ED-1 |
| F35 | Outlook-broken template (image, button) | §5.4, §8.5 |
| F36 | Sequential numeric candidate IDs exposed | §2, §4.6 |
| F37 | Email role label vs app enum disagree | §2, §5.2 |