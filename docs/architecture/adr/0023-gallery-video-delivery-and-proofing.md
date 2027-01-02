# ADR-0023: Gallery delivery, video streaming, and client proofing with streaming storage v2, `sharp` derivatives, progressive HTTP Range video, chunked uploads, and durable erasure

- Status: Accepted (maintainer approved `D1(a)`–`D7(a)`, `D8(c)`, `D9(a)`, and `D10(a)` on 2027-01-02)
- Date: 2027-01-02
- Deciders: Maintainer, Architect
- Related ADRs:
  - ADR-0002: Tech stack (Next.js App Router, PostgreSQL, Drizzle ORM, Tailwind CSS, TypeScript)
  - ADR-0003: Self-hosted single studio architecture
  - ADR-0005: Internationalization (en/de catalogues, ICU message formatting)
  - ADR-0009: Object storage engine for local development and self-hosting _(superseded in part by §1 below: zero-dep SigV4 `fetch` driver in `src/server/storage/driver.ts` instead of `@aws-sdk/client-s3`)_
  - ADR-0011: Relationship history timeline as a dedicated, typed event table
  - ADR-0012: Data subject rights: export, erasure, and legal holds
  - ADR-0013: Retention runner and esbuild worker loop
  - ADR-0014: Credential vault (`ENCRYPTION_KEY`) and outbox pattern
  - ADR-0016: Projects and pipeline management (projects, stages, `projectsHoldProvider`)
  - ADR-0020: Client questionnaires (shared private storage driver, pure-TS `exif-strip.ts`)
  - ADR-0021: Email templates, studio SMTP delivery, and workflow automations (`AUTOMATION_TRIGGER_TYPES`, `email_outbox` delegation)
  - ADR-0022: Client portal (`PortalExtensionProvider`, hybrid cookieless/cookie sessions, `src/middleware.ts` guards)

---

## Context

Epic E10 ("Gallery / video delivery & proofing") implements private photo and video delivery plus client proofing per `projects/ownlight/docs/product/mvp-scope.md` (§E10) and `control/ownlight/roadmap.md`:

1. **Runtime, NAS & CI constraints verified at `6326a7b`:**
   - Production Docker image (`Dockerfile`) runs `node:24.2.0-alpine3.21` (musl libc + `libc6-compat`, non-root UID `1001`), installs with `pnpm install --frozen-lockfile --ignore-scripts`, mounts shared `storage_data:/app/.storage` on both `web` and `worker` in `compose.synology.yml` (defaulting to local FS with no `STORAGE_DRIVER` validation in `src/env.ts`), and includes **no** `ffmpeg` or native media toolchain.
   - CI (`.github/workflows/ci.yml`) runs on `ubuntu-latest` with PostgreSQL 16.8 only (no MinIO, no FFmpeg); local Windows development runs tests without Docker (`PGlite`).
   - `package.json` contains no image, video, ZIP, or resumable-upload packages; `@node-rs/argon2: 2.2.2` is already installed. `license-policy.json` permits `Apache-2.0`, `LGPL-3.0-or-later`, `MIT`, `GPL-3.0-or-later`, and `AGPL-3.0-or-later`.
2. **Storage driver & CSP constraints:**
   - `src/server/storage/driver.ts` diverges from proposed `ADR-0009`: it implements zero-dependency AWS SigV4 over `fetch` plus `O_NOFOLLOW` local FS instead of `@aws-sdk/client-s3`. It is currently `Buffer`-only (`20 MiB` cap, `15s` timeout, no `Range`, no streaming, no `headObject`, no multipart upload, no `deletePrefix`, and no `'galleries/'` prefix or video MIME entries).
   - `src/middleware.ts` sets `default-src 'self'; img-src 'self' blob: data:;` with no `media-src` or `connect-src` override — blocking direct cross-origin S3 presigned URLs for `<img>`, `<video>`, and downloads unless proxied same-origin.
3. **Derivative generation & metadata hygiene:**
   - `src/server/questionnaires/exif-strip.ts` strips metadata in pure TS without decoding pixels, so it cannot generate resized WebP thumbnails/web sizes or composite watermarks. Delivery derivatives must strip EXIF/GPS/XMP metadata by default (GDPR Art. 25).
