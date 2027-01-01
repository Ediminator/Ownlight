import { describe, expect, it, vi } from 'vitest';
import {
  PORTAL_CLIENT_MESSAGE_MAX_LENGTH,
  buildPortalAccessLocaleHref,
  buildPortalLocaleHref,
  buildPortalLogoUrl,
  buildPortalNextStepCues,
  buildPortalScopedCssVariables,
  buildPortalTabItems,
  countUnreadOwnerMessages,
  createMagicLinkConfirmController,
  createMagicLinkRequestController,
  createPortalMessagesViewController,
  createPortalShellController,
  filterActivePortalExtensions,
  formatPortalEventDateTime,
  formatPortalEventRange,
  formatShootLocationText,
  getAppointmentLocationTypeKey,
  mapClientPortalErrorCode,
  serializePortalWorkspaceData,
  validateClientMessageDraft,
  validateMagicLinkEmail,
  type PortalWorkspaceDto,
} from '@/components/portal/portal-shell-helpers';
import type { PortalWorkspaceData } from '@/server/portal/workspace';

const mockT = (key: string, values?: Record<string, string | number | Date>): string => {
  if (!values) return key;
  const suffix = Object.entries(values)
    .map(([k, v]) => `${k}=${String(v)}`)
    .join(',');
  return `${key}:${suffix}`;
};

function makeBaseWorkspaceDto(overrides?: Partial<PortalWorkspaceDto>): PortalWorkspaceDto {
  return {
    accessMode: 'token',
    portalLinkId: '01920000-0000-7000-8000-000000000101',
    locale: 'en',
    branding: {
      studioName: 'Lichtwerk Studio',
      hasLogo: true,
      logoSha256: 'a'.repeat(64),
      accentHex: '#1D4ED8',
      accentFgHex: '#FFFFFF',
      darkAccentHex: '#60A5FA',
      darkAccentFgHex: '#09090B',
      welcomeText: 'Welcome to your shoot portal!',
    },
    project: {
      id: '01920000-0000-7000-8000-000000000201',
      clientId: '01920000-0000-7000-8000-000000000301',
      clientDisplayName: 'Clara & Jonas',
      title: 'Summer Estate Wedding',
      projectTypeKey: 'wedding',
      stageKey: 'booked',
      stageName: 'Booked',
      stageCategory: 'active',
      currency: 'EUR',
      priceMinor: 350000,
      primaryShootStartsAt: '2027-06-15T14:00:00.000Z',
      primaryShootTimezone: 'Europe/Berlin',
    },
    keyDates: {
      shoots: [
        {
          id: '01920000-0000-7000-8000-000000000401',
          title: 'Main Ceremony Shoot',
          startsAt: '2027-06-15T14:00:00.000Z',
          endsAt: '2027-06-15T18:00:00.000Z',
          timezone: 'Europe/Berlin',
          locations: [
            {
              id: '01920000-0000-7000-8000-000000000501',
              shootId: '01920000-0000-7000-8000-000000000401',
              name: 'Orangerie',
              addressLine1: 'Schlossallee 12',
              addressLine2: null,
              postalCode: '80638',
              city: 'Munich',
              countryCode: 'DE',
            },
          ],
        },
      ],
      appointments: [
        {
          id: '01920000-0000-7000-8000-000000000601',
          title: 'Timeline Kickoff',
          startsAt: '2027-05-10T16:00:00.000Z',
          endsAt: '2027-05-10T16:45:00.000Z',
          timezone: 'America/New_York',
          locationType: 'video',
          locationDetails: null,
          meetUrl: 'https://meet.example.com/kickoff',
        },
      ],
    },
    proposals: [],
    contracts: [],
    questionnaires: [],
    messages: [],
    unreadOwnerMessagesCount: 0,
    extensions: [],
    ...overrides,
  };
}

