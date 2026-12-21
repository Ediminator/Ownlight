import {
  ALLOWLISTED_TOKENS_SET,
  escapeHtml,
  stripControlChars,
  type ContractMergeData,
  type ResolveMergeFieldsOptions,
  type ResolveMergeFieldsResult,
} from '@/lib/contracts/merge-tokens';

const FORBIDDEN_SEGMENTS = new Set(['__proto__', 'constructor', 'prototype']);
const TOKEN_MATCH_REGEX = /\{\{\s*([^}]+?)\s*\}\}/g;
const MAX_INLINE_DEPTH = 4;

export interface WrapEmailHtmlParams {
  locale: 'en' | 'de';
  subject: string;
  studioName: string;
  bodyHtml: string;
  footer?: string;
}

export interface RenderEmailHtmlMergeOptions {
  locale?: 'en' | 'de';
  subject?: string;
  studioName?: string;
  footer?: string;
  keepUnmappedTokens?: boolean;
}

export interface RenderEmailHtmlMergeResult {
  renderedHtml: string;
  bodyHtml: string;
  evaluatedValues: Record<string, string>;
  unmappedTokens: string[];
}

export interface RenderEmailTemplateParams {
  subjectTemplate: string;
  bodyTemplate: string;
  data?: ContractMergeData | Record<string, unknown> | null;
  includeHtmlPart?: boolean;
  locale?: 'en' | 'de';
  studioName?: string;
  footer?: string;
  keepUnmappedTokens?: boolean;
}

export interface RenderEmailTemplateResult {
  subject: string;
  text: string;
  html?: string;
  evaluatedValues: Record<string, string>;
  unmappedTokens: string[];
}

function hasForbiddenSegment(token: string): boolean {
  const parts = token.split('.');
  for (const part of parts) {
    if (FORBIDDEN_SEGMENTS.has(part)) {
      return true;
    }
  }
  return false;
}

function extractSafeFlatValues(
  data?: ContractMergeData | Record<string, unknown> | null,
): Map<string, unknown> {
  const map = new Map<string, unknown>();
  if (!data || typeof data !== 'object') {
    return map;
  }

  for (const [key, val] of Object.entries(data)) {
    if (FORBIDDEN_SEGMENTS.has(key) || !Object.hasOwn(data, key)) {
      continue;
    }

    if (val !== null && typeof val === 'object' && !Array.isArray(val) && !(val instanceof Date)) {
      const nested = val as Record<string, unknown>;
      for (const [subKey, subVal] of Object.entries(nested)) {
        if (FORBIDDEN_SEGMENTS.has(subKey) || !Object.hasOwn(nested, subKey)) {
          continue;
        }
        map.set(`${key}.${subKey}`, subVal);
      }
    } else {
      map.set(key, val);
    }
  }

  return map;
}

function formatPlainValue(rawVal: unknown): string {
  if (typeof rawVal === 'string') {
    return stripControlChars(rawVal);
  }
  if (typeof rawVal === 'number' || typeof rawVal === 'boolean' || typeof rawVal === 'bigint') {
    return stripControlChars(String(rawVal));
  }
  return '';
}

function resolveTextTokensIntoState(
  text: string,
  flatData: Map<string, unknown>,
  keepUnmapped: boolean,
  evaluatedMap: Map<string, string>,
  unmappedSet: Set<string>,
): string {
  return text.replace(TOKEN_MATCH_REGEX, (fullMatch, rawToken: string) => {
    const token = rawToken.trim();

    if (hasForbiddenSegment(token) || !ALLOWLISTED_TOKENS_SET.has(token)) {
      unmappedSet.add(token);
      return keepUnmapped ? fullMatch : '';
    }

    if (flatData.has(token)) {
      const rawVal = flatData.get(token);
      if (rawVal === null || rawVal === undefined || rawVal === '') {
        evaluatedMap.set(token, '');
        return keepUnmapped ? fullMatch : '';
      }
      const formatted = formatPlainValue(rawVal);
      evaluatedMap.set(token, formatted);
      return formatted;
    }

    unmappedSet.add(token);
    evaluatedMap.set(token, '');
    return keepUnmapped ? fullMatch : '';
  });
}

