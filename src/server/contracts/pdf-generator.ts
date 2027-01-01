import 'server-only';
import {
  PDFDocument,
  PageSizes,
  StandardFonts,
  rgb,
  type PDFFont,
  type PDFImage,
  type PDFPage,
} from 'pdf-lib';
import type { DbClient } from '@/server/db/client';
import { formatCurrency } from '@/lib/formatters';
import { ContractForbiddenError } from './repo';
import { resolveContractServiceAuth, type ContractServiceAuthInput } from './service-auth';
import {
  anonymizeIpSubnet,
  computeCanonicalBodySha256,
  getLegalAdmissibilityClause,
  truncateUserAgent,
} from './ses-engine';

const MAX_BODY_CHARS = 512_000;
const MAX_TITLE_CHARS = 500;
const MAX_SIGNATURE_DATA_CHARS = 350_000;
const MAX_PNG_WIDTH = 2048;
const MAX_PNG_HEIGHT = 2048;
const MAX_PNG_PIXELS = 2_000_000;

const PAGE_WIDTH = PageSizes.A4[0];
const PAGE_HEIGHT = PageSizes.A4[1];
const MARGIN_X = 50;
const TOP_CONTENT_Y = PAGE_HEIGHT - 84;
const BOTTOM_MARGIN_Y = 64;
const CONTENT_WIDTH = PAGE_WIDTH - MARGIN_X * 2;

const COLOR_TEXT = rgb(0.11, 0.12, 0.15);
const COLOR_MUTED = rgb(0.38, 0.41, 0.47);
const COLOR_RULE = rgb(0.82, 0.84, 0.88);
const COLOR_BOX_BG = rgb(0.97, 0.975, 0.985);
const COLOR_ACCENT = rgb(0.15, 0.25, 0.45);

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;

export class ContractPdfValidationError extends Error {
  public readonly code = 'PDF_VALIDATION_ERROR';
  public readonly statusCode = 400;

  constructor(message: string) {
    super(message);
    this.name = 'ContractPdfValidationError';
  }
}

export interface ContractPricingSummaryInput {
  packageName?: string | null;
  deliverables?: string[];
  addons?: string[];
  lineItems?: {
    description: string;
    quantity?: number;
    unitPriceMinor?: number;
    totalMinor: number;
  }[];
  subtotalMinor?: number | null;
  taxMinor?: number | null;
  totalMinor?: number | null;
  currency?: string | null;
  isKleinunternehmer?: boolean;
  kleinunternehmerNotice?: string | null;
}

export interface ContractPdfInput {
  id?: string;
  contractNumber: string;
  title: string;
  locale?: string | null;
  renderedBody: string;
  canonicalBodySha256?: string | null;
  mergeValuesSnapshot?: Record<string, unknown> | null;
  pricingSummary?: ContractPricingSummaryInput | null;
  clientSignedAt?: Date | string | null;
  clientSignerName?: string | null;
  clientSignerEmail?: string | null;
  clientSignatureType?: 'drawn' | 'typed' | null;
  clientSignatureData?: string | null;
  clientIpAnonymized?: string | null;
  clientUserAgent?: string | null;
  studioSignedAt?: Date | string | null;
  studioSignerName?: string | null;
  studioSignerTitle?: string | null;
  studioSignatureData?: string | null;
  createdAt?: Date | string | null;
}

export interface StudioPdfSettingsInput {
  studio_name: string;
  contract_signatory_name?: string | null;
  contract_signatory_title?: string | null;
  studio_address_line1?: string | null;
  studio_address_line2?: string | null;
  studio_postal_code?: string | null;
  studio_city?: string | null;
  studio_country_code?: string | null;
  studio_phone?: string | null;
  studio_email?: string | null;
  tax_number?: string | null;
  vat_id?: string | null;
  currency?: string | null;
}

export interface GenerateContractPdfOptions {
  auth?: ContractServiceAuthInput;
  client?: DbClient;
  generatedAt?: Date;
}

interface FontSet {
  regular: PDFFont;
  bold: PDFFont;
  oblique: PDFFont;
  mono: PDFFont;
}

interface PdfLabels {
  pageOf: (page: number, total: number) => string;
  confidentialFooter: string;
  contractLabel: string;
  studioLabel: string;
  clientLabel: string;
  issuedAtLabel: string;
  pricingHeading: string;
  packageLabel: string;
  deliverablesLabel: string;
  addonsLabel: string;
  subtotalLabel: string;
  taxLabel: string;
  totalLabel: string;
  signaturesHeading: string;
  studioSignatureHeading: string;
  clientSignatureHeading: string;
  signedAtLabel: string;
  pendingSignature: string;
  certificateHeading: string;
  integritySectionHeading: string;
  canonicalHashLabel: string;
  pdfCreatedLabel: string;
  clientAuditSectionHeading: string;
  legalNameLabel: string;
  verifiedEmailLabel: string;
  signatureModeLabel: string;
  ipSubnetLabel: string;
  userAgentLabel: string;
  studioAuditSectionHeading: string;
  signatoryTitleLabel: string;
}

