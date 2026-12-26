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
export function restore(config: Config, name: string, clock: Clock): Restored {
  const path = databasePath(config.dataDir);
  // Everything is prepared in a file next to the old one. The switch itself is a single step.
  const next = `${path}.new`;
  try {
    takeCopy(findBackup(config, name), next);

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
          saved = makeBackup(db, config, 'before-restore', clock, name).name;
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
  } finally {
    for (const leftover of [next, `${next}-journal`]) rmSync(leftover, { force: true });
  }
}

/** The same backup can be in two places. When one copy is damaged, the other may still be good. */
function takeCopy(sources: string[], next: string): void {
  let problem: unknown;
  for (const source of sources) {
    try {
      rmSync(next, { force: true });
      copyFileSync(source, next);
      const { version } = checkBackup(next);
      if (version > migrations.length) throw new StartupError('This backup was made by a newer version of Taska. Update Taska first.');
      return;
    } catch (error) {
      if (error instanceof StartupError) throw error;
      problem ??= error;
    }
  }
  throw problem;
}