4. **Client sharing, E9 portal integration & TDDDG §25:**
   - E9 already provides `PortalExtensionProvider` (`id: 'gallery'`) in `src/server/portal/section-registry.ts` and `renderExtensionTab` in `src/components/portal/portal-shell.tsx` (not yet passed by `/portal/[token]/page.tsx` or `/portal/session/page.tsx`).
   - Photographers also need a **standalone guest-shareable `/g/[token]` link** so clients do not have to forward private `/portal/[token]` URLs (exposing contracts, prices, and messages) to wedding guests.
   - Unprotected galleries must stay **strictly cookieless** (TDDDG §25); optional password protection requires a strictly necessary `HttpOnly` cookie session (TDDDG §25(2) Nr. 2), and master tokens must not leak into `<img src>`/`<video src>` URLs.
5. **E8 automation trigger & GDPR physical deletion:**
   - `src/server/db/schema/automations.ts` lacks `'gallery_delivery_ready'` in `AUTOMATION_TRIGGER_TYPES` and `workflow_automations_trigger_type_check`.
   - Transient S3 or filesystem failures during Art. 17 erasure or project deletion must never leave orphaned identifiable client photos on disk/S3.

---

## Decision

> _Note:_ This ADR reflects the maintainer-approved options **`D1(a)`–`D7(a)`, `D8(c)`, `D9(a)`, and `D10(a)`** (approved 2027-01-02).

### 1. Storage Driver v2 & Same-Origin Streaming (`D1(a)`)

We extend the shared zero-dependency `src/server/storage/driver.ts` (NOT the legacy `src/server/contracts/storage-driver.ts`) and explicitly supersede `ADR-0009`'s `@aws-sdk/client-s3` clause:

- Add `'galleries/'` to `StorageDomainPrefix` and `.mp4`, `.mov`, `.webm` to `EXTENSION_MIME_MAP`.
- Extend `StorageDriver` with optional streaming & lifecycle primitives implemented for **both** local FS (`O_NOFOLLOW`, `0o700`/`0o600`, `assertRealpathContained`) and S3 SigV4 (`fetch` with zero SDK deps):
  - `headObject(key): Promise<{ byteSize: number; contentType?: string } | null>`
  - `putStream(key, stream, options): Promise<void>`
  - `getStream(key, options?: { range?: { start: number; end: number } }): Promise<ReadableStream<Uint8Array>>`
  - `createMultipartUpload / uploadPart / completeMultipartUpload / abortMultipartUpload` (local FS stores numbered temp parts under `galleries/uploads/<uploadId>/part-NNNN`; S3 maps to native S3 multipart API).
  - `deletePrefix(prefix)` for reliable cleanup of abandoned uploads and gallery asset folders.
- Support configurable per-policy `maxByteSize` (default `100 MiB` images, `2 GiB` videos via `GALLERY_MAX_IMAGE_BYTES` / `GALLERY_MAX_VIDEO_BYTES`) and extended stream timeouts (`120s` upload/stream inactivity guard; zero full-file buffering in RAM).
- Validate `STORAGE_DRIVER` (`'local' | 's3'`, default `'local'`) and `STORAGE_LOCAL_DIR` in `src/env.ts` (`serverSchema`), and keep `compose.synology.yml` parity so local FS works out-of-the-box on Synology NAS while S3-compatible providers (MinIO, Garage, SeaweedFS, Hetzner, Backblaze B2, Cloudflare R2) work via `.env` alone.
- Stream all gallery images, video Range slices, and ZIP downloads through **same-origin App Router route handlers**, preserving `Content-Security-Policy: default-src 'self'`, avoiding CORS configuration, and never exposing private S3 endpoints to browsers.

### 2. Data Model & Database Schema (Migration `0031_*`)

Add `src/server/db/schema/galleries.ts` (exported from `src/server/db/schema/index.ts`), extend `email_outbox`, and extend `workflow_automations`:

```mermaid
erDiagram
    projects ||--o{ galleries : "owns"
    clients ||--o{ galleries : "scoped to"
    galleries ||--o{ gallery_collections : "organizes"
    galleries ||--o{ gallery_assets : "contains"
    gallery_collections ||--o{ gallery_assets : "groups (nullable)"
    galleries ||--o{ gallery_upload_sessions : "receives chunks"
    galleries ||--o{ gallery_selections : "proofing picks"
    gallery_assets ||--o{ gallery_selections : "favourited"
    gallery_assets ||--o{ gallery_comments : "commented on"
    galleries ||--o{ gallery_access_sessions : "password unlock"
    galleries ||--o{ email_outbox : "notifies"
```

