import { argon2 as argon2Callback, createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import type { DatabaseSync } from 'node:sqlite';
import type { Device } from '../shared/api.ts';
import type { Clock } from './clock.ts';
import { transaction } from './db.ts';
import { Refused } from './errors.ts';
import { readSettings, writeSettings } from './settings.ts';

const argon2 = promisify(argon2Callback);
const COST = { memory: 19_456, passes: 2, parallelism: 1, tagLength: 32 };
export const SESSION_DAYS = 90;
const MIN_PASSWORD = 8;
const MAX_PASSWORD = 200;

const equal = (a: Buffer, b: Buffer) => a.length === b.length && timingSafeEqual(a, b);
const token = () => randomBytes(32).toString('base64url');
const hashToken = (value: string) => createHash('sha256').update(value).digest('base64url');

export function checkNewPassword(password: unknown, field = 'password'): string {
  if (typeof password !== 'string' || password.length < MIN_PASSWORD) throw new Refused(400, `Use at least ${MIN_PASSWORD} characters.`, field);
  if (password.length > MAX_PASSWORD) throw new Refused(400, `Keep it under ${MAX_PASSWORD} characters.`, field);
  return password.normalize('NFC');
}

export async function hashPassword(password: string): Promise<string> {
  const nonce = randomBytes(16);
  const hash = await argon2('argon2id', { ...COST, message: password.normalize('NFC'), nonce });
  return ['argon2id', COST.memory, COST.passes, COST.parallelism, nonce.toString('base64'), hash.toString('base64')].join(':');
}

export async function matchesPassword(password: string, stored: string): Promise<boolean> {
  const [algorithm, memory, passes, parallelism, nonce, hash] = stored.split(':');
  if (algorithm !== 'argon2id' || !nonce || !hash) return false;
  const expected = Buffer.from(hash, 'base64');
  const actual = await argon2('argon2id', {
    message: password.normalize('NFC'), nonce: Buffer.from(nonce, 'base64'),
    memory: Number(memory), passes: Number(passes), parallelism: Number(parallelism), tagLength: expected.length,
  });
  return equal(actual, expected);
}

/** For the first start: shown in the server log, so only the owner can claim a new Taska. No letters that look alike. */
export function makeSetupCode(): string {
  const letters = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  const pick = () => Array.from({ length: 5 }, () => letters[randomInt(letters.length)]).join('');
  return `${pick()}-${pick()}`;
}

export function matchesSetupCode(typed: unknown, code: string): boolean {
  if (typeof typed !== 'string') return false;
  const plain = (text: string) => Buffer.from(hashToken(text.toUpperCase().replace(/[^A-Z0-9]/g, '')));
  return equal(plain(typed), plain(code));
}

/**
 * Slows down guessing. After five wrong tries each next one has to wait longer, up to half a minute.
 * It never locks anyone out: a device that signed in before has its own counter, so a stranger who
 * keeps guessing can't make you wait.
 */
export class Guard {
  #tries = new Map<string, { wrong: number; until: number }>();
  #busy = { known: 0, stranger: 0 };
  readonly now: () => number;
  constructor(now: () => number = () => performance.now()) {
    this.now = now;
  }

  async attempt<T>(who: string, check: () => Promise<T | null>): Promise<T | null> {
    const entry = this.#tries.get(who) ?? { wrong: 0, until: 0 };
    const wait = Math.ceil((entry.until - this.now()) / 1000);
    if (wait > 0) throw new TooFast(wait);
    // Strangers who all try at once leave room for the devices of the household.
    const kind = who.startsWith('device ') ? 'known' : 'stranger';
    if (this.#busy[kind] >= 3) throw new TooFast(1);
    // Counted as wrong beforehand, so a burst of tries at once doesn't slip through.
    entry.wrong++;
    entry.until = entry.wrong > 5 ? this.now() + 1000 * Math.min(30, 2 ** (entry.wrong - 6)) : 0;
    this.#tries.delete(who);
    this.#tries.set(who, entry);
    if (this.#tries.size > 10_000) this.#tries.delete(this.#tries.keys().next().value!);
    this.#busy[kind]++;
    try {
      const result = await check();
      if (result !== null) this.#tries.delete(who);
      return result;
    } finally {
      this.#busy[kind]--;
    }
  }
}

export class TooFast extends Refused {
  readonly wait: number;
  constructor(wait: number) {
    super(429, `Too many tries. Wait ${wait} second${wait === 1 ? '' : 's'}.`);
    this.wait = wait;
  }
}

/** Recognises a device that once signed in. It opens nothing, it only picks the counter above. */
export const signDevice = (id: string, secret: string) => `${id}.${createHmac('sha256', secret).update(id).digest('base64url')}`;
export function readDevice(value: string | undefined, secret: string): string | null {
  const id = value?.split('.')[0];
  if (!value || !id || !secret) return null;
  return equal(Buffer.from(value), Buffer.from(signDevice(id, secret))) ? id : null;
}

export function deviceName(userAgent: string): string {
  const has = (text: string) => userAgent.includes(text);
  const device = has('iPhone') ? 'iPhone' : has('iPad') ? 'iPad' : has('Android') ? (has('Mobile') ? 'Android phone' : 'Android tablet')
    : has('Windows') ? 'Windows' : has('Mac OS') ? 'Mac' : has('CrOS') ? 'Chromebook' : has('Linux') ? 'Linux' : 'Unknown device';
  const browser = has('Edg') ? 'Edge' : has('Firefox') || has('FxiOS') ? 'Firefox' : has('SamsungBrowser') ? 'Samsung Internet'
    : has('OPR') ? 'Opera' : has('Chrome') || has('CriOS') ? 'Chrome' : has('Safari') ? 'Safari' : '';
  return browser ? `${device}, ${browser}` : device;
}

type SessionRow = { id: string; device: string; used_at: string; expires_at: string };

export class Sessions {
  readonly db: DatabaseSync;
  readonly clock: Clock;
  constructor(db: DatabaseSync, clock: Clock) {
    this.db = db;
    this.clock = clock;
  }

  #expiry = () => this.clock().add({ hours: SESSION_DAYS * 24 }).toString();

  /** Only a hash is stored, so a stolen backup can't be used to sign in. */
  start(device: string): string {
    const value = token();
    const now = this.clock().toString();
    this.db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(now);
    this.db.prepare('INSERT INTO sessions (id, device, created_at, used_at, expires_at) VALUES (?, ?, ?, ?, ?)').run(hashToken(value), device, now, now, this.#expiry());
    return value;
  }

  /** `renewed` means the cookie should be sent again, with a new 90 days. */
  find(value: string | undefined): { id: string; renewed: boolean } | null {
    if (!value) return null;
    const row = this.db.prepare('SELECT * FROM sessions WHERE id = ?').get(hashToken(value)) as SessionRow | undefined;
    const now = this.clock();
    if (!row || Temporal.Instant.compare(row.expires_at, now) <= 0) return null;
    const renewed = now.since(row.used_at).total('hours') >= 1;
    if (renewed) this.db.prepare('UPDATE sessions SET used_at = ?, expires_at = ? WHERE id = ?').run(now.toString(), this.#expiry(), row.id);
    return { id: row.id, renewed };
  }

  list(current: string): Device[] {
    const now = this.clock();
    const rows = this.db.prepare('SELECT * FROM sessions WHERE expires_at > ? ORDER BY used_at DESC').all(now.toString()) as SessionRow[];
    return rows
      .map((row) => ({ id: row.id, name: row.device, current: row.id === current, usedAgo: Math.floor(now.since(row.used_at).total('hours') / 24) }))
      .sort((a, b) => Number(b.current) - Number(a.current));
  }

  end = (id: string) => void this.db.prepare('DELETE FROM sessions WHERE id = ?').run(id);
}

/** Sets the password and signs out every device, except the one that asked for it. */
export function setPassword(db: DatabaseSync, hash: string, keepSession: string | null): void {
  transaction(db, () => {
    const { secret } = readSettings(db);
    writeSettings(db, { password: hash, secret: secret || token() });
    db.prepare('DELETE FROM sessions WHERE id IS NOT ?').run(keepSession);
  });
}
