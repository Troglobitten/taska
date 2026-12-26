/**
 * How Taska counts time. Nothing else in the app does date maths.
 *
 * A day is a whole number: the days since 1 January 1970. Hours and time zones do not exist here;
 * server/clock.ts decides which day it is.
 */

export type Unit = 'd' | 'w' | 'm' | 'y';
export type State = 'late' | 'now' | 'later' | 'paused';
export type Pause = { from: number; to: number | null };

export type Counted = {
  every: number;
  unit: Unit;
  /** The last day it was done, or null without history. */
  last: number | null;
  /** The day its time is up, used only while there is no history. */
  firstDue: number;
  pauses: Pause[];
};

export type Timing = {
  /** Days left. Negative when overdue. */
  left: number;
  /** Days in one full round. */
  full: number;
  state: State;
};

const MS = 86_400_000;

export const toIso = (day: number): string => new Date(day * MS).toISOString().slice(0, 10);

/** Reads "2026-12-26". Returns null for anything that is not a real day. */
export function toDay(iso: unknown): number | null {
  if (typeof iso !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return null;
  const day = Date.parse(iso + 'T00:00:00Z') / MS;
  return Number.isInteger(day) && toIso(day) === iso ? day : null;
}

/** Months are real months: 31 January plus one month is the last day of February. */
export function addTo(day: number, every: number, unit: Unit): number {
  if (unit === 'd') return day + every;
  if (unit === 'w') return day + every * 7;
  const date = new Date(day * MS);
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth() + (unit === 'y' ? every * 12 : every);
  const lastOfMonth = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return Date.UTC(year, month, Math.min(date.getUTCDate(), lastOfMonth)) / MS;
}

export const fullTime = (from: number, every: number, unit: Unit): number => addTo(from, every, unit) - from;

/**
 * How many days before its time is up a task counts as "about now": a tenth of its round, at least a day and at most a week.
 * What comes round in less than a week waits for the day itself, or it would be "about now" half of the time.
 */
export const leadTime = (full: number): number => (full < 7 ? 0 : Math.min(7, Math.max(1, Math.floor(full / 10))));

export function timing(task: Counted, today: number): Timing {
  const { last, pauses } = task;
  const full = fullTime(last ?? today, task.every, task.unit);
  let left = (last === null ? task.firstDue : last + full) - today;
  let paused = false;
  for (const { from, to } of pauses) {
    if (to === null) paused = true;
    left += Math.max(0, (to ?? today) - Math.max(from, last ?? from));
  }
  const state = paused ? 'paused' : left < 0 ? 'late' : left <= leadTime(full) ? 'now' : 'later';
  return { left, full, state };
}

const WORD: Record<Unit, string> = { d: 'day', w: 'week', m: 'month', y: 'year' };
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

export const unitWord = (unit: Unit, every: number): string => WORD[unit] + (every === 1 ? '' : 's');

export function amount(days: number): string {
  if (days < 14) return plural(days, 'day');
  if (days < 88) return plural(Math.round(days / 7), 'week');
  if (days < 700) return plural(Math.round(days / 30.4), 'month');
  return plural(Math.round(days / 365), 'year');
}

export const leftText = (left: number): string =>
  left === 0 ? 'Today' : left > 0 ? `${amount(left)} left` : `${amount(-left)} overdue`;

export const everyText = (every: number, unit: Unit): string =>
  every === 1 ? `Every ${WORD[unit]}` : `Every ${every} ${WORD[unit]}s`;