function getLabels(locale: 'en' | 'de'): PdfLabels {
  if (locale === 'de') {
    return {
      pageOf: (page, total) => `Seite ${String(page)} von ${String(total)}`,
      confidentialFooter: 'Vertraulich — Rechtsverbindliche Vereinbarung',
      contractLabel: 'Vertragsnummer',
      studioLabel: 'Fotostudio',
      clientLabel: 'Kunde / Auftraggeber',
      issuedAtLabel: 'Erstellt (UTC)',
      pricingHeading: 'Leistungs- & Preisübersicht',
      packageLabel: 'Paket',
      deliverablesLabel: 'Enthaltene Leistungen',
      addonsLabel: 'Zusatzleistungen',
      subtotalLabel: 'Zwischensumme',
      taxLabel: 'Steuer / MwSt.',
      totalLabel: 'Gesamtbetrag',
      signaturesHeading: 'Unterschriften',
      studioSignatureHeading: 'Unterschrift Studio',
      clientSignatureHeading: 'Unterschrift Kunde',
      signedAtLabel: 'Unterzeichnet (UTC)',
      pendingSignature: 'Ausstehend',
      certificateHeading: 'Signaturprotokoll & Prüfpfad (Certificate of Signature)',
      integritySectionHeading: 'Dokumentenintegrität',
      canonicalHashLabel: 'Kanonischer Vertragstext SHA-256',
      pdfCreatedLabel: 'PDF-Erstellungszeitpunkt (UTC)',
      clientAuditSectionHeading: 'Signaturdaten Kunde (SES)',
      legalNameLabel: 'Vollständiger Name',
      verifiedEmailLabel: 'Bestätigte E-Mail',
      signatureModeLabel: 'Signaturmodus',
      ipSubnetLabel: 'Anonymisiertes IP-Subnetz',
      userAgentLabel: 'Browser / User-Agent',
      studioAuditSectionHeading: 'Gegenzeichnung Studio',
      signatoryTitleLabel: 'Funktion / Titel',
    };
  }

  return {
    pageOf: (page, total) => `Page ${String(page)} of ${String(total)}`,
    confidentialFooter: 'Confidential — Binding Legal Agreement',
    contractLabel: 'Contract Number',
    studioLabel: 'Studio',
    clientLabel: 'Client',
    issuedAtLabel: 'Created (UTC)',
    pricingHeading: 'Commission & Pricing Summary',
    packageLabel: 'Package',
    deliverablesLabel: 'Included Deliverables',
    addonsLabel: 'Selected Add-ons',
    subtotalLabel: 'Subtotal',
    taxLabel: 'Tax',
    totalLabel: 'Total Price',
    signaturesHeading: 'Signatures',
    studioSignatureHeading: 'Studio Signature',
    clientSignatureHeading: 'Client Signature',
    signedAtLabel: 'Signed (UTC)',
    pendingSignature: 'Pending',
    certificateHeading: 'Certificate of Signature & Audit Trail',
    integritySectionHeading: 'Document Integrity',
    canonicalHashLabel: 'Canonical UTF-8 Contract Text SHA-256',
    pdfCreatedLabel: 'PDF Generation Timestamp (UTC)',
    clientAuditSectionHeading: 'Client Signatory Metadata (SES)',
    legalNameLabel: 'Full Legal Name',
    verifiedEmailLabel: 'Verified Email',
    signatureModeLabel: 'Signature Mode',
    ipSubnetLabel: 'Anonymised IP Subnet',
    userAgentLabel: 'User-Agent',
    studioAuditSectionHeading: 'Studio Countersignature Metadata',
    signatoryTitleLabel: 'Role / Title',
  };
}

