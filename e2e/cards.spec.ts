import { card, dialog, expect, names, open, test, toast } from './taska.ts';

test('shows what is about now, what is coming up and what is paused', async ({ page, taska }) => {
  expect(taska).toBeTruthy();
  expect(await names(page, 'About now')).toEqual(['Change bed sheets', 'Water the plants', 'Descale the kettle']);
  expect(await names(page, 'Paused')).toEqual(['Mow the lawn']);
  await expect(card(page, 'Change bed sheets')).toHaveClass(/late/);
  await expect(card(page, 'Descale the kettle')).toHaveClass(/now/);
  // Every card has a bar and a button, everywhere.
  const count = await page.locator('[data-card]').count();
  expect(count).toBe(13);
  await expect(page.locator('[data-card] .slot i')).toHaveCount(count);
  await expect(page.locator('[data-card] [data-do]')).toHaveCount(count);
});

test('done: the bar refills in place, the card moves on, and you can undo', async ({ page, taska }) => {
  const plants = card(page, 'Water the plants');
  await plants.getByRole('button', { name: 'Water the plants: done' }).click();
  await expect(plants.locator('.open span')).toHaveText('7 days left');
  expect(await names(page, 'About now')).toContain('Water the plants');
  await expect.poll(() => names(page, 'About now')).toEqual(['Change bed sheets', 'Descale the kettle']);
  expect(await names(page, 'Coming up')).toContain('Water the plants');
  await expect(toast(page)).toContainText('Water the plants: 7 days left');
  await toast(page).getByRole('button', { name: 'Undo' }).click();
  await expect(plants.locator('.open span')).toHaveText('1 day overdue');
  await expect(toast(page)).toBeHidden();
  expect(taska.store.tasks().find(({ name }) => name === 'Water the plants')?.left).toBe(-1);
});

test('several quick ones after each other are all saved and undone one by one', async ({ page }) => {
  for (const name of ['Change bed sheets', 'Water the plants', 'Descale the kettle']) await card(page, name).locator('[data-do]').click();
  await expect(page.getByText('Nothing needs doing right now.')).toBeVisible();
  for (const text of ['Descale the kettle: 9 weeks left', 'Water the plants: 7 days left', 'Change bed sheets: 4 weeks left']) {
    await expect(toast(page)).toContainText(text);
    // Faster than this counts as a double tap.
    await page.waitForTimeout(450);
    await toast(page).getByRole('button', { name: 'Undo' }).click();
  }
  await expect.poll(() => names(page, 'About now')).toEqual(['Change bed sheets', 'Water the plants', 'Descale the kettle']);
});

test('doing it twice on one day counts once and says so', async ({ page, taska }) => {
  const oven = card(page, 'Clean the oven');
  await oven.locator('[data-do]').click();
  await expect(oven).not.toHaveClass(/fill/);
  await page.reload();
  await oven.locator('[data-do]').click();
  await expect(toast(page)).toContainText('Clean the oven: already done today');
  const { id } = taska.store.tasks().find(({ name }) => name === 'Clean the oven')!;
  expect(taska.store.history(id)).toHaveLength(3);
});

test('a double click on "Mark as done" does not hit the card behind it', async ({ page, taska }) => {
  await open(page, 'Clean the oven');
  const button = dialog(page).getByRole('button', { name: 'Mark as done' });
  await button.click({ trial: true });
  const box = (await button.boundingBox())!;
  await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2);
  await expect(toast(page)).toContainText('Clean the oven: 3 months left');
  await expect(dialog(page)).toBeHidden();
  expect(taska.db.prepare('SELECT count(*) AS n FROM completions WHERE day = (SELECT max(day) FROM completions)').get()).toEqual({ n: 1 });
});

test('a double click on a card only opens it', async ({ page }) => {
  for (const name of ['Change bed sheets', 'Vacuum downstairs', 'Clean the oven', 'Mow the lawn']) {
    const target = card(page, name).locator('.open b');
    await target.scrollIntoViewIfNeeded();
    await target.dblclick();
    await expect(dialog(page).getByRole('heading', { name })).toBeVisible();
    await page.waitForTimeout(350);
    await expect(toast(page)).toBeHidden();
    await dialog(page).getByRole('button', { name: 'Close' }).click();
    await expect(dialog(page)).toBeHidden();
  }
});

test('done earlier, and the history', async ({ page }) => {
  await open(page, 'Water the plants');
  await dialog(page).getByRole('button', { name: 'Done earlier' }).click();
  await dialog(page).getByRole('button', { name: '2 days' }).click();
  await expect(card(page, 'Water the plants').locator('.open span')).toHaveText('5 days left');
  await expect.poll(() => names(page, 'Coming up')).toContain('Water the plants');

  await open(page, 'Water the plants');
  await dialog(page).getByRole('button', { name: 'History' }).click();
  await expect(dialog(page).getByRole('listitem')).toHaveText([/2 days ago/, /8 days ago/, /2 weeks ago/, /3 weeks ago/]);
  await dialog(page).getByRole('button', { name: /^Remove/ }).first().click();
  await expect(card(page, 'Water the plants').locator('.open span')).toHaveText('1 day overdue');
  await toast(page).getByRole('button', { name: 'Undo' }).click();
  await expect(card(page, 'Water the plants').locator('.open span')).toHaveText('5 days left');
});

