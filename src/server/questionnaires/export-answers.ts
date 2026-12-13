import 'server-only';
import { asc, eq } from 'drizzle-orm';
import { PDFDocument, PageSizes, StandardFonts, rgb, type PDFFont, type PDFPage } from 'pdf-lib';
import { type DbClient } from '@/server/db/client';
import {
  questionnaires,
  questionnaireResponses,
  questionnaireFiles,
} from '@/server/db/schema/questionnaires';
import { projects } from '@/server/db/schema/projects';
import { clients } from '@/server/db/schema/clients';
import { resolveRepoAuth, type RepoAuthInput } from '@/server/auth/repo-auth';
import { getStudioSettings } from '@/server/settings/repo';
import { formatDate } from '@/lib/formatters';
import type {
  QuestionnaireField,
  QuestionnaireFormSchema,
  RepeatableSubField,
} from '@/lib/questionnaires/schema';
import { QuestionnaireNotFoundError } from './errors';
import { questionnaireExportFormatSchema, type QuestionnaireExportFormat } from './schema';

const PAGE_WIDTH = PageSizes.A4[0];
const PAGE_HEIGHT = PageSizes.A4[1];
const MARGIN_X = 48;
const TOP_CONTENT_Y = PAGE_HEIGHT - 84;
const BOTTOM_MARGIN_Y = 58;
const CONTENT_WIDTH = PAGE_WIDTH - MARGIN_X * 2;

const COLOR_TEXT = rgb(0.11, 0.12, 0.15);
const COLOR_MUTED = rgb(0.38, 0.41, 0.47);
const COLOR_RULE = rgb(0.82, 0.84, 0.88);
const COLOR_HEADER_BG = rgb(0.94, 0.95, 0.97);
const COLOR_SECTION_BG = rgb(0.97, 0.975, 0.985);
const COLOR_ACCENT = rgb(0.15, 0.25, 0.45);

export interface QuestionnaireExportFileItem {
  id: string;
  fieldId: string;
  originalFilename: string;
  mimeType: string;
  byteSize: number;
  sha256: string;
  exifStripped: boolean;
  createdAt: Date | string;
}

export interface QuestionnaireExportData {
  questionnaire: {
    id: string;
    title: string;
    description: string | null;
    locale: 'en' | 'de';
    status: string;
    dueAt: Date | string | null;
    submittedAt: Date | string | null;
    createdAt: Date | string;
    schemaSnapshot: QuestionnaireFormSchema;
  };
  project: {
    id: string;
    title: string;
    projectTypeKey: string | null;
    primaryShootStartsAt: Date | string | null;
    primaryShootTimezone: string | null;
  };
  client: {
    id: string;
    displayName: string;
  };
  studio: {
    studioName: string;
    studioEmail?: string | null;
    studioPhone?: string | null;
  };
  answers: Record<string, unknown>;
  files: QuestionnaireExportFileItem[];
}

export interface ExportQuestionnaireAnswersOptions {
  auth?: RepoAuthInput;
  client?: DbClient;
  generatedAt?: Date;
}

export interface QuestionnaireExportResult {
  format: QuestionnaireExportFormat;
  filename: string;
  contentType: string;
  content: Buffer;
  byteLength: number;
}

interface ExportLabels {
  pageOf: (page: number, total: number) => string;
  shootDayHeading: string;
  projectLabel: string;
  clientLabel: string;
  statusLabel: string;
  dueAtLabel: string;
  submittedAtLabel: string;
  shootDateLabel: string;
  generatedLabel: string;
  notAnswered: string;
  otherPrefix: string;
  noRows: string;
  attachmentsHeading: string;
  noAttachments: string;
  exifStrippedYes: string;
  exifStrippedNo: string;
  statuses: ReadonlyMap<string, string>;
}

function getExportLabels(locale: 'en' | 'de'): ExportLabels {
  if (locale === 'de') {
    return {
      pageOf: (page, total) => `Seite ${String(page)} von ${String(total)}`,
      shootDayHeading: 'Fragebogen & Shooting-Export',
      projectLabel: 'Projekt',
      clientLabel: 'Kunde',
      statusLabel: 'Status',
      dueAtLabel: 'Fällig am',
      submittedAtLabel: 'Eingereicht am',
      shootDateLabel: 'Shooting-Datum',
      generatedLabel: 'Erstellt (UTC)',
      notAnswered: '— Nicht beantwortet —',
      otherPrefix: 'Sonstiges',
      noRows: 'Keine Einträge vorhanden.',
      attachmentsHeading: 'Hochgeladene Dateien & Anhänge',
      noAttachments: 'Keine Dateien hochgeladen.',
      exifStrippedYes: 'EXIF entfernt',
      exifStrippedNo: 'Original-PDF',
      statuses: new Map([
        ['draft', 'Entwurf'],
        ['sent', 'Versendet'],
        ['in_progress', 'In Bearbeitung'],
        ['completed', 'Abgeschlossen'],
        ['expired', 'Abgelaufen'],
        ['archived', 'Archiviert'],
      ]),
    };
  }

  return {
    pageOf: (page, total) => `Page ${String(page)} of ${String(total)}`,
    shootDayHeading: 'Shoot-Day Questionnaire Export',
    projectLabel: 'Project',
    clientLabel: 'Client',
    statusLabel: 'Status',
    dueAtLabel: 'Due Date',
    submittedAtLabel: 'Submitted',
    shootDateLabel: 'Shoot Date',
    generatedLabel: 'Generated (UTC)',
    notAnswered: '— Not answered —',
    otherPrefix: 'Other',
    noRows: 'No entries recorded.',
    attachmentsHeading: 'Uploaded File Attachments',
    noAttachments: 'No files uploaded.',
    exifStrippedYes: 'EXIF stripped',
    exifStrippedNo: 'PDF document',
    statuses: new Map([
      ['draft', 'Draft'],
      ['sent', 'Sent'],
      ['in_progress', 'In Progress'],
      ['completed', 'Completed'],
      ['expired', 'Expired'],
      ['archived', 'Archived'],
    ]),
  };
}