function toDate(value: Date | string | null | undefined): Date | null {
  if (!value) return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

function formatUtcIso(value: Date | string | null | undefined): string {
  const d = toDate(value);
  return d ? d.toISOString() : '—';
}

function unescapeHtmlEntities(input: string): string {
  return input
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&amp;', '&');
}

const CP1252_EXTENDED_CHARS = new Set([
  '\u20ac', // €
  '\u201a', // ‚
  '\u0192', // ƒ
  '\u201e', // „
  '\u2026', // …
  '\u2020', // †
  '\u2021', // ‡
  '\u02c6', // ˆ
  '\u2030', // ‰
  '\u0160', // Š
  '\u2039', // ‹
  '\u0152', // Œ
  '\u017d', // Ž
  '\u2018', // ‘
  '\u2019', // ’
  '\u201c', // “
  '\u201d', // ”
  '\u2022', // •
  '\u2013', // –
  '\u2014', // —
  '\u02dc', // ˜
  '\u2122', // ™
  '\u0161', // š
  '\u203a', // ›
  '\u0153', // œ
  '\u017e', // ž
  '\u0178', // Ÿ
]);

function isWinAnsiChar(ch: string): boolean {
  const code = ch.charCodeAt(0);
  if (ch.length === 1 && ((code >= 0x20 && code <= 0x7e) || (code >= 0xa0 && code <= 0xff))) {
    return true;
  }
  return CP1252_EXTENDED_CHARS.has(ch);
}

function sanitizeForWinAnsi(raw: string): string {
  const normalized = raw
    .normalize('NFC')
    .replace(/[\u00A0\u202F\u2007\u2009]/g, ' ')
    .replaceAll('\t', '  ')
    .replaceAll('\u2026', '...')
    .replace(/[\u2010\u2011\u2212]/g, '-')
    // Strip ASCII control characters while keeping spaces
    .replace(/[\x00-\x1F\x7F]/g, '');

  let output = '';
  for (const ch of normalized) {
    output += isWinAnsiChar(ch) ? ch : '?';
  }
  return output;
}

type WidthCache = Map<PDFFont, Map<number, Map<string, number>>>;

function measureTextWidth(
  cache: WidthCache,
  font: PDFFont,
  fontSize: number,
  text: string,
): number {
  let bySize = cache.get(font);
  if (!bySize) {
    bySize = new Map();
    cache.set(font, bySize);
  }
  let byWord = bySize.get(fontSize);
  if (!byWord) {
    byWord = new Map();
    bySize.set(fontSize, byWord);
  }
  const cached = byWord.get(text);
  if (cached !== undefined) {
    return cached;
  }
  const width = font.widthOfTextAtSize(text, fontSize);
  byWord.set(text, width);
  return width;
}

function wrapText(
  text: string,
  font: PDFFont,
  fontSize: number,
  maxWidth: number,
  widthCache?: WidthCache,
): string[] {
  if (!text) return [''];
  const words = text.split(/\s+/).filter((w) => w.length > 0);
  if (words.length === 0) return [''];

  const measure = (token: string) =>
    widthCache
      ? measureTextWidth(widthCache, font, fontSize, token)
      : font.widthOfTextAtSize(token, fontSize);

  const lines: string[] = [];
  const spaceWidth = measure(' ');
  let currentLine = '';
  let currentWidth = 0;

  const pushLongToken = (token: string) => {
    let chunk = '';
    let chunkWidth = 0;
    for (const ch of token) {
      const chWidth = measure(ch);
      if (chunkWidth + chWidth <= maxWidth || chunk.length === 0) {
        chunk += ch;
        chunkWidth += chWidth;
      } else {
        lines.push(chunk);
        chunk = ch;
        chunkWidth = chWidth;
      }
    }
    if (chunk) {
      currentLine = chunk;
      currentWidth = chunkWidth;
    }
  };

  for (const word of words) {
    const wordWidth = measure(word);
    if (!currentLine) {
      if (wordWidth <= maxWidth) {
        currentLine = word;
        currentWidth = wordWidth;
      } else {
        pushLongToken(word);
      }
      continue;
    }

    if (currentWidth + spaceWidth + wordWidth <= maxWidth) {
      currentLine = `${currentLine} ${word}`;
      currentWidth += spaceWidth + wordWidth;
    } else {
      lines.push(currentLine);
      currentLine = '';
      currentWidth = 0;
      if (wordWidth <= maxWidth) {
        currentLine = word;
        currentWidth = wordWidth;
      } else {
        pushLongToken(word);
      }
    }
  }

  if (currentLine) {
    lines.push(currentLine);
  }

  return lines.length > 0 ? lines : [''];
}

function getSnapshotString(
  snapshot: Record<string, unknown> | null | undefined,
  dottedKey: string,
): string | null {
  if (!snapshot) return null;
  const entries = new Map<string, unknown>(Object.entries(snapshot));
  const direct = entries.get(dottedKey);
  if (typeof direct === 'string' && direct.trim()) {
    return unescapeHtmlEntities(direct.trim());
  }
  const [ns, field] = dottedKey.split('.');
  if (ns && field) {
    const nested = entries.get(ns);
    if (nested && typeof nested === 'object' && !Array.isArray(nested)) {
      const nestedEntries = new Map<string, unknown>(Object.entries(nested));
      const val = nestedEntries.get(field);
      if (typeof val === 'string' && val.trim()) {
        return unescapeHtmlEntities(val.trim());
      }
    }
  }
  return null;
}

function splitBullets(raw: string | null): string[] {
  if (!raw) return [];
  return raw
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*[•\-*]\s*/, '').trim())
    .filter(Boolean);
}

interface ResolvedPricing {
  hasContent: boolean;
  packageName: string | null;
  deliverables: string[];
  addons: string[];
  subtotalText: string | null;
  taxText: string | null;
  totalText: string | null;
  kleinunternehmerNotice: string | null;
}

function resolvePricing(
  contract: ContractPdfInput,
  studio: StudioPdfSettingsInput,
  locale: 'en' | 'de',
): ResolvedPricing {
  const summary = contract.pricingSummary;
  const snap = contract.mergeValuesSnapshot;
  const intlLocale = locale === 'de' ? 'de-DE' : 'en-US';
  const currency =
    summary?.currency ?? getSnapshotString(snap, 'project.currency') ?? studio.currency ?? 'EUR';

  if (summary) {
    const deliverables = [...(summary.deliverables ?? [])];
    const addons = [...(summary.addons ?? [])];
    if (summary.lineItems && summary.lineItems.length > 0) {
      for (const item of summary.lineItems) {
        const qty = item.quantity ?? 1;
        const priceStr = formatCurrency(item.totalMinor, currency, intlLocale);
        addons.push(`${item.description} (${String(qty)}x): ${priceStr}`);
      }
    }

    const subtotalText =
      summary.subtotalMinor !== null && summary.subtotalMinor !== undefined
        ? formatCurrency(summary.subtotalMinor, currency, intlLocale)
        : null;
    const taxText =
      summary.taxMinor !== null && summary.taxMinor !== undefined
        ? formatCurrency(summary.taxMinor, currency, intlLocale)
        : null;
    const totalText =
      summary.totalMinor !== null && summary.totalMinor !== undefined
        ? formatCurrency(summary.totalMinor, currency, intlLocale)
        : null;

    const hasContent = Boolean(
      summary.packageName ??
      subtotalText ??
      taxText ??
      totalText ??
      (deliverables.length > 0 || addons.length > 0 ? true : null),
    );

    return {
      hasContent,
      packageName: summary.packageName ?? null,
      deliverables,
      addons,
      subtotalText,
      taxText,
      totalText,
      kleinunternehmerNotice: summary.isKleinunternehmer
        ? (summary.kleinunternehmerNotice ?? null)
        : null,
    };
  }

  const packageName = getSnapshotString(snap, 'package.name');
  const deliverables = splitBullets(getSnapshotString(snap, 'package.deliverables'));
  const addons = splitBullets(getSnapshotString(snap, 'package.addons'));
  const subtotalText = getSnapshotString(snap, 'package.subtotal');
  const taxText = getSnapshotString(snap, 'package.tax');
  const totalText =
    getSnapshotString(snap, 'package.total') ?? getSnapshotString(snap, 'project.price');

  return {
    hasContent: Boolean(
      packageName ??
      subtotalText ??
      taxText ??
      totalText ??
      (deliverables.length > 0 || addons.length > 0 ? true : null),
    ),
    packageName,
    deliverables,
    addons,
    subtotalText,
    taxText,
    totalText,
    kleinunternehmerNotice: null,
  };
}

