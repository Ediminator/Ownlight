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

import { ACTION_METADATA_ALLOWLIST, validateAndSanitizeMetadata } from '@/server/audit/allowlist';
import { AuditMetadataValidationError } from '@/server/audit/types';
import { PUBLIC_AUTH_ACTIONS } from '@/server/auth/public-actions';
import { scanServerActions } from '../helpers/server-action-scanner';

describe('TASK-0107: Portal Branding Audit Allowlist & Server Action Guardrails', () => {
  it('AC-1 & AC-2: registers portal.branding_updated, portal.logo_updated, and portal.logo_removed with zero PII or secret keys', () => {
    const expectedActions = [
      'portal.branding_updated',
      'portal.logo_updated',
      'portal.logo_removed',
    ] as const;

    const piiOrSecretPattern =
      /(^|_)(email|name|phone|address|ip|token|secret|password|hash|key|reason|welcome|body|cookie)($|_)/i;

    for (const action of expectedActions) {
      const allowedKeys = ACTION_METADATA_ALLOWLIST.get(action);
      expect(allowedKeys, `Allowlist missing ${action}`).toBeDefined();
      if (!allowedKeys) continue;
      expect(allowedKeys.length).toBeGreaterThan(0);

      for (const k of allowedKeys) {
        expect(k).not.toMatch(piiOrSecretPattern);
      }
    }

    expect(
      validateAndSanitizeMetadata('portal.logo_updated', 'owner', {
        studio_settings_id: '01930000-0000-7000-8000-000000000001',
        mime_type: 'image/png',
        byte_size: 2048,
        exif_stripped: true,
      }),
    ).toEqual({
      studio_settings_id: '01930000-0000-7000-8000-000000000001',
      mime_type: 'image/png',
      byte_size: 2048,
      exif_stripped: true,
    });

    expect(
      validateAndSanitizeMetadata('portal.logo_removed', 'owner', {
        studio_settings_id: '01930000-0000-7000-8000-000000000001',
        had_logo: true,
      }),
    ).toEqual({
      studio_settings_id: '01930000-0000-7000-8000-000000000001',
      had_logo: true,
    });

    expect(
      validateAndSanitizeMetadata('portal.branding_updated', 'owner', {
        studio_settings_id: '01930000-0000-7000-8000-000000000001',
        changed_fields: ['portal_brand_accent_hex'],
        has_accent_hex: true,
        magic_link_enabled_default: true,
        default_expiry_days: 90,
      }),
    ).toBeDefined();

    // Rejects PII keys in non-prod
    expect(() =>
      validateAndSanitizeMetadata('portal.branding_updated', 'owner', {
        studio_settings_id: '01930000-0000-7000-8000-000000000001',
        owner_email: 'owner@example.com',
      }),
    ).toThrow(AuditMetadataValidationError);
  });

  it('AC-2: all exported actions in src/server/portal/branding-actions.ts enforce requireOwner() and server-only', () => {
    const rootDir = path.resolve(process.cwd(), 'src');
    const result = scanServerActions({
      rootDir,
      allowlist: PUBLIC_AUTH_ACTIONS,
    });

    const normalizedFiles = result.discoveredFiles.map((f) => f.replace(/\\/g, '/'));
    expect(normalizedFiles).toContain('server/portal/branding-actions.ts');
    expect(result.violations).toEqual([]);
  });

  it('I1-CI01: server action module src/server/portal/branding-actions.ts never accepts storageDir or driver parameters', () => {
    const actionsSource = fs.readFileSync(
      path.resolve(process.cwd(), 'src/server/portal/branding-actions.ts'),
      'utf8',
    );
    expect(actionsSource).not.toContain('storageDir');
    expect(actionsSource).not.toContain('StorageDriver');
    expect(actionsSource).not.toContain('PortalBrandingActionOptions');
  });
});
