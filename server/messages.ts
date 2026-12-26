import { amount } from '../shared/time.ts';
import { dayOf } from './clock.ts';
import { transaction } from './db.ts';
import type { Message, Send } from './ntfy.ts';
import { readSettings, writeSettings, type Settings } from './settings.ts';
import type { Entry, Store } from './store.ts';

/** Minutes to wait after each failure before trying again. */
const RETRY = [1, 2, 5, 10, 15, 30];
/** A task's own message is tried for an hour, then again at the same time the next day. */
const OWN_WINDOW = { hours: 1 };
/** How many hours after a daily message of yesterday evening it may still be sent. */
const EVENING_WINDOW = 6;

type Letter = { message: Message; about: Entry[]; done: Partial<Settings> };

export function writeDaily(entries: Entry[], hideNames: boolean): Message {
  const names = entries.map(({ row }) => row.name);
  const more = names.length > 12 ? ` and ${names.length - 12} more` : '';
  return {
    title: 'About now',
    text: hideNames ? `${names.length} thing${names.length === 1 ? '' : 's'}` : names.slice(0, 12).join(', ') + more,
  };
}

/** Never says how late you are. */
export function writeOwn({ row, time }: Entry, hideNames: boolean): Message {
  return { title: time.left > 0 ? `${amount(time.left)} left` : 'About now', text: hideNames ? '1 thing' : row.name };
}

const planned = (now: Temporal.ZonedDateTime, time: string) => now.toPlainDate().toZonedDateTime({ timeZone: now.timeZoneId, plainTime: time });

/**
 * Looks every so often whether something should be sent. All it needs to know is in the database, so
 * it doesn't matter if Taska was off for a while: there is no queue that could run out of step.
 */
export class Messenger {
  readonly store: Store;
  readonly send: Send;
  readonly log: (text: string) => void;
  #busy = false;
  #failures = 0;
  #tryAfter: Temporal.Instant | null = null;
  #unsaved: (() => void) | null = null;

  constructor(store: Store, send: Send, log: (text: string) => void = () => {}) {
    this.store = store;
    this.send = send;
    this.log = log;
  }

  /** After changing the connection, don't wait for the pause that followed an earlier failure. */
  startFresh(): void {
    this.#failures = 0;
    this.#tryAfter = null;
  }

