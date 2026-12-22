import { describe, it, expect } from 'vitest';
import {
  formatShootDateInTimezone,
  resolveLocalDateTimeToUtc,
  resolveShootLocalTimeToUtc,
  addCalendarDaysToIsoDate,
  computeShootOffsetSendTimeUtc,
} from '@/lib/datetime/timezone';

describe('TASK-0099: Shared DST-aware timezone and calendar-day shoot offset helpers (AC-1)', () => {
  it('AC-1: addCalendarDaysToIsoDate uses pure Gregorian calendar math across month/year/leap boundaries', () => {
    expect(addCalendarDaysToIsoDate('2027-03-29', -3)).toBe('2027-03-26');
    expect(addCalendarDaysToIsoDate('2027-03-29', 3)).toBe('2027-04-01');
    expect(addCalendarDaysToIsoDate('2027-03-01', -1)).toBe('2027-02-28');
    expect(addCalendarDaysToIsoDate('2024-03-01', -1)).toBe('2024-02-29'); // leap year
    expect(addCalendarDaysToIsoDate('2026-12-31', 1)).toBe('2027-01-01');
    expect(addCalendarDaysToIsoDate('2027-01-01', -1)).toBe('2026-12-31');

    expect(() => addCalendarDaysToIsoDate('2026-02-29', 1)).toThrow();
    expect(() => addCalendarDaysToIsoDate('2026-13-01', 1)).toThrow();
    expect(() => addCalendarDaysToIsoDate('not-a-date', 1)).toThrow();
    expect(() => addCalendarDaysToIsoDate('2027-03-29', 1.5)).toThrow();
  });

  it('AC-1: computes exact local 09:00 UTC across Europe/Berlin spring-forward DST boundary', () => {
    // 2027-03-28 02:00 CET -> 03:00 CEST in Europe/Berlin.
    // Shoot on 2027-03-29 14:00 CEST = 2027-03-29T12:00:00.000Z
    const shootStartsAt = new Date('2027-03-29T12:00:00.000Z');
    expect(formatShootDateInTimezone(shootStartsAt, 'Europe/Berlin')).toBe('2027-03-29');

    // days_before_shoot offsetDays: 3 -> 2027-03-26 09:00 CET (before DST switch) -> 08:00:00Z
    const beforeSwitch = computeShootOffsetSendTimeUtc(shootStartsAt, -3, '09:00', 'Europe/Berlin');
    expect(beforeSwitch.toISOString()).toBe('2027-03-26T08:00:00.000Z');

    // days_after_shoot offsetDays: 3 -> 2027-04-01 09:00 CEST (after DST switch) -> 07:00:00Z
    const afterSwitch = computeShootOffsetSendTimeUtc(shootStartsAt, 3, '09:00', 'Europe/Berlin');
    expect(afterSwitch.toISOString()).toBe('2027-04-01T07:00:00.000Z');

    // 1 day before (2027-03-28, DST switch day itself, at 09:00 CEST -> 07:00:00Z)
    const onDstDayMorning = computeShootOffsetSendTimeUtc(
      shootStartsAt,
      -1,
      '09:00',
      'Europe/Berlin',
    );
    expect(onDstDayMorning.toISOString()).toBe('2027-03-28T07:00:00.000Z');
  });

  it('AC-1: computes exact local wall-clock UTC across Europe/Berlin autumn fall-back DST boundary', () => {
    // 2027-10-31 03:00 CEST -> 02:00 CET in Europe/Berlin.
    // Shoot on 2027-11-01 10:00 CET = 2027-11-01T09:00:00.000Z
    const shootStartsAt = new Date('2027-11-01T09:00:00.000Z');

    // 2 days before: 2027-10-30 09:00 CEST (UTC+2) -> 07:00:00Z
    const beforeFallback = computeShootOffsetSendTimeUtc(
      shootStartsAt,
      -2,
      '09:00',
      'Europe/Berlin',
    );
    expect(beforeFallback.toISOString()).toBe('2027-10-30T07:00:00.000Z');

    // 2 days after: 2027-11-03 09:00 CET (UTC+1) -> 08:00:00Z
    const afterFallback = computeShootOffsetSendTimeUtc(shootStartsAt, 2, '09:00', 'Europe/Berlin');
    expect(afterFallback.toISOString()).toBe('2027-11-03T08:00:00.000Z');
  });

  it('AC-1: computes exact local wall-clock UTC across America/New_York DST transitions and late-evening UTC rollover', () => {
    // 2027-03-14 02:00 EST -> 03:00 EDT in America/New_York.
    // Shoot on 2027-03-15 21:00 EDT = 2027-03-16T01:00:00.000Z (UTC date is already Mar 16!)
    const nyShoot = new Date('2027-03-16T01:00:00.000Z');
    expect(formatShootDateInTimezone(nyShoot, 'America/New_York')).toBe('2027-03-15');

    // 2 days before: 2027-03-13 09:00 EST (UTC-5) -> 14:00:00Z
    const beforeNyDst = computeShootOffsetSendTimeUtc(nyShoot, -2, '09:00', 'America/New_York');
    expect(beforeNyDst.toISOString()).toBe('2027-03-13T14:00:00.000Z');

    // 2 days after: 2027-03-17 09:00 EDT (UTC-4) -> 13:00:00Z
    const afterNyDst = computeShootOffsetSendTimeUtc(nyShoot, 2, '09:00', 'America/New_York');
    expect(afterNyDst.toISOString()).toBe('2027-03-17T13:00:00.000Z');

    // Direct resolveLocalDateTimeToUtc & resolveShootLocalTimeToUtc parity
    expect(resolveLocalDateTimeToUtc('2027-03-15', '15:30', 'America/New_York').toISOString()).toBe(
      '2027-03-15T19:30:00.000Z',
    );
    expect(resolveShootLocalTimeToUtc(nyShoot, '15:30', 'America/New_York').toISOString()).toBe(
      '2027-03-15T19:30:00.000Z',
    );
    expect(() => resolveLocalDateTimeToUtc('2027-03-15', '25:00', 'America/New_York')).toThrow();
  });
});
