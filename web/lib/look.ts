import type { Task } from '../../shared/api.ts';
import { leftText, toDay } from '../../shared/time.ts';

const LOOK = { late: 'late', now: 'now', later: '', paused: 'idle' };
export const lookOf = (task: Task) => LOOK[task.state];

export const statusOf = (task: Task) => (task.state === 'paused' ? 'Paused' : leftText(task.left));

const DAY = 86_400_000;
export const dateText = (iso: string) =>
  new Date(toDay(iso)! * DAY).toLocaleDateString('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' });
/** For something new that a screen reader should read and a keyboard should go on from. */
export const takeFocus = (element: HTMLElement): void => {
  element.tabIndex = -1;
  element.focus();
};

export const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** Least time left first, and "Room 2" before "Room 10". */
export const bySoonest = (a: Task, b: Task) => a.left - b.left || a.name.localeCompare(b.name, undefined, { numeric: true });
