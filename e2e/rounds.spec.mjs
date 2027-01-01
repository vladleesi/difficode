// The second look: what the reviewer asked for comes back, with what the agent did about it.
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from './fixture.mjs';

const file = (page, name) => page.locator(`.file[data-path="${name}"]`);
const thread = (page, text) => page.locator('.thread', { hasText: text });

async function comment(page, line, text) {
  await file(page, 'app.js').locator('td.num.add').getByRole('button', { name: `Comment on line ${line}`, exact: true }).click();
  await page.locator('.composer textarea').fill(text);
  await page.getByRole('button', { name: 'Add comment' }).click();
}
async function send(page) {
  await page.locator('#finish').click();
  await page.getByRole('button', { name: 'Submit review' }).click();
  await page.getByRole('button', { name: 'Send now and close tab' }).click();
  await expect(page.getByRole('heading', { name: 'Review sent' })).toBeVisible();
}
const idOf = (markdown, text) => markdown.slice(0, markdown.indexOf(text)).match(/Thread `([\w-]+)`/g).at(-1).slice(8, -1);

test('open threads come back with the answers until they are resolved, also after an approval', async ({ page, review }) => {
  await comment(page, 30, 'Rename total.');
  await comment(page, 31, 'Name the rate.');
  await file(page, 'app.js').getByLabel('Viewed').check();
  await expect(page.locator('.round')).toHaveCount(0);
  await send(page);
  const { stdout } = await review.done;

  // Line 30 moves down unchanged, line 31 is rewritten, and only that one is answered.
  await review.nextRound(
    { 29: 'const extra = 1;\nconst n29 = 29;', 30: 'const total = sum(30);', 31: 'const tax = total * RATE;' },
    [{ thread: idOf(stdout, 'Name the rate.'), body: 'It is RATE now.' }],
  );
  const round = page.locator('.round');
  await expect(round).toContainText('2 open threads, 1 answered by the agent.');

  const kept = thread(page, 'Rename total.');
  await expect(kept.locator('.anchor-note')).toHaveText('From your last review, not answered by the agent');
  await expect(kept.locator('.old-code')).toHaveCount(0);
  await expect(page.locator('tr:has(+ .trow .thread)').first(), 'it sits under its line, one lower').toContainText('const total = sum(30);');
  await expect(kept.getByRole('button', { name: 'Edit' }), 'the agent already read it').toHaveCount(0);

  const answered = thread(page, 'Name the rate.');
  await expect(answered.locator('.anchor-note')).toHaveText('From your last review · Was on line 31, before the code changed');
  await expect(answered.locator('.old-code')).toContainText('const tax = total * 0.2;');
  await expect(answered.locator('.comment', { hasText: 'It is RATE now.' }).locator('.tag')).toHaveText('New');

  await round.getByRole('button', { name: 'Go to the first open thread' }).click();
  await expect(answered).toBeFocused();
  await answered.getByRole('button', { name: 'Resolve' }).click();
  await expect(round).toContainText('1 open thread, not answered by the agent.');

  await page.locator('#finish').click();
  await expect(page.getByRole('radio', { name: 'Request changes' })).toBeChecked();
  await expect(page.locator('#recap')).not.toContainText('approval');
  await page.getByRole('radio', { name: 'Approve' }).check();
  await expect(page.locator('#recap')).toContainText('1 open thread does not block the approval. It closes when your agent runs difficode clean, after the commit or merge.');
  await page.getByRole('button', { name: 'Submit review' }).click();
  await page.getByRole('button', { name: 'Send now and close tab' }).click();
  expect((await review.done).stdout).toContain('# Code review: approved');

  await review.nextRound({ 30: 'const total = 1;' }, []);
  await expect(page.locator('.thread'), 'the resolved one is gone').toHaveCount(1);
  await kept.getByRole('button', { name: 'Resolve' }).click();
  await expect(round).toContainText('Every thread is resolved.');
  await expect(round.getByRole('button', { name: 'Go to the first open thread' })).toHaveCount(0);
  await send(page);

  await review.nextRound({ 30: 'const total = 2;' }, []);
  await expect(page.locator('.thread')).toHaveCount(0);
  await expect(round).toContainText('changed since.');
  await expect(round).not.toContainText('thread');
});

test('an approved thread is closed by clean, also when the page saved it again in the next review', async ({ page, review }) => {
  await comment(page, 30, 'Rename total later.');
  await page.locator('#finish').click();
  await page.getByRole('radio', { name: 'Approve' }).check();
  await page.getByRole('button', { name: 'Submit review' }).click();
  await page.getByRole('button', { name: 'Send now and close tab' }).click();
  await expect(page.getByRole('heading', { name: 'Review sent' })).toBeVisible();

  await review.nextRound({ 30: 'const total = sum(30);' }, []);
  await expect(thread(page, 'Rename total later.')).toBeVisible();
  const saved = page.waitForResponse((res) => res.url().endsWith('/api/draft') && res.ok());
  await file(page, 'new.js').getByLabel('Viewed').check();
  await saved;
  const said = await review.clean();
  expect(said).toContain('closed 1 open thread of an approved review.');
  expect(said).not.toContain('kept');
});

test('threads from the last review pass the accessibility rules', async ({ page, review }) => {
  await comment(page, 30, 'Rename total.');
  await comment(page, 31, 'Name the rate.');
  await send(page);
  const { stdout } = await review.done;
  await review.nextRound({ 30: 'const total = sum(30);', 31: 'const tax = total * RATE;' }, [{ thread: idOf(stdout, 'Name the rate.'), body: 'It is RATE now.' }]);
  await expect(page.locator('.round')).toContainText('2 open threads, 1 answered by the agent.');
  await expect(thread(page, 'Name the rate.').locator('.old-code')).toBeVisible();
  for (const colorScheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme });
    expect((await new AxeBuilder({ page }).setLegacyMode().analyze()).violations.map((v) => v.id), colorScheme).toEqual([]);
  }
});

test('a thread in a file that was already viewed is not hidden', async ({ page, review }) => {
  await comment(page, 30, 'Rename total.');
  await file(page, 'app.js').getByLabel('Viewed').check();
  await send(page);
  await review.nextRound({ 30: 'const total = sum(30);', 31: 'const tax = total * 0.2; // see "rates"' }, []);
  await expect(file(page, 'app.js').getByLabel('Viewed')).toBeChecked();
  await expect(thread(page, 'Rename total.')).toBeVisible();
  await page.getByRole('tab', { name: /Comments/ }).click();
  await expect(page.locator('.clist .at')).toHaveText('app.js, line 30 · not answered');

  // An answer that was read and left open still counts as one.
  await send(page);
  const same = { 30: 'const total = sum(30);', 31: 'const tax = total * 0.2; // see "rates"' };
  const id = idOf((await review.done).stdout, 'Rename total.');
  await review.nextRound(same, [{ thread: id, body: 'To what?' }]);
  await send(page);
  await review.nextRound(same, []);
  await expect(page.locator('.round')).toContainText('1 open thread, answered by the agent.');
  await expect(thread(page, 'Rename total.').locator('.anchor-note')).toHaveText('From your last review');
  await expect(thread(page, 'Rename total.').locator('.tag')).toHaveCount(0);
});