#### 2.1 `galleries`

- `id`: UUIDv7 PK.
- `project_id`: UUID FK → `projects.id` not null (`onDelete: 'cascade'`).
- `client_id`: UUID FK → `clients.id` not null (`onDelete: 'cascade'`).
- `title`: `varchar(200)` not null.
- `description`: `text` nullable (`<= 2000` chars).
- `status`: `varchar(20)` not null default `'draft'` (`CHECK IN ('draft', 'published', 'expired', 'archived')`).
- `share_token_hash`: `varchar(64)` not null unique — SHA-256 hex of 256-bit random token.
- `share_token_encrypted`: `text` nullable — AES-256-GCM ciphertext (`purpose: 'ownlight:gallery-token:v1'`), cleared to `NULL` on revocation/archival.
- `password_hash`: `text` nullable — `@node-rs/argon2` (`argon2id`) hash when optional password protection is enabled.
- `password_version`: `integer` not null default `1` (incremented on password change to invalidate active `gallery_access_sessions`).
- `guest_sharing_enabled`: `boolean` not null default `true` (controls standalone `/g/[token]`; project portal tab remains accessible while `'published'`).
- `cover_asset_id`: UUID nullable (FK/soft ref to `gallery_assets.id`).
- `watermark_enabled`: `boolean` not null default `false`.
- `watermark_text`: `varchar(120)` nullable (plain text, sanitized; default studio name if blank).
- `watermark_position`: `varchar(16)` not null default `'center'` (`'center' | 'bottom_right' | 'tiled'`).
- `watermark_opacity`: `integer` not null default `35` (`CHECK BETWEEN 10 AND 90`).
- `allow_downloads`: `boolean` not null default `true`.
- `allow_original_downloads`: `boolean` not null default `false` (privacy by default: web-size downloads enabled; originals opt-in).
- `allow_zip_download`: `boolean` not null default `true`.
- `proofing_enabled`: `boolean` not null default `true`.
- `selection_limit`: `integer` nullable (`CHECK IS NULL OR selection_limit BETWEEN 1 AND 5000`).
- `proofing_status`: `varchar(20)` not null default `'open'` (`CHECK IN ('open', 'submitted')`).
- `proofing_submitted_at`: `timestamptz` nullable.
- `proofing_submitted_by_name`: `varchar(120)` nullable.
- `expires_at`: `timestamptz` nullable.
- `auto_delete_after_expiry`: `boolean` not null default `true` (honours `GALLERY_EXPIRY_GRACE_DAYS`, default `30`).
- `published_at`, `revoked_at`, `last_accessed_at`, `created_at`, `updated_at`: `timestamptz`.

_Indexes:_ `(project_id)`, `(client_id)`, unique `(share_token_hash)`, `(status, expires_at)`.

#### 2.2 `gallery_collections`

- `id`: UUIDv7 PK; `gallery_id` FK → `galleries.id` (`onDelete: 'cascade'`).
- `title`: `varchar(120)` not null; `position`: `integer` not null default `0`.
- `created_at`, `updated_at`: `timestamptz`.

#### 2.3 `gallery_assets`

- `id`: UUIDv7 PK; `gallery_id` FK → `galleries.id` (`onDelete: 'cascade'`); `collection_id` FK → `gallery_collections.id` nullable (`onDelete: 'set null'`); `client_id` FK → `clients.id` (`onDelete: 'cascade'`).
- `media_type`: `varchar(10)` not null (`CHECK IN ('image', 'video')`).
- `original_filename`: `varchar(255)` not null (sanitized display basename; never used as storage path).
- `mime_type`: `varchar(32)` not null (`'image/jpeg' | 'image/png' | 'image/webp' | 'video/mp4' | 'video/webm'`).
- `byte_size`: `bigint` not null; `width`: `integer` nullable; `height`: `integer` nullable; `duration_seconds`: `integer` nullable.
- `sha256`: `varchar(64)` not null.
- `storage_key_original`: `varchar(255)` not null (`galleries/<galleryId>/orig/<assetId>.<ext>`).
- `storage_key_thumb`: `varchar(255)` nullable (400px WebP, EXIF-stripped).
- `storage_key_web`: `varchar(255)` nullable (1600px WebP, EXIF-stripped, watermarked when enabled).
- `storage_key_preview`: `varchar(255)` nullable (2560px WebP, EXIF-stripped, watermarked when enabled).
- `storage_key_poster`: `varchar(255)` nullable (video poster JPEG/WebP, EXIF-stripped).
- `derivatives_status`: `varchar(20)` not null default `'pending'` (`CHECK IN ('pending', 'processing', 'ready', 'failed')`).
- `derivatives_attempts`: `integer` not null default `0`; `derivatives_error`: `varchar(255)` nullable.
- `exif_stripped`: `boolean` not null default `false`.
- `position`: `integer` not null default `0`; `created_at`, `updated_at`: `timestamptz`.

