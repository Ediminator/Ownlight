# ADR-0022: Per-project client portal with dual access model, raster studio branding, plain-text messaging, E5–E12 seams, and self-service unsubscribe

- Status: Accepted (2026-12-31 — human maintainer approved `D1(a)`–`D8(a)`; committed into product docs by `TASK-0106`)
- Date: 2026-12-31
- Deciders: Maintainer, Architect
- Related ADRs:
  - ADR-0002: Tech stack (Next.js App Router, PostgreSQL, Drizzle ORM, Tailwind CSS, TypeScript)
  - ADR-0003: Self-hosted single studio architecture
  - ADR-0005: Internationalization (en/de catalogues, ICU message formatting)
  - ADR-0007: External accounting & tax platform connector (Lexware Office)
  - ADR-0009: Object storage engine for local development and self-hosting
  - ADR-0010: Client search strategy (in-memory filtering, zero PII in URLs or logs)
  - ADR-0011: Relationship history timeline as a dedicated, typed event table
  - ADR-0012: Data subject rights: export, erasure, and legal holds
  - ADR-0013: Retention runner and esbuild worker loop
  - ADR-0014: Credential vault (`ENCRYPTION_KEY`) and outbox pattern
  - ADR-0015: Lead capture through public inquiry forms (cookieless routes, RFC 3834)
  - ADR-0016: Projects and pipeline management (stages, shoots, `shoots.timezone`)
  - ADR-0018: Packages, quotes, and proposals (`/p/[token]`, `proposals`)
  - ADR-0019: Contracts and e-signature (`/c/[token]`, `contracts`, `pdf-lib`)
  - ADR-0020: Client questionnaires (`/q/[token]`, `questionnaires`, `portalSession`, `exif-strip.ts`)
  - ADR-0021: Email templates, studio SMTP delivery, and workflow automations (`email_messages`, `MARKETING_OPTOUT_FOOTER`)

---

## Context

Epic E9 ("Client portal") unifies Ownlight's client-facing project experience per `projects/ownlight/docs/product/mvp-scope.md` (§E9), `control/ownlight/roadmap.md`, and E8's deferred self-service unsubscribe item (`control/ownlight/drafts/e8-blueprint.md`, Decision `A4`):

1. **One portal per project (`en`/`de`, mobile-first, WCAG 2.2 AA, no client passwords in v1.0):**
   - Aggregates the project's **proposal** (E5), **contract** (E6), **questionnaires** (E7), **key dates** (shoots & appointments in `shoot.timezone`), and **client-studio messages** in one branded workspace.
   - Provides clean, typed extension seams so **E10** (Gallery/video delivery & proofing) and **E12** (Lexware Office read-only sealed PDF/A-3 / ZUGFeRD invoices per ADR-0007) plug in without rewriting portal authentication, routing, or layout.
2. **Divergent token storage across E5–E7 must be respected cleanly:**
   - `proposals` (`src/server/db/schema/proposals.ts:95-96`) and `contracts` (`src/server/db/schema/contracts.ts:93-94`) persist only `token_hash` (SHA-256), never recoverable encrypted tokens; their raw tokens pass through ephemeral `email_outbox.payload` rows deleted after send (`src/server/email/outbox-processor.ts:378-389, 588-610`).
   - `questionnaires` (`src/server/db/schema/questionnaires.ts:102-103`) already persist both `token_hash` and AES-256-GCM `token_encrypted`, already enforce `portalSession` authorization (`src/server/questionnaires/service-auth.ts:24-31, 152-207`), and `PublicQuestionnaireForm` (`src/components/questionnaires/public-questionnaire-form.tsx:48-60`) already accepts injectable submit/autosave/upload props.
   - The portal therefore cannot redirect out to recoverable `/p/[token]` or `/c/[token]` URLs for existing documents. Instead, it must embed proposals, contracts, and questionnaires inline inside `/portal/[token]` via a verified project-scoped `portalSession`, while leaving standalone `/p/[token]`, `/c/[token]`, and `/q/[token]` routes intact and operational.
