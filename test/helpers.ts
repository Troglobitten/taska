import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { createApp } from '../server/app.ts';
import { dayOf } from '../server/clock.ts';
import type { Config } from '../server/config.ts';
import { databasePath, migrate, openDatabase } from '../server/db.ts';
import type { Message, Send } from '../server/ntfy.ts';
import { writeSettings } from '../server/settings.ts';
import { newId } from '../server/store.ts';
import type { Changed, Home, Task } from '../shared/api.ts';

export const ZONE = 'Europe/Berlin';

/** Browsers and fetch refuse a few ports, such as 6000. All of those are below 10081. */
export async function freePort(): Promise<number> {
  for (;;) {
    const probe = createServer().listen(0, '127.0.0.1');
    await once(probe, 'listening');
    const { port } = probe.address() as AddressInfo;
    probe.close();
    await once(probe, 'close');
    if (port > 10_080) return port;
  }
}

export function fakeClock(start: string) {
  let now = Temporal.PlainDateTime.from(start).toZonedDateTime(ZONE).toInstant();
  const clock = () => now;
  return Object.assign(clock, {
    set: (local: string) => { now = Temporal.PlainDateTime.from(local).toZonedDateTime(ZONE).toInstant(); },
    add: (duration: Temporal.DurationLike) => { now = now.toZonedDateTimeISO(ZONE).add(duration).toInstant(); },
    today: () => dayOf(now, ZONE),
  });
}
export type FakeClock = ReturnType<typeof fakeClock>;

export function tempDir(): { dir: string; [Symbol.dispose]: () => void } {
  const dir = mkdtempSync(join(tmpdir(), 'taska-test-'));
  return { dir, [Symbol.dispose]: () => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }) };
}

export const configFor = (dataDir: string, extra: Partial<Config> = {}): Config =>
  ({ host: '127.0.0.1', port: 0, dataDir, backupDir: null, baseUrl: null, trustedProxies: [], ...extra });

export async function freshDatabase(dir: string, today = 20_000): Promise<DatabaseSync> {
  const db = openDatabase(databasePath(dir));
  await migrate(db, { today, backup: async () => {} });
  writeSettings(db, { timeZone: ZONE });
  return db;
}

export type Answer = { status: number; body: any; headers: Headers };

/** A whole Taska in memory, with a browser that keeps its cookies. */
export async function startTaska(options: { at?: string; config?: Partial<Config>; signIn?: boolean } = {}) {
  const temp = tempDir();
  const clock = fakeClock(options.at ?? '2026-12-26T10:00');
  const db = await freshDatabase(temp.dir, clock.today());
  const config = configFor(temp.dir, options.config);
  const sent: Message[] = [];
  const ntfy = { fails: null as string | null, topics: [] as string[], /** What happens while a message is on its way. */ meanwhile: null as (() => unknown) | null };
  const send: Send = async ({ topic }, message) => {
    const { fails, meanwhile } = ntfy;
    ntfy.meanwhile = null;
    await meanwhile?.();
    if (fails) throw new Error(fails);
    sent.push(message);
    ntfy.topics.push(topic);
  };
  const remote = { address: '192.168.1.20' };
  const logs: string[] = [];
  const taska = createApp({ db, config, clock, send, remote: () => remote.address, log: (text) => logs.push(text) });
  taska.runBackup('daily');

  const browser = (origin = 'http://taska.test:8275') => {
    const cookies = new Map<string, string>();
    const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Answer> => {
      const response = await taska.app.request(`${origin}${path}`, {
        method,
        headers: {
          host: new URL(origin).host,
          ...(method !== 'GET' && { origin, 'content-type': 'application/json' }),
          cookie: [...cookies].map(([key, value]) => `${key}=${value}`).join('; '),
          ...headers,
        },
        ...(body !== undefined && { body: JSON.stringify(body) }),
      });
      for (const line of response.headers.getSetCookie()) {
        const [, key, value] = /^([^=]+)=([^;]*)/.exec(line)!;
        if (value) cookies.set(key!, value);
        else cookies.delete(key!);
      }
      const text = await response.text();
      return { status: response.status, headers: response.headers, body: /json/.test(response.headers.get('content-type') ?? '') ? JSON.parse(text) : text };
    };
    return { cookies, get: (path: string) => call('GET', path), post: (path: string, body: unknown = {}, headers = {}) => call('POST', path, body, headers), call };
  };

  const phone = browser();
  if (options.signIn !== false) {
    const answer = await phone.post('/api/setup', { code: taska.setupCode, password: 'correct horse', timeZone: ZONE });
    if (answer.status !== 200) throw new Error(JSON.stringify(answer.body));
  }

  const add = async (name: string, every = 4, unit = 'w', left = 9999, extra = {}): Promise<Task> => {
    const { status, body } = await phone.post('/api/tasks', { id: newId(), name, every, unit, left, groupId: null, ...extra });
    if (status !== 200) throw new Error(JSON.stringify(body));
    return find((body as Changed).home, name);
  };
  const task = async (name: string): Promise<Task> => find((await phone.get('/api/home')).body as Home, name);
  return {
    ...taska, db, config, clock, sent, ntfy, remote, logs, browser, phone, add, task, dir: temp.dir,
    done: (id: string, more = {}) => phone.post(`/api/tasks/${id}/done`, { id: newId(), ...more }),
    [Symbol.dispose]: () => { db.close(); temp[Symbol.dispose](); },
  };
}

export function find(home: Home, name: string): Task {
  const task = home.tasks.find((entry) => entry.name === name);
  if (!task) throw new Error(`No task called ${name}`);
  return task;
}

/** What the edit window sends. */
export const editOf = ({ name, every, unit, groupId, notes, message, messageBefore, messageTime, version }: Task) =>
  ({ name, every, unit, groupId, notes, message, messageBefore, messageTime, version });
