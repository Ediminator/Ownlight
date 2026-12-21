/**
 * Pure isomorphic DST-aware timezone and Gregorian calendar-day helpers
 * shared across E7 questionnaire timeline sync and E8 workflow automations.
 * Zero `server-only` or `next/*` imports.
 */

export const TIME_24H_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;
const ISO_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

function normalizeHour(hourStr: string): string {
  const h = Number(hourStr);
  if (h === 24) return '00';
  return String(h).padStart(2, '0');
}

function parseValidatedIsoDate(isoDate: string): { year: number; month: number; day: number } {
  const match = ISO_DATE_PATTERN.exec(isoDate);
  if (!match) {
    throw new Error(`Invalid ISO calendar date (expected YYYY-MM-DD): "${isoDate}"`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);

  const check = new Date(Date.UTC(year, month - 1, day));
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() + 1 !== month ||
    check.getUTCDate() !== day
  ) {
    throw new Error(`Non-existent Gregorian calendar date: "${isoDate}"`);
  }

  return { year, month, day };
}

/**
 * Formats a UTC Date as a local calendar date (`YYYY-MM-DD`) in the target IANA timezone.
 */
export function formatShootDateInTimezone(date: Date, timeZone: string): string {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  const parts = formatter.formatToParts(date);
  let year = '';
  let month = '';
  let day = '';
  for (const part of parts) {
    if (part.type === 'year') year = part.value;
    else if (part.type === 'month') month = part.value;
    else if (part.type === 'day') day = part.value;
  }
  return `${year}-${month}-${day}`;
}

/**
 * Adds or subtracts `offsetDays` from a `YYYY-MM-DD` calendar date using pure
 * Gregorian UTC calendar arithmetic (never `+/- 86_400_000 ms` local-time math,
 * avoiding 23-hour/25-hour DST drift).
 */
export function addCalendarDaysToIsoDate(isoDate: string, offsetDays: number): string {
  if (!Number.isInteger(offsetDays)) {
    throw new Error(`offsetDays must be an integer, received: ${String(offsetDays)}`);
  }

  const { year, month, day } = parseValidatedIsoDate(isoDate);
  const target = new Date(Date.UTC(year, month - 1, day + offsetDays));
  const targetYear = String(target.getUTCFullYear()).padStart(4, '0');
  const targetMonth = String(target.getUTCMonth() + 1).padStart(2, '0');
  const targetDay = String(target.getUTCDate()).padStart(2, '0');
  return `${targetYear}-${targetMonth}-${targetDay}`;
}

/**
 * Resolves a local `(isoDate, timeHHMM)` wall-clock timestamp in `timeZone` into
 * an exact UTC `Date`, adjusting cleanly across DST transitions.
 */
export function resolveLocalDateTimeToUtc(
  isoDate: string,
  timeHHMM: string,
  timeZone: string,
): Date {
  if (!TIME_24H_PATTERN.test(timeHHMM)) {
    throw new Error(`Invalid 24-hour HH:MM time: "${timeHHMM}"`);
  }

  const { year, month, day } = parseValidatedIsoDate(isoDate);
  const [hourStr, minuteStr] = timeHHMM.split(':');
  const hour = Number(hourStr);
  const minute = Number(minuteStr);

  let utcMs = Date.UTC(year, month - 1, day, hour, minute, 0);

  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });

  const getTzDiff = (ms: number): number => {
    const parts = formatter.formatToParts(new Date(ms));
    const partMap = new Map<string, string>();
    for (const part of parts) {
      partMap.set(part.type, part.value);
    }
    const localHour = Number(normalizeHour(partMap.get('hour') ?? '00'));
    const localMs = Date.UTC(
      Number(partMap.get('year')),
      Number(partMap.get('month')) - 1,
      Number(partMap.get('day')),
      localHour,
      Number(partMap.get('minute')),
      Number(partMap.get('second')),
    );
    return localMs - ms;
  };

  const diff = getTzDiff(utcMs);
  utcMs -= diff;

  const secondDiff = getTzDiff(utcMs);
  if (secondDiff !== diff) {
    utcMs += diff - secondDiff;
  }

  return new Date(utcMs);
}

/**
 * Resolves a local `HH:MM` wall-clock time on the shoot's calendar date in `timeZone`
 * into an accurate UTC `Date`, handling DST transitions identically to E3 calendar utilities.
 */
export function resolveShootLocalTimeToUtc(
  shootStartsAt: Date,
  timeHHMM: string,
  timeZone: string,
): Date {
  const dateStr = formatShootDateInTimezone(shootStartsAt, timeZone);
  return resolveLocalDateTimeToUtc(dateStr, timeHHMM, timeZone);
}

/**
 * Computes the UTC send timestamp for a shoot-offset trigger by:
 * 1. Finding the shoot's local calendar date in `timeZone`
 * 2. Adding signed `offsetDays` (negative = days before shoot, positive = days after shoot)
 *    using Gregorian calendar math
 * 3. Resolving `sendTimeHHMM` on that target calendar date in `timeZone`
 */
export function computeShootOffsetSendTimeUtc(
  shootStartsAt: Date,
  offsetDays: number,
  sendTimeHHMM: string,
  timeZone: string,
): Date {
  const shootLocalDate = formatShootDateInTimezone(shootStartsAt, timeZone);
  const targetLocalDate = addCalendarDaysToIsoDate(shootLocalDate, offsetDays);
  return resolveLocalDateTimeToUtc(targetLocalDate, sendTimeHHMM, timeZone);
}