function parsePngDataUri(dataUri: string | null | undefined): Uint8Array | null {
  if (!dataUri || typeof dataUri !== 'string') {
    return null;
  }
  const prefix = 'data:image/png;base64,';
  if (!dataUri.startsWith(prefix)) {
    return null;
  }
  const b64 = dataUri.slice(prefix.length).trim();
  if (!b64) {
    return null;
  }
  const decoded = Buffer.from(b64, 'base64');
  if (decoded.length < PNG_MAGIC.length) {
    return null;
  }
  for (let i = 0; i < PNG_MAGIC.length; i++) {
    if (decoded.at(i) !== PNG_MAGIC.at(i)) {
      return null;
    }
  }

  // Validate PNG IHDR chunk and bound image dimensions before calling pdfDoc.embedPng
  // to prevent UPNG pixel-flood OOM allocations (I1-S02).
  if (decoded.length < 24 || decoded.subarray(12, 16).toString('ascii') !== 'IHDR') {
    throw new ContractPdfValidationError('Invalid PNG signature image: missing IHDR header');
  }

  const width = decoded.readUInt32BE(16);
  const height = decoded.readUInt32BE(20);
  if (
    width < 1 ||
    height < 1 ||
    width > MAX_PNG_WIDTH ||
    height > MAX_PNG_HEIGHT ||
    width * height > MAX_PNG_PIXELS
  ) {
    throw new ContractPdfValidationError(
      'Signature PNG dimensions exceed maximum permitted bounds',
    );
  }

  return new Uint8Array(decoded);
}

class PdfWriter {
  public readonly pdfDoc: PDFDocument;
  public readonly pages: PDFPage[] = [];
  public page: PDFPage;
  public cursorY = TOP_CONTENT_Y;
  public readonly sanitize: (raw: string) => string;
  private readonly widthCache: WidthCache = new Map();

  constructor(
    pdfDoc: PDFDocument,
    public readonly fonts: FontSet,
  ) {
    this.pdfDoc = pdfDoc;
    this.page = this.addPage();
    this.sanitize = sanitizeForWinAnsi;
  }

  public addPage(): PDFPage {
    const newPage = this.pdfDoc.addPage(PageSizes.A4);
    this.pages.push(newPage);
    this.page = newPage;
    this.cursorY = TOP_CONTENT_Y;
    return newPage;
  }

  public ensureSpace(neededHeight: number): void {
    if (this.cursorY - neededHeight < BOTTOM_MARGIN_Y) {
      this.addPage();
    }
  }

  public drawParagraph(
    rawText: string,
    opts: {
      font?: PDFFont;
      size?: number;
      lineHeight?: number;
      color?: ReturnType<typeof rgb>;
      indentX?: number;
      maxWidth?: number;
      spaceAfter?: number;
    } = {},
  ): void {
    const font = opts.font ?? this.fonts.regular;
    const size = opts.size ?? 10;
    const lineHeight = opts.lineHeight ?? Math.round(size * 1.4);
    const color = opts.color ?? COLOR_TEXT;
    const indentX = opts.indentX ?? 0;
    const maxWidth = opts.maxWidth ?? CONTENT_WIDTH - indentX;

    const clean = this.sanitize(rawText);
    const wrapped = wrapText(clean, font, size, maxWidth, this.widthCache);

    for (const line of wrapped) {
      this.ensureSpace(lineHeight);
      this.page.drawText(line, {
        x: MARGIN_X + indentX,
        y: this.cursorY,
        size,
        font,
        color,
      });
      this.cursorY -= lineHeight;
    }

    if (opts.spaceAfter) {
      this.cursorY -= opts.spaceAfter;
    }
  }

  public drawRule(yOffset = 4): void {
    this.ensureSpace(yOffset + 8);
    this.page.drawLine({
      start: { x: MARGIN_X, y: this.cursorY },
      end: { x: MARGIN_X + CONTENT_WIDTH, y: this.cursorY },
      thickness: 0.75,
      color: COLOR_RULE,
    });
    this.cursorY -= yOffset + 6;
  }
}

