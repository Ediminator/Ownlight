import type * as React from 'react';
import type { ContractSignatureType } from '@/server/db/schema/contracts';

export type PublicContractLifecycleState =
  'active' | 'signed_by_client' | 'signed' | 'expired' | 'revoked' | 'invalid';

export interface PublicContractStudioContact {
  studioName: string;
  email: string | null;
  phone: string | null;
  address: string | null;
  countersignatureMode: 'pre_signed' | 'explicit';
  signatoryName: string | null;
  signatoryTitle: string | null;
}

export interface PublicContractPricingSummary {
  packageName: string | null;
  deliverables: string[];
  addons: string[];
  subtotalText: string | null;
  taxText: string | null;
  totalText: string | null;
  isKleinunternehmer: boolean;
  kleinunternehmerNotice: string | null;
}

export interface PublicContractData {
  id: string;
  contractNumber: string;
  title: string;
  locale: string;
  status: string;
  renderedBody: string;
  canonicalBodySha256: string;
  sentAt: string | null;
  validUntil: string | null;
  tokenRevokedAt: string | null;
  clientSignedAt: string | null;
  clientSignerName: string | null;
  clientSignerEmail: string | null;
  clientSignatureType: ContractSignatureType | null;
  studioSignedAt: string | null;
  studioSignerName: string | null;
  studioSignerTitle: string | null;
  pdfSha256: string | null;
}

export type ContractBodyBlock =
  | { kind: 'h1'; text: string }
  | { kind: 'h2'; text: string }
  | { kind: 'paragraph'; text: string }
  | { kind: 'list'; items: string[] };

export function unescapeContractHtmlEntities(input: string): string {
  return input
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&amp;', '&');
}

export function createPrefixedTranslator(
  t: (fullKey: string) => string,
  prefix: string,
): (key: string) => string {
  return (key: string) => t(`${prefix}.${key}`);
}

/**
 * Resolves the client-facing lifecycle state of a contract token link.
 */
export function resolveContractLifecycleState(
  contract: {
    status: string;
    tokenRevokedAt?: Date | string | null;
    validUntil?: Date | string | null;
  } | null,
  now: Date = new Date(),
): PublicContractLifecycleState {
  if (!contract) {
    return 'invalid';
  }
  if (contract.tokenRevokedAt !== null && contract.tokenRevokedAt !== undefined) {
    return 'revoked';
  }
  if (contract.status === 'signed') {
    return 'signed';
  }
  if (contract.status === 'signed_by_client') {
    return 'signed_by_client';
  }
  if (contract.status !== 'sent') {
    return 'invalid';
  }
  if (contract.validUntil) {
    const validUntilDate =
      contract.validUntil instanceof Date ? contract.validUntil : new Date(contract.validUntil);
    if (!Number.isNaN(validUntilDate.getTime()) && validUntilDate.getTime() <= now.getTime()) {
      return 'expired';
    }
  }
  return 'active';
}

/**
 * Formats an ISO date string or Date object into a localized medium date.
 */
export function formatContractDate(
  dateValue: Date | string | null | undefined,
  locale = 'en',
): string {
  if (!dateValue) return '';
  const date = typeof dateValue === 'string' ? new Date(dateValue) : dateValue;
  if (Number.isNaN(date.getTime())) {
    return String(dateValue);
  }
  try {
    return new Intl.DateTimeFormat(locale === 'de' ? 'de-DE' : 'en-US', {
      dateStyle: 'medium',
    }).format(date);
  } catch {
    return date.toISOString().slice(0, 10);
  }
}

export interface InlineBoldSegment {
  text: string;
  bold: boolean;
}

/**
 * Parses single-line `**bold**` spans into safe text/bold segments without raw HTML parsing.
 * Unclosed `**` markers, empty `****` spans, and multi-line `**...\n...**` spans stay literal.
 */
