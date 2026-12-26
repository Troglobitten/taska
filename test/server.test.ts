import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { backupFolder, listBackups } from '../server/backups.ts';
import { openDatabase, databasePath, verify } from '../server/db.ts';
import { newId } from '../server/store.ts';
import { freePort, tempDir } from './helpers.ts';

/* The real program, started the way it runs at home. */

const MAIN = fileURLToPath(new URL('../server/main.ts', import.meta.url));

/** Also when a test fails halfway, nothing keeps running. */
const running = new Set<ChildProcess>();
let lastOutput = () => '';
afterEach(async () => { for (const child of running) await kill(child); running.clear(); });

async function run(dir: string, port: number, args: string[] = [], input = '') {
  const child = spawn(process.execPath, [MAIN, ...args], { env: { ...process.env, TASKA_DATA_DIR: dir, PORT: String(port), HOST: '127.0.0.1' }, stdio: ['pipe', 'pipe', 'pipe'] });
  running.add(child);
  let output = '';
  lastOutput = () => `${output || 'no output'} (exit code ${child.exitCode})`;
  child.stdout.on('data', (chunk) => { output += chunk; });
  child.stderr.on('data', (chunk) => { output += chunk; });
  child.stdin.end(input);
  if (args.length) {
    const [code] = await once(child, 'exit');
    return { child, code: code as number, output: () => output };
  }
  return { child, code: 0, output: () => output };
}

async function up(port: number, path = '/healthz') {
  for (let i = 0; i < 200; i++) {
    const response = await fetch(`http://127.0.0.1:${port}${path}`).catch(() => null);
    if (response) return response;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`The server did not start. ${lastOutput()}`);
}

const kill = async (child: ChildProcess) => {
  if (child.exitCode !== null || child.signalCode) return;
  const gone = once(child, 'exit');
  child.kill('SIGKILL');
  await gone;
};

