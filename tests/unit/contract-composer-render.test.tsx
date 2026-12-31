import { describe, it, expect, vi } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

vi.mock('server-only', () => ({}));

const mockPush = vi.fn();
const mockRefresh = vi.fn();

vi.mock('@/i18n/navigation', () => ({
  Link: ({
    children,
    href,
    ...props
  }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
  useRouter: () => ({
    push: mockPush,
    refresh: mockRefresh,
  }),
  usePathname: () => '/en/projects/01920000-0000-7000-8000-000000000071/contracts/new',
}));

vi.mock('@/components/ui/dialog', () => ({
  Dialog: ({ open, children }: { open: boolean; children: React.ReactNode }) =>
    open ? <div data-testid="dialog-root">{children}</div> : null,
  DialogContent: ({
    children,
    closeAriaLabel,
    ...props
  }: React.HTMLAttributes<HTMLDivElement> & { closeAriaLabel?: string }) => (
    <div data-close-aria-label={closeAriaLabel} {...props}>
      {children}
      {closeAriaLabel ? <span className="sr-only">{closeAriaLabel}</span> : null}
    </div>
  ),
  DialogHeader: ({ children, ...props }: React.HTMLAttributes<HTMLDivElement>) => (
    <div {...props}>{children}</div>
  ),
  DialogTitle: ({ children, ...props }: React.HTMLAttributes<HTMLHeadingElement>) => (
    <h2 {...props}>{children}</h2>
  ),
  DialogDescription: ({ children, ...props }: React.HTMLAttributes<HTMLParagraphElement>) => (
    <p {...props}>{children}</p>
  ),
  DialogFooter: ({ children, ...props }: React.HTMLAttributes<HTMLDivElement>) => (
    <div {...props}>{children}</div>
  ),
}));

import enMessages from '@/../messages/en.json';
import deMessages from '@/../messages/de.json';

function getNestedValue(obj: Record<string, unknown>, path: string): unknown {
  const parts = path.split('.');
  let current: unknown = obj;
  for (const part of parts) {
    if (current && typeof current === 'object' && part in current) {
      current = Reflect.get(current, part);
    } else {
      return undefined;
    }
  }
  return current;
}

let currentLocale: 'en' | 'de' = 'en';

vi.mock('next-intl', () => ({
  useTranslations: (namespace?: string) => {
    return (key: string, values?: Record<string, unknown>) => {
      const messages = currentLocale === 'de' ? deMessages : enMessages;
      const fullPath = namespace ? `${namespace}.${key}` : key;
      const raw = getNestedValue(messages, fullPath);
      if (typeof raw !== 'string') {
        throw new Error(`Missing translation key: "${fullPath}" for locale "${currentLocale}"`);
      }
      let text = raw;
      if (values) {
        for (const [vKey, vVal] of Object.entries(values)) {
          text = text.replace(new RegExp(`\\{${vKey}\\}`, 'g'), String(vVal));
        }
        // Handle simple ICU plural `{count, plural, =1 {1 word} other {# words}}`
        text = text.replace(
          /\{(\w+),\s*plural,\s*=1\s*\{([^}]*)\}\s*other\s*\{([^}]*)\}\}/g,
          (_, varName: string, oneForm: string, otherForm: string) => {
            const count = Number(Reflect.get(values, varName) ?? 0);
            const template = count === 1 ? oneForm : otherForm;
            return template.replace(/#/g, String(count));
          },
        );
      }
      return text;
    };
  },
}));

import { ClientPreviewDialog, ContractComposer } from '@/components/contracts/contract-composer';
import { SendContractModal } from '@/components/contracts/send-contract-modal';
import { StudioCountersignModal } from '@/components/contracts/studio-countersign-modal';
import { createInitialContractComposerState } from '@/components/contracts/contract-composer-helpers';
import type { Contract, ContractTemplate } from '@/server/db/schema/contracts';
import type { StudioSettings } from '@/server/db/schema/studio-settings';
import type { AcceptedProposalSummary } from '@/server/proposals/accepted-summary';

