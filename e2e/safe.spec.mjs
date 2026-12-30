// What the reviewer wrote is not lost: not to a reload, another tab, a slip of the finger, or a server that is gone.
import { expect, test } from './fixture.mjs';

const file = (page, name) => page.locator(`.file[data-path="${name}"]`);
const line = (page, n) => file(page, 'app.js').getByRole('button', { name: `Comment on line ${n}`, exact: true }).last();
const box = (page) => page.locator('.composer textarea');
const saved = (page) => page.waitForResponse((r) => r.url().endsWith('/api/draft') && r.ok());

async function comment(page, n, text) {
  await line(page, n).click();
  await box(page).fill(text);
  await page.getByRole('button', { name: 'Add comment' }).click();
}
async function send(page) {
  await page.locator('#finish').click();
  await page.getByRole('button', { name: 'Submit review' }).click();
  await page.getByRole('button', { name: 'Send now and close tab' }).click();
  await expect(page.getByRole('heading', { name: 'Review sent' })).toBeVisible();
}

test('a second tab does not erase the comments of the first', async ({ page, review }) => {
  const other = await page.context().newPage();
  await other.goto(new URL('/', page.url()).href);
  await expect(other.locator('.file')).toHaveCount(2);
  const first = saved(page);
  await comment(page, 31, 'From the first tab.');
  await first;

  const notice = other.locator('#code-changed');
  await other.bringToFront();
  await expect(notice).toContainText('The review has changed. It went on in another tab.', { timeout: 10_000 });
  await comment(other, 30, 'From the second tab.');
  await expect(other.locator('#banner')).toContainText('Changes are not being saved: The review went on in another tab.');
  await notice.getByRole('button', { name: 'Load the review' }).click();
  await expect(notice).toContainText('Your last changes in this tab are not saved. Loading drops them.');
  await notice.getByRole('button', { name: 'Load anyway' }).click();
  await expect(other.locator('.thread', { hasText: 'From the first tab.' })).toBeVisible();
  const second = saved(other);
  await comment(other, 30, 'From the second tab.');
  await second;
  await other.close();

  review.expectError(/409/);
  await page.reload();
  await expect(page.locator('.thread', { hasText: 'From the' })).toHaveCount(2);
  await send(page);
  const { stdout } = await review.done;
  expect(stdout).toContain('From the first tab.');
  expect(stdout).toContain('From the second tab.');
});

test('a comment is there after a reload right away, and typed text is not dropped without a question', async ({ page, review }) => {
  await comment(page, 31, 'Added a moment ago.');
  await page.reload();
  await expect(page.locator('.thread', { hasText: 'Added a moment ago.' })).toBeVisible();

  const asked = [];
  page.on('dialog', async (dialog) => {
    asked.push(dialog.type());
    await dialog.accept();
  });
  await page.reload();
  expect(asked, 'nothing to lose').toEqual([]);
  await line(page, 30).click();
  await box(page).pressSequentially('Half a thought');
  await page.reload();
  expect(asked).toEqual(['beforeunload']);
});

test('typed text goes only with a second press, and the search closes first', async ({ page, review }) => {
  await line(page, 30).click();
  await page.keyboard.type('A long thought');
  await file(page, 'app.js').locator('.path').click();
  await page.keyboard.press('Escape');
  const discard = page.locator('.composer').getByRole('button', { name: 'Discard the text?' });
  await expect(discard).toBeVisible();
  await expect(box(page)).toHaveValue('A long thought');
  await box(page).press('End');
  await page.keyboard.type(' goes on');
  await expect(page.locator('.composer').getByRole('button', { name: 'Cancel' }), 'typing takes it back').toBeVisible();

  await page.keyboard.press('ControlOrMeta+f');
  await expect(page.locator('#find')).toBeVisible();
  await file(page, 'app.js').locator('.path').click();
  await page.keyboard.press('Escape');
  await expect(page.locator('#find')).toBeHidden();
  await expect(box(page)).toHaveValue('A long thought goes on');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect(box(page)).toHaveCount(0);
});

test('typing goes on where it was when hidden lines arrive in between', async ({ page, review }) => {
  void review;
  let release;
  const held = new Promise((resolve) => (release = resolve));
  await page.route('**/api/file*', async (route) => {
    await held;
    await route.continue();
  });
  const open = () => file(page, 'app.js').getByRole('button', { name: /^Show / }).first();
  await open().click();
  await line(page, 31).click();
  await page.keyboard.type('Half of it');
  await page.keyboard.press('ArrowLeft');
  release();
  await expect(line(page, 5)).toBeVisible();
  await page.keyboard.type('v');
  await expect(box(page)).toHaveValue('Half of ivt');
  await expect(file(page, 'app.js').getByLabel('Viewed'), 'the letter is no shortcut').not.toBeChecked();
});

test('holding Escape is one press, and going on elsewhere takes it back', async ({ page, review }) => {
  void review;
  await line(page, 31).click();
  await page.keyboard.type('A long thought.');
  for (let i = 0; i < 4; i++) await page.keyboard.down('Escape');
  await page.keyboard.up('Escape');
  const drop = page.locator('.composer .drop');
  await expect(drop).toHaveText('Discard the text?');
  await expect(page.locator('#said')).toHaveText('Discard the text? Press again to discard it.');
  await file(page, 'app.js').locator('.path').click();
  await expect(drop).toHaveText('Cancel');
  await page.keyboard.press('Escape');
  await expect(drop).toHaveText('Discard the text?');
  await expect(box(page)).toHaveValue('A long thought.');
  await page.keyboard.press('Escape');
  await expect(box(page)).toHaveCount(0);
});

