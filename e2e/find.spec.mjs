// The search looks through the whole diff, also where the browser's own search cannot see.
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from './fixture.mjs';

const file = (page, name) => page.locator(`.file[data-path="${name}"]`);
const field = (page) => page.getByRole('textbox', { name: 'Search files, code and comments' });
const count = (page) => page.locator('#find-count');
/** What is highlighted as the current match, read back from the browser. */
const current = (page) => page.evaluate(() => [...CSS.highlights.get('find-now')].map(String));

test('matches are found, counted and stepped through, in code and in comments', async ({ page, review }) => {
  void review;
  await page.locator('main').focus();
  await page.keyboard.press('ControlOrMeta+f');
  await expect(field(page)).toBeFocused();
  await page.keyboard.type('TOTAL * 0.2');
  await expect(count(page)).toHaveText(/^1 of 1, app\.js line 31$/);
  // Half of the text already finds the same line, so the count alone does not say that the search is done.
  await expect.poll(() => current(page)).toEqual(['total * 0.2']);

  await field(page).fill('20%');
  await expect(count(page)).toHaveText(/^1 of 1, in a comment on app\.js$/);
  expect(await current(page)).toEqual(['20%']);

  await field(page).fill('total');
  await expect(count(page), 'it goes on from the last match').toHaveText(/^2 of 2/);
  await page.keyboard.press('Enter');
  await expect(count(page), 'and around').toHaveText(/^1 of 2/);
  await page.keyboard.press('Shift+Enter');
  await expect(count(page)).toHaveText(/^2 of 2/);
  await page.getByRole('button', { name: 'Previous match' }).click();
  await expect(count(page)).toHaveText(/^1 of 2/);
  await page.getByRole('button', { name: 'Split' }).click();
  await expect.poll(() => current(page), 'also in the split layout').toEqual(['total']);

  await field(page).fill('(no such [thing');
  await expect(count(page)).toHaveText('No match');
  await expect(page.getByRole('button', { name: 'Next match' })).toBeDisabled();
  await field(page).fill('const tax');
  await expect(count(page)).toHaveText(/^\d of \d, app\.js line 31$/);
  await field(page).press('Escape');
  await expect(page.locator('#find')).toBeHidden();
  await expect(page.getByRole('button', { name: 'Comment on line 31', exact: true }).last(), 'the keyboard goes on from the match').toBeFocused();
  expect(await page.evaluate(() => CSS.highlights.get('find').size)).toBe(0);
});

test('the search with a match passes the accessibility rules', async ({ page, review }) => {
  void review;
  await page.getByRole('button', { name: 'Search the diff' }).click();
  await field(page).fill('TOTAL * 0.2');
  await expect.poll(() => current(page)).toEqual(['total * 0.2']);
  expect((await new AxeBuilder({ page }).setLegacyMode().analyze()).violations.map((v) => v.id)).toEqual([]);
});

test('a closed file opens for its match, and closes again when the search moves on', async ({ page, review }) => {
  void review;
  await file(page, 'app.js').getByLabel('Viewed').check();
  await page.getByRole('button', { name: 'Search the diff' }).click();
  await field(page).fill('const tax');
  await expect(file(page, 'app.js')).not.toHaveClass(/collapsed/);
  await field(page).fill('nothing like it');
  await expect(count(page)).toHaveText('No match');
  await expect(file(page, 'app.js')).toHaveClass(/collapsed/);
  await expect(file(page, 'app.js').getByLabel('Viewed')).toBeChecked();
});

test('the name of a file is found, and the file stays closed', async ({ page, review }) => {
  void review;
  await file(page, 'new.js').getByLabel('Viewed').check();
  await page.getByRole('button', { name: 'Search the diff' }).click();
  await field(page).fill('NEW.js');
  await expect(count(page)).toHaveText('1 of 1, the name of new.js');
  expect(await current(page)).toEqual(['new.js']);
  await expect(file(page, 'new.js')).toHaveClass(/collapsed/);
  await field(page).press('Escape');
  await expect(page.getByRole('button', { name: 'Collapse or expand new.js' })).toBeFocused();
});

test('comments that change while the search is open are counted again', async ({ page, review }) => {
  void review;
  await page.getByRole('button', { name: 'Search the diff' }).click();
  await field(page).fill('unusual');
  await expect(count(page)).toHaveText('No match');
  await file(page, 'app.js').getByRole('button', { name: 'Comment on line 31', exact: true }).last().click();
  await page.locator('.composer textarea').fill('An unusual rate.');
  await page.getByRole('button', { name: 'Add comment' }).click();
  await expect(count(page)).toHaveText(/^1 of 1, in a comment on app\.js$/);
  await page.locator('.thread', { hasText: 'unusual' }).getByRole('button', { name: 'Resolve' }).click();
  await field(page).press('Enter');
  await expect(page.locator('.thread', { hasText: 'unusual' }).locator('.comment'), 'a resolved thread shows its match').toBeVisible();
});

test.describe('in a large change', () => {
  test.use({ manyFiles: true });
  test('a match far below is found although its file was never drawn', async ({ page, review }) => {
    void review;
    const far = file(page, 'part-40.js');
    await expect(far.locator('td.code'), 'the page has not drawn it').toHaveCount(0);
    await page.getByRole('button', { name: 'Search the diff' }).click();
    await field(page).fill('needle');
    await expect(count(page)).toHaveText(/^1 of 1, part-40\.js line 40$/);
    const line = far.locator('tr.row', { hasText: 'needle' });
    await expect(line).toBeInViewport({ ratio: 1 });
    await page.waitForTimeout(400); // files around it are drawn meanwhile
    await expect(line).toBeInViewport({ ratio: 1 });
    await expect(page.locator('.file.current')).toHaveAttribute('data-path', 'part-40.js');
  });
});

test('without text highlights the line is marked instead', async ({ page, review }) => {
  void review;
  await page.addInitScript(() => delete window.Highlight);
  await page.reload();
  await page.getByRole('button', { name: 'Search the diff' }).click();
  await field(page).fill('const tax');
  await expect(page.locator('tr.found')).toHaveCount(1);
  await expect(page.locator('tr.found')).toContainText('const tax');
  await field(page).press('Escape');
  await expect(page.locator('.found')).toHaveCount(0);
});

test('the columns have names, and the theme button follows the system', async ({ page, review }) => {
  void review;
  await expect(page.getByRole('table', { name: 'Changes in app.js' }).getByRole('columnheader')).toHaveText(['Old line', 'New line', 'Code']);
  await page.getByRole('button', { name: 'Split' }).click();
  await expect(page.getByRole('table', { name: 'Changes in app.js' }).getByRole('columnheader')).toHaveText(['Old line', 'Old code', 'New line', 'New code']);
  await page.emulateMedia({ colorScheme: 'light' });
  await expect(page.locator('#theme')).toHaveAccessibleName('Switch to dark theme');
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(page.locator('#theme')).toHaveAccessibleName('Switch to light theme');
});