3. **Access model without client passwords (TDDDG §25 / ASVS 5.0 V2 & V7):**
   - Clients expect frictionless access via a long-lived revocable project link sent by the photographer, while security-conscious studios and clients may prefer short-lived, single-use email magic links that do not keep long-lived bearer secrets in browser history or `Referer` headers.
   - Long-lived URL-token views must stay **strictly cookieless** (`Set-Cookie` stripped per TDDDG §25, matching `/f`, `/book`, `/p`, `/c`, `/q`), whereas magic-link sessions should use a strictly necessary `HttpOnly; SameSite=Lax; Secure` cookie (TDDDG §25(2) Nr. 2 exemption) rather than leaking session tokens into URLs.
4. **Studio branding without SVG XSS or WCAG contrast failures:**
   - `studio_settings` (`src/server/db/schema/studio-settings.ts:22-54`) currently has zero logo, accent colour, or welcome-copy columns, and no `/settings/portal` UI exists.
   - Allowing arbitrary SVG uploads or unchecked CSS colours introduces stored XSS, phishing-style spoofing, and unreadable text on light/dark themes. Branding must enforce raster-only magic-byte-verified logos (EXIF-stripped via `src/server/questionnaires/exif-strip.ts`), sandboxed logo streaming, and server-validated WCAG 2.2 AA (`>= 4.5:1`) contrast for accent colours.
5. **Client-studio messaging with spam defence & data minimization:**
   - A per-project plain-text messaging thread replaces fragmented email chains while avoiding HTML/XSS injection, raw message echoes in SMTP notifications, spam floods, and premature file-attachment attack surface (shoot reference files are already supported inside E7 Questionnaires).
6. **Self-service marketing unsubscribe (`/u/[token]`, deferred from E8 `A4`):**
   - E8 (`src/server/automations/engine.ts:70-73, 1996-2020`) currently appends a reply-to opt-out instruction (`MARKETING_OPTOUT_FOOTER`). Shipping a cookieless, two-step (`GET` confirmation page + explicit `POST` confirm, immune to email link-scanner prefetch) `/u/[token]` endpoint plus RFC 8058 `List-Unsubscribe` / `List-Unsubscribe-Post` headers completes GDPR Art. 7(3) / German UWG § 7 self-service opt-out.
7. **GDPR Art. 15/17/25/32 & Synology worker parity:**
   - Zero allowlist exemptions in `tests/unit/dsar-export-coverage.test.ts` and `tests/unit/erasure-coverage.test.ts`.
   - Zero transitive `next/headers` imports in modules bundled into `dist/retention/worker.mjs` (`scripts/build-retention.mjs`).
   - All new unauthenticated server actions registered in `PUBLIC_AUTH_ACTIONS` (`src/server/auth/public-actions.ts`) with compensating controls.

---

## Decision

> _Note:_ Human maintainer approved all 8 recommended options (`D1(a)`–`D8(a)`) on 2026-12-31 (`control/ownlight/drafts/e9-blueprint.md`). `TASK-0106` commits this ADR into `projects/ownlight/docs/architecture/adr/0022-client-portal.md` with `Status: Accepted`.

### 1. Data Model & Database Schema (Migration `0029_*`)

We extend `studio_settings`, `consent_records`, and `email_outbox`, and introduce five tables in `src/server/db/schema/portal.ts` (exported from `src/server/db/schema/index.ts`):

```mermaid
erDiagram
    projects ||--o| portal_links : "exposes"
    clients ||--o{ portal_links : "scoped to"
    portal_links ||--o{ portal_magic_link_tokens : "authenticates via"
    portal_links ||--o{ portal_sessions : "mints"
    projects ||--o{ portal_messages : "contains thread"
    clients ||--o{ portal_messages : "subject of"
    client_contacts ||--o{ portal_messages : "authored by (nullable)"
    client_contacts ||--o| unsubscribe_tokens : "opts out via"
    portal_links ||--o{ email_outbox : "notifies"
```

#### 1.1 `studio_settings` Branding Extensions (`src/server/db/schema/studio-settings.ts`)

