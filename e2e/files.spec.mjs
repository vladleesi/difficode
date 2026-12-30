// Every kind of changed file, folders, long gaps, and what happens when the command stops.
import { expect, test } from './fixture.mjs';

const file = (page, name) => page.locator(`.file[data-path="${name}"]`);

test.describe('with every kind of file', () => {
  test.use({ everyKind: true });

  test('each one says what happened to it', async ({ page, review }) => {
    void review;
    await expect(file(page, 'logo.bin')).toContainText('Binary file. Its content is not shown.');
    await expect(file(page, 'src/lib/after.js')).toContainText('Renamed without changes.');
    await expect(file(page, 'src/lib/after.js').getByRole('heading')).toHaveText('src/lib/before.js → src/lib/after.js');
    await expect(file(page, 'src/lib/gone.js').locator('td.del.code')).toHaveText('export const gone = true;');
    await expect(file(page, 'new.js').locator('.tag')).toHaveText('new');
  });

  test('the diff has the same order as the file tree', async ({ page, review }) => {
    void review;
    const tree = await page.locator('#panel .leaf').evaluateAll((list) => list.map((leaf) => leaf.title));
    expect(tree).toEqual(await page.locator('.file').evaluateAll((list) => list.map((el) => el.dataset.path)));
    expect(tree[0]).toBe('src/lib/after.js');
    expect(tree.at(-1)).toBe('new.js');
  });

  test('folders close and open, and keep the keyboard', async ({ page, review }) => {
    void review;
    const folder = page.getByRole('button', { name: 'src/lib', exact: true });
    await expect(folder).toHaveAttribute('aria-expanded', 'true');
    await expect(page.locator('.leaf')).toHaveCount(6);
    await folder.press('Enter');
    await expect(folder).toHaveAttribute('aria-expanded', 'false');
    await expect(folder).toBeFocused();
    await expect(page.locator('.leaf')).toHaveCount(3);
    await page.keyboard.press('Enter');
    await expect(page.locator('.leaf')).toHaveCount(6);
  });

  test('a long gap opens step by step', async ({ page, review }) => {
    void review;
    const long = file(page, 'src/lib/long.js');
    await expect(long.locator('.hidden-count')).toHaveText('146 unchanged lines');
    await long.getByRole('button', { name: 'Show last 20' }).press('Enter');
    await expect(long.getByRole('button', { name: 'Comment on line 127', exact: true })).toBeFocused();
    await expect(long.locator('.hidden-count')).toHaveText('126 unchanged lines');
    await long.getByRole('button', { name: 'Show the lines below' }).click();
    await expect(long.getByRole('button', { name: 'Show first 20' })).toBeVisible();
    await long.getByRole('button', { name: 'Show all' }).first().click();
    await expect(long.getByText('step(1);', { exact: true })).toBeVisible();
  });
});

test('a removed line can be commented on in the split layout', async ({ page, review }) => {
  await page.getByRole('button', { name: 'Split' }).click();
  await file(page, 'app.js').locator('td.num.del').getByRole('button', { name: 'Comment on line 30', exact: true }).click();
  await page.keyboard.type('Why did this go?');
  await page.getByRole('button', { name: 'Add comment' }).click();
  await page.locator('#finish').click();
  await page.getByRole('button', { name: 'Submit review' }).click();
  await page.getByRole('button', { name: 'Send now and close tab' }).click();
  const { stdout } = await review.done;
  expect(stdout).toContain('Why did this go?');
  expect(stdout).toContain('const n30 = 30;');
});

test('Shift and a click comment on everything from the last line', async ({ page, review }) => {
  void review;
  const line = (n) => file(page, 'app.js').getByRole('button', { name: `Comment on line ${n}`, exact: true }).last();
  await line(28).click();
  await line(33).click({ modifiers: ['Shift'] });
  await expect(page.locator('.composer .range')).toHaveText('Lines 28–33');
  await expect(page.locator('.composer')).toHaveCount(1);
});

