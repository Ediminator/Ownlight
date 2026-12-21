# ADR-0021: Email templates, studio SMTP delivery, and workflow automations with cycle guards, timezone scheduling, and GDPR consent gating

- Status: Accepted (Human decisions A1–A8 approved on 2026-12-21; committed into product docs by TASK-0096)
- Date: 2026-12-21
- Deciders: Maintainer, Architect
- Related ADRs:
  - ADR-0002: Tech stack (Next.js App Router, PostgreSQL, Drizzle ORM, Tailwind CSS, TypeScript)
  - ADR-0003: Self-hosted single studio architecture
  - ADR-0005: Internationalization (en/de catalogues, ICU message formatting)
  - ADR-0010: Client search strategy (in-memory filtering, zero PII in URLs or logs)
  - ADR-0011: Relationship history timeline as a dedicated, typed event table
  - ADR-0012: Data subject rights: export, erasure, and legal holds
  - ADR-0013: Retention runner and esbuild worker loop
  - ADR-0014: Google OAuth 2.0 integration and encrypted credential vault (`ENCRYPTION_KEY`)
  - ADR-0015: Lead capture through public inquiry forms (plain-text email, `email_outbox`, RFC 3834)
  - ADR-0016: Projects and pipeline management (stages, shoots, `shoots.timezone`, `project_tasks`)
  - ADR-0017: Studio calendar and booking scheduler (plain-text appointment emails)
  - ADR-0018: Packages, quotes, and proposals (transactional email outbox)
  - ADR-0019: Contracts and e-signature (merge-token allowlist, `syncProjectOnContractSigned`, `contracts`)
  - ADR-0020: Client questionnaires (submission events, `resolveShootLocalTimeToUtc`)

---

## Context

Epic E8 ("Email templates & workflow automations") delivers reusable bilingual email templates, studio-owned SMTP configuration, and event-/date-driven workflow automations per `projects/ownlight/docs/product/mvp-scope.md` (§E8) and `control/ownlight/roadmap.md`:

1. **Reusable bilingual email templates (`en`/`de`) with merge fields:**
   - Templates for client communication (booking confirmations, shoot reminders, questionnaire follow-ups, delivery updates, post-shoot thank-you notes, optional marketing check-ins).
   - Safe, allowlisted merge-field interpolation reusing and extending `src/lib/contracts/merge-tokens.ts` without HTML-entity corruption in plain-text/subject output or XSS/CRLF header injection in HTML/SMTP output.
   - **Tracking-free by design:** Zero open-tracking pixels, zero click-redirect URL rewriting, zero remote images/fonts/stylesheets, and RFC 3834 auto-submitted headers (`Auto-Submitted: auto-generated`, `Precedence: bulk`, `X-Auto-Response-Suppress: All`).
   - Plain-text primary with optional sanitized, tracking-free semantic HTML alternative—authored in a restricted structured plain-text/Markdown subset so zero raw HTML or third-party HTML-sanitizer dependencies are required.
2. **Studio-owned SMTP configuration with encrypted credentials & `.env` fallback:**
   - Currently `src/server/auth/email.ts` caches a singleton `globalTransporter` built exclusively from `env.SMTP_*`, ignores `SMTP_SECURE` (even though `compose.synology.yml` sets it), omits Nodemailer socket/connection timeouts, and validates only `to` against CRLF injection.
   - Studio owners need a self-service `/settings/emails` UI (`SettingsNav` + `/settings` card grid) to configure their own SMTP relay (STARTTLS/TLS, credentials encrypted via `src/server/crypto/vault.ts` with `ENCRYPTION_KEY`, write-only password field, SSRF host/port guards, and test-send action), falling back cleanly to `env.SMTP_*` when unconfigured in DB (**A1**).
   - Workflow automations live at the top-level `/automations` route promoted into the main sidebar `NavLinks` between `Calendar` and `Settings` (`src/components/layout/nav-links.tsx`, **A8**).
3. **Workflow automations with event and date triggers:**
   - Triggers: `stage_changed`, `days_before_shoot`, `days_after_shoot`, `document_signed` (fully executed contract `status === 'signed'`), and `questionnaire_completed`.
   - Date-based triggers calculate wall-clock send times in the **shoot's IANA timezone** (`shoots.timezone`) reusing the pure `Intl.DateTimeFormat` UTC conversion logic currently in `src/server/questionnaires/timeline-sync.ts`.
   - Actions: `send_email`, `create_task` (in `project_tasks`), and `move_stage` (pipeline stage transition).
4. **Safety against loops, duplicate sends, stale runs, and unauthorized marketing:**
   - `move_stage` actions can re-trigger `stage_changed` rules; the engine must prevent infinite loops both at **authoring time** (self-loop rejection + DFS cycle check) and at **runtime** (`chain_depth <= 3`, visited automation ID set).
   - Every trigger event and scheduled shoot occurrence uses an idempotent `dedupe_key` unique index on `automation_runs` so worker restarts, retries, or concurrent ticks never duplicate emails or tasks.
   - Changing a shoot date, deleting a shoot, archiving/deleting a project, or pausing/deleting an automation must reconcile, hold, or cancel pending scheduled runs—and the worker must perform a **just-in-time re-check** right before sending.
   - Preview and **dry-run simulation** must evaluate rules against real or synthetic projects with zero DB mutations and zero SMTP transmissions.
