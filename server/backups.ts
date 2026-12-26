import { backup, DatabaseSync } from 'node:sqlite';
import { closeSync, copyFileSync, existsSync, fsyncSync, openSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { Clock } from './clock.ts';
import type { Config } from './config.ts';
import { isTaskaDatabase, openDatabase, prepareFolder, schemaVersion, StartupError, verify } from './db.ts';

/** `daily` ones are thinned out over time. The others are made just before something big happens. */
export type Kind = 'daily' | 'before-update' | 'before-import' | 'before-restore';
export type Backup = { name: string; at: Temporal.Instant; kind: Kind; version: number };

const NAME = /^taska-(\d{4}-\d{2}-\d{2})T(\d{2})(\d{2})(\d{2})Z-(daily|before-update|before-import|before-restore)-v(\d+)\.db$/;
const KEEP_DAILY = 7;
const KEEP_WEEKLY = 4;
const KEEP_OTHER = 5;

export const backupFolder = (config: Pick<Config, 'dataDir'>) => join(config.dataDir, 'backups');

function parse(name: string): Backup | null {
  const match = NAME.exec(name);
  if (!match) return null;
  const [, date, hour, minute, second, kind, version] = match;
  try {
    return { name, at: Temporal.Instant.from(`${date}T${hour}:${minute}:${second}Z`), kind: kind as Kind, version: Number(version) };
  } catch {
    return null;
  }
}

/** Newest first. */
export function listBackups(folder: string): Backup[] {
  if (!existsSync(folder)) return [];
  return readdirSync(folder)
    .map(parse)
    .filter((entry) => entry !== null)
    .sort((a, b) => Temporal.Instant.compare(b.at, a.at) || b.name.localeCompare(a.name));
}

/** Opens a backup and checks all of it. A file nobody can open is not a backup. */
export function checkBackup(path: string): { version: number } {
  const db = openDatabase(path, { readOnly: true });
  try {
    if (!isTaskaDatabase(db)) throw new Error('This file is not a Taska database.');
    verify(db);
    return { version: schemaVersion(db) };
  } finally {
    db.close();
  }
}

function flush(path: string): void {
  const file = openSync(path, 'r+');
  try {
    fsyncSync(file);
  } finally {
    closeSync(file);
  }
}

/** Only a complete, checked file ever gets its real name. */
async function place(folder: string, name: string, write: (path: string) => unknown): Promise<void> {
  const part = join(folder, `${name}.part`);
  try {
    await write(part);
    checkBackup(part);
    flush(part);
    renameSync(part, join(folder, name));
  } finally {
    for (const leftover of [part, `${part}-journal`]) rmSync(leftover, { force: true });
  }
}

export type BackupResult = { name: string; secondError: string | null };

export async function makeBackup(db: DatabaseSync, config: Pick<Config, 'dataDir' | 'backupDir'>, kind: Kind, clock: Clock): Promise<BackupResult> {
  const folder = backupFolder(config);
  prepareFolder(folder, 'backup folder');
  const stamp = clock().round('second').toString().replaceAll(':', '');
  const name = `taska-${stamp}-${kind}-v${schemaVersion(db)}.db`;
  await place(folder, name, (path) => backup(db, path));
  thinOut(folder);
  clearLeftovers(folder);

  let secondError: string | null = null;
  if (config.backupDir) {
    try {
      prepareFolder(config.backupDir, 'second backup location');
      await place(config.backupDir, name, (path) => copyFileSync(join(folder, name), path));
      thinOut(config.backupDir);
    } catch (error) {
      secondError = (error as Error).message;
    }
  }
  return { name, secondError };
}

/** Which backups may go: 7 daily and 4 weekly stay, and every one from before an update. */
export function expendable(backups: Backup[]): Backup[] {
  const keep = new Set<Backup>();
  const days = new Set<string>();
  const weeks = new Set<string>();
  for (const entry of backups.filter(({ kind }) => kind === 'daily')) {
    const date = entry.at.toZonedDateTimeISO('UTC').toPlainDate();
    const week = `${date.yearOfWeek}-${date.weekOfYear}`;
    if (!days.has(date.toString()) && days.size < KEEP_DAILY) {
      days.add(date.toString());
      keep.add(entry);
    }
    if (!weeks.has(week) && weeks.size < KEEP_WEEKLY) {
      weeks.add(week);
      keep.add(entry);
    }
  }
  for (const kind of ['before-import', 'before-restore']) {
    backups.filter((entry) => entry.kind === kind).slice(0, KEEP_OTHER).forEach((entry) => keep.add(entry));
  }
  return backups.filter((entry) => entry.kind !== 'before-update' && !keep.has(entry));
}

function thinOut(folder: string): void {
  for (const { name } of expendable(listBackups(folder))) rmSync(join(folder, name), { force: true });
}

/** Half-written files from a backup that was cut off by a power failure. */
function clearLeftovers(folder: string): void {
  for (const name of readdirSync(folder)) {
    const path = join(folder, name);
    if (/^taska-.*\.db\.part(-journal)?$/.test(name) && Date.now() - statSync(path).mtimeMs > 3_600_000) rmSync(path, { force: true });
  }
}

/** Finds a backup by name in either location. Never follows a path that was typed in. */
export function findBackup(config: Pick<Config, 'dataDir' | 'backupDir'>, name: string): string {
  if (basename(name) !== name || !parse(name)) throw new StartupError(`"${name}" is not the name of a backup.`);
  for (const folder of [backupFolder(config), config.backupDir]) {
    if (folder && existsSync(join(folder, name))) return join(folder, name);
  }
  throw new StartupError(`There is no backup called ${name}.`);
}
