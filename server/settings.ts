import type { DatabaseSync } from 'node:sqlite';

export type Settings = {
  timeZone: string;
  /** Null until the first start is finished. */
  password: string | null;
  /** Signs the cookie that recognises a device that signed in before. */
  secret: string;
  daily: boolean;
  dailyTime: string;
  /** Monday first. */
  days: boolean[];
  mention: 'once' | 'daily';
  hideNames: boolean;
  /** Nothing planned before this moment is sent, so changing a setting never sends a message. */
  messagesFrom: string | null;
  /** The last calendar date whose daily message was dealt with. */
  dailyHandled: string | null;
  ntfy: { server: string; topic: string; token: string; clickUrl: string } | null;
  messageError: { text: string; since: string } | null;
  backupError: string | null;
  secondBackupError: string | null;
};

export const defaults: Settings = {
  timeZone: 'UTC',
  password: null,
  secret: '',
  daily: true,
  dailyTime: '09:00',
  days: [true, true, true, true, true, true, true],
  mention: 'once',
  hideNames: false,
  messagesFrom: null,
  dailyHandled: null,
  ntfy: null,
  messageError: null,
  backupError: null,
  secondBackupError: null,
};

export function readSettings(db: DatabaseSync): Settings {
  const rows = db.prepare('SELECT key, value FROM settings').all() as { key: string; value: string }[];
  return { ...defaults, ...Object.fromEntries(rows.map(({ key, value }) => [key, JSON.parse(value)])) };
}

export function writeSettings(db: DatabaseSync, changes: Partial<Settings>): void {
  const write = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value');
  for (const [key, value] of Object.entries(changes)) write.run(key, JSON.stringify(value));
}
