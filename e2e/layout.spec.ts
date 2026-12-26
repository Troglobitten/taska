import type { Page } from '@playwright/test';
import { dialog, expect, open, test } from './taska.ts';

/** Nothing sticks out, and every button is big enough for a thumb. */
async function check(page: Page, where: string) {
  const problems = await page.evaluate(() => {
    const found: string[] = [];
    const width = document.documentElement.clientWidth;
    if (document.documentElement.scrollWidth > width) found.push(`page scrolls sideways: ${document.documentElement.scrollWidth} > ${width}`);
    const root = document.querySelector('dialog[open]') ?? document.body;
    for (const element of root.querySelectorAll<HTMLElement>('button, a.item, input, select, textarea, .card, h1')) {
      const box = element.getBoundingClientRect();
      if (!box.width || element.classList.contains('vh') || getComputedStyle(element).opacity === '0') continue;
      const name = `${element.tagName} ${element.ariaLabel ?? element.textContent?.trim().slice(0, 30)}`;
      if (box.left < -0.5 || box.right > width + 0.5) found.push(`${name} sticks out`);
      if (!element.matches('button, a.item')) continue;
      // The area you can press can be bigger than what you see.
      const after = getComputedStyle(element, '::after');
      const extra = after.position === 'absolute' ? -2 * parseFloat(after.top) : 0;
      const height = element.matches('.open') ? element.closest('.card')!.getBoundingClientRect().height : box.height + Math.max(0, extra);
      if (height < 43.5 && !element.closest('.seg')) found.push(`${name} is only ${height}px high`);
    }
    return found;
  });
  expect(problems, where).toEqual([]);
}

for (const colorScheme of ['light', 'dark'] as const) {
  test(`every screen fits, ${colorScheme}`, async ({ page, taska }) => {
    test.slow();
    await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
    const { store } = taska;
    const long = store.tasks().find(({ name }) => name === 'Clean the oven')!;
    store.change(() => store.editTask(long.id, { ...long, name: 'Hottentottententententoonstellingsmakersgereedschap and a lot more words here', notes: `${'x'.repeat(200)} ${'word '.repeat(100)}`, newGroup: 'Donaudampfschiffahrtsgesellschaftskapi' }));
    const original = page.viewportSize()!;
    for (const width of original.width < 400 ? [original.width, 320] : [original.width]) {
      await page.setViewportSize({ ...original, width });
      await page.goto(taska.url);
      for (const view of ['By time', 'By group']) {
        await page.getByRole('button', { name: view }).click();
        await check(page, `${view}, cards, ${width}`);
        await page.getByRole('button', { name: 'Show as list' }).click();
        await check(page, `${view}, list, ${width}`);
        await page.getByRole('button', { name: 'Show as cards' }).click();
      }
      await page.getByRole('button', { name: 'By time' }).click();
      await open(page, 'Hottentottententententoonstellingsmakersgereedschap and a lot more words here');
      await check(page, `task, ${width}`);
      for (const name of ['Done earlier', 'Edit', 'History']) {
        await dialog(page).getByRole('button', { name }).click();
        await check(page, `${name}, ${width}`);
        await dialog(page).getByRole('button', { name: 'Back' }).click();
      }
      await dialog(page).getByRole('button', { name: 'Close' }).click();
      await page.getByRole('button', { name: 'Add a task' }).click();
      await check(page, `add, ${width}`);
      await dialog(page).getByRole('button', { name: 'Close' }).click();
      await page.getByRole('button', { name: 'Settings' }).click();
      for (const path of [['Phone messages', 'Connect your phone'], ['Backups'], ['Password and devices', 'Change password'], ['Trash, export and more', 'Trash'], ['Trash, export and more', 'Import'], ['Trash, export and more', 'Time zone']]) {
        for (const name of path) {
          await dialog(page).getByRole('button', { name: new RegExp(`^${name}`) }).click();
          await check(page, `${path.join(' > ')}, ${width}`);
        }
        for (const _ of path) await dialog(page).getByRole('button', { name: 'Back' }).click();
      }
      await dialog(page).getByRole('button', { name: 'Close' }).click();
    }
  });
}

test('the number of cards next to each other fits the screen', async ({ page }, { project }) => {
  const columns = await page.locator('.grid').nth(1).evaluate((grid) => getComputedStyle(grid).gridTemplateColumns.split(' ').length);
  expect(columns).toBe({ phone: 2, iphone: 2, tablet: 3, desktop: 5 }[project.name]);
});

test('nothing is loaded from anywhere else', async ({ page, taska }) => {
  const elsewhere: string[] = [];
  page.on('request', (request) => { if (!request.url().startsWith(taska.url) && !request.url().startsWith('data:')) elsewhere.push(request.url()); });
  await page.reload();
  await expect(page.locator('main')).toBeVisible();
  expect(elsewhere).toEqual([]);
  expect(await page.evaluate(() => document.fonts.load('16px "Figtree Variable"').then((found) => found.length))).toBeGreaterThan(0);
});