describe('TASK-0113: Portal Shell Helpers Unit Tests', () => {
  it('AC-1: formats shoots & appointments key dates in their explicit IANA timezone (Europe/Berlin & America/New_York)', () => {
    // 2027-06-15T14:00:00Z is 16:00 CEST in Europe/Berlin (UTC+2) and 10:00 EDT in America/New_York (UTC-4)
    const berlinText = formatPortalEventDateTime('2027-06-15T14:00:00.000Z', 'de', 'Europe/Berlin');
    expect(berlinText).toContain('16:00');
    expect(berlinText).toContain('15.06.2027');

    const nyRange = formatPortalEventRange(
      '2027-06-15T14:00:00.000Z',
      '2027-06-15T16:30:00.000Z',
      'de',
      'America/New_York',
    );
    expect(nyRange.dateTimeText).toContain('10:00');
    expect(nyRange.dateTimeText).toContain('12:30');
    expect(nyRange.timeZoneLabel).toBe('America/New_York');

    // Invalid timezone falls back safely to UTC rather than throwing RangeError
    const fallbackRange = formatPortalEventRange(
      '2027-06-15T14:00:00.000Z',
      null,
      'en',
      'Invalid/Zone',
    );
    expect(fallbackRange.timeZoneLabel).toBe('UTC');
    expect(fallbackRange.dateTimeText).not.toBe('');

    const invalidDateRange = formatPortalEventRange('not-a-date', null, 'en', 'UTC');
    expect(invalidDateRange.dateTimeText).toBe('');

    const badEndDateRange = formatPortalEventRange(
      '2027-06-15T14:00:00.000Z',
      'bad-end-date',
      'en',
      'UTC',
    );
    expect(badEndDateRange.dateTimeText).not.toContain('–');

    const enRange = formatPortalEventRange(
      '2027-06-15T14:00:00.000Z',
      '2027-06-15T16:30:00.000Z',
      'en',
      'Europe/Berlin',
    );
    expect(enRange.dateTimeText).toContain('–');

    expect(
      formatShootLocationText({
        id: '1',
        shootId: '1',
        name: 'Orangerie',
        addressLine1: 'Schlossallee 12',
        addressLine2: null,
        postalCode: '80638',
        city: 'Munich',
        countryCode: 'DE',
      }),
    ).toBe('Orangerie, Schlossallee 12, 80638 Munich, DE');

    expect(getAppointmentLocationTypeKey('video')).toBe('overview.locationTypes.video');
    expect(getAppointmentLocationTypeKey('phone')).toBe('overview.locationTypes.phone');
    expect(getAppointmentLocationTypeKey('in_person')).toBe('overview.locationTypes.in_person');
    expect(getAppointmentLocationTypeKey('other')).toBe('overview.locationTypes.other');
  });

  it('AC-1: filters extension slots strictly to hasContent === true and builds tab list without empty Coming Soon tabs', () => {
    const filtered = filterActivePortalExtensions([
      { id: 'gallery', hasContent: false, badgeCount: 0, labelKey: 'tabs.gallery' },
      { id: 'invoices', hasContent: true, badgeCount: 2, labelKey: 'tabs.invoices' },
      { id: 'invoices', hasContent: true, badgeCount: 3, labelKey: 'tabs.invoices' },
    ]);
    expect(filtered).toEqual([
      { id: 'invoices', hasContent: true, badgeCount: 3, labelKey: 'tabs.invoices' },
    ]);

    const workspace = makeBaseWorkspaceDto({
      unreadOwnerMessagesCount: 2,
      extensions: [
        { id: 'gallery', hasContent: false, labelKey: 'tabs.gallery' },
        { id: 'invoices', hasContent: true, badgeCount: 1, labelKey: 'tabs.invoices' },
      ],
    });

    const tabs = buildPortalTabItems(workspace);
    expect(tabs.map((t) => t.id)).toEqual(['overview', 'messages', 'invoices']);
    expect(tabs.find((t) => t.id === 'messages')?.badgeCount).toBe(2);
    expect(tabs.find((t) => t.id === 'gallery')).toBeUndefined();

    const tabsWithDocs = buildPortalTabItems(workspace, { enableDocumentTabs: true });
    expect(tabsWithDocs.map((t) => t.id)).toEqual([
      'overview',
      'proposals',
      'contracts',
      'questionnaires',
      'messages',
      'invoices',
    ]);
  });

  it('AC-1: sanitizes accent CSS variables (blocks CSS injection and low-contrast hex) and logo URLs', () => {
    const validVars = buildPortalScopedCssVariables({ accentHex: '#1d4ed8' });
    expect(validVars['--portal-accent']).toBe('#1D4ED8');
    expect(validVars['--portal-accent-fg']).toBe('#FFFFFF');
    expect(validVars['--portal-light-text']).toBe('#1D4ED8');
    expect(validVars['--portal-dark-accent']).toMatch(/^#[0-9A-F]{6}$/);
    expect(validVars['--portal-dark-surface']).toMatch(/^#[0-9A-F]{6}$/);
    expect(validVars['--portal-dark-surface-fg']).toBe('#FFFFFF');

    // Light accent (#FACC15 -> foreground #09090B) uses darkened text token for light mode text readability
    const brightVars = buildPortalScopedCssVariables({ accentHex: '#FACC15' });
    expect(brightVars['--portal-accent']).toBe('#FACC15');
    expect(brightVars['--portal-accent-fg']).toBe('#09090B');
    expect(brightVars['--portal-light-text']).not.toBe('#FACC15');

    // Arbitrary CSS injection and mid-luminance low contrast return empty object
    expect(
      buildPortalScopedCssVariables({
        accentHex: '#fff; background: url(https://evil.example/a.svg)',
      }),
    ).toEqual({});
    expect(buildPortalScopedCssVariables({ accentHex: '#777777' })).toEqual({});
    expect(buildPortalScopedCssVariables({ accentHex: null })).toEqual({});

    expect(buildPortalLogoUrl(true, 'b'.repeat(64))).toBe(
      `/api/public/branding/logo?v=${'b'.repeat(64)}`,
    );
    expect(buildPortalLogoUrl(false, 'b'.repeat(64))).toBeNull();
    expect(buildPortalLogoUrl(true, 'not-a-sha256')).toBeNull();
  });

  it('AC-1 & AC-3: builds cookie-free locale links and serializes PortalWorkspaceData cleanly', () => {
    expect(buildPortalLocaleHref('de', 'token', 'abc_123')).toBe('/de/portal/abc_123');
    expect(buildPortalLocaleHref('en', 'session')).toBe('/en/portal/session');
    expect(buildPortalAccessLocaleHref('de')).toBe('/de/portal/access');
    expect(buildPortalAccessLocaleHref('en', 'mag_456')).toBe('/en/portal/access/mag_456');

    const rawServerData: PortalWorkspaceData = {
      accessMode: 'session',
      portalLinkId: '01920000-0000-7000-8000-000000000101',
      locale: 'de',
      branding: {
        studioName: 'Lichtwerk',
        hasLogo: false,
        logoSha256: null,
        accentHex: null,
        accentFgHex: null,
        darkAccentHex: null,
        darkAccentFgHex: null,
        welcomeText: 'Willkommen!',
      },
      project: {
        id: '01920000-0000-7000-8000-000000000201',
        clientId: '01920000-0000-7000-8000-000000000301',
        clientDisplayName: 'Clara',
        title: 'Hochzeit',
        projectTypeKey: 'wedding',
        stageKey: 'booked',
        stageName: 'Gebucht',
        stageCategory: 'active',
        currency: 'EUR',
        priceMinor: 200000,
        primaryShootStartsAt: new Date('2027-06-15T14:00:00Z'),
        primaryShootTimezone: 'Europe/Berlin',
      },
      keyDates: {
        shoots: [],
        appointments: [],
      },
      proposals: [],
      contracts: [],
      questionnaires: [],
      messages: [
        {
          id: 'm1',
          projectId: '01920000-0000-7000-8000-000000000201',
          clientId: '01920000-0000-7000-8000-000000000301',
          authorRole: 'owner',
          contactId: null,
          body: 'Hello!',
          readByOwnerAt: new Date('2027-05-01T10:00:00Z'),
          readByClientAt: null,
          createdAt: new Date('2027-05-01T10:00:00Z'),
        },
      ],
      unreadOwnerMessagesCount: 1,
      extensions: [{ id: 'gallery', hasContent: true, badgeCount: 4, labelKey: 'tabs.gallery' }],
    };

    const serialized = serializePortalWorkspaceData(rawServerData);
    expect(serialized.project.primaryShootStartsAt).toBe('2027-06-15T14:00:00.000Z');
    expect(serialized.messages[0]?.readByClientAt).toBeNull();
    expect(serialized.messages[0]?.createdAt).toBe('2027-05-01T10:00:00.000Z');
    expect(serialized.extensions).toHaveLength(1);
  });

  it('AC-1 & AC-2: computes next-step cues, unread owner messages, validation, and error mappings', () => {
    const futureDate = '2099-01-01T00:00:00.000Z';
    const workspace = makeBaseWorkspaceDto({
      unreadOwnerMessagesCount: 1,
      proposals: [
        {
          id: 'p1',
          title: 'Wedding Package',
          status: 'sent',
          totalMinor: 250000,
          currency: 'EUR',
          validUntil: futureDate,
        },
      ],
      contracts: [
        {
          id: 'c1',
          contractNumber: 'CTR-1',
          title: 'Wedding Contract',
          status: 'sent',
          validUntil: futureDate,
        },
      ],
      questionnaires: [
        {
          id: 'q1',
          title: 'Timeline Prep',
          status: 'in_progress',
          dueAt: futureDate,
        },
      ],
    });

    const cues = buildPortalNextStepCues(workspace, new Date('2027-01-01T00:00:00Z'));
    expect(cues.map((c) => c.kind)).toEqual(['proposal', 'contract', 'questionnaire', 'messages']);

    expect(
      countUnreadOwnerMessages([
        { authorRole: 'owner', readByClientAt: null },
        { authorRole: 'owner', readByClientAt: '2027-01-01T00:00:00Z' },
        { authorRole: 'client', readByClientAt: '2027-01-01T00:00:00Z' },
      ]),
    ).toBe(1);

    const emptyCheck = validateClientMessageDraft('   ', mockT);
    expect(emptyCheck.isEmpty).toBe(true);
    expect(emptyCheck.isTooLong).toBe(false);

    const tooLongCheck = validateClientMessageDraft(
      'a'.repeat(PORTAL_CLIENT_MESSAGE_MAX_LENGTH + 1),
      mockT,
      PORTAL_CLIENT_MESSAGE_MAX_LENGTH,
      'de',
    );
    expect(tooLongCheck.isTooLong).toBe(true);
    expect(tooLongCheck.error).toContain('4.000');

    const tooLongCheckEn = validateClientMessageDraft(
      'a'.repeat(PORTAL_CLIENT_MESSAGE_MAX_LENGTH + 1),
      mockT,
      PORTAL_CLIENT_MESSAGE_MAX_LENGTH,
      'en',
    );
    expect(tooLongCheckEn.error).toContain('4,000');

    expect(mapClientPortalErrorCode('RATE_LIMITED', mockT)).toBe('errors.RATE_LIMITED');
    expect(mapClientPortalErrorCode('SERVICE_UNAVAILABLE', mockT)).toBe(
      'errors.SERVICE_UNAVAILABLE',
    );
    expect(mapClientPortalErrorCode('VALIDATION_FAILED', mockT)).toBe('errors.VALIDATION_FAILED');
    expect(mapClientPortalErrorCode('BOT_DETECTED', mockT)).toBe('errors.BOT_DETECTED');
    expect(mapClientPortalErrorCode('PORTAL_EXPIRED', mockT)).toBe('errors.PORTAL_EXPIRED');
    expect(mapClientPortalErrorCode('PORTAL_UNAUTHORIZED', mockT)).toBe(
      'errors.PORTAL_UNAUTHORIZED',
    );
    expect(mapClientPortalErrorCode('TOKEN_CONSUMED', mockT)).toBe('errors.TOKEN_CONSUMED');
    expect(mapClientPortalErrorCode('EXPIRED', mockT)).toBe('errors.EXPIRED');
    expect(mapClientPortalErrorCode('REVOKED', mockT)).toBe('errors.REVOKED');
    expect(mapClientPortalErrorCode('INVALID_OR_EXPIRED', mockT)).toBe('errors.INVALID_OR_EXPIRED');
    expect(mapClientPortalErrorCode('UNKNOWN', mockT)).toBe('errors.GENERIC');

    expect(validateMagicLinkEmail('', mockT)).toBe('access.validation.emailRequired');
    expect(validateMagicLinkEmail('bad-email', mockT)).toBe('access.validation.emailInvalid');
    expect(validateMagicLinkEmail(`${'a'.repeat(250)}@example.com`, mockT)).toBe(
      'access.validation.emailInvalid',
    );
    expect(validateMagicLinkEmail('client@example.com', mockT)).toBeNull();
  });

  it('AC-2 & AC-3: pure controllers handle shell tabs/sign-out, messaging, and magic-link request/confirm', async () => {
    const setActiveTab = vi.fn();
    const setIsSigningOut = vi.fn();
    const setShellError = vi.fn();
    const routerPush = vi.fn();
    const routerRefresh = vi.fn();
    const signOutAction = vi.fn().mockResolvedValue({ success: true, data: { signedOut: true } });

    const shellCtrl = createPortalShellController({
      locale: 'en',
      tabs: [
        { id: 'overview', label: 'Overview' },
        { id: 'messages', label: 'Messages' },
      ],
      activeTab: 'overview',
      setActiveTab,
      setIsSigningOut,
      setShellError,
      signOutAction,
      router: { push: routerPush, refresh: routerRefresh },
      t: mockT,
    });

    shellCtrl.getTabClickHandler('messages')();
    expect(setActiveTab).toHaveBeenCalledWith('messages');

    shellCtrl.getTabKeyDownHandler(0)({
      key: 'ArrowRight',
      preventDefault: vi.fn(),
    } as unknown as React.KeyboardEvent);
    shellCtrl.handleTabKeyDown(
      { key: 'ArrowLeft', preventDefault: vi.fn() } as unknown as React.KeyboardEvent,
      0,
    );
    shellCtrl.handleTabKeyDown(
      { key: 'Home', preventDefault: vi.fn() } as unknown as React.KeyboardEvent,
      1,
    );
    shellCtrl.handleTabKeyDown(
      { key: 'End', preventDefault: vi.fn() } as unknown as React.KeyboardEvent,
      0,
    );
    shellCtrl.handleTabKeyDown(
      { key: 'Enter', preventDefault: vi.fn() } as unknown as React.KeyboardEvent,
      0,
    );
    expect(setActiveTab).toHaveBeenCalledWith('messages');

    shellCtrl.handleSignOutClick();
    await shellCtrl.handleSignOut();
    expect(signOutAction).toHaveBeenCalled();
    expect(routerPush).toHaveBeenCalledWith('/en/portal/access');

    // Sign-out error and throw paths
    const setShellError2 = vi.fn();
    const failShellCtrl = createPortalShellController({
      locale: 'de',
      tabs: [],
      activeTab: 'overview',
      setActiveTab,
      setIsSigningOut,
      setShellError: setShellError2,
      signOutAction: vi
        .fn()
        .mockResolvedValueOnce({ success: false, code: 'RATE_LIMITED', error: 'limit' })
        .mockRejectedValueOnce(new Error('network')),
      router: { push: routerPush, refresh: routerRefresh },
      t: mockT,
    });
    await failShellCtrl.handleSignOut();
    expect(setShellError2).toHaveBeenCalledWith('errors.RATE_LIMITED');
    await failShellCtrl.handleSignOut();
    expect(setShellError2).toHaveBeenCalledWith('errors.GENERIC');

    // Messages controller
    let msgState: { id: string; authorRole: 'owner' | 'client'; readByClientAt: string | null }[] =
      [{ id: 'm-unread', authorRole: 'owner', readByClientAt: null }];
    const setMessages = vi.fn((updater: unknown) => {
      if (typeof updater === 'function') {
        msgState = (updater as (prev: typeof msgState) => typeof msgState)(msgState);
      }
    });
    const setDraftBody = vi.fn();
    const setHoneypot = vi.fn();
    const setMsgError = vi.fn();
    const setMsgStatus = vi.fn();
    const setIsSending = vi.fn();
    const onUnreadChange = vi.fn();
    const sendAction = vi.fn().mockResolvedValue({
      success: true,
      data: {
        id: 'm-new',
        projectId: 'p1',
        clientId: 'c1',
        authorRole: 'client',
        contactId: null,
        body: 'Hello studio',
        readByOwnerAt: null,
        readByClientAt: new Date('2027-01-01T00:00:00Z'),
        createdAt: new Date('2027-01-01T00:00:00Z'),
      },
    });
    const markReadAction = vi.fn().mockResolvedValue({ success: true, data: { updatedCount: 1 } });

    const msgCtrl = createPortalMessagesViewController({
      accessMode: 'token',
      portalToken: 'tok-123',
      draftBody: 'Hello studio',
      honeypotValue: '',
      setMessages,
      setDraftBody,
      setHoneypotValue: setHoneypot,
      setErrorMessage: setMsgError,
      setStatusMessage: setMsgStatus,
      setIsSending,
      onUnreadCountChange: onUnreadChange,
      sendAction,
      markReadAction,
      router: { refresh: routerRefresh },
      t: mockT,
    });

    msgCtrl.handleDraftChange({
      target: { value: 'Updated draft' },
    } as React.ChangeEvent<HTMLTextAreaElement>);
    expect(setDraftBody).toHaveBeenCalledWith('Updated draft');
    msgCtrl.handleHoneypotChange({
      target: { value: 'spam' },
    } as React.ChangeEvent<HTMLInputElement>);
    expect(setHoneypot).toHaveBeenCalledWith('spam');

    msgCtrl.handleFormSubmit({
      preventDefault: vi.fn(),
    } as unknown as React.SyntheticEvent<HTMLFormElement>);
    await msgCtrl.submitMessage();
    expect(sendAction).toHaveBeenCalledWith({
      portalToken: 'tok-123',
      body: 'Hello studio',
      honeypot: '',
    });
    expect(setDraftBody).toHaveBeenCalledWith('');
    await msgCtrl.markOwnerMessagesRead();
    expect(markReadAction).toHaveBeenCalledWith({ portalToken: 'tok-123' });
    expect(onUnreadChange).toHaveBeenCalledWith(0);

    // Messages validation, rate-limit, and network error paths (session mode)
    const errMsgCtrl = createPortalMessagesViewController({
      accessMode: 'session',
      draftBody: '   ',
      honeypotValue: '',
      setMessages,
      setDraftBody,
      setHoneypotValue: setHoneypot,
      setErrorMessage: setMsgError,
      setStatusMessage: setMsgStatus,
      setIsSending,
      sendAction: vi
        .fn()
        .mockResolvedValueOnce({ success: false, code: 'RATE_LIMITED', error: '429' })
        .mockRejectedValueOnce(new Error('net')),
      markReadAction: vi.fn().mockRejectedValue(new Error('ignore')),
      router: { refresh: routerRefresh },
      t: mockT,
    });
    await errMsgCtrl.submitMessage();
    expect(setMsgError).toHaveBeenCalledWith('messages.validationEmpty');
    await errMsgCtrl.markOwnerMessagesRead();

    const longMsgCtrl = createPortalMessagesViewController({
      accessMode: 'session',
      draftBody: 'x'.repeat(4001),
      honeypotValue: '',
      setMessages,
      setDraftBody,
      setHoneypotValue: setHoneypot,
      setErrorMessage: setMsgError,
      setStatusMessage: setMsgStatus,
      setIsSending,
      sendAction,
      markReadAction,
      router: { refresh: routerRefresh },
      t: mockT,
    });
    await longMsgCtrl.submitMessage();

    const rateMsgCtrl = createPortalMessagesViewController({
      accessMode: 'session',
      draftBody: 'Valid message',
      honeypotValue: '',
      setMessages,
      setDraftBody,
      setHoneypotValue: setHoneypot,
      setErrorMessage: setMsgError,
      setStatusMessage: setMsgStatus,
      setIsSending,
      sendAction: vi
        .fn()
        .mockResolvedValueOnce({ success: false, code: 'RATE_LIMITED', error: '429' })
        .mockRejectedValueOnce(new Error('net')),
      markReadAction,
      router: { refresh: routerRefresh },
      t: mockT,
    });
    await rateMsgCtrl.submitMessage();
    expect(setMsgError).toHaveBeenCalledWith('errors.RATE_LIMITED');
    await rateMsgCtrl.submitMessage();
    expect(setMsgError).toHaveBeenCalledWith('errors.GENERIC');

    // Magic-link request & confirm controllers
    const setEmail = vi.fn();
    const setReqHoneypot = vi.fn();
    const setEmailError = vi.fn();
    const setSubmitted = vi.fn();
    const setReqError = vi.fn();
    const requestAction = vi
      .fn()
      .mockResolvedValueOnce({ success: true, data: { requested: true } })
      .mockResolvedValueOnce({ success: false, code: 'RATE_LIMITED', error: '429' })
      .mockRejectedValueOnce(new Error('net'));
    const reqCtrl = createMagicLinkRequestController({
      locale: 'de',
      email: 'client@example.org',
      honeypotValue: '',
      setEmail,
      setHoneypotValue: setReqHoneypot,
      setEmailError,
      setServerError: setReqError,
      setIsSubmitting: vi.fn(),
      setIsSubmitted: setSubmitted,
      requestAction,
      t: mockT,
    });
    reqCtrl.handleEmailChange({
      target: { value: 'a@b.de' },
    } as React.ChangeEvent<HTMLInputElement>);
    expect(setEmail).toHaveBeenCalledWith('a@b.de');
    reqCtrl.handleHoneypotChange({
      target: { value: '' },
    } as React.ChangeEvent<HTMLInputElement>);
    reqCtrl.handleResetClick();
    reqCtrl.handleFormSubmit({
      preventDefault: vi.fn(),
    } as unknown as React.SyntheticEvent<HTMLFormElement>);
    await reqCtrl.submitRequest();
    expect(setSubmitted).toHaveBeenCalledWith(true);
    await reqCtrl.submitRequest();
    expect(setReqError).toHaveBeenCalledWith('errors.RATE_LIMITED');
    await reqCtrl.submitRequest();
    expect(setReqError).toHaveBeenCalledWith('errors.GENERIC');

    const badEmailReqCtrl = createMagicLinkRequestController({
      locale: 'en',
      email: 'invalid',
      honeypotValue: '',
      setEmail,
      setHoneypotValue: setReqHoneypot,
      setEmailError,
      setServerError: setReqError,
      setIsSubmitting: vi.fn(),
      setIsSubmitted: setSubmitted,
      requestAction,
      t: mockT,
    });
    await badEmailReqCtrl.submitRequest();
    expect(setEmailError).toHaveBeenCalledWith('access.validation.emailInvalid');

    const setConfirmErr = vi.fn();
    const exchangeAction = vi
      .fn()
      .mockResolvedValueOnce({
        success: true,
        data: {
          sessionId: 's1',
          projectId: 'p1',
          clientId: 'c1',
          redirectTo: '/portal/session',
          locale: 'en',
        },
      })
      .mockResolvedValueOnce({ success: false, code: 'TOKEN_CONSUMED', error: 'used' })
      .mockRejectedValueOnce(new Error('net'));
    const confirmCtrl = createMagicLinkConfirmController({
      locale: 'de',
      token: 'magic-tok',
      setServerError: setConfirmErr,
      setIsSubmitting: vi.fn(),
      exchangeAction,
      router: { push: routerPush, refresh: routerRefresh },
      t: mockT,
    });
    confirmCtrl.handleFormSubmit({
      preventDefault: vi.fn(),
    } as unknown as React.SyntheticEvent<HTMLFormElement>);
    await confirmCtrl.confirmExchange();
    // I1-V01: preserves active confirmation page locale ('de') even when client preferredLocale is 'en'
    expect(routerPush).toHaveBeenCalledWith('/de/portal/session');
    await confirmCtrl.confirmExchange();
    expect(setConfirmErr).toHaveBeenCalledWith('errors.TOKEN_CONSUMED');
    await confirmCtrl.confirmExchange();
    expect(setConfirmErr).toHaveBeenCalledWith('errors.GENERIC');
  });
});
