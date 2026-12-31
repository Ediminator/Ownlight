import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  PORTAL_FOREGROUND_LIGHT,
  PORTAL_FOREGROUND_DARK,
  PORTAL_DARK_SURFACE_BASE,
  PORTAL_DARK_SURFACE_CARD,
  PORTAL_WCAG_AA_CONTRAST_RATIO,
  PORTAL_WELCOME_MAX_LENGTH,
  PortalBrandingValidationError,
  isValidHexColor,
  normalizeHexColor,
  parseHexRgb,
  computeRelativeLuminance,
  computeContrastRatio,
  resolvePortalBrandAccent,
  safeResolvePortalBrandAccent,
  normalizePortalWelcomeCopy,
} from '@/lib/portal/branding';

describe('TASK-0106: Portal Branding & WCAG 2.2 AA Contrast Helper (AC-3)', () => {
  it('AC-3: is isomorphic with zero Node built-in or server-only imports', () => {
    const filePath = path.resolve(process.cwd(), 'src/lib/portal/branding.ts');
    const source = fs.readFileSync(filePath, 'utf8');
    expect(source).not.toMatch(/(?:from|import)\s+['"]server-only['"]/);
    expect(source).not.toMatch(/(?:from|import)\s+['"]node:/);
    expect(source).not.toMatch(/(?:from|import)\s+['"]next\/headers['"]/);
  });

  it('AC-3: validates strict #RRGGBB hex and rejects non-hex and CSS injection payloads', () => {
    expect(normalizeHexColor('#1d4ed8')).toBe('#1D4ED8');
    expect(normalizeHexColor('#facc15')).toBe('#FACC15');
    expect(isValidHexColor('#000000')).toBe(true);
    expect(isValidHexColor('#FFFFFF')).toBe(true);

    const invalidInputs = [
      '',
      'red',
      'blue',
      '#fff',
      '#FFF',
      '#12345',
      '#1234567',
      '1D4ED8',
      '#1D4EDG',
      '#fff; background:url(https://evil.example.com/x.svg)',
      '#1D4ED8; color: red',
      'rgb(29, 78, 216)',
      'url(javascript:alert(1))',
      ' #1D4ED8',
      '#1D4ED8 ',
    ];

    for (const bad of invalidInputs) {
      expect(isValidHexColor(bad)).toBe(false);
      expect(() => normalizeHexColor(bad)).toThrow(PortalBrandingValidationError);
      const safe = safeResolvePortalBrandAccent(bad);
      expect(safe.ok).toBe(false);
      if (!safe.ok) {
        expect(safe.code).toBe('INVALID_HEX_COLOR');
      }
    }
  });

  it('AC-3: computes accurate WCAG 2.2 relative luminance and contrast ratios', () => {
    expect(computeRelativeLuminance('#000000')).toBe(0);
    expect(computeRelativeLuminance('#FFFFFF')).toBe(1);
    expect(computeContrastRatio('#000000', '#FFFFFF')).toBeCloseTo(21, 5);
    expect(computeContrastRatio('#FFFFFF', '#FFFFFF')).toBeCloseTo(1, 5);
    expect(parseHexRgb('#1D4ED8')).toEqual({ r: 29, g: 78, b: 216 });
  });

  it('AC-3: selects #FFFFFF foreground for #1D4ED8 with contrast >= 4.5:1 and preserves dark-mode surface contrast', () => {
    const result = resolvePortalBrandAccent('#1d4ed8');
    expect(result.accentHex).toBe('#1D4ED8');
    expect(result.foregroundHex).toBe(PORTAL_FOREGROUND_LIGHT);
    expect(result.contrastRatio).toBeGreaterThanOrEqual(PORTAL_WCAG_AA_CONTRAST_RATIO);
    expect(result.contrastRatio).toBeCloseTo(6.7, 1);

    // Dark-mode accent adjusted for readability on #09090B and #18181B surfaces
    expect(
      computeContrastRatio(result.darkAccentHex, PORTAL_DARK_SURFACE_BASE),
    ).toBeGreaterThanOrEqual(PORTAL_WCAG_AA_CONTRAST_RATIO);
    expect(
      computeContrastRatio(result.darkAccentHex, PORTAL_DARK_SURFACE_CARD),
    ).toBeGreaterThanOrEqual(PORTAL_WCAG_AA_CONTRAST_RATIO);
    expect(result.darkAccentContrastRatio).toBeGreaterThanOrEqual(PORTAL_WCAG_AA_CONTRAST_RATIO);

    // Dark-mode surface stays >= 4.5:1 against white text
    expect(
      computeContrastRatio(result.darkSurfaceHex, PORTAL_FOREGROUND_LIGHT),
    ).toBeGreaterThanOrEqual(PORTAL_WCAG_AA_CONTRAST_RATIO);
    expect(result.darkSurfaceForegroundContrastRatio).toBeGreaterThanOrEqual(
      PORTAL_WCAG_AA_CONTRAST_RATIO,
    );
  });

  it('AC-3: selects #09090B foreground for #FACC15 with contrast >= 4.5:1 and darkens dark-mode surface safely', () => {
    const result = resolvePortalBrandAccent('#FACC15');
    expect(result.accentHex).toBe('#FACC15');
    expect(result.foregroundHex).toBe(PORTAL_FOREGROUND_DARK);
    expect(result.contrastRatio).toBeGreaterThanOrEqual(PORTAL_WCAG_AA_CONTRAST_RATIO);
    expect(result.contrastRatio).toBeGreaterThan(12);

    // #FACC15 already contrasts strongly on dark background
    expect(result.darkAccentHex).toBe('#FACC15');
    expect(
      computeContrastRatio(result.darkAccentHex, PORTAL_DARK_SURFACE_CARD),
    ).toBeGreaterThanOrEqual(PORTAL_WCAG_AA_CONTRAST_RATIO);

    // Dark surface adjusted for white foreground text >= 4.5:1
    expect(
      computeContrastRatio(result.darkSurfaceHex, PORTAL_FOREGROUND_LIGHT),
    ).toBeGreaterThanOrEqual(PORTAL_WCAG_AA_CONTRAST_RATIO);
  });

  it('AC-3: rejects mid-luminance hex colors unable to reach >= 4.5:1 with either #FFFFFF or #09090B', () => {
    // #777777 has luminance ~0.1845: ~4.48:1 against #FFFFFF and ~4.44:1 against #09090B
    expect(computeContrastRatio('#777777', PORTAL_FOREGROUND_LIGHT)).toBeLessThan(4.5);
    expect(computeContrastRatio('#777777', PORTAL_FOREGROUND_DARK)).toBeLessThan(4.5);

    expect(() => resolvePortalBrandAccent('#777777')).toThrow(PortalBrandingValidationError);
    const safe = safeResolvePortalBrandAccent('#777777');
    expect(safe.ok).toBe(false);
    if (!safe.ok) {
      expect(safe.code).toBe('INSUFFICIENT_CONTRAST');
    }
  });

  it('AC-3: normalizes plain-text welcome copy, strips control chars, and enforces 500-char cap', () => {
    expect(normalizePortalWelcomeCopy(null)).toBeNull();
    expect(normalizePortalWelcomeCopy(undefined)).toBeNull();
    expect(normalizePortalWelcomeCopy('   \r\n\t  ')).toBeNull();

    const dirty = '  Hello\u0000\u0007\u202E World!\r\nSecond\tline\u007F  ';
    expect(normalizePortalWelcomeCopy(dirty)).toBe('Hello World!\nSecond line');

    const exact500 = 'a'.repeat(PORTAL_WELCOME_MAX_LENGTH);
    expect(normalizePortalWelcomeCopy(exact500)).toBe(exact500);

    const over500 = 'a'.repeat(PORTAL_WELCOME_MAX_LENGTH + 1);
    expect(() => normalizePortalWelcomeCopy(over500)).toThrow(PortalBrandingValidationError);
  });

  it('AC-3: handles non-string safeResolvePortalBrandAccent and unreachable ratio fallbacks cleanly', async () => {
    const { deriveDarkModeAccentHex, deriveDarkModeSurfaceHex } =
      await import('@/lib/portal/branding');
    expect(deriveDarkModeAccentHex('#000000', 22)).toBe('#FFFFFF');
    expect(deriveDarkModeSurfaceHex('#FFFFFF', 22)).toBe('#09090B');

    const nonString = safeResolvePortalBrandAccent(123 as unknown as string);
    expect(nonString.ok).toBe(false);
    if (!nonString.ok) {
      expect(nonString.code).toBe('INVALID_HEX_COLOR');
    }
  });
});