/**
 * Sanitizes single-line fields (names, titles) against CRLF and NUL header injection.
 */
export function sanitizeSingleLine(input?: string | null, fallback = ''): string {
  if (!input || typeof input !== 'string') {
    return fallback;
  }
  return input.replaceAll(/[\r\n\x00]+/g, ' ').trim() || fallback;
}

/**
 * Sanitizes email header values (e.g. Subject) by stripping control chars,
 * replacing CRLF/NUL with spaces, collapsing whitespace, trimming, and capping length.
 */
export function sanitizeEmailHeaderValue(value?: string | null, maxLength = 200): string {
  if (!value || typeof value !== 'string') {
    return '';
  }
  const cleaned = stripControlChars(value)
    .replaceAll(/[\r\n\x00]+/g, ' ')
    .replaceAll(/\s+/g, ' ')
    .trim();

  if (maxLength > 0 && cleaned.length > maxLength) {
    return cleaned.slice(0, maxLength).trimEnd();
  }
  return cleaned;
}

/**
 * Centralized tracking-free semantic HTML wrapper shared across email renderers.
 * Contains zero <img>, zero <script>, zero remote CSS/fonts, and zero tracking pixels.
 */
export function wrapEmailHtml(params: WrapEmailHtmlParams): string {
  const footerRow = params.footer
    ? `\n    <tr>\n      <td style="padding: 16px 32px 24px 32px; border-top: 1px solid #e2e8f0; font-size: 12px; color: #64748b; text-align: center;">\n        ${escapeHtml(params.footer)}\n      </td>\n    </tr>`
    : '';

  return `<!DOCTYPE html>
<html lang="${params.locale}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${escapeHtml(params.subject)}</title>
</head>
<body style="margin: 0; padding: 24px; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; background-color: #f8fafc; color: #1e293b;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width: 600px; margin: 0 auto; background-color: #ffffff; border-radius: 8px; border: 1px solid #e2e8f0; overflow: hidden;">
    <tr>
      <td style="padding: 32px 32px 16px 32px;">
        <h2 style="margin: 0 0 16px 0; font-size: 20px; font-weight: 600; color: #0f172a;">${escapeHtml(params.studioName)}</h2>
        ${params.bodyHtml}
      </td>
    </tr>${footerRow}
  </table>
</body>
</html>`;
}

/**
 * Plain-text and Subject merge-field renderer (prototype-pollution safe, non-HTML-escaped).
 * Preserves characters like '&' and '\'' literally so "Emma & Liam" never becomes "Emma &amp; Liam".
 */
export function renderEmailTextMerge(
  template: string,
  data?: ContractMergeData | Record<string, unknown> | null,
  options?: ResolveMergeFieldsOptions,
): ResolveMergeFieldsResult {
  const flatData = extractSafeFlatValues(data);
  const evaluatedMap = new Map<string, string>();
  const unmappedSet = new Set<string>();
  const keepUnmapped = options?.keepUnmappedTokens ?? false;

  const renderedText = resolveTextTokensIntoState(
    template,
    flatData,
    keepUnmapped,
    evaluatedMap,
    unmappedSet,
  );

  return {
    renderedText,
    evaluatedValues: Object.fromEntries(evaluatedMap),
    unmappedTokens: Array.from(unmappedSet),
  };
}

function validateHttpUrl(rawUrl: string): string | null {
  const cleaned = stripControlChars(rawUrl).trim();
  if (!cleaned) {
    return null;
  }
  try {
    const parsed = new URL(cleaned);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.href;
    }
    return null;
  } catch {
    return null;
  }
}

interface InlineRenderContext {
  flatData: Map<string, unknown>;
  keepUnmapped: boolean;
  evaluatedMap: Map<string, string>;
  unmappedSet: Set<string>;
}

function escapeAndResolveText(rawText: string, ctx: InlineRenderContext): string {
  const merged = resolveTextTokensIntoState(
    rawText,
    ctx.flatData,
    ctx.keepUnmapped,
    ctx.evaluatedMap,
    ctx.unmappedSet,
  );
  return escapeHtml(merged);
}

