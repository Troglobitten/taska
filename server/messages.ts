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
    const { store } = this;
    const settings = readSettings(store.db);
    const instant = store.clock();
    if (!settings.ntfy || (this.#tryAfter && Temporal.Instant.compare(instant, this.#tryAfter) < 0)) return;
    const now = instant.toZonedDateTimeISO(settings.timeZone);

    if (!(await this.#daily(settings, now))) return;
    for (const entry of this.#ownDue(settings, now)) {
      if (!(await this.#deliver(settings, writeOwn(entry, settings.hideNames), [entry]))) return;
    }
  }

  /** Returns false when sending failed. */
  async #daily(settings: Settings, now: Temporal.ZonedDateTime): Promise<boolean> {
    const date = now.toPlainDate().toString();
    if (!settings.daily || !settings.days[now.dayOfWeek - 1] || settings.dailyHandled === date) return true;
    const moment = planned(now, settings.dailyTime);
    if (Temporal.ZonedDateTime.compare(now, moment) < 0 || !this.#allowed(moment, settings.messagesFrom)) return true;

    // Read at the last moment, so something you just finished is not in the message.
    const due = this.store.entries(dayOf(now.toInstant(), settings.timeZone))
      .filter(({ row, time }) => row.message === 'daily' && (time.state === 'now' || time.state === 'late'))
      .filter((entry) => settings.mention === 'daily' || !this.#mentioned(entry))
      .sort((a, b) => a.time.left - b.time.left || a.row.name.localeCompare(b.row.name));
    if (!due.length) {
      writeSettings(this.store.db, { dailyHandled: date });
      return true;
    }
    return this.#deliver(settings, writeDaily(due, settings.hideNames), due, { dailyHandled: date });
  }

  #ownDue(settings: Settings, now: Temporal.ZonedDateTime): Entry[] {
    return this.store.entries(dayOf(now.toInstant(), settings.timeZone)).filter((entry) => {
      const { row, time } = entry;
      if (row.message !== 'own' || time.state === 'paused' || time.left > row.message_before) return false;
      const moment = planned(now, row.message_time);
      const inTime = Temporal.ZonedDateTime.compare(now, moment) >= 0 && Temporal.ZonedDateTime.compare(now, moment.add(OWN_WINDOW)) < 0;
      return inTime && this.#allowed(moment, settings.messagesFrom) && this.#allowed(moment, row.changed_at) && !this.#mentioned(entry);
    });
  }

  /** Changing something never sends a message right away: it starts with the next chosen time. */
  #allowed = (moment: Temporal.ZonedDateTime, from: string | null) => !from || Temporal.Instant.compare(moment.toInstant(), from) >= 0;

  #mentioned = ({ row, dueDay }: Entry) =>
    this.store.db.prepare('SELECT 1 FROM mentions WHERE task_id = ? AND due_day = ?').get(row.id, dueDay) !== undefined;

  async #deliver(settings: Settings, message: Message, about: Entry[], done: Partial<Settings> = {}): Promise<boolean> {
    const { store } = this;
    try {
      await this.send(settings.ntfy!, message);
    } catch (error) {
      const minutes = RETRY[Math.min(this.#failures++, RETRY.length - 1)]!;
      this.#tryAfter = store.clock().add({ minutes });
      const text = (error as Error).message;
      this.log(`Message not sent: ${text} Trying again in ${minutes} min.`);
      writeSettings(store.db, { messageError: { text, since: settings.messageError?.since ?? store.clock().toString() } });
      return false;
    }
    this.startFresh();
    // Only now that ntfy has accepted it. After a crash right here you get it twice, rather than never.
    transaction(store.db, () => {
      const mention = store.db.prepare('INSERT OR IGNORE INTO mentions (task_id, due_day, sent_at) SELECT id, ?, ? FROM tasks WHERE id = ?');
      for (const { row, dueDay } of about) mention.run(dueDay, store.clock().toString(), row.id);
      writeSettings(store.db, { ...done, messageError: null });
    });
    return true;
  }
}

/** Only worth a notice when it keeps failing, not after one hiccup. */
export const keepsFailing = (settings: Settings, now: Temporal.Instant): boolean =>
  settings.messageError !== null && now.since(settings.messageError.since).total('minutes') >= 15;
