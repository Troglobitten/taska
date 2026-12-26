import { card, dialog, expect, names, open, test, toast } from './taska.ts';
import type { Page } from '@playwright/test';

/* What goes wrong in real life: tapping too fast, bad connections, the Back button, half-finished forms. */

const text = (page: Page, name: string) => card(page, name).locator('.open span');
const startTyping = async (page: Page) => {
  await page.getByRole('button', { name: 'Add a task' }).click();
  await dialog(page).getByLabel('Name', { exact: true }).fill('Half a thought');
};

test('tapping along while the cards move never hits the wrong card', async ({ page, taska }) => {
  const second = (await card(page, 'Water the plants').locator('[data-do]').boundingBox())!;
  await card(page, 'Change bed sheets').locator('[data-do]').click();
  // Looks at every frame what a tap on the second Done button would hit, until another card has taken its place.
  const { seen, blocked } = await page.evaluate(({ x, y }) => new Promise<{ seen: (string | null)[]; blocked: number }>((resolve) => {
    const seen: (string | null)[] = [];
    let since = 0;
    const look = () => {
      const hit = document.elementFromPoint(x, y)?.closest('[data-card]')?.querySelector('b')?.textContent ?? null;
      if (hit !== seen.at(-1)) seen.push(hit);
      if (hit === null) since ||= performance.now();
      if (seen.length < 3) requestAnimationFrame(look);
      else resolve({ seen, blocked: performance.now() - since });
    };
    look();
  }), { x: second.x + second.width / 2, y: second.y + second.height / 2 });
  // First the right card, then nothing at all for a moment, and only then the new one.
  expect(seen).toEqual(['Water the plants', null, 'Descale the kettle']);
  expect(blocked).toBeGreaterThan(350);
  expect(taska.store.tasks().filter(({ doneToday }) => doneToday)).toHaveLength(1);
});

test('nothing moves while a finger is down', async ({ page }) => {
  await card(page, 'Change bed sheets').locator('[data-do]').click();
  const { x, y } = (await card(page, 'Descale the kettle').locator('.open b').boundingBox())!;
  await page.mouse.move(x + 4, y + 4);
  await page.mouse.down();
  await page.waitForTimeout(1500);
  expect(await names(page, 'About now')).toContain('Change bed sheets');
  await page.mouse.up();
  await expect(dialog(page).getByRole('heading', { name: 'Descale the kettle' })).toBeVisible();
});

test('a double tap on Undo takes back one step', async ({ page, taska }) => {
  await card(page, 'Change bed sheets').locator('[data-do]').click();
  await card(page, 'Water the plants').locator('[data-do]').click();
  await expect(toast(page)).toContainText('Water the plants: 7 days left');
  await toast(page).getByRole('button', { name: 'Undo' }).dblclick();
  await expect(toast(page)).toContainText('Change bed sheets: 4 weeks left');
  await expect(text(page, 'Water the plants')).toHaveText('1 day overdue');
  await page.waitForTimeout(450);
  await toast(page).getByRole('button', { name: 'Undo' }).click();
  await expect(toast(page)).toBeHidden();
  expect(taska.store.tasks().filter(({ doneToday }) => doneToday)).toHaveLength(0);
});

test('a slow undo and a new change do not get mixed up', async ({ page, taska }) => {
  await card(page, 'Change bed sheets').locator('[data-do]').click();
  await expect(toast(page)).toBeVisible();
  await page.route('**/api/undo', async (route) => { await new Promise((resolve) => setTimeout(resolve, 800)); await route.continue(); });
  await toast(page).getByRole('button', { name: 'Undo' }).click();
  await card(page, 'Water the plants').locator('[data-do]').click();
  await expect(text(page, 'Change bed sheets')).toHaveText('6 days overdue');
  await expect(toast(page)).toContainText('Water the plants: 7 days left');
  await toast(page).getByRole('button', { name: 'Undo' }).click();
  await expect(text(page, 'Water the plants')).toHaveText('1 day overdue');
  expect(taska.store.tasks().filter(({ doneToday }) => doneToday)).toHaveLength(0);
});