export function parseInlineBoldSegments(text: string): InlineBoldSegment[] {
  if (!text) {
    return [];
  }

  const segments: InlineBoldSegment[] = [];
  const pushPlain = (chunk: string) => {
    if (!chunk) return;
    const prev = segments[segments.length - 1];
    if (prev && !prev.bold) {
      prev.text += chunk;
    } else {
      segments.push({ text: chunk, bold: false });
    }
  };

  const lines = text.split('\n');
  for (let lineIdx = 0; lineIdx < lines.length; lineIdx += 1) {
    if (lineIdx > 0) {
      pushPlain('\n');
    }
    const line = lines[lineIdx] ?? '';
    let cursor = 0;

    while (cursor < line.length) {
      const openIdx = line.indexOf('**', cursor);
      if (openIdx === -1) {
        pushPlain(line.slice(cursor));
        break;
      }

      const contentStart = openIdx + 2;
      const closeIdx = line.indexOf('**', contentStart);
      if (closeIdx === -1) {
        pushPlain(line.slice(cursor));
        break;
      }

      if (closeIdx === contentStart) {
        pushPlain(line.slice(cursor, closeIdx + 2));
        cursor = closeIdx + 2;
        continue;
      }

      if (openIdx > cursor) {
        pushPlain(line.slice(cursor, openIdx));
      }
      segments.push({ text: line.slice(contentStart, closeIdx), bold: true });
      cursor = closeIdx + 2;
    }
  }

  return segments;
}

/**
 * Parses snapshotted contract text into safe React-renderable blocks without raw HTML injection.
 */
export function parseContractBodyBlocks(renderedBody: string): ContractBodyBlock[] {
  const normalized = unescapeContractHtmlEntities(renderedBody)
    .replaceAll('\r\n', '\n')
    .replaceAll('\r', '\n');
  const lines = normalized.split('\n');
  const blocks: ContractBodyBlock[] = [];
  let paragraphLines: string[] = [];
  let listItems: string[] = [];

  const flushParagraph = () => {
    if (paragraphLines.length > 0) {
      blocks.push({ kind: 'paragraph', text: paragraphLines.join('\n') });
      paragraphLines = [];
    }
  };

  const flushList = () => {
    if (listItems.length > 0) {
      blocks.push({ kind: 'list', items: listItems });
      listItems = [];
    }
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      flushParagraph();
      flushList();
      continue;
    }

    if (line.startsWith('# ')) {
      flushParagraph();
      flushList();
      blocks.push({ kind: 'h1', text: line.slice(2).trim() });
      continue;
    }

    if (line.startsWith('## ') || line.startsWith('### ')) {
      flushParagraph();
      flushList();
      const headingText = line.replace(/^#{2,3}\s+/, '').trim();
      blocks.push({ kind: 'h2', text: headingText });
      continue;
    }

    if (/^[•\-*]\s+/.test(line)) {
      flushParagraph();
      listItems.push(line.replace(/^[•\-*]\s+/, '').trim());
      continue;
    }

    flushList();
    paragraphLines.push(rawLine.trimEnd());
  }

  flushParagraph();
  flushList();

  return blocks;
}

function readSnapshotString(
  snapshot: Record<string, unknown> | null | undefined,
  dottedKey: string,
): string | null {
  if (!snapshot) return null;
  const map = new Map<string, unknown>(Object.entries(snapshot));
  const direct = map.get(dottedKey);
  if (typeof direct === 'string' && direct.trim()) {
    return unescapeContractHtmlEntities(direct.trim());
  }
  const [ns, field] = dottedKey.split('.');
  if (ns && field) {
    const nested = map.get(ns);
    if (nested && typeof nested === 'object' && !Array.isArray(nested)) {
      const nestedMap = new Map<string, unknown>(Object.entries(nested));
      const val = nestedMap.get(field);
      if (typeof val === 'string' && val.trim()) {
        return unescapeContractHtmlEntities(val.trim());
      }
    }
  }
  return null;
}

function splitSnapshotBullets(raw: string | null): string[] {
  if (!raw) return [];
  return raw
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*[•\-*]\s*/, '').trim())
    .filter(Boolean);
}

