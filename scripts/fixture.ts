/** Makes the sample database for the current data version. Run once per release that changes the database. */
import { existsSync, mkdtempSync, copyFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { databasePath, fingerprint, migrate, openDatabase } from '../server/db.ts';
import { migrations } from '../server/migrations.ts';
import { writeSettings } from '../server/settings.ts';
import { newId, Store } from '../server/store.ts';
import { toDay } from '../shared/time.ts';

const target = new URL(`../test/fixtures/v${migrations.length}.db`, import.meta.url);
if (existsSync(target)) throw new Error('This sample exists already. Samples of released versions never change.');
const today = toDay('2026-12-26')!;
const dir = mkdtempSync(join(tmpdir(), 'taska-fixture-'));
const db = openDatabase(databasePath(dir));
await migrate(db, { today, backup: async () => {} });
writeSettings(db, { timeZone: 'Europe/Berlin', ntfy: { server: 'https://ntfy.example.com', topic: 'made-up-topic', token: '', clickUrl: '' } });
const store = new Store(db, () => Temporal.Instant.from('2026-12-26T09:00:00Z'));

const units = ['d', 'w', 'm', 'y'];
for (let i = 0; i < 24; i++) {
  const id = newId();
  store.change(() => store.addTask({ id, name: `Sample ${i} é 🧽`, every: 1 + (i % 5), unit: units[i % 4], left: i, ...(i % 3 ? { newGroup: `Group ${i % 4}` } : { groupId: null }) }));
  for (const ago of i % 6 ? [i, i * 9, i * 30] : []) store.change(() => store.complete(id, { id: newId(), ago }));
  if (i % 7 === 1) store.change(() => store.pause(id));
  if (i % 7 === 2) { store.change(() => store.pause(id)); store.change(() => store.resume(id)); }
  if (i % 8 === 3) store.change(() => store.deleteTask(id));
  if (i % 9 === 4) db.prepare('INSERT INTO mentions VALUES (?, ?, ?)').run(id, today + i, '2026-12-25T08:00:00Z');
}
db.exec("UPDATE pauses SET from_day = from_day - 12 WHERE rowid % 2 = 0; UPDATE completions SET undone_at = recorded_at WHERE rowid % 11 = 0");
writeFileSync(new URL(`../test/fixtures/v${migrations.length}.json`, import.meta.url), JSON.stringify({ today, fingerprint: fingerprint(db, today) }));
db.close();
copyFileSync(databasePath(dir), target);
rmSync(dir, { recursive: true });