test('Ctrl+Z undoes, also twice', async ({ page, isMobile }) => {
  test.skip(isMobile, 'Phones have no keyboard');
  for (const name of ['Change bed sheets', 'Water the plants']) await card(page, name).locator('[data-do]').click();
  await expect(toast(page)).toContainText('Water the plants');
  await page.keyboard.press('Control+z');
  await expect(page.getByRole('status').last()).toHaveText('Undone: Water the plants: 7 days left');
  await page.waitForTimeout(450);
  await page.keyboard.press('Control+z');
  await expect(page.getByRole('status').last()).toHaveText('Undone: Change bed sheets: 4 weeks left');
  await expect.poll(() => names(page, 'About now')).toEqual(['Change bed sheets', 'Water the plants', 'Descale the kettle']);
});

test('everything that failed is tried again, not only the last one', async ({ page, taska }) => {
  await page.route('**/api/tasks/**', (route) => route.abort());
  await card(page, 'Change bed sheets').locator('[data-do]').click();
  await card(page, 'Descale the kettle').locator('[data-do]').click();
  await expect(toast(page)).toContainText('Not saved: Change bed sheets, Descale the kettle.');
  await page.unroute('**/api/tasks/**');
  await toast(page).getByRole('button', { name: 'Try again' }).click();
  await expect(text(page, 'Change bed sheets')).toHaveText('4 weeks left');
  await expect(text(page, 'Descale the kettle')).toHaveText('9 weeks left');
  expect(taska.store.tasks().filter(({ doneToday }) => doneToday)).toHaveLength(2);
});

test('what you typed is not thrown away without asking', async ({ page }) => {
  await startTyping(page);
  const field = dialog(page).getByLabel('Name', { exact: true });
  const ask = page.getByRole('alertdialog');
  for (const leave of [() => page.keyboard.press('Escape'), () => dialog(page).getByRole('button', { name: 'Close' }).click(), () => page.goBack()]) {
    await leave();
    await expect(ask).toContainText('Throw away what you typed?');
    await ask.getByRole('button', { name: 'Keep typing' }).click();
    await expect(ask).toBeHidden();
    await expect(field).toHaveValue('Half a thought');
  }
  // Impatient presses on Escape don't get around it.
  for (let i = 0; i < 5; i++) await page.keyboard.press('Escape');
  await expect(field).toHaveValue('Half a thought');
  if (await ask.isHidden()) await page.keyboard.press('Escape');
  await ask.getByRole('button', { name: 'Throw away' }).click();
  await expect(dialog(page)).toBeHidden();
  // An untouched form just closes.
  await page.getByRole('button', { name: 'Add a task' }).click();
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toBeHidden();
});

test('reloading with something half typed asks first', async ({ page }) => {
  await startTyping(page);
  const question = page.waitForEvent('dialog');
  const closing = page.close({ runBeforeUnload: true });
  const warning = await question;
  expect(warning.type()).toBe('beforeunload');
  await warning.dismiss();
  await closing;
  await expect(dialog(page).getByLabel('Name', { exact: true })).toHaveValue('Half a thought');
});

