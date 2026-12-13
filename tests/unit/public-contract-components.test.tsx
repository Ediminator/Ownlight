import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

vi.mock('server-only', () => ({}));

import enMessages from '@/../messages/en.json';
import deMessages from '@/../messages/de.json';

function createStrictMockTranslator(messagesObj: Record<string, unknown>, baseNamespace: string) {
  return (key: string, params?: Record<string, unknown>) => {
    const fullPath = `${baseNamespace}.${key}`;
    const parts = fullPath.split('.');
    let current: unknown = messagesObj;
    for (const part of parts) {
      if (!current || typeof current !== 'object') {
        throw new Error(`Missing translation key: ${fullPath}`);
      }
      if (!Object.prototype.hasOwnProperty.call(current, part)) {
        throw new Error(`Missing translation key: ${fullPath}`);
      }
      current = Reflect.get(current as Record<string, unknown>, part);
    }
    if (typeof current !== 'string') {
      throw new Error(`Missing translation key: ${fullPath}`);
    }
    let res = current;
    if (params) {
      for (const [pk, pv] of Object.entries(params)) {
        res = res.replaceAll(`{${pk}}`, String(pv));
      }
    }
    return res;
  };
}

let currentLocale: 'en' | 'de' = 'en';

vi.mock('next-intl', () => ({
  useTranslations: (ns: string) => {
    const messages = currentLocale === 'de' ? deMessages : enMessages;
    return createStrictMockTranslator(messages, ns);
  },
}));

vi.mock('@/components/ui/dialog', () => ({
  Dialog: ({ open, children }: { open?: boolean; children: React.ReactNode }) =>
    open ? <div data-testid="mock-dialog">{children}</div> : null,
  DialogContent: ({
    children,
    closeAriaLabel,
    ...props
  }: {
    children: React.ReactNode;
    closeAriaLabel?: string;
    [k: string]: unknown;
  }) => (
    <div data-testid="mock-dialog-content" aria-label={closeAriaLabel} {...props}>
      {children}
    </div>
  ),
  DialogHeader: ({ children, className }: { children: React.ReactNode; className?: string }) => (
    <div className={className}>{children}</div>
  ),
  DialogTitle: ({ children, className }: { children: React.ReactNode; className?: string }) => (
    <h2 className={className}>{children}</h2>
  ),
  DialogDescription: ({
    children,
    className,
  }: {
    children: React.ReactNode;
    className?: string;
  }) => <p className={className}>{children}</p>,
  DialogFooter: ({ children, className }: { children: React.ReactNode; className?: string }) => (
    <div className={className}>{children}</div>
  ),
}));

vi.mock('@/server/contracts/actions', () => ({
  signContractAction: vi.fn(),
}));

import {
  type PublicContractData,
  type PublicContractPricingSummary,
  type PublicContractStudioContact,
  buildSignContractPayload,
  createCanvasDrawController,
  createInitialSigningModalState,
  createPrefixedTranslator,
  createPublicContractViewController,
  createSigningModalController,
  extractContractPricingSummary,
  formatContractDate,
  mapSigningServerErrorCode,
  parseContractBodyBlocks,
  parseInlineBoldSegments,
  resolveContractLifecycleState,
  resolveFirstValidationErrorElementId,
  signingModalReducer,
  unescapeContractHtmlEntities,
  validateSigningCeremonyForm,
} from '@/components/contracts/public-contract-helpers';
import { PublicContractView } from '@/components/contracts/public-contract-view';
import { SigningCeremonyModal } from '@/components/contracts/signing-ceremony-modal';

const sampleStudioContact: PublicContractStudioContact = {
  studioName: 'Solstice Light Studio',
  email: 'studio@example.org',
  phone: '+49 30 000000',
  address: 'Torstraße 100, 10119 Berlin, DE',
  countersignatureMode: 'pre_signed',
  signatoryName: 'Elena Rostova',
  signatoryTitle: 'Lead Photographer',
};

const samplePricing: PublicContractPricingSummary = {
  packageName: 'Full Day Wedding Coverage',
  deliverables: ['8 hours continuous coverage', '400+ curated high-res photos'],
  addons: ['Fine Art Linen Album (1x): €450.00'],
  subtotalText: '€2,100.84',
  taxText: '€399.16',
  totalText: '€2,500.00',
  isKleinunternehmer: false,
  kleinunternehmerNotice: null,
};

