# ADR-0020: Client questionnaires with versioned schemas, cookieless auto-save, shoot timeline sync, and private file uploads

- Status: Accepted (2026-12-13)
- Date: 2026-12-13
- Deciders: Maintainer, Architect
- Related ADRs:
  - ADR-0002: Tech stack (Next.js App Router, PostgreSQL, Drizzle ORM, Tailwind CSS, TypeScript)
  - ADR-0003: Self-hosted single studio architecture
  - ADR-0005: Internationalization (en/de catalogues, ICU message formatting)
  - ADR-0006: Agentic interface (CLI & MCP, session-only vs scoped API keys)
  - ADR-0009: Object storage engine for local development and self-hosting
  - ADR-0010: Client search strategy (zero PII in URLs or logs)
  - ADR-0011: Relationship history timeline as a dedicated, typed event table
  - ADR-0012: Data subject rights: export, erasure, and legal holds
  - ADR-0013: Retention runner and esbuild worker loop
  - ADR-0014: Credential vault (`ENCRYPTION_KEY`) and outbox pattern
  - ADR-0015: Lead capture through public inquiry forms with atomic spam defence
  - ADR-0016: Projects and pipeline management (stages, shoots, run-of-show, stage tasks)
  - ADR-0018: Packages, product catalogue, quotes, and interactive client proposals
  - ADR-0019: Contracts and e-signature (pure-JS PDF, private storage driver, outbox tokens)

---

## Context

Epic E7 ("Questionnaires") delivers structured client intake and shoot-planning forms attached to projects. According to `projects/ownlight/docs/product/mvp-scope.md` (§E7) and `control/ownlight/roadmap.md`, the platform must provide:

1. **Configurable form builder & bilingual templates (`en`/`de`):**
   - Supported field types: short and long text, single and multiple choice, date and time, repeatable groups (for wedding day timelines and family/must-have shot lists), and file uploads with explicit limits (allowed types, max size, max count).
   - Built-in synthetic/default templates matching photography workflows: **Wedding Day Timeline**, **Family Shot List**, and **Portrait Session Preferences**.
2. **Versioned templates & snapshot immutability:**
   - Studio owners iteratively refine questionnaire templates over a season. Editing or archiving a template in studio settings must **never** alter, break, or misalign answers on questionnaires already sent to or completed by clients.
3. **Cookieless revocable client access now + future E9 Client Portal compatibility:**
   - Until Epic E9 (Client Portal) ships, clients complete questionnaires via a zero-friction, cookieless, revocable secret token route (`/{locale}/q/[token]` and `/q/[token]`) adhering to TDDDG §25 (`Set-Cookie` stripped) and search-engine isolation (`X-Robots-Tag: noindex, nofollow, noarchive`).
   - Unlike E6's ephemeral `email_outbox.payload` token lookup—where sent outbox rows are deleted by `processEmailOutboxBatch()` after delivery—questionnaires remain open for days or weeks while clients draft answers and receive reminders. Active tokens must therefore remain recoverable for "Copy Link" and reminder actions via an AES-256-GCM encrypted column on `questionnaires`, without ever storing plaintext tokens in PostgreSQL.
   - Service authorization must cleanly support both `owner`, `questionnaireToken`, and future E9 `portalProjectSession` contexts.
4. **Draft auto-save, resume, and edit-after-submit semantics:**
   - Clients fill out multi-section timelines across sessions and devices. Edits auto-save continuously to PostgreSQL (`in_progress`) with an optimistic revision guard (`draft_revision`) to prevent stale requests from overwriting newer edits.
   - Once submitted (`completed`), the questionnaire freezes an immutable `submitted_answers` snapshot and switches the public view to read-only confirmation so photographers can rely on shoot-day plans without unannounced last-minute mutations. Studio owners can explicitly **Reopen** a questionnaire when client updates are needed.
5. **Project & shoot data integration:**
   - Answers attach directly to the project (`ProjectDetailView` Questionnaires tab) and can be exported cleanly for shoot-day reference (pure-JS `pdf-lib` summary/shot-list PDF, Markdown, and JSON).
   - Repeatable timeline items from completed questionnaires can be previewed and synced atomically into `shoot_timeline_items` (E3 run-of-show, in `shoot.timezone`) via an explicit owner preview-and-apply step rather than silently overwriting photographer-curated schedules.