test('the Back button of the browser closes one window at a time', async ({ page, taska }) => {
  await page.getByRole('button', { name: 'Settings' }).click();
  await dialog(page).getByRole('button', { name: /Trash, export/ }).click();
  await dialog(page).getByRole('button', { name: 'Import' }).click();
  await page.goBack();
  await expect(dialog(page).getByRole('heading', { name: 'Trash, export and more' })).toBeVisible();
  await dialog(page).getByRole('button', { name: 'Back' }).click();
  await expect(dialog(page).getByRole('heading', { name: 'Settings' })).toBeVisible();
  await page.goBack();
  await expect(dialog(page)).toBeHidden();
  // Closing three at once also leaves nothing behind in the history.
  const steps = await page.evaluate(() => history.state);
  expect(steps?.depth ?? 0).toBe(0);
  await open(page, 'Clean the oven');
  await dialog(page).getByRole('button', { name: 'Edit' }).click();
  await dialog(page).getByRole('button', { name: 'Close' }).click();
  await open(page, 'Mow the lawn');
  await page.reload();
  await expect(card(page, 'Mow the lawn')).toBeVisible();
  await expect(dialog(page)).toBeHidden();
  expect(page.url()).toBe(`${taska.url}/`);
});

test('a changed card stays in view', async ({ page }) => {
  await open(page, 'Clean the oven');
  await dialog(page).getByRole('button', { name: 'Edit' }).click();
  await dialog(page).getByLabel('Every').fill('1');
  await dialog(page).getByRole('button', { name: 'Save' }).click();
  await expect(dialog(page)).toBeHidden();
  await expect(card(page, 'Clean the oven').locator('.open')).toBeFocused();
  await expect(card(page, 'Clean the oven')).toBeInViewport({ ratio: 1 });
  // The header stays in view as well, and never covers the card.
  await page.evaluate(() => scrollTo(0, 5000));
  await expect(page.getByRole('button', { name: 'Add a task' })).toBeInViewport({ ratio: 1 });
});

test('the focus is never lost', async ({ page }) => {
  const focused = () => page.evaluate(() => document.activeElement?.tagName);
  await open(page, 'Clean the oven');
  await dialog(page).getByRole('button', { name: 'Edit' }).click();
  await dialog(page).getByRole('button', { name: 'Delete' }).click();
  await expect(card(page, 'Clean the oven')).toHaveCount(0);
  await expect.poll(focused).not.toBe('BODY');
  await page.getByRole('button', { name: 'Settings' }).click();
  await dialog(page).getByRole('button', { name: /Trash, export/ }).click();
  await dialog(page).getByRole('button', { name: 'Trash 1 task' }).click();
  await dialog(page).getByRole('button', { name: 'Empty the trash' }).click();
  await expect(dialog(page).getByText('This erases 1 task')).toBeFocused();
  await dialog(page).getByRole('button', { name: 'Close' }).click();
  await page.getByRole('button', { name: 'By group' }).click();
  await page.getByRole('button', { name: 'Car, edit group' }).click();
  await dialog(page).getByRole('button', { name: /Delete group/ }).click();
  await expect(page.getByRole('button', { name: 'Car, edit group' })).toHaveCount(0);
  await expect.poll(focused).not.toBe('BODY');
});

test('a day before the last time says that it is only added to the history', async ({ page }) => {
  await open(page, 'Water the plants');
  await dialog(page).getByRole('button', { name: 'Done earlier' }).click();
  await expect(dialog(page)).toContainText('Water the plants');
  const input = dialog(page).getByLabel('Or pick a day');
  const today = (await input.getAttribute('max'))!;
  await input.fill(Temporal.PlainDate.from(today).subtract({ days: 40 }).toString());
  await dialog(page).getByRole('button', { name: 'Save' }).click();
  await expect(toast(page)).toContainText('Water the plants: added to the history');
});

test('signed out from another device: it says why', async ({ page, taska }) => {
  taska.db.exec('DELETE FROM sessions');
  await card(page, 'Clean the oven').locator('[data-do]').click();
  await expect(page.getByText('This device was signed out. Sign in to go on.')).toBeVisible();
  await expect(page).toHaveTitle('Taska');
});

test('a slow connection shows that something is coming', async ({ page }) => {
  await page.route('**/api/settings', async (route) => { await new Promise((resolve) => setTimeout(resolve, 1200)); await route.continue(); });
  await page.getByRole('button', { name: 'Settings' }).click();
  await expect(dialog(page).getByText('Loading…')).toBeVisible();
  await expect(dialog(page).getByRole('button', { name: /Backups/ })).toBeVisible();
});

