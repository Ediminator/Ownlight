import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

vi.mock('server-only', () => ({}));
vi.mock('next/headers', () => ({
  cookies: () =>
    Promise.resolve({
      get: () => undefined,
      set: () => undefined,
      delete: () => undefined,
    }),
  headers: () => Promise.resolve(new Headers()),
}));

import {
  getPortalEmailHeaders,
  renderPortalInviteEmail,
  renderPortalMagicLinkEmail,
  renderPortalMessageClientEmail,
  renderPortalMessageOwnerEmail,
} from '@/server/portal/email-templates';
import {
  getAutomationEmailHeaders,
  renderAutomationEmailContent,
} from '@/server/email/automation-outbox';
import { getTodayDateString } from '@/server/consents/schema';
import { PUBLIC_AUTH_ACTIONS } from '@/server/auth/public-actions';
import { scanServerActions, checkAllowlistComments } from '../helpers/server-action-scanner';
import { buildRetention } from '../../scripts/build-retention.mjs';

describe('TASK-0110 Unit: Portal Email Templates, RFC 8058 Headers & Worker Bundle Boundary (AC-1, AC-2, AC-4)', () => {
  it('AC-1: getPortalEmailHeaders returns RFC 3834 auto-submitted headers', () => {
    expect(getPortalEmailHeaders()).toEqual({
      'Auto-Submitted': 'auto-generated',
      Precedence: 'bulk',
      'X-Auto-Response-Suppress': 'All',
    });
  });

  it('AC-1: renderPortalInviteEmail and renderPortalMagicLinkEmail render localized EN/DE plain-text and tracking-free HTML with absolute URLs', () => {
    const inviteEn = renderPortalInviteEmail({
      portalToken: 'tok_invite_123',
      projectTitle: 'Summer Wedding & Gala',
      clientName: 'Emma & Liam',
      studioName: 'Lumos\r\nStudio',
      locale: 'en',
      baseUrl: 'https://studio.example.com/',
    });

    expect(inviteEn.subject).toContain('Summer Wedding & Gala');
    expect(inviteEn.subject).toContain('Lumos Studio');
    expect(inviteEn.subject).not.toContain('\r');
    expect(inviteEn.text).toContain('https://studio.example.com/en/portal/tok_invite_123');
    expect(inviteEn.text).toContain('Emma & Liam');
    expect(inviteEn.html).toContain('https://studio.example.com/en/portal/tok_invite_123');
    expect(inviteEn.html).not.toContain('<img');
    expect(inviteEn.html).not.toContain('<script');

    // Non-http baseUrl falls back safely to http://localhost:3000
    const inviteFallback = renderPortalInviteEmail({
      portalToken: 'tok_fb',
      projectTitle: null,
      clientName: null,
      studioName: null,
      locale: undefined,
      baseUrl: 'javascript:alert(1)',
    });
    expect(inviteFallback.text).toContain('http://localhost:3000/en/portal/tok_fb');
    expect(inviteFallback.subject).toContain('Photo Studio');

    const inviteDe = renderPortalInviteEmail({
      portalToken: 'tok_invite_de',
      projectTitle: 'Herbsthochzeit',
      clientName: 'Clara & Max',
      studioName: 'Atelier Nord',
      locale: 'de',
      baseUrl: 'https://studio.example.com',
    });
    expect(inviteDe.subject).toContain('Herbsthochzeit');
    expect(inviteDe.text).toContain('https://studio.example.com/de/portal/tok_invite_de');
    expect(inviteDe.html).toContain('<html lang="de">');

    const magicEn = renderPortalMagicLinkEmail({
      magicToken: 'magic_tok_abc',
      projectTitle: 'Autumn Portrait',
      clientName: 'Clara',
      studioName: 'Lumos Studio',
      locale: 'en',
      baseUrl: 'https://studio.example.com',
    });
    expect(magicEn.text).toContain('https://studio.example.com/en/portal/access/magic_tok_abc');
    expect(magicEn.text).toContain('15 minutes');
    expect(magicEn.html).toContain('https://studio.example.com/en/portal/access/magic_tok_abc');
    expect(magicEn.html).not.toContain('<img');

    const magicDe = renderPortalMagicLinkEmail({
      magicToken: 'magic_tok_de',
      projectTitle: 'Herbstshooting',
      clientName: 'Clara',
      studioName: 'Atelier Nord',
      locale: 'de',
      baseUrl: 'https://studio.example.com',
    });
    expect(magicDe.text).toContain('https://studio.example.com/de/portal/access/magic_tok_de');
    expect(magicDe.text).toContain('15 Minuten');
    expect(magicDe.html).toContain('<html lang="de">');
  });

  it('AC-1: renderPortalMessageClientEmail and renderPortalMessageOwnerEmail omit all raw message body text across EN/DE', () => {
    const secretMessageBody = 'CONFIDENTIAL_BODY_SECRET_12345_MEET_AT_GATE';

    const clientMsgEn = renderPortalMessageClientEmail({
      portalToken: 'portal_tok_xyz',
      projectId: '01950000-0000-7000-8000-000000000001',
      projectTitle: 'Garden Wedding',
      clientName: 'Emma & Liam',
      studioName: 'Lumos Studio',
      locale: 'en',
      baseUrl: 'https://studio.example.com',
      // Even if someone inspects rendered text/html, raw body is never accepted or echoed
    });
    expect(clientMsgEn.text).toContain('https://studio.example.com/en/portal/portal_tok_xyz');
    expect(clientMsgEn.text).not.toContain(secretMessageBody);
    expect(clientMsgEn.html).not.toContain(secretMessageBody);
    expect(clientMsgEn.html).not.toContain('<img');

    const clientMsgDe = renderPortalMessageClientEmail({
      portalToken: 'portal_tok_xyz',
      projectId: '01950000-0000-7000-8000-000000000001',
      projectTitle: 'Gartenhochzeit',
      clientName: 'Emma & Liam',
      studioName: 'Atelier Nord',
      locale: 'de',
      baseUrl: 'https://studio.example.com',
    });
    expect(clientMsgDe.text).toContain('https://studio.example.com/de/portal/portal_tok_xyz');
    expect(clientMsgDe.html).toContain('<html lang="de">');

    const ownerMsgEn = renderPortalMessageOwnerEmail({
      projectId: '01950000-0000-7000-8000-000000000001',
      projectTitle: 'Garden Wedding',
      clientName: 'Emma & Liam',
      studioName: 'Lumos Studio',
      locale: 'en',
      baseUrl: 'https://studio.example.com',
    });
    expect(ownerMsgEn.text).toContain(
      'https://studio.example.com/projects/01950000-0000-7000-8000-000000000001',
    );
    expect(ownerMsgEn.text).not.toContain(secretMessageBody);
    expect(ownerMsgEn.html).not.toContain(secretMessageBody);
    expect(ownerMsgEn.html).not.toContain('<img');

    const ownerMsgDe = renderPortalMessageOwnerEmail({
      projectId: '01950000-0000-7000-8000-000000000001',
      projectTitle: 'Gartenhochzeit',
      clientName: 'Emma & Liam',
      studioName: 'Atelier Nord',
      locale: 'de',
      baseUrl: 'https://studio.example.com',
    });
    expect(ownerMsgDe.text).toContain(
      'https://studio.example.com/projects/01950000-0000-7000-8000-000000000001',
    );
    expect(ownerMsgDe.html).toContain('<html lang="de">');
  });

  it('AC-2: getAutomationEmailHeaders attaches RFC 8058 List-Unsubscribe headers and rejects CRLF header injection', () => {
    const headers = getAutomationEmailHeaders({
      oneClickUnsubscribeUrl: 'https://studio.example.com/api/public/unsubscribe/tok123',
    });
    expect(headers).toEqual({
      'Auto-Submitted': 'auto-generated',
      Precedence: 'bulk',
      'X-Auto-Response-Suppress': 'All',
      'List-Unsubscribe': '<https://studio.example.com/api/public/unsubscribe/tok123>',
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    });

    expect(() =>
      getAutomationEmailHeaders({
        oneClickUnsubscribeUrl:
          'https://studio.example.com/api/public/unsubscribe/tok123\r\nBcc: evil@example.org',
      }),
    ).toThrow();
    expect(() =>
      getAutomationEmailHeaders({
        oneClickUnsubscribeUrl: 'javascript:alert(1)',
      }),
    ).toThrow();
  });

  it('AC-2: renderAutomationEmailContent appends localized /u/[token] unsubscribe link while preserving reply-to opt-out sentence', () => {
    const enRendered = renderAutomationEmailContent({
      subjectTemplate: 'Mini Sessions for {{client.name}}',
      bodyTemplate: 'Open your portal: {{portal.url}}',
      data: {
        client: { name: 'Emma & Liam' },
        portal: { url: 'https://studio.example.com/en/portal/ptok_1' },
      },
      category: 'marketing',
      locale: 'en',
      studioName: 'Lumos Studio',
      includeHtmlPart: true,
      unsubscribeUrl: 'https://studio.example.com/en/u/utok_1',
    });

    expect(enRendered.text).toContain('https://studio.example.com/en/portal/ptok_1');
    expect(enRendered.text).toContain(
      'To opt out of future studio updates, simply reply to this email.',
    );
    expect(enRendered.text).toContain('https://studio.example.com/en/u/utok_1');
    expect(enRendered.html).toContain('https://studio.example.com/en/u/utok_1');
    expect(enRendered.html).toContain(
      'To opt out of future studio updates, simply reply to this email.',
    );

    const deRendered = renderAutomationEmailContent({
      subjectTemplate: 'Herbst-Aktion für {{client.name}}',
      bodyTemplate: 'Zum Portal: {{portal.url}}',
      data: {
        client: { name: 'Emma & Liam' },
        portal: { url: 'https://studio.example.com/de/portal/ptok_2' },
      },
      category: 'marketing',
      locale: 'de',
      studioName: 'Atelier Nord',
      includeHtmlPart: true,
      unsubscribeUrl: 'https://studio.example.com/de/u/utok_2',
    });

    expect(deRendered.text).toContain('https://studio.example.com/de/portal/ptok_2');
    expect(deRendered.text).toContain(
      'Wenn Sie keine weiteren Studio-Informationen erhalten möchten, antworten Sie einfach auf diese E-Mail.',
    );
    expect(deRendered.text).toContain('https://studio.example.com/de/u/utok_2');
    expect(deRendered.html).toContain('https://studio.example.com/de/u/utok_2');
  });

  it('AC-1, AC-2: getTodayDateString formats positive-offset (Europe/Berlin) and negative-offset (America/Los_Angeles) UTC midnight boundary timestamps and falls back to UTC', () => {
    const berlinMidnightCrossing = new Date('2027-01-01T23:25:00Z');
    expect(getTodayDateString('Europe/Berlin', berlinMidnightCrossing)).toBe('2027-01-02');
    expect(getTodayDateString('UTC', berlinMidnightCrossing)).toBe('2027-01-01');
    expect(getTodayDateString('America/Los_Angeles', berlinMidnightCrossing)).toBe('2027-01-01');
    expect(getTodayDateString('Invalid/Zone', berlinMidnightCrossing)).toBe('2027-01-01');

    const westMidnightCrossing = new Date('2027-01-03T01:30:00Z');
    expect(getTodayDateString('Europe/Berlin', westMidnightCrossing)).toBe('2027-01-03');
    expect(getTodayDateString('America/Los_Angeles', westMidnightCrossing)).toBe('2027-01-02');
  });

  it('AC-4, AC-5: confirmUnsubscribeAction is registered in PUBLIC_AUTH_ACTIONS, passes AST scanner, and worker.mjs bundles with zero next/headers', async () => {
    expect(PUBLIC_AUTH_ACTIONS).toContain('confirmUnsubscribeAction');

    const rootDir = path.resolve(process.cwd(), 'src');
    const publicActionsFile = path.resolve(process.cwd(), 'src/server/auth/public-actions.ts');
    const scanResult = scanServerActions({
      rootDir,
      allowlist: PUBLIC_AUTH_ACTIONS,
      publicActionsFile,
      checkAllowlistComments: true,
    });
    expect(scanResult.violations).toEqual([]);
    expect(checkAllowlistComments(publicActionsFile)).toEqual([]);

    // Verify source modules in worker graph have zero next/headers imports
    for (const relFile of [
      'src/server/email/portal-outbox.ts',
      'src/server/email/automation-outbox.ts',
      'src/server/portal/unsubscribe.ts',
      'src/server/portal/email-templates.ts',
    ]) {
      const content = fs.readFileSync(path.resolve(process.cwd(), relFile), 'utf8');
      expect(content).not.toMatch(/from\s+['"]next\/headers['"]/);
      expect(content).not.toMatch(/import\s*\(\s*['"]next\/headers['"]\s*\)/);
    }

    await buildRetention();
    const workerBundle = fs.readFileSync(
      path.resolve(process.cwd(), 'dist/retention/worker.mjs'),
      'utf8',
    );
    expect(workerBundle).not.toContain('next/headers');
  });
});
