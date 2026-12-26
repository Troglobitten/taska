import { card, dialog, expect, names, open, test, toast } from './taska.ts';

test('adding a task takes a name and one press', async ({ page }) => {
  await page.getByRole('button', { name: 'Add a task' }).click();
  await expect(dialog(page).getByLabel('Name', { exact: true })).toBeFocused();
  await page.keyboard.type('Clean the fridge');
  await expect(dialog(page).getByRole('status')).toHaveText('7 days');
  await page.keyboard.press('Enter');
  await expect(dialog(page)).toBeHidden();
  await expect(card(page, 'Clean the fridge').locator('.open span')).toHaveText('7 days left');
  await expect(card(page, 'Clean the fridge').locator('.open')).toBeFocused();
  await expect(toast(page)).toContainText('Clean the fridge added');
  await toast(page).getByRole('button', { name: 'Undo' }).click();
  await expect(card(page, 'Clean the fridge')).toHaveCount(0);
});

test('adding with a rhythm, a new group and the time that is left', async ({ page }) => {
  await page.getByRole('button', { name: 'Add a task' }).click();
  const form = dialog(page);
  await form.getByLabel('Name', { exact: true }).fill('Bleed the radiators');
  await form.getByLabel('Every').fill('3');
  await form.getByLabel('Unit').selectOption('months');
  await expect(form.getByRole('status')).toHaveText('3 months');
  await form.getByLabel('Group').selectOption('New group…');
  await expect(form.getByLabel('Name of the new group')).toBeFocused();
  await form.getByLabel('Name of the new group').fill('Heating');
  await form.getByLabel('Time left').fill('10');
  await expect(form.getByRole('status')).toHaveText('10 days');
  await form.getByRole('button', { name: 'Add task' }).click();
  await expect(card(page, 'Bleed the radiators').locator('.open span')).toHaveText('10 days left');
  await page.getByRole('button', { name: 'By group' }).click();
  await expect(page.getByRole('button', { name: 'Heating, edit group' })).toBeVisible();
});

test('says what is missing, next to the field, and keeps what you typed', async ({ page }) => {
  await page.getByRole('button', { name: 'Add a task' }).click();
  const form = dialog(page);
  await form.getByRole('button', { name: 'Add task' }).click();
  await expect(form.getByRole('alert')).toHaveText('Give it a name.');
  await expect(form.getByLabel('Name', { exact: true })).toBeFocused();
  await form.getByLabel('Name', { exact: true }).fill('Something');
  await form.getByLabel('Every').fill('');
  await form.getByRole('button', { name: 'Add task' }).click();
  await expect(form.getByRole('alert')).toHaveText('Use a whole number from 1 to 999.');
  await form.getByLabel('Name', { exact: true }).fill('x'.repeat(81));
  await form.getByLabel('Every').fill('1');
  await form.getByRole('button', { name: 'Add task' }).click();
  await expect(form.getByRole('alert')).toHaveText('Keep the name to 80 characters.');
  await form.getByLabel('Name', { exact: true }).fill('Something');
  // A click beside the window doesn't throw it away.
  await page.mouse.click(5, 5);
  await expect(form.getByLabel('Name', { exact: true })).toHaveValue('Something');
  await page.route('**/api/tasks', (route) => route.abort());
  await form.getByLabel('Every').fill('2');
  await form.getByRole('button', { name: 'Add task' }).click();
  await expect(form.getByRole('alert')).toContainText('Not saved.');
  await page.unroute('**/api/tasks');
  await form.getByRole('button', { name: 'Add task' }).click();
  await expect(card(page, 'Something')).toBeVisible();
});

test('editing keeps the notes safe and shows them as plain text', async ({ page }) => {
  await open(page, 'Clean the oven');
  await dialog(page).getByRole('button', { name: 'Edit' }).click();
  await expect(dialog(page).getByLabel('Time left')).toHaveCount(0);
  await dialog(page).getByLabel('Notes').fill('First line\n<img src=x onerror=alert(1)> [x](javascript:alert(1))');
  await dialog(page).getByLabel('Every').fill('4');
  await dialog(page).getByRole('button', { name: 'Save' }).click();
  await expect(toast(page)).toContainText('Clean the oven: saved');
  await open(page, 'Clean the oven');
  await expect(dialog(page).locator('.note')).toHaveText('First line\n<img src=x onerror=alert(1)> [x](javascript:alert(1))');
  await expect(dialog(page).locator('img, .note a')).toHaveCount(0);
  await expect(dialog(page)).toContainText('Every 4 months · Kitchen');
});