_Indexes:_ `(gallery_id, collection_id, position)`, `(client_id)`, `(derivatives_status, created_at)`.

#### 2.4 `gallery_upload_sessions` (resumable chunks; owner-only, zero client PII)

- `id`: UUIDv7 PK; `gallery_id` FK → `galleries.id` (`onDelete: 'cascade'`); `collection_id` nullable.
- `owner_id`: `varchar(100)` not null.
- `original_filename`: `varchar(255)` not null; `declared_mime_type`: `varchar(32)` not null; `media_type`: `varchar(10)` not null.
- `total_bytes`: `bigint` not null; `chunk_size_bytes`: `integer` not null; `total_chunks`: `integer` not null.
- `received_chunks_json`: `jsonb` not null default `'[]'::jsonb` (`Array<{ index: number; byteSize: number; sha256: string; etag?: string }>`).
- `s3_upload_id`: `text` nullable (S3 multipart ID when `STORAGE_DRIVER=s3`).
- `temp_prefix`: `varchar(255)` not null (`galleries/uploads/<uploadId>/`).
- `status`: `varchar(20)` not null default `'uploading'` (`CHECK IN ('uploading', 'assembling', 'completed', 'aborted', 'failed')`).
- `expires_at`: `timestamptz` not null (`now() + 24 hours`).
- `created_at`, `updated_at`: `timestamptz`.

#### 2.5 `gallery_selections` (proofing favourites)

- `id`: UUIDv7 PK; `gallery_id` FK → `galleries.id` (`onDelete: 'cascade'`); `asset_id` FK → `gallery_assets.id` (`onDelete: 'cascade'`); `client_id` FK → `clients.id` (`onDelete: 'cascade'`).
- `selected_by_contact_id`: UUID FK → `client_contacts.id` nullable (`onDelete: 'set null'`).
- `actor_mode`: `varchar(16)` not null (`'portal' | 'gallery_link'`).
- `created_at`: `timestamptz` not null default `now()`.
- _Unique:_ `(gallery_id, asset_id)` (one canonical studio-visible proofing selection set per gallery).

#### 2.6 `gallery_comments` (plain-text proofing comments)

- `id`: UUIDv7 PK; `gallery_id` FK → `galleries.id` (`onDelete: 'cascade'`); `asset_id` FK → `gallery_assets.id` (`onDelete: 'cascade'`); `client_id` FK → `clients.id` (`onDelete: 'cascade'`).
- `author_role`: `varchar(16)` not null (`CHECK IN ('owner', 'client')`).
- `contact_id`: UUID FK → `client_contacts.id` nullable (`onDelete: 'set null'`).
- `author_display_name`: `varchar(120)` nullable (optional self-entered label for guest-shared proofing).
- `body`: `text` not null (`CHECK char_length(body) BETWEEN 1 AND 2000`) — strictly plain text (control chars stripped; React text nodes only).
- `sender_ip_anonymized`: `varchar(64)` nullable (`/24` IPv4, `/48` IPv6).
- `read_by_owner_at`: `timestamptz` nullable.
- `created_at`: `timestamptz` not null default `now()`.

#### 2.7 `gallery_access_sessions` (password-protected galleries only)

- `id`: UUIDv7 PK; `gallery_id` FK → `galleries.id` (`onDelete: 'cascade'`); `client_id` FK → `clients.id` (`onDelete: 'cascade'`).
- `session_token_hash`: `varchar(64)` not null unique — SHA-256 hex of 256-bit cookie token.
- `password_version`: `integer` not null (must match `galleries.password_version`).
- `expires_at`: `timestamptz` not null (`created_at + 7 days`); `revoked_at`: `timestamptz` nullable; `created_at`: `timestamptz`.

