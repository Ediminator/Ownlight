import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ClientWithRelations } from '@/server/clients/repo';

let mockCreatedParam: string | null = null;
let mockStateIndex = 0;
const mockSetStateFns: ReturnType<typeof vi.fn>[] = [];
const mockStateOverrides = new Map<number, unknown>();
const mockFocusSpies: ReturnType<typeof vi.fn>[] = [];

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  return {
    ...actual,
    useState: <T,>(initial: T | (() => T)): [T, (val: T) => void] => {
      const idx = mockStateIndex++;
      const setter = vi.fn();
      mockSetStateFns.push(setter);
      if (mockStateOverrides.has(idx)) {
        return [mockStateOverrides.get(idx) as T, setter];
      }
      const resolved = typeof initial === 'function' ? (initial as () => T)() : initial;
      return [resolved, setter];
    },
    useRef: <T,>(initial: T) => {
      if (initial === null) {
        const focus = vi.fn();
        mockFocusSpies.push(focus);
        return { current: { focus } as unknown as T };
      }
      return { current: initial };
    },
    useEffect: (fn: () => unknown) => {
      fn();
    },
  };
});

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
  }),
  usePathname: () => '/en/clients/018f0000-0000-7000-8000-000000000042',
  useSearchParams: () =>
    mockCreatedParam ? new URLSearchParams(`created=${mockCreatedParam}`) : new URLSearchParams(),
}));

vi.mock('server-only', () => ({}));

vi.mock('@/server/clients/actions', () => ({
  createClientAction: vi.fn(),
  updateClientAction: vi.fn(),
  addContactAction: vi.fn(),
  updateContactAction: vi.fn(),
  removeContactAction: vi.fn(),
  upsertAddressAction: vi.fn(),
  removeAddressAction: vi.fn(),
  getClientAction: vi.fn(),
  listClientsAction: vi.fn(),
  setClientTagsAction: vi.fn(),
}));

vi.mock('@/server/timeline/actions', () => ({
  addNoteAction: vi.fn(),
  updateNoteAction: vi.fn(),
  deleteNoteAction: vi.fn(),
  listTimelineAction: vi
    .fn()
    .mockResolvedValue({ success: true, data: { items: [], nextCursor: null } }),
}));

vi.mock('@/server/consents/actions', () => ({
  listConsentsAction: vi.fn().mockResolvedValue({
    success: true,
    data: { clientId: 'client-1', contacts: [] },
  }),
  recordConsentAction: vi.fn(),
}));

vi.mock('next-intl', () => ({
  useTranslations: (namespace: string) => (key: string) => {
    if (namespace === 'clients.form' && key === 'createdSuccess') {
      return 'Client created successfully.';
    }
    return `${namespace}.${key}`;
  },
}));

import { ClientProfile } from '@/components/clients/client-profile';
import { ConsentSection } from '@/components/clients/consent-section';

function createSampleClient(): ClientWithRelations {
  const now = new Date('2026-10-10T10:00:00.000Z');
  return {
    client: {
      id: '018f0000-0000-7000-8000-000000000042',
      kind: 'person',
      displayName: 'Consent Focus Studio',
      preferredLocale: 'en',
      googleContactsSyncEnabled: false,
      lastActivityAt: now,
      createdAt: now,
      updatedAt: now,
    },
    contacts: [
      {
        id: 'contact-1',
        clientId: '018f0000-0000-7000-8000-000000000042',
        givenName: 'Alice',
        familyName: 'Example',
        email: 'alice@example.com',
        emailNormalized: 'alice@example.com',
        phone: null,
        isPrimary: true,
        createdAt: now,
        updatedAt: now,
      },
    ],
    addresses: [],
    tags: [],
  };
}

function findNodeByType(node: unknown, targetType: unknown): ReactElement | null {
  if (!node || typeof node !== 'object') return null;
  if (Array.isArray(node)) {
    for (const item of node) {
      const found = findNodeByType(item, targetType);
      if (found) return found;
    }
    return null;
  }
  const el = node as ReactElement<{ children?: unknown }>;
  if (el.type === targetType) return el;
  if (el.props.children) {
    return findNodeByType(el.props.children, targetType);
  }
  return null;
}

describe('ClientProfile consent live announcement focus behavior (AC-7)', () => {
  beforeEach(() => {
    mockCreatedParam = null;
    mockStateIndex = 0;
    mockSetStateFns.length = 0;
    mockStateOverrides.clear();
    mockFocusSpies.length = 0;
  });

  it('AC-7 & I1-V02: onConsentRecorded announces statusMessage without stealing focus to statusRef or relying on positional hook indices', () => {
    vi.useFakeTimers();
    try {
      const clientData = createSampleClient();
      const tree = ClientProfile({
        clientData,
        locale: 'en',
        studioTimezone: 'UTC',
      });

      expect(mockFocusSpies.length).toBeGreaterThan(0);
      for (const spy of mockFocusSpies) {
        expect(spy).not.toHaveBeenCalled();
      }

      const consentSection = findNodeByType(tree, ConsentSection);
      expect(consentSection).not.toBeNull();
      const props = consentSection?.props as { onConsentRecorded?: (msg: string) => void };
      props.onConsentRecorded?.('Consent recorded.');

      vi.runAllTimers();

      // Identify statusMessage setter dynamically without hardcoding hook index
      const statusSetterIdx = mockSetStateFns.findIndex((fn) =>
        fn.mock.calls.some((call) => call[0] === 'Consent recorded.'),
      );
      expect(statusSetterIdx).toBeGreaterThanOrEqual(0);
      for (const spy of mockFocusSpies) {
        expect(spy).not.toHaveBeenCalled();
      }

      // Simulate re-render with statusMessage set after consent recording
      mockStateIndex = 0;
      mockSetStateFns.length = 0;
      mockFocusSpies.length = 0;
      mockStateOverrides.set(statusSetterIdx, 'Consent recorded.');

      ClientProfile({
        clientData,
        locale: 'en',
        studioTimezone: 'UTC',
      });

      for (const spy of mockFocusSpies) {
        expect(spy).not.toHaveBeenCalled();
      }

      mockStateIndex = 0;
      const html = renderToStaticMarkup(
        <ClientProfile clientData={clientData} locale="en" studioTimezone="UTC" />,
      );
      expect(html).toContain('role="status"');
      expect(html).toContain('Consent recorded.');
    } finally {
      vi.useRealTimers();
    }
  });

  it('AC-7: initial mount with created=1 preserves statusRef focus and role="status" announcement', () => {
    mockCreatedParam = '1';
    const clientData = createSampleClient();

    ClientProfile({
      clientData,
      locale: 'en',
      studioTimezone: 'UTC',
    });

    expect(mockFocusSpies.some((spy) => spy.mock.calls.length === 1)).toBe(true);

    mockStateIndex = 0;
    const html = renderToStaticMarkup(
      <ClientProfile clientData={clientData} locale="en" studioTimezone="UTC" />,
    );
    expect(html).toContain('role="status"');
    expect(html).toContain('Client created successfully.');
  });
});