5. **Audit trail, GDPR compliance & data minimization:**
   - `email_outbox` rows are deleted immediately upon successful send (`deleteEmailOutboxItem()` in `src/server/email/outbox-processor.ts`), leaving no delivery history. E8 introduces a **metadata-only** `email_messages` log (no copied email bodies or raw recipient addresses) plus `automation_runs` audit rows.
   - Templates distinguish `category: 'transactional' | 'marketing'`. Marketing emails **fail closed** unless the recipient contact's latest `consent_records` row for `purpose = 'marketing'` has `status = 'granted'` (GDPR Art. 6(1)(a), Art. 7, German UWG § 7 Abs. 2 Nr. 3). Per **A4**, v1.0 enforces the `consent_records` gate and appends a localized reply-to opt-out instruction in marketing email footers, deferring a self-service `/u/[token]` unsubscribe endpoint to E9 Client Portal.
   - Zero-exemption GDPR Art. 15 DSAR export, Art. 17 erasure, and retention coverage across all new tables with `client_id`/`contact_id`.
   - Studio-configured external SMTP relays are documented in `docs/privacy/sub-processors.md`.

---

## Decision

### 1. Data Model & Database Schema

We introduce five tables (one singleton SMTP table in `src/server/db/schema/smtp-settings.ts`, four domain tables in `src/server/db/schema/automations.ts`) and extend `src/server/db/schema/email-outbox.ts`. All tables are exported from `src/server/db/schema/index.ts`.

```mermaid
erDiagram
    email_templates ||--o{ workflow_automations : "referenced by send_email action"
    email_templates ||--o{ email_outbox : "queued via"
    email_templates ||--o{ email_messages : "logged in"
    workflow_automations ||--o{ automation_runs : "schedules & executes"
    automation_runs ||--o| email_outbox : "enqueues"
    automation_runs ||--o| email_messages : "records delivery"
    projects ||--o{ automation_runs : "scoped to"
    shoots ||--o{ automation_runs : "date-triggered by"
    clients ||--o{ automation_runs : "subject of"
    clients ||--o{ email_messages : "recipient client"
    client_contacts ||--o{ email_messages : "recipient contact"
```

#### 1.1 `smtp_settings` (singleton row, `src/server/db/schema/smtp-settings.ts`)

Isolating operator SMTP credentials from `studio_settings` avoids loading encrypted secrets on every `getStudioSettings()` call across the app and keeps them strictly out of studio profile exports.

- `id`: UUIDv7 PK.
- `is_enabled`: `boolean` not null default `false` (when `false`, runtime falls back to `env.SMTP_*`).
- `host`: `varchar(255)` not null.
- `port`: `integer` not null (`CHECK port IN (25, 465, 587, 1025, 2525)` — `1025` permitted only when private/loopback allowed).
- `security_mode`: `varchar(16)` not null default `'starttls'` (`'starttls' | 'tls' | 'none'`; `'none'` rejected in production unless private/loopback host override is explicitly enabled).
- `username`: `varchar(255)` nullable.
- `password_encrypted`: `text` nullable — AES-256-GCM ciphertext via `src/server/crypto/vault.ts` using HKDF purpose `'ownlight:vault:smtp'`. Requires `ENCRYPTION_KEY`; never returned to clients or logged.
- `from_name`: `varchar(150)` nullable (sanitized single-line, CRLF stripped).
- `from_email`: `varchar(255)` not null.
- `reply_to_email`: `varchar(255)` nullable.
- `last_tested_at`: `timestamptz` nullable.
- `last_test_status`: `varchar(16)` nullable (`'success' | 'failure'`).
- `last_test_error`: `varchar(255)` nullable (sanitized error class/summary; zero credentials or recipient PII).
- `updated_by_actor_id`: `varchar(100)` nullable.
- `created_at`, `updated_at`: `timestamptz` not null default `now()`.

_Checks:_ `smtp_settings_security_mode_check`, `smtp_settings_last_test_status_check`, `smtp_settings_port_check`.

#### 1.2 `email_templates` (`src/server/db/schema/automations.ts`)

Reusable bilingual studio email templates (business configuration; zero client PII).

- `id`: UUIDv7 PK.
- `slug`: `varchar(100)` not null unique.
- `name`: `varchar(150)` not null — internal studio label.
- `category`: `varchar(20)` not null default `'transactional'` (`'transactional' | 'marketing'`).
- `description`: `varchar(500)` nullable.
- `subject_en`: `varchar(200)` not null.
- `subject_de`: `varchar(200)` not null.
- `body_en`: `text` not null (max 20,000 chars — structured plain-text / safe Markdown subset).
- `body_de`: `text` not null (max 20,000 chars).
- `include_html_part`: `boolean` not null default `true` (renders tracking-free sanitized HTML alternative alongside mandatory `text/plain`; when `false`, sends plain-text only).
- `version`: `integer` not null default `1` (incremented on content edits so `email_messages.template_version` stays truthful).
- `is_system`: `boolean` not null default `false` (protects seeded starter templates from seed collision).
- `is_active`: `boolean` not null default `true` (soft-archive preserves historical references).
- `created_at`, `updated_at`: `timestamptz` not null default `now()`.

