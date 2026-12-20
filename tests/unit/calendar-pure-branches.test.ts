import { describe, it, expect, vi } from 'vitest';

vi.mock('server-only', () => ({}));

vi.mock('@/server/auth/guards', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/server/auth/guards')>();
  return {
    ...actual,
    requireAuth: vi.fn(),
  };
});

import { requireAuth, type AuthContext } from '@/server/auth/guards';
import * as CalendarModule from '@/server/calendar/index';
import { authorizeCalendarRead, authorizeCalendarWrite } from '@/server/calendar/policy';
import {
  formatIsoWithTimezone,
  formatTimeInTimezone,
  formatDateInTimezone,
  parseStudioLocalDateTime,
} from '@/server/calendar/availability';
import { CALENDAR_READ, CALENDAR_WRITE } from '@/server/auth/scopes';

describe('TASK-0088: Calendar Pure Unit Branch Coverage', () => {
  // ==========================================
  // Policy Tests
  // ==========================================
  describe('Calendar Policy authorization guards', () => {
    it('authorizeCalendarRead allows owner with wildcard scope', async () => {
      const mockAuth: AuthContext = {
        user: {
          id: 'u1',
          role: 'owner',
          name: 'Owner',
          email: 'owner@example.com',
          emailVerified: true,
          image: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
        authType: 'session',
        scopes: ['*'],
      };

      const res = await authorizeCalendarRead(mockAuth);
      expect(res.user.id).toBe('u1');
    });

    it('authorizeCalendarRead allows owner with calendar:read scope', async () => {
      const mockAuth: AuthContext = {
        user: {
          id: 'u1',
          role: 'owner',
          name: 'Owner',
          email: 'owner@example.com',
          emailVerified: true,
          image: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
        authType: 'apiKey',
        scopes: [CALENDAR_READ],
      };

      const res = await authorizeCalendarRead(mockAuth);
      expect(res.user.id).toBe('u1');
    });

    it('authorizeCalendarRead resolves via requireAuth when context is undefined', async () => {
      vi.mocked(requireAuth).mockResolvedValueOnce({
        user: {
          id: 'u-owner-req',
          role: 'owner',
          name: 'Req Owner',
          email: 'req@example.com',
          emailVerified: true,
          image: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
        authType: 'session',
        scopes: ['*'],
      });

      const res = await authorizeCalendarRead(undefined);
      expect(res.user.id).toBe('u-owner-req');
    });

    it('authorizeCalendarRead denies non-owner', async () => {
      const mockAuth: AuthContext = {
        user: {
          id: 'u2',
          role: 'client',
          name: 'Client',
          email: 'client@example.com',
          emailVerified: true,
          image: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
        authType: 'session',
        scopes: ['*'],
      };

      await expect(authorizeCalendarRead(mockAuth)).rejects.toThrow(/Owner role required/);
    });

    it('authorizeCalendarRead denies owner without calendar:read scope', async () => {
      const mockAuth: AuthContext = {
        user: {
          id: 'u1',
          role: 'owner',
          name: 'Owner',
          email: 'owner@example.com',
          emailVerified: true,
          image: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
        authType: 'apiKey',
        scopes: ['clients:read'],
      };

      await expect(authorizeCalendarRead(mockAuth)).rejects.toThrow(/Insufficient permissions/);
    });

    it('authorizeCalendarWrite allows owner with wildcard scope', async () => {
      const mockAuth: AuthContext = {
        user: {
          id: 'u1',
          role: 'owner',
          name: 'Owner',
          email: 'owner@example.com',
          emailVerified: true,
          image: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
        authType: 'session',
        scopes: ['*'],
      };

      const res = await authorizeCalendarWrite('update', null, mockAuth);
      expect(res.user.id).toBe('u1');
    });

    it('authorizeCalendarWrite allows owner with calendar:write scope', async () => {
      const mockAuth: AuthContext = {
        user: {
          id: 'u1',
          role: 'owner',
          name: 'Owner',
          email: 'owner@example.com',
          emailVerified: true,
          image: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
        authType: 'apiKey',
        scopes: [CALENDAR_WRITE],
      };

      const res = await authorizeCalendarWrite('update', null, mockAuth);
      expect(res.user.id).toBe('u1');
    });

    it('authorizeCalendarWrite resolves via requireAuth when context is undefined', async () => {
      vi.mocked(requireAuth).mockResolvedValueOnce({
        user: {
          id: 'u-owner-write-req',
          role: 'owner',
          name: 'Req Owner',
          email: 'req@example.com',
          emailVerified: true,
          image: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
        authType: 'session',
        scopes: ['*'],
      });

      const res = await authorizeCalendarWrite('create', null, undefined);
      expect(res.user.id).toBe('u-owner-write-req');
    });

    it('authorizeCalendarWrite denies non-owner', async () => {
      const mockAuth: AuthContext = {
        user: {
          id: 'u2',
          role: 'client',
          name: 'Client',
          email: 'client@example.com',
          emailVerified: true,
          image: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
        authType: 'session',
        scopes: ['*'],
      };

      await expect(authorizeCalendarWrite('create', null, mockAuth)).rejects.toThrow(
        /Owner role required/,
      );
    });

    it('authorizeCalendarWrite denies owner without calendar:write scope', async () => {
      const mockAuth: AuthContext = {
        user: {
          id: 'u1',
          role: 'owner',
          name: 'Owner',
          email: 'owner@example.com',
          emailVerified: true,
          image: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
        authType: 'apiKey',
        scopes: [CALENDAR_READ],
      };

      await expect(authorizeCalendarWrite('create', null, mockAuth)).rejects.toThrow(
        /Insufficient permissions/,
      );
    });
  });

  // ==========================================
  // Pure Date & Timezone Utilities
  // ==========================================
  describe('Calendar Date & Timezone pure utilities', () => {
    it('directly tests date and time formatting utilities', () => {
      const d = new Date('2026-10-26T08:00:00.000Z');
      expect(formatTimeInTimezone(d, 'Europe/Berlin')).toBe('09:00');
      expect(formatDateInTimezone(d, 'Europe/Berlin')).toBe('2026-10-26');
      expect(formatIsoWithTimezone(d, 'Europe/Berlin')).toBe('2026-10-26T09:00:00+01:00');
      expect(formatIsoWithTimezone(d, 'America/New_York')).toBe('2026-10-26T04:00:00-04:00');

      const parsed = parseStudioLocalDateTime('2026-10-26', '09:00', 'Europe/Berlin');
      expect(parsed.toISOString()).toBe('2026-10-26T08:00:00.000Z');
    });

    it('covers defensive fallback branches in formatIsoWithTimezone and formatTimeInTimezone', () => {
      const d = new Date('2026-10-26T08:00:00.000Z');

      // 1. hour === '24' normalization
      const spyHour24 = vi
        .spyOn(Intl.DateTimeFormat.prototype, 'formatToParts')
        .mockReturnValueOnce([
          { type: 'year', value: '2026' },
          { type: 'month', value: '10' },
          { type: 'day', value: '26' },
          { type: 'hour', value: '24' },
          { type: 'minute', value: '00' },
          { type: 'second', value: '00' },
        ]);
      const res24 = formatIsoWithTimezone(d, 'UTC');
      expect(res24).toContain('T00:00:00');
      spyHour24.mockRestore();

      // 2. empty parts fallback for formatIsoWithTimezone
      const spyEmptyIso = vi
        .spyOn(Intl.DateTimeFormat.prototype, 'formatToParts')
        .mockReturnValueOnce([]);
      const resEmpty = formatIsoWithTimezone(d, 'UTC');
      expect(resEmpty).toContain('1970-01-01');
      spyEmptyIso.mockRestore();

      // 3. empty parts fallback for formatTimeInTimezone
      const spyEmptyTime = vi
        .spyOn(Intl.DateTimeFormat.prototype, 'formatToParts')
        .mockReturnValueOnce([]);
      const resTime = formatTimeInTimezone(d, 'UTC');
      expect(resTime).toBe('00:00');
      spyEmptyTime.mockRestore();
    });

    it('handles DST transition hour in parseStudioLocalDateTime', () => {
      // Europe/Berlin switches to DST on 2026-03-29 at 02:00 -> jumps to 03:00
      const parsed = parseStudioLocalDateTime('2026-03-29', '02:30', 'Europe/Berlin');
      expect(parsed).toBeInstanceOf(Date);
    });
  });

  // ==========================================
  // Calendar Barrel Exports
  // ==========================================
  describe('Calendar Barrel exports', () => {
    it('exports all expected functions and types from barrel', () => {
      expect(CalendarModule.calculateAvailableSlots).toBeDefined();
      expect(CalendarModule.createAppointment).toBeDefined();
      expect(CalendarModule.updateAppointment).toBeDefined();
      expect(CalendarModule.cancelAppointment).toBeDefined();
      expect(CalendarModule.getAppointmentById).toBeDefined();
      expect(CalendarModule.getAppointmentsInRange).toBeDefined();
      expect(CalendarModule.createBlockedTime).toBeDefined();
      expect(CalendarModule.updateBlockedTime).toBeDefined();
      expect(CalendarModule.deleteBlockedTime).toBeDefined();
      expect(CalendarModule.getBlockedTimeById).toBeDefined();
      expect(CalendarModule.getBlockedTimeInRange).toBeDefined();
      expect(CalendarModule.createBookingType).toBeDefined();
      expect(CalendarModule.updateBookingType).toBeDefined();
      expect(CalendarModule.deleteBookingType).toBeDefined();
      expect(CalendarModule.getBookingTypeById).toBeDefined();
      expect(CalendarModule.getBookingTypeBySlug).toBeDefined();
      expect(CalendarModule.getBookingTypes).toBeDefined();
      expect(CalendarModule.getAvailabilitySchedules).toBeDefined();
      expect(CalendarModule.updateAvailabilitySchedules).toBeDefined();
      expect(CalendarModule.getAvailabilityOverrides).toBeDefined();
      expect(CalendarModule.createAvailabilityOverride).toBeDefined();
      expect(CalendarModule.deleteAvailabilityOverride).toBeDefined();
      expect(CalendarModule.authorizeCalendarRead).toBeDefined();
      expect(CalendarModule.authorizeCalendarWrite).toBeDefined();
    });
  });
});