6. **Transactional email notifications & reminders:**
   - Invitation (`questionnaire_sent`), 24h cooldown reminder (`questionnaire_reminder`), client receipt (`questionnaire_submitted_client`), and owner alert (`questionnaire_submitted_owner`) dispatched asynchronously via `email_outbox` with **zero raw client answers or PII echoed in email bodies** and zero copied PII in outbox rows.
7. **GDPR Art. 9/14/15/17 compliance & private file handling:**
   - Questionnaires routinely collect incidental **special-category data** (GDPR Art. 9: dietary allergies, accessibility/mobility needs, pregnancy/maternity notes, religious ceremony traditions) and **third-party personal data** (family member names, wedding planner/vendor contacts, minors in shot lists).
   - All uploaded files (JPEG, PNG, WebP, PDF—never SVG or HTML) must pass server-side magic-byte inspection, pure-TS EXIF/GPS metadata stripping for images, size/count caps, private storage persistence (shared across `web` and `worker` containers via a persistent Synology Docker volume or S3/MinIO), SHA-256 verification on read, and hard deletion on erasure or project deletion.
   - Full GDPR Art. 15 DSAR export and Art. 17 erasure coverage across all new tables with **zero allowlist exemptions** in `dsar-export-coverage.test.ts` and `erasure-coverage.test.ts`. Unlike signed contracts or accepted proposals (§147 AO / §257 HGB), questionnaires are operational shoot-planning data (Art. 6(1)(b)) and impose no 10-year tax hold beyond active project lifecycle holds (`projectsHoldProvider`).

---

## Decision

### 1. Data Model & Database Schema

We define four relational tables in `src/server/db/schema/questionnaires.ts` and export them from `src/server/db/schema/index.ts`:

```mermaid
erDiagram
    questionnaire_templates ||--o{ questionnaires : "instantiates"
    projects ||--o{ questionnaires : "belongs to"
    clients ||--o{ questionnaires : "addressed to"
    questionnaires ||--|| questionnaire_responses : "autosaves & submits"
    questionnaires ||--o{ questionnaire_files : "attaches"
    questionnaires ||--o{ email_outbox : "notifies & reminds"
```

#### 1.1 `questionnaire_templates`

Represents reusable, bilingual studio questionnaire templates:

- `id`: UUIDv7 PK.
- `name`: `varchar(150)` not null — internal studio name (e.g. `"Wedding Day Timeline"`).
- `slug`: `varchar(100)` unique not null.
- `project_type_key`: `varchar(40)` nullable — optional association (`'wedding'`, `'portrait'`, `'commercial'`, `'event'`, `'video'`, `'general'`) for quick suggestions in the project composer.
- `title_en`: `varchar(200)` not null — client-facing English title.
- `title_de`: `varchar(200)` not null — client-facing German title.
- `description_en`: `text` nullable — intro instructions shown to English clients.
- `description_de`: `text` nullable — intro instructions shown to German clients.
- `schema_json`: `jsonb` not null — Zod-validated `QuestionnaireFormSchema` (§2.1) containing ordered sections and typed fields (`short_text`, `long_text`, `single_choice`, `multi_choice`, `date`, `time`, `repeatable_group`, `file_upload`).
- `version`: `integer` not null default `1` — monotonically incremented whenever `schema_json` or bilingual titles/descriptions change.
- `is_system`: `boolean` not null default `false` — identifies seeded starter templates (editable/duplicatable, protected from destructive seed collisions).
- `is_active`: `boolean` not null default `true` — soft-deactivation preserves lineage.
- `created_at`, `updated_at`: `timestamptz` not null default `now()`.

_Indexes:_ `questionnaire_templates_slug_idx` on `(slug)`, `questionnaire_templates_project_type_key_idx` on `(project_type_key)`.

#### 1.2 `questionnaires`

Represents a concrete questionnaire assigned to a project:

- `id`: UUIDv7 PK.
- `project_id`: UUID FK → `projects.id` not null (`onDelete: 'cascade'`).
- `client_id`: UUID FK → `clients.id` not null (`onDelete: 'restrict'`).
- `template_id`: UUID FK → `questionnaire_templates.id` nullable (`onDelete: 'set null'`).
- `template_version`: `integer` nullable — version number captured at instantiation.
- `title`: `varchar(200)` not null — project-specific title (e.g. `"Emma & Liam Wedding — Day-Of Timeline"`).
- `description`: `text` nullable — project-specific client intro copy.
- `locale`: `varchar(10)` not null default `'en'` (`'en'` or `'de'`).
- `status`: `varchar(24)` not null default `'draft'` — enum: `'draft'`, `'sent'`, `'in_progress'`, `'completed'`, `'expired'`, `'archived'`.
- `schema_snapshot`: `jsonb` not null — frozen copy of the resolved `QuestionnaireFormSchema` (`version` + `fields` / `sections` / limits). Editable while `status === 'draft'`; immutable once `status` leaves `'draft'` (preserving schema stability for in-progress and completed client answers).
- `schema_sha256`: `varchar(64)` not null — SHA-256 digest of canonical serialized `schema_snapshot`.
- `due_at`: `timestamptz` nullable — optional requested completion date.
- `valid_until`: `timestamptz` nullable — optional token expiry timestamp.
- `token_hash`: `varchar(64)` not null unique — SHA-256 hash of 256-bit revocable URL token.
- `token_encrypted`: `text` nullable — AES-256-GCM encrypted raw token (`purpose: 'ownlight:questionnaire-token:v1'`), cleared to `NULL` on revocation (`token_revoked_at`) or archival so studio owners can copy active links and dispatch reminders even after `email_outbox` rows are deleted post-send.
- `token_revoked_at`: `timestamptz` nullable.
- `sent_at`: `timestamptz` nullable.
- `reminded_at`: `timestamptz` nullable.
- `reminder_count`: `integer` not null default `0`.
- `started_at`: `timestamptz` nullable — timestamp of first client auto-save.
- `submitted_at`: `timestamptz` nullable — timestamp of latest client submission.
- `reopened_at`: `timestamptz` nullable — timestamp if studio owner reopened after submission.
- `timeline_synced_at`: `timestamptz` nullable — timestamp of latest explicit run-of-show sync to `shoot_timeline_items`.
- `internal_notes`: `text` nullable — private photographer notes (strictly excluded from public routes and client DSAR tables).
- `created_at`, `updated_at`: `timestamptz` not null default `now()`.

_Checks & Indexes:_

- `questionnaires_status_check`: `status IN ('draft', 'sent', 'in_progress', 'completed', 'expired', 'archived')`.
- `questionnaires_locale_check`: `locale IN ('en', 'de')`.
- Indexes on `(project_id)`, `(client_id)`, `(token_hash)`, `(status)`.

#### 1.3 `questionnaire_responses`

Stores current draft answers (for auto-save/resume) and the frozen submitted answer snapshot (1:1 with `questionnaires`):

- `id`: UUIDv7 PK.
- `questionnaire_id`: UUID FK → `questionnaires.id` not null unique (`onDelete: 'cascade'`).
- `draft_answers`: `jsonb` not null default `'{}'::jsonb` — keyed by `fieldId` (validated strictly against `schema_snapshot`).
- `draft_revision`: `integer` not null default `0` — monotonically incremented on every draft save for optimistic concurrency control (`expectedRevision`).
- `draft_saved_at`: `timestamptz` nullable.
- `submitted_answers`: `jsonb` nullable — immutable deep snapshot captured at client submission; preserved for comparison if the owner later reopens for edits until the new submission supersedes it.
- `submission_count`: `integer` not null default `0`.
- `submitter_ip_anonymized`: `varchar(64)` nullable — IPv4 `/24` or IPv6 `/48` mask recorded on final submission.
- `submitter_user_agent`: `varchar(255)` nullable — truncated browser User-Agent on final submission.
- `created_at`, `updated_at`: `timestamptz` not null default `now()`.

_Index:_ `questionnaire_responses_questionnaire_id_idx` unique on `(questionnaire_id)`.

#### 1.4 `questionnaire_files`

Tracks uploaded attachments tied to `file_upload` fields (stored in private object/filesystem storage, never inside PostgreSQL `bytea` and never under `public/`):

- `id`: UUIDv7 PK.
- `questionnaire_id`: UUID FK → `questionnaires.id` not null (`onDelete: 'cascade'`).
- `client_id`: UUID FK → `clients.id` not null (`onDelete: 'cascade'`) — explicit subject linkage for direct DSAR/erasure indexing.
- `field_id`: `varchar(64)` not null — target `file_upload` field ID inside `schema_snapshot`.
- `original_filename`: `varchar(255)` not null — sanitized display filename (path characters stripped).
- `mime_type`: `varchar(64)` not null — verified via server-side magic-byte inspection (`image/jpeg`, `image/png`, `image/webp`, `application/pdf`).
- `byte_size`: `integer` not null — size after metadata stripping (max 10 MiB per file).
- `sha256`: `varchar(64)` not null — SHA-256 digest verified on every read.
- `storage_key`: `varchar(255)` not null unique — canonical private key `questionnaires/[year]/[questionnaireId]/[fileId].[ext]`.
- `exif_stripped`: `boolean` not null default `false` — `true` when image metadata segments were stripped on ingest.
- `created_at`: `timestamptz` not null default `now()`.