_Checks & Indexes:_ `email_templates_category_check`, index on `(category, is_active)`, unique index on `(slug)`.

#### 1.3 `workflow_automations`

Studio-defined rules mapping one trigger to one or more ordered actions.

- `id`: UUIDv7 PK.
- `name`: `varchar(150)` not null.
- `description`: `varchar(500)` nullable.
- `is_enabled`: `boolean` not null default `false` (**Privacy by Default, GDPR Art. 25:** starter seeds and newly created rules default to paused/disabled until explicitly enabled).
- `trigger_type`: `varchar(32)` not null — enum:
  - `'stage_changed'`
  - `'days_before_shoot'`
  - `'days_after_shoot'`
  - `'document_signed'`
  - `'questionnaire_completed'`
- `trigger_config`: `jsonb` not null — strict Zod-validated discriminated union:
  - `stage_changed`: `{ fromStageId?: string | null; toStageId: string }`
  - `days_before_shoot` / `days_after_shoot`: `{ offsetDays: number (1..365); sendTimeLocal: 'HH:MM' (default '09:00'); primaryShootOnly?: boolean (default true) }`
  - `document_signed`: `{ contractTemplateId?: string | null }` (fires strictly on fully executed `status === 'signed'`)
  - `questionnaire_completed`: `{ questionnaireTemplateId?: string | null }`
- `project_type_filter`: `varchar(40)` nullable — optional filter (`'wedding'`, `'portrait'`, `'commercial'`, `'event'`, `'video'`, `'general'`).
- `actions_json`: `jsonb` not null — ordered array (1..5 actions) validated by strict Zod discriminated union:
  - `{ type: 'send_email'; templateId: string; recipientMode: 'primary_contact' | 'all_contacts' | 'owner' }`
  - `{ type: 'create_task'; title: string (max 255); stageId?: string | null; dueOffsetDays?: number (-365..365) | null }`
  - `{ type: 'move_stage'; targetStageId: string }`
- `is_system`: `boolean` not null default `false`.
- `paused_at`: `timestamptz` nullable.
- `last_triggered_at`: `timestamptz` nullable.
- `created_at`, `updated_at`: `timestamptz` not null default `now()`.

_Checks & Indexes:_ `workflow_automations_trigger_type_check`, index on `(trigger_type, is_enabled)`.

#### 1.4 `automation_runs`

Materialized execution and scheduling log for all triggered and date-scheduled automation runs (covers `client_id` for DSAR/erasure).

- `id`: UUIDv7 PK.
- `automation_id`: UUID FK → `workflow_automations.id` not null (`onDelete: 'cascade'`).
- `automation_name_snapshot`: `varchar(150)` not null (preserves human-readable history).
- `project_id`: UUID FK → `projects.id` not null (`onDelete: 'cascade'`).
- `client_id`: UUID FK → `clients.id` not null (`onDelete: 'cascade'`).
- `shoot_id`: UUID FK → `shoots.id` nullable (`onDelete: 'cascade'`).
- `trigger_type`: `varchar(32)` not null.
- `trigger_entity_id`: `uuid` nullable (e.g. `contractId`, `questionnaireId`, `shootId`, `toStageId`).
- `dedupe_key`: `varchar(200)` not null unique — deterministic idempotency key preventing duplicate scheduling or execution.
- `status`: `varchar(24)` not null — enum: `'scheduled' | 'held' | 'pending' | 'processing' | 'succeeded' | 'skipped' | 'cancelled' | 'failed'`.
- `scheduled_for`: `timestamptz` not null (UTC target timestamp).
- `shoot_starts_at_snapshot`: `timestamptz` nullable (detects shoot reschedules right before send).
- `chain_id`: `uuid` not null (shared across cascaded `move_stage` chain).
- `chain_depth`: `integer` not null default `0` (`CHECK chain_depth >= 0 AND chain_depth <= 3`).
- `visited_automation_ids`: `jsonb` not null default `'[]'::jsonb` (`string[]` for runtime loop detection).
- `actions_result`: `jsonb` not null default `'[]'::jsonb` — non-PII per-action outcomes (`{ index, type, status, reasonCode?, outboxId?, taskId?, emailMessageId? }`).
- `skip_reason`: `varchar(64)` nullable (e.g. `'automation_paused'`, `'missing_marketing_consent'`, `'project_archived'`, `'shoot_rescheduled'`, `'loop_guard'`, `'stale_window'`, `'no_recipient_email'`).
- `error_code`: `varchar(64)` nullable.
- `error_summary`: `varchar(500)` nullable (sanitized via `sanitizeOutboxError`; zero PII/secrets).
- `attempts`: `integer` not null default `0`.
- `executed_at`: `timestamptz` nullable.
- `created_at`, `updated_at`: `timestamptz` not null default `now()`.

_Checks & Indexes:_ `automation_runs_status_check`, `automation_runs_chain_depth_check`, unique index `automation_runs_dedupe_key_idx` on `(dedupe_key)`, index on `(status, scheduled_for)`, index on `(project_id)`, index on `(client_id)`, index on `(automation_id, status)`.

