/**
 * Starts Taska with made-up tasks in a temporary folder: npm run demo
 * The password is "taska demo". Everything is gone when you stop it.
 */
import { serve } from '@hono/node-server';
import { getConnInfo } from '@hono/node-server/conninfo';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.ts';
import { hashPassword, setPassword } from '../server/auth.ts';
import { systemClock } from '../server/clock.ts';
import { databasePath, migrate, openDatabase } from '../server/db.ts';
import { send } from '../server/ntfy.ts';
import { writeSettings } from '../server/settings.ts';
import { addSamples } from './sample.ts';

const port = Number(process.env.PORT ?? 8276);
const dataDir = mkdtempSync(join(tmpdir(), 'taska-demo-'));
const db = openDatabase(databasePath(dataDir));
await migrate(db, { today: 0, backup: async () => {} });
writeSettings(db, { timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone });
if (process.env.DEMO_EMPTY !== 'yes') addSamples(db, systemClock);
if (process.env.DEMO_SETUP !== 'yes') setPassword(db, await hashPassword('taska demo'), null);
// Pretends to be ntfy, so trying the settings never sends anything to the internet.
const pretend: typeof send = async (connection, message) => {
  if (connection.server.includes('ntfy.sh')) console.log('Not really sent:', message.title, '|', message.text);
  else await send(connection, message);
};
const { app, runBackup, setupCode } = createApp({
  db, clock: systemClock, send: pretend, log: console.log, webDir: join(import.meta.dirname, '../dist'), remote: (c) => getConnInfo(c).remote.address,
  config: { host: '127.0.0.1', port, dataDir, backupDir: null, baseUrl: null, trustedProxies: [] },
});
await runBackup('daily');
const server = serve({ fetch: app.fetch, port, hostname: '127.0.0.1' }, () => console.log(`Taska demo on http://localhost:${port}${process.env.DEMO_SETUP === 'yes' ? `/#${setupCode}` : ', password: taska demo'}`));
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    server.close();
    db.close();
    rmSync(dataDir, { recursive: true, force: true });
    process.exit(0);
  });
}
