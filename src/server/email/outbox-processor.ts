import 'server-only';
import crypto from 'node:crypto';
import { eq, desc, asc } from 'drizzle-orm';
import type { Transporter } from 'nodemailer';
import { db as defaultDb, type DbClient } from '@/server/db/client';
import { audit } from '@/server/audit';
import { logger } from '@/server/log';
import { getLeadById, updateLeadAutoReplyStatus } from '@/server/leads/repo';
import { inquiryFormNoticeVersions } from '@/server/db/schema/inquiry-forms';
import { getStudioSettings } from '@/server/settings/repo';
import { checkRateLimit, consumeRateLimit } from '@/server/auth/rate-limiter';
import {
  calculateNextAttemptDate,
  isTerminalRetry,
  type BackoffOptions,
} from '@/server/jobs/backoff';
import { sendEmail } from '@/server/auth/email';
import {
  fetchPendingEmailOutboxBatch,
  markEmailOutboxProcessing,
  deleteEmailOutboxItem,
  updateEmailOutboxRetry,
  sanitizeOutboxError,
} from './outbox';
import { processAutomationEmailOutboxItem } from './automation-outbox';
import { processPortalEmailOutboxItem } from './portal-outbox';

export { sanitizeOutboxError };
import { renderAutoReplyEmail } from './templates';
import { appointments } from '@/server/db/schema/calendar';
import { clients, clientContacts } from '@/server/db/schema/clients';
import { leads } from '@/server/db/schema/leads';
import { proposals } from '@/server/db/schema/proposals';
import { contracts } from '@/server/db/schema/contracts';
import { projects } from '@/server/db/schema/projects';
import { questionnaires } from '@/server/db/schema/questionnaires';
import { user } from '@/server/db/schema/auth';
import {
  renderAppointmentConfirmationEmail,
  renderAppointmentCancellationEmail,
  getAppointmentEmailHeaders,
} from './templates/appointment';
import {
  renderProposalSentEmail,
  renderProposalAcceptedClientEmail,
  renderProposalAcceptedOwnerEmail,
  getProposalEmailHeaders,
} from './templates';
import {
  renderContractSentEmail,
  renderContractReminderEmail,
  renderContractSignedClientEmail,
  renderContractSignedOwnerEmail,
  getContractEmailHeaders,
} from '@/server/contracts/email-templates';
import { decryptContractOutboxToken, hashContractToken } from '@/server/contracts/token';
import {
  renderQuestionnaireSentEmail,
  renderQuestionnaireReminderEmail,
  renderQuestionnaireSubmittedClientEmail,
  renderQuestionnaireSubmittedOwnerEmail,
  getQuestionnaireEmailHeaders,
} from '@/server/questionnaires/email-templates';
import { decryptQuestionnaireToken, hashQuestionnaireToken } from '@/server/questionnaires/token';
import { getAcceptedProposalForProject } from '@/server/proposals/accepted-summary';

export interface EmailOutboxBatchOptions {
  batchSize?: number;
  dbClient?: DbClient;
  transporter?: Transporter;
  backoffOptions?: BackoffOptions;
  signal?: AbortSignal;
}

export interface EmailOutboxBatchResult {
  batchSize: number;
  processedCount: number;
  sentCount: number;
  suppressedCount: number;
  failedCount: number;
}

/**
 * Worker job processor for transactional email outbox (TASK-0030).
 * Processes batches of PENDING outbox items, enforces anti-abuse caps,
 * renders plain-text templates, sends via SMTP, and records audit events.
 */