function validatePdfInputs(
  contractData: ContractPdfInput,
  studioSettings: StudioPdfSettingsInput,
): void {
  if (!contractData.contractNumber.trim()) {
    throw new ContractPdfValidationError('Contract number is required for PDF generation');
  }
  if (!contractData.title.trim() || contractData.title.length > MAX_TITLE_CHARS) {
    throw new ContractPdfValidationError('Contract title is required and must be within bounds');
  }
  if (!studioSettings.studio_name.trim()) {
    throw new ContractPdfValidationError('Studio name is required for PDF generation');
  }
  if (contractData.renderedBody.length > MAX_BODY_CHARS) {
    throw new ContractPdfValidationError('Contract body exceeds maximum PDF generation size');
  }
  if (
    contractData.clientSignatureData &&
    contractData.clientSignatureData.length > MAX_SIGNATURE_DATA_CHARS
  ) {
    throw new ContractPdfValidationError('Client signature payload exceeds maximum allowed size');
  }
  if (
    contractData.studioSignatureData &&
    contractData.studioSignatureData.length > MAX_SIGNATURE_DATA_CHARS
  ) {
    throw new ContractPdfValidationError('Studio signature payload exceeds maximum allowed size');
  }
  if (contractData.clientSignatureType === 'drawn') {
    parsePngDataUri(contractData.clientSignatureData);
  }
  if (contractData.studioSignatureData?.startsWith('data:image/png;base64,')) {
    parsePngDataUri(contractData.studioSignatureData);
  }
}

function renderMetadataHeader(
  writer: PdfWriter,
  contractData: ContractPdfInput,
  studio: StudioPdfSettingsInput,
  labels: PdfLabels,
  docTimestamp: Date,
): void {
  writer.drawParagraph(contractData.title, {
    font: writer.fonts.bold,
    size: 16,
    lineHeight: 21,
    color: COLOR_ACCENT,
    spaceAfter: 6,
  });

  const studioAddressParts = [
    studio.studio_address_line1,
    studio.studio_address_line2,
    [studio.studio_postal_code, studio.studio_city].filter(Boolean).join(' '),
    studio.studio_country_code,
  ]
    .filter((part) => Boolean(part?.trim()))
    .join(', ');

  const clientName =
    contractData.clientSignerName ??
    getSnapshotString(contractData.mergeValuesSnapshot, 'client.name') ??
    '—';
  const clientEmail =
    contractData.clientSignerEmail ??
    getSnapshotString(contractData.mergeValuesSnapshot, 'client.email');

  const metaLines = [
    `${labels.contractLabel}: ${contractData.contractNumber}   |   ${labels.issuedAtLabel}: ${docTimestamp.toISOString()}`,
    `${labels.studioLabel}: ${studio.studio_name}${studioAddressParts ? ` — ${studioAddressParts}` : ''}`,
    `${labels.clientLabel}: ${clientName}${clientEmail ? ` (${clientEmail})` : ''}`,
  ];

  for (const line of metaLines) {
    writer.drawParagraph(line, {
      font: writer.fonts.regular,
      size: 9,
      lineHeight: 13,
      color: COLOR_MUTED,
    });
  }

  writer.cursorY -= 4;
  writer.drawRule(6);
}

function renderContractBody(writer: PdfWriter, renderedBody: string): void {
  const plainBody = unescapeHtmlEntities(renderedBody);
  const lines = plainBody.split(/\r?\n/);

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      writer.cursorY -= 6;
      continue;
    }

    if (trimmed.startsWith('### ')) {
      writer.ensureSpace(32);
      writer.cursorY -= 4;
      writer.drawParagraph(trimmed.slice(4), {
        font: writer.fonts.bold,
        size: 10.5,
        lineHeight: 15,
        color: COLOR_TEXT,
        spaceAfter: 2,
      });
    } else if (trimmed.startsWith('## ')) {
      writer.ensureSpace(36);
      writer.cursorY -= 6;
      writer.drawParagraph(trimmed.slice(3), {
        font: writer.fonts.bold,
        size: 11.5,
        lineHeight: 16,
        color: COLOR_ACCENT,
        spaceAfter: 3,
      });
    } else if (trimmed.startsWith('# ')) {
      writer.ensureSpace(40);
      writer.cursorY -= 6;
      writer.drawParagraph(trimmed.slice(2), {
        font: writer.fonts.bold,
        size: 13,
        lineHeight: 18,
        color: COLOR_ACCENT,
        spaceAfter: 4,
      });
    } else if (trimmed.startsWith('- ') || trimmed.startsWith('* ') || trimmed.startsWith('• ')) {
      const bulletContent = trimmed.slice(2).trim();
      writer.drawParagraph(`• ${bulletContent}`, {
        font: writer.fonts.regular,
        size: 10,
        lineHeight: 14,
        indentX: 12,
        spaceAfter: 2,
      });
    } else {
      writer.drawParagraph(trimmed, {
        font: writer.fonts.regular,
        size: 10,
        lineHeight: 14,
        spaceAfter: 3,
      });
    }
  }
}