const mockStudioSettings: StudioSettings = {
  id: '01920000-0000-7000-8000-000000000001',
  studio_name: 'Lumière Photography',
  default_locale: 'en',
  timezone: 'UTC',
  currency: 'EUR',
  mfa_required: false,
  mfa_postponed_until: null,
  forms_pow_hmac_key: null,
  tax_number: '12/345/67890',
  vat_id: 'DE123456789',
  is_kleinunternehmer: false,
  kleinunternehmer_notice: null,
  default_tax_rate_basis_points: 1900,
  prices_include_tax: true,
  contract_signatory_name: 'Elena Rostova',
  contract_signatory_title: 'Studio Owner & Lead Photographer',
  contract_countersignature_mode: 'explicit',
  studio_address_line1: 'Kastanienallee 71',
  studio_address_line2: null,
  studio_postal_code: '10435',
  studio_city: 'Berlin',
  studio_country_code: 'DE',
  studio_phone: '+49 30 9876543',
  studio_email: 'studio@example.com',
  portal_logo_storage_key: null,
  portal_logo_sha256: null,
  portal_logo_mime_type: null,
  portal_logo_byte_size: null,
  portal_brand_accent_hex: null,
  portal_welcome_en: null,
  portal_welcome_de: null,
  portal_magic_link_enabled_default: true,
  portal_default_expiry_days: null,
  created_at: new Date('2026-01-01T00:00:00Z'),
  updated_at: new Date('2026-01-01T00:00:00Z'),
};

const mockProject = {
  id: '01920000-0000-7000-8000-000000000071',
  title: 'Emma & Liam Wedding',
  projectTypeKey: 'wedding',
  currency: 'EUR',
  priceMinor: 280000,
  notes: 'Golden hour portraits around 19:00',
};

const mockClient = {
  id: '01920000-0000-7000-8000-000000000081',
  displayName: 'Emma Watson',
  email: 'emma@example.com',
  phone: '+49 30 123456',
  addressLine1: 'Friedrichstraße 42',
  city: 'Berlin',
  postalCode: '10117',
  countryCode: 'DE',
  preferredLocale: 'en',
};

const mockTemplates: ContractTemplate[] = [
  {
    id: '01920000-0000-7000-8000-000000000301',
    name: 'Wedding Photography Agreement',
    slug: 'wedding-photography-agreement',
    description: 'Wedding agreement',
    projectTypeKey: 'wedding',
    contentEn:
      '# Wedding Contract\n\nClient: {{client.name}}\nPackage: {{package.name}}\nNotes: {{project.notes}}',
    contentDe:
      '# Hochzeitsvertrag\n\nKunde: {{client.name}}\nPaket: {{package.name}}\nHinweise: {{project.notes}}',
    isDefault: true,
    isActive: true,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
  },
];

const mockAcceptedProposal: AcceptedProposalSummary = {
  proposalId: '01920000-0000-7000-8000-000000000201',
  projectId: mockProject.id,
  packageName: 'Intimate Wedding Story',
  includedItems: ['8 Hours Continuous Coverage', '400+ Edited High-Res Images'],
  selectedAddons: [{ name: 'Extra Photography Hour', quantity: 1, unitPriceMinor: 25000 }],
  subtotalMinor: 256303,
  taxMinor: 48697,
  totalMinor: 305000,
  currency: 'EUR',
  acceptedAt: new Date('2026-05-01T10:00:00Z'),
  acceptedByName: 'Emma Watson',
  acceptedByEmail: 'emma@example.com',
};

