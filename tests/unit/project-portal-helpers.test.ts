import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  PORTAL_MESSAGE_MAX_LENGTH,
  classifyPortalLinkStatus,
  getPortalStatusBadgeClasses,
  toProjectDetailPortalLink,
  resolvePortalFullUrl,
  copyPortalLinkToClipboard,
  formatPortalDateTime,
  formatPortalDate,
  validatePortalMessageDraft,
  getPortalErrorMessage,
  countUnreadClientMessages,
  deriveExpiryPreset,
  computeExpiryDateFromPreset,
  createConfirmDialogController,
  emptyOriginSubscribe,
  getClientOrigin,
  getServerOrigin,
} from '@/components/projects/portal-tab-helpers';
import type { PortalLinkOwnerView } from '@/server/portal/service';

describe('TASK-0112: Project Portal Tab Pure Helpers', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('AC-1: classifyPortalLinkStatus distinguishes not_created, active, revoked, disabled, and expired', () => {
    const now = new Date('2027-06-01T12:00:00Z');

    expect(classifyPortalLinkStatus(null, now)).toBe('not_created');
    expect(classifyPortalLinkStatus(undefined, now)).toBe('not_created');

    expect(
      classifyPortalLinkStatus(
        { isEnabled: true, revokedAt: null, expiresAt: new Date('2027-07-01T00:00:00Z') },
        now,
      ),
    ).toBe('active');

    expect(
      classifyPortalLinkStatus({ isEnabled: true, revokedAt: null, expiresAt: null }, now),
    ).toBe('active');

    expect(
      classifyPortalLinkStatus(
        { isEnabled: false, revokedAt: new Date('2027-05-01T00:00:00Z'), expiresAt: null },
        now,
      ),
    ).toBe('revoked');

    expect(
      classifyPortalLinkStatus({ isEnabled: false, revokedAt: null, expiresAt: null }, now),
    ).toBe('disabled');

    expect(
      classifyPortalLinkStatus(
        { isEnabled: true, revokedAt: null, expiresAt: new Date('2027-06-01T12:00:00Z') },
        now,
      ),
    ).toBe('expired');
  });

  it('AC-1: getPortalStatusBadgeClasses returns distinct contrast-safe classes for all 5 statuses', () => {
    const statuses = ['active', 'expired', 'revoked', 'disabled', 'not_created'] as const;
    const classes = statuses.map((s) => getPortalStatusBadgeClasses(s));
    for (const cls of classes) {
      expect(cls.length).toBeGreaterThan(10);
    }
    expect(new Set(classes).size).toBe(5);
  });

  it('AC-1, AC-2: toProjectDetailPortalLink clears portalUrl unless link is active', () => {
    const now = new Date('2027-06-01T12:00:00Z');
    const base: PortalLinkOwnerView = {
      id: 'link-1',
      projectId: 'proj-1',
      clientId: 'client-1',
      isEnabled: true,
      magicLinkEnabled: true,
      expiresAt: new Date('2027-07-01T00:00:00Z'),
      revokedAt: null,
      lastAccessedAt: null,
      lastInvitedAt: null,
      rawToken: 'secret-tok',
      portalUrl: '/portal/secret-tok',
      createdAt: new Date('2027-05-01T00:00:00Z'),
      updatedAt: new Date('2027-05-01T00:00:00Z'),
    };

    const active = toProjectDetailPortalLink(base, now);
    expect(active.status).toBe('active');
    expect(active.portalUrl).toBe('/portal/secret-tok');
    expect('rawToken' in active).toBe(false);

    const revoked = toProjectDetailPortalLink(
      { ...base, isEnabled: false, revokedAt: new Date('2027-05-15T00:00:00Z') },
      now,
    );
    expect(revoked.status).toBe('revoked');
    expect(revoked.portalUrl).toBeNull();

    const expired = toProjectDetailPortalLink(
      { ...base, expiresAt: new Date('2027-05-15T00:00:00Z') },
      now,
    );
    expect(expired.status).toBe('expired');
    expect(expired.portalUrl).toBeNull();
  });

  it('AC-2: resolvePortalFullUrl and copyPortalLinkToClipboard handle origins and clipboard states', async () => {
    expect(resolvePortalFullUrl(null, 'https://studio.example.org')).toBeNull();
    expect(resolvePortalFullUrl('/portal/abc', 'https://studio.example.org/')).toBe(
      'https://studio.example.org/portal/abc',
    );
    expect(resolvePortalFullUrl('/portal/abc', '')).toBe('/portal/abc');
    expect(resolvePortalFullUrl('https://custom.example.org/portal/abc', 'https://a.test')).toBe(
      'https://custom.example.org/portal/abc',
    );

    expect(await copyPortalLinkToClipboard('https://studio.example.org/portal/abc')).toBe(false);

    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('window', {});
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    expect(await copyPortalLinkToClipboard('https://studio.example.org/portal/abc')).toBe(true);
    expect(writeText).toHaveBeenCalledWith('https://studio.example.org/portal/abc');

    writeText.mockRejectedValueOnce(new Error('denied'));
    expect(await copyPortalLinkToClipboard('https://studio.example.org/portal/abc')).toBe(false);
  });

  it('AC-1, AC-3: validates message draft character limits (0..4000) and localizes error codes', () => {
    const t = (key: string, values?: Record<string, unknown>) =>
      `${key}${values ? `:${JSON.stringify(values)}` : ''}`;

    const empty = validatePortalMessageDraft('   ', t);
    expect(empty.isEmpty).toBe(true);
    expect(empty.isTooLong).toBe(false);
    expect(empty.error).toBeNull();

    const exact = validatePortalMessageDraft('a'.repeat(PORTAL_MESSAGE_MAX_LENGTH), t);
    expect(exact.rawLength).toBe(4000);
    expect(exact.isEmpty).toBe(false);
    expect(exact.isTooLong).toBe(false);
    expect(exact.error).toBeNull();

    const over = validatePortalMessageDraft('a'.repeat(PORTAL_MESSAGE_MAX_LENGTH + 1), t);
    expect(over.rawLength).toBe(4001);
    expect(over.isTooLong).toBe(true);
    expect(over.error).toContain('messages.validationTooLong');

    expect(getPortalErrorMessage('RATE_LIMITED', 'fallback', t)).toBe('errors.RATE_LIMITED');
    expect(getPortalErrorMessage('VALIDATION_FAILED', 'fallback', t)).toBe(
      'errors.VALIDATION_FAILED',
    );
    expect(getPortalErrorMessage('INVALID_STATUS', 'fallback', t)).toBe('errors.INVALID_STATUS');
    expect(getPortalErrorMessage('NOT_FOUND', 'fallback', t)).toBe('errors.NOT_FOUND');
    expect(getPortalErrorMessage('FORBIDDEN', 'fallback', t)).toBe('errors.FORBIDDEN');
    expect(getPortalErrorMessage('UNAUTHENTICATED', 'fallback', t)).toBe('errors.UNAUTHENTICATED');
    expect(getPortalErrorMessage('UNKNOWN', 'Custom fallback', t)).toBe('Custom fallback');
    expect(getPortalErrorMessage(undefined, undefined, t)).toBe('errors.GENERIC');
  });

  it('AC-1, AC-2, AC-3: formats dates, counts unread client messages, derives expiry presets, and manages dialog controller', () => {
    expect(formatPortalDateTime(null, 'en', 'Europe/Berlin')).toBe('');
    expect(formatPortalDateTime('invalid', 'en', 'Europe/Berlin')).toBe('');
    expect(formatPortalDateTime('2027-06-19T12:30:00Z', 'en', 'Europe/Berlin')).toContain('2027');

    expect(formatPortalDate(null, 'de')).toBe('');
    expect(formatPortalDate('invalid', 'de')).toBe('');
    expect(formatPortalDate('2027-06-19T00:00:00Z', 'de')).toContain('2027');

    expect(
      countUnreadClientMessages([
        { authorRole: 'client', readByOwnerAt: null },
        { authorRole: 'client', readByOwnerAt: new Date() },
        { authorRole: 'owner', readByOwnerAt: null },
      ]),
    ).toBe(1);

    const now = new Date('2027-06-01T12:00:00Z');
    expect(deriveExpiryPreset(null, now)).toEqual({ preset: 'none', dateInputValue: '' });
    expect(deriveExpiryPreset(new Date('2027-07-01T12:00:00Z'), now)).toEqual({
      preset: '30',
      dateInputValue: '2027-07-01',
    });
    expect(deriveExpiryPreset(new Date('2027-06-15T12:00:00Z'), now)).toEqual({
      preset: 'custom',
      dateInputValue: '2027-06-15',
    });

    expect(computeExpiryDateFromPreset('none', '', now)).toBeNull();
    expect(computeExpiryDateFromPreset('7', '', now)?.toISOString()).toBe(
      '2027-06-08T12:00:00.000Z',
    );
    expect(computeExpiryDateFromPreset('custom', '2027-09-15', now)?.toISOString()).toBe(
      '2027-09-15T23:59:59.000Z',
    );
    expect(computeExpiryDateFromPreset('custom', 'invalid', now)).toBeUndefined();

    const setOpen = vi.fn();
    const onConfirm = vi.fn();
    const ctrl = createConfirmDialogController(setOpen, onConfirm);
    ctrl.handleOpenChange(false);
    expect(setOpen).toHaveBeenCalledWith(false);
    ctrl.handleOpenChange(true);
    expect(setOpen).toHaveBeenCalledTimes(1);
    ctrl.handleCancelClick();
    expect(setOpen).toHaveBeenCalledTimes(2);
    ctrl.handleConfirmClick();
    expect(onConfirm).toHaveBeenCalledTimes(1);

    expect(getServerOrigin()).toBe('');
    expect(getClientOrigin()).toBe('');
    vi.stubGlobal('window', { location: { origin: 'https://studio.example.org' } });
    expect(getClientOrigin()).toBe('https://studio.example.org');
    const unsub = emptyOriginSubscribe();
    expect(typeof unsub).toBe('function');
    unsub();
  });
});