function renderInlineMarkdown(
  text: string,
  ctx: InlineRenderContext,
  allowLinks: boolean,
  depth = 0,
): string {
  if (depth >= MAX_INLINE_DEPTH || text.length === 0) {
    return escapeAndResolveText(text, ctx);
  }

  const out: string[] = [];
  let plainBufferStart = 0;
  let i = 0;
  let noMoreDoubleStar = false;
  let noMoreSingleStar = false;

  const flushPlain = (endIdx: number): void => {
    if (endIdx > plainBufferStart) {
      out.push(escapeAndResolveText(text.slice(plainBufferStart, endIdx), ctx));
    }
  };

  while (i < text.length) {
    const ch = text.charAt(i);

    // 1. Bold **...**
    if (ch === '*' && text.charAt(i + 1) === '*' && !noMoreDoubleStar) {
      const closeIdx = text.indexOf('**', i + 2);
      if (closeIdx === -1) {
        noMoreDoubleStar = true;
        i += 2;
        continue;
      }
      if (closeIdx > i + 2) {
        flushPlain(i);
        const inner = text.slice(i + 2, closeIdx);
        out.push(`<strong>${renderInlineMarkdown(inner, ctx, allowLinks, depth + 1)}</strong>`);
        i = closeIdx + 2;
        plainBufferStart = i;
        continue;
      }
      i += 2;
      continue;
    }

    // 2. Italic *...*
    if (ch === '*' && !noMoreSingleStar) {
      const closeIdx = text.indexOf('*', i + 1);
      if (closeIdx === -1) {
        noMoreSingleStar = true;
        i += 1;
        continue;
      }
      if (closeIdx > i + 1) {
        flushPlain(i);
        const inner = text.slice(i + 1, closeIdx);
        out.push(`<em>${renderInlineMarkdown(inner, ctx, allowLinks, depth + 1)}</em>`);
        i = closeIdx + 1;
        plainBufferStart = i;
        continue;
      }
      i += 1;
      continue;
    }

    // 3. Link [label](url)
    if (ch === '[' && allowLinks) {
      let j = i + 1;
      while (j < text.length && text.charAt(j) !== ']' && text.charAt(j) !== '[') {
        j += 1;
      }

      if (j < text.length && text.charAt(j) === ']' && text.charAt(j + 1) === '(') {
        let k = j + 2;
        let parenDepth = 1;
        while (k < text.length && parenDepth > 0 && text.charAt(k) !== '[') {
          const urlChar = text.charAt(k);
          if (urlChar === '(') {
            parenDepth += 1;
          } else if (urlChar === ')') {
            parenDepth -= 1;
            if (parenDepth === 0) {
              break;
            }
          }
          k += 1;
        }
        if (k < text.length && parenDepth === 0 && text.charAt(k) === ')') {
          flushPlain(i);
          const rawLabel = text.slice(i + 1, j);
          const rawUrl = text.slice(j + 2, k);
          const resolvedUrl = resolveTextTokensIntoState(
            rawUrl,
            ctx.flatData,
            false,
            ctx.evaluatedMap,
            ctx.unmappedSet,
          );
          const validatedUrl = validateHttpUrl(resolvedUrl);
          const labelHtml = renderInlineMarkdown(rawLabel, ctx, false, depth + 1);

          if (validatedUrl !== null) {
            out.push(
              `<a href="${escapeHtml(validatedUrl)}" style="color: #1d4ed8; text-decoration: underline;">${labelHtml}</a>`,
            );
          } else {
            out.push(labelHtml);
          }

          i = k + 1;
          plainBufferStart = i;
          continue;
        }
      }

      i = j > i + 1 ? j : i + 1;
      continue;
    }

    i += 1;
  }

  flushPlain(text.length);
  return out.join('');
}

/**
 * Parses a restricted, tracking-free Markdown subset into semantic HTML with
 * full HTML/attribute escaping, prototype-pollution-safe merge interpolation, and
 * strict http:/https: link allowlisting in linear O(n) time.
 */
