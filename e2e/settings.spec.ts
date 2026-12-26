import { readFileSync } from 'node:fs';
import { card, dialog, expect, test, toast } from './taska.ts';
import type { Page } from '@playwright/test';

const settings = async (page: Page, ...path: RegExp[]) => {
  await page.getByRole('button', { name: 'Settings' }).click();
  for (const name of path) await dialog(page).getByRole('button', { name }).click();
};

test.describe('first start', () => {
  test.use({ password: false, samples: false });
  test('asks for the code from the log and a password, once', async ({ page, taska }) => {
    await page.goto(taska.url);
    await page.getByLabel('Code from the server log').fill('WRONG-CODE1');
    await page.getByLabel('Password').fill('taska demo');
    await expect(page.getByLabel('Time zone')).toHaveValue('Europe/Berlin');
    await page.getByRole('button', { name: 'Start' }).click();
    await expect(page.getByRole('alert')).toContainText('That is not the code.');
    await page.goto('about:blank');
    // The link in the log brings the code along.
    await page.goto(`${taska.url}/#${taska.setupCode}`);
    await expect(page.getByLabel('Code from the server log')).toHaveValue(taska.setupCode);
    await page.getByLabel('Password').fill('short');
    await page.getByRole('button', { name: 'Start' }).click();
    await expect(page.getByRole('alert')).toHaveText('Use at least 8 characters.');
    await page.getByLabel('Password').fill('taska demo');
    await page.getByRole('button', { name: 'Start' }).click();
    await expect(page.getByText('Nothing here yet.')).toBeVisible();
    expect(page.url()).toBe(`${taska.url}/`);
  });
});

test('signing out and in again', async ({ page }) => {
  await settings(page, /Password and devices/);
  await dialog(page).getByRole('button', { name: 'Sign out this device' }).click();
  // The window that is still open for a moment has "Password" in its title too.
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
  await page.getByLabel('Password').fill('not the password');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('alert')).toHaveText('That is not the password.');
  await page.getByLabel('Password').fill('taska demo');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(card(page, 'Clean the oven')).toBeVisible();
});

test('a device that is signed out elsewhere goes to the sign-in page', async ({ page, taska }) => {
  taska.db.exec('DELETE FROM sessions');
  await card(page, 'Clean the oven').locator('[data-do]').click();
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
});

test('changing the password', async ({ page }) => {
  await settings(page, /Password and devices/, /Change password/);
  await dialog(page).getByLabel('Current password').fill('wrong one');
  await dialog(page).getByLabel('New password').fill('something new');
  await dialog(page).getByRole('button', { name: 'Change', exact: true }).click();
  await expect(dialog(page).getByRole('alert')).toHaveText('That is not the current password.');
  await dialog(page).getByLabel('Current password').fill('taska demo');
  await dialog(page).getByRole('button', { name: 'Change', exact: true }).click();
  await expect(toast(page)).toContainText('Password changed.');
});

test('connecting a phone and choosing when messages come', async ({ page, taska }) => {
  await settings(page, /Phone messages/);
  await dialog(page).getByRole('button', { name: 'Connect your phone' }).click();
  await expect(dialog(page).getByLabel('Topic')).toHaveValue(/^taska-[a-z0-9]{20}$/);
  taska.ntfy.fails = 'Could not reach https://ntfy.sh: no connection.';
  await dialog(page).getByRole('button', { name: 'Save and send a test' }).click();
  await expect(dialog(page).getByRole('alert')).toContainText('Could not reach https://ntfy.sh');
  taska.ntfy.fails = '';
  await dialog(page).getByRole('button', { name: 'Save and send a test' }).click();
  await expect(dialog(page)).toContainText('Is it on your phone?');
  expect(taska.sent).toHaveLength(1);
  await dialog(page).getByRole('button', { name: 'No, I see nothing' }).click();
  await dialog(page).getByRole('button', { name: 'Check and send again' }).click();
  await dialog(page).getByRole('button', { name: 'Save and send a test' }).click();
  await dialog(page).getByRole('button', { name: 'Yes, it arrived' }).click();

  await dialog(page).getByLabel('Time').fill('08:15');
  await dialog(page).getByLabel('Time').blur();
  await dialog(page).getByLabel('Sunday').uncheck();
  await dialog(page).getByLabel('Mention').selectOption('Until it is done');
  await dialog(page).getByLabel('Hide task names').check();
  await dialog(page).getByRole('button', { name: 'Back' }).click();
  await expect(dialog(page).getByRole('button', { name: /Phone messages/ })).toContainText('Some days at 08:15');
  await dialog(page).getByRole('button', { name: /Phone messages/ }).click();
  await expect(dialog(page).getByLabel('Sunday')).not.toBeChecked();
  await expect(dialog(page).getByLabel('Monday')).toBeChecked();
  await expect(dialog(page).getByLabel('Hide task names')).toBeChecked();
  await dialog(page).getByLabel('Daily message').uncheck();
  await expect(dialog(page).getByLabel('Mention')).toBeHidden();
});

test('export and import', async ({ page, taska }) => {
  await settings(page, /Trash, export/);
  const download = page.waitForEvent('download');
  await dialog(page).getByRole('link', { name: 'Export everything' }).click();
  const path = await (await download).path();
  expect(JSON.parse(readFileSync(path, 'utf8')).tasks).toHaveLength(13);
  const { id } = taska.store.tasks().find(({ name }) => name === 'Clean the oven')!;
  taska.store.change(() => taska.store.deleteTask(id));

  await dialog(page).getByRole('button', { name: 'Import' }).click();
  await dialog(page).getByLabel('A file you exported').setInputFiles({ name: 'x.json', mimeType: 'application/json', buffer: Buffer.from('{"a":1}') });
  await expect(dialog(page).getByRole('alert')).toHaveText('This is not a file exported by Taska.');
  await dialog(page).getByLabel('A file you exported').setInputFiles(path);
  await expect(dialog(page)).toContainText('has 13 tasks. It replaces everything you have now');
  await dialog(page).getByRole('button', { name: 'Replace everything' }).click();
  await expect(toast(page)).toContainText('Imported.');
  await expect(card(page, 'Clean the oven')).toBeVisible();
});

test('time zone and backups', async ({ page, taska }) => {
  await settings(page, /Trash, export/, /Time zone/);
  await dialog(page).getByLabel('Where you live').selectOption('America/New_York');
  await dialog(page).getByRole('button', { name: 'Save' }).click();
  await expect(dialog(page).getByRole('button', { name: /Time zone/ })).toContainText('America/New York');
  await dialog(page).getByRole('button', { name: 'Back' }).click();
  await dialog(page).getByRole('button', { name: /Backups/ }).click();
  await expect(dialog(page)).toContainText('Second location');
  await dialog(page).getByRole('button', { name: 'Close' }).click();
  taska.clock.add({ days: 3 });
  await page.reload();
  await page.getByRole('button', { name: /The last good backup is more than two days old/ }).click();
  await expect(dialog(page).getByRole('heading', { name: 'Backups' })).toBeVisible();
});