test('a day from the calendar', async ({ page, taska }) => {
  await open(page, 'Water the plants');
  await dialog(page).getByRole('button', { name: 'Done earlier' }).click();
  await dialog(page).getByRole('button', { name: 'Save' }).click();
  await expect(dialog(page).getByRole('alert')).toHaveText('Pick today or a day in the past ten years.');
  const day = taska.clock().toZonedDateTimeISO('Europe/Berlin').toPlainDate().subtract({ days: 4 }).toString();
  await dialog(page).getByLabel('Or pick a day').fill(day);
  await dialog(page).getByRole('button', { name: 'Save' }).click();
  await expect(card(page, 'Water the plants').locator('.open span')).toHaveText('3 days left');
});

test('pause and resume', async ({ page }) => {
  await open(page, 'Vacuum downstairs');
  await dialog(page).getByRole('button', { name: 'Pause' }).click();
  await expect.poll(() => names(page, 'Paused')).toEqual(['Vacuum downstairs', 'Mow the lawn']);
  await expect(card(page, 'Vacuum downstairs').locator('.open span')).toHaveText('Paused');
  await card(page, 'Vacuum downstairs').getByRole('button', { name: 'Vacuum downstairs: resume' }).click();
  await expect(card(page, 'Vacuum downstairs').locator('.open span')).toHaveText('4 days left');
});

test('cards or list, by time or by group, remembered on this device', async ({ page }) => {
  await page.getByRole('button', { name: 'By group' }).click();
  await page.getByRole('button', { name: 'Show as list' }).click();
  const groups = ['Bathroom', 'Bedroom', 'Car', 'Garden', 'Kitchen', 'Living room', 'Whole house'];
  await expect(page.locator('button.gname')).toHaveText(groups);
  await page.reload();
  await expect(page.locator('button.gname')).toHaveText(groups);
  await expect(page.locator('.list')).toHaveCount(groups.length);
  await expect(page.locator('[data-card] [data-do]')).toHaveCount(13);
  await expect(page.locator('[data-card] .slot i')).toHaveCount(13);
  await page.getByRole('button', { name: 'Show as cards' }).click();
  await page.getByRole('button', { name: 'By time' }).click();
  await expect(page.getByRole('heading', { name: 'About now' })).toBeVisible();
});

test('without a connection nothing pretends to be saved, and trying again counts once', async ({ page, taska }) => {
  await page.route('**/api/tasks/**', async (route) => { await route.fetch(); await route.abort(); });
  await card(page, 'Water the plants').locator('[data-do]').click();
  await expect(toast(page)).toContainText('Not saved: Water the plants. There is no connection with Taska.');
  await expect(card(page, 'Water the plants').locator('.open span')).toHaveText('1 day overdue');
  await page.unroute('**/api/tasks/**');
  await toast(page).getByRole('button', { name: 'Try again' }).click();
  await expect(card(page, 'Water the plants').locator('.open span')).toHaveText('7 days left');
  await expect(toast(page)).toContainText('Water the plants: 7 days left');
  await toast(page).getByRole('button', { name: 'Undo' }).click();
  await expect(card(page, 'Water the plants').locator('.open span')).toHaveText('1 day overdue');
  expect(taska.store.tasks().find(({ name }) => name === 'Water the plants')?.left).toBe(-1);
});

test('what someone else does appears when you come back', async ({ page, taska }) => {
  const { id } = taska.store.tasks().find(({ name }) => name === 'Clean the oven')!;
  await open(page, 'Clean the oven');
  taska.store.change(() => taska.store.deleteTask(id));
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(dialog(page)).toBeHidden();
  await expect(card(page, 'Clean the oven')).toHaveCount(0);
  await expect(toast(page)).toContainText('deleted on another device');
  await page.route('**/api/home', (route) => route.abort());
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.getByText(/No connection with Taska. This is how it was at \d\d:\d\d/)).toBeVisible();
  await page.unroute('**/api/home');
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.getByText(/No connection with Taska/)).toBeHidden();
});

test('works with only a keyboard', async ({ page, isMobile }) => {
  test.skip(isMobile, 'Phones have no keyboard');
  await card(page, 'Change bed sheets').locator('[data-do]').focus();
  await page.keyboard.press('Enter');
  // The focus goes on with the next thing to do.
  await expect(card(page, 'Water the plants').locator('[data-do]')).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Enter');
  await expect(dialog(page)).toBeVisible();
  await dialog(page).getByRole('button', { name: 'Edit' }).press('Enter');
  await expect(dialog(page).getByRole('heading', { name: 'Edit' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog(page).getByRole('heading', { name: 'Water the plants' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toBeHidden();
  await expect(card(page, 'Water the plants').locator('.open')).toBeFocused();
});
