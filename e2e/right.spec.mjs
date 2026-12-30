// The review says what the reviewer meant: the verdict, the lines, and the words.
import { expect, test } from './fixture.mjs';

const file = (page, name) => page.locator(`.file[data-path="${name}"]`);
const line = (page, n) => file(page, 'app.js').getByRole('button', { name: `Comment on line ${n}`, exact: true }).last();
const FIRST = { 30: 'const total = sum(30);', 31: 'const tax = total * 0.2; // see "rates"' };

async function comment(page, text) {
  await page.locator('.composer textarea').fill(text);
  await page.getByRole('button', { name: 'Add comment' }).click();
}
const submit = (page) => page.getByRole('button', { name: 'Submit review' }).click();
async function sendNow(page) {
  await page.getByRole('button', { name: 'Send now and close tab' }).click();
  await expect(page.getByRole('heading', { name: 'Review sent' })).toBeVisible();
}

test('a verdict that was only suggested follows the comments, one that was chosen stays', async ({ page, review }) => {
  const checked = (name) => expect(page.getByRole('radio', { name })).toBeChecked();
  await page.locator('#finish').click();
  await checked('Approve');
  await page.getByRole('button', { name: 'Keep reviewing' }).click();
  await line(page, 31).click();
  await comment(page, 'This is a bug.');
  await page.locator('#finish').click();
  await checked('Request changes');
  await submit(page);
  await page.getByRole('button', { name: 'Undo' }).click();
  await page.locator('.thread', { hasText: 'This is a bug.' }).getByRole('button', { name: 'Resolve' }).click();
  await page.locator('#finish').click();
  await checked('Approve');
  await submit(page);
  await expect(page.locator('#outbox-verdict')).toHaveText('Approved');
  await page.reload();
  await expect(page.locator('#outbox-verdict')).toHaveText('Approved');
  await page.getByRole('button', { name: 'Undo' }).click();
  await line(page, 30).click();
  await comment(page, 'Another bug.');
  await page.locator('#finish').click();
  await checked('Request changes');
  await page.getByText('Feedback and questions, no verdict.').click();
  await page.getByRole('button', { name: 'Keep reviewing' }).click();
  await page.locator('#finish').click();
  await checked('Comment Feedback');
});

test('hidden lines of a file that changed meanwhile are not shown among older ones', async ({ page, review }) => {
  await review.edit({ 1: 'const early = 1;\nconst n1 = 1;', ...FIRST });
  review.expectError(/409/);
  await file(page, 'app.js').getByRole('button', { name: /^Show / }).first().click();
  await expect(page.locator('#banner')).toContainText('Could not load app.js: it was changed. Load the new code first.');
  await expect(file(page, 'app.js')).not.toContainText('const n10 = 10;');
});

test('Shift and click starts at the line chosen before, also after hidden lines were opened', async ({ page, review }) => {
  await line(page, 30).click();
  await page.keyboard.press('Escape');
  await file(page, 'app.js').getByRole('button', { name: /^Show / }).first().click();
  await expect(line(page, 5)).toBeVisible();
  await line(page, 33).click({ modifiers: ['Shift'] });
  await expect(page.locator('.composer .range')).toHaveText('Lines 30–33');
});

test('a range over hidden lines keeps its place, and one over both sides names them', async ({ page, review }) => {
  await review.edit({ 5: 'const five = 5;', ...FIRST });
  await page.reload();
  const row = (text) => file(page, 'app.js').locator('tr.row', { hasText: text });
  await row('const n8 = 8;').getByRole('button').hover();
  await page.mouse.down();
  await row('const n28 = 28;').getByRole('button').hover();
  await page.mouse.up();
  await expect(page.locator('.composer .range')).toHaveText('Lines 8–28');
  await comment(page, 'All of this.');

  await row('const n30 = 30;').getByRole('button').hover();
  await page.mouse.down();
  await row('const total').getByRole('button').hover();
  await page.mouse.up();
  await expect(page.locator('.composer .range')).toHaveText('Old line 30 to new line 30');
  const saved = page.waitForResponse((r) => r.url().endsWith('/api/draft') && r.ok());
  await comment(page, 'Both sides.');
  await saved;

  await review.edit({ 5: 'const five = 5;', ...FIRST, 55: 'const last = 55;' });
  await page.reload();
  await expect(row('const last')).toHaveCount(1);
  await expect(page.locator('.thread')).toHaveCount(3);
  expect(await page.locator('.anchor-note').allTextContents(), 'the code of both is still there').toEqual([]);
  await page.locator('#finish').click();
  await submit(page);
  await sendNow(page);
  const { stdout } = await review.done;
  expect(stdout).toMatch(/`app\.js` lines 8–28\n[^]*?```diff\n {1}const n27 = 27;\n const n28 = 28;\n```/);
});

test('two presses of the keyboard submit once, and holding Enter does not undo it', async ({ page, review }) => {
  await line(page, 31).click();
  await comment(page, 'Once.');
  const submits = [];
  page.on('request', (r) => r.url().endsWith('/api/submit') && submits.push(r.url()));
  await page.locator('#finish').click();
  await page.locator('#finish-dialog').evaluate((dialog) => {
    for (let i = 0; i < 2; i++) dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true, cancelable: true }));
  });
  const undo = page.getByRole('button', { name: 'Undo' });
  await expect(undo).toBeFocused();
  expect(submits).toHaveLength(1);
  await undo.press('Enter');
  await expect(page.locator('#outbox'), 'one press is enough').toBeHidden();
  await page.locator('#finish').click();
  await page.locator('#submit').focus();
  await page.keyboard.down('Enter');
  await expect(undo).toBeFocused();
  for (let i = 0; i < 3; i++) await page.keyboard.down('Enter');
  await page.keyboard.up('Enter');
  await expect(page.getByRole('heading', { name: 'Review submitted' })).toBeVisible();
});

test('a comment shows every word around its code', async ({ page, review }) => {
  await line(page, 31).click();
  await comment(page, 'Use ```foo()``` or `bar`, not ``a ` b``.\n```js\nconst x = 1;\n```\nDone ` here.\n```const y = 2```');
  const text = page.locator('.thread .text', { hasText: 'Done' });
  await expect(text.locator('pre')).toHaveText('const x = 1;');
  await expect(text.locator(':scope > code')).toHaveText(['foo()', 'bar', 'a ` b', 'const y = 2']);
  expect(await text.evaluate((el) => el.textContent)).toBe('Use foo() or bar, not a ` b.\nconst x = 1;Done ` here.\nconst y = 2');
});

test('a code block can have more than a language behind its backticks', async ({ page, review }) => {
  void review;
  await line(page, 31).click();
  await comment(page, '```js title="a.js"\nconst x = 1;\n```\nPlease keep this name.');
  const text = page.locator('.thread .text', { hasText: 'Please' });
  await expect(text.locator('pre')).toHaveText('const x = 1;');
  expect(await text.evaluate((el) => el.lastChild.textContent)).toBe('Please keep this name.');
});

test('comments on a very long line do not make the review too large', async ({ page, review }) => {
  await review.edit({ ...FIRST, 40: `const packed = "${'x'.repeat(900_000)}";` });
  await page.reload();
  const sizes = [];
  page.on('request', (r) => r.url().endsWith('/api/draft') && sizes.push(r.postData().length));
  await line(page, 40).click();
  const saved = page.waitForResponse((r) => r.url().endsWith('/api/draft') && r.ok());
  await comment(page, 'Leave this out.');
  await saved;
  expect(Math.max(...sizes)).toBeLessThan(20_000);
});
