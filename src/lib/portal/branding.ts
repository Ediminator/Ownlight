/**
 * Pure isomorphic portal branding, WCAG 2.2 AA contrast, and welcome-copy normalization helpers.
 * Zero Node built-in or server-only imports so both client and server modules can share them.
 */

export const PORTAL_BRAND_HEX_REGEX = /^#[0-9A-Fa-f]{6}$/;
export const PORTAL_FOREGROUND_LIGHT = '#FFFFFF' as const;
export const PORTAL_FOREGROUND_DARK = '#09090B' as const;
export const PORTAL_DARK_SURFACE_BASE = '#09090B' as const;
export const PORTAL_DARK_SURFACE_CARD = '#18181B' as const;
export const PORTAL_WCAG_AA_CONTRAST_RATIO = 4.5;
export const PORTAL_WELCOME_MAX_LENGTH = 500;

export type PortalBrandingForegroundHex =
  typeof PORTAL_FOREGROUND_LIGHT | typeof PORTAL_FOREGROUND_DARK;

export type PortalBrandingErrorCode =
  'INVALID_HEX_COLOR' | 'INSUFFICIENT_CONTRAST' | 'WELCOME_COPY_TOO_LONG';

export class PortalBrandingValidationError extends Error {
  public readonly code: PortalBrandingErrorCode;

  constructor(code: PortalBrandingErrorCode, message: string) {
    super(message);
    this.name = 'PortalBrandingValidationError';
    this.code = code;
  }
}

export interface RgbColor {
  r: number;
  g: number;
  b: number;
}

export interface PortalBrandAccentResult {
  accentHex: string;
  foregroundHex: PortalBrandingForegroundHex;
  contrastRatio: number;
  darkAccentHex: string;
  darkAccentContrastRatio: number;
  darkSurfaceHex: string;
  darkSurfaceForegroundContrastRatio: number;
}

export type SafePortalBrandAccentResult =
  | { ok: true; value: PortalBrandAccentResult }
  | { ok: false; code: PortalBrandingErrorCode; message: string };

/**
 * Checks whether an input string strictly matches `#RRGGBB` hex format.
 */
export function isValidHexColor(input: string): boolean {
  return typeof input === 'string' && PORTAL_BRAND_HEX_REGEX.test(input);
}

/**
 * Validates strict `#RRGGBB` hex format and normalizes to uppercase `#RRGGBB`.
 */
export function normalizeHexColor(input: string): string {
  if (!isValidHexColor(input)) {
    throw new PortalBrandingValidationError(
      'INVALID_HEX_COLOR',
      'Brand accent color must be a strict #RRGGBB hex value',
    );
  }
  return input.toUpperCase();
}

/**
 * Parses a validated `#RRGGBB` string into 8-bit RGB channels `[0..255]`.
 */
export function parseHexRgb(hex: string): RgbColor {
  const normalized = normalizeHexColor(hex);
  const r = Number.parseInt(normalized.slice(1, 3), 16);
  const g = Number.parseInt(normalized.slice(3, 5), 16);
  const b = Number.parseInt(normalized.slice(5, 7), 16);
  return { r, g, b };
}

function formatRgbHex(rgb: RgbColor): string {
  const toHex = (value: number): string =>
    Math.min(255, Math.max(0, Math.round(value)))
      .toString(16)
      .padStart(2, '0')
      .toUpperCase();
  return `#${toHex(rgb.r)}${toHex(rgb.g)}${toHex(rgb.b)}`;
}

function linearizeChannel(channel8Bit: number): number {
  const srgb = channel8Bit / 255;
  if (srgb <= 0.04045) {
    return srgb / 12.92;
  }
  return Math.pow((srgb + 0.055) / 1.055, 2.4);
}

/**
 * Computes WCAG 2.2 relative luminance `L` in `[0, 1]` for a `#RRGGBB` color.
 */
export function computeRelativeLuminance(hex: string): number {
  const { r, g, b } = parseHexRgb(hex);
  return 0.2126 * linearizeChannel(r) + 0.7152 * linearizeChannel(g) + 0.0722 * linearizeChannel(b);
}

/**
 * Computes WCAG 2.2 contrast ratio `(L1 + 0.05) / (L2 + 0.05)` between two `#RRGGBB` colors.
 */
export function computeContrastRatio(hexA: string, hexB: string): number {
  const lumA = computeRelativeLuminance(hexA);
  const lumB = computeRelativeLuminance(hexB);
  const lighter = Math.max(lumA, lumB);
  const darker = Math.min(lumA, lumB);
  return (lighter + 0.05) / (darker + 0.05);
}

function blendToward(sourceHex: string, targetHex: string, factor: number): string {
  const src = parseHexRgb(sourceHex);
  const dst = parseHexRgb(targetHex);
  return formatRgbHex({
    r: src.r + (dst.r - src.r) * factor,
    g: src.g + (dst.g - src.g) * factor,
    b: src.b + (dst.b - src.b) * factor,
  });
}

/**
 * Derives a dark-mode text/border accent color preserving hue that achieves at least `minRatio`
 * contrast against both `#09090B` (page base) and `#18181B` (card surface).
 */
