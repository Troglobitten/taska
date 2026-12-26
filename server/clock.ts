import { toDay } from '../shared/time.ts';

export type Clock = () => Temporal.Instant;
export const systemClock: Clock = () => Temporal.Now.instant();

/** The day ends at 03:00, so something done at half past midnight counts for the evening before. */
const DAY_ENDS_AT = 3;

export function dayOf(instant: Temporal.Instant, timeZone: string): number {
  const local = instant.toZonedDateTimeISO(timeZone);
  // Read from the local clock. Subtracting three hours gives the wrong day when the clock changes.
  const date = local.hour < DAY_ENDS_AT ? local.toPlainDate().subtract({ days: 1 }) : local.toPlainDate();
  return toDay(date.toString())!;
}

export function isTimeZone(value: unknown): value is string {
  if (typeof value !== 'string' || !value || value.length > 64 || /^[+-]/.test(value)) return false;
  try {
    Temporal.Now.zonedDateTimeISO(value);
    return true;
  } catch {
    return false;
  }
}