#### 2.8 `storage_deletion_outbox` (durable physical erasure queue; zero PII)

- `id`: UUIDv7 PK; `storage_key`: `varchar(255)` not null unique.
- `attempts`: `integer` not null default `0`; `next_attempt_at`: `timestamptz` not null default `now()`; `last_error`: `varchar(255)` nullable; `created_at`: `timestamptz` not null default `now()`.

#### 2.9 Extensions to Existing Tables

- `email_outbox`: Add `'gallery_ready'`, `'gallery_proofing_submitted'`, `'gallery_comment_owner'` to `EMAIL_OUTBOX_KINDS` & `email_outbox_kind_check`; add nullable `gallery_id` UUID FK (`onDelete: 'cascade'`).
- `workflow_automations`: Add `'gallery_delivery_ready'` to `AUTOMATION_TRIGGER_TYPES` & `workflow_automations_trigger_type_check`.

---

### 3. Image Derivatives, EXIF/GPS Stripping & Watermarking (`D2(a)`)

- Add exact-pinned **`sharp`** (`Apache-2.0`; dynamic prebuilt `libvips` `LGPL-3.0-or-later`, both already permitted in `license-policy.json`) and list `'sharp'` in `next.config.mjs` `serverExternalPackages`.
- Background worker job `gallery-derivatives-worker` (interval `15_000 ms`, batch `2`, `sharp.cache(false)`, `sharp.concurrency(1)`) prevents web-thread blocking and Alpine musl stack/OOM crashes on low-RAM Synology NAS hardware.
- Security hardening before/inside `sharp`:
  1. Magic-byte MIME verification (`JPEG`/`PNG`/`WebP`) _before_ invoking `sharp`.
  2. `sharp(input, { failOn: 'error', limitInputPixels: 100_000_000, animated: false })`.
  3. Call `.rotate()` first (bakes EXIF orientation into pixels), then emit WebP outputs **without** `.keepMetadata()` / `.withMetadata()` so all EXIF, GPS, IPTC, and XMP segments are stripped.
  4. Generate `thumb` (`400px` wide, no watermark), `web` (`1600px` wide, watermarked when enabled), and `preview` (`2560px` wide, watermarked when enabled). Watermarks use a sanitized SVG text/alpha overlay rendered strictly inside `sharp.composite()` with escaped XML entities (never served directly to browsers).
- Originals remain untouched for print/archive fidelity (ICC/resolution preserved); UI discloses clearly when `allow_original_downloads` is enabled.
- Re-running watermark changes marks affected assets `derivatives_status = 'pending'` so the worker regenerates `web`/`preview` variants asynchronously.

---

### 4. Video Playback & Poster Frames (`D3(a)`)

- **Default zero-transcode path:** Accept MP4 (`ftyp` magic bytes) and WebM (EBML header) up to `GALLERY_MAX_VIDEO_BYTES` (default `2 GiB`), stream directly via **HTTP `206 Partial Content`** (`Accept-Ranges: bytes`, `Content-Range`, bounded chunk reads, `X-Accel-Buffering: no`, `X-Content-Type-Options: nosniff`, `416` on invalid/multi-range requests).
- **Poster frames:** Extracted client-side via HTML5 `<video>` + `<canvas>` during upload (reusing `exif-strip.ts` JPEG/WebP sanitization!) or uploaded manually by the studio owner.
- **Optional `ffmpeg` hook:** Off by default (`GALLERY_ENABLE_FFMPEG=false`). When explicitly enabled and `ffmpeg` is present on `PATH`, the worker invokes it via `execFile` (no shell interpolation, strict timeout, restricted args) to generate a poster frame if none was supplied. `Dockerfile` stays slim and GPL-`libx264`-free by default.

---

### 5. Resumable Chunked Upload Backend (`D4(a)`)

Four owner-authenticated App Router endpoints (bypassing Next.js 1 MiB Server Action limits and surviving reverse-proxy body limits):