_Indexes:_ `questionnaire_files_questionnaire_id_idx` on `(questionnaire_id, field_id)`, `questionnaire_files_client_id_idx` on `(client_id)`.

---

### 2. Form Schema, Field Types & Versioning Engine

#### 2.1 Strongly Typed Field Catalogue

`src/lib/questionnaires/schema.ts` defines the isomorphic Zod schema (`questionnaireFormSchema`) for both template authoring and client rendering:

| Field `type`       | Config Options & Constraints                                                                                                                                                             | Answer Value Shape                                   | Purpose                                                                 |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- | ----------------------------------------------------------------------- |
| `section`          | `title_en`, `title_de`, `description_en?`, `description_de?`                                                                                                                             | _(layout only, no answer)_                           | Accessible `<fieldset>` / heading grouping                              |
| `short_text`       | `maxLength` (default 200, max 500), `placeholder_*`                                                                                                                                      | `string`                                             | Names, songs, brief preferences                                         |
| `long_text`        | `maxLength` (default 2000, max 5000), `placeholder_*`                                                                                                                                    | `string`                                             | Logistics notes, must-know details                                      |
| `single_choice`    | `options[]` (`value`, `label_en`, `label_de`), `allowOther?`                                                                                                                             | `{ selected: string; otherText?: string }`           | Ceremony style, lighting preference                                     |
| `multi_choice`     | `options[]`, `minSelections?`, `maxSelections?`, `allowOther?`                                                                                                                           | `{ selected: string[]; otherText?: string }`         | Getting-ready coverage, deliverables focus                              |
| `date`             | `minDate?`, `maxDate?`                                                                                                                                                                   | `string` (`YYYY-MM-DD`)                              | Rehearsal date, pre-shoot date                                          |
| `time`             | `stepMinutes?`                                                                                                                                                                           | `string` (`HH:MM`)                                   | Hair & makeup start, sunset portrait slot                               |
| `repeatable_group` | `presetKind` (`'timeline'` \| `'shot_list'` \| `'custom'`), `subFields[]` (flat scalar sub-fields: `short_text`/`long_text`/`time`/`single_choice`), `minItems` (0–5), `maxItems` (1–50) | `Array<Record<string, string>>`                      | Wedding timeline schedule rows, family shot list rows, vendor directory |
| `file_upload`      | `allowedMimeTypes` (subset of JPEG/PNG/WebP/PDF), `maxFiles` (1–10), `maxFileSizeMb` (1–10)                                                                                              | `string[]` (verified `questionnaire_files.id` UUIDs) | Venue floorplans, seating charts, moodboards                            |

#### 2.2 Dynamic Answer Validation & Prototype-Pollution Safety

- `src/server/questionnaires/validation.ts` dynamically constructs a strict runtime validator from `questionnaires.schema_snapshot`:
  - Rejects unknown `fieldId` keys and rejects `__proto__`, `constructor`, `prototype` keys at every nesting depth (using `Map` / `Object.entries` rather than dynamic object indexing, satisfying CodeQL and `eslint-plugin-security`).
  - **Draft mode (`saveDraft`):** validates data types, string length caps, option values, array caps (`maxItems`), and referenced `fileId` ownership on provided fields without failing on unfinished `required` fields.
  - **Submit mode (`submit`):** additionally enforces every `required: true` field (including `minItems >= 1` for required repeatable groups and file presence for required uploads).

#### 2.3 Versioning & Snapshot Immutability

1. Modifying `questionnaire_templates` increments `template.version` and leaves all existing `questionnaires` untouched.
2. Instantiating a questionnaire freezes the localized template definition into `questionnaires.schema_snapshot` and computes `schema_sha256`.
3. Once a questionnaire transitions out of `'draft'` (`sent`, `in_progress`, `completed`, `expired`, `archived`), `schema_snapshot` is strictly immutable.

---

### 3. Client Completion Access Model & E9 Client Portal Readiness

#### 3.1 Cookieless Revocable Token Route (`/q/[token]`)

