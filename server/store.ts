import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import { randomBytes } from 'node:crypto';
import { fullTime, timing, toDay, toIso, type Pause, type Timing, type Unit } from '../shared/time.ts';
import type { Group, HistoryDay, MessageKind, Task, TrashedTask } from '../shared/api.ts';
import { dayOf, type Clock } from './clock.ts';
import { transaction } from './db.ts';
import { readSettings } from './settings.ts';
import { asBody, readChoice, readId, readLine, readNumber, readText, readTime, Refused } from './errors.ts';

const UNITS = ['d', 'w', 'm', 'y'] as const;
const KINDS = ['daily', 'own', 'none'] as const;
const OLDEST = 3650;
const MAX_TASKS = 2000;
const UNDO_FOR = 10 * 60_000;

export const newId = () => randomBytes(12).toString('base64url');

type Row = {
  id: string; name: string; notes: string; group_id: string | null; every: number; unit: Unit; first_due: number;
  message: MessageKind; message_before: number; message_time: string; version: number; changed_at: string; deleted_at: string | null;
  last: number | null;
};

export type Entry = { row: Row; time: Timing; dueDay: number };
type Undo = () => void;
export type Change = { taskId: string | null; undo: Undo | null; already?: boolean };

const TASK = `SELECT *, (SELECT max(day) FROM completions WHERE task_id = tasks.id AND undone_at IS NULL) AS last FROM tasks`;

export class Store {
  readonly db: DatabaseSync;
  readonly clock: Clock;
  #undos = new Map<string, { run: Undo; until: number }>();

  constructor(db: DatabaseSync, clock: Clock) {
    this.db = db;
    this.clock = clock;
  }

  today(): number {
    return dayOf(this.clock(), readSettings(this.db).timeZone);
  }

  #now = () => this.clock().toString({ smallestUnit: 'millisecond' });
  #run = (sql: string, ...values: SQLInputValue[]) => Number(this.db.prepare(sql).run(...values).changes);
  #all = <T>(sql: string, ...values: SQLInputValue[]) => this.db.prepare(sql).all(...values) as T[];
  #get = <T>(sql: string, ...values: SQLInputValue[]) => this.db.prepare(sql).get(...values) as T | undefined;

  /* ---- reading ---- */

  entries(today = this.today()): Entry[] {
    const pauses = Map.groupBy(
      this.#all<Pause & { id: string }>('SELECT task_id AS id, from_day AS "from", to_day AS "to" FROM pauses'),
      ({ id }) => id,
    );
    return this.#all<Row>(`${TASK} WHERE deleted_at IS NULL`).map((row) => this.#entry(row, pauses.get(row.id) ?? [], today));
  }