function client(port: number) {
  let cookie = '';
  const origin = `http://127.0.0.1:${port}`;
  return async (path: string, body?: unknown) => {
    const response = await fetch(origin + path, { method: body ? 'POST' : 'GET', headers: { cookie, origin, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
    const set = response.headers.getSetCookie().map((line) => line.split(';')[0]);
    if (set.length) cookie = set.join('; ');
    return { status: response.status, body: await response.json() as any };
  };
}

test('what was saved survives pulling the plug, again and again', async () => {
  using temp = tempDir();
  const port = await freePort();
  let server = await run(temp.dir, port);
  await up(port);
  const code = /first start is (\S+)/.exec(server.output())![1];
  const call = client(port);
  assert.equal((await call('/api/setup', { code, password: 'correct horse', timeZone: 'UTC' })).status, 200);
  const saved = new Set<string>();
  for (let round = 0; round < 4; round++) {
    let open = true;
    const writers = Array.from({ length: 4 }, async () => {
      while (open) {
        const id = newId();
        const answer = await call('/api/tasks', { id, name: id, every: 1, unit: 'w', left: 1, groupId: null }).catch(() => null);
        if (answer?.status === 200) saved.add(id);
      }
    });
    await new Promise((resolve) => setTimeout(resolve, 250 + 90 * round));
    await kill(server.child);
    open = false;
    await Promise.all(writers);
    server = await run(temp.dir, port);
    await up(port);
    const found = new Set((await call('/api/home')).body.tasks.map((task: { id: string }) => task.id));
    for (const id of saved) assert.ok(found.has(id), 'A saved task disappeared');
  }
  assert.ok(saved.size > 20, `only ${saved.size} tasks`);
  await kill(server.child);
  const db = openDatabase(databasePath(temp.dir));
  verify(db);
  db.close();
});

test('commands: a new password while it runs, a restore only when it does not', async () => {
  using temp = tempDir();
  const port = await freePort();
  const server = await run(temp.dir, port);
  await up(port);
  const call = client(port);
  await call('/api/setup', { code: /first start is (\S+)/.exec(server.output())![1], password: 'correct horse', timeZone: 'UTC' });

  const second = await run(temp.dir, await freePort());
  const response = await fetch(`http://127.0.0.1:${port}/healthz`);
  assert.equal(response.status, 200);
  await once(second.child, 'exit');
  assert.match(second.output(), /already running/);

  const [password, short, list, refused] = await Promise.all([
    run(temp.dir, 0, ['password'], 'battery staple\n'), run(temp.dir, 0, ['password'], 'x\n'), run(temp.dir, 0, ['backups']), run(temp.dir, 0, ['restore', 'taska-2026-01-01T000000Z-daily-v1.db']),
  ]);
  assert.equal(password.code, 0, password.output());
  assert.ok(!password.output().includes('battery staple'));
  assert.equal(short.code, 1);
  assert.match(list.output(), /1 backup\n/);
  assert.match(refused.output(), /Stop it first/);
  assert.equal((await call('/api/home')).status, 401);
  assert.equal((await call('/api/sign-in', { password: 'battery staple' })).status, 200);

  await kill(server.child);
  const [{ name } = { name: '' }] = listBackups(backupFolder({ dataDir: temp.dir }));
  const restored = await run(temp.dir, 0, ['restore', name]);
  assert.equal(restored.code, 0, restored.output());
  assert.match(restored.output(), /password stays/);
});

test('when the data is from a newer version there is a page that explains it', async () => {
  using temp = tempDir();
  const db = openDatabase(databasePath(temp.dir));
  db.exec('CREATE TABLE x (y); PRAGMA user_version = 99; PRAGMA application_id = 0x7461736b');
  db.close();
  const before = readFileSync(databasePath(temp.dir));
  const port = await freePort();
  const server = await run(temp.dir, port);
  const response = await up(port, '/');
  const page = await response.text();
  assert.equal(response.status, 503);
  assert.match(page, /newer version of Taska/);
  assert.ok(!page.includes(temp.dir));
  assert.deepEqual(readFileSync(databasePath(temp.dir)), before);
  await kill(server.child);
  writeFileSync(join(temp.dir, 'taska.db'), 'this is not a database, but it is long enough to look at');
  const broken = await run(temp.dir, port);
  assert.match(await (await up(port, '/')).text(), /could not open its data/);
  await kill(broken.child);
});

test('when the database disappears, Taska points to the backups instead of starting empty', async () => {
  using temp = tempDir();
  const port = await freePort();
  const first = await run(temp.dir, port);
  await up(port);
  await kill(first.child);
  const path = databasePath(temp.dir);
  renameSync(path, join(temp.dir, 'elsewhere'));
  const [{ name } = { name: '' }] = listBackups(backupFolder({ dataDir: temp.dir }));
  for (const problem of ['missing', 'empty']) {
    if (problem === 'empty') writeFileSync(path, '');
    const server = await run(temp.dir, port);
    const page = await (await up(port, '/')).text();
    assert.match(page, new RegExp(`The database is ${problem}, but there are backups`));
    assert.ok(page.includes(name));
    await kill(server.child);
  }
  rmSync(path);
  assert.equal((await run(temp.dir, 0, ['restore', name])).code, 0);
  const again = await run(temp.dir, port);
  assert.equal((await up(port)).status, 200);
  await kill(again.child);
});

test('a second backup location that does not work is reported at the start', async () => {
  using temp = tempDir();
  writeFileSync(join(temp.dir, 'file'), '');
  const port = await freePort();
  process.env.TASKA_BACKUP_DIR = join(temp.dir, 'file', 'x');
  const server = await run(temp.dir, port);
  delete process.env.TASKA_BACKUP_DIR;
  await up(port);
  assert.match(server.output(), /second location failed/);
  await kill(server.child);
});

test('when nothing can be written, Taska keeps running and recovers by itself', async () => {
  using temp = tempDir();
  const port = await freePort();
  const first = await run(temp.dir, port);
  await up(port);
  await kill(first.child);
  const path = databasePath(temp.dir);
  chmodSync(path, 0o444);
  process.env.TASKA_BACKUP_DIR = join(temp.dir, 'taska.db', 'x');
  const server = await run(temp.dir, port);
  delete process.env.TASKA_BACKUP_DIR;
  await up(port);
  for (let i = 0; i < 40 && !/could not be checked/.test(server.output()); i++) await new Promise((resolve) => setTimeout(resolve, 50));
  // An administrator may write anyway, and then there is nothing to report.
  if (process.getuid?.() !== 0) assert.match(server.output(), /could not be checked/);
  assert.equal((await fetch(`http://127.0.0.1:${port}/healthz`)).status, 200);
  assert.equal(server.child.exitCode, null);
  chmodSync(path, 0o644);
  if (process.platform !== 'win32') {
    const gone = once(server.child, 'exit');
    server.child.kill('SIGTERM');
    assert.deepEqual(await gone, [0, null]);
  }
  await kill(server.child);
});