function renderPricingSummary(
  writer: PdfWriter,
  pricing: ResolvedPricing,
  labels: PdfLabels,
): void {
  if (!pricing.hasContent) return;

  writer.ensureSpace(90);
  writer.cursorY -= 8;
  writer.drawRule(6);
  writer.drawParagraph(labels.pricingHeading, {
    font: writer.fonts.bold,
    size: 12,
    lineHeight: 17,
    color: COLOR_ACCENT,
    spaceAfter: 4,
  });

  if (pricing.packageName) {
    writer.drawParagraph(`${labels.packageLabel}: ${pricing.packageName}`, {
      font: writer.fonts.bold,
      size: 10,
      lineHeight: 14,
      spaceAfter: 3,
    });
  }

  if (pricing.deliverables.length > 0) {
    writer.drawParagraph(`${labels.deliverablesLabel}:`, {
      font: writer.fonts.bold,
      size: 9.5,
      lineHeight: 13,
      color: COLOR_MUTED,
    });
    for (const item of pricing.deliverables) {
      writer.drawParagraph(`• ${item}`, {
        font: writer.fonts.regular,
        size: 9.5,
        lineHeight: 13,
        indentX: 10,
      });
    }
    writer.cursorY -= 3;
  }

  if (pricing.addons.length > 0) {
    writer.drawParagraph(`${labels.addonsLabel}:`, {
      font: writer.fonts.bold,
      size: 9.5,
      lineHeight: 13,
      color: COLOR_MUTED,
    });
    for (const item of pricing.addons) {
      writer.drawParagraph(`• ${item}`, {
        font: writer.fonts.regular,
        size: 9.5,
        lineHeight: 13,
        indentX: 10,
      });
    }
    writer.cursorY -= 3;
  }

  if (pricing.subtotalText) {
    writer.drawParagraph(`${labels.subtotalLabel}: ${pricing.subtotalText}`, {
      font: writer.fonts.regular,
      size: 10,
      lineHeight: 14,
    });
  }
  if (pricing.taxText) {
    writer.drawParagraph(`${labels.taxLabel}: ${pricing.taxText}`, {
      font: writer.fonts.regular,
      size: 10,
      lineHeight: 14,
    });
  }
  if (pricing.kleinunternehmerNotice) {
    writer.drawParagraph(pricing.kleinunternehmerNotice, {
      font: writer.fonts.oblique,
      size: 9,
      lineHeight: 13,
      color: COLOR_MUTED,
    });
  }
  if (pricing.totalText) {
    writer.drawParagraph(`${labels.totalLabel}: ${pricing.totalText}`, {
      font: writer.fonts.bold,
      size: 11,
      lineHeight: 16,
      color: COLOR_ACCENT,
      spaceAfter: 4,
    });
  }
}

async function tryEmbedSignaturePng(
  pdfDoc: PDFDocument,
  signatureData: string | null | undefined,
): Promise<PDFImage | null> {
  const pngBytes = parsePngDataUri(signatureData);
  if (!pngBytes) return null;
  try {
    return await pdfDoc.embedPng(pngBytes);
  } catch {
    return null;
  }
}

async function renderSignatureBlocks(
  writer: PdfWriter,
  contract: ContractPdfInput,
  studio: StudioPdfSettingsInput,
  labels: PdfLabels,
): Promise<void> {
  const boxHeight = 110;
  writer.ensureSpace(boxHeight + 40);
  writer.cursorY -= 8;
  writer.drawRule(6);

  writer.drawParagraph(labels.signaturesHeading, {
    font: writer.fonts.bold,
    size: 12,
    lineHeight: 17,
    color: COLOR_ACCENT,
    spaceAfter: 6,
  });

  const boxWidth = (CONTENT_WIDTH - 16) / 2;
  const topY = writer.cursorY;
  const bottomY = topY - boxHeight;

  const leftX = MARGIN_X;
  const rightX = MARGIN_X + boxWidth + 16;

  // Draw two clean signature frames
  for (const x of [leftX, rightX]) {
    writer.page.drawRectangle({
      x,
      y: bottomY,
      width: boxWidth,
      height: boxHeight,
      color: COLOR_BOX_BG,
      borderColor: COLOR_RULE,
      borderWidth: 0.75,
    });
  }

  const studioName =
    contract.studioSignerName ?? studio.contract_signatory_name ?? studio.studio_name;
  const studioTitle = contract.studioSignerTitle ?? studio.contract_signatory_title ?? '';
  const studioSigImg = await tryEmbedSignaturePng(writer.pdfDoc, contract.studioSignatureData);
  const clientSigImg =
    contract.clientSignatureType === 'drawn'
      ? await tryEmbedSignaturePng(writer.pdfDoc, contract.clientSignatureData)
      : null;

  const drawBoxContents = (
    x: number,
    heading: string,
    signerName: string,
    subLine: string,
    signedAtText: string,
    sigImage: PDFImage | null,
    typedSigText: string,
  ) => {
    let y = topY - 14;
    writer.page.drawText(writer.sanitize(heading), {
      x: x + 10,
      y,
      size: 9,
      font: writer.fonts.bold,
      color: COLOR_ACCENT,
    });
    y -= 24;

    if (sigImage) {
      const scaled = sigImage.scaleToFit(boxWidth - 24, 28);
      writer.page.drawImage(sigImage, {
        x: x + 10,
        y: y - 8,
        width: Math.max(12, scaled.width),
        height: Math.max(10, scaled.height),
      });
    } else if (typedSigText) {
      writer.page.drawText(writer.sanitize(typedSigText).slice(0, 42), {
        x: x + 10,
        y,
        size: 13,
        font: writer.fonts.oblique,
        color: COLOR_TEXT,
      });
    }

    y -= 20;
    writer.page.drawLine({
      start: { x: x + 10, y: y + 6 },
      end: { x: x + boxWidth - 10, y: y + 6 },
      thickness: 0.5,
      color: COLOR_RULE,
    });

    writer.page.drawText(writer.sanitize(signerName).slice(0, 44), {
      x: x + 10,
      y: y - 6,
      size: 9,
      font: writer.fonts.bold,
      color: COLOR_TEXT,
    });

    if (subLine) {
      writer.page.drawText(writer.sanitize(subLine).slice(0, 46), {
        x: x + 10,
        y: y - 18,
        size: 8,
        font: writer.fonts.regular,
        color: COLOR_MUTED,
      });
    }

    writer.page.drawText(writer.sanitize(`${labels.signedAtLabel}: ${signedAtText}`).slice(0, 48), {
      x: x + 10,
      y: y - 30,
      size: 7.5,
      font: writer.fonts.mono,
      color: COLOR_MUTED,
    });
  };

  drawBoxContents(
    leftX,
    labels.studioSignatureHeading,
    studioName,
    studioTitle,
    contract.studioSignedAt ? formatUtcIso(contract.studioSignedAt) : labels.pendingSignature,
    studioSigImg,
    contract.studioSignatureData ?? studioName,
  );

  const clientName = contract.clientSignerName ?? labels.pendingSignature;
  const clientSigFallback =
    contract.clientSignatureType === 'drawn'
      ? `[Drawn Signature — ${clientName}]`
      : (contract.clientSignatureData ?? contract.clientSignerName ?? '');

  drawBoxContents(
    rightX,
    labels.clientSignatureHeading,
    clientName,
    contract.clientSignerEmail ?? '',
    contract.clientSignedAt ? formatUtcIso(contract.clientSignedAt) : labels.pendingSignature,
    clientSigImg,
    clientSigFallback,
  );

  writer.cursorY = bottomY - 12;
}