- `src/middleware.ts` adds `'q'` to `PUBLIC_PATH_SEGMENTS` and implements `isPublicQuestionnaireRoute(pathname)` matching `/q/**` and `/{locale}/q/**`:
  - Strips all `Set-Cookie` headers (`response.headers.delete('set-cookie')`) to remain strictly cookieless (TDDDG §25 / GDPR Art. 5).
  - Applies `X-Robots-Tag: noindex, nofollow, noarchive` and `Cache-Control: no-store, max-age=0`.
  - Applies standard strict CSP (`script-src 'self' 'nonce-...' 'strict-dynamic'`, `frame-ancestors 'none'`, `X-Frame-Options: DENY`).
- Token generation uses `crypto.randomBytes(32).toString('base64url')` (256-bit entropy).
- Database stores `token_hash = sha256(token)` (unique index) and `token_encrypted` (AES-256-GCM via `encryptSecret` with `ENCRYPTION_KEY` primary and `sha256(AUTH_SECRET)` fallback, matching `src/server/contracts/token.ts`).
- `consumeQuestionnaireRateLimit` (`src/server/auth/rate-limiter.ts`) enforces fail-closed atomic IP throttling:
  - Page views, draft auto-saves, and final submissions: **30 requests / minute** per anonymized IP (`questionnaire:${anonymizeIp(ip)}`).
  - File uploads: **10 uploads / minute** per anonymized IP (`questionnaire_upload:${anonymizeIp(ip)}`) plus **50 MiB** max aggregate storage per questionnaire.

#### 3.2 Future E9 Client Portal Integration

- `src/server/questionnaires/service-auth.ts` mirrors `src/server/contracts/service-auth.ts`:
  - Accepts `owner` (`resolveRepoAuth`), `tokenSession` (verified `token_hash`, non-revoked, non-expired), or a future `portalSession` scoped to `project_id`.
  - `PublicQuestionnaireForm` accepts an injectable submit/autosave/upload endpoint or token prop so E9's `/portal/[token]` hub can embed questionnaires inline without duplicating form validation or storage logic.

---

### 4. Auto-Save, Resume & Edit-After-Submit Semantics

```mermaid
stateDiagram-v2
    [*] --> draft: Created by owner
    draft --> sent: Owner sends / generates link
    sent --> in_progress: First client autosave
    in_progress --> completed: Client submits (locks answers)
    sent --> completed: Client completes & submits directly
    completed --> in_progress: Owner clicks "Reopen for Edits"
    sent --> expired: valid_until elapsed
    in_progress --> expired: valid_until elapsed
    draft --> archived: Owner archives
    sent --> archived: Owner archives (revokes token)
    completed --> archived: Owner archives
```

1. **Auto-Save & Resume:**
   - Editing any field triggers a 1,500 ms debounced call to `saveQuestionnaireDraftAction` (plus immediate save on section navigation or manual _"Save Draft"_ click, and `beforeunload` confirmation while dirty).
   - Each call sends `{ token, answers, expectedRevision }`. Inside a transaction, if `current.draft_revision !== expectedRevision`, the server returns `CONFLICT` with the authoritative server revision so a stale tab never silently clobbers newer edits.
   - Re-opening `/q/[token]` on any device immediately hydrates from `questionnaire_responses.draft_answers` and displays the last-saved timestamp.
2. **Submission & Edit-After-Submit:**
   - Clicking _"Submit Questionnaire"_ invokes `submitQuestionnaireAction` inside a `serializable` PostgreSQL transaction: validates all required fields, copies `draft_answers` → `submitted_answers`, increments `submission_count`, transitions `status = 'completed'`, records `submitted_at`, anonymised IP (`/24` / `/48`), and truncated User-Agent, updates `projects.last_activity_at` and `clients.last_activity_at`, marks matching `"Questionnaire"` `project_tasks` complete, emits `questionnaire.submitted` timeline & audit events, and queues outbox notifications.
   - While `status === 'completed'`, `/q/[token]` displays a clean read-only confirmation summary and rejects `saveQuestionnaireDraftAction` / file upload mutations with `ALREADY_COMPLETED`.
   - If the client needs post-submit revisions, the studio owner clicks **"Reopen for Edits"** (`reopenQuestionnaireAction`), transitioning status back to `'in_progress'`, recording `reopened_at`, and emitting `questionnaire.reopened` timeline & audit events while keeping `submitted_answers` intact until the client re-submits.

---

### 5. Project & Shoot Data Integration

1. **Project Detail Workspace Integration (`ProjectDetailView` & `getProjectDetail`):**
   - Adds a `'questionnaires'` tab and `QuestionnairesSection` showing assigned questionnaires, status badges, response counts, active link copy (always available via `token_encrypted` while active), 24h-rate-limited reminder dispatch, token revocation, reopen control, and structured answer export.