test('an edit without a change is nothing to ask about', async ({ page, review }) => {
  void review;
  const first = saved(page);
  await comment(page, 31, 'As it is.');
  await first;
  await page.locator('.thread', { hasText: 'As it is.' }).getByRole('button', { name: 'Edit' }).click();
  const asked = [];
  page.on('dialog', async (dialog) => {
    asked.push(dialog.type());
    await dialog.accept();
  });
  await page.locator('#finish').click();
  await expect(page.locator('#recap')).not.toContainText('unsaved text');
  await page.reload();
  await expect(page.locator('.thread', { hasText: 'As it is.' })).toBeVisible();
  expect(asked).toEqual([]);
});

test('nothing can be written while newer code is loading, and a failure gives the page back', async ({ page, review }) => {
  await review.edit({ 30: 'const total = sum(30);', 31: 'const tax = 0;' });
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  let release;
  const held = new Promise((resolve) => (release = resolve));
  await page.route('**/api/refresh', async (route) => {
    await held;
    await route.fulfill({ status: 409, json: { error: 'Not now.' } });
  });
  review.expectError(/409/);
  const load = page.getByRole('button', { name: 'Load new code' });
  await load.click();
  await expect(page.locator('#app')).toHaveAttribute('inert');
  await page.keyboard.press('c');
  await expect(box(page)).toHaveCount(0);
  release();
  await expect(page.locator('#code-changed')).toContainText('The new code could not be loaded: Not now.');
  await comment(page, 30, 'Goes on.');
  await expect(page.locator('.thread', { hasText: 'Goes on.' })).toBeVisible();
});

test('two comments of a thread can be edited at the same time', async ({ page, review }) => {
  await comment(page, 31, 'First.');
  const thread = page.locator('.thread', { hasText: 'First.' });
  await thread.getByLabel('Reply').fill('Second.');
  await thread.getByRole('button', { name: 'Reply' }).click();
  const comments = page.locator('.file[data-path="app.js"] .thread').last().locator('.comment');
  await comments.nth(0).getByRole('button', { name: 'Edit' }).click();
  await comments.nth(0).locator('.edit').fill('First, changed.');
  await comments.nth(1).getByRole('button', { name: 'Edit' }).click();
  await expect(comments.nth(0).locator('.edit')).toHaveValue('First, changed.');
  await expect(comments.nth(1).locator('.edit')).toBeFocused();
  await comments.nth(0).getByRole('button', { name: 'Save' }).click();
  await comments.nth(1).getByRole('button', { name: 'Cancel' }).click();
  await expect(comments.locator('.text')).toHaveText(['First, changed.', 'Second.']);
});

test('that something is not saved is said in sight, with the reason', async ({ page, review }) => {
  await page.setViewportSize({ width: 1280, height: 400 }); // so that there is something to scroll
  await file(page, 'app.js').getByRole('button', { name: /^Show / }).first().click();
  await expect(line(page, 5)).toBeVisible();
  review.expectError(/413/);
  await comment(page, 31, 'x'.repeat(20_001));
  const banner = page.locator('.banner');
  await expect(banner).toHaveText('Changes are not being saved: A comment on app.js is longer than 20,000 characters. Shorten it, or split it in two.');
  await page.locator('main').evaluate((el) => el.scrollTo(0, el.scrollHeight));
  await expect(banner).toBeInViewport({ ratio: 1 });
  await file(page, 'app.js').getByLabel('Viewed').click(); // the banner covers nothing
  await page.locator('#finish').click();
  await page.getByRole('button', { name: 'Submit review' }).click();
  await expect(page.locator('#finish-error')).toContainText('is longer than 20,000 characters');
});

test('what was written while difficode was gone can be sent when it is back', async ({ page, review }) => {
  const first = saved(page);
  await comment(page, 31, 'Before.');
  await first;
  review.expectError(/ERR_CONNECTION|Failed to load|NetworkError|Could not connect|due to access control|network connection was lost|cross-origin/i);
  const back = await review.restart(async () => {
    await comment(page, 30, 'While it was gone.');
    await page.locator('#finish').click();
    await page.locator('#summary').fill('Written last.');
    await page.getByRole('button', { name: 'Submit review' }).click();
    await expect(page.locator('#finish-error')).toContainText('Keep this tab open, start difficode again and open its new link. Then submit here again.');
    await expect(page.locator('#banner')).toContainText('Changes are not being saved: difficode stopped answering.');
  });
  const other = await page.context().newPage();
  await other.goto(back);
  await expect(other.locator('.file')).toHaveCount(2);
  await other.close();
  await page.getByRole('button', { name: 'Submit review' }).click();
  await expect(page.locator('.banner')).toHaveCount(0);
  await page.getByRole('button', { name: 'Send now and close tab' }).click();
  await expect(page.getByRole('heading', { name: 'Review sent' })).toBeVisible();
  expect((await review.done).stdout).toMatch(/While it was gone\.[^]*Before\.|Before\.[^]*While it was gone\./);
});