function formatMoneySafe(minorUnits: number, currency: string, locale: string): string {
  const intlLocale = locale === 'de' ? 'de-DE' : 'en-US';
  try {
    return new Intl.NumberFormat(intlLocale, {
      style: 'currency',
      currency,
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(minorUnits / 100);
  } catch {
    return `€${(minorUnits / 100).toFixed(2)}`;
  }
}

/**
 * Extracts pricing and deliverables summary from snapshotted merge values and/or accepted proposal.
 */
export function extractContractPricingSummary(
  mergeValuesSnapshot: Record<string, unknown> | null | undefined,
  acceptedProposal: {
    packageName: string;
    includedItems: string[];
    selectedAddons: { name: string; quantity: number; unitPriceMinor: number }[];
    subtotalMinor: number;
    taxMinor: number;
    totalMinor: number;
    currency: string;
  } | null,
  locale: string,
  taxSettings: {
    isKleinunternehmer: boolean;
    kleinunternehmerNotice: string | null;
  },
): PublicContractPricingSummary {
  const snapPackageName = readSnapshotString(mergeValuesSnapshot, 'package.name');
  const snapDeliverables = splitSnapshotBullets(
    readSnapshotString(mergeValuesSnapshot, 'package.deliverables'),
  );
  const snapAddons = splitSnapshotBullets(
    readSnapshotString(mergeValuesSnapshot, 'package.addons'),
  );
  const snapSubtotal = readSnapshotString(mergeValuesSnapshot, 'package.subtotal');
  const snapTax = readSnapshotString(mergeValuesSnapshot, 'package.tax');
  const snapTotal =
    readSnapshotString(mergeValuesSnapshot, 'package.total') ??
    readSnapshotString(mergeValuesSnapshot, 'project.price');

  if (acceptedProposal) {
    return {
      packageName: snapPackageName ?? acceptedProposal.packageName,
      deliverables: snapDeliverables.length > 0 ? snapDeliverables : acceptedProposal.includedItems,
      addons:
        snapAddons.length > 0
          ? snapAddons
          : acceptedProposal.selectedAddons.map(
              (a) =>
                `${a.name} (${String(a.quantity)}x): ${formatMoneySafe(
                  a.unitPriceMinor * a.quantity,
                  acceptedProposal.currency,
                  locale,
                )}`,
            ),
      subtotalText:
        snapSubtotal ??
        formatMoneySafe(acceptedProposal.subtotalMinor, acceptedProposal.currency, locale),
      taxText:
        snapTax ?? formatMoneySafe(acceptedProposal.taxMinor, acceptedProposal.currency, locale),
      totalText:
        snapTotal ??
        formatMoneySafe(acceptedProposal.totalMinor, acceptedProposal.currency, locale),
      isKleinunternehmer: taxSettings.isKleinunternehmer,
      kleinunternehmerNotice: taxSettings.isKleinunternehmer
        ? taxSettings.kleinunternehmerNotice
        : null,
    };
  }

  return {
    packageName: snapPackageName,
    deliverables: snapDeliverables,
    addons: snapAddons,
    subtotalText: snapSubtotal,
    taxText: snapTax,
    totalText: snapTotal,
    isKleinunternehmer: taxSettings.isKleinunternehmer,
    kleinunternehmerNotice: taxSettings.isKleinunternehmer
      ? taxSettings.kleinunternehmerNotice
      : null,
  };
}

export interface SigningFormErrors {
  signerName?: string;
  signerEmail?: string;
  signature?: string;
  consent?: string;
}

export interface SigningModalFormState {
  signerName: string;
  signerEmail: string;
  signatureType: ContractSignatureType;
  drawnDataUri: string;
  hasDrawnInk: boolean;
  typedSignature: string;
  typedSignatureEdited: boolean;
  consentConfirmed: boolean;
  touched: boolean;
  errors: SigningFormErrors;
}

export function createInitialSigningModalState(
  defaultName = '',
  defaultEmail = '',
): SigningModalFormState {
  return {
    signerName: defaultName,
    signerEmail: defaultEmail,
    signatureType: 'drawn',
    drawnDataUri: '',
    hasDrawnInk: false,
    typedSignature: defaultName,
    typedSignatureEdited: false,
    consentConfirmed: false,
    touched: false,
    errors: {},
  };
}

export function validateSigningCeremonyForm(
  state: Pick<
    SigningModalFormState,
    | 'signerName'
    | 'signerEmail'
    | 'signatureType'
    | 'drawnDataUri'
    | 'hasDrawnInk'
    | 'typedSignature'
    | 'consentConfirmed'
  >,
  tValidation: (key: string) => string,
): { valid: boolean; errors: SigningFormErrors } {
  const errors: SigningFormErrors = {};

  const cleanName = state.signerName.trim();
  if (!cleanName) {
    errors.signerName = tValidation('nameRequired');
  } else if (cleanName.length > 200) {
    errors.signerName = tValidation('nameTooLong');
  }

  const cleanEmail = state.signerEmail.trim();
  if (!cleanEmail) {
    errors.signerEmail = tValidation('emailRequired');
  } else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
    errors.signerEmail = tValidation('emailInvalid');
  }

  if (state.signatureType === 'drawn') {
    if (!state.hasDrawnInk || !state.drawnDataUri.startsWith('data:image/png;base64,')) {
      errors.signature = tValidation('signatureRequired');
    }
  } else if (!state.typedSignature.trim()) {
    errors.signature = tValidation('signatureRequired');
  }

  if (!state.consentConfirmed) {
    errors.consent = tValidation('consentRequired');
  }

  return {
    valid: Object.keys(errors).length === 0,
    errors,
  };
}

export type SigningModalAction =
  | { type: 'CHANGE_NAME'; value: string; t: (k: string) => string }
  | { type: 'CHANGE_EMAIL'; value: string; t: (k: string) => string }
  | { type: 'SET_SIGNATURE_TYPE'; value: ContractSignatureType; t: (k: string) => string }
  | { type: 'SET_DRAWN_SIGNATURE'; dataUri: string; t: (k: string) => string }
  | { type: 'CLEAR_DRAWN_SIGNATURE'; t: (k: string) => string }
  | { type: 'CHANGE_TYPED_SIGNATURE'; value: string; t: (k: string) => string }
  | { type: 'CHANGE_CONSENT'; value: boolean; t: (k: string) => string }
  | { type: 'SET_DEFAULTS'; defaultName: string; defaultEmail: string }
  | { type: 'SUBMIT_ATTEMPT'; t: (k: string) => string };

export function signingModalReducer(
  state: SigningModalFormState,
  action: SigningModalAction,
): SigningModalFormState {
  switch (action.type) {
    case 'CHANGE_NAME': {
      const next: SigningModalFormState = {
        ...state,
        signerName: action.value,
        typedSignature: state.typedSignatureEdited ? state.typedSignature : action.value,
      };
      return {
        ...next,
        errors: state.touched ? validateSigningCeremonyForm(next, action.t).errors : state.errors,
      };
    }
    case 'CHANGE_EMAIL': {
      const next: SigningModalFormState = { ...state, signerEmail: action.value };
      return {
        ...next,
        errors: state.touched ? validateSigningCeremonyForm(next, action.t).errors : state.errors,
      };
    }
    case 'SET_SIGNATURE_TYPE': {
      const next: SigningModalFormState = { ...state, signatureType: action.value };
      return {
        ...next,
        errors: state.touched ? validateSigningCeremonyForm(next, action.t).errors : state.errors,
      };
    }
    case 'SET_DRAWN_SIGNATURE': {
      const next: SigningModalFormState = {
        ...state,
        drawnDataUri: action.dataUri,
        hasDrawnInk: Boolean(action.dataUri),
      };
      return {
        ...next,
        errors: state.touched ? validateSigningCeremonyForm(next, action.t).errors : state.errors,
      };
    }
    case 'CLEAR_DRAWN_SIGNATURE': {
      const next: SigningModalFormState = {
        ...state,
        drawnDataUri: '',
        hasDrawnInk: false,
      };
      return {
        ...next,
        errors: state.touched ? validateSigningCeremonyForm(next, action.t).errors : state.errors,
      };
    }
    case 'CHANGE_TYPED_SIGNATURE': {
      const next: SigningModalFormState = {
        ...state,
        typedSignature: action.value,
        typedSignatureEdited: true,
      };
      return {
        ...next,
        errors: state.touched ? validateSigningCeremonyForm(next, action.t).errors : state.errors,
      };
    }
    case 'CHANGE_CONSENT': {
      const next: SigningModalFormState = { ...state, consentConfirmed: action.value };
      return {
        ...next,
        errors: state.touched ? validateSigningCeremonyForm(next, action.t).errors : state.errors,
      };
    }
    case 'SET_DEFAULTS': {
      const nextName = state.signerName || action.defaultName;
      return {
        ...state,
        signerName: nextName,
        signerEmail: state.signerEmail || action.defaultEmail,
        typedSignature: state.typedSignatureEdited
          ? state.typedSignature
          : state.typedSignature || action.defaultName,
      };
    }
    case 'SUBMIT_ATTEMPT': {
      const validation = validateSigningCeremonyForm(state, action.t);
      return {
        ...state,
        touched: true,
        errors: validation.errors,
      };
    }
  }
}

export function buildSignContractPayload(
  token: string,
  state: Pick<
    SigningModalFormState,
    'signerName' | 'signerEmail' | 'signatureType' | 'drawnDataUri' | 'typedSignature'
  >,
) {
  return {
    token,
    signerName: state.signerName.trim(),
    signerEmail: state.signerEmail.trim(),
    signatureType: state.signatureType,
    signatureData:
      state.signatureType === 'drawn' ? state.drawnDataUri : state.typedSignature.trim(),
    consentConfirmed: true as const,
  };
}

export function mapSigningServerErrorCode(code: string, tError: (key: string) => string): string {
  switch (code) {
    case 'RATE_LIMITED':
      return tError('rateLimited');
    case 'EXPIRED':
      return tError('expired');
    case 'REVOKED':
      return tError('revoked');
    case 'ALREADY_SIGNED':
      return tError('alreadySigned');
    default:
      return tError('generic');
  }
}

export interface CanvasDrawController {
  handlePointerDown: (e: React.PointerEvent<HTMLCanvasElement>) => void;
  handlePointerMove: (e: React.PointerEvent<HTMLCanvasElement>) => void;
  handlePointerUp: (e: React.PointerEvent<HTMLCanvasElement>) => void;
  handleKeyDown: (e: React.KeyboardEvent<HTMLCanvasElement>) => void;
  clearCanvas: () => void;
}

const KEYBOARD_STEP_PX = 14;

export interface CanvasDrawState {
  isDrawing: boolean;
  keyboardPenDown: boolean;
  keyboardPos: { x: number; y: number };
}

const canvasDrawStateMap = new WeakMap<HTMLCanvasElement, CanvasDrawState>();

function getCanvasDrawState(canvas: HTMLCanvasElement): CanvasDrawState {
  let st = canvasDrawStateMap.get(canvas);
  if (!st) {
    st = { isDrawing: false, keyboardPenDown: false, keyboardPos: { x: 40, y: 80 } };
    canvasDrawStateMap.set(canvas, st);
  }
  return st;
}

/**
 * Pure controller factory for the HTML5 signature canvas pad supporting pointer (mouse/touch/stylus)
 * and accessible keyboard drawing (Space/Enter toggles pen, Arrow keys draw strokes).
 */
export function createCanvasDrawController(params: {
  canvasId: string;
  disabled: boolean;
  onDrawnChange: (dataUri: string) => void;
}): CanvasDrawController {
  const { canvasId, disabled, onDrawnChange } = params;

  const getCtx = (
    canvas: HTMLCanvasElement | null,
  ): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } | null => {
    if (!canvas) return null;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.strokeStyle = '#0f172a';
    ctx.lineWidth = 2.5;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    return { canvas, ctx };
  };

  const getPoint = (canvas: HTMLCanvasElement, clientX: number, clientY: number) => {
    const rect = canvas.getBoundingClientRect();
    const scaleX = rect.width > 0 ? canvas.width / rect.width : 1;
    const scaleY = rect.height > 0 ? canvas.height / rect.height : 1;
    return {
      x: (clientX - rect.left) * scaleX,
      y: (clientY - rect.top) * scaleY,
    };
  };

  const exportSignature = (canvas: HTMLCanvasElement) => {
    const dataUri = canvas.toDataURL('image/png');
    onDrawnChange(dataUri);
  };

  return {
    handlePointerDown: (e: React.PointerEvent<HTMLCanvasElement>) => {
      if (disabled) return;
      const target = getCtx(e.currentTarget);
      if (!target) return;
      const { canvas, ctx } = target;
      const st = getCanvasDrawState(canvas);
      const pt = getPoint(canvas, e.clientX, e.clientY);
      st.isDrawing = true;
      if (typeof canvas.setPointerCapture === 'function') {
        try {
          canvas.setPointerCapture(e.pointerId);
        } catch {
          // Ignore synthetic events without active pointerId
        }
      }
      ctx.beginPath();
      ctx.moveTo(pt.x, pt.y);
      ctx.lineTo(pt.x + 0.5, pt.y + 0.5);
      ctx.stroke();
    },

    handlePointerMove: (e: React.PointerEvent<HTMLCanvasElement>) => {
      if (disabled) return;
      const target = getCtx(e.currentTarget);
      if (!target) return;
      const { canvas, ctx } = target;
      const st = getCanvasDrawState(canvas);
      if (!st.isDrawing) return;
      const pt = getPoint(canvas, e.clientX, e.clientY);
      ctx.lineTo(pt.x, pt.y);
      ctx.stroke();
    },

    handlePointerUp: (e: React.PointerEvent<HTMLCanvasElement>) => {
      const canvas = e.currentTarget;
      const st = getCanvasDrawState(canvas);
      if (!st.isDrawing) return;
      st.isDrawing = false;
      exportSignature(canvas);
    },

    handleKeyDown: (e: React.KeyboardEvent<HTMLCanvasElement>) => {
      if (disabled) return;
      const target = getCtx(e.currentTarget);
      if (!target) return;
      const { canvas, ctx } = target;
      const st = getCanvasDrawState(canvas);

      if (e.key === ' ' || e.key === 'Enter') {
        e.preventDefault();
        st.keyboardPenDown = !st.keyboardPenDown;
        if (st.keyboardPenDown) {
          const { x, y } = st.keyboardPos;
          ctx.beginPath();
          ctx.moveTo(x, y);
          ctx.lineTo(x + 2, y);
          ctx.stroke();
          exportSignature(canvas);
        }
        return;
      }

      let dx = 0;
      let dy = 0;
      if (e.key === 'ArrowRight') dx = KEYBOARD_STEP_PX;
      else if (e.key === 'ArrowLeft') dx = -KEYBOARD_STEP_PX;
      else if (e.key === 'ArrowDown') dy = KEYBOARD_STEP_PX;
      else if (e.key === 'ArrowUp') dy = -KEYBOARD_STEP_PX;
      else return;

      e.preventDefault();
      const prev = st.keyboardPos;
      const nextX = Math.max(8, Math.min(canvas.width - 8, prev.x + dx));
      const nextY = Math.max(8, Math.min(canvas.height - 8, prev.y + dy));
      st.keyboardPos = { x: nextX, y: nextY };

      if (st.keyboardPenDown) {
        ctx.beginPath();
        ctx.moveTo(prev.x, prev.y);
        ctx.lineTo(nextX, nextY);
        ctx.stroke();
        exportSignature(canvas);
      }
    },

    clearCanvas: () => {
      const canvas =
        typeof document !== 'undefined'
          ? (document.getElementById(canvasId) as HTMLCanvasElement | null)
          : null;
      if (canvas) {
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.clearRect(0, 0, canvas.width, canvas.height);
        }
        const st = getCanvasDrawState(canvas);
        st.isDrawing = false;
        st.keyboardPenDown = false;
        st.keyboardPos = { x: 40, y: 80 };
      }
      onDrawnChange('');
    },
  };
}