2. **Explicit Preview-and-Apply Shoot Timeline Sync (`syncQuestionnaireToShootTimeline`):**
   - Questionnaires containing a `repeatable_group` with `presetKind === 'timeline'` expose a **"Sync to Shoot Timeline"** modal on the completed questionnaire.
   - The service extracts timeline rows (`time` `HH:MM`, `title`, optional `locationName`, optional `notes`), resolves `time` against the selected `shoot.startsAt` calendar date in `shoot.timezone` (using UTC conversion consistent with E3), matches existing `shoot_locations` by normalized name if present, displays a preview diff to the photographer, and inserts into `shoot_timeline_items` (append or replace-all-for-shoot choice) inside a single transaction, setting `questionnaires.timeline_synced_at = now()`.
   - Never overwrites `shoot_timeline_items` automatically on client submission without photographer confirmation.
3. **Structured Shot-List & Answers Export (`src/server/questionnaires/export-answers.ts`):**
   - Generates shoot-day exports in three formats via `/api/questionnaires/[id]/export?format=pdf|md|json` (owner session required, `Cache-Control: no-store`):
     - **PDF (`pdf-lib`):** Pure-JS deterministic printable shot list / day-of timeline formatted identically to E6 PDFs with zero browser dependencies.
     - **Markdown (`.md`)** and **JSON (`.json`)** for offline tablets or import.

---

### 6. Private Storage Driver Generalization, File Upload Security & Synology Parity

#### 6.1 Shared Storage Driver (`src/server/storage/driver.ts`)

- Extract the dual storage driver currently living in `src/server/contracts/storage-driver.ts` (local FS with `O_NOFOLLOW` symlink defense + AWS SigV4 S3/MinIO driver over `fetch`) into `src/server/storage/driver.ts` parameterized by allowed domain prefix (`'contracts/'` or `'questionnaires/'`), keeping `src/server/contracts/storage-driver.ts` as a thin backwards-compatible facade.
- Update `compose.synology.yml` to mount a persistent shared named volume `storage_data:/app/.storage` across **both** `web` and `worker` services (with `STORAGE_LOCAL_DIR: /app/.storage`), resolving both container-restart data loss and cross-container erasure/retention cleanup when `STORAGE_DRIVER` defaults to local filesystem.

#### 6.2 Upload Validation & Pure-TS EXIF/GPS Stripping

- Allowed upload MIME types (enforced by server-side magic-byte inspection, never trusting client `Content-Type` or extension):
  - `image/jpeg` (`FF D8 FF`) → `.jpg`
  - `image/png` (`89 50 4E 47 0D 0A 1A 0A`) → `.png`
  - `image/webp` (`RIFF` ... `WEBP`) → `.webp`
  - `application/pdf` (`%PDF-`) → `.pdf`
  - Explicitly rejects SVG, HTML, XML, ZIP, and executables.
- **Pure-TS EXIF/GPS Metadata Stripping (`src/server/questionnaires/exif-strip.ts`):**
  - Strips JPEG `APP1` (EXIF/XMP), `APP2`–`APP13`, and `COM` comment markers (preserving SOF/DHT/DQT/SOS image data and JFIF `APP0` / orientation safely, or stripping GPS IFDs cleanly with zero native C++ `libvips`/`sharp` container bloat).
  - Strips PNG `eXIf`, `tEXt`, `zTXt`, `iTXt`, and `pHYs`-safe non-critical metadata chunks (`eXIf`, `tEXt`, `zTXt`, `iTXt`).
  - Strips WebP `EXIF` and `XMP ` RIFF chunks (updating VP8X flags and RIFF size header accordingly).
  - Validates PDF starts with `%PDF-` and rejects payloads exceeding `maxFileSizeBytes` (default 10 MiB, hard cap 10 MiB).
- **Safe Download Streaming:**
  - `/api/public/q/[token]/files/[fileId]` (rate-limited, token-verified) and `/api/questionnaires/[id]/files/[fileId]` (owner session-verified, Bearer API keys rejected) verify `sha256` against `questionnaire_files.sha256` before streaming, and always send:
    - `Content-Disposition: attachment; filename="..."` (sanitized ASCII fallback + RFC 5987 safe header, neutralizing active content rendering)
    - `X-Content-Type-Options: nosniff`
    - `Cache-Control: no-store, max-age=0`
    - `X-Robots-Tag: noindex, nofollow`

