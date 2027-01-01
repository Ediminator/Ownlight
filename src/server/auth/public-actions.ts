/**
 * Explicit allowlist of server actions that do not require an active owner session (AC-9 / TASK-0018).
 * Maintained in a separate module because 'use server' files can only export async functions.
 * Every entry MUST carry a justification comment naming its compensating control.
 */
export const PUBLIC_AUTH_ACTIONS = [
  // Compensating control: One-time setup only; fails permanently if an owner exists; rate-limited.
  'setupOwnerAction',
  // Compensating control: Rate-limited per IP and email; requires valid password credentials; returns MFA ticket if 2FA enabled.
  'signInAction',
  // Compensating control: Clears active session cookie; safe no-op if unauthenticated.
  'signOutAction',
  // Compensating control: Rate-limited per IP and email; timing-safe (always returns success); sends out-of-band email token.
  'requestPasswordResetAction',
  // Compensating control: Requires unexpired single-use reset token from email; rate-limited.
  'resetPasswordAction',
  // Compensating control: Requires valid unexpired MFA ticket; rate-limited per email and IP.
  'verifyMfaTotpAction',
  // Compensating control: Requires valid unexpired MFA ticket; rate-limited per email and IP; single-use code.
  'verifyMfaRecoveryCodeAction',
  // Compensating control: Generates unguessable WebAuthn challenge with 5-minute expiry in verification table.
  'startPasskeyAuthenticationAction',
  // Compensating control: Validates WebAuthn signature against unexpired challenge; single-use challenge consumption; rate-limited.
  'completePasskeyAuthenticationAction',
  // Compensating control: Public inquiry submission; honeypot, per-IP and per-form rate limits, dynamic schema validation, PoW challenge from TASK-0029.
  'submitInquiryAction',
  // Compensating control: Public booking availability lookup; read-only against active booking types and availability schedules; no PII touched.
  'getPublicAvailableSlotsAction',
  // Compensating control: Public booking PoW challenge generation; rate-limited per IP (30 per 10 min), signed with studio HMAC secret.
  'getPublicBookingChallengeAction',
  // Compensating control: Public appointment reservation; strict Zod validation, ALTCHA PoW verification, honeypot field, per-IP rate limiting (5 per 15 min), and serializable double-booking collision rollback.
  'submitPublicBookingAction',
  // Compensating control: Public client proposal acceptance; cryptographically random 256-bit unguessable proposal token verification (SHA-256), per-IP rate limiting (30 req/min fail-closed), serializable transaction snapshot isolation, token revocation check, and validUntil expiration validation.
  'acceptProposalAction',
  // Compensating control: Public client contract SES signing; cryptographically random 256-bit revocable contract token verification (SHA-256), fail-closed 30 req/min IP rate limiting, serializable transaction isolation, expiration & revocation checks, eIDAS consent, and strict PNG/text XSS validation.
  'signContractAction',
  // Compensating control: Public client questionnaire draft autosave; cryptographically random 256-bit revocable token verification (SHA-256 via service-auth), fail-closed 30 req/min IP rate limiting, optimistic draft_revision concurrency guard, prototype-pollution-safe schema_snapshot validation, and completion/revocation/expiration rejection.
  'saveQuestionnaireDraftAction',
  // Compensating control: Public client questionnaire final submission; cryptographically random 256-bit revocable token verification (SHA-256 via service-auth), fail-closed 30 req/min IP rate limiting, serializable transaction isolation, strict required-field schema_snapshot validation, and immutable completed lock.
  'submitQuestionnaireAction',
  // Compensating control: Public portal magic-link request; strict Zod email validation, honeypot check, fail-closed rate limiting (5/15m IP + 3/15m SHA-256(email)), and timing-safe identical confirmation response preventing email enumeration.
  'requestPortalMagicLinkAction',
  // Compensating control: Prefetch-safe POST exchange of single-use 256-bit 15-minute magic-link token inside serializable transaction; clears token_encrypted, creates portal_sessions row, and sets HttpOnly SameSite=Lax session cookie.
  'exchangePortalMagicLinkAction',
  // Compensating control: Revokes active portal_sessions DB row if present and clears portal session cookie; safe no-op if unauthenticated.
  'signOutPortalSessionAction',
  // Compensating control: Public client portal messaging; authenticates via 256-bit revocable portal token or HttpOnly session cookie, checks honeypot, enforces fail-closed rate limiting (10/10m IP + 10/10m portal_link_id), strips control chars, and caps plain text at 4,000 chars.
  'sendClientPortalMessageAction',
  // Compensating control: Marks owner messages as read by client; authenticates via 256-bit revocable portal token or HttpOnly session cookie scoped strictly to session.projectId and session.clientId.
  'markPortalMessagesReadByClientAction',
  // Compensating control: Portal inline proposal acceptance; authenticates via verified portalSession (token or HttpOnly session cookie), enforces entity.projectId === session.projectId && entity.clientId === session.clientId IDOR guard, fail-closed 30/min IP rate limit, and serializable transaction isolation.
  'acceptProposalFromPortalAction',
  // Compensating control: Portal inline contract SES signing; authenticates via verified portalSession (token or HttpOnly session cookie), enforces entity.projectId === session.projectId && entity.clientId === session.clientId IDOR guard, fail-closed 30/min IP rate limit, and strict PNG/text XSS validation.
  'signContractFromPortalAction',
  // Compensating control: Portal inline questionnaire draft autosave; authenticates via verified portalSession (token or HttpOnly session cookie), enforces entity.projectId === session.projectId && entity.clientId === session.clientId IDOR guard, fail-closed 30/min IP rate limit, and optimistic draft_revision concurrency guard.
  'saveQuestionnaireDraftFromPortalAction',
  // Compensating control: Portal inline questionnaire final submission; authenticates via verified portalSession (token or HttpOnly session cookie), enforces entity.projectId === session.projectId && entity.clientId === session.clientId IDOR guard, fail-closed 30/min IP rate limit, and serializable transaction isolation.
  'submitQuestionnaireFromPortalAction',
  // Compensating control: Self-service marketing opt-out confirmation; verifies 256-bit random unsubscribe token (SHA-256 hash), enforces pre-DB-lookup fail-closed rate limiting (20/min per anonymized IP), and performs idempotent withdrawal.
  'confirmUnsubscribeAction',
] as const;

export type PublicAuthAction = (typeof PUBLIC_AUTH_ACTIONS)[number];

export function isPublicAuthAction(actionName: string): boolean {
  return (PUBLIC_AUTH_ACTIONS as readonly string[]).includes(actionName);
}