1. `POST /api/galleries/[id]/uploads` — Validates metadata, extension/MIME allowlist, file & quota caps, creates `gallery_upload_sessions` row (and S3 multipart upload if `STORAGE_DRIVER=s3`), returns `{ uploadId, chunkSizeBytes: 5_242_880, totalChunks }`.
2. `PUT /api/galleries/[id]/uploads/[uploadId]/chunks/[index]` — Streams single bounded chunk (`<= 5 MiB`), verifies `X-Chunk-Sha256`, checks magic bytes on `index === 0`, writes temp part (`O_NOFOLLOW` on local FS or `UploadPart` on S3), atomically records chunk receipt.
3. `GET /api/galleries/[id]/uploads/[uploadId]` — Returns received chunk indices for browser resume.
4. `POST /api/galleries/[id]/uploads/[uploadId]/complete` / `DELETE` — Verifies contiguous coverage & total byte count, assembles (S3 `CompleteMultipartUpload` or local FS streamed concat + full SHA-256 verification + magic-byte check), inserts `gallery_assets` (`derivatives_status = 'pending'`), and cleans temp parts.

---

### 6. Dual Gallery Access, Optional Password, TDDDG §25 & HMAC Asset URLs (`D5(a)`, `D6(a)`)

- **Routes:**
  - Embedded inside E9 Client Portal (`/portal/[token]` & `/portal/session`) by registering `galleryPortalExtensionProvider` (`id: 'gallery'`) in `src/server/portal/section-registry.ts` and passing `renderExtensionTab` from both portal pages.
  - Standalone guest-shareable `/[locale]/g/[token]` route (`'g'` added to both `PUBLIC_PATH_SEGMENTS` in `src/middleware.ts` and `AUTH_PATH_SEGMENTS` in `src/app/[locale]/layout.tsx`), honouring `guest_sharing_enabled`, `expires_at`, `revoked_at`, and `password_hash`.
- **TDDDG §25 compliance:**
  - Unprotected galleries emit **zero cookies** (`Set-Cookie` stripped on `/g/[token]` and `/portal/[token]`).
  - Password-protected galleries verify `argon2id` (`@node-rs/argon2`, rate-limited `5/15m` per IP + `10/15m` per `galleryId`) and mint a strictly necessary `HttpOnly; SameSite=Lax; Path=/g; Secure (HTTPS)` cookie (`__Host-ownlight_gallery` over HTTPS / `ownlight_gallery` on HTTP LAN, TDDDG §25(2) Nr. 2 exemption) linked to `gallery_access_sessions`. Changing/disabling the password increments `password_version`, instantly invalidating old cookies.
- **Short-lived HMAC-signed asset URLs:** After server-side auth & unlock check, pages issue URLs carrying `?exp=<unix>&sig=<hmac-sha256>` (15-min TTL, HKDF key derived from `ENCRYPTION_KEY` purpose `'ownlight:gallery-asset-hmac:v1'`, bound to `(galleryId, assetId, variant, passwordVersion, exp)`). Master `/g/[token]` and `/portal/[token]` tokens never appear in `<img>`/`<video>` requests or `Referer` logs.
- All responses send `X-Robots-Tag: noindex, nofollow, noarchive`, `X-Content-Type-Options: nosniff`, `Cache-Control: private, no-store`, and `Referrer-Policy: no-referrer` on asset/download routes.

---

### 7. Streaming Single & ZIP64 Downloads (`D7(a)`)