#### 1.5 `email_messages` (metadata-only delivery log)

Records outgoing automation emails after ephemeral `email_outbox` rows are deleted—storing **metadata only** (zero email body, zero plaintext recipient address).

- `id`: UUIDv7 PK.
- `client_id`: UUID FK → `clients.id` not null (`onDelete: 'cascade'`).
- `contact_id`: UUID FK → `client_contacts.id` nullable (`onDelete: 'set null'`).
- `project_id`: UUID FK → `projects.id` nullable (`onDelete: 'set null'`).
- `email_template_id`: UUID FK → `email_templates.id` nullable (`onDelete: 'set null'`).
- `template_version`: `integer` nullable.
- `automation_run_id`: UUID FK → `automation_runs.id` nullable (`onDelete: 'set null'`).
- `recipient_role`: `varchar(24)` not null (`'primary_contact' | 'contact' | 'owner'`).
- `category`: `varchar(20)` not null (`'transactional' | 'marketing'`).
- `locale`: `varchar(10)` not null (`'en' | 'de'`).
- `subject_preview`: `varchar(200)` nullable — template subject label (redacted on `marketing`? Stores sanitized rendered subject **without** free-text notes; max 200 chars; excluded from Pino logs/audit metadata).
- `status`: `varchar(20)` not null (`'queued' | 'sent' | 'suppressed' | 'failed'`).
- `suppression_reason`: `varchar(64)` nullable.
- `error_class`: `varchar(64)` nullable.
- `provider_message_id`: `varchar(255)` nullable.
- `sent_at`: `timestamptz` nullable.
- `created_at`: `timestamptz` not null default `now()`.

_Checks & Indexes:_ `email_messages_category_check`, `email_messages_status_check`, `email_messages_locale_check`, index on `(client_id, created_at)`, index on `(project_id)`, index on `(automation_run_id)`.

#### 1.6 `email_outbox` Extension (`src/server/db/schema/email-outbox.ts`)

- Keep `kind` at `varchar(48)` (already widened in E7 TASK-0080) and add `'automation_email'` to `EMAIL_OUTBOX_KINDS` and `email_outbox_kind_check`.
- Add nullable `automationRunId: uuid('automation_run_id').references(() => automationRuns.id, { onDelete: 'cascade' })` with index `email_outbox_automation_run_id_idx`.
- Add nullable `emailTemplateId: uuid('email_template_id').references(() => emailTemplates.id, { onDelete: 'set null' })` with index `email_outbox_email_template_id_idx`.
- Outbox rows for `'automation_email'` store **zero copied PII**: `recipient: null`, `payload: { actionIndex, recipientMode, contactId? }` (non-PII IDs only). Email address, locale, and merge values are resolved from PostgreSQL at delivery time inside `processEmailOutboxBatch()`.

---

### 2. Strict Merge-Field Allowlist & Dual-Mode Sanitization

We reuse `ALLOWLISTED_MERGE_TOKENS` in `src/lib/contracts/merge-tokens.ts` (34 existing tokens across `client`, `project`, `shoot`, `package`, `studio`, `contract`) and extend it with verified E3/E7 fields only (avoiding speculative fields for unbuilt epics):

- `project.stage` (localized stage display name)
- `questionnaire.title` (latest/triggering questionnaire title, when present)
- `questionnaire.due_date` (localized due date, when present)

**Two strictly separate rendering modes** fix a subtle pitfall in `resolveContractMergeFields()` (which HTML-escapes `&` → `&amp;` and `'` → `&#39;`):

1. **Subject / Plain-Text Mode (`renderEmailTextMerge`):**
   - Strips ASCII control chars (`stripControlChars`).
   - For email `Subject:`, `From` display name, and headers: additionally replaces `/[\r\n\x00]+/g` with `' '`, collapses whitespace, trims, and caps length (`<= 200` chars) to block CRLF / header injection.
   - Does **not** HTML-escape entities so `Emma & Liam` renders cleanly in plain-text clients and subject lines.
   - Rejects or flags unrecognized `{{tokens}}` at save time (`unmappedTokens` warning) and clears unknown tokens safely at send time (never crashes, never evaluates JS/expressions, never accesses prototype properties — uses `Map` and `Object.entries`).
2. **HTML Mode (`renderEmailHtmlMerge`):**
   - Template source syntax is a **restricted structured plain-text / safe Markdown subset** (blank-line paragraphs, single newlines `<br>`, `- ` bullet lists, `**bold**`, `*italic*`, and `[label](https://...)` links).
   - **Zero raw HTML allowed** in template bodies: all literal template text AND every interpolated merge value pass through `escapeHtml()`.
   - Links validate URLs through `new URL()` allowing **only** `http:` and `https:` schemes (rejecting `javascript:`, `data:`, `vbscript:`).
   - Wrapped inside a centralized, tracking-free `wrapEmailHtml()` helper (zero `<img>`, zero `<script>`, zero `<style>` injection, zero external fonts/CDNs, zero tracking pixels, zero click-tracking redirects).
   - Zero new npm dependencies required (no `DOMPurify` or `sanitize-html`).

---

### 3. Studio SMTP Configuration, Encryption, SSRF Guard & Transport Hardening

