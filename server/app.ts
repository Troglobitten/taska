import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import { createMiddleware } from 'hono/factory';
import { secureHeaders } from 'hono/secure-headers';
import type { DatabaseSync } from 'node:sqlite';
import { BlockList, isIP } from 'node:net';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { extname, join, relative, sep } from 'node:path';
import { gzipSync } from 'node:zlib';
import type { Changed, Home, Notice, Problem, Session, SettingsPage } from '../shared/api.ts';
import { toIso } from '../shared/time.ts';
import { checkNewPassword, deviceName, Guard, hashPassword, makeSetupCode, matchesPassword, matchesSetupCode, readDevice, Sessions, SESSION_DAYS, setPassword, signDevice, TooFast } from './auth.ts';
import { backupFolder, copyToSecond, listBackups, makeBackup } from './backups.ts';
import { isTimeZone, type Clock } from './clock.ts';
import { VERSION, type Config } from './config.ts';
import { asBody, readLine, readText, Refused } from './errors.ts';
import { keepsFailing, Messenger } from './messages.ts';
import { readConnection, readMessageSettings, suggestTopic, type Send } from './ntfy.ts';
import { readSettings, writeSettings } from './settings.ts';
import { Store, newId, type Change } from './store.ts';
import { exportAll, importAll, readFile } from './transfer.ts';

export type Remote = (c: Context) => string | undefined;
export type Options = { db: DatabaseSync; config: Config; clock: Clock; send: Send; remote: Remote; webDir?: string; log?: (text: string) => void; guard?: Guard };
type Env = { Variables: { session: string } };

const DAY = 86_400;

