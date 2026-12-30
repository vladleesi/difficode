// What is new for the reviewer: since the last review, and while this one is open.
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from './fixture.mjs';

const file = (page, name) => page.locator(`.file[data-path="${name}"]`);
const FIRST = { 30: 'const total = sum(30);', 31: 'const tax = total * 0.2; // see "rates"' };

async function comment(page, line, text) {
  await file(page, 'app.js').getByRole('button', { name: `Comment on line ${line}`, exact: true }).last().click();
  await page.locator('.composer textarea').fill(text);
  await page.getByRole('button', { name: 'Add comment' }).click();
}
async function send(page) {
  await page.locator('#finish').click();
  await page.getByRole('button', { name: 'Submit review' }).click();
  await page.getByRole('button', { name: 'Send now and close tab' }).click();
  await expect(page.getByRole('heading', { name: 'Review sent' })).toBeVisible();
}

test('only what changed since the last review can be shown, and commented on', async ({ page, review }) => {
  await expect(page.locator('.round')).toHaveCount(0);
  await page.keyboard.press('r');
  await expect(page.locator('.file:visible'), 'there is no last review yet').toHaveCount(2);
  await comment(page, 31, 'Name the rate.');
  await send(page);
  await review.nextRound({ ...FIRST, 31: 'const tax = total * RATE;', 50: 'const extra = 1;' }, []);

  const round = page.locator('.round');
  await expect(round).toContainText('1 of 2 files changed since.');
  await expect(file(page, 'app.js').locator('.stat')).toHaveText('+3−3');
  await round.getByRole('button', { name: 'Since last review' }).press('Enter');
  await expect(round.getByRole('button', { name: 'Since last review' })).toBeFocused();
  await expect(page.locator('.file:visible')).toHaveCount(1);
  await expect(page.locator('.leaf')).toHaveCount(1);
  await expect(file(page, 'app.js').locator('.stat')).toHaveText('+2−2');
  const removed = file(page, 'app.js').locator('tr.row', { hasText: 'const tax = total * 0.2;' });
  await expect(removed, 'the last try, not the commit').toHaveCount(1);
  await expect(removed.getByRole('button'), 'it was never in the old file').toHaveCount(0);
  await expect(file(page, 'app.js').locator('td.code.add')).toHaveText(['const tax = total * RATE;', 'const extra = 1;']);
  expect((await new AxeBuilder({ page }).setLegacyMode().analyze()).violations.map((v) => v.id)).toEqual([]);

  await file(page, 'app.js').getByRole('button', { name: 'Show 27 unchanged lines' }).press('Enter');
  await expect(file(page, 'app.js').getByRole('button', { name: 'Comment on line 1', exact: true })).toBeFocused();
  await comment(page, 30, 'And this one?');
  await comment(page, 31, 'Better.');
  await page.locator('main').focus();
  await page.keyboard.press('s');
  await expect(removed.getByRole('button', { name: 'Comment on line 31' }), 'only the new side').toHaveCount(1);
  await page.keyboard.press('s');
  await page.keyboard.press('r');
  await expect(page.locator('.file:visible')).toHaveCount(2);
  await expect(page.locator('.thread', { hasText: 'Better.' })).toBeVisible();
  await page.keyboard.press('r');
  await send(page);
  const { stdout } = await review.done;
  expect(stdout, 'the agent gets the line as it is in the whole change').toContain('```diff\n+const total = sum(30);\n```\n\n- **Reviewer:** And this one?');
});

test('a file that did not change stays in sight while a thread on it is open', async ({ page, review }) => {
  await comment(page, 31, 'Name the rate.');
  await send(page);
  await review.nextRound(FIRST, []);
  await expect(page.locator('.round')).toContainText('No file changed since.');
  await expect(page.locator('.round .seg')).toHaveCount(0);
  await page.locator('main').focus();
  await page.keyboard.press('r');
  await expect(page.locator('.file:visible')).toHaveCount(1);
  await expect(file(page, 'app.js')).toContainText('Not changed since your last review.');
  await expect(page.locator('.thread .old-code')).toContainText('const tax = total * 0.2;');
});

test('code that changes during the review is announced and loaded with the comments', async ({ page, review }) => {
  await comment(page, 31, 'Name the rate.');
  await file(page, 'new.js').getByLabel('Viewed').check();
  const notice = page.locator('#code-changed');
  await expect(notice).toBeEmpty();
  const before = await file(page, 'app.js').boundingBox();
  await review.edit({ 29: 'const early = 1;\nconst n29 = 29;', ...FIRST });
  await expect(notice).toContainText('The code has changed: app.js.', { timeout: 10_000 });
  expect(await file(page, 'app.js').boundingBox(), 'nothing moves').toEqual(before);
  expect((await new AxeBuilder({ page }).setLegacyMode().analyze()).violations.map((v) => v.id)).toEqual([]);

  await page.locator('#finish').click();
  await expect(page.locator('#recap')).toContainText('The code has changed since you opened this page.');
  await page.keyboard.press('Escape');

  const thread = page.locator('.thread', { hasText: 'Name the rate.' });
  await thread.locator('.reply').fill('Half a thought');
  await notice.getByRole('button', { name: 'Load new code' }).click();
  await expect(notice).toContainText('1 comment box has text you have not added. Loading drops it.');
  await notice.getByRole('button', { name: 'Load anyway' }).click();
  await expect(file(page, 'app.js')).toContainText('const early = 1;');
  await expect(notice).toBeEmpty();
  await expect(page.locator('tr:has(+ .trow .thread)', { hasText: 'const tax' })).toHaveCount(1);
  await expect(thread).toBeVisible();
  await expect(file(page, 'new.js').getByLabel('Viewed'), 'an unchanged file stays viewed').toBeChecked();

  await review.edit(FIRST);
  await expect(notice).toContainText('The code has changed', { timeout: 10_000 });
  await notice.getByRole('button', { name: 'Later' }).click();
  await expect(notice).toBeEmpty();
});

test('opening the page again shows the latest code at once, and an older tab cannot save over it', async ({ page, review }) => {
  const saved = page.waitForResponse((r) => r.url().endsWith('/api/draft') && r.ok());
  await comment(page, 31, 'Name the rate.');
  await saved;
  const older = page;
  const newer = await page.context().newPage();
  await review.edit({ 29: 'const early = 1;\nconst n29 = 29;', ...FIRST });
  await newer.goto(new URL('/', older.url()).href);
  await expect(file(newer, 'app.js')).toContainText('const early = 1;');
  await expect(newer.locator('tr:has(+ .trow .thread)', { hasText: 'const tax' }), 'the comment follows its line').toHaveCount(1);
  await newer.waitForResponse(/api\/changed/);
  await expect(newer.locator('#code-changed')).toBeEmpty();

  await older.bringToFront();
  const notice = older.locator('#code-changed');
  await expect(notice).toContainText('Newer code was loaded in another tab.', { timeout: 10_000 });
  review.expectError(/409/);
  await file(older, 'new.js').getByLabel('Viewed').check();
  await expect(older.locator('#banner')).toContainText('Changes are not being saved: Newer code was loaded in another tab.');
  await notice.getByRole('button', { name: 'Load new code' }).click();
  await expect(notice).toContainText('Your last changes in this tab are not saved. Loading drops them.');
  await notice.getByRole('button', { name: 'Load anyway' }).click();
  await expect(file(older, 'app.js')).toContainText('const early = 1;');
  await expect(older.locator('.thread', { hasText: 'Name the rate.' })).toBeVisible();
  await expect(notice).toBeEmpty();
});