test('stopping with ntfy asks first, and a wrong server stays in view', async ({ page, taska }) => {
  await page.getByRole('button', { name: 'Settings' }).click();
  await dialog(page).getByRole('button', { name: /Phone messages/ }).click();
  await dialog(page).getByRole('button', { name: 'Connect your phone' }).click();
  await dialog(page).getByText('Own server, token and address').click();
  await dialog(page).getByLabel('Server').fill('https://ntfy.example.com');
  taska.ntfy.fails = 'Could not reach https://ntfy.example.com.';
  await dialog(page).getByRole('button', { name: 'Save and send a test' }).click();
  await expect(dialog(page).getByRole('alert')).toContainText('Could not reach');
  await expect(dialog(page).getByLabel('Server')).toBeVisible();
  taska.ntfy.fails = '';
  await dialog(page).getByRole('button', { name: 'Save and send a test' }).click();
  await expect(dialog(page).getByText('ntfy has accepted the message.')).toBeFocused();
  await dialog(page).getByRole('button', { name: 'Yes, it arrived' }).click();
  await dialog(page).getByRole('button', { name: /Connection to ntfy/ }).click();
  await dialog(page).getByRole('button', { name: 'Stop using ntfy' }).click();
  await dialog(page).getByRole('button', { name: 'Keep it' }).click();
  await dialog(page).getByRole('button', { name: 'Stop using ntfy' }).click();
  await dialog(page).getByRole('button', { name: 'Stop', exact: true }).click();
  await expect(dialog(page).getByRole('button', { name: 'Connect your phone' })).toBeVisible();
});

const slowly = async (page: Page, path: string, time = 900) => page.route(path, async (route) => {
  if (route.request().method() === 'POST') await new Promise((resolve) => setTimeout(resolve, time));
  await route.continue();
});

for (const from of ['add', 'edit']) {
  test(`signed out while saving (${from}): the sign-in page, not another website`, async ({ page, taska }) => {
    if (from === 'edit') {
      await open(page, 'Clean the oven');
      await dialog(page).getByRole('button', { name: 'Edit' }).click();
      await dialog(page).getByLabel('Notes').fill('Something');
    } else await startTyping(page);
    taska.db.exec('DELETE FROM sessions');
    await dialog(page).getByRole('button', { name: from === 'edit' ? 'Save' : 'Add task' }).click();
    await expect(page.getByText('This device was signed out.')).toBeVisible();
    await page.waitForTimeout(300);
    expect(page.url()).toBe(`${taska.url}/`);
    await page.getByLabel('Password').fill('taska demo');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await open(page, 'Clean the oven');
  });
}

test('a late answer leaves the next window alone', async ({ page, taska }) => {
  await slowly(page, '**/api/tasks/**');
  await open(page, 'Clean the oven');
  await dialog(page).getByRole('button', { name: 'Edit' }).click();
  await dialog(page).getByLabel('Notes').fill('Saved after all');
  await dialog(page).getByRole('button', { name: 'Save' }).click();
  await dialog(page).getByRole('button', { name: 'Close' }).click();
  await page.getByRole('button', { name: 'Throw away' }).click();
  await startTyping(page);
  await expect.poll(() => taska.store.tasks().find(({ name }) => name === 'Clean the oven')?.notes).toBe('Saved after all');
  await page.waitForTimeout(300);
  await expect(dialog(page).getByLabel('Name', { exact: true })).toHaveValue('Half a thought');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('alertdialog')).toBeVisible();
});

