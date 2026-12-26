/** For working on Taska: the server restarts and the page refreshes when you change something. Uses its own data. */
import { spawn } from 'node:child_process';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..');
const env = { TASKA_DATA_DIR: join(root, '.dev-data'), TASKA_BASE_URL: 'http://localhost:5173', ...process.env };
const children = [
  spawn(process.execPath, ['--watch', 'server/main.ts'], { cwd: root, stdio: 'inherit', env }),
  spawn(process.execPath, ['node_modules/vite/bin/vite.js'], { cwd: root, stdio: 'inherit' }),
];
const stop = () => { for (const child of children) child.kill(); };
for (const child of children) child.on('exit', stop);
process.on('SIGINT', stop);