export function createApp({ db, config, clock, send, remote, webDir, log = () => {}, guard = new Guard() }: Options) {
  const app = new Hono<Env>();
  const store = new Store(db, clock);
  const sessions = new Sessions(db, clock);
  const messenger = new Messenger(store, send, log);
  const setupCode = makeSetupCode();
  const origin = makeOrigin(config, remote);

  /* ---- before anything else ---- */

  app.use(secureHeaders({
    contentSecurityPolicy: {
      defaultSrc: ["'self'"], imgSrc: ["'self'", 'data:'], objectSrc: ["'none'"], baseUri: ["'none'"], formAction: ["'self'"], frameAncestors: ["'none'"],
    },
    referrerPolicy: 'no-referrer',
    xFrameOptions: 'DENY',
    crossOriginResourcePolicy: 'same-origin',
    // Whether a whole domain is HTTPS only is up to the proxy in front of Taska.
    strictTransportSecurity: false,
  }));

  app.get('/healthz', (c) => c.text(db.prepare('SELECT 1').get() ? 'ok' : 'failed'));

  app.use('/api/*', async (c, next) => {
    c.header('cache-control', 'no-store');
    // Other websites you have open can't press buttons here.
    if (c.req.method !== 'GET' && c.req.method !== 'HEAD') {
      const from = c.req.header('origin');
      const { expected } = origin(c);
      if (from !== expected) throw new Refused(403, from && from !== 'null' ? wrongAddress(from, expected, config) : 'Taska only accepts changes from its own pages.');
    }
    await next();
  });
  const small = bodyLimit({ maxSize: 64 * 1024, onError: () => { throw new Refused(413, 'That is too much text.'); } });
  const large = bodyLimit({ maxSize: 10 * 1024 * 1024, onError: () => { throw new Refused(413, 'This file is too big to be a Taska export.'); } });
  app.use('/api/*', (c, next) => (c.req.path === '/api/import' ? large : small)(c, next));

  const read = async (c: Context) => {
    try {
      return asBody(await c.req.json());
    } catch (error) {
      if (error instanceof Refused) throw error;
      throw new Refused(400, 'Taska did not understand that request.');
    }
  };

  /* ---- signing in ---- */

  const names = (secure: boolean) => ({ session: secure ? '__Host-taska' : 'taska', device: secure ? '__Host-taska-device' : 'taska-device' });
  const cookie = (secure: boolean, days: number) => ({ httpOnly: true, secure, sameSite: 'Lax', path: '/', maxAge: days * DAY } as const);

  const signIn = (c: Context) => {
    const { secure } = origin(c);
    const name = names(secure);
    const { secret } = readSettings(db);
    setCookie(c, name.session, sessions.start(deviceName(c.req.header('user-agent') ?? '')), cookie(secure, SESSION_DAYS));
    const device = readDevice(getCookie(c, name.device), secret) ?? newId();
    setCookie(c, name.device, signDevice(device, secret), cookie(secure, 365));
  };
  /** Whose tries are counted together. */
  const who = (c: Context) => {
    const { secure, ip } = origin(c);
    const device = readDevice(getCookie(c, names(secure).device), readSettings(db).secret);
    return device ? `device ${device}` : `address ${homeNetwork(ip)}`;
  };
  const currentSession = (c: Context) => {
    const { secure } = origin(c);
    const name = names(secure).session;
    const value = getCookie(c, name);
    const found = sessions.find(value);
    if (found?.renewed) setCookie(c, name, value!, cookie(secure, SESSION_DAYS));
    return found?.id ?? null;
  };

  app.get('/api/session', (c) => {
    const stage = !readSettings(db).password ? 'setup' : currentSession(c) ? 'ready' : 'sign-in';
    return c.json<Session>({ stage });
  });

  app.post('/api/setup', async (c) => {
    const body = await read(c);
    if (readSettings(db).password) throw new Refused(409, 'Taska already has a password. Reload this page to sign in.');
    const right = await guard.attempt(who(c), async () => matchesSetupCode(body.code, setupCode) || null);
    if (!right) throw new Refused(400, 'That is not the code. You find it in the log of the server, and it is new after every restart.', 'code');
    const password = checkNewPassword(body.password);
    const { timeZone } = body;
    if (!isTimeZone(timeZone)) throw new Refused(400, 'Pick your time zone.', 'timeZone');
    const hash = await hashPassword(password);
    if (readSettings(db).password) throw new Refused(409, 'Taska already has a password. Reload this page to sign in.');
    writeSettings(db, { timeZone });
    setPassword(db, hash, null);
    signIn(c);
    log('Taska has a password now.');
    return c.json<Session>({ stage: 'ready' });
  });

  app.post('/api/sign-in', async (c) => {
    const body = await read(c);
    const { password } = readSettings(db);
    if (!password) throw new Refused(409, 'Taska has no password yet. Reload this page.');
    const typed = typeof body.password === 'string' ? body.password.slice(0, 1000) : '';
    if (!(await guard.attempt(who(c), async () => (await matchesPassword(typed, password)) || null))) throw new Refused(401, 'That is not the password.', 'password');
    // Checking takes a moment. If the password was changed meanwhile, this one is the old one.
    if (readSettings(db).password !== password) throw new Refused(401, 'The password was just changed. Use the new one.', 'password');
    signIn(c);
    return c.json<Session>({ stage: 'ready' });
  });

  const signedIn = createMiddleware<Env>(async (c, next) => {
    const session = currentSession(c);
    if (!session) throw new Refused(401, 'You are signed out.');
    c.set('session', session);
    await next();
  });
  app.use('/api/*', signedIn);

  app.post('/api/sign-out', (c) => {
    sessions.end(c.get('session'));
    const { secure } = origin(c);
    deleteCookie(c, names(secure).session, { path: '/', secure });
    return c.json({});
  });

  /* ---- the cards ---- */

  const notices = (): Notice[] => {
    const settings = readSettings(db);
    const now = clock();
    const found: Notice[] = [];
    // One that seems to come from the future says nothing: the clock was wrong when it was made.
    const newest = listBackups(backupFolder(config)).find(({ at }) => now.since(at).total('hours') > -1)?.at;
    if (!newest || now.since(newest).total('hours') > 48) {
      found.push({ id: 'backup', text: `${newest ? 'The last good backup is more than two days old' : 'There is no good backup yet'}${settings.backupError ? `: ${settings.backupError}` : '.'}` });
    }
    if (config.backupDir && settings.secondBackupError) found.push({ id: 'second-backup', text: 'The backup to the second location does not work.' });
    if (keepsFailing(settings, now)) found.push({ id: 'messages', text: `Phone messages don't get through. ${settings.messageError!.text}` });
    return found;
  };
  const home = (): Home => {
    const today = store.today();
    return { today: toIso(today), tasks: store.tasks(today), groups: store.groups(), notices: notices(), trash: store.trash().length, version: VERSION, connected: readSettings(db).ntfy !== null };
  };
  const answer = (c: Context, work: () => Change) => {
    const { ticket, taskId, already } = store.change(work);
    return c.json<Changed>({ home: home(), undo: ticket, taskId, ...(already && { already }) });
  };

  app.get('/api/home', (c) => c.json(home()));
  app.post('/api/tasks', async (c) => { const body = await read(c); return answer(c, () => store.addTask(body)); });
  app.post('/api/tasks/:id', async (c) => { const body = await read(c); return answer(c, () => store.editTask(c.req.param('id'), body)); });
  app.post('/api/tasks/:id/done', async (c) => { const body = await read(c); return answer(c, () => store.complete(c.req.param('id'), body)); });
  app.post('/api/tasks/:id/pause', (c) => answer(c, () => store.pause(c.req.param('id'))));
  app.post('/api/tasks/:id/resume', (c) => answer(c, () => store.resume(c.req.param('id'))));
  app.post('/api/tasks/:id/delete', (c) => answer(c, () => store.deleteTask(c.req.param('id'))));
  app.post('/api/tasks/:id/restore', (c) => answer(c, () => store.restoreTask(c.req.param('id'))));
  app.get('/api/tasks/:id/history', (c) => c.json(store.history(c.req.param('id'))));
  app.post('/api/tasks/:id/history/remove', async (c) => { const body = await read(c); return answer(c, () => store.removeDay(c.req.param('id'), body)); });
  app.post('/api/groups/:id', async (c) => { const body = await read(c); return answer(c, () => store.renameGroup(c.req.param('id'), body)); });
  app.post('/api/groups/:id/delete', (c) => answer(c, () => store.deleteGroup(c.req.param('id'))));
  app.get('/api/trash', (c) => c.json(store.trash()));
  app.post('/api/trash/empty', async (c) => { const body = await read(c); return answer(c, () => store.emptyTrash(body)); });
  app.post('/api/undo', async (c) => {
    store.undo(readText(await read(c), 'ticket', 40));
    return c.json<Changed>({ home: home(), undo: null, taskId: null });
  });

  /* ---- settings ---- */

  const settingsPage = (c: Context<Env>): SettingsPage => {
    const settings = readSettings(db);
    const { timeZone, daily, dailyTime, days, mention, hideNames, ntfy, messageError } = settings;
    const backups = listBackups(backupFolder(config));
    return {
      timeZone,
      messages: { daily, dailyTime, days, mention, hideNames },
      connection: ntfy && { server: ntfy.server, topic: ntfy.topic, clickUrl: ntfy.clickUrl, hasToken: ntfy.token !== '', error: messageError?.text ?? null },
      suggestedTopic: suggestTopic(),
      baseUrl: config.baseUrl,
      backups: { last: backups[0]?.at.toString() ?? null, folder: backupFolder(config), count: backups.length, second: !config.backupDir ? 'off' : settings.secondBackupError ? 'failing' : 'ok' },
      devices: sessions.list(c.get('session')),
    };
  };

  app.get('/api/settings', (c) => c.json(settingsPage(c)));

  app.post('/api/settings/messages', async (c) => {
    // Forgetting what was dealt with today is safe: only a time that is still to come counts from here on.
    writeSettings(db, { ...readMessageSettings(await read(c)), messagesFrom: clock().toString(), dailyHandled: null });
    return c.json(settingsPage(c));
  });

  /** Sends a test first. Only a connection that works is saved. */
  app.post('/api/settings/connection', async (c) => {
    const connection = readConnection(await read(c), readSettings(db).ntfy);
    await send(connection, { title: 'Taska', text: 'It works. This is where your messages will arrive.' });
    writeSettings(db, { ntfy: connection, messageError: null, messagesFrom: clock().toString() });
    messenger.startFresh();
    return c.json(settingsPage(c));
  });
  app.post('/api/settings/connection/remove', (c) => {
    writeSettings(db, { ntfy: null, messageError: null });
    return c.json(settingsPage(c));
  });

  app.post('/api/settings/time-zone', async (c) => {
    const timeZone = readLine(await read(c), 'timeZone', 64);
    if (!isTimeZone(timeZone)) throw new Refused(400, 'Taska does not know this time zone.', 'timeZone');
    writeSettings(db, { timeZone, messagesFrom: clock().toString(), dailyHandled: null });
    return c.json(settingsPage(c));
  });

  app.post('/api/settings/password', async (c) => {
    const body = await read(c);
    const { password } = readSettings(db);
    const current = typeof body.current === 'string' ? body.current.slice(0, 1000) : '';
    const wanted = checkNewPassword(body.password);
    if (!(await guard.attempt(who(c), async () => (await matchesPassword(current, password ?? '')) || null))) throw new Refused(400, 'That is not the current password.', 'current');
    const hash = await hashPassword(wanted);
    if (readSettings(db).password !== password) throw new Refused(409, 'The password was just changed on another device. Nothing was changed here.');
    setPassword(db, hash, c.get('session'));
    return c.json(settingsPage(c));
  });

  app.post('/api/devices/:id/sign-out', (c) => {
    sessions.end(c.req.param('id'));
    return c.json(settingsPage(c));
  });

  const noteSecond = (secondError: string | null) => {
    if (secondError) log(`The backup to the second location failed: ${secondError}`);
    if (readSettings(db).secondBackupError !== secondError) writeSettings(db, { secondBackupError: secondError });
  };
  const runBackup = (kind: 'daily' | 'before-import') => {
    const { secondError } = makeBackup(db, config, kind, clock);
    writeSettings(db, { backupError: null });
    noteSecond(secondError);
  };
  /** At the start, so you hear right away that the second location doesn't work, not after the next backup. */
  const checkSecondBackup = () => noteSecond(copyToSecond(config, listBackups(backupFolder(config))[0]?.name));

  app.get('/api/export', (c) => {
    c.header('content-disposition', `attachment; filename="taska-${toIso(store.today())}.json"`);
    return c.body(JSON.stringify(exportAll(db, clock), null, 2), 200, { 'content-type': 'application/json' });
  });
  app.post('/api/import', async (c) => {
    const file = readFile(await read(c), clock);
    // From here on nothing waits, so a change by another device comes before the backup or after the import.
    try {
      runBackup('before-import');
    } catch (error) {
      throw new Refused(409, `Nothing was changed, because the backup beforehand failed: ${(error as Error).message}`);
    }
    importAll(db, clock, file);
    store.forgetUndos();
    return c.json<Changed>({ home: home(), undo: null, taskId: null });
  });

  app.all('/api/*', () => { throw new Refused(404, 'There is nothing here.'); });

  /* ---- the app itself, and what goes wrong ---- */

  if (webDir) serveFiles(app, webDir);

  app.onError((error, c) => {
    if (error instanceof Refused) {
      return c.json<Problem>({ error: error.message, ...(error.field && { field: error.field }), ...(error instanceof TooFast && { wait: error.wait }) }, error.status);
    }
    log(`Error in ${c.req.method} ${c.req.path}: ${error.stack ?? error}`);
    return c.json<Problem>({ error: 'Something went wrong on the server, so nothing was changed. The log says more.' }, 500);
  });

  return { app, store, messenger, setupCode, runBackup, checkSecondBackup };
}

