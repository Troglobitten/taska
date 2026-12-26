import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { readFileSync } from 'node:fs';

export const VERSION: string = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;

export type Config = {
  host: string;
  port: number;
  dataDir: string;
  /** A second place for backups, preferably another disk. */
  backupDir: string | null;
  /** The one web address people use, such as https://taska.example.com. */
  baseUrl: string | null;
  trustedProxies: string[];
};

/** Your data lives outside the program folder, so replacing the program never touches it. */
function defaultDataDir(): string {
  if (process.platform === 'win32') return join(process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local'), 'Taska');
  if (process.platform === 'darwin') return join(homedir(), 'Library', 'Application Support', 'Taska');
  return join(process.env.XDG_DATA_HOME ?? join(homedir(), '.local', 'share'), 'taska');
}

const folder = (path: string) => (isAbsolute(path) ? path : resolve(path));

export function readConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const port = Number(env.PORT || 8275);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error(`PORT must be a number, not "${env.PORT}".`);

  let baseUrl: string | null = null;
  if (env.TASKA_BASE_URL) {
    const url = URL.parse(env.TASKA_BASE_URL);
    if (!url || !/^https?:$/.test(url.protocol)) {
      throw new Error(`TASKA_BASE_URL must be a full address such as https://taska.example.com, not "${env.TASKA_BASE_URL}".`);
    }
    if (url.pathname !== '/') throw new Error('TASKA_BASE_URL cannot contain a path. Give Taska its own (sub)domain.');
    baseUrl = url.origin;
  }

  return {
    host: env.HOST || '0.0.0.0',
    port,
    dataDir: folder(env.TASKA_DATA_DIR || defaultDataDir()),
    backupDir: env.TASKA_BACKUP_DIR ? folder(env.TASKA_BACKUP_DIR) : null,
    baseUrl,
    trustedProxies: (env.TASKA_TRUSTED_PROXIES ?? '').split(',').map((entry) => entry.trim()).filter(Boolean),
  };
}