- Exact-pin **`fflate >= 0.8.4`** (`MIT`, ~8 kB, zero deps; write-only `Zip` + `ZipPassThrough`, avoiding patched ZIP64 parser CVEs `CVE-2026-142183`/`CVE-2026-45820`).
- Uses **`STORE` (uncompressed)** mode since JPEG/WebP/MP4 are already compressed — constant `O(chunk)` RAM and minimal CPU on Synology NAS.
- Enforces `allow_downloads`, `allow_original_downloads` (default `false`), and `allow_zip_download`; caps ZIP requests at `250` assets / `4 GiB` (configurable); rate-limits ZIP downloads (`5/15m` per IP); sanitizes and deduplicates entry filenames (blocks Zip Slip `../`, `\`, control chars); sets `Content-Disposition: attachment` and `X-Content-Type-Options: nosniff`.

---

### 8. Proofing Workflow, Lightroom/Capture One XMP Sidecar Export & E8 Automation Integration (`D8(c)`, `D9(a)`)

- **Proofing:** Ordered `gallery_collections`; transactional favourite toggle enforcing `selection_limit` (serializable/row-locked); submit/lock (`proofing_status = 'submitted'`) + owner reopen; plain-text `gallery_comments` (`<= 2,000` chars, honeypot, `15/10m` rate limit per IP + per gallery, zero raw comment text over SMTP).
- **Lightroom Classic / Capture One XMP Sidecar & Filenames Export (`D8(c)`):**
  - Pure-TS XML builder (`src/server/galleries/xmp.ts`, zero third-party XML deps) generating standards-compliant Adobe XMP / RDF `.xmp` sidecar files (`xmp:Rating="5"`, `xmp:Label="Green"`, compatible with both Adobe Lightroom Classic and Capture One).
  - Optional `<dc:description>` comments strictly **opt-in** (`includeComments=false` by default for GDPR Art. 25 data minimization), with full XML entity escaping (`&`, `<`, `>`, `"`, `'`) and XML 1.0 control-character stripping (`U+0000`–`U+0008`, `U+000B`–`U+000C`, `U+000E`–`U+001F`).
  - Filename stem sanitization against Zip Slip (`../`, `\`, control chars stripped) and deterministic deduplication for colliding stems, plus plain-text `selection-filenames.txt` output.
  - Owner-only streaming endpoint `GET /api/galleries/[id]/proofing/export?format=xmp-zip|filenames&includeComments=false` (`requireOwner()`, `fflate` `ZipPassThrough` STORE-only ZIP for `xmp-zip`, `Content-Disposition: attachment`, `X-Content-Type-Options: nosniff`, `Cache-Control: private, no-store`, `X-Robots-Tag: noindex, nofollow, noarchive`).
- **E8 trigger & outbox:** Emit `handleDomainTriggerEvent({ type: 'gallery_delivery_ready', ... })` when a gallery transitions to `'published'`; add `'gallery.url'` to `ALLOWLISTED_MERGE_TOKENS`; seed bilingual template + **disabled-by-default** starter automation rule (GDPR Art. 25); add delegated `src/server/email/gallery-outbox.ts` (`gallery_ready`, `gallery_proofing_submitted`, `gallery_comment_owner`) wired into `outbox-processor.ts` (~20-line diff; zero passwords or raw comments in emails; zero `next/headers`).

---

### 9. GDPR Art. 15/17/25, Retention, Audit & Timeline (`D10(a)`)

- **Zero-exemption DSAR export (`galleryExportProvider`):** Covers `galleries`, `gallery_collections`, `gallery_assets`, `gallery_selections`, `gallery_comments`, `gallery_access_sessions` (no allowlist exemptions). Category `'galleries'` in `categories.ts` & `html.ts` with **Art. 15(4) GDPR** notice (wedding guests depicted in imagery & comment authors). Omits `password_hash`, `share_token_hash`, `share_token_encrypted`, `session_token_hash`, `sender_ip_anonymized`, and internal `storage_key_*`.
- **Zero-exemption Art. 17 erasure (`galleryErasureProvider`):** Registered **before** `projectsErasureProvider`; imposes **no** 10-year § 147 AO hold (active-project holds remain via `projectsHoldProvider`). Enqueues every asset's original, derivative, poster, and upload-part storage key into `storage_deletion_outbox` inside the transaction; `storage-deletion-worker` guarantees at-least-once physical deletion from FS/S3. `deleteProject()` follows the same queue pattern.
- **KUG §22 separation:** Private commissioned gallery delivery relies on **Art. 6(1)(b) GDPR** (contract performance), never confused with public portfolio publication consent (`consent_records` `purpose = 'image_usage'`).
- **Retention policies (`src/server/retention/policy.ts`):**
  - `expired-galleries`: Marks `published` galleries past `expires_at` as `'expired'` immediately (locking client access); if `auto_delete_after_expiry = true`, enqueues physical files to `storage_deletion_outbox` after `GALLERY_EXPIRY_GRACE_DAYS` (default `30`).
  - `expired-gallery-sessions`: Purges expired/revoked `gallery_access_sessions` 24h post-expiry.
  - `abandoned-gallery-uploads`: Purges incomplete `gallery_upload_sessions` older than 24h and queues temp parts for deletion.
- **Audit & timeline:** IDs, counts, and enums only — zero filenames containing PII, zero comments, zero tokens/passwords. Timeline events: `gallery.published`, `gallery.proofing_submitted`, `gallery.comment_received`, `gallery.expired`.
- **Data inventory:** `docs/privacy/data-inventory.md` §16 documents every new column, purpose, lawful basis, and retention rule.

---

## Alternatives Considered

1. **Direct S3 Presigned URLs + `@aws-sdk/client-s3`:** Rejected — pulls heavy SDK dependencies, conflicts with CSP `default-src 'self'`, breaks local FS / Synology default mode, leaks bucket endpoints, and weakens instant revocation.
2. **Mandatory `ffmpeg` + HLS Transcoding in `Dockerfile`:** Rejected — saturates low-power Synology CPUs, multiplies storage 2–3×, bloats Alpine image by ~120–150 MB, adds GPL `libx264`/H.264 distribution burden, and breaks minimal Windows/CI environments.
3. **`@tus/server` + `@tus/s3-store`:** Rejected — pulls `@aws-sdk/client-s3` and duplicates storage authz for an owner-only studio uploader.
4. **Embedded-Only Galleries (No `/g/[token]`):** Rejected — forces clients to forward contracts/proposals/pricing/messages inside `/portal/[token]` when sharing photos with wedding guests.
5. **Best-Effort Synchronous Storage Deletion:** Rejected — transient S3/disk errors silently violate GDPR Art. 17 by leaving orphaned identifiable portraits on disk forever.
6. **`archiver` with `DEFLATE`:** Rejected — larger dependency tree and high NAS CPU waste compressing already-compressed JPEG/WebP/MP4 files.

---

## Consequences

- Ownlight gains self-hosted, private, S3- or local-FS-backed photo/video delivery and client proofing usable on modest Synology NAS hardware as well as cloud S3.
- Two minimal, exact-pinned, permissive/LGPL runtime dependencies are added: `sharp` (`Apache-2.0` + dynamic `libvips` `LGPL-3.0-or-later`) and `fflate >= 0.8.4` (`MIT`).
- `ADR-0009` is superseded specifically regarding `@aws-sdk/client-s3`.
- E9's `PortalExtensionProvider` seam is exercised end-to-end without modifying portal auth, tokens, or tab-bar logic.
- All E10 routes, actions, workers, and storage deletions preserve CI parity without requiring MinIO or FFmpeg services in `.github/workflows/ci.yml`.

---

## Security & Privacy Impact

- **OWASP ASVS 5.0 L2:**
  - V1 (Encoding): Plain-text React rendering for comments/descriptions; escaped SVG watermark text rendered strictly server-side by `sharp`.
  - V2 / V6 / V7 (Auth & Session): 256-bit random tokens stored as SHA-256 hashes (AES-256-GCM encrypted only where owner link copying requires); optional `argon2id` passwords with `password_version` revocation and fail-closed rate limiting; `HttpOnly; SameSite=Lax; Secure` unlock cookie; 15-min HMAC-SHA256 signed asset URLs preventing master-token leakage.
  - V5 (File Handling): Magic-byte sniffing before pixel decoding or storage; SVG/HTML/XML/EXE rejected; `limitInputPixels: 100_000_000`, `failOn: 'error'`, `animated: false`; EXIF/GPS/XMP stripped on all derivatives; `O_NOFOLLOW` local FS containment; Zip Slip sanitization; strict `206` Range validation (`416` on bad ranges).
  - V8 (Authorization): Project/client-scoped `portalSession` and gallery-scoped `/g/[token]` checks on every asset, Range slice, ZIP, favourite, and comment (IDOR-tested); owner-only chunked uploads; all public actions registered in `PUBLIC_AUTH_ACTIONS`.
  - V16 (Logging): Pino logs and audit metadata record UUIDs, enums, byte counts, and sanitized error classes only — zero tokens, passwords, comments, emails, or unmasked IPs.
- **GDPR / KUG §22 / TDDDG §25:**
  - Art. 5(1)(c)/(e), Art. 6(1)(b), Art. 15(4) third-party notice, Art. 17 durable physical deletion (`storage_deletion_outbox`), Art. 25 privacy-by-default (EXIF-stripped derivatives, `allow_original_downloads: false`, disabled starter automation), Art. 32 encrypted link tokens & `argon2id`, KUG §22 separation from `image_usage`, TDDDG §25 cookieless default with §25(2) Nr. 2 exemption for password unlock, `X-Robots-Tag: noindex, nofollow, noarchive`.
