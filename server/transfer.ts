import type { DatabaseSync } from 'node:sqlite';
import { fullTime, toDay, toIso } from '../shared/time.ts';
import { dayOf, isTimeZone, type Clock } from './clock.ts';
import { transaction } from './db.ts';
import { asBody, readChoice, readId, readLine, readNumber, readText, readTime, Refused } from './errors.ts';
import { readMessageSettings } from './ntfy.ts';
import { readSettings, writeSettings, type Settings } from './settings.ts';
import { newId } from './store.ts';

/** The version of the file, separate from that of the database. When it goes up, add a step to `upgrades`. */
const FORMAT = 1;
/** upgrades[0] turns a version 1 file into version 2, and so on. */
const upgrades: ((file: Record<string, unknown>) => Record<string, unknown>)[] = [];

type TaskRow = Record<'id' | 'name' | 'notes' | 'unit' | 'message' | 'message_time', string> &
  Record<'every' | 'first_due' | 'message_before', number> & { group_id: string | null; deleted_at: string | null };

/** Everything you entered. No password, no signed-in devices and nothing about ntfy. */
export function exportAll(db: DatabaseSync, clock: Clock) {
  const all = <T>(sql: string, ...values: string[]) => db.prepare(sql).all(...values) as T[];
  const { timeZone, daily, dailyTime, days, mention, hideNames } = readSettings(db);
  return {
    format: 'taska',
    formatVersion: FORMAT,
    exportedAt: clock().toString({ smallestUnit: 'second' }),
    settings: { timeZone, daily, dailyTime, days, mention, hideNames },
    groups: all<{ id: string; name: string }>('SELECT id, name FROM groups WHERE deleted_at IS NULL ORDER BY name'),
    tasks: all<TaskRow>('SELECT * FROM tasks ORDER BY created_at, id').map((task) => ({
      id: task.id,
      name: task.name,
      notes: task.notes,
      groupId: task.group_id,
      every: task.every,
      unit: task.unit,
      firstDue: toIso(task.first_due),
      message: task.message,
      messageBefore: task.message_before,
      messageTime: task.message_time,
      deletedAt: task.deleted_at,
      done: all<{ day: number }>('SELECT DISTINCT day FROM completions WHERE task_id = ? AND undone_at IS NULL ORDER BY day', task.id).map(({ day }) => toIso(day)),
      pauses: all<{ from_day: number; to_day: number | null }>('SELECT from_day, to_day FROM pauses WHERE task_id = ? ORDER BY from_day', task.id)
        .map((pause) => ({ from: toIso(pause.from_day), to: pause.to_day === null ? null : toIso(pause.to_day) })),
    })),
  };
}

const list = (value: unknown, max: number): unknown[] => {
  if (!Array.isArray(value) || value.length > max) throw new Refused(400, 'A list is missing or too long.');
  return value;
};
const readDay = (value: unknown): number => {
  const day = toDay(value);
  if (day === null) throw new Refused(400, `"${String(value).slice(0, 20)}" is not a day.`);
  return day;
};
const readInstant = (value: unknown): string | null => {
  if (value === null || value === undefined) return null;
  try {
    return Temporal.Instant.from(value as string).toString({ smallestUnit: 'millisecond' });
  } catch {
    throw new Refused(400, 'A date is not right.');
  }
};