const CP1252_EXTENDED_CHARS = new Set([
  '\u20ac', // €
  '\u201a',
  '\u0192',
  '\u201e',
  '\u2026',
  '\u2020',
  '\u2021',
  '\u02c6',
  '\u2030',
  '\u0160',
  '\u2039',
  '\u0152',
  '\u017d',
  '\u2018',
  '\u2019',
  '\u201c',
  '\u201d',
  '\u2022',
  '\u2013',
  '\u2014',
  '\u02dc',
  '\u2122',
  '\u0161',
  '\u203a',
  '\u0153',
  '\u017e',
  '\u0178',
]);

function isWinAnsiChar(ch: string): boolean {
  const code = ch.charCodeAt(0);
  if (ch.length === 1 && ((code >= 0x20 && code <= 0x7e) || (code >= 0xa0 && code <= 0xff))) {
    return true;
  }
  return CP1252_EXTENDED_CHARS.has(ch);
}

/**
 * Normalizes Unicode text into WinAnsi (CP1252) safe characters, preserving German umlauts
 * (`ä`, `ö`, `ü`, `Ä`, `Ö`, `Ü`, `ß`) and the Euro sign (`€`) while safely downgrading unsupported glyphs.
 */
function sanitizeForWinAnsi(raw: string): string {
  const normalized = raw
    .normalize('NFC')
    .replaceAll(/[\u00A0\u202F\u2007\u2009]/g, ' ')
    .replaceAll('\t', '  ')
    .replaceAll('\u2026', '...')
    .replaceAll('\u2192', '->')
    .replaceAll('\u2713', '[x]')
    .replaceAll('\u2714', '[x]')
    .replaceAll(/[\u2010\u2011\u2212]/g, '-')
    .replaceAll(/[\x00-\x1F\x7F]/g, '');

  let output = '';
  for (const ch of normalized) {
    output += isWinAnsiChar(ch) ? ch : '?';
  }
  return output;
}

function toDate(value: Date | string | null | undefined): Date | null {
  if (!value) return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

function formatOptionalDate(
  value: Date | string | null | undefined,
  locale: 'en' | 'de',
  timeZone?: string | null,
): string | null {
  const d = toDate(value);
  if (!d) return null;
  return formatDate(d, locale, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    ...(timeZone ? { timeZone } : {}),
  });
}

function formatByteSize(bytes: number): string {
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
  }
  if (bytes >= 1024) {
    return `${(bytes / 1024).toFixed(1)} KiB`;
  }
  return `${String(bytes)} B`;
}

function sanitizeExportFilename(title: string, ext: QuestionnaireExportFormat): string {
  const ascii = title
    .normalize('NFKD')
    .replaceAll(/[\u0300-\u036f]/g, '')
    .replaceAll('ß', 'ss')
    .toLowerCase()
    .replaceAll(/[^a-z0-9_-]+/g, '-')
    .replaceAll(/^-+|-+$/g, '')
    .slice(0, 64);
  return `${ascii || 'questionnaire'}-answers.${ext}`;
}

function getFieldLabel(
  field: Exclude<QuestionnaireField, { type: 'section' }> | RepeatableSubField,
  locale: 'en' | 'de',
): string {
  return locale === 'de' ? field.label_de : field.label_en;
}

function resolveOptionDisplay(
  options: readonly { value: string; label_en: string; label_de: string }[],
  selectedValue: string,
  otherText: string | undefined,
  locale: 'en' | 'de',
  labels: ExportLabels,
): string {
  if (selectedValue === '__other__') {
    const extra = otherText?.trim();
    return extra ? `${labels.otherPrefix}: ${extra}` : labels.otherPrefix;
  }
  const found = options.find((opt) => opt.value === selectedValue);
  if (!found) return selectedValue;
  return locale === 'de' ? found.label_de : found.label_en;
}

function resolveScalarDisplayValue(
  field: Exclude<QuestionnaireField, { type: 'section' | 'repeatable_group' | 'file_upload' }>,
  rawValue: unknown,
  locale: 'en' | 'de',
  labels: ExportLabels,
): string {
  if (rawValue === undefined || rawValue === null) {
    return labels.notAnswered;
  }

  if (
    field.type === 'short_text' ||
    field.type === 'long_text' ||
    field.type === 'date' ||
    field.type === 'time'
  ) {
    if (typeof rawValue !== 'string' || rawValue.trim() === '') {
      return labels.notAnswered;
    }
    return rawValue;
  }

  if (field.type === 'single_choice') {
    if (typeof rawValue !== 'object' || Array.isArray(rawValue)) {
      return labels.notAnswered;
    }
    const entries = new Map(Object.entries(rawValue as Record<string, unknown>));
    const selected = entries.get('selected');
    const otherText = entries.get('otherText');
    if (typeof selected !== 'string' || selected === '') {
      return labels.notAnswered;
    }
    return resolveOptionDisplay(
      field.options,
      selected,
      typeof otherText === 'string' ? otherText : undefined,
      locale,
      labels,
    );
  }

  // multi_choice
  if (typeof rawValue !== 'object' || Array.isArray(rawValue)) {
    return labels.notAnswered;
  }
  const entries = new Map(Object.entries(rawValue as Record<string, unknown>));
  const selectedArr = entries.get('selected');
  const otherText = entries.get('otherText');
  if (!Array.isArray(selectedArr) || selectedArr.length === 0) {
    return labels.notAnswered;
  }
  const renderedItems = selectedArr
    .filter((item): item is string => typeof item === 'string' && item.length > 0)
    .map((val) =>
      resolveOptionDisplay(
        field.options,
        val,
        typeof otherText === 'string' ? otherText : undefined,
        locale,
        labels,
      ),
    );
  return renderedItems.length > 0 ? renderedItems.join(', ') : labels.notAnswered;
}