---

### 7. Transactional Email Outbox Notifications

Extend `src/server/db/schema/email-outbox.ts`:

- Widen `kind` from `varchar(32)` to `varchar(48)` (since `'questionnaire_submitted_client'` is 30 chars) and extend `EMAIL_OUTBOX_KINDS` + `email_outbox_kind_check`:
  - `questionnaire_sent`
  - `questionnaire_reminder`
  - `questionnaire_submitted_client`
  - `questionnaire_submitted_owner`
- Add `questionnaire_id`: UUID FK → `questionnaires.id` nullable (`onDelete: 'cascade'`) + `email_outbox_questionnaire_id_idx`.
- **Zero Answer PII in Email Payloads or Bodies:**
  - Outbox rows store zero copied PII (`recipient: null`, `payload: null`; token resolved from `questionnaires.token_encrypted` inside `processEmailOutboxBatch()` if non-revoked).
  - Email bodies (`questionnaire_submitted_client`, `questionnaire_submitted_owner`) confirm only questionnaire title, project title, submission timestamp, and deep link (`/q/[token]` or `/projects/[projectId]/questionnaires/[questionnaireId]`) — never echoing questionnaire answers or uploaded filenames over email.
  - All emails carry RFC 3834 headers (`Auto-Submitted: auto-generated`, `Precedence: bulk`, `X-Auto-Response-Suppress: All`).

---

### 8. GDPR Privacy, DSAR Export, Erasure & Retention

#### 8.1 Special-Category (Art. 9) & Third-Party (Art. 14 / Art. 15(4)) Safeguards

1. **Client-side Discretion Notice:** `PublicQuestionnaireForm` renders a prominent, localized (`en`/`de`) notice advising the client to share only shoot-relevant logistics and avoid entering unnecessary medical, health, religious, or third-party personal data unless strictly required for the event.
2. **Owner Art. 15(4) Notice:** `QuestionnaireResponseViewer` and the DSAR export dialog reiterate that shot lists and timelines may reference third parties (relatives, vendors, minors) requiring redaction before external sharing.
3. **Zero PII in Logs, Audit Metadata, and Timeline Events:**
   - Timeline events (`questionnaire.sent`, `questionnaire.submitted`, `questionnaire.reopened`) store only `['questionnaire_id', 'questionnaire_title_key']` or `['questionnaire_id']` (resolving title at read time if displayed).
   - Audit actions (`questionnaire_template.*`, `questionnaire.*`) allowlist only UUIDs, status strings, file count/byte totals, and boolean flags — never answers, client names, or filenames.

#### 8.2 DSAR Export (`questionnairesExportProvider`)

- Registered in `src/server/privacy/export/registry.ts` with `coveredTables: ['questionnaires', 'questionnaire_responses', 'questionnaire_files']` (zero exemptions).
- Category `'questionnaires'` registered in `src/server/privacy/export/categories.ts` with bilingual Art. 15(1) disclosures (purpose, Art. 6(1)(b) lawful basis, retention, recipients, source).
- German column headers added to `GERMAN_COLUMN_HEADERS` in `src/server/privacy/export/html.ts`.
- Exports questionnaire metadata, resolved question labels + client answers (both draft & submitted), and uploaded file metadata (`original_filename`, `mime_type`, `byte_size`, `sha256`), strictly omitting `token_hash`, `token_encrypted`, `internal_notes`, and `storage_key`.

#### 8.3 GDPR Art. 17 Erasure & Retention (`questionnairesErasureProvider`, `stale-questionnaires`)

- Registered in `src/server/privacy/erasure/registry.ts` **before** `projectsErasureProvider` with `coveredTables: ['questionnaires', 'questionnaire_responses', 'questionnaire_files']` (zero exemptions).
- **No 10-year commercial hold:** Unlike signed contracts or accepted commercial proposals, questionnaires are operational shoot-planning documents (Art. 6(1)(b)) and are not §147 AO / §257 HGB accounting vouchers. Active projects already enforce `active_project` / `upcoming_shoot` holds via `projectsHoldProvider`. Once a project is completed/archived, client erasure deletes all questionnaire rows and deletes every stored file from private storage via `createQuestionnaireErasureStorageDeleter()` (implemented in `storage-driver.ts` with zero `next/headers` dependency so `dist/retention/worker.mjs` bundles cleanly).
- `deleteProject()` in `src/server/projects/service.ts` also cleans up private storage objects before deleting the project row.
- **Activity Provider:** `questionnairesActivityProvider` registered in `src/server/clients/activity.ts` treats recent client saves/submissions (`draft_saved_at >= since` or `submitted_at >= since`) as active client engagement.
- **Retention Policy (`stale-questionnaires`):** Registered in `src/server/retention/policy.ts` to hard-delete unsubmitted (`draft`, `sent`, `in_progress`, `expired`) questionnaires and their uploaded files older than 12 months when the parent project is not in an active/booked stage (`inquiry` or `archived`), and `inactive-clients` cascades erasure for archived projects after `CLIENT_RETENTION_MONTHS` (36 months default).