export async function processEmailOutboxBatch(
  options: EmailOutboxBatchOptions = {},
): Promise<EmailOutboxBatchResult> {
  const dbClient = options.dbClient ?? defaultDb;
  const batchSize = options.batchSize ?? 20;

  const batch = await fetchPendingEmailOutboxBatch(batchSize, dbClient);
  if (batch.length === 0) {
    return {
      batchSize: 0,
      processedCount: 0,
      sentCount: 0,
      suppressedCount: 0,
      failedCount: 0,
    };
  }

  let processedCount = 0;
  let sentCount = 0;
  let suppressedCount = 0;
  let failedCount = 0;

  for (const item of batch) {
    if (options.signal?.aborted) {
      break;
    }

    processedCount += 1;

    try {
      await markEmailOutboxProcessing(item.id, dbClient);

      // Branch 0: Delegated workflow automation emails (TASK-0100 / AC-1, AC-2)
      if (item.kind === 'automation_email') {
        const res = await processAutomationEmailOutboxItem(dbClient, item, {
          transporter: options.transporter,
          backoffOptions: options.backoffOptions,
        });
        if (res.outcome === 'sent') {
          sentCount += 1;
        } else if (res.outcome === 'suppressed') {
          suppressedCount += 1;
        } else {
          failedCount += 1;
        }
        continue;
      }

      // Branch 0b: Delegated client portal emails (TASK-0110 / AC-1)
      if (
        item.kind === 'portal_invite' ||
        item.kind === 'portal_magic_link' ||
        item.kind === 'portal_message_client' ||
        item.kind === 'portal_message_owner'
      ) {
        const res = await processPortalEmailOutboxItem(dbClient, item, {
          transporter: options.transporter,
          backoffOptions: options.backoffOptions,
        });
        if (res.outcome === 'sent') {
          sentCount += 1;
        } else if (res.outcome === 'suppressed') {
          suppressedCount += 1;
        } else {
          failedCount += 1;
        }
        continue;
      }

      // Branch A: Appointment transactional emails (TASK-0041 / AC-5, AC-6, AC-8)
      if (item.kind === 'appointment_confirmation' || item.kind === 'appointment_cancellation') {
        if (!item.appointmentId) {
          await deleteEmailOutboxItem(item.id, dbClient);
          suppressedCount += 1;
          continue;
        }

        const [appointment] = await dbClient
          .select()
          .from(appointments)
          .where(eq(appointments.id, item.appointmentId))
          .limit(1);

        if (!appointment) {
          await deleteEmailOutboxItem(item.id, dbClient);
          suppressedCount += 1;
          continue;
        }

        // If erased before delivery, suppress sending
        if (
          appointment.attendeeEmail.endsWith('@redacted.local') ||
          appointment.attendeeName === 'Erased Attendee'
        ) {
          await deleteEmailOutboxItem(item.id, dbClient);
          suppressedCount += 1;
          continue;
        }

        let studioName = 'Photo Studio';
        let defaultLocale = 'en';
        try {
          const settings = await getStudioSettings(dbClient);
          studioName = settings.studio_name;
          defaultLocale = settings.default_locale;
        } catch {
          studioName = 'Photo Studio';
        }

        const recipientEmail = item.recipient ?? appointment.attendeeEmail;
        if (!recipientEmail) {
          await deleteEmailOutboxItem(item.id, dbClient);
          suppressedCount += 1;
          continue;
        }

        let locale = defaultLocale;
        if (appointment.clientId) {
          const [cl] = await dbClient
            .select({ preferredLocale: clients.preferredLocale })
            .from(clients)
            .where(eq(clients.id, appointment.clientId))
            .limit(1);
          if (cl?.preferredLocale) locale = cl.preferredLocale;
        } else if (appointment.leadId) {
          const [ld] = await dbClient
            .select({ locale: leads.locale })
            .from(leads)
            .where(eq(leads.id, appointment.leadId))
            .limit(1);
          if (ld?.locale) locale = ld.locale;
        }

        const rendered =
          item.kind === 'appointment_confirmation'
            ? renderAppointmentConfirmationEmail({ appointment, studioName, locale })
            : renderAppointmentCancellationEmail({ appointment, studioName, locale });

        const headers = getAppointmentEmailHeaders();

        try {
          await sendEmail({
            to: { address: recipientEmail },
            subject: rendered.subject,
            text: rendered.text,
            headers,
            transporter: options.transporter,
          });

          await deleteEmailOutboxItem(item.id, dbClient);

          // AC-8: Log appointment ID and outbox ID only, never recipient email or attendee notes
          logger.info(
            {
              appointmentId: appointment.id,
              outboxId: item.id,
              kind: item.kind,
            },
            'Appointment transactional email sent successfully',
          );

          sentCount += 1;
        } catch (err) {
          failedCount += 1;
          const newAttempts = item.attempts + 1;
          const isTerminal = isTerminalRetry(newAttempts);
          const nextAttemptAt = calculateNextAttemptDate(newAttempts, options.backoffOptions);

          const rawMsg = err instanceof Error ? err.message : String(err);
          const errorClass = err instanceof Error ? err.constructor.name : 'Error';
          const sanitizedError = sanitizeOutboxError(rawMsg, errorClass);

          // AC-8: Log appointment ID and outbox ID only, never recipient email or attendee notes
          logger.warn(
            {
              outboxId: item.id,
              appointmentId: appointment.id,
              attempts: newAttempts,
              isTerminal,
              errorClass,
            },
            'Appointment transactional email sending failed',
          );

          await updateEmailOutboxRetry(
            item.id,
            newAttempts,
            nextAttemptAt,
            sanitizedError,
            isTerminal,
            dbClient,
          );
        }

        continue;
      }

      // Branch B: Proposal transactional emails (TASK-0060 / AC-1, AC-2, AC-4)
      if (
        item.kind === 'proposal_sent' ||
        item.kind === 'proposal_accepted_client' ||
        item.kind === 'proposal_accepted_owner'
      ) {
        if (!item.proposalId) {
          await deleteEmailOutboxItem(item.id, dbClient);
          suppressedCount += 1;
          continue;
        }

        const [proposal] = await dbClient
          .select()
          .from(proposals)
          .where(eq(proposals.id, item.proposalId))
          .limit(1);

        if (!proposal) {
          await deleteEmailOutboxItem(item.id, dbClient);
          suppressedCount += 1;
          continue;
        }

        // Suppress proposal_sent delivery if token is revoked or proposal is no longer in 'sent' status (I1-S02 / ASVS V2.2.1)
        if (
          item.kind === 'proposal_sent' &&
          (proposal.tokenRevokedAt !== null || proposal.status !== 'sent')
        ) {
          logger.info(
            {
              outboxId: item.id,
              proposalId: proposal.id,
              status: proposal.status,
              isRevoked: proposal.tokenRevokedAt !== null,
            },
            'Suppressing proposal_sent email for revoked or non-sent proposal',
          );
          await deleteEmailOutboxItem(item.id, dbClient);
          suppressedCount += 1;
          continue;
        }

        // Suppress proposal_accepted_* if proposal is no longer in 'accepted' status
        if (
          (item.kind === 'proposal_accepted_client' || item.kind === 'proposal_accepted_owner') &&
          proposal.status !== 'accepted'
        ) {
          logger.info(
            {
              outboxId: item.id,
              proposalId: proposal.id,
              status: proposal.status,
            },
            'Suppressing proposal_accepted email for non-accepted proposal',
          );
          await deleteEmailOutboxItem(item.id, dbClient);
          suppressedCount += 1;
          continue;
        }

        const [clientRow] = await dbClient
          .select()
          .from(clients)
          .where(eq(clients.id, proposal.clientId))
          .limit(1);

        let studioName = 'Photo Studio';
        let defaultLocale = 'en';
        try {
          const settings = await getStudioSettings(dbClient);
          studioName = settings.studio_name;
          defaultLocale = settings.default_locale;
        } catch {
          studioName = 'Photo Studio';
        }

        const clientLocale = clientRow?.preferredLocale ?? defaultLocale;
        const baseUrl = process.env.NEXT_PUBLIC_APP_URL ?? 'http://localhost:3000';

        let recipientEmail: string | null | undefined = item.recipient;
        if (!recipientEmail) {
          if (item.kind === 'proposal_sent') {
            const [contact] = await dbClient
              .select({ email: clientContacts.email })
              .from(clientContacts)
              .where(eq(clientContacts.clientId, proposal.clientId))
              .orderBy(desc(clientContacts.isPrimary), asc(clientContacts.createdAt))
              .limit(1);
            recipientEmail = contact?.email;
          } else if (item.kind === 'proposal_accepted_client') {
            if (proposal.acceptedByEmail) {
              recipientEmail = proposal.acceptedByEmail;
            } else {
              const [contact] = await dbClient
                .select({ email: clientContacts.email })
                .from(clientContacts)
                .where(eq(clientContacts.clientId, proposal.clientId))
                .orderBy(desc(clientContacts.isPrimary), asc(clientContacts.createdAt))
                .limit(1);
              recipientEmail = contact?.email;
            }
          } else {
            recipientEmail = process.env.SMTP_FROM ?? 'owner@example.org';
          }
        }

        if (!recipientEmail) {
          await deleteEmailOutboxItem(item.id, dbClient);
          suppressedCount += 1;
          continue;
        }

        let rendered;
        if (item.kind === 'proposal_sent') {
          const payload = item.payload as { token?: string; tokenUrl?: string } | null | undefined;
          const payloadToken = payload?.token;
          const payloadTokenUrl = payload?.tokenUrl;
          rendered = renderProposalSentEmail({
            proposal: {
              id: proposal.id,
              title: proposal.title,
              totalMinor: proposal.totalMinor,
              currency: proposal.currency,
              validUntil: proposal.validUntil,
              token: payloadToken,
              tokenUrl: payloadTokenUrl,
            },
            clientName: clientRow?.displayName ?? 'Client',
            studioName,
            locale: clientLocale,
            baseUrl,
          });
        } else if (item.kind === 'proposal_accepted_client') {
          const summary = await getAcceptedProposalForProject(proposal.projectId, dbClient);
          rendered = renderProposalAcceptedClientEmail({
            proposal: {
              id: proposal.id,
              title: proposal.title,
              packageName: summary?.packageName,
              includedItems: summary?.includedItems,
              selectedAddons: summary?.selectedAddons,
              totalMinor: proposal.totalMinor,
              currency: proposal.currency,
            },
            clientName: proposal.acceptedByName ?? clientRow?.displayName ?? 'Client',
            studioName,
            locale: clientLocale,
          });
        } else {
          // proposal_accepted_owner
          const summary = await getAcceptedProposalForProject(proposal.projectId, dbClient);
          rendered = renderProposalAcceptedOwnerEmail({
            proposal: {
              id: proposal.id,
              projectId: proposal.projectId,
              title: proposal.title,
              packageName: summary?.packageName,
              totalMinor: proposal.totalMinor,
              currency: proposal.currency,
              acceptedByName: proposal.acceptedByName,
              acceptedByEmail: proposal.acceptedByEmail,
            },
            clientName: clientRow?.displayName ?? 'Client',
            studioName,
            locale: defaultLocale,
            baseUrl,
          });
        }

        const headers = getProposalEmailHeaders();

        try {
          await sendEmail({
            to: { address: recipientEmail },
            subject: rendered.subject,
            text: rendered.text,
            html: rendered.html,
            headers,
            transporter: options.transporter,
          });

          await deleteEmailOutboxItem(item.id, dbClient);

          logger.info(
            {
              proposalId: proposal.id,
              outboxId: item.id,
              kind: item.kind,
            },
            'Proposal transactional email sent successfully',
          );

          sentCount += 1;
        } catch (err) {
          failedCount += 1;
          const newAttempts = item.attempts + 1;
          const isTerminal = isTerminalRetry(newAttempts);
          const nextAttemptAt = calculateNextAttemptDate(newAttempts, options.backoffOptions);

          const rawMsg = err instanceof Error ? err.message : String(err);
          const errorClass = err instanceof Error ? err.constructor.name : 'Error';
          const sanitizedError = sanitizeOutboxError(rawMsg, errorClass);

          logger.warn(
            {
              outboxId: item.id,
              proposalId: proposal.id,
              attempts: newAttempts,
              isTerminal,
              errorClass,
            },
            'Proposal transactional email sending failed',
          );

          await updateEmailOutboxRetry(
            item.id,
            newAttempts,
            nextAttemptAt,
            sanitizedError,
            isTerminal,
            dbClient,
          );
        }

        continue;
      }

      // Branch C: Contract transactional emails (TASK-0068 / AC-4)
      if (
        item.kind === 'contract_sent' ||
        item.kind === 'contract_reminder' ||
        item.kind === 'contract_signed_client' ||
        item.kind === 'contract_signed_owner'
      ) {
        if (!item.contractId) {
          await deleteEmailOutboxItem(item.id, dbClient);
          suppressedCount += 1;
          continue;
        }

        const [contract] = await dbClient
          .select()
          .from(contracts)
          .where(eq(contracts.id, item.contractId))
          .limit(1);

        if (!contract) {
          await deleteEmailOutboxItem(item.id, dbClient);
          suppressedCount += 1;
          continue;
        }

        // Suppress contract_sent / contract_reminder if token is revoked or contract is no longer in 'sent' status
        if (
          (item.kind === 'contract_sent' || item.kind === 'contract_reminder') &&
          (contract.tokenRevokedAt !== null || contract.status !== 'sent')
        ) {
          logger.info(
            {
              outboxId: item.id,
              contractId: contract.id,
              status: contract.status,
              isRevoked: contract.tokenRevokedAt !== null,
            },
            'Suppressing contract email for revoked or non-sent contract',
          );
          await deleteEmailOutboxItem(item.id, dbClient);
          suppressedCount += 1;
          continue;
        }

        if (item.kind === 'contract_signed_client' && contract.status !== 'signed') {
          logger.info(
            {
              outboxId: item.id,
              contractId: contract.id,
              status: contract.status,
            },
            'Suppressing contract_signed_client email for non-signed contract',
          );
          await deleteEmailOutboxItem(item.id, dbClient);
          suppressedCount += 1;
          continue;
        }

        if (
          item.kind === 'contract_signed_owner' &&
          contract.status !== 'signed' &&
          contract.status !== 'signed_by_client'
        ) {
          logger.info(
            {
              outboxId: item.id,
              contractId: contract.id,
              status: contract.status,
            },
            'Suppressing contract_signed_owner email for non-signed contract',
          );
          await deleteEmailOutboxItem(item.id, dbClient);
          suppressedCount += 1;
          continue;
        }

        const payload = item.payload as
          { encryptedToken?: unknown; countersignaturePending?: unknown } | null | undefined;

        if (
          item.kind === 'contract_signed_owner' &&
          payload?.countersignaturePending === true &&
          contract.status !== 'signed_by_client'
        ) {
          logger.info(
            {
              outboxId: item.id,
              contractId: contract.id,
              status: contract.status,
            },
            'Suppressing stale countersignaturePending contract_signed_owner email',
          );
          await deleteEmailOutboxItem(item.id, dbClient);
          suppressedCount += 1;
          continue;
        }

        let decryptedToken: string | null = null;
        if (typeof payload?.encryptedToken === 'string' && payload.encryptedToken.length > 0) {
          try {
            decryptedToken = await decryptContractOutboxToken(payload.encryptedToken);
          } catch {
            logger.warn(
              {
                outboxId: item.id,
                contractId: contract.id,
                kind: item.kind,
              },
              'Failed to decrypt contract outbox token; suppressing delivery',
            );
            await deleteEmailOutboxItem(item.id, dbClient);
            suppressedCount += 1;
            continue;
          }
        }

        // Suppress stale token-bearing emails whose encrypted token no longer matches active contract.tokenHash
        if (
          (item.kind === 'contract_sent' || item.kind === 'contract_reminder') &&
          decryptedToken !== null &&
          hashContractToken(decryptedToken) !== contract.tokenHash
        ) {
          logger.info(
            {
              outboxId: item.id,
              contractId: contract.id,
              kind: item.kind,
            },
            'Suppressing stale contract email whose token hash is superseded',
          );
          await deleteEmailOutboxItem(item.id, dbClient);
          suppressedCount += 1;
          continue;
        }

        const [clientRow] = await dbClient
          .select()
          .from(clients)
          .where(eq(clients.id, contract.clientId))
          .limit(1);

        let studioName = 'Photo Studio';
        let defaultLocale = 'en';
        try {
          const settings = await getStudioSettings(dbClient);
          studioName = settings.studio_name;
          defaultLocale = settings.default_locale;
        } catch {
          studioName = 'Photo Studio';
        }

        const effectiveLocale =
          item.kind === 'contract_signed_owner'
            ? defaultLocale
            : contract.locale.trim()
              ? contract.locale
              : (clientRow?.preferredLocale ?? defaultLocale);
        const baseUrl = process.env.NEXT_PUBLIC_APP_URL ?? 'http://localhost:3000';

        let recipientEmail: string | null | undefined = item.recipient;
        if (!recipientEmail) {
          if (item.kind === 'contract_signed_owner') {
            const [ownerRow] = await dbClient
              .select({ email: user.email })
              .from(user)
              .where(eq(user.role, 'owner'))
              .limit(1);
            recipientEmail = ownerRow?.email ?? process.env.SMTP_FROM ?? 'owner@example.org';
          } else if (item.kind === 'contract_signed_client' && contract.clientSignerEmail) {
            recipientEmail = contract.clientSignerEmail;
          } else {
            const [contact] = await dbClient
              .select({ email: clientContacts.email })
              .from(clientContacts)
              .where(eq(clientContacts.clientId, contract.clientId))
              .orderBy(desc(clientContacts.isPrimary), asc(clientContacts.createdAt))
              .limit(1);
            recipientEmail = contact?.email;
          }
        }

        if (!recipientEmail || recipientEmail.endsWith('@redacted.local')) {
          await deleteEmailOutboxItem(item.id, dbClient);
          suppressedCount += 1;
          continue;
        }

        const clientName =
          contract.clientSignerName ??
          clientRow?.displayName ??
          (effectiveLocale === 'de' ? 'Kunde' : 'Client');

        let rendered;
        if (item.kind === 'contract_sent') {
          rendered = renderContractSentEmail({
            contract: {
              id: contract.id,
              contractNumber: contract.contractNumber,
              title: contract.title,
              validUntil: contract.validUntil,
              token: decryptedToken,
            },
            clientName,
            studioName,
            locale: effectiveLocale,
            baseUrl,
          });
        } else if (item.kind === 'contract_reminder') {
          rendered = renderContractReminderEmail({
            contract: {
              id: contract.id,
              contractNumber: contract.contractNumber,
              title: contract.title,
              validUntil: contract.validUntil,
              token: decryptedToken,
            },
            clientName,
            studioName,
            locale: effectiveLocale,
            baseUrl,
          });
        } else if (item.kind === 'contract_signed_client') {
          rendered = renderContractSignedClientEmail({
            contract: {
              id: contract.id,
              contractNumber: contract.contractNumber,
              title: contract.title,
              signedAt: contract.studioSignedAt ?? contract.clientSignedAt,
              token: decryptedToken,
            },
            clientName,
            studioName,
            locale: effectiveLocale,
            baseUrl,
          });
        } else {
          const countersignaturePending =
            contract.status === 'signed_by_client' || payload?.countersignaturePending === true;
          rendered = renderContractSignedOwnerEmail({
            contract: {
              id: contract.id,
              projectId: contract.projectId,
              contractNumber: contract.contractNumber,
              title: contract.title,
              status: contract.status,
            },
            countersignaturePending,
            clientName,
            studioName,
            locale: effectiveLocale,
            baseUrl,
          });
        }

        const headers = getContractEmailHeaders();

        try {
          await sendEmail({
            to: { address: recipientEmail },
            subject: rendered.subject,
            text: rendered.text,
            html: rendered.html,
            headers,
            transporter: options.transporter,
          });

          await deleteEmailOutboxItem(item.id, dbClient);

          logger.info(
            {
              contractId: contract.id,
              outboxId: item.id,
              kind: item.kind,
            },
            'Contract transactional email sent successfully',
          );

          sentCount += 1;
        } catch (err) {
          failedCount += 1;
          const newAttempts = item.attempts + 1;
          const isTerminal = isTerminalRetry(newAttempts);
          const nextAttemptAt = calculateNextAttemptDate(newAttempts, options.backoffOptions);

          const rawMsg = err instanceof Error ? err.message : String(err);
          const errorClass = err instanceof Error ? err.constructor.name : 'Error';
          const sanitizedError = sanitizeOutboxError(rawMsg, errorClass);

          logger.warn(
            {
              outboxId: item.id,
              contractId: contract.id,
              attempts: newAttempts,
              isTerminal,
              errorClass,
            },
            'Contract transactional email sending failed',
          );

          await updateEmailOutboxRetry(
            item.id,
            newAttempts,
            nextAttemptAt,
            sanitizedError,
            isTerminal,
            dbClient,
          );
        }

        continue;
      }

      // Branch D: Questionnaire transactional emails (TASK-0080 / AC-2)
      if (
        item.kind === 'questionnaire_sent' ||
        item.kind === 'questionnaire_reminder' ||
        item.kind === 'questionnaire_submitted_client' ||
        item.kind === 'questionnaire_submitted_owner'
      ) {
        if (!item.questionnaireId) {
          await deleteEmailOutboxItem(item.id, dbClient);
          suppressedCount += 1;
          continue;
        }

        const [questionnaire] = await dbClient
          .select({
            id: questionnaires.id,
            projectId: questionnaires.projectId,
            clientId: questionnaires.clientId,
            title: questionnaires.title,
            locale: questionnaires.locale,
            status: questionnaires.status,
            dueAt: questionnaires.dueAt,
            validUntil: questionnaires.validUntil,
            submittedAt: questionnaires.submittedAt,
            tokenHash: questionnaires.tokenHash,
            tokenEncrypted: questionnaires.tokenEncrypted,
            tokenRevokedAt: questionnaires.tokenRevokedAt,
          })
          .from(questionnaires)
          .where(eq(questionnaires.id, item.questionnaireId))
          .limit(1);

        if (!questionnaire) {
          await deleteEmailOutboxItem(item.id, dbClient);
          suppressedCount += 1;
          continue;
        }

        const nowMs = Date.now();
        const isExpired =
          questionnaire.status === 'expired' ||
          (questionnaire.validUntil !== null && questionnaire.validUntil.getTime() <= nowMs);

        // Suppress sent/reminder emails if revoked, expired, archived, draft, or already completed
        if (
          (item.kind === 'questionnaire_sent' || item.kind === 'questionnaire_reminder') &&
          (questionnaire.tokenRevokedAt !== null ||
            isExpired ||
            (questionnaire.status !== 'sent' && questionnaire.status !== 'in_progress'))
        ) {
          logger.info(
            {
              outboxId: item.id,
              questionnaireId: questionnaire.id,
              status: questionnaire.status,
              isRevoked: questionnaire.tokenRevokedAt !== null,
              isExpired,
            },
            'Suppressing questionnaire email for revoked, expired, archived, or non-active questionnaire',
          );
          await deleteEmailOutboxItem(item.id, dbClient);
          suppressedCount += 1;
          continue;
        }

        // Suppress submission notifications if questionnaire is not in 'completed' status
        if (
          (item.kind === 'questionnaire_submitted_client' ||
            item.kind === 'questionnaire_submitted_owner') &&
          questionnaire.status !== 'completed'
        ) {
          logger.info(
            {
              outboxId: item.id,
              questionnaireId: questionnaire.id,
              status: questionnaire.status,
            },
            'Suppressing questionnaire submission email for non-completed questionnaire',
          );
          await deleteEmailOutboxItem(item.id, dbClient);
          suppressedCount += 1;
          continue;
        }

        let decryptedToken: string | null = null;
        if (
          questionnaire.tokenRevokedAt === null &&
          typeof questionnaire.tokenEncrypted === 'string' &&
          questionnaire.tokenEncrypted.length > 0
        ) {
          try {
            const candidateToken = await decryptQuestionnaireToken(questionnaire.tokenEncrypted);
            if (hashQuestionnaireToken(candidateToken) === questionnaire.tokenHash) {
              decryptedToken = candidateToken;
            }
          } catch {
            decryptedToken = null;
          }
        }

        if (
          (item.kind === 'questionnaire_sent' || item.kind === 'questionnaire_reminder') &&
          decryptedToken === null
        ) {
          logger.warn(
            {
              outboxId: item.id,
              questionnaireId: questionnaire.id,
              kind: item.kind,
            },
            'Active questionnaire token unavailable or mismatched; suppressing delivery',
          );
          await deleteEmailOutboxItem(item.id, dbClient);
          suppressedCount += 1;
          continue;
        }

        const [clientRow] = await dbClient
          .select({
            id: clients.id,
            displayName: clients.displayName,
            preferredLocale: clients.preferredLocale,
          })
          .from(clients)
          .where(eq(clients.id, questionnaire.clientId))
          .limit(1);

        const [projectRow] = await dbClient
          .select({ title: projects.title })
          .from(projects)
          .where(eq(projects.id, questionnaire.projectId))
          .limit(1);

        let studioName = 'Photo Studio';
        let defaultLocale = 'en';
        try {
          const settings = await getStudioSettings(dbClient);
          studioName = settings.studio_name;
          defaultLocale = settings.default_locale;
        } catch {
          studioName = 'Photo Studio';
        }

        const effectiveLocale =
          item.kind === 'questionnaire_submitted_owner'
            ? defaultLocale
            : questionnaire.locale.trim()
              ? questionnaire.locale
              : (clientRow?.preferredLocale ?? defaultLocale);
        const baseUrl = process.env.NEXT_PUBLIC_APP_URL ?? 'http://localhost:3000';

        let recipientEmail: string | null | undefined = item.recipient;
        if (!recipientEmail) {
          if (item.kind === 'questionnaire_submitted_owner') {
            const [ownerRow] = await dbClient
              .select({ email: user.email })
              .from(user)
              .where(eq(user.role, 'owner'))
              .limit(1);
            recipientEmail = ownerRow?.email ?? process.env.SMTP_FROM ?? 'owner@example.org';
          } else {
            const [contact] = await dbClient
              .select({ email: clientContacts.email })
              .from(clientContacts)
              .where(eq(clientContacts.clientId, questionnaire.clientId))
              .orderBy(desc(clientContacts.isPrimary), asc(clientContacts.createdAt))
              .limit(1);
            recipientEmail = contact?.email;
          }
        }

        if (!recipientEmail || recipientEmail.endsWith('@redacted.local')) {
          await deleteEmailOutboxItem(item.id, dbClient);
          suppressedCount += 1;
          continue;
        }

        const clientName =
          clientRow?.displayName ?? (effectiveLocale === 'de' ? 'Kunde' : 'Client');

        let rendered;
        if (item.kind === 'questionnaire_sent') {
          rendered = renderQuestionnaireSentEmail({
            questionnaire: {
              id: questionnaire.id,
              title: questionnaire.title,
              projectTitle: projectRow?.title ?? null,
              dueAt: questionnaire.dueAt,
              validUntil: questionnaire.validUntil,
              token: decryptedToken,
            },
            clientName,
            studioName,
            locale: effectiveLocale,
            baseUrl,
          });
        } else if (item.kind === 'questionnaire_reminder') {
          rendered = renderQuestionnaireReminderEmail({
            questionnaire: {
              id: questionnaire.id,
              title: questionnaire.title,
              projectTitle: projectRow?.title ?? null,
              dueAt: questionnaire.dueAt,
              validUntil: questionnaire.validUntil,
              token: decryptedToken,
            },
            clientName,
            studioName,
            locale: effectiveLocale,
            baseUrl,
          });
        } else if (item.kind === 'questionnaire_submitted_client') {
          rendered = renderQuestionnaireSubmittedClientEmail({
            questionnaire: {
              id: questionnaire.id,
              title: questionnaire.title,
              projectTitle: projectRow?.title ?? null,
              submittedAt: questionnaire.submittedAt,
              token: decryptedToken,
            },
            clientName,
            studioName,
            locale: effectiveLocale,
            baseUrl,
          });
        } else {
          rendered = renderQuestionnaireSubmittedOwnerEmail({
            questionnaire: {
              id: questionnaire.id,
              projectId: questionnaire.projectId,
              title: questionnaire.title,
              projectTitle: projectRow?.title ?? null,
              submittedAt: questionnaire.submittedAt,
            },
            clientName,
            studioName,
            locale: effectiveLocale,
            baseUrl,
          });
        }

        const headers = getQuestionnaireEmailHeaders();

        try {
          await sendEmail({
            to: { address: recipientEmail },
            subject: rendered.subject,
            text: rendered.text,
            html: rendered.html,
            headers,
            transporter: options.transporter,
          });

          await deleteEmailOutboxItem(item.id, dbClient);

          logger.info(
            {
              questionnaireId: questionnaire.id,
              outboxId: item.id,
              kind: item.kind,
            },
            'Questionnaire transactional email sent successfully',
          );

          sentCount += 1;
        } catch (err) {
          failedCount += 1;
          const newAttempts = item.attempts + 1;
          const isTerminal = isTerminalRetry(newAttempts);
          const nextAttemptAt = calculateNextAttemptDate(newAttempts, options.backoffOptions);

          const rawMsg = err instanceof Error ? err.message : String(err);
          const errorClass = err instanceof Error ? err.constructor.name : 'Error';
          const sanitizedError = sanitizeOutboxError(rawMsg, errorClass);

          logger.warn(
            {
              outboxId: item.id,
              questionnaireId: questionnaire.id,
              attempts: newAttempts,
              isTerminal,
              errorClass,
            },
            'Questionnaire transactional email sending failed',
          );

          await updateEmailOutboxRetry(
            item.id,
            newAttempts,
            nextAttemptAt,
            sanitizedError,
            isTerminal,
            dbClient,
          );
        }

        continue;
      }

      // Branch E: Lead auto-reply
      if (!item.leadId) {
        await deleteEmailOutboxItem(item.id, dbClient);
        suppressedCount += 1;
        continue;
      }

      // 1. Resolve lead details
      const lead = await getLeadById(item.leadId, dbClient);

      // AC-11: If lead row is missing (deleted), cleanly delete outbox row without sending
      if (!lead) {
        await deleteEmailOutboxItem(item.id, dbClient);
        suppressedCount += 1;
        continue;
      }

      // If lead was already converted before sending, suppress and delete outbox
      if (lead.status === 'converted') {
        await updateLeadAutoReplyStatus(lead.id, 'suppressed', dbClient);
        await deleteEmailOutboxItem(item.id, dbClient);
        suppressedCount += 1;
        continue;
      }

      // 2. Anti-abuse cap checks (AC-7, AC-8)
      const emailNormalized = lead.emailNormalized ?? lead.email?.trim().toLowerCase() ?? '';
      const emailHash = crypto.createHash('sha256').update(emailNormalized).digest('hex');

      const recipientKey = `auto_reply_recipient:${emailHash}`;
      const globalKey = 'auto_reply_global';

      // Per-recipient cap: 1 per 24 hours (86,400,000 ms)
      const recipientCap = await checkRateLimit(recipientKey, 1, 24 * 60 * 60 * 1000, dbClient);

      // Instance-wide cap: 30 per 1 hour (3,600,000 ms)
      const globalCap = await checkRateLimit(globalKey, 30, 60 * 60 * 1000, dbClient);

      if (!recipientCap.allowed || !globalCap.allowed) {
        // Suppress sending
        await updateLeadAutoReplyStatus(lead.id, 'suppressed', dbClient);
        await deleteEmailOutboxItem(item.id, dbClient);

        await audit(
          {
            action: 'lead.auto_reply.suppressed',
            actorType: 'system',
            actorId: 'email-outbox-worker',
            targetType: 'lead',
            targetId: lead.id,
            outcome: 'success',
            metadata: {
              reason: 'rate_limited',
            },
          },
          dbClient,
        );

        logger.info(
          {
            leadId: lead.id,
            outboxId: item.id,
            recipientAllowed: recipientCap.allowed,
            globalAllowed: globalCap.allowed,
          },
          'Lead auto-reply suppressed due to rate limit cap',
        );

        suppressedCount += 1;
        continue;
      }

      // 3. Resolve studio settings & notice version for rendering
      let studioName = 'Photo Studio';
      try {
        const settings = await getStudioSettings(dbClient);
        studioName = settings.studio_name;
      } catch {
        studioName = 'Photo Studio';
      }

      let privacyPolicyUrl = '';
      if (lead.noticeVersionId) {
        const [noticeVersion] = await dbClient
          .select({ privacyPolicyUrl: inquiryFormNoticeVersions.privacyPolicyUrl })
          .from(inquiryFormNoticeVersions)
          .where(eq(inquiryFormNoticeVersions.id, lead.noticeVersionId))
          .limit(1);

        privacyPolicyUrl = noticeVersion?.privacyPolicyUrl ?? '';
      }

      // 4. Render plain-text template (AC-1, AC-2, AC-4)
      const { subject, text } = renderAutoReplyEmail({
        locale: lead.locale,
        studioName,
        privacyPolicyUrl,
      });

      // 5. Send plain-text email with RFC 3834 headers (AC-3, AC-13)
      if (!lead.email) {
        await deleteEmailOutboxItem(item.id, dbClient);
        await updateLeadAutoReplyStatus(lead.id, 'failed', dbClient);
        continue;
      }

      try {
        await sendEmail({
          to: { address: lead.email },
          subject,
          text,
          headers: {
            'Auto-Submitted': 'auto-replied',
            'X-Auto-Response-Suppress': 'All',
          },
          transporter: options.transporter,
        });

        // 6. On send success: consume caps, delete outbox, set sent status, audit
        await consumeRateLimit(recipientKey, 1, 24 * 60 * 60 * 1000, dbClient);
        await consumeRateLimit(globalKey, 30, 60 * 60 * 1000, dbClient);

        await deleteEmailOutboxItem(item.id, dbClient);
        await updateLeadAutoReplyStatus(lead.id, 'sent', dbClient);

        await audit(
          {
            action: 'lead.auto_reply.sent',
            actorType: 'system',
            actorId: 'email-outbox-worker',
            targetType: 'lead',
            targetId: lead.id,
            outcome: 'success',
            metadata: {},
          },
          dbClient,
        );

        sentCount += 1;
      } catch (err) {
        // 7. On send failure: retry with backoff or mark FAILED (AC-9, AC-10)
        failedCount += 1;
        const newAttempts = item.attempts + 1;
        const isTerminal = isTerminalRetry(newAttempts);
        const nextAttemptAt = calculateNextAttemptDate(newAttempts, options.backoffOptions);

        const rawMsg = err instanceof Error ? err.message : String(err);
        const errorClass = err instanceof Error ? err.constructor.name : 'Error';
        const sanitizedError = sanitizeOutboxError(rawMsg, errorClass);

        logger.warn(
          {
            outboxId: item.id,
            leadId: lead.id,
            attempts: newAttempts,
            isTerminal,
            errorClass,
          },
          'Auto-reply SMTP sending failed',
        );

        if (isTerminal) {
          // Terminal failure: status = FAILED, lead auto_reply_status = failed (AC-10)
          await updateEmailOutboxRetry(
            item.id,
            newAttempts,
            nextAttemptAt,
            sanitizedError,
            true,
            dbClient,
          );
          await updateLeadAutoReplyStatus(lead.id, 'failed', dbClient);
          await audit(
            {
              action: 'lead.auto_reply.failed',
              actorType: 'system',
              actorId: 'email-outbox-worker',
              targetType: 'lead',
              targetId: lead.id,
              outcome: 'failure',
              metadata: {
                reason: errorClass,
              },
            },
            dbClient,
          );
        } else {
          // Retryable failure: lead remains queued (AC-9)
          await updateEmailOutboxRetry(
            item.id,
            newAttempts,
            nextAttemptAt,
            sanitizedError,
            false,
            dbClient,
          );
        }
      }
    } catch (unexpectedErr) {
      logger.error(
        {
          outboxId: item.id,
          error: unexpectedErr instanceof Error ? unexpectedErr.message : String(unexpectedErr),
        },
        'Unexpected error processing email outbox item',
      );
      failedCount += 1;
    }
  }

  return {
    batchSize: batch.length,
    processedCount,
    sentCount,
    suppressedCount,
    failedCount,
  };
}