export interface SigningModalController {
  handleOpenChange: (open: boolean) => void;
  handleCloseAutoFocus: (e: Event) => void;
  handleNameChange: (e: React.ChangeEvent<HTMLInputElement>) => void;
  handleEmailChange: (e: React.ChangeEvent<HTMLInputElement>) => void;
  handleSelectDrawTab: () => void;
  handleSelectTypeTab: () => void;
  handleTabKeyDown: (e: React.KeyboardEvent<HTMLButtonElement>) => void;
  handleDrawnChange: (dataUri: string) => void;
  handleTypedSignatureChange: (e: React.ChangeEvent<HTMLInputElement>) => void;
  handleConsentChange: (e: React.ChangeEvent<HTMLInputElement>) => void;
  handleSubmit: (e: React.SyntheticEvent<HTMLFormElement>) => Promise<void>;
  handleFormSubmit: (e: React.SyntheticEvent<HTMLFormElement>) => void;
}

/**
 * Maps validation errors to the DOM ID of the first invalid form control so failed submits
 * can focus and scroll the first invalid input or error state cleanly into mobile viewports.
 */
export function resolveFirstValidationErrorElementId(
  errors: SigningModalFormState['errors'],
  signatureType: ContractSignatureType,
): string | null {
  if (errors.signerName) return 'signing-legal-name';
  if (errors.signerEmail) return 'signing-email';
  if (errors.signature) {
    return signatureType === 'drawn' ? 'signature-canvas' : 'signing-typed-input';
  }
  if (errors.consent) return 'signing-consent-checkbox';
  return null;
}