export function renderEmailHtmlMerge(
  markdownBody: string,
  data?: ContractMergeData | Record<string, unknown> | null,
  options?: RenderEmailHtmlMergeOptions,
): RenderEmailHtmlMergeResult {
  const flatData = extractSafeFlatValues(data);
  const evaluatedMap = new Map<string, string>();
  const unmappedSet = new Set<string>();
  const keepUnmapped = options?.keepUnmappedTokens ?? false;

  const ctx: InlineRenderContext = {
    flatData,
    keepUnmapped,
    evaluatedMap,
    unmappedSet,
  };

  const normalized = markdownBody.replaceAll('\r\n', '\n').replaceAll('\r', '\n');
  const lines = normalized.split('\n');

  const blocks: string[] = [];
  let paragraphLines: string[] = [];
  let listItems: string[] = [];

  const flushParagraph = (): void => {
    if (paragraphLines.length === 0) return;
    const htmlLines = paragraphLines.map((line) => renderInlineMarkdown(line, ctx, true));
    blocks.push(
      `<p style="margin: 0 0 16px 0; font-size: 16px; line-height: 24px; color: #1e293b;">${htmlLines.join('<br>\n')}</p>`,
    );
    paragraphLines = [];
  };

  const flushList = (): void => {
    if (listItems.length === 0) return;
    const renderedItems = listItems.map(
      (item) => `  <li style="margin: 0 0 6px 0;">${renderInlineMarkdown(item, ctx, true)}</li>`,
    );
    blocks.push(
      `<ul style="margin: 0 0 16px 0; padding-left: 24px; font-size: 16px; line-height: 24px; color: #1e293b;">\n${renderedItems.join('\n')}\n</ul>`,
    );
    listItems = [];
  };

  for (const line of lines) {
    if (line.trim() === '') {
      flushParagraph();
      flushList();
      continue;
    }

    const trimmedStart = line.trimStart();
    if (trimmedStart.startsWith('- ') && trimmedStart.length > 2) {
      flushParagraph();
      listItems.push(trimmedStart.slice(2));
      continue;
    }

    flushList();
    paragraphLines.push(line);
  }

  flushParagraph();
  flushList();

  const bodyHtml = blocks.join('\n');
  const locale = options?.locale === 'de' ? 'de' : 'en';
  const studioName = sanitizeEmailHeaderValue(options?.studioName, 100) || 'Photo Studio';
  const subject = sanitizeEmailHeaderValue(options?.subject, 200);

  const renderedHtml = wrapEmailHtml({
    locale,
    subject,
    studioName,
    bodyHtml,
    footer: options?.footer,
  });

  return {
    renderedHtml,
    bodyHtml,
    evaluatedValues: Object.fromEntries(evaluatedMap),
    unmappedTokens: Array.from(unmappedSet),
  };
}

/**
 * Convenience isomorphic renderer combining Subject + Text + optional tracking-free HTML.
 */
export function renderEmailTemplate(params: RenderEmailTemplateParams): RenderEmailTemplateResult {
  const subjectMerge = renderEmailTextMerge(params.subjectTemplate, params.data, {
    keepUnmappedTokens: params.keepUnmappedTokens,
  });
  const subject = sanitizeEmailHeaderValue(subjectMerge.renderedText, 200);

  const textMerge = renderEmailTextMerge(params.bodyTemplate, params.data, {
    keepUnmappedTokens: params.keepUnmappedTokens,
  });

  const combinedEvaluated: Record<string, string> = {
    ...subjectMerge.evaluatedValues,
    ...textMerge.evaluatedValues,
  };
  const unmappedSet = new Set<string>([
    ...subjectMerge.unmappedTokens,
    ...textMerge.unmappedTokens,
  ]);

  if (params.includeHtmlPart === false) {
    return {
      subject,
      text: textMerge.renderedText,
      evaluatedValues: combinedEvaluated,
      unmappedTokens: Array.from(unmappedSet),
    };
  }

  const htmlMerge = renderEmailHtmlMerge(params.bodyTemplate, params.data, {
    locale: params.locale,
    subject,
    studioName: params.studioName,
    footer: params.footer,
    keepUnmappedTokens: params.keepUnmappedTokens,
  });

  for (const token of htmlMerge.unmappedTokens) {
    unmappedSet.add(token);
  }

  return {
    subject,
    text: textMerge.renderedText,
    html: htmlMerge.renderedHtml,
    evaluatedValues: { ...combinedEvaluated, ...htmlMerge.evaluatedValues },
    unmappedTokens: Array.from(unmappedSet),
  };
}