/* ---- which address is used, and by whom ---- */

function makeOrigin(config: Config, remote: Remote) {
  const proxies = new BlockList();
  for (const entry of config.trustedProxies) {
    const [address = '', prefix] = entry.split('/');
    const type = isIP(address) === 6 ? 'ipv6' : 'ipv4';
    if (!isIP(address)) throw new Error(`TASKA_TRUSTED_PROXIES must be a list of IP addresses, not "${entry}".`);
    if (prefix) proxies.addSubnet(address, Number(prefix), type);
    else proxies.addAddress(address, type);
  }
  const plain = (address: string) => address.trim().replace(/^::ffff:(?=\d+\.)/i, '');
  const trusted = (address: string) => isIP(address) !== 0 && proxies.check(address, isIP(address) === 6 ? 'ipv6' : 'ipv4');

  return (c: Context) => {
    let ip = plain(remote(c) ?? 'unknown');
    let scheme = 'http';
    // Anyone can send these headers, so they only count when they come from a proxy you named.
    if (trusted(ip)) {
      if (c.req.header('x-forwarded-proto')?.split(',').at(-1)?.trim() === 'https') scheme = 'https';
      for (const hop of (c.req.header('x-forwarded-for') ?? '').split(',').map(plain).reverse()) {
        if (!isIP(hop)) break;
        ip = hop;
        if (!trusted(hop)) break;
      }
    }
    const expected = config.baseUrl ?? URL.parse(`${scheme}://${c.req.header('host')}`)?.origin ?? '';
    return { ip, expected, secure: expected.startsWith('https:') };
  };
}