/**
 * Pure controller factory for SigningCeremonyModal to keep TSX declarative and testable.
 */
export function createSigningModalController(params: {
  state: SigningModalFormState;
  dispatch: React.Dispatch<SigningModalAction>;
  tValidation: (k: string) => string;
  triggerRef?: React.RefObject<HTMLButtonElement | null>;
  onClose: () => void;
  onSubmit: (data: {
    signerName: string;
    signerEmail: string;
    signatureType: ContractSignatureType;
    signatureData: string;
    consentConfirmed: true;
  }) => Promise<void> | void;
}): SigningModalController {
  const { state, dispatch, tValidation, triggerRef, onClose, onSubmit } = params;

  const focusTabById = (id: string) => {
    if (typeof document !== 'undefined') {
      document.getElementById(id)?.focus();
    }
  };

  const handleSubmit = async (e: React.SyntheticEvent<HTMLFormElement>) => {
    e.preventDefault();
    dispatch({ type: 'SUBMIT_ATTEMPT', t: tValidation });
    const validation = validateSigningCeremonyForm(state, tValidation);
    if (!validation.valid) {
      const targetId = resolveFirstValidationErrorElementId(validation.errors, state.signatureType);
      if (targetId && typeof document !== 'undefined') {
        const el = document.getElementById(targetId);
        if (el) {
          if (typeof el.scrollIntoView === 'function') {
            el.scrollIntoView({ block: 'center', behavior: 'smooth' });
          }
          el.focus({ preventScroll: true });
        }
      }
      return;
    }
    const signatureData =
      state.signatureType === 'drawn' ? state.drawnDataUri : state.typedSignature.trim();
    await onSubmit({
      signerName: state.signerName.trim(),
      signerEmail: state.signerEmail.trim(),
      signatureType: state.signatureType,
      signatureData,
      consentConfirmed: true,
    });
  };

  return {
    handleOpenChange: (open: boolean) => {
      if (!open) onClose();
    },
    handleCloseAutoFocus: (e: Event) => {
      if (triggerRef?.current) {
        e.preventDefault();
        triggerRef.current.focus();
      }
    },
    handleNameChange: (e: React.ChangeEvent<HTMLInputElement>) => {
      dispatch({ type: 'CHANGE_NAME', value: e.target.value, t: tValidation });
    },
    handleEmailChange: (e: React.ChangeEvent<HTMLInputElement>) => {
      dispatch({ type: 'CHANGE_EMAIL', value: e.target.value, t: tValidation });
    },
    handleSelectDrawTab: () => {
      dispatch({ type: 'SET_SIGNATURE_TYPE', value: 'drawn', t: tValidation });
    },
    handleSelectTypeTab: () => {
      dispatch({ type: 'SET_SIGNATURE_TYPE', value: 'typed', t: tValidation });
    },
    handleTabKeyDown: (e: React.KeyboardEvent<HTMLButtonElement>) => {
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'Home' || e.key === 'End') {
        e.preventDefault();
        if (e.key === 'Home') {
          dispatch({ type: 'SET_SIGNATURE_TYPE', value: 'drawn', t: tValidation });
          focusTabById('signature-tab-draw');
          return;
        }
        if (e.key === 'End') {
          dispatch({ type: 'SET_SIGNATURE_TYPE', value: 'typed', t: tValidation });
          focusTabById('signature-tab-type');
          return;
        }
        const nextType: ContractSignatureType = state.signatureType === 'drawn' ? 'typed' : 'drawn';
        dispatch({ type: 'SET_SIGNATURE_TYPE', value: nextType, t: tValidation });
        focusTabById(nextType === 'drawn' ? 'signature-tab-draw' : 'signature-tab-type');
      }
    },
    handleDrawnChange: (dataUri: string) => {
      if (dataUri) {
        dispatch({ type: 'SET_DRAWN_SIGNATURE', dataUri, t: tValidation });
      } else {
        dispatch({ type: 'CLEAR_DRAWN_SIGNATURE', t: tValidation });
      }
    },
    handleTypedSignatureChange: (e: React.ChangeEvent<HTMLInputElement>) => {
      dispatch({ type: 'CHANGE_TYPED_SIGNATURE', value: e.target.value, t: tValidation });
    },
    handleConsentChange: (e: React.ChangeEvent<HTMLInputElement>) => {
      dispatch({ type: 'CHANGE_CONSENT', value: e.target.checked, t: tValidation });
    },
    handleSubmit,
    handleFormSubmit: (e: React.SyntheticEvent<HTMLFormElement>) => {
      void handleSubmit(e);
    },
  };
}

