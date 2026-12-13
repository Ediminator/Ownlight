import { describe, it, expect, vi } from 'vitest';

vi.mock('server-only', () => ({}));

import {
  renderContractSentEmail,
  renderContractReminderEmail,
  renderContractSignedClientEmail,
  renderContractSignedOwnerEmail,
  getContractEmailHeaders,
  CONTRACT_EMAIL_HEADERS,
} from '@/server/contracts/email-templates';
import {
  checkContractReminderRateLimit,
  CONTRACT_REMINDER_COOLDOWN_MS,
} from '@/server/contracts/service';

describe('TASK-0068: Contract Email Templates & Reminder Rate-Limit Unit Tests (AC-4, AC-5)', () => {
  describe('AC-4: RFC 3834 Anti-Loop Headers', () => {
    it('AC-4: returns standard RFC 3834 headers for automated contract notifications', () => {
      const headers = getContractEmailHeaders();
      expect(headers['Auto-Submitted']).toBe('auto-generated');
      expect(headers.Precedence).toBe('bulk');
      expect(headers['X-Auto-Response-Suppress']).toBe('All');

      expect(CONTRACT_EMAIL_HEADERS['Auto-Submitted']).toBe('auto-generated');
      expect(CONTRACT_EMAIL_HEADERS.Precedence).toBe('bulk');
    });
  });

  describe('AC-4: renderContractSentEmail', () => {
    it('AC-4: renders English contract sent email with plain-text, semantic HTML, absolute baseUrl link, and zero tracking pixels', () => {
      const rendered = renderContractSentEmail({
        contract: {
          id: '01920000-0000-7000-8000-000000000001',
          contractNumber: 'CTR-2026-0001',
          title: 'Wedding Photography Agreement',
          validUntil: new Date('2026-12-31T12:00:00Z'),
          token: 'tok-contract-123',
        },
        clientName: 'Emma Watson',
        studioName: 'Lumos Photography',
        locale: 'en',
        baseUrl: 'https://studio.example.org',
      });

      expect(rendered.subject).toBe(
        'Contract Ready to Sign: Wedding Photography Agreement (CTR-2026-0001) — Lumos Photography',
      );
      expect(rendered.text).toContain('Hello Emma Watson,');
      expect(rendered.text).toContain('Lumos Photography has prepared a contract');
      expect(rendered.text).toContain('CTR-2026-0001');
      expect(rendered.text).toContain('December 31, 2026');
      expect(rendered.text).toContain('https://studio.example.org/c/tok-contract-123');
      expect(rendered.html).toContain('<!DOCTYPE html>');
      expect(rendered.html).toContain('lang="en"');
      expect(rendered.html).toContain('href="https://studio.example.org/c/tok-contract-123"');
      expect(rendered.html).toContain('Review &amp; Sign Contract');
      expect(rendered.html).not.toContain('<img');
      expect(rendered.html).not.toContain('tracking');
    });

    it('AC-4: renders German contract sent email with localized copy and German date formatting', () => {
      const rendered = renderContractSentEmail({
        contract: {
          id: '01920000-0000-7000-8000-000000000002',
          contractNumber: 'CTR-2026-0002',
          title: 'Hochzeitsvertrag Anna & Max',
          validUntil: new Date('2026-11-15T12:00:00Z'),
          tokenUrl: '/c/tok-de-456',
        },
        clientName: 'Anna Schmidt',
        studioName: 'Lichtwerk Fotostudio',
        locale: 'de',
        baseUrl: 'https://lichtwerk.example.de/',
      });

      expect(rendered.subject).toBe(
        'Vertrag zur Unterschrift: Hochzeitsvertrag Anna & Max (CTR-2026-0002) — Lichtwerk Fotostudio',
      );
      expect(rendered.text).toContain('Hallo Anna Schmidt,');
      expect(rendered.text).toContain('15. November 2026');
      expect(rendered.text).toContain('https://lichtwerk.example.de/c/tok-de-456');
      expect(rendered.html).toContain('lang="de"');
      expect(rendered.html).toContain('href="https://lichtwerk.example.de/c/tok-de-456"');
      expect(rendered.html).toContain('Vertrag prüfen &amp; unterzeichnen');
    });

    it('AC-4: prepends NEXT_PUBLIC_APP_URL to relative tokenUrl and blocks javascript: URL injection', () => {
      const origUrl = process.env.NEXT_PUBLIC_APP_URL;
      try {
        process.env.NEXT_PUBLIC_APP_URL = 'https://app.example.com';

        const relative = renderContractSentEmail({
          contract: {
            id: '01920000-0000-7000-8000-000000000003',
            contractNumber: 'CTR-2026-0003',
            title: 'Portrait Contract',
            tokenUrl: '/c/tok-rel-789',
          },
          clientName: 'Liam',
          studioName: 'Studio',
          locale: 'en',
        });

        expect(relative.text).toContain('https://app.example.com/c/tok-rel-789');
        expect(relative.html).toContain('href="https://app.example.com/c/tok-rel-789"');

        const malicious = renderContractSentEmail({
          contract: {
            id: '01920000-0000-7000-8000-000000000004',
            contractNumber: 'CTR-2026-0004',
            title: 'XSS\r\nBcc: evil@example.com',
            tokenUrl: 'javascript:alert(1)',
          },
          clientName: '<script>alert(1)</script>',
          studioName: 'Studio\nEvil',
          locale: 'en',
        });

        expect(malicious.subject).not.toContain('\r');
        expect(malicious.subject).not.toContain('\n');
        expect(malicious.html).not.toContain('javascript:');
        expect(malicious.html).not.toContain('<script>');
        expect(malicious.html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
      } finally {
        process.env.NEXT_PUBLIC_APP_URL = origUrl;
      }
    });
  });

  describe('AC-4: renderContractReminderEmail', () => {
    it('AC-4: renders English and German reminder emails with absolute links and no tracking', () => {
      const enRendered = renderContractReminderEmail({
        contract: {
          id: '01920000-0000-7000-8000-000000000005',
          contractNumber: 'CTR-2026-0005',
          title: 'Commercial Shoot Agreement',
          validUntil: new Date('2026-12-20T12:00:00Z'),
          token: 'tok-rem-123',
        },
        clientName: 'Acme Corp',
        studioName: 'Lumos Studio',
        locale: 'en',
        baseUrl: 'https://lumos.example.org',
      });

      expect(enRendered.subject).toBe(
        'Reminder: Please Sign Contract CTR-2026-0005 — Commercial Shoot Agreement',
      );
      expect(enRendered.text).toContain('friendly reminder from Lumos Studio');
      expect(enRendered.text).toContain('https://lumos.example.org/c/tok-rem-123');
      expect(enRendered.html).toContain('href="https://lumos.example.org/c/tok-rem-123"');
      expect(enRendered.html).not.toContain('<img');

      const deRendered = renderContractReminderEmail({
        contract: {
          id: '01920000-0000-7000-8000-000000000006',
          contractNumber: 'CTR-2026-0006',
          title: 'Portraitvertrag',
          validUntil: null,
          token: null,
        },
        clientName: 'Max Mustermann',
        studioName: 'Lichtwerk',
        locale: 'de',
        baseUrl: 'https://lichtwerk.example.de',
      });

      expect(deRendered.subject).toBe(
        'Erinnerung: Bitte Vertrag CTR-2026-0006 unterzeichnen — Portraitvertrag',
      );
      expect(deRendered.text).toContain('freundliche Erinnerung von Lichtwerk');
      expect(deRendered.text).toContain('https://lichtwerk.example.de');
      expect(deRendered.html).toContain('lang="de"');
    });
  });

  describe('AC-4: renderContractSignedClientEmail', () => {
    it('AC-4: renders English and German execution confirmation emails for client with sealed PDF notice and absolute URL', () => {
      const enRendered = renderContractSignedClientEmail({
        contract: {
          id: '01920000-0000-7000-8000-000000000007',
          contractNumber: 'CTR-2026-0007',
          title: 'Wedding Contract',
          signedAt: new Date('2026-11-10T15:30:00Z'),
          token: 'tok-signed-123',
        },
        clientName: 'Emma Watson',
        studioName: 'Lumos Studio',
        locale: 'en',
        baseUrl: 'https://lumos.example.org',
      });

      expect(enRendered.subject).toBe(
        'Signed Contract Confirmation: Wedding Contract (CTR-2026-0007)',
      );
      expect(enRendered.text).toContain('fully executed by both parties');
      expect(enRendered.text).toContain('https://lumos.example.org/c/tok-signed-123/pdf');
      expect(enRendered.text).toContain('Certificate of Signature');
      expect(enRendered.html).toContain('href="https://lumos.example.org/c/tok-signed-123/pdf"');
      expect(enRendered.html).not.toContain('<img');

      const deRendered = renderContractSignedClientEmail({
        contract: {
          id: '01920000-0000-7000-8000-000000000008',
          contractNumber: 'CTR-2026-0008',
          title: 'Hochzeitsvertrag',
          signedAt: new Date('2026-11-10T15:30:00Z'),
        },
        clientName: 'Anna Schmidt',
        studioName: 'Lichtwerk',
        locale: 'de',
        baseUrl: 'https://lichtwerk.example.de',
      });

      expect(deRendered.subject).toBe(
        'Bestätigung: Unterzeichneter Vertrag Hochzeitsvertrag (CTR-2026-0008)',
      );
      expect(deRendered.text).toContain('von beiden Parteien vollständig unterzeichnet');
      expect(deRendered.text).toContain('https://lichtwerk.example.de');
      expect(deRendered.html).toContain('lang="de"');
    });
  });

  describe('AC-4: renderContractSignedOwnerEmail', () => {
    it('AC-4: renders English and German studio owner alert for fully executed and countersign-needed states', () => {
      const signedRendered = renderContractSignedOwnerEmail({
        contract: {
          id: '01920000-0000-7000-8000-000000000009',
          projectId: '01920000-0000-7000-8000-000000000099',
          contractNumber: 'CTR-2026-0009',
          title: 'Wedding Contract',
          status: 'signed',
        },
        clientName: 'Emma Watson',
        studioName: 'Lumos Studio',
        locale: 'en',
        baseUrl: 'https://app.example.org',
      });

      expect(signedRendered.subject).toBe(
        'Contract Fully Executed: Wedding Contract (CTR-2026-0009)',
      );
      expect(signedRendered.text).toContain('fully executed and sealed');
      expect(signedRendered.text).toContain(
        'https://app.example.org/projects/01920000-0000-7000-8000-000000000099',
      );
      expect(signedRendered.html).toContain(
        'href="https://app.example.org/projects/01920000-0000-7000-8000-000000000099"',
      );

      const countersignEn = renderContractSignedOwnerEmail({
        contract: {
          id: '01920000-0000-7000-8000-000000000010',
          projectId: '01920000-0000-7000-8000-000000000098',
          contractNumber: 'CTR-2026-0010',
          title: 'Wedding Contract\r\nBcc: evil@example.com',
          status: 'signed_by_client',
        },
        countersignaturePending: true,
        clientName: '<script>alert(1)</script>',
        studioName: 'Lumiere Studio',
        locale: 'en',
        baseUrl: 'https://app.example.org',
      });

      expect(countersignEn.subject).toContain('Client Signed — Countersignature Required');
      expect(countersignEn.subject).not.toContain('\r');
      expect(countersignEn.subject).not.toContain('\n');
      expect(countersignEn.text).toContain('Client Signed — Countersignature Required');
      expect(countersignEn.text).toContain(
        'https://app.example.org/projects/01920000-0000-7000-8000-000000000098/contracts/01920000-0000-7000-8000-000000000010',
      );
      expect(countersignEn.html).toContain(
        'href="https://app.example.org/projects/01920000-0000-7000-8000-000000000098/contracts/01920000-0000-7000-8000-000000000010"',
      );
      expect(countersignEn.html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
      expect(countersignEn.html).not.toContain('<script>');

      const countersignDe = renderContractSignedOwnerEmail({
        contract: {
          id: '01920000-0000-7000-8000-000000000010',
          projectId: '01920000-0000-7000-8000-000000000098',
          contractNumber: 'CTR-2026-0010',
          title: 'Hochzeitsvertrag',
          status: 'signed_by_client',
        },
        clientName: 'Anna Schmidt',
        studioName: 'Lichtwerk',
        locale: 'de',
        baseUrl: 'https://app.example.de',
      });

      expect(countersignDe.subject).toContain(
        'Von Kund:in unterzeichnet — Gegenzeichnung erforderlich',
      );
      expect(countersignDe.text).toContain(
        'Von Kund:in unterzeichnet — Gegenzeichnung erforderlich',
      );
      expect(countersignDe.text).toContain(
        'https://app.example.de/projects/01920000-0000-7000-8000-000000000098/contracts/01920000-0000-7000-8000-000000000010',
      );
      expect(countersignDe.html).toContain(
        'href="https://app.example.de/projects/01920000-0000-7000-8000-000000000098/contracts/01920000-0000-7000-8000-000000000010"',
      );

      // Explicit countersignaturePending: false keeps Contract Fully Executed wording in EN & DE
      const signedDe = renderContractSignedOwnerEmail({
        contract: {
          id: '01920000-0000-7000-8000-000000000011',
          projectId: '01920000-0000-7000-8000-000000000098',
          contractNumber: 'CTR-2026-0011',
          title: 'Hochzeitsvertrag',
          status: 'signed',
        },
        countersignaturePending: false,
        clientName: 'Anna Schmidt',
        studioName: 'Lichtwerk',
        locale: 'de',
        baseUrl: 'https://app.example.de',
      });
      expect(signedDe.subject).toContain('Vertrag vollständig unterzeichnet');
      expect(signedDe.text).toContain(
        'https://app.example.de/projects/01920000-0000-7000-8000-000000000098',
      );
      expect(signedDe.text).not.toContain('/contracts/01920000-0000-7000-8000-000000000011');
    });
  });

  it('AC-1: renders distinct countersignaturePending vs signed wording and direct contract link in en and de', () => {
    const pendingByFlag = renderContractSignedOwnerEmail({
      contract: {
        id: '01920000-0000-7000-8000-000000000012',
        projectId: '01920000-0000-7000-8000-000000000097',
        contractNumber: 'CTR-2026-0012',
        title: 'Studio Session',
      },
      countersignaturePending: true,
      clientName: 'Liam',
      studioName: 'Lumiere',
      locale: 'en',
      baseUrl: 'https://app.example.org',
    });
    expect(pendingByFlag.subject).toContain('Client Signed — Countersignature Required');
    expect(pendingByFlag.html).toContain(
      'https://app.example.org/projects/01920000-0000-7000-8000-000000000097/contracts/01920000-0000-7000-8000-000000000012',
    );
  });

  describe('AC-5: checkContractReminderRateLimit', () => {
    it('AC-5: allows reminder when remindedAt is null or >= 24 hours ago, and blocks within 24 hours', () => {
      const now = new Date('2026-12-01T12:00:00Z');

      expect(checkContractReminderRateLimit(null, now)).toEqual({
        allowed: true,
        retryAfterMs: 0,
      });

      const exactly24hAgo = new Date(now.getTime() - CONTRACT_REMINDER_COOLDOWN_MS);
      expect(checkContractReminderRateLimit(exactly24hAgo, now).allowed).toBe(true);

      const oneHourAgo = new Date(now.getTime() - 60 * 60 * 1000);
      const blocked = checkContractReminderRateLimit(oneHourAgo, now);
      expect(blocked.allowed).toBe(false);
      expect(blocked.retryAfterMs).toBe(23 * 60 * 60 * 1000);
    });
  });
});