const mockSignedByClientContract: Contract = {
  id: '01920000-0000-7000-8000-000000000501',
  projectId: mockProject.id,
  clientId: mockClient.id,
  proposalId: mockAcceptedProposal.proposalId,
  templateId: mockTemplates[0]?.id ?? null,
  contractNumber: 'CTR-2026-0001',
  title: 'Emma & Liam Wedding — Contract',
  locale: 'en',
  status: 'signed_by_client',
  renderedBody: '# Wedding Contract\n\nSigned agreement text.',
  mergeValuesSnapshot: { 'client.name': 'Emma Watson', 'package.total': '€3,050.00' },
  canonicalBodySha256: 'a'.repeat(64),
  validUntil: new Date('2099-01-01T23:59:59Z'),
  tokenHash: 'b'.repeat(64),
  tokenRevokedAt: null,
  sentAt: new Date('2026-06-01T10:00:00Z'),
  remindedAt: null,
  reminderCount: 0,
  clientSignedAt: new Date('2026-06-02T14:30:00Z'),
  clientSignerName: 'Emma Watson',
  clientSignerEmail: 'emma@example.com',
  clientSignatureType: 'typed',
  clientSignatureData: 'Emma Watson',
  clientIpAnonymized: '192.0.2.0/24',
  clientUserAgent: 'Mozilla/5.0',
  studioSignedAt: null,
  studioSignerName: null,
  studioSignerTitle: null,
  studioSignatureData: null,
  pdfStorageKey: null,
  pdfSha256: null,
  pdfByteSize: null,
  pdfGeneratedAt: null,
  internalNotes: 'Studio private note',
  createdAt: new Date('2026-06-01T09:00:00Z'),
  updatedAt: new Date('2026-06-02T14:30:00Z'),
};