/** Checks the whole file before anything is touched. */
export function readFile(input: unknown, clock: Clock) {
  let file = asBody(input);
  if (file.format !== 'taska') throw new Refused(400, 'This is not a file exported by Taska.');
  let version = readNumber(file, 'formatVersion', 1, 1_000_000, 'This is not a file exported by Taska.');
  if (version > FORMAT) throw new Refused(400, 'This file comes from a newer version of Taska. Update Taska first.');
  for (; version < FORMAT; version++) file = upgrades[version - 1]!(file);

  const general = asBody(file.settings);
  if (!isTimeZone(general.timeZone)) throw new Refused(400, 'The file has an unknown time zone.');
  const today = dayOf(clock(), general.timeZone);
  // After travelling west, what you did "today" can be one or two days ahead of the calendar here.
  const latest = today + 2;
  const settings: Partial<Settings> = { timeZone: general.timeZone, ...readMessageSettings(general) };

  const groupIds = new Set<string>();
  const names = new Set<string>();
  const groups = list(file.groups, 2000).map((value) => {
    const body = asBody(value);
    const group = { id: readId(body, 'id'), name: readLine(body, 'name', 40, 'A group has no name.', 'group name') };
    if (groupIds.has(group.id) || names.has(group.name.toLowerCase())) throw new Refused(400, `The group "${group.name}" is in the file twice.`);
    groupIds.add(group.id);
    names.add(group.name.toLowerCase());
    return group;
  });

  const taskIds = new Set<string>();
  const tasks = list(file.tasks, 2000).map((value, index) => {
    const body = asBody(value);
    const label = typeof body.name === 'string' ? `"${body.name.slice(0, 80)}"` : `Task ${index + 1}`;
    try {
      const id = readId(body, 'id');
      if (taskIds.has(id)) throw new Refused(400, 'It is in the file twice.');
      taskIds.add(id);
      const groupId = body.groupId === null ? null : readId(body, 'groupId');
      if (groupId !== null && !groupIds.has(groupId)) throw new Refused(400, 'Its group is not in the file.');
      const every = readNumber(body, 'every', 1, 999);
      const unit = readChoice(body, 'unit', ['d', 'w', 'm', 'y'] as const);
      const message = readChoice(body, 'message', ['daily', 'own', 'none'] as const);
      const messageBefore = readNumber(body, 'messageBefore', 0, 366);
      if (message === 'own' && messageBefore >= fullTime(today, every, unit)) throw new Refused(400, 'Its message comes before the round starts.');
      const done = [...new Set(list(body.done, 20_000).map(readDay))];
      if (done.some((day) => day > latest)) throw new Refused(400, 'It was done on a day in the future. Check the time zone.');
      const pauses = list(body.pauses, 5000).map((entry) => {
        const { from, to } = asBody(entry);
        const pause = { from: readDay(from), to: to === null ? null : readDay(to) };
        if (pause.from > latest || (pause.to !== null && (pause.to < pause.from || pause.to > latest))) throw new Refused(400, 'A pause is not right.');
        return pause;
      }).sort((a, b) => a.from - b.from || (a.to ?? Infinity) - (b.to ?? Infinity));
      // Days in two pauses would count twice.
      if (pauses.some((pause, i) => i > 0 && (pauses[i - 1]!.to ?? Infinity) > pause.from)) throw new Refused(400, 'Its pauses overlap.');
      return {
        id, groupId, every, unit, message, messageBefore, done, pauses,
        name: readLine(body, 'name', 80, 'It has no name.', 'name'),
        notes: readText(body, 'notes', 2000, undefined, 'notes'),
        firstDue: readDay(body.firstDue),
        messageTime: readTime(body, 'messageTime'),
        deletedAt: readInstant(body.deletedAt),
      };
    } catch (error) {
      if (error instanceof Refused) throw new Refused(400, `${label}: ${error.message}`);
      throw error;
    }
  });
  return { settings, groups, tasks };
}

/** Replaces everything that was entered. The caller makes a backup first. */
export function importAll(db: DatabaseSync, clock: Clock, { settings, groups, tasks }: ReturnType<typeof readFile>): void {
  transaction(db, () => {
    const now = clock().toString();
    // Tasks that come back under the same number keep what was already mentioned, so nothing is announced twice.
    const mentions = db.prepare('SELECT task_id, due_day, sent_at FROM mentions').all() as { task_id: string; due_day: number; sent_at: string }[];
    for (const table of ['mentions', 'completions', 'pauses', 'tasks', 'groups']) db.exec(`DELETE FROM ${table}`);

    const addGroup = db.prepare('INSERT INTO groups (id, name) VALUES (?, ?)');
    for (const group of groups) addGroup.run(group.id, group.name);
    const addTask = db.prepare(`INSERT INTO tasks (id, name, notes, group_id, every, unit, first_due, message, message_before, message_time, created_at, changed_at, deleted_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    const addDone = db.prepare('INSERT INTO completions (id, task_id, day, recorded_at) VALUES (?, ?, ?, ?)');
    const addPause = db.prepare('INSERT INTO pauses (id, task_id, from_day, to_day) VALUES (?, ?, ?, ?)');
    for (const task of tasks) {
      addTask.run(task.id, task.name, task.notes, task.groupId, task.every, task.unit, task.firstDue, task.message, task.messageBefore, task.messageTime, now, now, task.deletedAt);
      for (const day of task.done) addDone.run(newId(), task.id, day, now);
      for (const pause of task.pauses) addPause.run(newId(), task.id, pause.from, pause.to);
    }
    const known = new Set(tasks.map(({ id }) => id));
    const addMention = db.prepare('INSERT INTO mentions (task_id, due_day, sent_at) VALUES (?, ?, ?)');
    for (const mention of mentions) if (known.has(mention.task_id)) addMention.run(mention.task_id, mention.due_day, mention.sent_at);
    writeSettings(db, { ...settings, messagesFrom: now });
  });
}
