import { createInterface } from 'node:readline';
import { checkNewPassword, hashPassword, setPassword } from './auth.ts';
import { backupFolder, listBackups, makeBackup } from './backups.ts';
import type { Clock } from './clock.ts';
import type { Config } from './config.ts';
import { databaseExists, databasePath, isTaskaDatabase, lockFolder, openDatabase, StartupError } from './db.ts';
import { restore } from './restore.ts';

const HELP = `Commands:
  backups          list the backups
  backup           make a backup now
  restore <name>   put a backup back (stop Taska first)
  password         choose a new password and sign out every device`;

export async function runCommand(command: string, args: string[], config: Config, clock: Clock): Promise<number> {
  switch (command) {
    case 'backups': {
      for (const folder of [backupFolder(config), config.backupDir]) {
        if (!folder) continue;
        const backups = listBackups(folder);
        console.log(`${folder}: ${backups.length || 'no'} backup${backups.length === 1 ? '' : 's'}`);
        for (const { name } of backups) console.log(`  ${name}`);
      }
      return 0;
    }
    case 'backup':
      return withDatabase(config, async (db) => {
        const { name, secondError } = await makeBackup(db, config, 'daily', clock);
        console.log(`Made ${name}`);
        if (secondError) console.error(`The second location failed: ${secondError}`);
        return secondError ? 1 : 0;
      });
    case 'restore': {
      const [name] = args;
      if (!name) throw new StartupError('Which one? Use "backups" to see the list, then: restore <name>');
      const unlock = lockFolder(config.dataDir);
      try {
        const { saved, setAside, keptPassword } = await restore(config, name, clock);
        if (saved) console.log(`What you had until now is saved as ${saved}`);
        if (setAside) console.log(`The damaged database is set aside as ${setAside}`);
        console.log(`Restored ${name}. Every device is signed out.`);
        console.log(keptPassword ? 'The password stays the one you use now.' : 'Start Taska to choose a new password. The log shows the code for it.');
      } finally {
        unlock();
      }
      return 0;
    }
    case 'password':
      return withDatabase(config, async (db) => {
        const password = checkNewPassword(await ask('New password: '));
        if (process.stdin.isTTY && (await ask('Once more: ')).normalize('NFC') !== password) throw new StartupError('Those were not the same. Nothing was changed.');
        setPassword(db, await hashPassword(password), null);
        console.log('Changed. Every device is signed out.');
        return 0;
      });
    case 'help':
    case '--help':
      console.log(HELP);
      return 0;
    default:
      console.error(`Taska does not know "${command}".\n\n${HELP}`);
      return 1;
  }
}

async function withDatabase(config: Config, work: (db: ReturnType<typeof openDatabase>) => Promise<number>): Promise<number> {
  if (!databaseExists(config.dataDir)) throw new StartupError(`There is no Taska data in ${config.dataDir} yet.`);
  const db = openDatabase(databasePath(config.dataDir));
  try {
    if (!isTaskaDatabase(db)) throw new StartupError('The file taska.db in the data folder was not made by Taska.');
    return await work(db);
  } finally {
    db.close();
  }
}

/** Reads one line without showing it. Also works with a pipe. */
function ask(question: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const input = createInterface({ input: process.stdin, output: process.stdout, terminal: process.stdin.isTTY });
    let answered = false;
    input.question(question, (answer) => {
      answered = true;
      input.close();
      if (process.stdin.isTTY) process.stdout.write('\n');
      resolve(answer);
    });
    // Everything typed after the question stays off the screen.
    if (process.stdin.isTTY) (input as unknown as { _writeToOutput: () => void })._writeToOutput = () => {};
    input.on('close', () => { if (!answered) reject(new StartupError('Nothing was changed.')); });
  });
}
