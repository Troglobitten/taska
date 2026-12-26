import { copyFileSync, existsSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { checkBackup, findBackup, makeBackup } from './backups.ts';
import type { Clock } from './clock.ts';
import type { Config } from './config.ts';
import { databasePath, isTaskaDatabase, openDatabase, StartupError, transaction, verify } from './db.ts';
import { migrations } from './migrations.ts';
import { readSettings, writeSettings } from './settings.ts';

export type Restored = { saved: string | null; setAside: string | null; keptPassword: boolean };

/**
 * Puts a backup back. The current state is saved first, or set aside untouched when it is damaged.
 * The caller holds the folder lock, so Taska can't be running.
 */
export async function restore(config: Config, name: string, clock: Clock): Promise<Restored> {
  const source = findBackup(config, name);
  const { version } = checkBackup(source);
  if (version > migrations.length) throw new StartupError('This backup was made by a newer version of Taska. Update Taska first.');

  const path = databasePath(config.dataDir);
  let saved: string | null = null;
  let setAside: string | null = null;
  let password: string | null = null;
  if (existsSync(path)) {
    try {
      const db = openDatabase(path);
      try {
        if (!isTaskaDatabase(db)) throw new Error('not a Taska database');
        verify(db);
        password = readSettings(db).password;
        saved = (await makeBackup(db, config, 'before-restore', clock)).name;
      } finally {
        db.close();
      }
    } catch (error) {
      // A backup that failed for another reason, such as a full disk, must not cost you the current data.
      if (error instanceof StartupError) throw error;
      const code = (error as { errcode?: number }).errcode;
      const damaged = code === 11 || code === 26 || /damaged|broken links|not a Taska/.test((error as Error).message);
      if (!damaged) throw error;
      setAside = `taska-damaged-${clock().round('second').toString().replaceAll(':', '')}.db`;
      copyFileSync(path, join(config.dataDir, setAside));
      if (existsSync(`${path}-journal`)) copyFileSync(`${path}-journal`, join(config.dataDir, `${setAside}-journal`));
    }
  }

  // Prepare the whole file next to the old one. The switch itself is a single step.
  const next = `${path}.new`;
  rmSync(next, { force: true });
  copyFileSync(source, next);
  const db = openDatabase(next);
  try {
    transaction(db, () => {
      db.exec('DELETE FROM sessions');
      writeSettings(db, { password, messageError: null, messagesFrom: clock().toString() });
    });
    verify(db);
  } finally {
    db.close();
  }
  // A leftover journal belongs to the old file and would damage the new one.
  rmSync(`${path}-journal`, { force: true });
  renameSync(next, path);
  return { saved, setAside, keptPassword: password !== null };
}