const activeContract: PublicContractData = {
  id: '01920000-0000-7000-8000-000000000010',
  contractNumber: 'CTR-2026-0001',
  title: 'Wedding Photography Agreement — Emma & Liam',
  locale: 'en',
  status: 'sent',
  renderedBody:
    '# Agreement Overview\n\nThis agreement is made between Solstice Light Studio &amp; Emma Watson.\n\n## Deliverables\n- Full Day Coverage\n- Private Gallery',
  canonicalBodySha256: 'a'.repeat(64),
  sentAt: '2026-11-01T10:00:00.000Z',
  validUntil: '2099-12-31T23:59:59.000Z',
  tokenRevokedAt: null,
  clientSignedAt: null,
  clientSignerName: null,
  clientSignerEmail: null,
  clientSignatureType: null,
  studioSignedAt: null,
  studioSignerName: null,
  studioSignerTitle: null,
  pdfSha256: null,
};

const SAMPLE_SIGNING_REF = 'sample-fixture-123';
const MISSING_SIGNING_REF = 'missing-fixture';

describe('TASK-0070: Public Contract View, Signing Modal & Pure Helpers', () => {
  beforeEach(() => {
    currentLocale = 'en';
  });

  describe('Pure lifecycle & parsing helpers', () => {
    it('AC-1 / AC-5: resolves lifecycle states across active, signed_by_client, signed, expired, revoked, and invalid', () => {
      const now = new Date('2026-11-10T12:00:00.000Z');

      expect(resolveContractLifecycleState(null, now)).toBe('invalid');
      expect(resolveContractLifecycleState({ status: 'draft', tokenRevokedAt: null }, now)).toBe(
        'invalid',
      );
      expect(
        resolveContractLifecycleState(
          { status: 'sent', tokenRevokedAt: '2026-11-09T00:00:00Z' },
          now,
        ),
      ).toBe('revoked');
      expect(
        resolveContractLifecycleState({ status: 'sent', validUntil: '2026-11-01T00:00:00Z' }, now),
      ).toBe('expired');
      expect(
        resolveContractLifecycleState({ status: 'sent', validUntil: '2026-12-01T00:00:00Z' }, now),
      ).toBe('active');
      expect(
        resolveContractLifecycleState(
          { status: 'signed_by_client', validUntil: '2026-11-01T00:00:00Z' },
          now,
        ),
      ).toBe('signed_by_client');
      expect(
        resolveContractLifecycleState(
          { status: 'signed', validUntil: '2026-11-01T00:00:00Z' },
          now,
        ),
      ).toBe('signed');
    });

    it('AC-1: parses markdown-like clauses into safe React blocks and unescapes entities', () => {
      expect(unescapeContractHtmlEntities('A &amp; B &lt;3&gt; &quot;hi&quot; &#39;ok&#39;')).toBe(
        'A & B <3> "hi" \'ok\'',
      );
      const blocks = parseContractBodyBlocks(
        '# Title\n\nParagraph line 1\nParagraph line 2\n\n## Section\n• Item 1\n- Item 2',
      );
      expect(blocks).toEqual([
        { kind: 'h1', text: 'Title' },
        { kind: 'paragraph', text: 'Paragraph line 1\nParagraph line 2' },
        { kind: 'h2', text: 'Section' },
        { kind: 'list', items: ['Item 1', 'Item 2'] },
      ]);
    });

    it('AC-1: extracts pricing summary from mergeValuesSnapshot and acceptedProposal fallback', () => {
      const fromSnapshot = extractContractPricingSummary(
        {
          'package.name': 'Snapshot Package',
          'package.deliverables': '• 6h Coverage\n• Gallery',
          'package.addons': '• Second Shooter (1x): €400.00',
          'package.subtotal': '€1,500.00',
          'package.tax': '€285.00',
          'package.total': '€1,785.00',
        },
        null,
        'en',
        { isKleinunternehmer: false, kleinunternehmerNotice: null },
      );
      expect(fromSnapshot.packageName).toBe('Snapshot Package');
      expect(fromSnapshot.deliverables).toEqual(['6h Coverage', 'Gallery']);
      expect(fromSnapshot.totalText).toBe('€1,785.00');

      const fromProposal = extractContractPricingSummary(
        {
          package: { name: 'Nested Proposal Package' },
        },
        {
          packageName: 'Fallback Package',
          includedItems: ['10h Coverage'],
          selectedAddons: [{ name: 'Album', quantity: 2, unitPriceMinor: 25000 }],
          subtotalMinor: 100000,
          taxMinor: 19000,
          totalMinor: 119000,
          currency: 'EUR',
        },
        'de',
        { isKleinunternehmer: true, kleinunternehmerNotice: '§ 19 UStG' },
      );
      expect(fromProposal.packageName).toBe('Nested Proposal Package');
      expect(fromProposal.deliverables).toEqual(['10h Coverage']);
      expect(fromProposal.addons[0]).toContain('Album (2x)');
      expect(fromProposal.isKleinunternehmer).toBe(true);
    });

    it('AC-8: formats dates in en and de and handles invalid/empty values safely', () => {
      expect(formatContractDate(null, 'en')).toBe('');
      expect(formatContractDate('invalid-date', 'en')).toBe('invalid-date');
      expect(formatContractDate('2026-08-15T12:00:00.000Z', 'en')).toContain('2026');
      expect(formatContractDate('2026-08-15T12:00:00.000Z', 'de')).toContain('2026');
    });
  });

  describe('Signing form validation, reducer & controllers', () => {
    const tVal = (k: string) => `val.${k}`;
    const tErr = (k: string) => `err.${k}`;

    it('AC-2: validates legal name, email, drawn/typed signature, and eIDAS consent checkbox', () => {
      const empty = createInitialSigningModalState('', '');
      const invalidRes = validateSigningCeremonyForm(empty, tVal);
      expect(invalidRes.valid).toBe(false);
      expect(invalidRes.errors).toEqual({
        signerName: 'val.nameRequired',
        signerEmail: 'val.emailRequired',
        signature: 'val.signatureRequired',
        consent: 'val.consentRequired',
      });

      const badEmailAndLongName = {
        ...empty,
        signerName: 'A'.repeat(201),
        signerEmail: 'bad-email',
        signatureType: 'typed' as const,
        typedSignature: '  ',
        consentConfirmed: true,
      };
      const res2 = validateSigningCeremonyForm(badEmailAndLongName, tVal);
      expect(res2.valid).toBe(false);
      expect(res2.errors.signerName).toBe('val.nameTooLong');
      expect(res2.errors.signerEmail).toBe('val.emailInvalid');
      expect(res2.errors.signature).toBe('val.signatureRequired');

      const validDrawn = {
        ...empty,
        signerName: 'Emma Watson',
        signerEmail: 'emma@example.com',
        signatureType: 'drawn' as const,
        hasDrawnInk: true,
        drawnDataUri: 'data:image/png;base64,iVBORw0KGgo=',
        consentConfirmed: true,
      };
      expect(validateSigningCeremonyForm(validDrawn, tVal).valid).toBe(true);
      expect(buildSignContractPayload('tok-1', validDrawn)).toEqual({
        token: 'tok-1',
        signerName: 'Emma Watson',
        signerEmail: 'emma@example.com',
        signatureType: 'drawn',
        signatureData: 'data:image/png;base64,iVBORw0KGgo=',
        consentConfirmed: true,
      });
    });

    it('AC-2: signingModalReducer handles all actions and live re-validation after submit attempt', () => {
      let state = createInitialSigningModalState('', '');
      state = signingModalReducer(state, {
        type: 'SET_DEFAULTS',
        defaultName: 'Emma Watson',
        defaultEmail: 'emma@example.com',
      });
      expect(state.signerName).toBe('Emma Watson');
      expect(state.typedSignature).toBe('Emma Watson');

      state = signingModalReducer(state, { type: 'SUBMIT_ATTEMPT', t: tVal });
      expect(state.touched).toBe(true);
      expect(state.errors.signature).toBe('val.signatureRequired');

      state = signingModalReducer(state, {
        type: 'SET_DRAWN_SIGNATURE',
        dataUri: 'data:image/png;base64,AAAA',
        t: tVal,
      });
      expect(state.hasDrawnInk).toBe(true);
      expect(state.errors.signature).toBeUndefined();

      state = signingModalReducer(state, { type: 'CLEAR_DRAWN_SIGNATURE', t: tVal });
      expect(state.hasDrawnInk).toBe(false);
      expect(state.errors.signature).toBe('val.signatureRequired');

      state = signingModalReducer(state, {
        type: 'SET_SIGNATURE_TYPE',
        value: 'typed',
        t: tVal,
      });
      state = signingModalReducer(state, {
        type: 'CHANGE_TYPED_SIGNATURE',
        value: 'Emma W.',
        t: tVal,
      });
      state = signingModalReducer(state, { type: 'CHANGE_NAME', value: 'Emma Watson', t: tVal });
      expect(state.typedSignature).toBe('Emma W.');
      state = signingModalReducer(state, {
        type: 'CHANGE_EMAIL',
        value: 'emma@example.com',
        t: tVal,
      });
      state = signingModalReducer(state, { type: 'CHANGE_CONSENT', value: true, t: tVal });
      expect(state.errors).toEqual({});

      // Untouched state preserves errors without live revalidation
      const untouched = createInitialSigningModalState('', '');
      const u1 = signingModalReducer(untouched, { type: 'CHANGE_NAME', value: 'A', t: tVal });
      const u2 = signingModalReducer(u1, { type: 'CHANGE_EMAIL', value: 'a@b.c', t: tVal });
      const u3 = signingModalReducer(u2, {
        type: 'SET_SIGNATURE_TYPE',
        value: 'typed',
        t: tVal,
      });
      const u4 = signingModalReducer(u3, {
        type: 'CHANGE_TYPED_SIGNATURE',
        value: 'Sig',
        t: tVal,
      });
      const u5 = signingModalReducer(u4, {
        type: 'SET_DRAWN_SIGNATURE',
        dataUri: 'data:image/png;base64,AA==',
        t: tVal,
      });
      const u6 = signingModalReducer(u5, { type: 'CLEAR_DRAWN_SIGNATURE', t: tVal });
      const u7 = signingModalReducer(u6, { type: 'CHANGE_CONSENT', value: true, t: tVal });
      expect(u7.consentConfirmed).toBe(true);
    });

    it('AC-2 / AC-9: createCanvasDrawController supports pointer and keyboard drawing and clearing', () => {
      const beginPath = vi.fn();
      const moveTo = vi.fn();
      const lineTo = vi.fn();
      const stroke = vi.fn();
      const clearRect = vi.fn();
      const setPointerCapture = vi.fn();

      const mockCanvas = {
        width: 480,
        height: 150,
        getBoundingClientRect: () => ({ left: 0, top: 0, width: 480, height: 150 }),
        getContext: () => ({
          beginPath,
          moveTo,
          lineTo,
          stroke,
          clearRect,
          strokeStyle: '',
          lineWidth: 1,
          lineCap: '',
          lineJoin: '',
        }),
        toDataURL: () => 'data:image/png;base64,iVBORw0KGgo=',
        setPointerCapture,
      } as unknown as HTMLCanvasElement;

      const onDrawnChange = vi.fn();
      vi.stubGlobal('document', {
        getElementById: (id: string) => (id === 'signature-canvas' ? mockCanvas : null),
      });
      const controller = createCanvasDrawController({
        canvasId: 'signature-canvas',
        disabled: false,
        onDrawnChange,
      });

      controller.handlePointerDown({
        clientX: 20,
        clientY: 30,
        pointerId: 1,
        currentTarget: mockCanvas,
      } as unknown as React.PointerEvent<HTMLCanvasElement>);
      controller.handlePointerMove({
        clientX: 50,
        clientY: 60,
        currentTarget: mockCanvas,
      } as unknown as React.PointerEvent<HTMLCanvasElement>);
      controller.handlePointerUp({
        currentTarget: mockCanvas,
      } as unknown as React.PointerEvent<HTMLCanvasElement>);

      expect(onDrawnChange).toHaveBeenCalledWith('data:image/png;base64,iVBORw0KGgo=');

      const preventDefault = vi.fn();
      // Toggle keyboard pen down with Space
      controller.handleKeyDown({
        key: ' ',
        preventDefault,
        currentTarget: mockCanvas,
      } as unknown as React.KeyboardEvent<HTMLCanvasElement>);
      // Draw with Arrow keys
      controller.handleKeyDown({
        key: 'ArrowRight',
        preventDefault,
        currentTarget: mockCanvas,
      } as unknown as React.KeyboardEvent<HTMLCanvasElement>);
      controller.handleKeyDown({
        key: 'ArrowDown',
        preventDefault,
        currentTarget: mockCanvas,
      } as unknown as React.KeyboardEvent<HTMLCanvasElement>);
      controller.handleKeyDown({
        key: 'ArrowLeft',
        preventDefault,
        currentTarget: mockCanvas,
      } as unknown as React.KeyboardEvent<HTMLCanvasElement>);
      controller.handleKeyDown({
        key: 'ArrowUp',
        preventDefault,
        currentTarget: mockCanvas,
      } as unknown as React.KeyboardEvent<HTMLCanvasElement>);

      expect(stroke).toHaveBeenCalled();

      controller.clearCanvas();
      expect(clearRect).toHaveBeenCalledWith(0, 0, 480, 150);
      expect(onDrawnChange).toHaveBeenLastCalledWith('');

      // Disabled canvas ignores pointer & keyboard events
      const disabledCtrl = createCanvasDrawController({
        canvasId: 'signature-canvas',
        disabled: true,
        onDrawnChange,
      });
      disabledCtrl.handlePointerDown({
        clientX: 10,
        clientY: 10,
        pointerId: 1,
        currentTarget: mockCanvas,
      } as unknown as React.PointerEvent<HTMLCanvasElement>);
      disabledCtrl.handlePointerMove({
        clientX: 20,
        clientY: 20,
        currentTarget: mockCanvas,
      } as unknown as React.PointerEvent<HTMLCanvasElement>);
      disabledCtrl.handlePointerUp({
        currentTarget: mockCanvas,
      } as unknown as React.PointerEvent<HTMLCanvasElement>);
      disabledCtrl.handleKeyDown({
        key: 'Enter',
        preventDefault,
        currentTarget: mockCanvas,
      } as unknown as React.KeyboardEvent<HTMLCanvasElement>);
      vi.unstubAllGlobals();
    });

    it('AC-2 / AC-3: controllers handle tab roving keyboard navigation, modal submit, and error mapping', async () => {
      const dispatch = vi.fn();
      const onClose = vi.fn();
      const onSubmit = vi.fn().mockResolvedValue(undefined);
      const triggerFocus = vi.fn();
      const drawTabFocus = vi.fn();
      const typeTabFocus = vi.fn();
      const preventDefault = vi.fn();

      vi.stubGlobal('document', {
        getElementById: (id: string) =>
          id === 'signature-tab-draw'
            ? { focus: drawTabFocus }
            : id === 'signature-tab-type'
              ? { focus: typeTabFocus }
              : null,
      });

      const validState = {
        ...createInitialSigningModalState('Emma Watson', 'emma@example.com'),
        signatureType: 'typed' as const,
        typedSignature: 'Emma Watson',
        consentConfirmed: true,
      };

      const modalCtrl = createSigningModalController({
        state: validState,
        dispatch,
        tValidation: tVal,
        triggerRef: { current: { focus: triggerFocus } as unknown as HTMLButtonElement },
        onClose,
        onSubmit,
      });

      modalCtrl.handleOpenChange(false);
      expect(onClose).toHaveBeenCalledTimes(1);
      modalCtrl.handleCloseAutoFocus({ preventDefault } as unknown as Event);
      expect(triggerFocus).toHaveBeenCalledTimes(1);

      modalCtrl.handleTabKeyDown({
        key: 'ArrowLeft',
        preventDefault,
      } as unknown as React.KeyboardEvent<HTMLButtonElement>);
      expect(drawTabFocus).toHaveBeenCalled();

      modalCtrl.handleTabKeyDown({
        key: 'End',
        preventDefault,
      } as unknown as React.KeyboardEvent<HTMLButtonElement>);
      expect(typeTabFocus).toHaveBeenCalled();

      modalCtrl.handleTabKeyDown({
        key: 'Home',
        preventDefault,
      } as unknown as React.KeyboardEvent<HTMLButtonElement>);
      vi.unstubAllGlobals();

      modalCtrl.handleNameChange({
        target: { value: 'Liam' },
      } as React.ChangeEvent<HTMLInputElement>);
      modalCtrl.handleEmailChange({
        target: { value: 'liam@example.com' },
      } as React.ChangeEvent<HTMLInputElement>);
      modalCtrl.handleSelectDrawTab();
      modalCtrl.handleSelectTypeTab();
      modalCtrl.handleDrawnChange('data:image/png;base64,AA==');
      modalCtrl.handleDrawnChange('');
      modalCtrl.handleTypedSignatureChange({
        target: { value: 'Liam' },
      } as React.ChangeEvent<HTMLInputElement>);
      modalCtrl.handleConsentChange({
        target: { checked: true },
      } as React.ChangeEvent<HTMLInputElement>);
      // Invalid submit scrolls & focuses the first invalid control (I1-U02)
      const invalidFocus = vi.fn();
      const invalidScroll = vi.fn();
      vi.stubGlobal('document', {
        getElementById: (id: string) =>
          id === 'signing-legal-name'
            ? { focus: invalidFocus, scrollIntoView: invalidScroll }
            : null,
      });
      const invalidModalCtrl = createSigningModalController({
        state: createInitialSigningModalState('', ''),
        dispatch,
        tValidation: tVal,
        onClose,
        onSubmit,
      });
      await invalidModalCtrl.handleSubmit({
        preventDefault,
      } as unknown as React.SyntheticEvent<HTMLFormElement>);
      expect(invalidScroll).toHaveBeenCalledWith({ block: 'center', behavior: 'smooth' });
      expect(invalidFocus).toHaveBeenCalledWith({ preventScroll: true });
      expect(onSubmit).not.toHaveBeenCalled();
      expect(resolveFirstValidationErrorElementId({ signerName: 'err' }, 'drawn')).toBe(
        'signing-legal-name',
      );
      expect(resolveFirstValidationErrorElementId({ signerEmail: 'err' }, 'drawn')).toBe(
        'signing-email',
      );
      expect(resolveFirstValidationErrorElementId({ signature: 'err' }, 'drawn')).toBe(
        'signature-canvas',
      );
      expect(resolveFirstValidationErrorElementId({ signature: 'err' }, 'typed')).toBe(
        'signing-typed-input',
      );
      expect(resolveFirstValidationErrorElementId({ consent: 'err' }, 'typed')).toBe(
        'signing-consent-checkbox',
      );
      expect(resolveFirstValidationErrorElementId({}, 'typed')).toBeNull();
      vi.unstubAllGlobals();

      modalCtrl.handleFormSubmit({
        preventDefault,
      } as unknown as React.SyntheticEvent<HTMLFormElement>);

      await modalCtrl.handleSubmit({
        preventDefault,
      } as unknown as React.SyntheticEvent<HTMLFormElement>);
      expect(onSubmit).toHaveBeenCalledWith({
        signerName: 'Emma Watson',
        signerEmail: 'emma@example.com',
        signatureType: 'typed',
        signatureData: 'Emma Watson',
        consentConfirmed: true,
      });

      const prefixed = createPrefixedTranslator((k) => `tr:${k}`, 'validation');
      expect(prefixed('nameRequired')).toBe('tr:validation.nameRequired');

      expect(mapSigningServerErrorCode('RATE_LIMITED', tErr)).toBe('err.rateLimited');
      expect(mapSigningServerErrorCode('EXPIRED', tErr)).toBe('err.expired');
      expect(mapSigningServerErrorCode('REVOKED', tErr)).toBe('err.revoked');
      expect(mapSigningServerErrorCode('ALREADY_SIGNED', tErr)).toBe('err.alreadySigned');
      expect(mapSigningServerErrorCode('OTHER', tErr)).toBe('err.generic');

      const setModalOpen = vi.fn();
      const setIsSubmitting = vi.fn();
      const setServerError = vi.fn();
      const setContractState = vi.fn();
      const signAction = vi
        .fn()
        .mockResolvedValueOnce({
          success: true,
          data: {
            contractId: 'c1',
            contractNumber: 'CTR-2026-0001',
            status: 'signed',
            clientSignedAt: '2026-11-10T12:00:00Z',
            studioSignedAt: '2026-11-10T12:00:00Z',
            pdfAvailable: true,
          },
        })
        .mockResolvedValueOnce({ success: false, code: 'RATE_LIMITED' })
        .mockRejectedValueOnce(new Error('Network error'));

      const viewCtrl = createPublicContractViewController({
        token: 'tok-123',
        setModalOpen,
        setIsSubmitting,
        setServerError,
        setContractState,
        tError: tErr,
        signAction,
      });

      viewCtrl.handleOpenModal();
      expect(setModalOpen).toHaveBeenCalledWith(true);
      viewCtrl.handleCloseModal();
      expect(setModalOpen).toHaveBeenCalledWith(false);

      await viewCtrl.handleSignSubmit({
        signerName: 'Emma Watson',
        signerEmail: 'emma@example.com',
        signatureType: 'typed',
        signatureData: 'Emma Watson',
        consentConfirmed: true,
      });
      expect(setContractState).toHaveBeenCalled();
      expect(setModalOpen).toHaveBeenCalledWith(false);

      await viewCtrl.handleSignSubmit({
        signerName: 'Emma Watson',
        signerEmail: 'emma@example.com',
        signatureType: 'typed',
        signatureData: 'Emma Watson',
        consentConfirmed: true,
      });
      expect(setServerError).toHaveBeenCalledWith('err.rateLimited');

      await viewCtrl.handleSignSubmit({
        signerName: 'Emma Watson',
        signerEmail: 'emma@example.com',
        signatureType: 'typed',
        signatureData: 'Emma Watson',
        consentConfirmed: true,
      });
      expect(setServerError).toHaveBeenCalledWith('err.generic');
    });
  });

  describe('Static SSR Rendering with strict en/de translation verification', () => {
    it('AC-1, AC-2, AC-8: renders active contract view and open signing modal (draw & type tabs) in en and de with zero missing keys', () => {
      for (const locale of ['en', 'de'] as const) {
        currentLocale = locale;

        const html = renderToStaticMarkup(
          <PublicContractView
            contract={activeContract}
            studioContact={sampleStudioContact}
            pricingSummary={samplePricing}
            token={SAMPLE_SIGNING_REF}
            locale={locale}
            clientContactName="Emma Watson"
            clientContactEmail="emma@example.com"
            initialModalOpen={true}
          />,
        );

        expect(html).toContain('CTR-2026-0001');
        expect(html).toContain('Full Day Wedding Coverage');
        expect(html).toContain('€2,500.00');
        expect(html).toContain('eIDAS');
        expect(html).toContain('BGB § 126b');
        expect(html).toContain('signing-ceremony-modal');

        // Also render SigningCeremonyModal on Type tab with validation errors and submitting state
        const modalTypeHtml = renderToStaticMarkup(
          <SigningCeremonyModal
            isOpen={true}
            onClose={() => undefined}
            contractTitle={activeContract.title}
            contractNumber={activeContract.contractNumber}
            isSubmitting={true}
            serverError="Error"
            defaultName="Emma Watson"
            defaultEmail="emma@example.com"
            initialSignatureType="typed"
            initialErrors={{
              signerName: 'Err1',
              signerEmail: 'Err2',
              signature: 'Err3',
              consent: 'Err4',
            }}
            onSubmit={() => undefined}
          />,
        );
        expect(modalTypeHtml).toContain('typed-signature-input');
        expect(modalTypeHtml).toContain('role="alert"');

        // Also render Kleinunternehmer pricing notice branch
        const kuHtml = renderToStaticMarkup(
          <PublicContractView
            contract={activeContract}
            studioContact={sampleStudioContact}
            pricingSummary={{
              ...samplePricing,
              isKleinunternehmer: true,
              kleinunternehmerNotice: '§ 19 UStG notice',
            }}
            token={SAMPLE_SIGNING_REF}
            locale={locale}
          />,
        );
        expect(kuHtml).toContain('§ 19 UStG notice');
        expect(kuHtml).toContain('<dd>§ 19 UStG notice</dd>');
      }
    });

    it('AC-3, AC-4, AC-5, AC-7, AC-8: renders signed, signed_by_client, expired, revoked, and invalid states in en and de', () => {
      for (const locale of ['en', 'de'] as const) {
        currentLocale = locale;

        // Signed (pre_signed / countersigned) -> shows PDF download button
        const signedHtml = renderToStaticMarkup(
          <PublicContractView
            contract={{
              ...activeContract,
              status: 'signed',
              clientSignedAt: '2026-11-10T12:00:00.000Z',
              clientSignerName: 'Emma Watson',
              clientSignerEmail: 'emma@example.com',
              studioSignedAt: '2026-11-10T12:00:00.000Z',
              studioSignerName: 'Elena Rostova',
            }}
            studioContact={sampleStudioContact}
            pricingSummary={samplePricing}
            token={SAMPLE_SIGNING_REF}
            locale={locale}
          />,
        );
        expect(signedHtml).toContain(`/c/${SAMPLE_SIGNING_REF}/pdf`);
        expect(signedHtml).not.toContain('open-signing-modal-btn');

        // Signed by client (explicit mode) -> awaiting countersignature
        const awaitingHtml = renderToStaticMarkup(
          <PublicContractView
            contract={{
              ...activeContract,
              status: 'signed_by_client',
              clientSignedAt: '2026-11-10T12:00:00.000Z',
              clientSignerName: 'Emma Watson',
            }}
            studioContact={sampleStudioContact}
            pricingSummary={samplePricing}
            token={SAMPLE_SIGNING_REF}
            locale={locale}
          />,
        );
        expect(awaitingHtml).toContain('contract-awaiting-countersign-banner');
        expect(awaitingHtml).not.toContain('open-signing-modal-btn');

        // Expired
        const expiredHtml = renderToStaticMarkup(
          <PublicContractView
            contract={{
              ...activeContract,
              validUntil: '2020-01-01T00:00:00.000Z',
            }}
            studioContact={sampleStudioContact}
            pricingSummary={null}
            token={SAMPLE_SIGNING_REF}
            locale={locale}
          />,
        );
        expect(expiredHtml).toContain('contract-expired-banner');
        expect(expiredHtml).toContain('studio-contact-card');
        expect(expiredHtml).not.toContain('open-signing-modal-btn');

        // Revoked
        const revokedHtml = renderToStaticMarkup(
          <PublicContractView
            contract={{
              ...activeContract,
              tokenRevokedAt: '2026-11-05T00:00:00.000Z',
            }}
            studioContact={sampleStudioContact}
            pricingSummary={null}
            token={SAMPLE_SIGNING_REF}
            locale={locale}
          />,
        );
        expect(revokedHtml).toContain('contract-revoked-banner');
        expect(revokedHtml).not.toContain('open-signing-modal-btn');

        // Invalid / non-existent
        const invalidHtml = renderToStaticMarkup(
          <PublicContractView
            contract={null}
            studioContact={sampleStudioContact}
            pricingSummary={null}
            token={MISSING_SIGNING_REF}
            locale={locale}
          />,
        );
        expect(invalidHtml).toContain('contract-invalid-banner');
        expect(invalidHtml).toContain('studio@example.org');
        expect(invalidHtml).not.toContain('open-signing-modal-btn');
      }
    });

    it('I1-U01 / I1-U02 / I1-U03 / I1-U04: enforces overflow-wrap on headings, responsive canvas height, motion-reduce spinner, and German terminology', () => {
      // I1-U01: overflow-wrap & min-w-0 on public view heading and clause headings
      currentLocale = 'de';
      const deActiveHtml = renderToStaticMarkup(
        <PublicContractView
          contract={{
            ...activeContract,
            title: 'Hochzeitsfotografie-Rahmenvereinbarung & Nutzungsrechteübertragung',
            renderedBody:
              '# Hochzeitsfotografie-Rahmenvereinbarung\n\n## Nutzungsrechteübertragung',
          }}
          studioContact={sampleStudioContact}
          pricingSummary={samplePricing}
          token={SAMPLE_SIGNING_REF}
          locale="de"
        />,
      );
      expect(deActiveHtml).toContain('[overflow-wrap:anywhere]');
      expect(deActiveHtml).toContain('hyphens-auto');
      expect(deActiveHtml).toContain('min-w-0');

      // I1-U03: German signed banner uses "Abgeschlossen" & gender-inclusive "Kund:in"
      const deSignedHtml = renderToStaticMarkup(
        <PublicContractView
          contract={{
            ...activeContract,
            status: 'signed',
            clientSignedAt: '2026-11-02T10:00:00.000Z',
            clientSignerName: 'Emma Watson',
            clientSignerEmail: 'emma@example.com',
            studioSignedAt: '2026-11-02T11:00:00.000Z',
            studioSignerName: 'Elena Rostova',
            pdfSha256: 'e'.repeat(64),
          }}
          studioContact={sampleStudioContact}
          pricingSummary={samplePricing}
          token={SAMPLE_SIGNING_REF}
          locale="de"
        />,
      );
      expect(deSignedHtml).toContain('Abgeschlossen am');
      expect(deSignedHtml).toContain('Unterschrift Kund:in:');
      expect(deSignedHtml).not.toContain('Ausgeführt am');

      // I1-U02 & I1-U04: modal canvas uses mobile-compact h-[112px] sm:h-[140px] and spinner uses motion-reduce:animate-none
      currentLocale = 'en';
      const submittingModalHtml = renderToStaticMarkup(
        <SigningCeremonyModal
          isOpen={true}
          onClose={vi.fn()}
          contractTitle="Wedding Agreement"
          contractNumber="CTR-2026-0001"
          isSubmitting={true}
          serverError={null}
          defaultName="Emma Watson"
          defaultEmail="emma@example.com"
          initialSignatureType="drawn"
          onSubmit={vi.fn()}
        />,
      );
      expect(submittingModalHtml).toContain('h-[112px] sm:h-[140px]');
      expect(submittingModalHtml).toContain('motion-reduce:animate-none');
    });

    it('AC-3: parses single-line **bold** spans safely and renders <strong> in PublicContractView without raw HTML or XSS', () => {
      expect(parseInlineBoldSegments('')).toEqual([]);
      expect(parseInlineBoldSegments('**Lumière Photo & Film Studio**')).toEqual([
        { text: 'Lumière Photo & Film Studio', bold: true },
      ]);
      expect(parseInlineBoldSegments('Hello **Project** and **Date**!')).toEqual([
        { text: 'Hello ', bold: false },
        { text: 'Project', bold: true },
        { text: ' and ', bold: false },
        { text: 'Date', bold: true },
        { text: '!', bold: false },
      ]);
      expect(parseInlineBoldSegments('Unclosed **literal')).toEqual([
        { text: 'Unclosed **literal', bold: false },
      ]);
      expect(parseInlineBoldSegments('Empty **** markers')).toEqual([
        { text: 'Empty **** markers', bold: false },
      ]);
      expect(parseInlineBoldSegments('Line 1 **unclosed\nLine 2 closed**')).toEqual([
        { text: 'Line 1 **unclosed\nLine 2 closed**', bold: false },
      ]);

      currentLocale = 'en';
      const boldBody = [
        '# **Agreement** Overview',
        '',
        '## **Deliverables** Summary',
        '- **Project**: Golden Hour Portraits',
        '- **Studio**: **Lumière Photo & Film Studio**',
        '',
        'Entered into between **Lumière Photo & Film Studio** and **Emma Watson**.',
        'Unclosed **literal and <script>alert(1)</script> stay safe.',
      ].join('\n');

      const html = renderToStaticMarkup(
        <PublicContractView
          contract={{
            ...activeContract,
            renderedBody: boldBody,
          }}
          studioContact={sampleStudioContact}
          pricingSummary={samplePricing}
          token={SAMPLE_SIGNING_REF}
          locale="en"
        />,
      );

      expect(html).toContain('<strong>Agreement</strong>');
      expect(html).toContain('<strong>Deliverables</strong>');
      expect(html).toContain('<strong>Project</strong>');
      expect(html).toContain('<strong>Lumière Photo &amp; Film Studio</strong>');
      expect(html).toContain('<strong>Emma Watson</strong>');
      expect(html).not.toContain('**Project**');
      expect(html).not.toContain('**Lumière Photo &amp; Film Studio**');
      expect(html).toContain('Unclosed **literal');
      expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
      expect(html).not.toContain('<script>alert(1)</script>');
    });
  });
});