Branding carries zero secrets and is shared across `/portal`, `/p`, `/c`, `/q`, and studio previews, so extending the existing singleton keeps reads to a single query (matching E5 tax fields and E6 signing fields, unlike E8's secret-isolated `smtp_settings`):

- `portal_logo_storage_key`: `varchar(255)` nullable — canonical key `branding/studio-logo-[uuid].[png|jpg|webp]`.
- `portal_logo_sha256`: `varchar(64)` nullable — integrity digest verified on read.
- `portal_logo_mime_type`: `varchar(32)` nullable (`CHECK IN ('image/png', 'image/jpeg', 'image/webp')` or `NULL`).
- `portal_logo_byte_size`: `integer` nullable (hard cap `2 MiB` = `2_097_152` bytes).
- `portal_brand_accent_hex`: `varchar(7)` nullable — strict `#RRGGBB` hex validated server-side for WCAG 2.2 AA (`>= 4.5:1` contrast against computed `#FFFFFF` or `#09090B` foreground, plus dark-mode safe surface derivation).
- `portal_welcome_en`: `varchar(500)` nullable — plain-text welcome greeting (max 500 chars).
- `portal_welcome_de`: `varchar(500)` nullable — plain-text German welcome greeting.
- `portal_magic_link_enabled_default`: `boolean` not null default `true`.
- `portal_default_expiry_days`: `integer` nullable (`1..365`, `NULL` = no expiry until revoked/archived).

#### 1.2 `portal_links` (1:1 per project)

- `id`: UUIDv7 PK.
- `project_id`: UUID FK → `projects.id` not null unique (`onDelete: 'cascade'`).
- `client_id`: UUID FK → `clients.id` not null (`onDelete: 'cascade'`).
- `is_enabled`: `boolean` not null default `true`.
- `magic_link_enabled`: `boolean` not null default `true`.
- `token_hash`: `varchar(64)` not null unique — SHA-256 hex of 256-bit random URL token (`randomBytes(32).toString('base64url')`).
- `token_encrypted`: `text` nullable — AES-256-GCM ciphertext (`purpose: 'ownlight:portal-token:v1'`, matching `src/server/questionnaires/token.ts`) so the owner can copy the active link and send reminders after `email_outbox` rows are deleted; cleared to `NULL` on revocation or disablement.
- `expires_at`: `timestamptz` nullable.
- `revoked_at`: `timestamptz` nullable.
- `last_accessed_at`: `timestamptz` nullable.
- `last_invited_at`: `timestamptz` nullable.
- `created_at`, `updated_at`: `timestamptz` not null default `now()`.

_Indexes:_ unique `(project_id)`, unique `(token_hash)`, `(client_id)`, `(is_enabled, expires_at)`.

#### 1.3 `portal_magic_link_tokens` (short-lived, single-use)

- `id`: UUIDv7 PK.
- `portal_link_id`: UUID FK → `portal_links.id` not null (`onDelete: 'cascade'`).
- `client_id`: UUID FK → `clients.id` not null (`onDelete: 'cascade'`).
- `contact_id`: UUID FK → `client_contacts.id` not null (`onDelete: 'cascade'`).
- `token_hash`: `varchar(64)` not null unique — SHA-256 hex of 256-bit random single-use token.
- `token_encrypted`: `text` nullable — AES-256-GCM ciphertext (`purpose: 'ownlight:portal-magic-link:v1'`), cleared to `NULL` immediately upon SMTP send (inside `portal-outbox.ts`), consumption, or expiry. Keeps `email_outbox.payload` free of secrets.
- `expires_at`: `timestamptz` not null (`now() + 15 minutes`).
- `consumed_at`: `timestamptz` nullable.
- `request_ip_anonymized`: `varchar(64)` nullable (`/24` IPv4, `/48` IPv6).
- `created_at`: `timestamptz` not null default `now()`.

_Indexes:_ unique `(token_hash)`, `(expires_at)`, `(portal_link_id, consumed_at)`, `(client_id)`.

#### 1.4 `portal_sessions` (magic-link authenticated sessions)

- `id`: UUIDv7 PK.
- `portal_link_id`: UUID FK → `portal_links.id` not null (`onDelete: 'cascade'`).
- `project_id`: UUID FK → `projects.id` not null (`onDelete: 'cascade'`).
- `client_id`: UUID FK → `clients.id` not null (`onDelete: 'cascade'`).
- `contact_id`: UUID FK → `client_contacts.id` nullable (`onDelete: 'set null'`).
- `session_token_hash`: `varchar(64)` not null unique — SHA-256 hex of 256-bit cookie token.
- `expires_at`: `timestamptz` not null (sliding 7 days, capped by `max_expires_at`).
- `max_expires_at`: `timestamptz` not null (`created_at + 30 days`).
- `last_seen_at`: `timestamptz` not null default `now()`.
- `revoked_at`: `timestamptz` nullable.
- `created_at`: `timestamptz` not null default `now()`.

_Indexes:_ unique `(session_token_hash)`, `(expires_at)`, `(client_id)`, `(project_id)`.

#### 1.5 `portal_messages` (plain-text client-studio thread)

- `id`: UUIDv7 PK.
- `project_id`: UUID FK → `projects.id` not null (`onDelete: 'cascade'`).
- `client_id`: UUID FK → `clients.id` not null (`onDelete: 'cascade'`).
- `author_role`: `varchar(16)` not null (`CHECK IN ('owner', 'client')`).
- `contact_id`: UUID FK → `client_contacts.id` nullable (`onDelete: 'set null'`) — set when `author_role = 'client'` and resolved from a known contact (magic-link session or primary contact fallback).
- `body`: `text` not null (`CHECK char_length(body) BETWEEN 1 AND 4000`) — strictly plain text (control chars stripped, rendered as React text nodes with `whitespace-pre-wrap`; zero HTML or Markdown execution).
- `read_by_owner_at`: `timestamptz` nullable.
- `read_by_client_at`: `timestamptz` nullable.
- `sender_ip_anonymized`: `varchar(64)` nullable (recorded only for `author_role = 'client'`, `/24` or `/48`).
- `created_at`: `timestamptz` not null default `now()`.

_Indexes:_ `(project_id, created_at)`, `(client_id, created_at)`, `(project_id, author_role, read_by_owner_at)`.

#### 1.6 `unsubscribe_tokens` & `consent_records` Extension (E8 `A4` closure, `D6(a)`)

- `unsubscribe_tokens`:
  - `id`: UUIDv7 PK.
  - `contact_id`: UUID FK → `client_contacts.id` not null unique (`onDelete: 'cascade'`).
  - `client_id`: UUID FK → `clients.id` not null (`onDelete: 'cascade'`).
  - `token_hash`: `varchar(64)` not null unique — SHA-256 hex of 256-bit random token.
  - `token_encrypted`: `text` nullable — AES-256-GCM ciphertext (`purpose: 'ownlight:unsubscribe-token:v1'`), so E8's worker can compute the same contact unsubscribe URL across repeated marketing emails without storing plaintext tokens.
  - `last_used_at`: `timestamptz` nullable.
  - `created_at`: `timestamptz` not null default `now()`.
- `consent_records` (`src/server/db/schema/consents.ts:13, 46-48`): Add `'unsubscribe_link'` to `CONSENT_METHODS` and update `consent_records_method_check` SQL constraint.

#### 1.7 `email_outbox` Extension (`src/server/db/schema/email-outbox.ts`)

- Keep `kind` at `varchar(48)` and add four kinds:
  - `'portal_invite'`
  - `'portal_magic_link'`
  - `'portal_message_client'`
  - `'portal_message_owner'`
- Add nullable `portalLinkId: uuid('portal_link_id').references(() => portalLinks.id, { onDelete: 'cascade' })` with index `email_outbox_portal_link_id_idx`.
- Zero copied PII and zero raw tokens in `email_outbox.recipient` or `email_outbox.payload` (payload carries non-PII IDs only: e.g. `magicLinkTokenId`, `messageId`, `contactId`).

---

### 2. Dual Access Model & Hybrid Session Transport (`D1(a)`, `D2(a)`)

| Access Path                           | Route                                                           | Cookie Behaviour                                                                                                                                      | Auth Verification                                                                                                                                                              | Lifespan / Revocation                                                                      |
| ------------------------------------- | --------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------ |
| **Long-lived revocable project link** | `/portal/[token]` (and `/{locale}/portal/[token]`)              | **Strictly cookieless** (`Set-Cookie` stripped in `src/middleware.ts`, TDDDG §25)                                                                     | SHA-256 hash lookup on `portal_links.token_hash`; checks `is_enabled`, `revoked_at IS NULL`, `expires_at > now()`                                                              | Persistent until rotated, revoked, expired, or project archived                            |
| **Email magic-link login**            | `/portal/access` → `/portal/access/[token]` → `/portal/session` | Mints strictly necessary `HttpOnly; SameSite=Lax; Secure (prod); Path=/` cookie (`__Host-ownlight_portal` over HTTPS / `ownlight_portal` on HTTP LAN) | Single-use 15-min token verified on `portal_magic_link_tokens.token_hash`; atomic `consumed_at = now()` inside transaction; creates `portal_sessions` row storing SHA-256 hash | 7-day sliding window, 30-day absolute cap; instant sign-out revokes DB row & clears cookie |

**Anti-enumeration & magic-link request scoping:**

- `/portal/access` accepts an email address (optionally scoped to a specific `portal_link_id` when coming from an expired-link prompt).
- Always returns the identical generic localized confirmation (_"If an active portal matches that email address, we sent a sign-in link."_) regardless of whether the email exists, has active projects, or has `magic_link_enabled = false`.
- Resolves matching active `portal_links` where `client_contacts.email_normalized` matches and `is_enabled = true` and `magic_link_enabled = true` (capped at 5 most recently active projects per request).
- **Middleware & layout parity:** Add `'portal'` and `'u'` to both `PUBLIC_PATH_SEGMENTS` (`src/middleware.ts:14-25`) and `AUTH_PATH_SEGMENTS` (`src/app/[locale]/layout.tsx:26-37`). Both apply `X-Robots-Tag: noindex, nofollow, noarchive` and `Cache-Control: no-store, max-age=0`. Cookie stripping (`response.headers.delete('set-cookie')`) applies strictly to `/portal/[token]` (long-lived link) and `/u/[token]`, **not** `/portal/access` verification redirect or `/portal/session`.
- **Rate limiting (`src/server/auth/rate-limiter.ts`, fail-closed atomic):**
  - `portal_view`: 60 req / min per anonymized IP.
  - `portal_magic_link`: 5 req / 15 min per anonymized IP **and** 3 req / 15 min per SHA-256(email).
  - `portal_message`: 10 messages / 10 min per anonymized IP **and** per `portal_link_id`.
  - `unsubscribe`: 20 req / min per anonymized IP.

---

### 3. Inline E5/E6/E7 Integration Without Recovering Old Tokens (`D5(a)`)

1. Standalone routes `/p/[token]`, `/c/[token]`, and `/q/[token]` remain **completely unchanged** and continue working for direct emails and zero-friction proposal conversion.
2. We add `portalSession: { projectId, clientId, portalLinkId, contactId? }` authorization support to:
   - `proposals` (`acceptProposalAction` / service helper — verifying `proposal.projectId === session.projectId && proposal.clientId === session.clientId && proposal.status === 'sent'`).
   - `contracts` (`src/server/contracts/service-auth.ts` and `signContractAction` — matching `questionnaires/service-auth.ts:24-31, 152-207`, including signed PDF download authorization).
   - `questionnaires` (already implemented in `src/server/questionnaires/service-auth.ts`!).
3. We add optional injectable handler props (`onAccept`, `onSign`, `pdfDownloadPath`) to `PublicProposalView` and `PublicContractView`, mirroring `PublicQuestionnaireForm`'s existing `onSaveDraft` / `onSubmit` / `uploadBasePath` props.
4. Dedicated portal download route handlers validate either the cookieless URL token (`/api/public/portal/[token]/contracts/[contractId]/pdf`, `/api/public/portal/[token]/questionnaires/[questionnaireId]/files[/{fileId}]`) or the magic-link cookie session (`/api/portal/session/contracts/[contractId]/pdf`, `/api/portal/session/questionnaires/[questionnaireId]/files[/{fileId}]`), delegating to the shared `portalSession`-scoped handler and returning `Content-Disposition: attachment`, `X-Content-Type-Options: nosniff`, `Cache-Control: no-store`, and `X-Robots-Tag: noindex, nofollow, noarchive`.

---

### 4. Studio Branding: Raster-Only Logo & WCAG Contrast (`D3(a)`)

1. Extend `StorageDomainPrefix` (`src/server/storage/driver.ts:13`) with `'branding/'`.
2. Logo uploads reuse `sanitizeAndStripMetadata()` (`src/server/questionnaires/exif-strip.ts`) restricted strictly to `['image/png', 'image/jpeg', 'image/webp']` and `<= 2 MiB`. **SVG, HTML, XML, and PDF are rejected** via magic-byte inspection.
3. Served through `/api/public/branding/logo` (no session required; verifies SHA-256 checksum on read, streams with `Content-Type: image/*`, `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'; sandbox`, `Cache-Control: public, max-age=300, must-revalidate` with ETag derived from `portal_logo_sha256`).
4. `portal_brand_accent_hex` accepts strict `/^#[0-9A-Fa-f]{6}$/` only. A pure contrast helper (`src/lib/portal/branding.ts`) computes relative luminance and WCAG 2.2 AA contrast ratio against both `#FFFFFF` and `#09090B`, selects the compliant foreground colour automatically, and rejects any hex colour that cannot achieve `>= 4.5:1` with either foreground (or fails light/dark UI control contrast). The validated colour is applied solely as scoped inline CSS variables (`--portal-accent`, `--portal-accent-fg`) on the portal root container—never arbitrary CSS strings.

---

### 5. Client-Studio Messaging Thread (`D4(a)`)

- Plain-text only (`<= 4,000` chars), zero HTML/Markdown, zero attachments in E9 v1.0 (clients already upload reference imagery through E7 Questionnaires).
- Both client submissions (via portal token or magic-link session) and owner replies (via `/projects/[id]` Portal tab) insert into `portal_messages`, update `projects.last_activity_at` and `clients.last_activity_at`, emit `portal.message_received` or `portal.message_sent` timeline + audit events (IDs & length bucket only, **never** message text), and enqueue `portal_message_owner` or `portal_message_client` in `email_outbox`.
- Client-side form includes a hidden honeypot field and fail-closed rate limiting (10 / 10 min per IP and per `portal_link_id`).
- Outbox emails contain **zero raw message body** — only studio/project title and a safe link to `/projects/[id]` (for owner) or `/portal/...` (for client), preventing sensitive message leakage over third-party SMTP relays.

---

### 6. Extension Seams for E10 (Galleries) and E12 (Lexware Invoices) (`D7(a)`)

Create a lightweight typed registry (`src/server/portal/section-registry.ts`) with zero premature DB tables and zero empty "Coming Soon" tabs rendered to clients:

```typescript
export interface PortalSectionContext {
  projectId: string;
  clientId: string;
  portalLinkId: string;
  locale: 'en' | 'de';
  accessMode: 'token' | 'session';
  assetBasePath: string; // e.g. /api/public/portal/[token] or /api/portal/session
}

export interface PortalSectionSummary {
  id: 'gallery' | 'invoices';
  badgeCount?: number;
  hasContent: boolean;
  labelKey: string;
}

export interface PortalExtensionProvider {
  id: 'gallery' | 'invoices';
  getSummary: (ctx: PortalSectionContext, tx: DbClient) => Promise<PortalSectionSummary | null>;
}
```

- **E10 (Galleries & video proofing)** registers `gallery` returning published, non-expired gallery counts and embeds its read/proofing client view under `/portal/.../gallery` without touching `portal_links`, `portal_sessions`, or middleware.
- **E12 (Lexware Office sealed invoices, ADR-0007)** registers `invoices` returning finalized sealed invoice summaries (read-only PDF/A-3 + ZUGFeRD downloads with SHA-256 seal checks via the same `assetBasePath` pattern).

---

### 7. Self-Service Marketing Unsubscribe (`/u/[token]`, `D6(a)`)

- **Two-step prefetch-safe flow:**
  - `GET /u/[token]` (and `/{locale}/u/[token]`): Cookieless, `noindex, nofollow, noarchive`, `Cache-Control: no-store`. Verifies `sha256(token)` against `unsubscribe_tokens.token_hash` and displays a confirmation screen showing studio name and localized explanation — **does NOT mutate consent on GET** so corporate email link-scanners/prefetchers cannot silently unsubscribe clients.
  - `POST` confirmation (server action `confirmUnsubscribeAction` in `PUBLIC_AUTH_ACTIONS`, **or** RFC 8058 one-click `POST /api/public/unsubscribe/[token]` accepting `List-Unsubscribe=One-Click`): Idempotently checks latest `consent_records` row (`purpose = 'marketing'`); if not already `'withdrawn'`, appends a new row (`status: 'withdrawn'`, `method: 'unsubscribe_link'`, `recorded_by_actor_type: 'token'`, `effective_on: todayUtc`), updates `unsubscribe_tokens.last_used_at`, and records `consent.withdrawn` audit + timeline events.
- **E8 Integration:** `src/server/email/automation-outbox.ts` resolves (or lazily mints) the contact's `unsubscribe_tokens` row on `category === 'marketing'` sends, adds `List-Unsubscribe: <https://.../api/public/unsubscribe/[token]>` and `List-Unsubscribe-Post: List-Unsubscribe=One-Click` headers (RFC 8058), and updates `MARKETING_OPTOUT_FOOTER` to include the self-service unsubscribe link alongside the reply-to fallback.

---

### 8. Delegated Outbox Processor & Worker Safety

- Follow E8's delegation pattern (`src/server/email/automation-outbox.ts`): add `src/server/email/portal-outbox.ts` wired into `src/server/email/outbox-processor.ts` for `portal_invite`, `portal_magic_link`, `portal_message_client`, and `portal_message_owner` (keeping `outbox-processor.ts` diff ~20 lines).
- Plain-text primary + restricted tracking-free HTML via shared `wrapEmailHtml()` (`src/lib/email/template-renderer.ts`), RFC 3834 headers, zero raw message body or plaintext tokens in logs/outbox rows.
- Zero transitive `next/headers` imports so `pnpm retention:build` bundles `dist/retention/worker.mjs` cleanly.
- Add `portal.url` to `ALLOWLISTED_MERGE_TOKENS` (`src/lib/contracts/merge-tokens.ts`).

---

### 9. GDPR Compliance: Zero-Exemption DSAR, Erasure, Retention, Audit & Timeline (`D8(a)`)

- **DSAR Export (`portalExportProvider`):** `coveredTables: ['portal_links', 'portal_messages', 'portal_magic_link_tokens', 'portal_sessions', 'unsubscribe_tokens']` (zero allowlist exemptions). Category `'client_portal'` in `categories.ts` (bilingual Art. 15(1) disclosures) and German headers in `html.ts`. Exports portal link status/timestamps (no `token_hash`/`token_encrypted`), full `portal_messages` history (with Art. 15(4) third-party notice), and auth/unsubscribe event counts & timestamps (no token hashes, no cookie values).
- **Art. 17 Erasure (`portalErasureProvider`):** Registered **before** `projectsErasureProvider` with zero exemptions across all five tables. Hard-deletes all portal auth/link/unsubscribe rows and `portal_messages` (**no** 10-year § 147 AO hold; active project lifecycle holds are already enforced by `projectsHoldProvider`). `deleteProject()` explicitly purges queued portal `email_outbox` rows.
- **Activity Provider (`portalActivityProvider`):** Registered in `src/server/clients/activity.ts` treating recent `portal_links.last_accessed_at >= since` or client-authored `portal_messages.created_at >= since` as active engagement.
- **Retention Policies (`src/server/retention/policy.ts`):**
  - `expired-portal-auth`: Purges expired/consumed `portal_magic_link_tokens` and expired/revoked `portal_sessions` older than **24 hours** past expiry.
  - `stale-portal-messages`: Purges `portal_messages` on archived projects older than `CLIENT_RETENTION_MONTHS` (36m default) and revoked/expired `portal_links` older than **12 months** after revocation/archival.
- **Audit Allowlist (`src/server/audit/allowlist.ts`) & Timeline (`src/server/timeline/registry.ts`):** IDs, enums, and counts only — zero message text, zero tokens, zero raw emails.
- **Data Inventory (`docs/privacy/data-inventory.md`):** New §15 documenting every new column, purpose, lawful basis, and retention rule.

---

## Alternatives Considered

1. **Full Client Accounts with Passwords:** Rejected — explicitly out of scope for v1.0 (`mvp-scope.md` §E9) and increases credential-stuffing, breach, and support burden.
2. **Storing `token_encrypted` on `proposals` and `contracts` & Redirecting Out of Portal:** Rejected — cannot backfill already-sent historical rows (hashes only) and forces clients to jump across multiple unrelated token URLs with inconsistent branding.
3. **Allowing SVG Studio Logos:** Rejected — SVG permits embedded JavaScript/SMIL/external references; raster-only PNG/JPEG/WebP verified by magic bytes and EXIF-stripped eliminates SVG XSS completely with zero new deps.
4. **Auto-Unsubscribing on `GET /u/[token]`:** Rejected — enterprise email security scanners prefetch links via `GET`, silently unsubscribing consenting clients. Two-step `GET` confirmation + `POST` confirm (plus RFC 8058 `List-Unsubscribe-Post`) prevents false positives.
5. **Creating Empty E10/E12 Tables Now:** Rejected — premature schema speculation risks migrations later when E10/E12 ADRs finalize proofing and Lexware Office data shapes.
6. **6-Year Commercial Hold on `portal_messages`:** Rejected for v1.0 — legally significant agreements live in signed contracts (§ 147 AO hold) and accepted proposals, not informal shoot-planning chat messages.

---

## Consequences

- Clients get one branded, mobile-first, bilingual (`en`/`de`) project hub for proposals, contracts, questionnaires, key dates, and studio messages.
- Studios choose between zero-friction revocable links and short-lived magic-link sessions with instant revocation and rotation.
- E8's deferred self-service marketing unsubscribe (`/u/[token]`) closes with full RFC 8058 & GDPR Art. 7(3) compliance.
- E10 and E12 attach cleanly via `PortalExtensionProvider` without altering portal auth or middleware.
- Zero new npm dependencies are required.

---

## Security & Privacy Impact

- **OWASP ASVS 5.0 L2:**
  - V1 (Encoding): Plain-text React rendering for messages & welcome copy; zero raw HTML; SVG forbidden; sandboxed CSP on logo endpoint.
  - V2 / V6 / V7 (Auth & Session): 256-bit random tokens stored as SHA-256 hashes (AES-256-GCM encrypted only where recoverable links are required, cleared on revoke/send); single-use 15-min magic links; timing-safe anti-enumeration; `HttpOnly; SameSite=Lax; Secure` cookie for magic-link sessions with sliding/absolute expiry and instant server-side revocation; fail-closed atomic rate limits.
  - V5 (File Handling): Raster-only magic-byte validation (`PNG`/`JPEG`/`WebP`), 2 MiB logo cap, pure-TS EXIF/GPS stripping, `O_NOFOLLOW` storage under `branding/`, SHA-256 checksum verification on read.
  - V8 (Authorization): Every portal route/action verifies `portalSession` scoped strictly to `(projectId, clientId)` (IDOR-tested across Project A vs Project B, revoked links, expired sessions, and anonymous callers); all public actions listed in `PUBLIC_AUTH_ACTIONS`.
  - V16 (Logging): Pino logs and audit metadata record UUIDs, enums, and lengths only — zero message text, tokens, email addresses, or unmasked IPs.
- **GDPR / TDDDG / UWG:**
  - Art. 5(1)(c)/(e), Art. 6(1)(b), Art. 7(3) & UWG § 7 (two-step `/u/[token]` + RFC 8058), Art. 15/17/25 (zero-exemption DSAR & erasure, privacy-by-default), TDDDG § 25 (cookieless `/portal/[token]` & `/u/[token]`; strictly necessary session cookie exempted under § 25(2) Nr. 2 on magic-link auth), `X-Robots-Tag: noindex, nofollow, noarchive`.
