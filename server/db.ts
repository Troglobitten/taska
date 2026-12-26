import { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdirSync, accessSync, constants } from 'node:fs';
import { join } from 'node:path';
import { timing, type Pause, type Unit } from '../shared/time.ts';
import { migrations as allMigrations, type Migration } from './migrations.ts';
import { readSettings } from './settings.ts';

/** Marks a file as a Taska database ("task" in ASCII). */
const APPLICATION_ID = 0x7461736b;

export const databasePath = (dataDir: string) => join(dataDir, 'taska.db');

/** A problem the owner can solve. Its text is written for them. */
export class StartupError extends Error {}

export function openDatabase(path: string, options: { readOnly?: boolean } = {}): DatabaseSync {
  const db = new DatabaseSync(path, { readOnly: options.readOnly ?? false, timeout: 5000 });
  try {
    // One plain file, and every commit is on disk before we call it saved.
    if (!options.readOnly) db.exec('PRAGMA journal_mode = DELETE; PRAGMA synchronous = EXTRA; PRAGMA secure_delete = ON;');
    db.exec('PRAGMA foreign_keys = ON; PRAGMA trusted_schema = OFF;');
  } catch (error) {
    // Reading a damaged file fails here. Let go of it, so a restore can replace it.
    db.close();
    throw error;
  }
  return db;
}

const pragma = (db: DatabaseSync, name: string): number => Number(Object.values(db.prepare(`PRAGMA ${name}`).get() ?? {})[0]);
export const schemaVersion = (db: DatabaseSync) => pragma(db, 'user_version');
export const isTaskaDatabase = (db: DatabaseSync) => pragma(db, 'application_id') === APPLICATION_ID;

export function transaction<T>(db: DatabaseSync, work: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw error;
  }
}

/** Throws when the file is damaged or its links are broken. */
export function verify(db: DatabaseSync): void {
  const integrity = db.prepare('PRAGMA integrity_check').get() as { integrity_check: string } | undefined;
  if (integrity?.integrity_check !== 'ok') throw new Error(`The database is damaged: ${integrity?.integrity_check}`);
  if (db.prepare('PRAGMA foreign_key_check').all().length) throw new Error('The database has broken links between its tables.');
}

/** Creates the folder, and explains what to do when Taska may not write there. */
export function prepareFolder(path: string, what: string): void {
  try {
    mkdirSync(path, { recursive: true });
    accessSync(path, constants.W_OK | constants.R_OK);
  } catch (error) {
    const user = process.getuid ? ` Taska runs as user ${process.getuid()}. On Linux, this usually helps: chown -R ${process.getuid()} <that folder>.` : '';
    throw new StartupError(`Taska cannot write to its ${what} (${path}): ${(error as Error).message}.${user}`);
  }
}

/**
 * What must be the same before and after an update: every task with its name, notes, group and message,
 * its last-done day and its time left, the number of history entries, and all settings.
 * Row counts alone would not notice two swapped columns.
 */
export function fingerprint(db: DatabaseSync, today: number): string {
  const tasks = db.prepare(`
    SELECT id, name, notes, message, message_before, message_time, (SELECT name FROM groups WHERE id = group_id) AS in_group, every, unit, first_due AS firstDue, deleted_at IS NOT NULL AS deleted,
      (SELECT max(day) FROM completions WHERE task_id = tasks.id AND undone_at IS NULL) AS last,
      (SELECT count(*) FROM completions WHERE task_id = tasks.id) AS entries
    FROM tasks ORDER BY id`).all() as { id: string; name: string; notes: string; message: string; message_before: number; message_time: string; in_group: string | null; every: number; unit: Unit; firstDue: number; deleted: number; last: number | null; entries: number }[];
  const pauses = db.prepare('SELECT from_day AS "from", to_day AS "to" FROM pauses WHERE task_id = ? ORDER BY from_day, to_day');
  return JSON.stringify([readSettings(db), tasks.map((task) => {
    const { left, state } = timing({ ...task, pauses: pauses.all(task.id) as Pause[] }, today);
    return [task.id, task.name, task.notes, task.in_group, task.message, task.message_before, task.message_time, task.last, task.entries, task.deleted, left, state];
  })]);
}

type MigrateOptions = {
  today: number;
  /** Called before an existing database is changed. If it fails, nothing is updated. */
  backup: (from: number, to: number) => Promise<unknown>;
  migrations?: Migration[];
  log?: (text: string) => void;
};

export async function migrate(db: DatabaseSync, { today, backup, migrations = allMigrations, log = () => {} }: MigrateOptions): Promise<void> {
  const from = schemaVersion(db);
  const to = migrations.length;
  const isEmpty = !db.prepare('SELECT 1 FROM sqlite_master LIMIT 1').get();
  if (!isEmpty && !isTaskaDatabase(db)) throw new StartupError('The file taska.db in the data folder was not made by Taska.');
  if (from > to) throw new NewerDatabase(from, to);
  if (from === to) return;
  if (!isEmpty) {
    verify(db);
    await backup(from, to);
  }

  // Foreign keys must be off *before* the transaction. SQLite ignores the switch inside one, and
  // replacing a table would then delete or block its history.
  db.exec('PRAGMA foreign_keys = OFF');
  if (pragma(db, 'foreign_keys') !== 0) throw new Error('Could not switch off foreign keys for the update.');
  try {
    transaction(db, () => {
      const before = isEmpty ? null : fingerprint(db, today);
      for (const [index, migration] of migrations.entries()) {
        if (index < from) continue;
        if (!isEmpty) log(`Updating the database to version ${index + 1}: ${migration.name}`);
        migration.run(db);
      }
      if (db.prepare('PRAGMA foreign_key_check').all().length) throw new Error('The update broke links between tables.');
      if (before !== null && fingerprint(db, today) !== before) throw new Error('After the update, not everything was still the same.');
      db.exec(`PRAGMA user_version = ${to}; PRAGMA application_id = ${APPLICATION_ID};`);
    });
  } finally {
    db.exec('PRAGMA foreign_keys = ON');
  }
}

export class NewerDatabase extends StartupError {
  readonly found: number;
  readonly known: number;
  constructor(found: number, known: number) {
    super(`This data was last used by a newer version of Taska (data version ${found}, this one knows up to ${known}).`);
    this.found = found;
    this.known = known;
  }
}

/**
 * Makes sure only one Taska uses the data folder. Two would send every message twice, and a restore
 * under a running server would be overwritten. The lock disappears by itself if the process dies.
 */
export function lockFolder(dataDir: string): () => void {
  const lock = new DatabaseSync(join(dataDir, 'taska.lock'), { timeout: 0 });
  try {
    lock.exec('BEGIN EXCLUSIVE');
  } catch (error) {
    lock.close();
    if ((error as { errcode?: number }).errcode === 5) throw new StartupError(`Taska is already running with this data folder (${dataDir}). Stop it first.`);
    throw error;
  }
  return () => lock.close();
}

export const databaseExists = (dataDir: string) => existsSync(databasePath(dataDir));