test('two people editing the same task: nothing is overwritten', async ({ page, taska }) => {
  await open(page, 'Clean the oven');
  await dialog(page).getByRole('button', { name: 'Edit' }).click();
  const task = taska.store.tasks().find(({ name }) => name === 'Clean the oven')!;
  taska.store.change(() => taska.store.editTask(task.id, { ...task, name: 'Clean the big oven', notes: 'From the other phone' }));
  await dialog(page).getByLabel('Notes').fill('Mine');
  await dialog(page).getByRole('button', { name: 'Save' }).click();
  await expect(dialog(page).getByRole('alert')).toContainText('Someone changed this task in the meantime.');
  await expect(dialog(page).getByLabel('Notes')).toHaveValue('Mine');
  // What you didn't touch yourself now shows what the other one made of it.
  await expect(dialog(page).getByLabel('Name', { exact: true })).toHaveValue('Clean the big oven');
  expect(taska.store.tasks().find(({ id }) => id === task.id)?.notes).toBe('From the other phone');
  await dialog(page).getByRole('button', { name: 'Save' }).click();
  await expect(dialog(page)).toBeHidden();
  expect(taska.store.tasks().find(({ id }) => id === task.id)).toMatchObject({ name: 'Clean the big oven', notes: 'Mine' });
});

test('a message of its own', async ({ page, taska }) => {
  await open(page, 'Water the plants');
  await dialog(page).getByRole('button', { name: 'Edit' }).click();
  await dialog(page).getByLabel('Phone message').selectOption('Its own message');
  await dialog(page).getByLabel('When').selectOption('1 week before');
  await dialog(page).getByRole('button', { name: 'Save' }).click();
  await expect(dialog(page).getByRole('alert')).toHaveText('That is longer than the task takes to come round.');
  await dialog(page).getByLabel('When').selectOption('3 days before');
  await dialog(page).getByRole('button', { name: 'Save' }).click();
  await expect(dialog(page)).toBeHidden();
  expect(taska.store.tasks().find(({ name }) => name === 'Water the plants')).toMatchObject({ message: 'own', messageBefore: 3 });
});

test('delete, trash and put back', async ({ page }) => {
  await open(page, 'Clean the oven');
  await dialog(page).getByRole('button', { name: 'Edit' }).click();
  await dialog(page).getByRole('button', { name: 'Delete' }).click();
  await expect(card(page, 'Clean the oven')).toHaveCount(0);
  await expect(toast(page)).toContainText('Clean the oven: deleted');
  await page.getByRole('button', { name: 'Settings' }).click();
  await dialog(page).getByRole('button', { name: /Trash/ }).click();
  await dialog(page).getByRole('button', { name: 'Trash 1 task' }).click();
  await dialog(page).getByRole('button', { name: 'Put back Clean the oven' }).click();
  await expect(card(page, 'Clean the oven').locator('.open span')).toHaveText('7 weeks left');
});

test('emptying the trash asks first', async ({ page, taska }) => {
  const { id } = taska.store.tasks().find(({ name }) => name === 'Clean the oven')!;
  taska.store.change(() => taska.store.deleteTask(id));
  await page.reload();
  await page.getByRole('button', { name: 'Settings' }).click();
  await dialog(page).getByRole('button', { name: /Trash/ }).click();
  await dialog(page).getByRole('button', { name: 'Trash 1 task' }).click();
  await dialog(page).getByRole('button', { name: 'Empty the trash' }).click();
  await expect(dialog(page)).toContainText('This erases 1 task and the history for good.');
  await dialog(page).getByRole('button', { name: 'Keep them' }).click();
  expect(taska.store.trash()).toHaveLength(1);
  await dialog(page).getByRole('button', { name: 'Empty the trash' }).click();
  await dialog(page).getByRole('button', { name: 'Erase for good' }).click();
  await expect(toast(page)).toContainText('The trash is empty');
  expect(taska.store.trash()).toHaveLength(0);
});

test('renaming and deleting a group', async ({ page }) => {
  await page.getByRole('button', { name: 'By group' }).click();
  await page.getByRole('button', { name: 'Car, edit group' }).click();
  await dialog(page).getByLabel('Name', { exact: true }).fill('Garage');
  await dialog(page).getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('button', { name: 'Garage, edit group' })).toBeFocused();
  await page.getByRole('button', { name: 'Garage, edit group' }).click();
  await dialog(page).getByRole('button', { name: 'Delete group, keep 2 tasks' }).click();
  await expect(page.getByRole('region', { name: 'No group' }).locator('b')).toHaveText(['Check tyre pressure', 'Wash the car']);
  await toast(page).getByRole('button', { name: 'Undo' }).click();
  await expect(page.getByRole('region', { name: 'Garage' }).locator('b')).toHaveText(['Check tyre pressure', 'Wash the car']);
});

test.describe('an empty Taska', () => {
  test.use({ samples: false });
  test('invites you to add something', async ({ page }) => {
    await expect(page.getByText('Nothing here yet. Add the first thing that comes round again.')).toBeVisible();
    await page.getByRole('button', { name: 'Add a task' }).click();
    await dialog(page).getByLabel('Name', { exact: true }).fill('First');
    await dialog(page).getByLabel('Time left').fill('0');
    await dialog(page).getByRole('button', { name: 'Add task' }).click();
    await expect.poll(() => names(page, 'About now')).toEqual(['First']);
  });
});
