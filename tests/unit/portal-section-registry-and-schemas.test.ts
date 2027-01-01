import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('server-only', () => ({}));

import type { DbClient } from '@/server/db/client';
import {
  registerPortalExtensionProvider,
  getPortalExtensionSummaries,
  getRegisteredPortalExtensionProviders,
  resetPortalExtensionRegistry,
  type PortalExtensionProvider,
  type PortalSectionContext,
} from '@/server/portal/section-registry';
import {
  sanitizePortalMessageBody,
  rotatePortalLinkSchema,
  updatePortalLinkSettingsSchema,
  sendOwnerPortalMessageSchema,
  sendPortalMessageSchema,
  requestMagicLinkSchema,
  exchangePortalMagicLinkSchema,
  markPortalMessagesReadByClientSchema,
  portalAcceptProposalSchema,
  portalSignContractSchema,
  portalSaveQuestionnaireDraftSchema,
  portalSubmitQuestionnaireSchema,
} from '@/server/portal/schema';

const VALID_UUID_A = '0195b6c0-0000-7000-8000-000000000001';
const VALID_UUID_B = '0195b6c0-0000-7000-8000-000000000002';
const VALID_UUID_C = '0195b6c0-0000-7000-8000-000000000003';

describe('TASK-0109 Unit: Portal Extension Registry & Strict Schemas (AC-3, AC-5)', () => {
  beforeEach(() => {
    resetPortalExtensionRegistry();
  });

  describe('AC-5: PortalExtensionProvider registry', () => {
    const baseCtx: PortalSectionContext = {
      projectId: VALID_UUID_A,
      clientId: VALID_UUID_B,
      portalLinkId: VALID_UUID_C,
      locale: 'en',
      accessMode: 'token',
      assetBasePath: '/api/public/portal/test-token',
    };

    const dummyDb = {} as DbClient;

    it('AC-5: returns only active providers with hasContent: true', async () => {
      const galleryProvider: PortalExtensionProvider = {
        id: 'gallery',
        getSummary: (ctx) =>
          Promise.resolve({
            id: 'gallery',
            hasContent: true,
            badgeCount: ctx.projectId === VALID_UUID_A ? 3 : 0,
            labelKey: 'portal.sections.gallery',
          }),
      };
      const emptyInvoicesProvider: PortalExtensionProvider = {
        id: 'invoices',
        getSummary: () =>
          Promise.resolve({
            id: 'invoices',
            hasContent: false,
            badgeCount: 0,
            labelKey: 'portal.sections.invoices',
          }),
      };

      registerPortalExtensionProvider(galleryProvider);
      registerPortalExtensionProvider(emptyInvoicesProvider);

      expect(getRegisteredPortalExtensionProviders()).toHaveLength(2);

      const summaries = await getPortalExtensionSummaries(baseCtx, dummyDb);
      expect(summaries).toEqual([
        {
          id: 'gallery',
          hasContent: true,
          badgeCount: 3,
          labelKey: 'portal.sections.gallery',
        },
      ]);
    });

    it('AC-5: filters out null summaries and isolates provider failures without crashing', async () => {
      registerPortalExtensionProvider({
        id: 'gallery',
        getSummary: () => Promise.resolve(null),
      });
      registerPortalExtensionProvider({
        id: 'invoices',
        getSummary: () => Promise.reject(new Error('simulated provider outage')),
      });

      const summaries = await getPortalExtensionSummaries(baseCtx, dummyDb);
      expect(summaries).toEqual([]);

      registerPortalExtensionProvider({
        id: 'invoices',
        getSummary: () =>
          Promise.resolve({
            id: 'invoices',
            hasContent: true,
            badgeCount: 1,
            labelKey: 'portal.sections.invoices',
          }),
      });

      const updated = await getPortalExtensionSummaries(baseCtx, dummyDb);
      expect(updated).toHaveLength(1);
      expect(updated[0]?.id).toBe('invoices');
    });
  });

  describe('AC-3: Strict Zod schemas and plain-text message sanitization', () => {
    it('AC-3: sanitizePortalMessageBody strips control chars while preserving newlines', () => {
      const cleaned = sanitizePortalMessageBody(
        '  Hello\x00 World\r\nLine\x07 Two\u0085! \x1b[31m  ',
      );
      expect(cleaned).toBe('Hello World\nLine Two! [31m');
    });

    it('AC-3: sendPortalMessageSchema accepts 1..4000 chars, strips controls, and rejects >4000 or empty', () => {
      const ok = sendPortalMessageSchema.safeParse({
        portalToken: 'valid-token-value',
        body: 'Hi\x00 there!\nSee you at 14:00.',
        honeypot: '',
      });
      expect(ok.success).toBe(true);
      if (ok.success) {
        expect(ok.data.body).toBe('Hi there!\nSee you at 14:00.');
      }

      const emptyAfterStrip = sendPortalMessageSchema.safeParse({
        body: '   \x00\x07\x1b   ',
      });
      expect(emptyAfterStrip.success).toBe(false);

      const tooLong = sendPortalMessageSchema.safeParse({
        body: 'a'.repeat(4001),
      });
      expect(tooLong.success).toBe(false);

      const exactly4000 = sendPortalMessageSchema.safeParse({
        body: 'a'.repeat(4000),
      });
      expect(exactly4000.success).toBe(true);

      const extraField = sendPortalMessageSchema.safeParse({
        body: 'Valid message',
        unexpectedKey: 'evil',
      });
      expect(extraField.success).toBe(false);
    });

    it('AC-3: sendOwnerPortalMessageSchema enforces UUID, bounds, and strictness', () => {
      expect(
        sendOwnerPortalMessageSchema.safeParse({
          projectId: VALID_UUID_A,
          body: 'Looking forward to Saturday!',
        }).success,
      ).toBe(true);

      expect(
        sendOwnerPortalMessageSchema.safeParse({
          projectId: 'not-a-uuid',
          body: 'Hello',
        }).success,
      ).toBe(false);

      expect(
        sendOwnerPortalMessageSchema.safeParse({
          projectId: VALID_UUID_A,
          body: 'a'.repeat(4001),
        }).success,
      ).toBe(false);
    });

    it('AC-3: link management and magic-link schemas enforce strict validation', () => {
      expect(rotatePortalLinkSchema.safeParse({ projectId: VALID_UUID_A }).success).toBe(true);
      expect(rotatePortalLinkSchema.safeParse({ projectId: VALID_UUID_A, extra: 1 }).success).toBe(
        false,
      );

      expect(
        updatePortalLinkSettingsSchema.safeParse({
          projectId: VALID_UUID_A,
          isEnabled: true,
          magicLinkEnabled: false,
          expiresAt: null,
        }).success,
      ).toBe(true);

      expect(
        requestMagicLinkSchema.safeParse({
          email: 'client@example.com',
          portalLinkId: VALID_UUID_A,
          locale: 'de',
        }).success,
      ).toBe(true);

      expect(
        requestMagicLinkSchema.safeParse({
          email: 'not-an-email',
        }).success,
      ).toBe(false);

      expect(
        exchangePortalMagicLinkSchema.safeParse({
          token: 'abc123',
        }).success,
      ).toBe(true);

      expect(
        markPortalMessagesReadByClientSchema.safeParse({
          portalToken: 'token-123',
        }).success,
      ).toBe(true);
    });

    it('AC-3: portal adapter schemas enforce strict object shapes and validation', () => {
      expect(
        portalAcceptProposalSchema.safeParse({
          proposalId: VALID_UUID_A,
          acceptedByName: 'Alex Example',
          acceptedByEmail: 'alex@example.com',
          selectedOptions: [{ id: VALID_UUID_B, quantity: 2 }],
          agreementConfirmed: true,
        }).success,
      ).toBe(true);

      expect(
        portalAcceptProposalSchema.safeParse({
          proposalId: VALID_UUID_A,
          acceptedByName: 'Alex Example',
          acceptedByEmail: 'alex@example.com',
          agreementConfirmed: false,
        }).success,
      ).toBe(false);

      expect(
        portalSignContractSchema.safeParse({
          contractId: VALID_UUID_A,
          signerName: 'Alex Example',
          signerEmail: 'alex@example.com',
          signatureType: 'typed',
          signatureData: 'Alex Example',
          consentConfirmed: true,
        }).success,
      ).toBe(true);

      expect(
        portalSignContractSchema.safeParse({
          contractId: VALID_UUID_A,
          signerName: 'Alex Example',
          signerEmail: 'alex@example.com',
          signatureType: 'typed',
          signatureData: '<script>alert(1)</script>',
          consentConfirmed: true,
        }).success,
      ).toBe(false);

      expect(
        portalSignContractSchema.safeParse({
          contractId: VALID_UUID_A,
          signerName: 'Alex Example',
          signerEmail: 'alex@example.com',
          signatureType: 'drawn',
          signatureData: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=',
          consentConfirmed: true,
        }).success,
      ).toBe(false);

      expect(
        portalSaveQuestionnaireDraftSchema.safeParse({
          questionnaireId: VALID_UUID_A,
          expectedRevision: 0,
          answers: { q1: 'yes' },
        }).success,
      ).toBe(true);

      expect(
        portalSubmitQuestionnaireSchema.safeParse({
          questionnaireId: VALID_UUID_A,
          expectedRevision: -1,
          answers: {},
        }).success,
      ).toBe(false);
    });
  });
});