function renderCertificatePage(
  writer: PdfWriter,
  contract: ContractPdfInput,
  studio: StudioPdfSettingsInput,
  locale: 'en' | 'de',
  labels: PdfLabels,
  canonicalSha: string,
  docTimestamp: Date,
): void {
  // Always start Certificate of Signature on a dedicated final page
  writer.addPage();

  writer.drawParagraph(labels.certificateHeading, {
    font: writer.fonts.bold,
    size: 14,
    lineHeight: 19,
    color: COLOR_ACCENT,
    spaceAfter: 6,
  });
  writer.drawRule(8);

  const drawKv = (label: string, value: string, mono = false) => {
    writer.drawParagraph(label, {
      font: writer.fonts.bold,
      size: 8.5,
      lineHeight: 12,
      color: COLOR_MUTED,
    });
    writer.drawParagraph(value, {
      font: mono ? writer.fonts.mono : writer.fonts.regular,
      size: mono ? 8.5 : 9.5,
      lineHeight: 13,
      color: COLOR_TEXT,
      spaceAfter: 4,
    });
  };

  // 1. Document Integrity
  writer.drawParagraph(labels.integritySectionHeading, {
    font: writer.fonts.bold,
    size: 11,
    lineHeight: 15,
    color: COLOR_ACCENT,
    spaceAfter: 4,
  });
  drawKv(labels.contractLabel, `${contract.contractNumber} — ${contract.title}`);
  drawKv(labels.canonicalHashLabel, canonicalSha, true);
  drawKv(labels.pdfCreatedLabel, docTimestamp.toISOString(), true);

  writer.drawRule(6);

  // 2. Client Signatory Metadata
  writer.drawParagraph(labels.clientAuditSectionHeading, {
    font: writer.fonts.bold,
    size: 11,
    lineHeight: 15,
    color: COLOR_ACCENT,
    spaceAfter: 4,
  });
  drawKv(labels.legalNameLabel, contract.clientSignerName ?? '—');
  drawKv(labels.verifiedEmailLabel, contract.clientSignerEmail ?? '—');
  drawKv(labels.signatureModeLabel, contract.clientSignatureType ?? '—');
  drawKv(labels.signedAtLabel, formatUtcIso(contract.clientSignedAt), true);

  const rawOrAnonIp = (contract.clientIpAnonymized ?? '').trim();
  const strippedCidr = rawOrAnonIp.replace(/\/(?:24|48)$/i, '');
  const anonymizedSubnet = anonymizeIpSubnet(strippedCidr);
  drawKv(labels.ipSubnetLabel, anonymizedSubnet, true);
  drawKv(labels.userAgentLabel, truncateUserAgent(contract.clientUserAgent) ?? '—');

  writer.drawRule(6);

  // 3. Studio Countersignature Metadata
  writer.drawParagraph(labels.studioAuditSectionHeading, {
    font: writer.fonts.bold,
    size: 11,
    lineHeight: 15,
    color: COLOR_ACCENT,
    spaceAfter: 4,
  });
  drawKv(
    labels.legalNameLabel,
    contract.studioSignerName ?? studio.contract_signatory_name ?? studio.studio_name,
  );
  drawKv(
    labels.signatoryTitleLabel,
    contract.studioSignerTitle ?? studio.contract_signatory_title ?? '—',
  );
  drawKv(labels.signedAtLabel, formatUtcIso(contract.studioSignedAt), true);

  writer.drawRule(8);

  // 4. Legal Admissibility Clause (eIDAS & BGB)
  writer.drawParagraph(getLegalAdmissibilityClause(locale), {
    font: writer.fonts.regular,
    size: 8.5,
    lineHeight: 12.5,
    color: COLOR_MUTED,
  });
}