test('leaving a window while it saves never leaves Taska', async ({ page, taska }) => {
  await slowly(page, '**/api/settings/**', 600);
  await page.getByRole('button', { name: 'Settings' }).click();
  await dialog(page).getByRole('button', { name: /Trash, export/ }).click();
  await dialog(page).getByRole('button', { name: /Time zone/ }).click();
  await dialog(page).getByLabel('Where you live').selectOption('America/New_York');
  await dialog(page).getByRole('button', { name: 'Save' }).click();
  await dialog(page).getByRole('button', { name: 'Close' }).click();
  await page.getByRole('button', { name: 'Throw away' }).click();
  await page.waitForTimeout(1000);
  expect(page.url()).toBe(`${taska.url}/`);
  // Neither does pressing Escape or Close twice without any pause.
  for (const press of [() => document.querySelector('dialog')!, () => document.querySelector('dialog [aria-label="Close"]')!]) {
    await open(page, 'Clean the oven');
    await page.waitForTimeout(350);
    await page.evaluate((source) => {
      const target = (0, eval)(`(${source})`)() as HTMLElement;
      for (let i = 0; i < 3; i++) {
        target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        if (target.matches('button')) target.click();
      }
    }, press.toString());
    await expect(dialog(page)).toBeHidden();
    await page.waitForTimeout(200);
    expect(page.url()).toBe(`${taska.url}/`);
  }
});

test('a failed Undo does not hide what was not saved', async ({ page, taska }) => {
  await card(page, 'Change bed sheets').locator('[data-do]').click();
  await expect(toast(page)).toContainText('Change bed sheets');
  await page.route('**/api/undo', async (route) => { await new Promise((resolve) => setTimeout(resolve, 700)); await route.abort(); });
  await page.route('**/api/tasks/**', (route) => route.abort());
  await toast(page).getByRole('button', { name: 'Undo' }).click();
  await card(page, 'Descale the kettle').locator('[data-do]').click();
  await page.waitForTimeout(1000);
  await expect(toast(page)).toContainText('Not saved: Descale the kettle.');
  await page.unrouteAll();
  await toast(page).getByRole('button', { name: 'Try again' }).click();
  await expect(text(page, 'Descale the kettle')).toHaveText('9 weeks left');
  // And after that, both can still be undone.
  for (const name of ['Descale the kettle', 'Change bed sheets']) {
    await expect(toast(page)).toContainText(name);
    await page.waitForTimeout(450);
    await toast(page).getByRole('button', { name: 'Undo' }).click();
  }
  await expect(toast(page)).toBeHidden();
  expect(taska.store.tasks().filter(({ doneToday }) => doneToday)).toHaveLength(0);
});

test('the Back button still works after a reload', async ({ page, taska }) => {
  await open(page, 'Clean the oven');
  await dialog(page).getByRole('button', { name: 'Edit' }).click();
  await page.reload();
  await expect(card(page, 'Clean the oven')).toBeVisible();
  await page.goBack();
  await open(page, 'Clean the oven');
  await page.goBack();
  await expect(dialog(page)).toBeHidden();
  expect(page.url()).toBe(`${taska.url}/`);
});

test('the phone message follows the rhythm until you choose one', async ({ page, taska }) => {
  const find = () => taska.store.tasks().find(({ name }) => name === 'Clean the oven')!;
  const edit = async () => { await open(page, 'Clean the oven'); await dialog(page).getByRole('button', { name: 'Edit' }).click(); };
  await edit();
  const message = dialog(page).getByLabel('Phone message');
  await expect(message).toHaveValue('daily');
  await dialog(page).getByLabel('Unit').selectOption('days');
  await expect(message).toHaveValue('none');
  await dialog(page).getByRole('button', { name: 'Save' }).click();
  await expect(dialog(page)).toBeHidden();
  expect(find()).toMatchObject({ unit: 'd', message: 'none' });
  await edit();
  await message.selectOption('daily');
  await dialog(page).getByLabel('Every').fill('2');
  await dialog(page).getByRole('button', { name: 'Save' }).click();
  await expect(dialog(page)).toBeHidden();
  expect(find()).toMatchObject({ every: 2, message: 'daily' });
});