function resolveRepeatableCellDisplay(
  subField: RepeatableSubField,
  rawCell: unknown,
  locale: 'en' | 'de',
  labels: ExportLabels,
): string {
  if (rawCell === undefined || rawCell === null) return '—';
  if (subField.type === 'single_choice') {
    if (typeof rawCell === 'string') {
      return rawCell
        ? resolveOptionDisplay(subField.options, rawCell, undefined, locale, labels)
        : '—';
    }
    if (typeof rawCell === 'object' && !Array.isArray(rawCell)) {
      const map = new Map(Object.entries(rawCell as Record<string, unknown>));
      const selected = map.get('selected');
      const otherText = map.get('otherText');
      if (typeof selected === 'string' && selected) {
        return resolveOptionDisplay(
          subField.options,
          selected,
          typeof otherText === 'string' ? otherText : undefined,
          locale,
          labels,
        );
      }
    }
    return '—';
  }
  if (typeof rawCell === 'string') {
    return rawCell.trim() || '—';
  }
  return '—';
}

function resolveRepeatableRows(
  field: Extract<QuestionnaireField, { type: 'repeatable_group' }>,
  rawValue: unknown,
  locale: 'en' | 'de',
  labels: ExportLabels,
): string[][] {
  if (!Array.isArray(rawValue) || rawValue.length === 0) {
    return [];
  }
  const rows: string[][] = [];
  for (const rowItem of rawValue) {
    if (!rowItem || typeof rowItem !== 'object' || Array.isArray(rowItem)) {
      continue;
    }
    const rowMap = new Map(Object.entries(rowItem as Record<string, unknown>));
    const cells = field.subFields.map((sub) =>
      resolveRepeatableCellDisplay(sub, rowMap.get(sub.id), locale, labels),
    );
    rows.push(cells);
  }
  return rows;
}

function resolveFieldFiles(
  fieldId: string,
  rawValue: unknown,
  allFiles: readonly QuestionnaireExportFileItem[],
): QuestionnaireExportFileItem[] {
  const byId = new Map(allFiles.map((f) => [f.id, f]));
  const result: QuestionnaireExportFileItem[] = [];
  const seen = new Set<string>();

  if (Array.isArray(rawValue)) {
    for (const entry of rawValue) {
      if (typeof entry === 'string') {
        const match = byId.get(entry);
        if (match && !seen.has(match.id)) {
          seen.add(match.id);
          result.push(match);
        }
      }
    }
  }

  for (const file of allFiles) {
    if (file.fieldId === fieldId && !seen.has(file.id)) {
      seen.add(file.id);
      result.push(file);
    }
  }

  return result;
}

interface FontSet {
  regular: PDFFont;
  bold: PDFFont;
  oblique: PDFFont;
  mono: PDFFont;
}