function stampRunningHeadersAndFooters(
  writer: PdfWriter,
  contract: ContractPdfInput,
  studio: StudioPdfSettingsInput,
  labels: PdfLabels,
): void {
  const totalPages = writer.pages.length;

  writer.pages.forEach((page, idx) => {
    const pageNum = idx + 1;
    const headerY = PAGE_HEIGHT - 34;
    const headerSubY = PAGE_HEIGHT - 46;
    const footerY = 30;

    // Header top line
    page.drawText(writer.sanitize(studio.studio_name).slice(0, 48), {
      x: MARGIN_X,
      y: headerY,
      size: 9,
      font: writer.fonts.bold,
      color: COLOR_TEXT,
    });

    const pageStr = writer.sanitize(labels.pageOf(pageNum, totalPages));
    const pageStrWidth = writer.fonts.regular.widthOfTextAtSize(pageStr, 8.5);
    page.drawText(pageStr, {
      x: PAGE_WIDTH - MARGIN_X - pageStrWidth,
      y: headerY,
      size: 8.5,
      font: writer.fonts.regular,
      color: COLOR_MUTED,
    });

    // Header subline: Contract title & number
    const subtitle = `${contract.title.slice(0, 62)}  •  ${contract.contractNumber}`;
    page.drawText(writer.sanitize(subtitle), {
      x: MARGIN_X,
      y: headerSubY,
      size: 8,
      font: writer.fonts.regular,
      color: COLOR_MUTED,
    });

    page.drawLine({
      start: { x: MARGIN_X, y: headerSubY - 8 },
      end: { x: PAGE_WIDTH - MARGIN_X, y: headerSubY - 8 },
      thickness: 0.6,
      color: COLOR_RULE,
    });

    // Footer rule & text
    page.drawLine({
      start: { x: MARGIN_X, y: footerY + 14 },
      end: { x: PAGE_WIDTH - MARGIN_X, y: footerY + 14 },
      thickness: 0.6,
      color: COLOR_RULE,
    });

    page.drawText(writer.sanitize(labels.confidentialFooter), {
      x: MARGIN_X,
      y: footerY,
      size: 8,
      font: writer.fonts.oblique,
      color: COLOR_MUTED,
    });

    const numText = writer.sanitize(contract.contractNumber);
    const numWidth = writer.fonts.mono.widthOfTextAtSize(numText, 8);
    page.drawText(numText, {
      x: PAGE_WIDTH - MARGIN_X - numWidth,
      y: footerY,
      size: 8,
      font: writer.fonts.mono,
      color: COLOR_MUTED,
    });
  });
}

/**
 * Pure-JS deterministic signed contract PDF generator using `pdf-lib` (TASK-0067 / ADR-0019 §3).
 * Compiles multi-page A4 contract documents with running headers, page numbering,
 * pricing summary, studio & client signature blocks, and an eIDAS/BGB Certificate of Signature page.
 */
export async function generateSignedContractPdf(
  contractData: ContractPdfInput,
  studioSettings: StudioPdfSettingsInput,
  options: GenerateContractPdfOptions = {},
): Promise<Buffer> {
  const authResult = await resolveContractServiceAuth(options.auth, options.client);
  if (authResult.kind === 'token' || authResult.kind === 'portalSession') {
    if (
      contractData.contractNumber !== authResult.contract?.contractNumber ||
      (contractData.id !== undefined && contractData.id !== authResult.contract.id)
    ) {
      throw new ContractForbiddenError(
        'Session does not authorize PDF generation for this contract',
      );
    }
  }
  validatePdfInputs(contractData, studioSettings);

  const locale: 'en' | 'de' = contractData.locale === 'de' ? 'de' : 'en';
  const labels = getLabels(locale);
  const canonicalSha =
    contractData.canonicalBodySha256 ?? computeCanonicalBodySha256(contractData.renderedBody);

  const docTimestamp =
    options.generatedAt ??
    toDate(contractData.studioSignedAt) ??
    toDate(contractData.clientSignedAt) ??
    toDate(contractData.createdAt) ??
    new Date(0);

  const pdfDoc = await PDFDocument.create();
  pdfDoc.setTitle(contractData.title);
  pdfDoc.setSubject(contractData.contractNumber);
  pdfDoc.setAuthor(studioSettings.studio_name);
  pdfDoc.setCreator('Ownlight Pure-JS PDF Engine');
  pdfDoc.setProducer('Ownlight / pdf-lib');
  pdfDoc.setCreationDate(docTimestamp);
  pdfDoc.setModificationDate(docTimestamp);

  const fonts: FontSet = {
    regular: await pdfDoc.embedFont(StandardFonts.Helvetica),
    bold: await pdfDoc.embedFont(StandardFonts.HelveticaBold),
    oblique: await pdfDoc.embedFont(StandardFonts.HelveticaOblique),
    mono: await pdfDoc.embedFont(StandardFonts.Courier),
  };

  const writer = new PdfWriter(pdfDoc, fonts);

  renderMetadataHeader(writer, contractData, studioSettings, labels, docTimestamp);
  renderContractBody(writer, contractData.renderedBody);

  const pricing = resolvePricing(contractData, studioSettings, locale);
  renderPricingSummary(writer, pricing, labels);

  await renderSignatureBlocks(writer, contractData, studioSettings, labels);

  renderCertificatePage(
    writer,
    contractData,
    studioSettings,
    locale,
    labels,
    canonicalSha,
    docTimestamp,
  );

  stampRunningHeadersAndFooters(writer, contractData, studioSettings, labels);

  const bytes = await pdfDoc.save();
  return Buffer.from(bytes);
}