export function deriveDarkModeAccentHex(
  accentHex: string,
  minRatio: number = PORTAL_WCAG_AA_CONTRAST_RATIO,
): string {
  const normalized = normalizeHexColor(accentHex);
  const meetsDarkSurfaces = (candidate: string): boolean =>
    computeContrastRatio(candidate, PORTAL_DARK_SURFACE_BASE) >= minRatio &&
    computeContrastRatio(candidate, PORTAL_DARK_SURFACE_CARD) >= minRatio;

  if (meetsDarkSurfaces(normalized)) {
    return normalized;
  }

  for (let step = 1; step <= 200; step++) {
    const candidate = blendToward(normalized, PORTAL_FOREGROUND_LIGHT, step / 200);
    if (meetsDarkSurfaces(candidate)) {
      return candidate;
    }
  }

  return PORTAL_FOREGROUND_LIGHT;
}

/**
 * Derives a dark-mode surface accent color that achieves at least `minRatio` contrast
 * behind `#FFFFFF` foreground text.
 */
export function deriveDarkModeSurfaceHex(
  accentHex: string,
  minRatio: number = PORTAL_WCAG_AA_CONTRAST_RATIO,
): string {
  const normalized = normalizeHexColor(accentHex);
  if (computeContrastRatio(normalized, PORTAL_FOREGROUND_LIGHT) >= minRatio) {
    return normalized;
  }

  for (let step = 1; step <= 200; step++) {
    const candidate = blendToward(normalized, PORTAL_DARK_SURFACE_BASE, step / 200);
    if (computeContrastRatio(candidate, PORTAL_FOREGROUND_LIGHT) >= minRatio) {
      return candidate;
    }
  }

  return PORTAL_DARK_SURFACE_BASE;
}

/**
 * Validates `#RRGGBB`, selects the compliant `#FFFFFF` vs `#09090B` foreground, rejects
 * mid-luminance hex colors unable to reach `>= 4.5:1`, and derives dark-mode accessible tokens.
 */
export function resolvePortalBrandAccent(input: string): PortalBrandAccentResult {
  const accentHex = normalizeHexColor(input);
  const whiteContrast = computeContrastRatio(accentHex, PORTAL_FOREGROUND_LIGHT);
  const darkContrast = computeContrastRatio(accentHex, PORTAL_FOREGROUND_DARK);

  const foregroundHex: PortalBrandingForegroundHex =
    whiteContrast >= darkContrast ? PORTAL_FOREGROUND_LIGHT : PORTAL_FOREGROUND_DARK;
  const contrastRatio = Math.max(whiteContrast, darkContrast);

  if (contrastRatio < PORTAL_WCAG_AA_CONTRAST_RATIO) {
    throw new PortalBrandingValidationError(
      'INSUFFICIENT_CONTRAST',
      `Brand accent color ${accentHex} does not achieve ${String(PORTAL_WCAG_AA_CONTRAST_RATIO)}:1 WCAG AA contrast against either #FFFFFF or #09090B`,
    );
  }

  const darkAccentHex = deriveDarkModeAccentHex(accentHex);
  const darkAccentContrastRatio = Math.min(
    computeContrastRatio(darkAccentHex, PORTAL_DARK_SURFACE_BASE),
    computeContrastRatio(darkAccentHex, PORTAL_DARK_SURFACE_CARD),
  );
  const darkSurfaceHex = deriveDarkModeSurfaceHex(accentHex);
  const darkSurfaceForegroundContrastRatio = computeContrastRatio(
    darkSurfaceHex,
    PORTAL_FOREGROUND_LIGHT,
  );

  return {
    accentHex,
    foregroundHex,
    contrastRatio,
    darkAccentHex,
    darkAccentContrastRatio,
    darkSurfaceHex,
    darkSurfaceForegroundContrastRatio,
  };
}

/**
 * Non-throwing variant of `resolvePortalBrandAccent` for UI and schema validation helpers.
 */
export function safeResolvePortalBrandAccent(input: string): SafePortalBrandAccentResult {
  try {
    return { ok: true, value: resolvePortalBrandAccent(input) };
  } catch (err) {
    if (err instanceof PortalBrandingValidationError) {
      return { ok: false, code: err.code, message: err.message };
    }
    return {
      ok: false,
      code: 'INVALID_HEX_COLOR',
      message: 'Brand accent color validation failed',
    };
  }
}

function isDisallowedControlCodePoint(cp: number): boolean {
  if (cp === 0x0a) return false; // Preserve newline
  if (cp === 0x09) return false; // Handled by tab -> space normalization
  if (cp <= 0x1f || (cp >= 0x7f && cp <= 0x9f)) return true; // C0 / DEL / C1
  if ((cp >= 0x202a && cp <= 0x202e) || (cp >= 0x2066 && cp <= 0x2069)) return true; // Bidi overrides
  return false;
}

/**
 * Normalizes plain-text welcome copy by stripping control/bidi characters, normalizing line
 * endings, trimming leading/trailing whitespace, and enforcing the 500-character limit.
 */
export function normalizePortalWelcomeCopy(
  input: string | null | undefined,
  maxLength: number = PORTAL_WELCOME_MAX_LENGTH,
): string | null {
  if (input === null || input === undefined) {
    return null;
  }

  const crNormalized = input.replaceAll('\r\n', '\n').replaceAll('\r', '\n');
  let cleaned = '';
  for (const ch of crNormalized) {
    const cp = ch.codePointAt(0);
    if (cp === undefined || isDisallowedControlCodePoint(cp)) {
      continue;
    }
    cleaned += cp === 0x09 ? ' ' : ch;
  }

  const trimmed = cleaned.trim();
  if (trimmed.length === 0) {
    return null;
  }

  if (trimmed.length > maxLength) {
    throw new PortalBrandingValidationError(
      'WELCOME_COPY_TOO_LONG',
      `Welcome copy must not exceed ${String(maxLength)} characters`,
    );
  }

  return trimmed;
}
