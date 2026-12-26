/** Makes the pictures in the README, with made-up tasks. Run "npm run build" first. */
import { mkdirSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { chromium, type Page } from '@playwright/test';

const root = join(import.meta.dirname, '..');
const folder = join(root, 'docs/images');
mkdirSync(folder, { recursive: true });
const url = 'http://localhost:8279';
const demo = spawn(process.execPath, ['scripts/demo.ts'], { cwd: root, env: { ...process.env, PORT: '8279' }, stdio: 'ignore' });
const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL ?? 'chrome' });

async function shoot(name: string, size: { width: number; height: number }, colorScheme: 'light' | 'dark', work: (page: Page) => Promise<unknown> = async () => {}) {
  const context = await browser.newContext({ viewport: size, deviceScaleFactor: 2, colorScheme, reducedMotion: 'reduce', locale: 'en-GB' });
  const page = await context.newPage();
  await page.goto(url);
  await page.getByLabel('Password').fill('taska demo');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.locator('main').waitFor();
  await page.evaluate(() => document.fonts.ready);
  await work(page);
  // Off the cards, so none of them lights up.
  await page.mouse.move(2, 2);
  await page.waitForTimeout(400);
  await page.screenshot({ path: join(folder, `${name}.png`) });
  await context.close();
}

const desktop = { width: 1280, height: 860 };
const phone = { width: 390, height: 844 };
const press = (page: Page, name: string | RegExp) => page.getByRole('button', { name }).click();
const card = (page: Page, name: string) => page.locator('[data-card]', { hasText: name });
const ntfy = async (page: Page) => {
  await press(page, 'Settings');
  await press(page, /^Phone messages/);
  if (await page.getByRole('button', { name: 'Connect your phone' }).isVisible()) {
    await press(page, 'Connect your phone');
    await press(page, 'Save and send a test');
    await press(page, 'Yes, it arrived');
  }
  await page.getByLabel('Daily message').waitFor();
};

try {
  for (let i = 0; i < 100 && !(await fetch(`${url}/healthz`).catch(() => null)); i++) await new Promise((resolve) => setTimeout(resolve, 100));
  for (const mode of ['light', 'dark'] as const) {
    await shoot(`desktop-${mode}`, desktop, mode);
    await shoot(`phone-${mode}`, phone, mode);
  }
  await shoot('phone-task', phone, 'light', (page) => card(page, 'Change bed sheets').locator('.open').click());
  await shoot('phone-add', phone, 'light', async (page) => { await press(page, 'Add a task'); await page.getByLabel('Name', { exact: true }).fill('Clean the fridge'); await page.getByLabel('Unit').selectOption('m'); });
  await shoot('phone-messages', phone, 'light', ntfy);
  await shoot('desktop-groups', desktop, 'light', (page) => press(page, 'By group'));
  await shoot('desktop-list', desktop, 'light', async (page) => { await press(page, 'By group'); await press(page, 'Show as list'); });
  await shoot('phone-list', phone, 'light', (page) => press(page, 'Show as list'));
} finally {
  await browser.close();
  demo.kill();
}