describe('Contract Composer Component Static Rendering & Strict i18n Parity (TASK-0069)', () => {
  it('AC-1, AC-2, AC-3, AC-8: renders ContractComposer in English and German with zero missing keys', () => {
    for (const loc of ['en', 'de'] as const) {
      currentLocale = loc;
      const html = renderToStaticMarkup(
        <ContractComposer
          project={mockProject}
          client={mockClient}
          templates={mockTemplates}
          studioSettings={mockStudioSettings}
          acceptedProposal={mockAcceptedProposal}
          initialContract={null}
          locale={loc}
        />,
      );

      expect(html).toContain('data-testid="contract-composer"');
      expect(html).toContain('data-testid="proposal-bridge-section"');
      expect(html).toContain('data-testid="generate-from-proposal-btn"');
      expect(html).toContain('data-testid="template-selector-section"');
      expect(html).toContain('data-testid="clause-editor-section"');
      expect(html).toContain('data-testid="merge-field-inspector"');
      expect(html).toContain('data-testid="live-agreement-preview"');
      expect(html).toContain('data-testid="save-draft-btn"');
      expect(html).toContain('data-testid="preview-as-client-btn"');
      expect(html).toContain('data-testid="open-send-contract-btn"');
      expect(html).toContain('Emma Watson');
      expect(html).toContain(loc === 'de' ? 'Vertragstext' : 'Agreement Clauses');
      expect(html).toContain(
        loc === 'de' ? 'aria-label="Navigationspfad"' : 'aria-label="Breadcrumb"',
      );
      expect(html).toContain('whitespace-normal');
      expect(html).toContain(loc === 'de' ? 'Vertrags-Editor' : 'Contract Composer');
    }
  });

  it('AC-3 (Security): HTML-escapes malicious script tags in live preview markup without executing HTML', () => {
    currentLocale = 'en';
    const xssProject = {
      ...mockProject,
      notes: '<script>alert("xss")</script>',
    };
    const html = renderToStaticMarkup(
      <ContractComposer
        project={xssProject}
        client={mockClient}
        templates={mockTemplates}
        studioSettings={mockStudioSettings}
        acceptedProposal={null}
        initialContract={null}
        locale="en"
      />,
    );

    expect(html).toContain('&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;');
    expect(html).not.toContain('<script>alert("xss")</script>');
  });

  it('AC-5 & AC-8: renders SendContractModal with open=true in English and German', () => {
    const baseState = createInitialContractComposerState({
      project: mockProject,
      client: mockClient,
      templates: mockTemplates,
      studioSettings: mockStudioSettings,
      acceptedProposal: mockAcceptedProposal,
      routeLocale: 'en',
    });

    for (const loc of ['en', 'de'] as const) {
      currentLocale = loc;
      const html = renderToStaticMarkup(
        <SendContractModal
          state={{
            ...baseState,
            id: '01920000-0000-7000-8000-000000000501',
            contractNumber: 'CTR-2026-0001',
            sendModalOpen: true,
            sendModalDate: '2099-01-01',
          }}
          client={mockClient}
          packageTotal="€3,050.00"
          onClose={() => undefined}
          onPresetChange={() => undefined}
          onDateChange={() => undefined}
          onSubmit={() => undefined}
        />,
      );

      expect(html).toContain('data-testid="send-contract-modal"');
      expect(html).toContain('data-testid="send-validity-preset"');
      expect(html).toContain('data-testid="send-contract-valid-until-input"');
      expect(html).toContain('data-testid="send-modal-terms-summary"');
      expect(html).toContain('data-testid="confirm-send-contract-btn"');
      expect(html).toContain('Emma Watson');
      expect(html).toContain('emma@example.com');
      expect(html).toContain(
        loc === 'de' ? 'data-close-aria-label="Schließen"' : 'data-close-aria-label="Close"',
      );
      expect(html).toContain(loc === 'de' ? 'Vertrag senden' : 'Send Contract');
    }

    // Also render missing email + past date validation error + general error branches
    currentLocale = 'en';
    const errHtml = renderToStaticMarkup(
      <SendContractModal
        state={{
          ...baseState,
          sendModalOpen: true,
          sendModalDate: '2020-01-01',
          generalError: 'Delivery failed',
          isSending: true,
        }}
        client={{ ...mockClient, email: null }}
        onClose={() => undefined}
        onPresetChange={() => undefined}
        onDateChange={() => undefined}
        onSubmit={() => undefined}
      />,
    );
    expect(errHtml).toContain('data-testid="send-modal-no-email-warning"');
    expect(errHtml).toContain('data-testid="send-contract-date-error"');
    expect(errHtml).toContain('data-testid="send-modal-general-error"');
  });

  it('AC-6: renders StudioCountersignModal fallback metadata, empty-name error, and submitting state', () => {
    currentLocale = 'en';
    const csState = createInitialContractComposerState({
      project: mockProject,
      client: mockClient,
      templates: mockTemplates,
      studioSettings: {
        ...mockStudioSettings,
        studio_name: '   ',
        contract_signatory_name: null,
        contract_signatory_title: null,
      },
      contract: {
        ...mockSignedByClientContract,
        clientSignedAt: null,
        clientSignerName: null,
        clientSignerEmail: null,
        clientSignatureData: null,
      },
      routeLocale: 'en',
    });

    const html = renderToStaticMarkup(
      <StudioCountersignModal
        state={{
          ...csState,
          countersignModalOpen: true,
          isCountersigning: true,
          generalError: 'Countersign failed',
        }}
        studioSettings={{
          ...mockStudioSettings,
          studio_name: '   ',
          contract_signatory_name: null,
          contract_signatory_title: null,
        }}
        onClose={() => undefined}
        onSubmit={() => undefined}
      />,
    );

    expect(html).toContain('data-testid="countersign-name-error"');
    expect(html).toContain('data-testid="countersign-modal-error"');
    expect(html).toContain('Sealing PDF...');
  });

  it('AC-6 & AC-8: renders StudioCountersignModal with open=true for typed and drawn signatures in English and German', () => {
    const csState = createInitialContractComposerState({
      project: mockProject,
      client: mockClient,
      templates: mockTemplates,
      studioSettings: mockStudioSettings,
      contract: mockSignedByClientContract,
      routeLocale: 'en',
    });

    for (const loc of ['en', 'de'] as const) {
      currentLocale = loc;
      const typedHtml = renderToStaticMarkup(
        <StudioCountersignModal
          state={{ ...csState, countersignModalOpen: true }}
          studioSettings={mockStudioSettings}
          onClose={() => undefined}
          onSubmit={() => undefined}
        />,
      );

      expect(typedHtml).toContain('data-testid="studio-countersign-modal"');
      expect(typedHtml).toContain('data-testid="countersign-client-name"');
      expect(typedHtml).toContain('2026-06-02 14:30:00 UTC');
      expect(typedHtml).toContain('data-testid="confirm-countersign-btn"');
      expect(typedHtml).toContain('flex flex-col');
      expect(typedHtml).toContain(
        loc === 'de' ? 'data-close-aria-label="Schließen"' : 'data-close-aria-label="Close"',
      );
      expect(typedHtml).toContain(
        loc === 'de' ? 'Gegenzeichnen &amp; versiegeln' : 'Countersign &amp; Seal',
      );
    }

    currentLocale = 'en';
    const drawnHtml = renderToStaticMarkup(
      <StudioCountersignModal
        state={{
          ...csState,
          countersignModalOpen: true,
          clientSignatureType: 'drawn',
          clientSignatureData: 'data:image/png;base64,iVBORw0KGgo=',
        }}
        studioSettings={mockStudioSettings}
        onClose={() => undefined}
        onSubmit={() => undefined}
      />,
    );
    expect(drawnHtml).toContain('<img src="data:image/png;base64,iVBORw0KGgo="');
  });

  it('AC-6: renders signed_by_client banner and fully signed banner states on ContractComposer', () => {
    currentLocale = 'en';
    const signedByClientHtml = renderToStaticMarkup(
      <ContractComposer
        project={mockProject}
        client={mockClient}
        templates={mockTemplates}
        studioSettings={mockStudioSettings}
        initialContract={mockSignedByClientContract}
        locale="en"
      />,
    );
    expect(signedByClientHtml).toContain('data-testid="countersign-banner"');
    expect(signedByClientHtml).toContain('data-testid="open-countersign-modal-btn"');
    expect(signedByClientHtml).toContain('data-testid="contract-readonly-notice"');

    const executedHtml = renderToStaticMarkup(
      <ContractComposer
        project={mockProject}
        client={mockClient}
        templates={mockTemplates}
        studioSettings={mockStudioSettings}
        initialContract={{
          ...mockSignedByClientContract,
          status: 'signed',
          studioSignedAt: new Date('2026-06-03T10:00:00Z'),
          studioSignerName: 'Elena Rostova',
          pdfSha256: 'f'.repeat(64),
        }}
        locale="en"
      />,
    );
    expect(executedHtml).toContain('data-testid="contract-signed-banner"');
    expect(executedHtml).toContain('f'.repeat(64));

    // Also render draft with no accepted proposal & merge overrides snapshot
    const overrideDraftHtml = renderToStaticMarkup(
      <ContractComposer
        project={mockProject}
        client={mockClient}
        templates={mockTemplates}
        studioSettings={mockStudioSettings}
        acceptedProposal={null}
        initialContract={{
          ...mockSignedByClientContract,
          status: 'draft',
          mergeValuesSnapshot: { 'project.notes': 'Overridden note' },
          renderedBody: 'Unknown {{custom.foo}} and {{project.notes}}',
        }}
        locale="en"
      />,
    );
    expect(overrideDraftHtml).toContain('data-testid="no-accepted-proposal-notice"');
    expect(overrideDraftHtml).toContain('data-testid="reset-override-project-notes"');
    expect(overrideDraftHtml).toContain('min-h-6 min-w-6');
    expect(overrideDraftHtml).toContain('flex-wrap items-center justify-between');
    expect(overrideDraftHtml).toContain('min-w-0 break-words');
    expect(overrideDraftHtml).toContain('overflow-x-hidden min-w-0');
    expect(overrideDraftHtml).toContain('min-w-0 rounded-lg border');
    expect(overrideDraftHtml).toContain('data-testid="unmapped-tokens-warning"');

    // Render draft with empty title, empty clauses, oversized internal notes, and custom projectTypeKey template
    const firstTemplate = mockTemplates[0];
    if (!firstTemplate) throw new Error('Expected first template');
    const invalidDraftHtml = renderToStaticMarkup(
      <ContractComposer
        project={mockProject}
        client={mockClient}
        templates={[
          {
            ...firstTemplate,
            projectTypeKey: 'custom-type',
          },
        ]}
        studioSettings={mockStudioSettings}
        acceptedProposal={null}
        initialContract={{
          ...mockSignedByClientContract,
          status: 'draft',
          title: '   ',
          renderedBody: '',
          internalNotes: 'N'.repeat(5001),
        }}
        locale="en"
      />,
    );
    expect(invalidDraftHtml).toContain('data-testid="contract-title-error"');
    expect(invalidDraftHtml).toContain('data-testid="contract-clauses-error"');
    expect(invalidDraftHtml).toContain('custom-type');
  });

  it('I1-U02: renders ClientPreviewDialog with open=true and localized closeAriaLabel in EN and DE', () => {
    const triggerRef = { current: null };
    for (const loc of ['en', 'de'] as const) {
      currentLocale = loc;
      const html = renderToStaticMarkup(
        <ClientPreviewDialog
          open={true}
          studioName="Lumière Photography"
          clientName="Emma Watson"
          renderedText="Agreement preview body"
          triggerRef={triggerRef}
          onClose={() => undefined}
        />,
      );
      expect(html).toContain('data-testid="client-preview-modal"');
      expect(html).toContain(
        loc === 'de' ? 'data-close-aria-label="Schließen"' : 'data-close-aria-label="Close"',
      );
    }
  });

  it('AC-3: renders **bold** spans as <strong> in live-agreement-preview and client-preview-body while keeping <script> escaped', () => {
    currentLocale = 'en';
    const richBody = [
      '# **Wedding** Contract',
      '',
      'Between **Lumière Photo & Film Studio** and **{{client.name}}**.',
      '- **Project**: {{project.title}}',
      'Unclosed **literal <script>alert(1)</script>',
    ].join('\n');

    const composerHtml = renderToStaticMarkup(
      <ContractComposer
        project={mockProject}
        client={mockClient}
        templates={mockTemplates}
        studioSettings={mockStudioSettings}
        acceptedProposal={null}
        initialContract={{
          ...mockSignedByClientContract,
          status: 'draft',
          renderedBody: richBody,
        }}
        locale="en"
      />,
    );

    const previewSection = composerHtml.split('data-testid="live-agreement-preview"')[1] ?? '';
    expect(previewSection).toContain('<strong>Wedding</strong>');
    expect(previewSection).toContain('<strong>Lumière Photo &amp; Film Studio</strong>');
    expect(previewSection).toContain('<strong>Emma Watson</strong>');
    expect(previewSection).toContain('<strong>Project</strong>');
    expect(previewSection).not.toContain('**Project**');
    expect(previewSection).toContain('Unclosed **literal');
    expect(previewSection).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(previewSection).not.toContain('<script>alert(1)</script>');

    const previewHtml = renderToStaticMarkup(
      <ClientPreviewDialog
        open={true}
        studioName="Lumière Photo & Film Studio"
        clientName="Emma Watson"
        renderedText={richBody
          .replace('{{client.name}}', 'Emma Watson')
          .replace('{{project.title}}', 'Wedding')}
        triggerRef={{ current: null }}
        onClose={() => undefined}
      />,
    );

    expect(previewHtml).toContain('data-testid="client-preview-body"');
    expect(previewHtml).toContain('<strong>Lumière Photo &amp; Film Studio</strong>');
    expect(previewHtml).toContain('<strong>Emma Watson</strong>');
    expect(previewHtml).toContain('<strong>Project</strong>');
    expect(previewHtml).not.toContain('**Project**');
    expect(previewHtml).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(previewHtml).not.toContain('<script>alert(1)</script>');
  });
});
