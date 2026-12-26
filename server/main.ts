import { serve } from '@hono/node-server';
import { getConnInfo } from '@hono/node-server/conninfo';
import { existsSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { createServer, type Server } from 'node:http';
import { fileURLToPath } from 'node:url';
import type { DatabaseSync } from 'node:sqlite';
import { createApp } from './app.ts';
import { backupFolder, listBackups, makeBackup } from './backups.ts';
import { runCommand } from './cli.ts';
import { dayOf, systemClock } from './clock.ts';
import { readConfig, VERSION, type Config } from './config.ts';
import { databasePath, lockFolder, migrate, NewerDatabase, openDatabase, prepareFolder, StartupError, verify } from './db.ts';
import { send } from './ntfy.ts';
import { readSettings, writeSettings } from './settings.ts';

const clock = systemClock;
const log = (text: string) => console.log(`${clock().toString({ smallestUnit: 'second' })}  ${text}`);

async function start(config: Config): Promise<void> {
  prepareFolder(config.dataDir, 'data folder');
  const unlock = lockFolder(config.dataDir);
  let db: DatabaseSync | null = null;
  try {
    db = await prepareDatabase(config);
  } catch (error) {
    // Restarting over and over helps nobody. Stay up and tell what happened.
    db?.close();
    unlock();
    return explain(config, error as Error);
  }
  const open = db;

  const webDir = fileURLToPath(new URL('../dist', import.meta.url));
  const { app, messenger, setupCode, runBackup } = createApp({ db: open, config, clock, send, log, webDir, remote: (c) => getConnInfo(c).remote.address });
  const server = serve({ fetch: app.fetch, port: config.port, hostname: config.host }, ({ port }) => {
    log(`Taska ${VERSION} is running. Your data is in ${config.dataDir}`);
    // Inside a container the addresses and the port are not the ones you use from outside.
    const inContainer = existsSync('/.dockerenv') || existsSync('/run/.containerenv');
    const local = config.baseUrl ?? (inContainer ? null : `http://localhost:${port}`);
    if (local) for (const address of config.baseUrl ? [local] : [local, ...(config.host === '0.0.0.0' ? homeAddresses() : []).map((ip) => `http://${ip}:${port}`)]) log(`  ${address}`);
    if (!readSettings(open).password) {
      log('');
      log(`  Welcome! To set a password, open ${local ? `${local}/#${setupCode}` : 'Taska in your browser'}`);
      log(`  The code for the first start is ${setupCode}`);
      log('');
    }
  }) as Server;
  server.on('error', (error: NodeJS.ErrnoException) => {
    log(error.code === 'EADDRINUSE' ? `Port ${config.port} is already in use. Choose another one with PORT.` : `Taska could not start: ${error.message}`);
    process.exit(1);
  });

  let backing = false;
  const everySoOften = async () => {
    const { timeZone } = readSettings(open);
    const last = listBackups(backupFolder(config)).find(({ kind }) => kind === 'daily');
    if (!backing && (!last || dayOf(last.at, timeZone) !== dayOf(clock(), timeZone))) {
      backing = true;
      await runBackup('daily').catch((error: Error) => {
        const text = error.message;
        if (readSettings(open).backupError !== text) log(`The backup failed: ${text}`);
        writeSettings(open, { backupError: text });
      }).finally(() => { backing = false; });
    }
    await messenger.check();
  };
  const tick = () => everySoOften().catch((error: Error) => log(`Background work failed: ${error.message}`));
  const timer = setInterval(tick, 20_000);
  void tick();

  let stopping = false;
  const stop = () => {
    if (stopping) return;
    stopping = true;
    clearInterval(timer);
    const finish = () => {
      open.close();
      unlock();
      process.exit(0);
    };
    server.close(finish);
    server.closeIdleConnections();
    setTimeout(finish, 3000).unref();
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

async function prepareDatabase(config: Config): Promise<DatabaseSync> {
  const db = openDatabase(databasePath(config.dataDir));
  try {
    const today = dayOf(clock(), safeTimeZone(db));
    await migrate(db, {
      today, log,
      backup: async (from) => {
        const { name } = await makeBackup(db, config, 'before-update', clock);
        log(`Made a backup before updating from data version ${from}: ${name}`);
      },
    });
    verify(db);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

/** An older database may not have this table yet. */
function safeTimeZone(db: DatabaseSync): string {
  try {
    return readSettings(db).timeZone;
  } catch {
    return 'UTC';
  }
}

/** A page instead of a crash: what happened, that the data is safe, and how to go on. */
function explain(config: Config, error: Error): void {
  const what = error instanceof StartupError ? error.message : `Taska could not open its data: ${error.message}`;
  const backups = listBackups(backupFolder(config));
  const advice = ['Nothing was changed.'];
  if (error instanceof NewerDatabase) {
    const fitting = backups.find(({ version }) => version <= error.known);
    advice.push('The easiest way out is to start the newer version of Taska again.');
    if (fitting) advice.push(`To stay on this version, restore the backup ${fitting.name}. You lose what was entered after ${fitting.at.toString()}.`);
  } else if (!(error instanceof StartupError)) {
    advice.push(backups[0] ? `You can go back to the version you had before, or restore a backup. The newest is ${backups[0].name}.` : 'You can go back to the version you had before.');
  }
  advice.push('How to restore a backup: see "Restore a backup" on https://github.com/Troglobitten/taska');
  log(what);
  advice.forEach((line) => log(line));

  const escape = (text: string) => text.replaceAll(config.dataDir, 'the data folder').replace(/[&<>"]/g, (char) => `&#${char.charCodeAt(0)};`);
  const page = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Taska can't start</title>
<style>:root{color-scheme:light dark}body{font:17px/1.6 system-ui,sans-serif;max-width:36em;margin:12vh auto;padding:0 20px;overflow-wrap:anywhere}</style>
<h1>Taska can't start</h1><p>${escape(what)}</p>${advice.map((line) => `<p>${escape(line)}</p>`).join('')}</html>`;
  const server = createServer((_, response) => {
    response.writeHead(503, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'" });
    response.end(page);
  });
  server.on('error', () => process.exit(1));
  server.listen(config.port, config.host);
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => process.exit(0));
}

/** Where phones at home can find Taska. Skips the networks that virtual machines and containers make for themselves. */
const homeAddresses = () => Object.entries(networkInterfaces())
  .filter(([name]) => !/virtual|vethernet|vmware|vbox|docker|wsl|^br-|^veth/i.test(name))
  .flatMap(([, entries]) => entries ?? [])
  .filter(({ family, internal, address }) => family === 'IPv4' && !internal && /^(192\.168|10|172\.(1[6-9]|2\d|3[01]))\./.test(address))
  .map(({ address }) => address);

// Only Taska itself may read what it writes.
process.umask(0o077);

try {
  const config = readConfig();
  const [command, ...rest] = process.argv.slice(2);
  if (command) process.exitCode = await runCommand(command, rest, config, clock);
  else await start(config);
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
}