1. **Resolution precedence (`resolveSmtpConfig`):**
   - If `smtp_settings` row exists and `is_enabled === true` → use DB config (decrypting `password_encrypted` with `ENCRYPTION_KEY` via `vault.ts` purpose `'ownlight:vault:smtp'`; **fail closed** with `VaultConfigurationError` if `ENCRYPTION_KEY` is missing or decryption fails).
   - Otherwise → fall back to `env.SMTP_HOST`, `env.SMTP_PORT`, `env.SMTP_USER`, `env.SMTP_PASSWORD`, `env.SMTP_FROM`, plus newly validated optional `env.SMTP_SECURE` (`'true' | 'false'`, matching `compose.synology.yml`).
2. **SSRF & Port Guard (`src/server/email/smtp-ssrf.ts`):**
   - Validates DB-configured `host` (and resolves DNS literals/records where applicable) before saving and before connecting:
     - **Always blocks:** link-local & cloud metadata (`169.254.0.0/16`, `fe80::/10`), multicast, `0.0.0.0`, control chars/whitespace/URLs containing schemes or paths.
     - **Blocks by default (unless `SMTP_ALLOW_PRIVATE_HOSTS=true` for LAN Mailpit / Synology self-hosted relays):** loopback (`127.0.0.0/8`, `::1`, `localhost`), RFC 1918 private subnets (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`), unique local IPv6 (`fc00::/7`), and internal suffixes (`.local`, `.internal`, `.lan`, `.arpa`).
     - **Port allowlist:** `25`, `465`, `587`, `2525` (plus `1025` when `NODE_ENV !== 'production'` or `SMTP_ALLOW_PRIVATE_HOSTS === 'true'`). Rejects non-SMTP ports (e.g. `5432`, `6379`, `22`, `8025`).
3. **Transport Hardening (`src/server/auth/email.ts`):**
   - Replaces forever-cached `globalTransporter` with a config-fingerprint-keyed cache (automatically rebuilding when DB SMTP config changes or `resetMailTransporter()` is called).
   - Explicit timeouts: `connectionTimeout: 10_000`, `greetingTimeout: 10_000`, `socketTimeout: 15_000`.
   - TLS policy: `'tls'` → `secure: true`; `'starttls'` → `secure: false, requireTLS: isProd`; `'none'` → rejected in production unless `SMTP_ALLOW_PRIVATE_HOSTS === 'true'`. `tls.rejectUnauthorized: isProd`.
   - Extends header injection validation in `sendEmail()` to cover `from`, `replyTo`, `to`, `subject`, and every header key/value (rejecting `\r`, `\n`, `\x00`).
4. **Test-Send Action (`sendTestEmailAction`):**
   - Owner-only, rate-limited (5 test emails / 15 min), sends a fixed tracking-free EN/DE test message using the candidate or saved config, updates `last_tested_at` / `last_test_status` / sanitized `last_test_error`, and emits audit event `smtp_settings.tested`.

---

### 4. Workflow Automation Triggers, Timezone Scheduling & Actions

#### 4.1 Five MVP Triggers & Domain Hook Sites

| Trigger                   | Hook Site (verified)                                                                                                                                                                       | Semantics & Notes                                                                                                                                                                                                  |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `stage_changed`           | `transitionProjectStage()` & `updateProject()` (`src/server/projects/service.ts`), `syncProjectOnContractSigned()` (`src/server/contracts/project-sync.ts`)                                | Fires when `fromStageId !== toStageId`. Matches rules where `trigger_config.toStageId === toStageId` and optional `fromStageId` matches (or is null/any).                                                          |
| `days_before_shoot`       | `createShoot()`, `updateShoot()`, `deleteShoot()` (`src/server/projects/service.ts`), `createProjectOnLeadConversion()` (`src/server/projects/conversion-step.ts`) + worker reconciliation | Materializes a `scheduled` run at `(shoot local date - offsetDays)` at `sendTimeLocal` in **`shoot.timezone`**. Skips creating new past-due runs (only schedules future timestamps or same-day window within 24h). |
| `days_after_shoot`        | Same shoot lifecycle hooks + worker reconciliation                                                                                                                                         | Materializes a `scheduled` run at `(shoot local date + offsetDays)` at `sendTimeLocal` in **`shoot.timezone`**.                                                                                                    |
| `document_signed`         | `src/server/contracts/service.ts` (pre-signed & explicit countersign paths)                                                                                                                | Fires strictly when a contract reaches **fully executed `status === 'signed'`** (not partial `signed_by_client`). Optional `contractTemplateId` filter.                                                            |
| `questionnaire_completed` | `submitQuestionnaireByToken()` (`src/server/questionnaires/public-service.ts`)                                                                                                             | Fires on submission (`status === 'completed'`). Optional `questionnaireTemplateId` filter. Deduplicated per `(automation_id, project_id, questionnaire_id)` so minor reopened edits do not spam clients.           |

#### 4.2 Timezone Handling (`shoot.timezone`)

Extract `formatShootDateInTimezone()` and `resolveShootLocalTimeToUtc()` from `src/server/questionnaires/timeline-sync.ts` into a shared isomorphic/server utility `src/lib/datetime/timezone.ts` (re-exporting from `timeline-sync.ts` for backwards compatibility):

1. Compute the shoot's local calendar date `YYYY-MM-DD` in `shoot.timezone` (e.g. `Europe/Berlin`).
2. Add/subtract `offsetDays` purely in Gregorian calendar arithmetic (avoiding `±86400_000 ms` DST drift across 23-hour/25-hour DST days!).
3. Convert `(targetLocalDate, sendTimeLocal)` to UTC using the DST-aware `Intl.DateTimeFormat` offset resolver in `shoot.timezone`.
4. Store `scheduled_for` (UTC `timestamptz`) and `shoot_starts_at_snapshot` (UTC `timestamptz`) on `automation_runs`.

#### 4.3 Three Actions

1. `send_email`: Resolves recipient(s) (`primary_contact`, `all_contacts`, or `owner`), enforces **marketing consent gate** if `template.category === 'marketing'` (appending a localized reply-to opt-out instruction in the footer per **A4**), inserts `'automation_email'` row in `email_outbox` (`recipient: null`, non-PII `payload`), and records `email_messages` (`status: 'queued'` → updated to `'sent' | 'suppressed' | 'failed'` by `processEmailOutboxBatch()`).
2. `create_task`: Inserts a `project_tasks` row inside the transaction (optional `stageId`, optional `dueDate` computed from `dueOffsetDays` relative to trigger date or shoot date), preventing duplicates via `automation_runs.dedupe_key`.
3. `move_stage`: Moves project stage via `transitionProjectStage()` (or shared internal helper) passing `{ chainId, chainDepth: currentDepth + 1, visitedAutomationIds: [...visited, automationId] }`. Emits normal `project.stage_changed` timeline/audit events.

---

### 5. Loop/Cycle Prevention, Idempotency & Pause/Resume State Machine

#### 5.1 Three-Layer Loop & Cycle Defence

1. **Authoring-Time Static Check:** Reject saving/enabling any rule whose `move_stage.targetStageId` equals its own `stage_changed.toStageId` (self-loop), or introduces a cycle in the directed graph of **enabled** `stage_changed → move_stage` edges (DFS cycle detection).
2. **Runtime Chain Guard:** Every execution carries `(chainId, chainDepth, visitedAutomationIds)`. If `chainDepth > 3` or `visitedAutomationIds.includes(automation.id)`, execution halts immediately with `status = 'skipped'`, `skip_reason = 'loop_guard'`, and emits an `automation.skipped` audit event.
3. **Database Idempotency:** `automation_runs.dedupe_key` has a `UNIQUE` index:
   - Event triggers: `${automationId}:${triggerType}:${projectId}:${entityId}` (e.g., contract ID, questionnaire ID, or `stage:${fromStageId}->${toStageId}:${transitionUuid}` — transition-scoped for manual stage moves so deliberately re-entering a stage later works unless blocked by loop guard).
   - Shoot date triggers: `${automationId}:${triggerType}:${shootId}:${offsetDays}:${shootStartsAtIso}` (so rescheduling a shoot cancels the old snapshot's `scheduled` run and creates one fresh run for the new timestamp without colliding).

#### 5.2 Pause / Resume & Scheduled Run Lifecycle

```mermaid
stateDiagram-v2
    [*] --> scheduled: Shoot created / rescheduled (date trigger)
    [*] --> pending: Event trigger fired
    scheduled --> held: Automation paused
    held --> scheduled: Automation resumed (future window)
    held --> skipped: Automation resumed (>24h stale window)
    scheduled --> cancelled: Shoot deleted/rescheduled, project archived/deleted, or owner cancelled
    scheduled --> pending: scheduled_for <= now() (worker poll)
    pending --> processing: Worker locks row (FOR UPDATE SKIP LOCKED)
    processing --> succeeded: All actions completed (or email queued)
    processing --> skipped: JIT check failed (consent / archived / loop guard / no email)
    processing --> failed: Terminal error after retry cap (MAX_RETRY_ATTEMPTS = 5)
    failed --> pending: Manual owner retry
```

**Just-in-time (JIT) re-check before execution & before SMTP send:**

- Automation still exists and `is_enabled === true` (not paused/deleted).
- Project still exists and its stage category is not `'archived'`.
- For date triggers: shoot still exists and `shoot.startsAt.getTime() === run.shootStartsAtSnapshot.getTime()`.
- For `send_email` with `template.category === 'marketing'`: latest `consent_records` row (ordered by `effective_on DESC, created_at DESC, id DESC`) for the recipient `contact_id` and `purpose = 'marketing'` has `status === 'granted'`.
- Client contact email exists and does not end with `@redacted.local`.

---

### 6. Preview & Dry-Run Simulation Engine

`simulateAutomationRule()` executes strictly **read-only** (`zero` inserts, `zero` updates, `zero` outbox rows, `zero` SMTP calls):

- Accepts a candidate or saved rule config + optional `projectId` (falls back to a synthetic fixture project when none is provided).
- Evaluates trigger match, computes exact `scheduled_for` in `shoot.timezone` and UTC, runs static cycle detection + runtime loop-guard preview, resolves recipients and **marketing consent status** per contact, and renders full EN/DE email `subject`, `text`, and sanitized tracking-free `html` via the exact production merge engine.
- Returns structured diagnostics (`wouldExecute`, `skipReasons[]`, `scheduledForLocal`, `scheduledForUtc`, `cycleDetected`, `actionsPreview[]`, `unmappedTokens[]`) so owners inspect exact output before enabling any rule.

---

### 7. Background Worker & Modular Outbox Integration

- Register `workflow-automations-worker` in `src/server/worker/jobs.ts` (interval: `60_000 ms`):
  1. Reconciles newly eligible `scheduled` date-trigger runs (safety net if a shoot existed before an automation was enabled or was updated externally).
  2. Claims due `scheduled`/`pending` rows (`FOR UPDATE SKIP LOCKED`, bounded batch `20`), executes JIT checks and actions, isolates errors per run (logging IDs + error class only).
- Extend `src/server/email/outbox-processor.ts` with a **delegated module** `src/server/email/automation-outbox.ts` (`processAutomationEmailOutboxItem`) rather than bloating the existing 1,319-line processor file.
- Reuse `calculateNextAttemptDate` / `isTerminalRetry` (`src/server/jobs/backoff.ts`, `MAX_RETRY_ATTEMPTS = 5`) and `sanitizeOutboxError`.
- Must maintain **zero transitive `next/headers` imports** so `scripts/build-retention.mjs` (`esbuild`, `target: 'node24'`) bundles `dist/retention/worker.mjs` cleanly.
- Update `docs/operations/worker.md` to list all five registered jobs (`retention-sweep`, `google-contacts-outbox`, `email-outbox-processor`, `calendar-sync-worker`, `workflow-automations-worker`).

---

### 8. GDPR Compliance, DSAR Export, Erasure, Retention, Audit & Timeline

#### 8.1 Privacy by Design & Lawful Basis

| Surface                | Lawful Basis                            | Minimization & Controls                                                                                                                                                                                |
| ---------------------- | --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `smtp_settings`        | Art. 6(1)(b)/(f) (studio operation)     | Password AES-256-GCM encrypted (`ENCRYPTION_KEY`); excluded from client DSAR exports; never logged                                                                                                     |
| `email_templates`      | Studio business config (non-PII)        | Tracking-free; plain-text alternative; zero raw HTML; system templates contain synthetic examples only                                                                                                 |
| `workflow_automations` | Studio business config (non-PII)        | **Disabled/paused by default** (Art. 25); cycle-checked; preview/dry-run before activation                                                                                                             |
| `automation_runs`      | Art. 6(1)(b) (contract execution)       | Stores IDs, status enums, timestamps, sanitized error codes only; zero rendered bodies or emails                                                                                                       |
| `email_messages`       | Art. 6(1)(b) / Art. 5(2) accountability | **Metadata only** (no rendered body, no plaintext recipient email); `category = 'marketing'` strictly gated by Art. 6(1)(a) / Art. 7 `consent_records` (`purpose = 'marketing'`, `status = 'granted'`) |

#### 8.2 Zero-Exemption DSAR Export, Erasure & Retention

- **Export (`automationsExportProvider`):** Registered in `src/server/privacy/export/registry.ts` with `coveredTables: ['automation_runs', 'email_messages']` (zero exemptions in `EXPORT_COVERAGE_ALLOWLIST`). Category `'emails_automations'` in `src/server/privacy/export/categories.ts` with bilingual Art. 15(1) disclosures and German column headers in `src/server/privacy/export/html.ts`. Exports delivery timestamps, template name/version, category, locale, status, and automation execution history; excludes `smtp_settings`, internal error traces, and `dedupe_key`.
- **Erasure (`automationsErasureProvider`):** Registered in `src/server/privacy/erasure/registry.ts` **before** `projectsErasureProvider` with `coveredTables: ['automation_runs', 'email_messages']` (zero exemptions in `ERASURE_COVERAGE_ALLOWLIST`). Hard-deletes client `automation_runs` (cancelling queued `email_outbox` rows via FK cascade) and `email_messages`. No 10-year tax hold (operational communication metadata, not § 147 AO accounting vouchers).
- **Retention (`src/server/retention/policy.ts`):**
  - `automation-runs-retention`: Purges terminal `automation_runs` (`succeeded`, `skipped`, `cancelled`, `failed`) older than **12 months**.
  - `email-messages-retention`: Purges `email_messages` older than **24 months** (configurable via `EMAIL_LOG_RETENTION_MONTHS`, range 1–36, matching audit retention).
- **Audit Allowlist (`src/server/audit/allowlist.ts`):** Allowlist UUIDs, enums, counts, booleans, and sanitized error classes only for `smtp_settings.updated`, `smtp_settings.cleared`, `smtp_settings.tested`, `email_template.created`, `email_template.updated`, `email_template.archived`, `automation.created`, `automation.updated`, `automation.enabled`, `automation.paused`, `automation.deleted`, `automation.executed`, `automation.skipped`, `automation.failed`, `automation.run_cancelled`, `automation.run_retried`, `email.sent`, `email.suppressed`, `email.failed`.
- **Timeline (`src/server/timeline/registry.ts` & `src/components/clients/client-timeline.tsx`):** Register `email.sent` (`['email_message_id', 'template_id', 'category']`), `automation.executed` (`['automation_id', 'automation_run_id', 'trigger_type']`), and `automation.failed` (`['automation_id', 'automation_run_id', 'trigger_type']`). Zero PII in `data` JSONB. Also render the three pre-existing unregistered-in-UI timeline events (`shoot.scheduled`, `appointment.scheduled`, `appointment.cancelled`) so `ClientTimeline` displays zero blank rows.
- **Sub-processors (`docs/privacy/sub-processors.md`):** Document optional studio-configured External SMTP Relay (opt-in when operator configures external SMTP; Mailpit local in dev; DPA/EU-residency/SCC guidance).
- **Data Inventory (`docs/privacy/data-inventory.md`):** Add §12 documenting every personal-data and secret column in `smtp_settings`, `email_templates`, `workflow_automations`, `automation_runs`, and `email_messages`.

---

## Alternatives Considered

1. **Storing SMTP Credentials inside `studio_settings`:**
   - _Rejected:_ Couples operator secrets to the general singleton fetched across settings, PDFs, DSAR exports, and public-facing metadata builders. A dedicated `smtp_settings` table enforces isolation and least privilege.
2. **Allowing Raw HTML Email Templates with `DOMPurify`/`sanitize-html`:**
   - _Rejected:_ Introduces new npm dependencies, CSS-injection/phishing risk, and accidental tracking pixels/remote fonts. A restricted structured plain-text/Markdown subset converted via an allowlisted renderer guarantees tracking-free HTML with zero new packages and XSS immunity by construction.
3. **Storing Full Rendered Email Bodies in `email_messages`:**
   - _Rejected:_ Multiplies PII footprint across backups, DSAR exports, and retention sweeps (potentially capturing addresses, phone numbers, or sensitive project details). Metadata-only records satisfy auditability while respecting GDPR Art. 5(1)(c).
4. **Polling `shoots` Dynamically Without Materializing `automation_runs`:**
   - _Rejected:_ Makes "upcoming scheduled sends" invisible to the owner, complicates pause/resume cancellation, and risks duplicate sends on worker restart. Materialized `scheduled` rows with a unique `dedupe_key` make schedules inspectable, cancellable, and idempotent.
5. **Reusing `resolveContractMergeFields()` Directly for Email Subjects & Plain Text:**
   - _Rejected:_ `resolveContractMergeFields()` HTML-escapes `&` to `&amp;` and `'` to `&#39;`, corrupting plain-text emails and `Subject:` lines. Dual-mode merge rendering eliminates entity leakage.

---

## Consequences

- Photographers author reusable bilingual email templates once with safe merge fields and tracking-free rendering.
- Studios configure their own SMTP relay directly in the UI with encrypted credentials, SSRF guards, and safe `.env` fallback.
- Routine follow-ups (`stage_changed`, shoot reminders in `shoot.timezone`, `document_signed`, `questionnaire_completed`) run automatically with preview, dry-run simulation, pause/resume, cycle prevention, and full auditability.
- Marketing automations strictly respect GDPR/UWG § 7 opt-in consent.
- `ClientTimeline` gains E8 events and fixes pre-existing blank rows for `shoot.scheduled`, `appointment.scheduled`, and `appointment.cancelled`.

---

## Security & Privacy Impact

- **OWASP ASVS 5.0 L2:**
  - V1 (Encoding & Output): `escapeHtml()` on every literal and merged token in HTML mode; zero raw HTML allowed; `http:`/`https:`-only link URL validation.
  - V2 (Validation & Business Logic): Strict Zod `.strict()` schemas; merge-token allowlist using `Map`/`Object.entries`; static + runtime cycle/loop guards; unique `dedupe_key` idempotency; rate-limited test-send (5 / 15 min).
  - V5 / V13 (Outbound SSRF & External I/O): SMTP host/port SSRF guard blocking metadata (`169.254.0.0/16`, `fe80::/10`), private/loopback subnets (unless explicitly opted in for self-hosted LAN), and non-SMTP ports; explicit Nodemailer timeouts; CRLF injection stripping on `from`, `replyTo`, `to`, `subject`, and headers.
  - V8 (Authorization): Owner-only session guards on all SMTP/template/automation CRUD, preview, dry-run, cancel, and retry actions; zero unauthenticated endpoints (self-service `/u/[token]` unsubscribe deferred to E9 Client Portal per **A4**).
  - V11 (Cryptography): AES-256-GCM + HKDF-SHA256 (`ownlight:vault:smtp`) via `ENCRYPTION_KEY`; zero plaintext passwords stored or returned.
  - V16 (Logging): Pino logs and audit metadata store UUIDs, enums, counts, and sanitized error classes only; zero email addresses, subjects, bodies, or SMTP passwords.
- **GDPR / UWG:**
  - Art. 5(1)(c)/(e), Art. 6(1)(a)/(b), Art. 7 (marketing consent gate), Art. 15/17/20 (zero-exemption export & erasure), Art. 25 (disabled by default, tracking-free), Art. 28 (SMTP sub-processor doc), German UWG § 7 Abs. 2 Nr. 3 (consent required for marketing emails).