  async check(): Promise<void> {
    if (this.#busy) return;
    this.#busy = true;
    try {
      await this.#check();
    } finally {
      this.#busy = false;
    }
  }

  async #check(): Promise<void> {
    // ntfy accepted a message, but that could not be written down, for example because the disk was full.
    // First that, or you would get it again and again.
    this.#unsaved?.();
    this.#unsaved = null;
    // Everything is read again for each message, because things can change while the one before is on its way.
    for (;;) {
      const settings = readSettings(this.store.db);
      const instant = this.store.clock();
      if (!settings.ntfy || (this.#tryAfter && Temporal.Instant.compare(instant, this.#tryAfter) < 0)) return;
      const now = instant.toZonedDateTimeISO(settings.timeZone);
      const next = this.#daily(settings, now) ?? this.#own(settings, now);
      if (!next || !(await this.#deliver(settings, next))) return;
    }
  }

  #daily(settings: Settings, now: Temporal.ZonedDateTime): Letter | null {
    const moment = this.#latestDaily(settings, now);
    if (!moment || !this.#allowed(moment, settings.messagesFrom)) return null;
    const done = { dailyHandled: moment.toPlainDate().toString() };
    if (settings.dailyHandled && settings.dailyHandled >= done.dailyHandled) return null;

    // Read at the last moment, so something you just finished is not in the message.
    const due = this.store.entries(dayOf(now.toInstant(), settings.timeZone))
      .filter(({ row, time }) => row.message === 'daily' && (time.state === 'now' || time.state === 'late'))
      .filter((entry) => settings.mention === 'daily' || !this.#mentioned(entry))
      .sort((a, b) => a.time.left - b.time.left || a.row.name.localeCompare(b.row.name));
    if (due.length) return { message: writeDaily(due, settings.hideNames), about: due, done };
    writeSettings(this.store.db, done);
    return null;
  }

  /** The time of today, or that of yesterday evening if it is not long past: ntfy may just have been out of reach around midnight. */
  #latestDaily(settings: Settings, now: Temporal.ZonedDateTime): Temporal.ZonedDateTime | null {
    if (!settings.daily) return null;
    const today = planned(now, settings.dailyTime);
    if (settings.days[now.dayOfWeek - 1] && Temporal.ZonedDateTime.compare(now, today) >= 0) return today;
    const before = now.subtract({ days: 1 });
    const yesterday = planned(before, settings.dailyTime);
    return settings.days[before.dayOfWeek - 1] && now.since(yesterday).total('hours') < EVENING_WINDOW ? yesterday : null;
  }

  #own(settings: Settings, now: Temporal.ZonedDateTime): Letter | null {
    const entry = this.store.entries(dayOf(now.toInstant(), settings.timeZone)).find((entry) => {
      const { row, time } = entry;
      if (row.message !== 'own' || time.state === 'paused' || time.left > row.message_before) return false;
      const moment = planned(now, row.message_time);
      const inTime = Temporal.ZonedDateTime.compare(now, moment) >= 0 && Temporal.ZonedDateTime.compare(now, moment.add(OWN_WINDOW)) < 0;
      return inTime && this.#allowed(moment, settings.messagesFrom) && this.#allowed(moment, row.changed_at) && !this.#mentioned(entry);
    });
    return entry ? { message: writeOwn(entry, settings.hideNames), about: [entry], done: {} } : null;
  }

  /** Changing something never sends a message right away: it starts with the next chosen time. */
  #allowed = (moment: Temporal.ZonedDateTime, from: string | null) => !from || Temporal.Instant.compare(moment.toInstant(), from) >= 0;

  #mentioned = ({ row, dueDay }: Entry) =>
    this.store.db.prepare('SELECT 1 FROM mentions WHERE task_id = ? AND due_day = ?').get(row.id, dueDay) !== undefined;

  /** Returns false when it is no use to go on now. */
  async #deliver(settings: Settings, { message, about, done }: Letter): Promise<boolean> {
    const { store } = this;
    // What an old connection did says nothing about the new one.
    const outdated = () => JSON.stringify(readSettings(store.db).ntfy) !== JSON.stringify(settings.ntfy);
    try {
      await this.send(settings.ntfy!, message);
    } catch (error) {
      if (outdated()) return true;
      const minutes = RETRY[Math.min(this.#failures++, RETRY.length - 1)]!;
      this.#tryAfter = store.clock().add({ minutes });
      const text = (error as Error).message;
      this.log(`Message not sent: ${text} Trying again in ${minutes} min.`);
      writeSettings(store.db, { messageError: { text, since: settings.messageError?.since ?? store.clock().toString() } });
      return false;
    }
    if (outdated()) return true;
    this.startFresh();
    // Only now that ntfy has accepted it. After a crash right here you get it twice, rather than never.
    const at = store.clock().toString();
    this.#unsaved = () => transaction(store.db, () => {
      const mention = store.db.prepare('INSERT OR IGNORE INTO mentions (task_id, due_day, sent_at) SELECT id, ?, ? FROM tasks WHERE id = ?');
      for (const { row, dueDay } of about) mention.run(dueDay, at, row.id);
      writeSettings(store.db, { ...done, messageError: null });
    });
    this.#unsaved();
    this.#unsaved = null;
    return true;
  }
}

/** Only worth a notice when it keeps failing, not after one hiccup. */
export const keepsFailing = (settings: Settings, now: Temporal.Instant): boolean =>
  settings.messageError !== null && now.since(settings.messageError.since).total('minutes') >= 15;
