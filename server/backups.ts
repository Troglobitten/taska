import type { DatabaseSync } from 'node:sqlite';
import { closeSync, copyFileSync, existsSync, fsyncSync, openSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { Clock } from './clock.ts';
import type { Config } from './config.ts';
import { isTaskaDatabase, openDatabase, prepareFolder, schemaVersion, StartupError, verify } from './db.ts';

/** `daily` ones are thinned out over time. You make `manual` ones yourself, and the others come just before something big happens. */
export type Kind = 'daily' | 'manual' | 'before-update' | 'before-import' | 'before-restore';
export type Backup = { name: string; at: Temporal.Instant; kind: Kind; version: number };

const NAME = /^taska-(\d{4}-\d{2}-\d{2})T(\d{2})(\d{2})(\d{2})Z-(daily|manual|before-update|before-import|before-restore)-v(\d+)\.db$/;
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
function place(folder: string, name: string, write: (path: string) => void): void {
  const part = join(folder, `${name}.part`);
  rmSync(part, { force: true });
  try {
    write(part);
    checkBackup(part);
    flush(part);
    renameSync(part, join(folder, name));
  } finally {
    for (const leftover of [part, `${part}-journal`]) rmSync(leftover, { force: true });
  }
}

type Where = Pick<Config, 'dataDir' | 'backupDir'>;
export type BackupResult = { name: string; secondError: string | null };

/**
 * Nothing else happens while this runs, so what comes right after it, such as an import, can't wipe a
 * change that isn't in the backup. `protect` is the name of a backup that must not be thinned out now.
 */
export function makeBackup(db: DatabaseSync, config: Where, kind: Kind, clock: Clock, protect?: string): BackupResult {
  const folder = backupFolder(config);
  prepareFolder(folder, 'backup folder');
  let at = clock().round('second');
  const nameAt = () => `taska-${at.toString().replaceAll(':', '')}-${kind}-v${schemaVersion(db)}.db`;
  // Two in one second: never put one over the other.
  while ([folder, config.backupDir].some((place) => place && existsSync(join(place, nameAt())))) at = at.add({ seconds: 1 });
  const name = nameAt();
  place(folder, name, (path) => { db.prepare('VACUUM INTO ?').run(path); });
  thinOut(folder, [name, protect]);
  clearLeftovers(folder);
  return { name, secondError: copyToSecond(config, name, protect) };
}

/** Returns what went wrong, because a broken second disk must not stop the first backup. */
export function copyToSecond(config: Where, name: string | undefined, protect?: string): string | null {
  const { backupDir } = config;
  if (!backupDir) return null;
  try {
    prepareFolder(backupDir, 'second backup location');
    if (name && !existsSync(join(backupDir, name))) place(backupDir, name, (path) => copyFileSync(join(backupFolder(config), name), path));
    thinOut(backupDir, [name, protect]);
    clearLeftovers(backupDir);
    return null;
  } catch (error) {
    return (error as Error).message;
  }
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
  for (const kind of ['manual', 'before-import', 'before-restore']) {
    backups.filter((entry) => entry.kind === kind).slice(0, KEEP_OTHER).forEach((entry) => keep.add(entry));
  }
  return backups.filter((entry) => entry.kind !== 'before-update' && !keep.has(entry));
}

function thinOut(folder: string, protect: (string | undefined)[]): void {
  for (const { name } of expendable(listBackups(folder))) if (!protect.includes(name)) rmSync(join(folder, name), { force: true });
}

/** Half-written files from a backup that was cut off by a power failure. */
function clearLeftovers(folder: string): void {
  for (const name of readdirSync(folder)) {
    const path = join(folder, name);
    if (/^taska-.*\.db\.part(-journal)?$/.test(name) && Date.now() - statSync(path).mtimeMs > 3_600_000) rmSync(path, { force: true });
  }
}

/** Finds a backup by name, in one or both locations. Never follows a path that was typed in. */
export function findBackup(config: Where, name: string): string[] {
  if (basename(name) !== name || !parse(name)) throw new StartupError(`"${name}" is not the name of a backup.`);
  const found = [backupFolder(config), config.backupDir].filter((folder) => folder !== null).map((folder) => join(folder, name)).filter((path) => existsSync(path));
  if (!found.length) throw new StartupError(`There is no backup called ${name}.`);
  return found;
}

/** Every backup that can be found, newest first. */
export function allBackups(config: Where): Backup[] {
  const found = new Map<string, Backup>();
  for (const folder of [backupFolder(config), config.backupDir]) {
    try {
      if (folder) for (const entry of listBackups(folder)) found.set(entry.name, entry);
    } catch {
      // A second disk that can't be read must not get in the way.
    }
  }
  return [...found.values()].sort((a, b) => Temporal.Instant.compare(b.at, a.at));
}