/** With IPv6 every home has a huge number of addresses, so everyone in the same network counts as one. */
export function homeNetwork(ip: string): string {
  if (isIP(ip) !== 6) return ip;
  const [head = '', tail] = ip.split('%')[0]!.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const parts = tail === undefined ? left : [...left, ...Array<string>(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right];
  return `${parts.slice(0, 4).map((part) => parseInt(part, 16).toString(16)).join(':')}::/64`;
}

function wrongAddress(from: string, expected: string, config: Config): string {
  const here = URL.parse(from)?.origin;
  if (config.baseUrl) return `Taska is set up to be used at ${expected}. Open that address, or change the setting TASKA_BASE_URL on the server.`;
  return `Taska does not recognise this address. If you use a proxy, set TASKA_BASE_URL to ${here} on the server.`;
}

/* ---- files ---- */

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json', '.txt': 'text/plain; charset=utf-8',
};

/** Only files that were there at the start can be asked for, so no path can lead outside the folder. */
function serveFiles(app: Hono<Env>, dir: string): void {
  type File = { body: Uint8Array<ArrayBuffer>; zipped: Uint8Array<ArrayBuffer> | null; type: string; etag: string; forever: boolean };
  const files = new Map<string, File>();
  for (const entry of existsSync(dir) ? readdirSync(dir, { recursive: true, withFileTypes: true }) : []) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    const body = new Uint8Array(readFileSync(path));
    const type = TYPES[extname(path)] ?? 'application/octet-stream';
    const url = '/' + relative(dir, path).split(sep).join('/');
    const etag = `"${createHash('sha256').update(body).digest('base64url').slice(0, 22)}"`;
    files.set(url, { body, type, etag, zipped: /text|svg|manifest/.test(type) ? new Uint8Array(gzipSync(body)) : null, forever: url.startsWith('/assets/') });
  }
  app.get('*', (c) => {
    const file = files.get(c.req.path === '/' ? '/index.html' : c.req.path);
    if (!file) return c.text('There is nothing here.', 404);
    c.header('etag', file.etag);
    c.header('vary', 'accept-encoding');
    c.header('cache-control', file.forever ? 'public, max-age=31536000, immutable' : 'no-cache');
    if (c.req.header('if-none-match')?.includes(file.etag)) return c.body(null, 304);
    c.header('content-type', file.type);
    if (file.zipped && /\bgzip\b/.test(c.req.header('accept-encoding') ?? '')) {
      c.header('content-encoding', 'gzip');
      return c.body(file.zipped);
    }
    return c.body(file.body);
  });
}
