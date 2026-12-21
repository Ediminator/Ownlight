# Sub-Processors and External Data Recipients

This document records the external sub-processors and third-party data recipients engaged by Ownlight, as required by GDPR Art. 28 and Art. 13/14 transparency obligations.

As a self-hosted single-studio CRM (ADR-0003), Ownlight does not route client personal data through central Ownlight project infrastructure. Any external services are operated directly under the studio's own provider accounts.

## 1. Third-Party Service Registry

| Sub-Processor                                                                                                                             | Location                        | Purpose                                                                                                               | Personal Data Transferred                                                                                     | Lawful Basis                                                                                               | Transfer Safeguard                                                                                                            | Status                                                                                                              |
| ----------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------- | --------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| **Google LLC**<br>1600 Amphitheatre Pkwy, Mountain View, CA 94043, USA                                                                    | USA                             | Google Workspace integration: caller ID identification on mobile shoot days (Epic E1; ADR-0008, ADR-0014)             | Given name, family name, phone number(s) only.                                                                | Art. 6(1)(f) legitimate interest                                                                           | EU-US Data Privacy Framework (DPF) + Standard Contractual Clauses (SCCs)                                                      | **Opt-in only** (default OFF)                                                                                       |
| **External S3-Compatible Object Storage Provider** (Studio-Configured, e.g., Hetzner Object Storage, Backblaze B2, AWS S3, Cloudflare R2) | Studio-selected region          | Optional remote object storage for private signed contract PDFs and uploads (`STORAGE_DRIVER=s3`; ADR-0009, ADR-0019) | Signed contract PDFs (client names, emails, electronic signatures, anonymised IP subnets, user-agent strings) | Art. 6(1)(b) contract / Art. 6(1)(c) statutory retention (§147 AO / §257 HGB)                              | Studio-executed DPA (GDPR Art. 28); EU/EEA residency or SCCs/DPF when outside EEA                                             | **Opt-in only** (default OFF; local filesystem volume or self-hosted MinIO/Garage used by default)                  |
| **External SMTP Relay** (Studio-Configured, e.g., Postmark, Fastmail, Hetzner, Strato, Mailgun, or Studio Mail Server)                    | Studio-selected provider/region | Outbound transactional and consent-gated studio email delivery (Epic E8; ADR-0021)                                    | Recipient email address, email subject, and rendered plain-text/tracking-free HTML message body               | Art. 6(1)(b) contract / pre-contractual steps (transactional) or Art. 6(1)(a) explicit consent (marketing) | Studio-executed DPA (GDPR Art. 28); EU/EEA residency or SCCs/DPF when outside EEA; STARTTLS/TLS transport encryption enforced | **Opt-in only** (default OFF; local Mailpit container used in dev, or operator-configured `.env` `SMTP_*` fallback) |

## 2. Google Workspace Integration Details (ADR-0014)

### Data Minimization (Art. 5(1)(c) GDPR)

When the studio connects Google Workspace and syncs a client contact:

- **Transferred:** Given name, family name, and primary/mobile phone number(s).
- **Excluded:** Email addresses, postal addresses, private shoot notes, questionnaires, contracts, proposals, and invoices are strictly excluded.

### Data Protection Agreements (Art. 28 GDPR)

Studio operators must accept the Google Cloud / Google Workspace Data Processing Amendment (DPA) within their Google Admin Console.

### Data Subject Rights Integration

- **Right of Access / DSAR Export (Art. 15 GDPR):** When contact synchronization is enabled for a client, DSAR exports record Google LLC as a third-party recipient.
- **Right to Erasure (Art. 17 GDPR):** Erasing a client or contact automatically triggers deletion from the linked Google account via the Google People API.
- **Disconnection & Revocation:** Disconnecting Google Workspace revokes OAuth credentials and gives the studio operator the choice to delete all synced contacts from Google Contacts immediately.

## 3. Optional External S3 Object Storage (ADR-0009, ADR-0019)

- **Default Self-Hosted Storage:** By default (`STORAGE_DRIVER` unset), Ownlight stores signed contract PDFs exclusively on the studio's private local filesystem volume (or self-hosted MinIO/Garage container on the studio's own hardware), involving **no third-party sub-processor**.
- **Opt-In Cloud S3 Storage:** If a studio explicitly configures `STORAGE_DRIVER=s3` with an external managed S3 endpoint (`STORAGE_ENDPOINT`, `STORAGE_BUCKET_UPLOADS`), the chosen cloud provider acts as a GDPR Art. 28 processor.
- **Studio Operator Obligations:** Studios engaging an external cloud S3 provider must execute a Data Processing Agreement (DPA) with that provider, prefer EU/EEA bucket regions, enforce server-side encryption and private bucket ACLs, and document the chosen provider in their studio privacy notice (Art. 13/14 GDPR).

## 4. Optional External SMTP Relay (ADR-0021)

- **Default Self-Hosted / Fallback Behavior:** By default (`smtp_settings` unconfigured or `is_enabled = false`), Ownlight sends email only through the deployment's local Mailpit container (development) or the operator-configured environment relay (`SMTP_HOST` / `SMTP_PORT`). No external email provider is enabled out of the box.
- **Opt-In Studio SMTP Configuration:** If the studio owner enables custom SMTP settings in `smtp_settings`, outbound transactional and consent-gated emails are transmitted through the studio-configured SMTP relay. Credentials (`password_encrypted`) are encrypted at rest with AES-256-GCM using `ENCRYPTION_KEY` (`ownlight:vault:smtp`), protected by SSRF host/port guards, and strictly excluded from client DSAR exports and logs.
- **Tracking-Free Delivery & Studio Operator Obligations:** Ownlight sends tracking-free messages (no open-tracking pixels, no remote stylesheets/fonts, no click-tracking redirects). Studio operators using an external SMTP relay must execute a Data Processing Agreement (DPA, Art. 28 GDPR) with that mail provider, prefer EU/EEA mail infrastructure (or ensure SCCs/DPF), keep `STARTTLS`/`TLS` enabled, and disclose the relay provider in their studio privacy notice (Art. 13/14 GDPR).