---

## Alternatives Considered

1. **Fully Normalized Relational Tables for Every Field and Option:**
   - _Rejected:_ Adds 4+ extra join tables (`questionnaire_fields`, `questionnaire_field_options`, `questionnaire_answers`, `repeatable_rows`) and complicates template versioning and atomic `schema_snapshot` freezing. Typed Zod-validated `jsonb` schemas + answer objects match `inquiry_forms` (ADR-0015) and `proposals.accepted_options_snapshot` (ADR-0018).
2. **Adding `sharp` (`libvips`) for EXIF Stripping in E7:**
   - _Rejected for E7:_ Introduces heavy native C++ Alpine build dependencies before E10 (Galleries) introduces full image derivative pipelines. Pure-TypeScript JPEG/PNG/WebP metadata segment stripping handles small moodboard/reference uploads deterministically with zero image bloat or native supply-chain risk.
3. **Reading Active Token Back from `email_outbox.payload` (E6 Pattern):**
   - _Rejected:_ `processEmailOutboxBatch()` deletes `email_outbox` rows immediately upon SMTP send, which breaks "Copy Link" and reminder dispatch for multi-day questionnaires. Storing `token_encrypted` on `questionnaires` (cleared on revocation) keeps links recoverable while storing zero plaintext tokens in PostgreSQL.
4. **Silent Automatic Overwrite of `shoot_timeline_items` on Client Submit:**
   - _Rejected:_ Risks clobbering photographer travel buffers, prep schedules, or multi-shoot edits. Explicit preview-and-apply sync gives photographers full operational control.

---

## Consequences

- Photographers gain reusable bilingual questionnaire templates (Wedding Day Timeline, Family Shot List, Portrait Session Preferences) and project-level customization.
- Clients get a frictionless, cookieless, mobile-friendly form experience with automatic cloud draft saving, repeatable shot/timeline builders, and safe file uploads.
- Shoot-day timelines flow cleanly from client answers into `shoot_timeline_items` and printable pure-JS PDF shot lists.
- Synology NAS deployments gain shared persistent storage across `web` and `worker` containers (`storage_data:/app/.storage`).
- Every table and uploaded artifact is covered by automated GDPR Art. 15 DSAR export, Art. 17 hard deletion, and retention sweeps with zero coverage exemptions.

---

## Security & Privacy Impact

- **OWASP ASVS 5.0 L2:**
  - V1 (Output Encoding): React text rendering + HTML entity escaping in DSAR exports; `Content-Disposition: attachment` and `X-Content-Type-Options: nosniff` prevent active script execution from uploaded files.
  - V2 (Validation & Business Logic): Strict Zod `.strict()` runtime schema constructed from `schema_snapshot`; optimistic `draft_revision` prevents stale autosave overwrites; 256-bit revocable tokens hashed with SHA-256; fail-closed atomic IP rate limiting (30/min general, 10/min uploads).
  - V5 (File Handling): Server-side magic-byte verification (JPEG/PNG/WebP/PDF only, SVG/HTML forbidden), per-file and aggregate size limits, pure-TS EXIF/GPS stripping, canonical root-contained storage keys, SHA-256 read verification.
  - V8 (Authorization): Owner actions strictly enforce `requireOwner()` / `requireOwnerSession()`; public routes enforce verified non-revoked token lookup; `internal_notes` masked on public queries.
  - V16 (Logging): Zero client answers, filenames, raw tokens, or PII in Pino logs, audit metadata, or timeline event payloads; IP masked to `/24` or `/48`.
- **GDPR / TDDDG:**
  - Art. 5(1)(c)/(e), Art. 6(1)(b), Art. 9/14/15(4) discretion notices, Art. 15/17/20 registries with zero exemptions, TDDDG §25 cookieless public `/q/[token]` routes, `X-Robots-Tag: noindex, nofollow, noarchive`.