export interface SignContractActionFnResult {
  success: boolean;
  code?: string;
  error?: string;
  data?: {
    contractId: string;
    contractNumber: string;
    status: string;
    clientSignedAt: string;
    studioSignedAt: string | null;
    pdfAvailable: boolean;
  };
}

export type SignContractActionFn = (input: {
  token: string;
  signerName: string;
  signerEmail: string;
  signatureType: ContractSignatureType;
  signatureData: string;
  consentConfirmed: true;
}) => Promise<SignContractActionFnResult>;

export interface PublicContractViewController {
  handleOpenModal: () => void;
  handleCloseModal: () => void;
  handleSignSubmit: (formData: {
    signerName: string;
    signerEmail: string;
    signatureType: ContractSignatureType;
    signatureData: string;
    consentConfirmed: true;
  }) => Promise<void>;
}

/**
 * Pure controller factory for PublicContractView interactions.
 */
export function createPublicContractViewController(params: {
  token: string;
  setModalOpen: (open: boolean) => void;
  setIsSubmitting: (submitting: boolean) => void;
  setServerError: (error: string | null) => void;
  setContractState: React.Dispatch<React.SetStateAction<PublicContractData>>;
  tError: (key: string) => string;
  signAction: SignContractActionFn;
}): PublicContractViewController {
  const {
    token,
    setModalOpen,
    setIsSubmitting,
    setServerError,
    setContractState,
    tError,
    signAction,
  } = params;

  return {
    handleOpenModal: () => {
      setServerError(null);
      setModalOpen(true);
    },
    handleCloseModal: () => {
      setModalOpen(false);
    },
    handleSignSubmit: async (formData) => {
      setIsSubmitting(true);
      setServerError(null);
      try {
        const result = await signAction({
          token,
          signerName: formData.signerName,
          signerEmail: formData.signerEmail,
          signatureType: formData.signatureType,
          signatureData: formData.signatureData,
          consentConfirmed: formData.consentConfirmed,
        });

        if (!result.success || !result.data) {
          setServerError(mapSigningServerErrorCode(result.code ?? 'INTERNAL_ERROR', tError));
          return;
        }

        const signedData = result.data;
        setContractState((prev) => ({
          ...prev,
          status: signedData.status,
          clientSignedAt: signedData.clientSignedAt,
          clientSignerName: formData.signerName,
          clientSignerEmail: formData.signerEmail,
          clientSignatureType: formData.signatureType,
          studioSignedAt: signedData.studioSignedAt,
        }));
        setModalOpen(false);
      } catch {
        setServerError(tError('generic'));
      } finally {
        setIsSubmitting(false);
      }
    },
  };
}
