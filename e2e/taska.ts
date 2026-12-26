import { serve } from '@hono/node-server';
import { expect, test as base, type Page } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.ts';
import { hashPassword, setPassword } from '../server/auth.ts';
import { databasePath, migrate, openDatabase } from '../server/db.ts';
import { Refused } from '../server/errors.ts';
import type { Message } from '../server/ntfy.ts';
import { writeSettings } from '../server/settings.ts';
import { addSamples } from '../scripts/sample.ts';

type Options = { samples: boolean; password: boolean };
type Taska = Awaited<ReturnType<typeof start>>;

const hash = await hashPassword('taska demo');

/** A real server with its own data for every test. Its clock and ntfy can be controlled. */
async function start({ samples, password }: Options) {
  const dataDir = mkdtempSync(join(tmpdir(), 'taska-e2e-'));
  const db = openDatabase(databasePath(dataDir));
  // This data is thrown away, so it doesn't have to survive a power cut. test/server.test.ts covers that.
  db.exec('PRAGMA journal_mode = MEMORY; PRAGMA synchronous = OFF');
  await migrate(db, { today: 0, backup: async () => {} });
  let now = Temporal.Now.zonedDateTimeISO('Europe/Berlin').with({ hour: 12 });
  const clock = Object.assign(() => now.toInstant(), { add: (duration: Temporal.DurationLike) => { now = now.add(duration); } });
  writeSettings(db, { timeZone: 'Europe/Berlin' });
  if (samples) addSamples(db, clock);
  if (password) setPassword(db, hash, null);
  const sent: Message[] = [];
  const ntfy = { fails: '' };
  const taska = createApp({
    db, clock, webDir: join(import.meta.dirname, '../dist'), remote: () => '127.0.0.1',
    config: { host: '127.0.0.1', port: 0, dataDir, backupDir: null, baseUrl: null, trustedProxies: [] },
    send: async (_, message) => { if (ntfy.fails) throw new Refused(502, ntfy.fails); sent.push(message); },
  });
  await taska.runBackup('daily');
  const server = await new Promise<Server>((resolve) => { const it = serve({ fetch: taska.app.fetch, port: 0, hostname: '127.0.0.1' }, () => resolve(it as Server)); });
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    ...taska, db, clock, sent, ntfy, url,
    signIn: async (page: Page) => {
      const response = await page.request.post(`${url}/api/sign-in`, { data: { password: 'taska demo' }, headers: { origin: url } });
      expect(response.ok()).toBeTruthy();
    },
    stop: () => {
      server.close();
      server.closeAllConnections();
      db.close();
      rmSync(dataDir, { recursive: true, force: true, maxRetries: 5 });
    },
  };
}

export const test = base.extend<Options & { taska: Taska; problems: string[] }>({
  samples: [true, { option: true }],
  password: [true, { option: true }],
  // Any error in the console fails the test, such as something the security policy blocks.
  problems: async ({ page }, use) => {
    const problems: string[] = [];
    page.on('pageerror', (error) => problems.push(String(error)));
    page.on('console', (message) => {
      if (message.type() === 'error' && !/Failed to load resource/.test(message.text())) problems.push(message.text());
    });
    await use(problems);
    expect(problems).toEqual([]);
  },
  taska: [async ({ page, samples, password, problems: _ }, use) => {
    const taska = await start({ samples, password });
    if (password) {
      await taska.signIn(page);
      await page.goto(taska.url);
      await expect(page.locator('main')).toBeVisible();
    }
    await use(taska);
    await page.close();
    taska.stop();
  }, { auto: true }],
});

export { expect };

export const card = (page: Page, name: string) => page.locator('[data-card]').filter({ has: page.locator('b', { hasText: new RegExp(`^${name}$`) }) });
export const names = (page: Page, heading: string) => page.locator('section', { has: page.getByRole('heading', { name: heading, exact: true }) }).locator('[data-card] b').allTextContents();
export const dialog = (page: Page) => page.getByRole('dialog');
export const toast = (page: Page) => page.locator('.toast');
export const open = async (page: Page, name: string) => {
  await card(page, name).locator('.open').click();
  await expect(dialog(page).getByRole('heading', { name })).toBeVisible();
};
