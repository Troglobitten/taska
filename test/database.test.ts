import assert from 'node:assert/strict';
import { copyFileSync, existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { backupFolder, checkBackup, expendable, listBackups, makeBackup, type Backup, type Kind } from '../server/backups.ts';
import { databasePath, fingerprint, lockFolder, migrate, NewerDatabase, openDatabase, schemaVersion, StartupError } from '../server/db.ts';
import { migrations, type Migration } from '../server/migrations.ts';
import { restore } from '../server/restore.ts';
import { readSettings, writeSettings } from '../server/settings.ts';
import { Store, newId } from '../server/store.ts';
import { configFor, fakeClock, freshDatabase, tempDir } from './helpers.ts';

const clock = fakeClock('2026-12-26T10:00');
const today = clock.today();

async function filled(dir: string) {
  const db = await freshDatabase(dir, today);
  const store = new Store(db, clock);
  const ids = Array.from({ length: 5 }, (_, index) => {
    const id = newId();
    store.change(() => store.addTask({ id, name: `Task ${index}`, every: index + 1, unit: 'w', left: 3, newGroup: 'Kitchen' }));
    for (const ago of [40, 20, index]) store.change(() => store.complete(id, { id: newId(), ago }));
    return id;
  });
  store.change(() => store.pause(ids[0]!));
  store.change(() => store.deleteTask(ids[1]!));
  return { db, store, ids };
}
const count = (db: DatabaseSync, table: string) => (db.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n;

/** The way SQLite wants a table changed: build a new one, copy, drop the old one. */
const rebuild = (copy = 'SELECT * FROM tasks'): Migration => ({
  name: 'test: rebuild tasks',
  run: (db) => {
    const sql = (db.prepare("SELECT sql FROM sqlite_master WHERE name = 'tasks'").get() as { sql: string }).sql;
    db.exec(`${sql.replace('CREATE TABLE tasks', 'CREATE TABLE new_tasks')}; INSERT INTO new_tasks ${copy}; DROP TABLE tasks; ALTER TABLE new_tasks RENAME TO tasks;`);
  },
});

test('an update that rebuilds a table keeps every task, its history and its time left', async () => {
  using temp = tempDir();
  const { db } = await filled(temp.dir);
  const before = fingerprint(db, today);
  let backups = 0;
  await migrate(db, { today, backup: async () => { backups++; }, migrations: [...migrations, rebuild()] });
  assert.equal(backups, 1);
  assert.equal(schemaVersion(db), migrations.length + 1);
  assert.equal(fingerprint(db, today), before);
  assert.equal(count(db, 'completions'), 15);
  assert.equal((db.prepare('PRAGMA foreign_keys').get() as { foreign_keys: number }).foreign_keys, 1);
  db.close();
});

for (const [name, bad] of Object.entries<Migration>({
  'loses a task': rebuild("SELECT * FROM tasks WHERE name <> 'Task 3'"),
  'loses history': { name: 'test', run: (db) => db.exec('DELETE FROM completions WHERE rowid = 1') },
  'changes a rhythm': { name: 'test', run: (db) => db.exec("UPDATE tasks SET every = every + 1 WHERE name = 'Task 4'") },
  'crashes halfway': { name: 'test', run: (db) => db.exec("UPDATE tasks SET name = 'x'; SELECT * FROM nowhere;") },
})) {
  test(`an update that ${name} changes nothing at all`, async () => {
    using temp = tempDir();
    const { db } = await filled(temp.dir);
    const before = fingerprint(db, today) + count(db, 'completions');
    await assert.rejects(migrate(db, { today, backup: async () => {}, migrations: [...migrations, bad] }));
    assert.equal(fingerprint(db, today) + count(db, 'completions'), before);
    assert.equal(schemaVersion(db), migrations.length);
    assert.equal((db.prepare('SELECT name FROM tasks ORDER BY name LIMIT 1').get() as { name: string }).name, 'Task 0');
    db.close();
  });
}

test('no backup, no update', async () => {
  using temp = tempDir();
  const { db } = await filled(temp.dir);
  let ran = false;
  await assert.rejects(migrate(db, { today, backup: async () => { throw new Error('disk full'); }, migrations: [...migrations, { name: 'test', run: () => { ran = true; } }] }), /disk full/);
  assert.ok(!ran);
  db.close();
});

test('an older Taska refuses newer data, and anything that is not Taska', async () => {
  using temp = tempDir();
  const { db } = await filled(temp.dir);
  db.exec('PRAGMA user_version = 99');
  await assert.rejects(migrate(db, { today, backup: async () => {} }), (error) => error instanceof NewerDatabase && error.found === 99);
  db.close();
  const other = new DatabaseSync(join(temp.dir, 'other.db'));
  other.exec('CREATE TABLE photos (id)');
  await assert.rejects(migrate(other, { today, backup: async () => {} }), StartupError);
  other.close();
});

test('the sample of every released version updates correctly', async () => {
  const samples = readdirSync(new URL('./fixtures/', import.meta.url)).filter((name) => /^v\d+\.db$/.test(name));
  assert.ok(samples.length >= 1);
  for (const name of samples) {
    using temp = tempDir();
    const path = databasePath(temp.dir);
    copyFileSync(new URL(`./fixtures/${name}`, import.meta.url), path);
    const expected = JSON.parse(readFileSync(new URL(`./fixtures/${name.replace('.db', '.json')}`, import.meta.url), 'utf8'));
    const db = openDatabase(path);
    await migrate(db, { today: expected.today, backup: async () => {} });
    assert.equal(schemaVersion(db), migrations.length);
    assert.equal(fingerprint(db, expected.today), expected.fingerprint, name);
    db.close();
  }
});

test('a backup is a complete, checked copy and also goes to the second location', async () => {
  using temp = tempDir();
  using disk = tempDir();
  const { db } = await filled(temp.dir);
  const { name, secondError } = await makeBackup(db, configFor(temp.dir, { backupDir: disk.dir }), 'daily', clock);
  assert.equal(secondError, null);
  assert.equal(name, 'taska-2026-12-26T090000Z-daily-v1.db');
  for (const folder of [backupFolder({ dataDir: temp.dir }), disk.dir]) {
    assert.deepEqual(readdirSync(folder), [name]);
    checkBackup(join(folder, name));
    const copy = openDatabase(join(folder, name), { readOnly: true });
    assert.equal(fingerprint(copy, today), fingerprint(db, today));
    copy.close();
  }
  db.close();
});

test('a broken second location does not stop the first', async () => {
  using temp = tempDir();
  const { db } = await filled(temp.dir);
  writeFileSync(join(temp.dir, 'file'), '');
  const { name, secondError } = await makeBackup(db, configFor(temp.dir, { backupDir: join(temp.dir, 'file', 'x') }), 'daily', clock);
  assert.ok(secondError);
  assert.equal(listBackups(backupFolder({ dataDir: temp.dir }))[0]!.name, name);
  db.close();
});

test('7 daily and 4 weekly backups stay, and all from before an update', () => {
  const start = Temporal.Instant.from('2026-12-26T02:10:00Z');
  const make = (days: number, kind: Kind = 'daily'): Backup => ({ name: `${kind}${days}`, at: start.subtract({ hours: 24 * days }), kind, version: 1 });
  // Run it day after day, the way it really happens.
  let kept: Backup[] = [make(200, 'before-update'), make(150, 'before-update')];
  for (let ago = 100; ago >= 0; ago--) {
    kept = [make(ago), ...kept];
    const gone = new Set(expendable(kept));
    kept = kept.filter((entry) => !gone.has(entry));
  }
  const daily = kept.filter(({ kind }) => kind === 'daily').map(({ name }) => Number(name.slice(5)));
  assert.deepEqual(daily.slice(0, 7), [0, 1, 2, 3, 4, 5, 6]);
  assert.ok(daily.at(-1)! >= 19 && daily.at(-1)! <= 27, `oldest is ${daily.at(-1)} days old`);
  assert.ok(daily.length >= 9 && daily.length <= 11);
  assert.equal(kept.filter(({ kind }) => kind === 'before-update').length, 2);
});

test('restoring saves the current state, keeps the password and signs everyone out', async () => {
  using temp = tempDir();
  const config = configFor(temp.dir);
  const { db, store, ids } = await filled(temp.dir);
  writeSettings(db, { password: 'old' });
  const then = fingerprint(db, today);
  const { name } = await makeBackup(db, config, 'daily', clock);
  store.change(() => store.deleteTask(ids[2]!));
  writeSettings(db, { password: 'new' });
  db.exec("INSERT INTO sessions VALUES ('a', 'Phone', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z', '2027-01-01T00:00:00Z')");
  const now = fingerprint(db, today);
  db.close();

  clock.add({ minutes: 5 });
  const { saved, setAside, keptPassword } = await restore(config, name, clock);
  assert.ok(saved && !setAside && keptPassword);
  const after = openDatabase(databasePath(temp.dir));
  assert.equal(fingerprint(after, today), then);
  assert.equal(readSettings(after).password, 'new');
  assert.equal(count(after, 'sessions'), 0);
  after.close();

  // And back again.
  clock.add({ minutes: 5 });
  await restore(config, saved, clock);
  const back = openDatabase(databasePath(temp.dir));
  assert.equal(fingerprint(back, today), now);
  back.close();
});

test('restoring over a damaged database sets it aside untouched', async () => {
  using temp = tempDir();
  const config = configFor(temp.dir);
  const { db } = await filled(temp.dir);
  const expected = fingerprint(db, today);
  const { name } = await makeBackup(db, config, 'daily', clock);
  db.close();
  const broken = readFileSync(databasePath(temp.dir)).fill(7, 100, 9000);
  writeFileSync(databasePath(temp.dir), broken);
  const { saved, setAside, keptPassword } = await restore(config, name, clock);
  assert.ok(!saved && setAside && !keptPassword);
  assert.deepEqual(readFileSync(join(temp.dir, setAside)), broken);
  const after = openDatabase(databasePath(temp.dir));
  assert.equal(fingerprint(after, today), expected);
  after.close();
});

test('restore only takes the name of a real, undamaged backup', async () => {
  using temp = tempDir();
  const config = configFor(temp.dir);
  const { db } = await filled(temp.dir);
  const { name } = await makeBackup(db, config, 'daily', clock);
  db.close();
  for (const wrong of ['../taska.db', 'taska.db', name.replace('26', '25'), `../backups/${name}`]) await assert.rejects(restore(config, wrong, clock), StartupError);
  const path = join(backupFolder(config), name);
  writeFileSync(path, readFileSync(path).fill(7, 5000, 9000));
  const before = readFileSync(databasePath(temp.dir));
  await assert.rejects(restore(config, name, clock));
  assert.deepEqual(readFileSync(databasePath(temp.dir)), before);
  assert.ok(!existsSync(`${databasePath(temp.dir)}.new`));
});

test('only one Taska per data folder', () => {
  using temp = tempDir();
  const unlock = lockFolder(temp.dir);
  assert.throws(() => lockFolder(temp.dir), /already running/);
  unlock();
  lockFolder(temp.dir)();
});