  #entry(row: Row, pauses: Pause[], today: number): Entry {
    const time = timing({ every: row.every, unit: row.unit, last: row.last, firstDue: row.first_due, pauses }, today);
    return { row, time, dueDay: today + time.left };
  }

  tasks(today = this.today()): Task[] {
    return this.entries(today).map(({ row, time }) => ({
      id: row.id, name: row.name, notes: row.notes, groupId: row.group_id, every: row.every, unit: row.unit,
      ...time, doneToday: row.last === today, hasHistory: row.last !== null,
      message: row.message, messageBefore: row.message_before, messageTime: row.message_time, version: row.version,
    }));
  }

  /** A group without tasks has nothing to show, so it isn't listed. Typing its name brings it back. */
  groups(): Group[] {
    return this.#all<Group>(`SELECT id, name FROM groups WHERE deleted_at IS NULL
      AND EXISTS (SELECT 1 FROM tasks WHERE group_id = groups.id AND tasks.deleted_at IS NULL)`)
      .sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true, sensitivity: 'base' }));
  }

  history(id: string): HistoryDay[] {
    this.#task(id);
    const today = this.today();
    return this.#all<{ day: number }>('SELECT DISTINCT day FROM completions WHERE task_id = ? AND undone_at IS NULL ORDER BY day DESC', id)
      .map(({ day }) => ({ day: toIso(day), ago: Math.max(0, today - day) }));
  }

  trash(): TrashedTask[] {
    return this.#all<TrashedTask>('SELECT id, name FROM tasks WHERE deleted_at IS NOT NULL ORDER BY deleted_at DESC, name');
  }

  #task(id: string, { trashed = false } = {}): Row {
    const row = this.#get<Row>(`${TASK} WHERE id = ?`, id);
    if (!row || (row.deleted_at !== null) !== trashed) {
      throw new Refused(404, trashed ? 'This task is no longer in the trash.' : 'This task was deleted on another device.');
    }
    return row;
  }

  #timing(row: Row, today: number): Timing {
    return this.#entry(row, this.#all<Pause>('SELECT from_day AS "from", to_day AS "to" FROM pauses WHERE task_id = ?', row.id), today).time;
  }

  /* ---- changing: every change is one transaction and knows how to undo itself ---- */

  change<T extends Change>(work: () => T): T & { ticket: string | null } {
    const result = transaction(this.db, work);
    let ticket: string | null = null;
    if (result.undo) {
      const now = Date.now();
      for (const [key, { until }] of this.#undos) if (until < now) this.#undos.delete(key);
      ticket = newId();
      this.#undos.set(ticket, { run: result.undo, until: now + UNDO_FOR });
    }
    return { ...result, ticket };
  }

  undo(ticket: string): void {
    const entry = this.#undos.get(ticket);
    if (!entry || entry.until < Date.now()) throw new Refused(409, 'That can no longer be undone.');
    transaction(this.db, entry.run);
    this.#undos.delete(ticket);
  }

  /** After an import or restore the old steps make no sense any more. */
  forgetUndos(): void {
    this.#undos.clear();
  }

  addTask(input: unknown): Change {
    const body = asBody(input);
    const id = readId(body, 'id');
    // The same window again, because the first answer got lost on the way. You may have changed something since.
    const earlier = this.#get<Row>(`${TASK} WHERE id = ?`, id);
    if (earlier) {
      if (this.#used(earlier)) throw new Refused(409, 'This task was already added. Close this window to see it.');
      this.#run('DELETE FROM tasks WHERE id = ?', id);
    }
    if (this.#get<{ n: number }>('SELECT count(*) AS n FROM tasks')!.n >= MAX_TASKS) throw new Refused(409, `Taska holds up to ${MAX_TASKS} tasks. Empty the trash to make room.`);

    const today = this.today();
    const { name, every, unit } = this.#basics(body);
    const full = fullTime(today, every, unit);
    const left = Math.min(full, readNumber(body, 'left', 0, 400_000, 'Slide to the time that is left.'));
    const group = this.#group(body);
    const now = this.#now();
    this.#run(`INSERT INTO tasks (id, name, group_id, every, unit, first_due, message, created_at, changed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id, name, group.id, every, unit, today + left, full < 7 ? 'none' : 'daily', now, now);
    return {
      taskId: id,
      undo: () => {
        const task = this.#get<Row>(`${TASK} WHERE id = ?`, id);
        if (!task || task.deleted_at !== null) return;
        // What someone else already worked with goes to the trash, where it can come back from.
        if (this.#used(task)) this.#run('UPDATE tasks SET deleted_at = ? WHERE id = ?', this.#now(), id);
        else this.#run('DELETE FROM tasks WHERE id = ?', id);
        group.undo();
      },
    };
  }

  #used = ({ id, version, deleted_at }: Row) => version > 1 || deleted_at !== null
    || this.#get('SELECT 1 FROM completions WHERE task_id = ?1 UNION SELECT 1 FROM pauses WHERE task_id = ?1 UNION SELECT 1 FROM mentions WHERE task_id = ?1', id) !== undefined;

  editTask(id: string, input: unknown): Change {
    const body = asBody(input);
    const before = this.#task(id);
    const seen = readNumber(body, 'version', 1, Number.MAX_SAFE_INTEGER);
    const today = this.today();
    const { name, every, unit } = this.#basics(body);
    const notes = readText(body, 'notes', 2000, undefined, 'notes');
    const message = readChoice(body, 'message', KINDS);
    const messageBefore = readNumber(body, 'messageBefore', 0, 366);
    const messageTime = readTime(body, 'messageTime');
    const full = fullTime(before.last ?? today, every, unit);
    if (message === 'own' && messageBefore >= full) throw new Refused(400, 'That is longer than the task takes to come round.', 'messageBefore');

    // Without history the time left stays as it was set, but never more than the new full time.
    const unused = this.#timing({ ...before, last: null }, today).left;
    const wanted = before.last === null && body.left !== undefined ? readNumber(body, 'left', -400_000, 400_000) : unused;
    const firstDue = before.first_due + Math.min(wanted, fullTime(today, every, unit)) - unused;

    const group = this.#group(body);
    const values = [name, notes, group.id, every, unit, firstDue, message, messageBefore, messageTime];
    const fields = (row: Row) => [row.name, row.notes, row.group_id, row.every, row.unit, row.first_due, row.message, row.message_before, row.message_time];
    const same = (a: SQLInputValue[], b: SQLInputValue[]) => a.every((value, index) => value === b[index]);
    const old = fields(before);
    if (same(values, old)) return { taskId: id, undo: null };
    // Checked last: saving again after a lost answer finds its own change, and that is fine.
    if (seen !== before.version) throw new Refused(409, 'Someone changed this task in the meantime. Their change is filled in now, except where you changed something yourself. Take a look, then save again.');

    const save = (to: SQLInputValue[]) => this.#run(`UPDATE tasks SET name = ?, notes = ?, group_id = ?, every = ?, unit = ?, first_due = ?,
      message = ?, message_before = ?, message_time = ?, changed_at = ?, version = version + 1 WHERE id = ?`, ...to, this.#now(), id);
    save(values);
    return {
      taskId: id,
      undo: () => {
        // Compares the content, not the version, so several steps can be undone one after the other.
        if (!same(fields(this.#task(id)), values)) throw new Refused(409, 'This task was changed again since then, so that can no longer be undone.');
        const groupLives = before.group_id !== null && this.#get('SELECT 1 FROM groups WHERE id = ? AND deleted_at IS NULL', before.group_id);
        save(old.with(2, groupLives ? before.group_id : null));
        group.undo();
      },
    };
  }

  #basics(body: Record<string, unknown>) {
    return {
      name: readLine(body, 'name', 80, 'Give it a name.', 'name'),
      every: readNumber(body, 'every', 1, 999),
      unit: readChoice(body, 'unit', UNITS),
    };
  }

  /** The body has `groupId`, or `newGroup` with a name. An existing name is reused, also when written differently. */
  #group(body: Record<string, unknown>): { id: string | null; undo: Undo } {
    const nothing = () => {};
    if (body.newGroup !== undefined) {
      const name = readLine(body, 'newGroup', 40, 'Give the group a name.', 'name');
      const existing = this.#groupNamed(name);
      if (existing) return { id: existing.id, undo: nothing };
      const id = newId();
      this.#run('INSERT INTO groups (id, name) VALUES (?, ?)', id, name);
      return { id, undo: () => this.#run('DELETE FROM groups WHERE id = ?1 AND NOT EXISTS (SELECT 1 FROM tasks WHERE group_id = ?1)', id) };
    }
    if (body.groupId === null || body.groupId === undefined) return { id: null, undo: nothing };
    const id = readId(body, 'groupId');
    if (!this.#get('SELECT 1 FROM groups WHERE id = ? AND deleted_at IS NULL', id)) throw new Refused(409, 'This group was deleted on another device. Pick another one.', 'group');
    return { id, undo: nothing };
  }

  // SQLite only folds the letters a to z. This also sees that "Één" and "één" are the same.
  #groupNamed(name: string): Group | undefined {
    const fold = (text: string) => text.normalize('NFC').toLowerCase();
    return this.#all<Group>('SELECT id, name FROM groups WHERE deleted_at IS NULL').find((group) => fold(group.name) === fold(name));
  }

  /** Same task, same day counts once: a double tap and two phones give one entry. */
  complete(id: string, input: unknown): Change {
    const body = asBody(input);
    const entryId = readId(body, 'id');
    const today = this.today();
    this.#task(id);
    const day = body.day !== undefined ? toDay(body.day) : today - (body.ago === undefined ? 0 : readNumber(body, 'ago', 0, OLDEST));
    if (day === null || day > today || day < today - OLDEST) throw new Refused(400, 'Pick today or a day in the past ten years.', 'day');

    const undo = () => { this.#run('UPDATE completions SET undone_at = ? WHERE id = ? AND undone_at IS NULL', this.#now(), entryId); };
    const same = this.#get<{ task_id: string; undone_at: string | null }>('SELECT task_id, undone_at FROM completions WHERE id = ?', entryId);
    if (same) return { taskId: id, undo: same.task_id === id && same.undone_at === null ? undo : null };
    if (this.#get('SELECT 1 FROM completions WHERE task_id = ? AND day = ? AND undone_at IS NULL', id, day)) return { taskId: id, undo: null, already: true };
    this.#run('INSERT INTO completions (id, task_id, day, recorded_at) VALUES (?, ?, ?, ?)', entryId, id, day, this.#now());
    return { taskId: id, undo };
  }

  removeDay(id: string, input: unknown): Change {
    this.#task(id);
    const day = toDay(asBody(input).day);
    if (day === null) throw new Refused(400, 'Pick a day.');
    const ids = this.#all<{ id: string }>('SELECT id FROM completions WHERE task_id = ? AND day = ? AND undone_at IS NULL', id, day).map((entry) => entry.id);
    const now = this.#now();
    for (const entry of ids) this.#run('UPDATE completions SET undone_at = ? WHERE id = ?', now, entry);
    return {
      taskId: id,
      undo: ids.length ? () => { for (const entry of ids) this.#run('UPDATE completions SET undone_at = NULL WHERE id = ?', entry); } : null,
    };
  }

  pause(id: string): Change {
    this.#task(id);
    if (this.#get('SELECT 1 FROM pauses WHERE task_id = ? AND to_day IS NULL', id)) return { taskId: id, undo: null };
    const pause = newId();
    this.#run('INSERT INTO pauses (id, task_id, from_day) VALUES (?, ?, ?)', pause, id, this.today());
    return { taskId: id, undo: () => { this.#run('DELETE FROM pauses WHERE id = ?', pause); } };
  }

  resume(id: string): Change {
    this.#task(id);
    const pause = this.#get<{ id: string }>('SELECT id FROM pauses WHERE task_id = ? AND to_day IS NULL', id)?.id;
    if (!pause) return { taskId: id, undo: null };
    this.#run('UPDATE pauses SET to_day = max(from_day, ?) WHERE id = ?', this.today(), pause);
    return {
      taskId: id,
      undo: () => {
        if (this.#get('SELECT 1 FROM pauses WHERE task_id = ? AND to_day IS NULL', id)) throw new Refused(409, 'This task was paused again since then.');
        this.#run('UPDATE pauses SET to_day = NULL WHERE id = ?', pause);
      },
    };
  }

  /** Deleting what is deleted is fine: the answer to the first time may have got lost. The same goes for putting back. */
  deleteTask(id: string): Change {
    if (!this.#get('SELECT 1 FROM tasks WHERE id = ? AND deleted_at IS NOT NULL', id)) this.#task(id);
    this.#run('UPDATE tasks SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL', this.#now(), id);
    return { taskId: id, undo: () => { this.#run('UPDATE tasks SET deleted_at = NULL WHERE id = ?', id); } };
  }

  restoreTask(id: string): Change {
    if (this.#get('SELECT 1 FROM tasks WHERE id = ? AND deleted_at IS NULL', id)) return { taskId: id, undo: null };
    const { deleted_at: when } = this.#task(id, { trashed: true });
    this.#run('UPDATE tasks SET deleted_at = NULL WHERE id = ?', id);
    return { taskId: id, undo: () => { this.#run('UPDATE tasks SET deleted_at = ? WHERE id = ?', when, id); } };
  }

  /** The only place where Taska really erases what you entered. Takes the tasks that were on screen, not newer ones. */
  emptyTrash(input: unknown): Change {
    const ids = asBody(input).ids;
    if (!Array.isArray(ids) || !ids.every((id) => typeof id === 'string')) throw new Refused(400, 'Taska did not understand that request.');
    for (const id of ids) {
      if (!this.#get('SELECT 1 FROM tasks WHERE id = ? AND deleted_at IS NOT NULL', id)) continue;
      for (const table of ['completions', 'pauses', 'mentions']) this.#run(`DELETE FROM ${table} WHERE task_id = ?`, id);
      this.#run('DELETE FROM tasks WHERE id = ?', id);
    }
    return { taskId: null, undo: null };
  }

  renameGroup(id: string, input: unknown): Change {
    const name = readLine(asBody(input), 'name', 40, 'Give the group a name.', 'name');
    const before = this.#get<Group>('SELECT id, name FROM groups WHERE id = ? AND deleted_at IS NULL', id);
    if (!before) throw new Refused(404, 'This group was deleted on another device.');
    if (before.name === name) return { taskId: null, undo: null };
    const rename = (to: string) => {
      const other = this.#groupNamed(to);
      if (other && other.id !== id) throw new Refused(409, `There already is a group called ${other.name}.`, 'name');
      this.#run('UPDATE groups SET name = ? WHERE id = ? AND deleted_at IS NULL', to, id);
    };
    rename(name);
    return {
      taskId: null,
      undo: () => {
        if (this.#get<Group>('SELECT name FROM groups WHERE id = ?', id)?.name !== name) throw new Refused(409, 'This group was changed again since then, so that can no longer be undone.');
        rename(before.name);
      },
    };
  }

  /** The tasks stay, without a group. */
  deleteGroup(id: string): Change {
    const group = this.#get<Group>('SELECT id, name FROM groups WHERE id = ? AND deleted_at IS NULL', id);
    if (!group && this.#get('SELECT 1 FROM groups WHERE id = ?', id)) return { taskId: null, undo: null };
    if (!group) throw new Refused(404, 'This group was deleted on another device.');
    const tasks = this.#all<{ id: string }>('SELECT id FROM tasks WHERE group_id = ?', id).map((task) => task.id);
    this.#run('UPDATE tasks SET group_id = NULL, version = version + 1 WHERE group_id = ?', id);
    this.#run('UPDATE groups SET deleted_at = ? WHERE id = ?', this.#now(), id);
    return {
      taskId: null,
      undo: () => {
        if (this.#groupNamed(group.name)) throw new Refused(409, `There is a new group called ${group.name} now, so that can no longer be undone.`);
        this.#run('UPDATE groups SET deleted_at = NULL WHERE id = ?', id);
        // Leave tasks alone that were put in another group since.
        for (const task of tasks) this.#run('UPDATE tasks SET group_id = ?, version = version + 1 WHERE id = ? AND group_id IS NULL', id, task);
      },
    };
  }
}