function wrapText(text: string, font: PDFFont, fontSize: number, maxWidth: number): string[] {
  const safe = sanitizeForWinAnsi(text);
  const paragraphs = safe.split(/\r?\n/);
  const lines: string[] = [];

  for (const para of paragraphs) {
    const words = para.split(/\s+/).filter((w) => w.length > 0);
    if (words.length === 0) {
      lines.push('');
      continue;
    }

    const spaceWidth = font.widthOfTextAtSize(' ', fontSize);
    let currentLine = '';
    let currentWidth = 0;

    const pushLongToken = (token: string) => {
      let chunk = '';
      let chunkWidth = 0;
      for (const ch of token) {
        const chWidth = font.widthOfTextAtSize(ch, fontSize);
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
      const wordWidth = font.widthOfTextAtSize(word, fontSize);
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
  }

  return lines.length > 0 ? lines : [''];
}

class PdfSheetWriter {
  public readonly pdfDoc: PDFDocument;
  public readonly fonts: FontSet;
  public readonly pages: PDFPage[] = [];
  public page: PDFPage;
  public y: number;

  constructor(pdfDoc: PDFDocument, fonts: FontSet) {
    this.pdfDoc = pdfDoc;
    this.fonts = fonts;
    this.page = this.addPage();
    this.y = TOP_CONTENT_Y;
  }

  addPage(): PDFPage {
    const p = this.pdfDoc.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
    this.pages.push(p);
    this.page = p;
    this.y = TOP_CONTENT_Y;
    return p;
  }

  ensureSpace(requiredHeight: number): void {
    if (this.y - requiredHeight < BOTTOM_MARGIN_Y) {
      this.addPage();
    }
  }

  drawWrappedLines(
    lines: string[],
    options: {
      x: number;
      font: PDFFont;
      size: number;
      lineHeight: number;
      color?: ReturnType<typeof rgb>;
    },
  ): void {
    const color = options.color ?? COLOR_TEXT;
    for (const line of lines) {
      this.ensureSpace(options.lineHeight);
      if (line.length > 0) {
        this.page.drawText(line, {
          x: options.x,
          y: this.y,
          size: options.size,
          font: options.font,
          color,
        });
      }
      this.y -= options.lineHeight;
    }
  }
}

function computeRepeatableColWidths(subFields: readonly RepeatableSubField[]): number[] {
  const weights = subFields.map((sf) => {
    if (sf.type === 'time') return 1.0;
    if (sf.type === 'long_text') return 2.8;
    if (sf.type === 'single_choice') return 1.8;
    return 2.0;
  });
  const totalWeight = weights.reduce((acc, w) => acc + w, 0) || 1;
  return weights.map((w) => (w / totalWeight) * CONTENT_WIDTH);
}

function renderRepeatableTablePdf(
  writer: PdfSheetWriter,
  field: Extract<QuestionnaireField, { type: 'repeatable_group' }>,
  rows: string[][],
  locale: 'en' | 'de',
  labels: ExportLabels,
): void {
  const colWidths = computeRepeatableColWidths(field.subFields);
  const colHeaders = field.subFields.map((sf) => getFieldLabel(sf, locale));

  const cellPaddingX = 6;
  const cellPaddingY = 5;
  const headerFontSize = 8.5;
  const bodyFontSize = 8.5;
  const lineHeight = 11.5;

  const headerLinesByCol = colHeaders.map((hdr, idx) =>
    wrapText(
      hdr,
      writer.fonts.bold,
      headerFontSize,
      Math.max(24, (colWidths.at(idx) ?? 80) - cellPaddingX * 2),
    ),
  );
  const headerMaxLines = Math.max(1, ...headerLinesByCol.map((l) => l.length));
  const headerHeight = headerMaxLines * lineHeight + cellPaddingY * 2;

  const drawTableHeader = () => {
    writer.ensureSpace(headerHeight + 24);
    const topY = writer.y;
    writer.page.drawRectangle({
      x: MARGIN_X,
      y: topY - headerHeight,
      width: CONTENT_WIDTH,
      height: headerHeight,
      color: COLOR_HEADER_BG,
      borderColor: COLOR_RULE,
      borderWidth: 0.6,
    });

    let colX = MARGIN_X;
    for (let c = 0; c < colWidths.length; c++) {
      const w = colWidths.at(c) ?? 80;
      const cellLines = headerLinesByCol.at(c) ?? [''];
      let textY = topY - cellPaddingY - headerFontSize;
      for (const line of cellLines) {
        if (line) {
          writer.page.drawText(line, {
            x: colX + cellPaddingX,
            y: textY,
            size: headerFontSize,
            font: writer.fonts.bold,
            color: COLOR_TEXT,
          });
        }
        textY -= lineHeight;
      }
      if (c > 0) {
        writer.page.drawLine({
          start: { x: colX, y: topY },
          end: { x: colX, y: topY - headerHeight },
          thickness: 0.4,
          color: COLOR_RULE,
        });
      }
      colX += w;
    }

    writer.y = topY - headerHeight;
  };

  if (rows.length === 0) {
    const emptyLines = wrapText(labels.noRows, writer.fonts.oblique, 9, CONTENT_WIDTH);
    writer.drawWrappedLines(emptyLines, {
      x: MARGIN_X,
      font: writer.fonts.oblique,
      size: 9,
      lineHeight: 13,
      color: COLOR_MUTED,
    });
    writer.y -= 4;
    return;
  }

  drawTableHeader();

  for (const row of rows) {
    const wrappedCells = row.map((cell, idx) =>
      wrapText(
        cell,
        writer.fonts.regular,
        bodyFontSize,
        Math.max(24, (colWidths.at(idx) ?? 80) - cellPaddingX * 2),
      ),
    );
    const maxCellLines = Math.max(1, ...wrappedCells.map((l) => l.length));
    const rowHeight = maxCellLines * lineHeight + cellPaddingY * 2;

    if (writer.y - rowHeight < BOTTOM_MARGIN_Y) {
      writer.addPage();
      drawTableHeader();
    }

    const rowTopY = writer.y;
    writer.page.drawRectangle({
      x: MARGIN_X,
      y: rowTopY - rowHeight,
      width: CONTENT_WIDTH,
      height: rowHeight,
      borderColor: COLOR_RULE,
      borderWidth: 0.5,
    });

    let colX = MARGIN_X;
    for (let c = 0; c < colWidths.length; c++) {
      const w = colWidths.at(c) ?? 80;
      const cellLines = wrappedCells.at(c) ?? [''];
      let textY = rowTopY - cellPaddingY - bodyFontSize;
      for (const line of cellLines) {
        if (line) {
          writer.page.drawText(line, {
            x: colX + cellPaddingX,
            y: textY,
            size: bodyFontSize,
            font: writer.fonts.regular,
            color: COLOR_TEXT,
          });
        }
        textY -= lineHeight;
      }
      if (c > 0) {
        writer.page.drawLine({
          start: { x: colX, y: rowTopY },
          end: { x: colX, y: rowTopY - rowHeight },
          thickness: 0.4,
          color: COLOR_RULE,
        });
      }
      colX += w;
    }

    writer.y = rowTopY - rowHeight;
  }

  writer.y -= 10;
}

function stampRunningHeadersAndFooters(
  writer: PdfSheetWriter,
  data: QuestionnaireExportData,
  labels: ExportLabels,
  generatedAt: Date,
): void {
  const totalPages = writer.pages.length;
  const headerY = PAGE_HEIGHT - 32;
  const headerSubY = PAGE_HEIGHT - 46;
  const footerY = 26;
  const generatedIso = generatedAt.toISOString();

  writer.pages.forEach((page, index) => {
    const pageNum = index + 1;

    page.drawText(sanitizeForWinAnsi(data.studio.studioName).slice(0, 56), {
      x: MARGIN_X,
      y: headerY,
      size: 9,
      font: writer.fonts.bold,
      color: COLOR_TEXT,
    });

    const pageStr = sanitizeForWinAnsi(labels.pageOf(pageNum, totalPages));
    const pageStrWidth = writer.fonts.regular.widthOfTextAtSize(pageStr, 8.5);
    page.drawText(pageStr, {
      x: PAGE_WIDTH - MARGIN_X - pageStrWidth,
      y: headerY,
      size: 8.5,
      font: writer.fonts.regular,
      color: COLOR_MUTED,
    });

    const subHeader = sanitizeForWinAnsi(
      `${data.questionnaire.title.slice(0, 74)}  •  ${labels.shootDayHeading}`,
    );
    page.drawText(subHeader, {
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

    page.drawLine({
      start: { x: MARGIN_X, y: footerY + 14 },
      end: { x: PAGE_WIDTH - MARGIN_X, y: footerY + 14 },
      thickness: 0.6,
      color: COLOR_RULE,
    });

    page.drawText(
      sanitizeForWinAnsi(`${data.project.title} — ${data.client.displayName}`).slice(0, 72),
      {
        x: MARGIN_X,
        y: footerY,
        size: 8,
        font: writer.fonts.oblique,
        color: COLOR_MUTED,
      },
    );

    const tsText = sanitizeForWinAnsi(generatedIso);
    const tsWidth = writer.fonts.mono.widthOfTextAtSize(tsText, 7.5);
    page.drawText(tsText, {
      x: PAGE_WIDTH - MARGIN_X - tsWidth,
      y: footerY,
      size: 7.5,
      font: writer.fonts.mono,
      color: COLOR_MUTED,
    });
  });
}

/**
 * Pure-JS deterministic `pdf-lib` renderer for shoot-day questionnaire exports (TASK-0081 / AC-5).
 * Supports German `ä/ö/ü/ß/€`, running headers & footers, repeatable timeline/shot-list tables,
 * and uploaded attachment summaries with zero Chromium dependencies.
 */
export async function renderQuestionnairePdf(
  data: QuestionnaireExportData,
  generatedAt?: Date,
): Promise<Buffer> {
  const locale = data.questionnaire.locale === 'de' ? 'de' : 'en';
  const labels = getExportLabels(locale);
  const docTimestamp =
    generatedAt ??
    toDate(data.questionnaire.submittedAt) ??
    toDate(data.questionnaire.createdAt) ??
    new Date(0);

  const pdfDoc = await PDFDocument.create();
  pdfDoc.setTitle(sanitizeForWinAnsi(data.questionnaire.title));
  pdfDoc.setSubject(sanitizeForWinAnsi(data.project.title));
  pdfDoc.setAuthor(sanitizeForWinAnsi(data.studio.studioName));
  pdfDoc.setCreator('Ownlight Pure-JS Questionnaire Export Engine');
  pdfDoc.setProducer('Ownlight / pdf-lib');
  pdfDoc.setCreationDate(docTimestamp);
  pdfDoc.setModificationDate(docTimestamp);

  const fonts: FontSet = {
    regular: await pdfDoc.embedFont(StandardFonts.Helvetica),
    bold: await pdfDoc.embedFont(StandardFonts.HelveticaBold),
    oblique: await pdfDoc.embedFont(StandardFonts.HelveticaOblique),
    mono: await pdfDoc.embedFont(StandardFonts.Courier),
  };

  const writer = new PdfSheetWriter(pdfDoc, fonts);

  // Title block
  const titleLines = wrapText(data.questionnaire.title, fonts.bold, 15, CONTENT_WIDTH);
  writer.drawWrappedLines(titleLines, {
    x: MARGIN_X,
    font: fonts.bold,
    size: 15,
    lineHeight: 20,
    color: COLOR_ACCENT,
  });

  if (data.questionnaire.description?.trim()) {
    writer.y -= 2;
    const descLines = wrapText(
      data.questionnaire.description.trim(),
      fonts.oblique,
      9.5,
      CONTENT_WIDTH,
    );
    writer.drawWrappedLines(descLines, {
      x: MARGIN_X,
      font: fonts.oblique,
      size: 9.5,
      lineHeight: 13,
      color: COLOR_MUTED,
    });
  }

  writer.y -= 6;

  // Metadata summary box
  const statusDisplay = labels.statuses.get(data.questionnaire.status) ?? data.questionnaire.status;
  const submittedStr = formatOptionalDate(data.questionnaire.submittedAt, locale);
  const dueStr = formatOptionalDate(data.questionnaire.dueAt, locale);
  const shootDateStr = formatOptionalDate(
    data.project.primaryShootStartsAt,
    locale,
    data.project.primaryShootTimezone,
  );

  const metaLines: string[] = [
    `${labels.projectLabel}: ${data.project.title}`,
    `${labels.clientLabel}: ${data.client.displayName}`,
    `${labels.statusLabel}: ${statusDisplay}`,
  ];
  if (shootDateStr) {
    metaLines.push(`${labels.shootDateLabel}: ${shootDateStr}`);
  }
  if (dueStr) {
    metaLines.push(`${labels.dueAtLabel}: ${dueStr}`);
  }
  if (submittedStr) {
    metaLines.push(`${labels.submittedAtLabel}: ${submittedStr}`);
  }

  const metaWrapped = metaLines.flatMap((line) =>
    wrapText(line, fonts.regular, 9, CONTENT_WIDTH - 20),
  );
  const boxHeight = metaWrapped.length * 13 + 14;
  writer.ensureSpace(boxHeight + 12);
  const boxTopY = writer.y;
  writer.page.drawRectangle({
    x: MARGIN_X,
    y: boxTopY - boxHeight,
    width: CONTENT_WIDTH,
    height: boxHeight,
    color: COLOR_SECTION_BG,
    borderColor: COLOR_RULE,
    borderWidth: 0.6,
  });
  let metaY = boxTopY - 15;
  for (const line of metaWrapped) {
    writer.page.drawText(line, {
      x: MARGIN_X + 10,
      y: metaY,
      size: 9,
      font: fonts.regular,
      color: COLOR_TEXT,
    });
    metaY -= 13;
  }
  writer.y = boxTopY - boxHeight - 16;

  // Render answers in schema order
  const answerMap = new Map(Object.entries(data.answers));

  for (const field of data.questionnaire.schemaSnapshot.fields) {
    if (field.type === 'section') {
      const sectionTitle = locale === 'de' ? field.title_de : field.title_en;
      const sectionDesc = locale === 'de' ? field.description_de : field.description_en;

      const secLines = wrapText(sectionTitle, fonts.bold, 11, CONTENT_WIDTH - 12);
      const secLineHeight = 14;
      const secBoxHeight = secLines.length * secLineHeight + 8;
      writer.ensureSpace(secBoxHeight + 18);
      writer.y -= 4;
      const boxTopY = writer.y;
      writer.page.drawRectangle({
        x: MARGIN_X,
        y: boxTopY - secBoxHeight,
        width: CONTENT_WIDTH,
        height: secBoxHeight,
        color: COLOR_HEADER_BG,
      });
      let secTextY = boxTopY - 15;
      for (const line of secLines) {
        if (line) {
          writer.page.drawText(line, {
            x: MARGIN_X + 6,
            y: secTextY,
            size: 11,
            font: fonts.bold,
            color: COLOR_ACCENT,
          });
        }
        secTextY -= secLineHeight;
      }
      writer.y = boxTopY - secBoxHeight - 8;

      if (sectionDesc?.trim()) {
        const sDescLines = wrapText(sectionDesc.trim(), fonts.oblique, 8.5, CONTENT_WIDTH);
        writer.drawWrappedLines(sDescLines, {
          x: MARGIN_X,
          font: fonts.oblique,
          size: 8.5,
          lineHeight: 12,
          color: COLOR_MUTED,
        });
        writer.y -= 4;
      }
      continue;
    }

    const fieldLabel = getFieldLabel(field, locale);
    const rawValue = answerMap.get(field.id);

    const labelLines = wrapText(fieldLabel, fonts.bold, 9.5, CONTENT_WIDTH);
    writer.ensureSpace(labelLines.length * 13 + 18);
    writer.drawWrappedLines(labelLines, {
      x: MARGIN_X,
      font: fonts.bold,
      size: 9.5,
      lineHeight: 13,
      color: COLOR_TEXT,
    });

    if (field.type === 'repeatable_group') {
      writer.y -= 2;
      const rows = resolveRepeatableRows(field, rawValue, locale, labels);
      renderRepeatableTablePdf(writer, field, rows, locale, labels);
      continue;
    }

    if (field.type === 'file_upload') {
      const fieldFiles = resolveFieldFiles(field.id, rawValue, data.files);
      if (fieldFiles.length === 0) {
        const emptyLines = wrapText(labels.notAnswered, fonts.oblique, 9, CONTENT_WIDTH - 8);
        writer.drawWrappedLines(emptyLines, {
          x: MARGIN_X + 8,
          font: fonts.oblique,
          size: 9,
          lineHeight: 13,
          color: COLOR_MUTED,
        });
      } else {
        for (const f of fieldFiles) {
          const lineText = `• ${f.originalFilename} (${f.mimeType}, ${formatByteSize(f.byteSize)})`;
          const wrapped = wrapText(lineText, fonts.regular, 9, CONTENT_WIDTH - 8);
          writer.drawWrappedLines(wrapped, {
            x: MARGIN_X + 8,
            font: fonts.regular,
            size: 9,
            lineHeight: 13,
            color: COLOR_TEXT,
          });
        }
      }
      writer.y -= 6;
      continue;
    }

    const displayText = resolveScalarDisplayValue(field, rawValue, locale, labels);
    const isEmpty = displayText === labels.notAnswered;
    const valLines = wrapText(
      displayText,
      isEmpty ? fonts.oblique : fonts.regular,
      9.5,
      CONTENT_WIDTH - 8,
    );
    writer.drawWrappedLines(valLines, {
      x: MARGIN_X + 8,
      font: isEmpty ? fonts.oblique : fonts.regular,
      size: 9.5,
      lineHeight: 13,
      color: isEmpty ? COLOR_MUTED : COLOR_TEXT,
    });
    writer.y -= 6;
  }

  // Attachments summary section
  writer.ensureSpace(44);
  writer.y -= 6;
  writer.page.drawLine({
    start: { x: MARGIN_X, y: writer.y + 8 },
    end: { x: PAGE_WIDTH - MARGIN_X, y: writer.y + 8 },
    thickness: 0.7,
    color: COLOR_RULE,
  });
  const attHeaderLines = wrapText(labels.attachmentsHeading, fonts.bold, 11, CONTENT_WIDTH);
  writer.drawWrappedLines(attHeaderLines, {
    x: MARGIN_X,
    font: fonts.bold,
    size: 11,
    lineHeight: 15,
    color: COLOR_ACCENT,
  });
  writer.y -= 2;

  if (data.files.length === 0) {
    const noneLines = wrapText(labels.noAttachments, fonts.oblique, 9, CONTENT_WIDTH);
    writer.drawWrappedLines(noneLines, {
      x: MARGIN_X,
      font: fonts.oblique,
      size: 9,
      lineHeight: 13,
      color: COLOR_MUTED,
    });
  } else {
    for (const file of data.files) {
      const exifTag = file.exifStripped ? labels.exifStrippedYes : labels.exifStrippedNo;
      const summary = `• ${file.originalFilename} — ${file.mimeType}, ${formatByteSize(file.byteSize)}, ${exifTag}, SHA-256: ${file.sha256.slice(0, 16)}...`;
      const wrapped = wrapText(summary, fonts.regular, 8.5, CONTENT_WIDTH - 4);
      writer.drawWrappedLines(wrapped, {
        x: MARGIN_X + 4,
        font: fonts.regular,
        size: 8.5,
        lineHeight: 12,
        color: COLOR_TEXT,
      });
    }
  }

  stampRunningHeadersAndFooters(writer, data, labels, docTimestamp);

  const bytes = await pdfDoc.save();
  return Buffer.from(bytes);
}

function escapeMarkdownCell(text: string): string {
  return text.replaceAll('|', '\\|').replaceAll(/\r?\n/g, ' ').trim() || '—';
}

/**
 * Renders structured shoot-day Markdown (`.md`) using `schema_snapshot` labels (`en`/`de`) (TASK-0081 / AC-5).
 */
export function renderQuestionnaireMarkdown(
  data: QuestionnaireExportData,
  generatedAt: Date = new Date(),
): string {
  const locale = data.questionnaire.locale === 'de' ? 'de' : 'en';
  const labels = getExportLabels(locale);
  const statusDisplay = labels.statuses.get(data.questionnaire.status) ?? data.questionnaire.status;
  const submittedStr = formatOptionalDate(data.questionnaire.submittedAt, locale);
  const dueStr = formatOptionalDate(data.questionnaire.dueAt, locale);
  const shootDateStr = formatOptionalDate(
    data.project.primaryShootStartsAt,
    locale,
    data.project.primaryShootTimezone,
  );

  const lines: string[] = [
    `# ${data.questionnaire.title}`,
    '',
    `- **${labels.projectLabel}:** ${data.project.title}`,
    `- **${labels.clientLabel}:** ${data.client.displayName}`,
    `- **${labels.statusLabel}:** ${statusDisplay}`,
  ];
  if (shootDateStr) lines.push(`- **${labels.shootDateLabel}:** ${shootDateStr}`);
  if (dueStr) lines.push(`- **${labels.dueAtLabel}:** ${dueStr}`);
  if (submittedStr) lines.push(`- **${labels.submittedAtLabel}:** ${submittedStr}`);
  lines.push(`- **${labels.generatedLabel}:** ${generatedAt.toISOString()}`);

  if (data.questionnaire.description?.trim()) {
    lines.push('', `> ${data.questionnaire.description.trim()}`);
  }

  const answerMap = new Map(Object.entries(data.answers));

  for (const field of data.questionnaire.schemaSnapshot.fields) {
    if (field.type === 'section') {
      const sectionTitle = locale === 'de' ? field.title_de : field.title_en;
      const sectionDesc = locale === 'de' ? field.description_de : field.description_en;
      lines.push('', `## ${sectionTitle}`);
      if (sectionDesc?.trim()) {
        lines.push('', sectionDesc.trim());
      }
      continue;
    }

    const label = getFieldLabel(field, locale);
    const rawValue = answerMap.get(field.id);

    if (field.type === 'repeatable_group') {
      lines.push('', `### ${label}`, '');
      const rows = resolveRepeatableRows(field, rawValue, locale, labels);
      if (rows.length === 0) {
        lines.push(labels.noRows);
      } else {
        const headers = field.subFields.map((sf) => escapeMarkdownCell(getFieldLabel(sf, locale)));
        lines.push(`| ${headers.join(' | ')} |`);
        lines.push(`| ${headers.map(() => '---').join(' | ')} |`);
        for (const row of rows) {
          lines.push(`| ${row.map((c) => escapeMarkdownCell(c)).join(' | ')} |`);
        }
      }
      continue;
    }

    if (field.type === 'file_upload') {
      const fieldFiles = resolveFieldFiles(field.id, rawValue, data.files);
      lines.push('', `- **${label}:**`);
      if (fieldFiles.length === 0) {
        lines.push(`  - ${labels.notAnswered}`);
      } else {
        for (const f of fieldFiles) {
          lines.push(`  - ${f.originalFilename} (${f.mimeType}, ${formatByteSize(f.byteSize)})`);
        }
      }
      continue;
    }

    const displayVal = resolveScalarDisplayValue(field, rawValue, locale, labels);
    lines.push('', `- **${label}:** ${displayVal}`);
  }

  lines.push('', `## ${labels.attachmentsHeading}`, '');
  if (data.files.length === 0) {
    lines.push(labels.noAttachments);
  } else {
    for (const f of data.files) {
      const exifTag = f.exifStripped ? labels.exifStrippedYes : labels.exifStrippedNo;
      lines.push(
        `- ${f.originalFilename} (${f.mimeType}, ${formatByteSize(f.byteSize)}, ${exifTag}, sha256: \`${f.sha256}\`)`,
      );
    }
  }

  lines.push('');
  return lines.join('\n');
}

/**
 * Renders structured shoot-day JSON (`.json`) using `schema_snapshot` labels (`en`/`de`) (TASK-0081 / AC-5).
 * Strictly excludes internal tokens, storage keys, and photographer-private internalNotes.
 */
export function renderQuestionnaireJson(
  data: QuestionnaireExportData,
  generatedAt: Date = new Date(),
): string {
  const locale = data.questionnaire.locale === 'de' ? 'de' : 'en';
  const labels = getExportLabels(locale);
  const answerMap = new Map(Object.entries(data.answers));

  const fields = data.questionnaire.schemaSnapshot.fields.map((field) => {
    if (field.type === 'section') {
      return {
        id: field.id,
        type: field.type,
        title: locale === 'de' ? field.title_de : field.title_en,
        description: (locale === 'de' ? field.description_de : field.description_en) ?? null,
      };
    }

    const label = getFieldLabel(field, locale);
    const rawValue = answerMap.get(field.id) ?? null;

    if (field.type === 'repeatable_group') {
      const rows = resolveRepeatableRows(field, rawValue, locale, labels);
      return {
        id: field.id,
        type: field.type,
        presetKind: field.presetKind,
        label,
        columns: field.subFields.map((sf) => ({
          id: sf.id,
          type: sf.type,
          label: getFieldLabel(sf, locale),
        })),
        rows: rows.map((cells) =>
          Object.fromEntries(field.subFields.map((sf, idx) => [sf.id, cells.at(idx) ?? '—'])),
        ),
        rawAnswer: rawValue,
      };
    }

    if (field.type === 'file_upload') {
      const fieldFiles = resolveFieldFiles(field.id, rawValue, data.files);
      return {
        id: field.id,
        type: field.type,
        label,
        files: fieldFiles.map((f) => ({
          id: f.id,
          originalFilename: f.originalFilename,
          mimeType: f.mimeType,
          byteSize: f.byteSize,
          sha256: f.sha256,
          exifStripped: f.exifStripped,
        })),
        rawAnswer: rawValue,
      };
    }

    return {
      id: field.id,
      type: field.type,
      label,
      displayValue: resolveScalarDisplayValue(field, rawValue, locale, labels),
      rawAnswer: rawValue,
    };
  });

  const payload = {
    schemaVersion: 1,
    exportedAt: generatedAt.toISOString(),
    studio: {
      studioName: data.studio.studioName,
    },
    questionnaire: {
      id: data.questionnaire.id,
      title: data.questionnaire.title,
      description: data.questionnaire.description,
      locale,
      status: data.questionnaire.status,
      dueAt: toDate(data.questionnaire.dueAt)?.toISOString() ?? null,
      submittedAt: toDate(data.questionnaire.submittedAt)?.toISOString() ?? null,
    },
    project: {
      id: data.project.id,
      title: data.project.title,
      projectTypeKey: data.project.projectTypeKey,
      primaryShootStartsAt: toDate(data.project.primaryShootStartsAt)?.toISOString() ?? null,
      primaryShootTimezone: data.project.primaryShootTimezone,
    },
    client: {
      id: data.client.id,
      displayName: data.client.displayName,
    },
    fields,
    attachments: data.files.map((f) => ({
      id: f.id,
      fieldId: f.fieldId,
      originalFilename: f.originalFilename,
      mimeType: f.mimeType,
      byteSize: f.byteSize,
      sha256: f.sha256,
      exifStripped: f.exifStripped,
      createdAt: toDate(f.createdAt)?.toISOString() ?? null,
    })),
  };

  return JSON.stringify(payload, null, 2);
}

/**
 * Loads an authorized questionnaire's responses & files and exports them in `pdf`, `md`, or `json` format
 * for shoot-day studio use (TASK-0081 / AC-5). Strictly requires authenticated studio owner.
 */
export async function exportQuestionnaireAnswers(
  questionnaireId: string,
  format: QuestionnaireExportFormat,
  options: ExportQuestionnaireAnswersOptions = {},
): Promise<QuestionnaireExportResult> {
  const validFormat = questionnaireExportFormatSchema.parse(format);
  const { client } = await resolveRepoAuth(options.auth, options.client);

  const [qRow] = await client
    .select({
      id: questionnaires.id,
      projectId: questionnaires.projectId,
      clientId: questionnaires.clientId,
      title: questionnaires.title,
      description: questionnaires.description,
      locale: questionnaires.locale,
      status: questionnaires.status,
      schemaSnapshot: questionnaires.schemaSnapshot,
      dueAt: questionnaires.dueAt,
      submittedAt: questionnaires.submittedAt,
      createdAt: questionnaires.createdAt,
    })
    .from(questionnaires)
    .where(eq(questionnaires.id, questionnaireId))
    .limit(1);

  if (!qRow) {
    throw new QuestionnaireNotFoundError(`Questionnaire not found: ${questionnaireId}`);
  }

  const [projectRow] = await client
    .select({
      id: projects.id,
      title: projects.title,
      projectTypeKey: projects.projectTypeKey,
      primaryShootStartsAt: projects.primaryShootStartsAt,
      primaryShootTimezone: projects.primaryShootTimezone,
    })
    .from(projects)
    .where(eq(projects.id, qRow.projectId))
    .limit(1);

  const [clientRow] = await client
    .select({
      id: clients.id,
      displayName: clients.displayName,
    })
    .from(clients)
    .where(eq(clients.id, qRow.clientId))
    .limit(1);

  const [respRow] = await client
    .select({
      draftAnswers: questionnaireResponses.draftAnswers,
      submittedAnswers: questionnaireResponses.submittedAnswers,
    })
    .from(questionnaireResponses)
    .where(eq(questionnaireResponses.questionnaireId, qRow.id))
    .limit(1);

  const fileRows = await client
    .select({
      id: questionnaireFiles.id,
      fieldId: questionnaireFiles.fieldId,
      originalFilename: questionnaireFiles.originalFilename,
      mimeType: questionnaireFiles.mimeType,
      byteSize: questionnaireFiles.byteSize,
      sha256: questionnaireFiles.sha256,
      exifStripped: questionnaireFiles.exifStripped,
      createdAt: questionnaireFiles.createdAt,
    })
    .from(questionnaireFiles)
    .where(eq(questionnaireFiles.questionnaireId, qRow.id))
    .orderBy(asc(questionnaireFiles.createdAt));

  const studio = await getStudioSettings(client);

  const draftAnswers = respRow?.draftAnswers ?? {};
  const submittedAnswers = respRow?.submittedAnswers ?? null;
  const resolvedAnswers =
    qRow.status === 'completed' && submittedAnswers !== null
      ? submittedAnswers
      : Object.keys(draftAnswers).length > 0
        ? draftAnswers
        : (submittedAnswers ?? {});

  const exportData: QuestionnaireExportData = {
    questionnaire: {
      id: qRow.id,
      title: qRow.title,
      description: qRow.description,
      locale: qRow.locale === 'de' ? 'de' : 'en',
      status: qRow.status,
      dueAt: qRow.dueAt,
      submittedAt: qRow.submittedAt,
      createdAt: qRow.createdAt,
      schemaSnapshot: qRow.schemaSnapshot,
    },
    project: {
      id: qRow.projectId,
      title: projectRow?.title ?? 'Project',
      projectTypeKey: projectRow?.projectTypeKey ?? null,
      primaryShootStartsAt: projectRow?.primaryShootStartsAt ?? null,
      primaryShootTimezone: projectRow?.primaryShootTimezone ?? null,
    },
    client: {
      id: qRow.clientId,
      displayName: clientRow?.displayName ?? 'Client',
    },
    studio: {
      studioName: studio.studio_name,
      studioEmail: studio.studio_email,
      studioPhone: studio.studio_phone,
    },
    answers: resolvedAnswers,
    files: fileRows,
  };

  const generatedAt = options.generatedAt ?? new Date();
  const filename = sanitizeExportFilename(qRow.title, validFormat);

  if (validFormat === 'pdf') {
    const content = await renderQuestionnairePdf(exportData, generatedAt);
    return {
      format: 'pdf',
      filename,
      contentType: 'application/pdf',
      content,
      byteLength: content.byteLength,
    };
  }

  if (validFormat === 'md') {
    const mdText = renderQuestionnaireMarkdown(exportData, generatedAt);
    const content = Buffer.from(mdText, 'utf8');
    return {
      format: 'md',
      filename,
      contentType: 'text/markdown; charset=utf-8',
      content,
      byteLength: content.byteLength,
    };
  }

  const jsonText = renderQuestionnaireJson(exportData, generatedAt);
  const content = Buffer.from(jsonText, 'utf8');
  return {
    format: 'json',
    filename,
    contentType: 'application/json; charset=utf-8',
    content,
    byteLength: content.byteLength,
  };
}