test('text that was not added is pointed out before the review goes', async ({ page, review }) => {
  void review;
  await page.keyboard.press('c');
  await page.keyboard.type('Forgotten');
  await page.locator('#finish').click();
  await expect(page.locator('#recap')).toContainText('1 comment box still has unsaved text, which will not be sent.');
  await expect(page.locator('#recap')).toContainText('2 files are not marked as viewed.');
  await page.getByRole('button', { name: 'Keep reviewing' }).click();
  await expect(page.locator('.composer textarea')).toHaveValue('Forgotten');
});

test('long comments fit their box while they are written', async ({ page, review }) => {
  void review;
  await page.keyboard.press('c');
  const box = page.locator('.composer textarea');
  await box.fill('One line.\n'.repeat(12));
  await expect.poll(() => box.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1);
});

test('the page says so when the command has stopped, and keeps the text', async ({ page, review }) => {
  review.expectError(/Failed to load resource/);
  await page.route('**/api/**', (route) => route.abort());
  await page.keyboard.press('v');
  await expect(page.getByRole('alert')).toContainText('Changes are not being saved');
  await page.locator('#finish').click();
  await page.locator('#summary').fill('Keep me.');
  await page.getByRole('button', { name: 'Submit review' }).click();
  await expect(page.locator('#finish-error')).toContainText('difficode is not running any more');
  await expect(page.locator('#summary')).toHaveValue('Keep me.');
  await page.unroute('**/api/**');
  await page.getByRole('button', { name: 'Submit review' }).click();
  await expect(page.getByRole('heading', { name: 'Review submitted' })).toBeVisible();
});

test('a line stays one line, also when its number is long', async ({ page, review }) => {
  await review.edit({ 30: Array.from({ length: 1100 }, (_, i) => `more(${i});`).join('\n') });
  await page.evaluate(() => fetch('/api/refresh', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }));
  // The answer takes long on a slow machine, because git reads the code again for it.
  await Promise.all([page.waitForResponse('**/api/review'), page.reload()]);
  const rows = file(page, 'app.js').locator('tr.row');
  await expect(rows.last()).toContainText('const n33');
  for (const layout of ['Unified', 'Split']) {
    await page.getByRole('button', { name: layout }).click();
    const heights = await rows.evaluateAll((list) => [...new Set(list.map((tr) => Math.round(tr.getBoundingClientRect().height)))]);
    expect(heights, layout).toEqual([24]);
    // Six digits are as long as it gets in a file that can still be read.
    const fits = await file(page, 'app.js').locator('table').evaluate((table) => {
      table.style.setProperty('--digits', 6);
      const button = [...table.querySelectorAll('.ln')].pop();
      button.textContent = '123456';
      return button.scrollWidth <= button.clientWidth && button.closest('tr').getBoundingClientRect().height === 24;
    });
    expect(fits, `${layout}, six digits`).toBe(true);
  }
});

test('the comment box says how to include more lines, until it was done once', async ({ page, review }) => {
  void review;
  const line = (n) => file(page, 'app.js').getByRole('button', { name: `Comment on line ${n}`, exact: true }).last();
  const hint = page.getByText('To include more lines, drag over their numbers');
  await page.keyboard.press('c');
  await expect(page.locator('.composer')).toContainText('Whole file');
  await expect(hint, 'a file has no lines to add').toHaveCount(0);
  await line(32).click();
  await expect(hint).toBeVisible();
  await page.locator('.composer textarea').fill('About these two');

  const [from, to] = [await line(32).boundingBox(), await line(33).boundingBox()];
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 4 });
  await page.mouse.up();
  await expect(page.locator('.composer')).toContainText('Lines 32–33');
  await expect(page.locator('.composer textarea'), 'the text stays').toHaveValue('About these two');
  await expect(hint).toHaveCount(0);

  await line(28).click();
  await expect(page.locator('.composer')).toContainText('Line 28');
  await expect(hint, 'known by now').toHaveCount(0);
});
