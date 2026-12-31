// Drives the real command and the real page together, the way a reviewer uses them.
import { expect, test } from './fixture.mjs';

const file = (page, name) => page.locator(`.file[data-path="${name}"]`);
const newLine = (page, n) => file(page, 'app.js').locator('td.num.add').getByRole('button', { name: `Comment on line ${n}`, exact: true });

test('comment, reply, view, undo and send', async ({ page, review }) => {
  expect(new URL(page.url()).pathname, 'the token leaves the address bar').toBe('/');
  await expect(page.getByText('Adds tax.')).toBeVisible();

  // Drag across two line numbers for a range.
  const from = await newLine(page, 30).boundingBox();
  const to = await newLine(page, 31).boundingBox();
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 4 });
  await page.mouse.up();
  await expect(page.locator('.composer .range')).toHaveText('Lines 30–31');
  await page.locator('.composer textarea').fill('Name the rate.');
  await page.getByRole('button', { name: 'Add comment' }).click();

  const note = page.locator('.thread', { hasText: 'Is 20% right?' });
  await note.locator('.reply').fill('Yes, for now.');
  await note.getByRole('button', { name: 'Reply' }).click();
  await expect(note.getByText('Yes, for now.')).toBeVisible();

  await file(page, 'new.js').getByLabel('Viewed').check();
  await expect(page.locator('#progress-text')).toHaveText('1 of 2 viewed');

  // The draft is saved shortly after the last change and survives a reload.
  await page.waitForResponse((res) => res.url().endsWith('/api/draft') && res.ok());
  await page.reload();
  await expect(page.locator('#progress-text')).toHaveText('1 of 2 viewed');
  await expect(page.getByText('Name the rate.')).toBeVisible();

  const finish = async (summary) => {
    await page.locator('#finish').click();
    await expect(page.getByRole('radio', { name: 'Request changes' })).toBeChecked();
    await page.locator('#summary').fill(summary);
    await page.getByRole('button', { name: 'Submit review' }).click();
    await expect(page.getByRole('heading', { name: 'Review submitted' })).toBeVisible();
  };
  await finish('First try.');
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page.locator('#outbox')).toBeHidden();
  await finish('Extract the rate.');
  await page.getByRole('button', { name: 'Send now and close tab' }).click();
  await expect(page.getByRole('heading', { name: 'Review sent' })).toBeVisible();

  const { code, stdout } = await review.done;
  expect(code).toBe(0);
  expect(stdout).toContain('# Code review: changes requested');
  expect(stdout).toContain('Extract the rate.');
  expect(stdout).not.toContain('First try.');
  expect(stdout).toContain('`app.js` lines 30–31');
  expect(stdout).toContain('**Reviewer:** Yes, for now.');
});

test('hidden lines open, and layout and theme are remembered', async ({ page, review }) => {
  await file(page, 'app.js').getByRole('button', { name: 'Show 26 unchanged lines' }).click();
  await expect(file(page, 'app.js').getByText('const n1 = 1;')).toBeVisible();

  const theme = () => page.locator('html').getAttribute('data-theme');
  const before = await theme();
  await page.locator('#theme').click();
  await page.getByRole('button', { name: 'Split' }).click();
  await expect(file(page, 'app.js').locator('table.split')).toBeVisible();
  await page.reload();
  await expect(file(page, 'app.js').locator('table.split')).toBeVisible();
  expect(await theme()).not.toBe(before);
});

test('the submitted review is shown in full, can be copied, and stays in place when it is sent', async ({ page, review, browserName }) => {
  const note = page.locator('.thread', { hasText: 'Is 20% right?' });
  await note.locator('textarea').first().fill('Yes, for now.\nUse `RATE` later.');
  await note.getByRole('button', { name: 'Reply' }).click();
  await page.locator('#finish').click();
  await page.locator('#summary').fill('One question.');
  await page.getByRole('button', { name: 'Submit review' }).click();

  const sheet = page.locator('.sent-review');
  for (const text of ['Changes requested', '1 open thread · 0 of 2 files viewed', 'One question.', 'app.js line 31', 'Is 20% right?', 'Yes, for now.\nUse RATE later.']) {
    await expect(sheet).toContainText(text, { useInnerText: true });
  }
  const copy = page.getByRole('button', { name: 'Copy Markdown' });
  if (browserName === 'chromium') {
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    await copy.click();
    await expect(sheet.getByRole('button', { name: 'Copied' })).toBeVisible();
  } else await expect(copy).toBeVisible();

  const before = await sheet.boundingBox();
  await page.getByRole('button', { name: 'Send now and close tab' }).click();
  await expect(page.getByRole('heading', { name: 'Review sent' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Undo' })).toBeHidden();
  expect(await sheet.boundingBox()).toEqual(before);
  const { stdout } = await review.done;
  // The Windows clipboard stores line breaks as CRLF.
  if (browserName === 'chromium') expect((await page.evaluate(() => navigator.clipboard.readText())).replaceAll('\r\n', '\n')).toBe(stdout);
});

test.describe('when the countdown runs out', () => {
  test.use({ undoSeconds: '1' });
  test('the review is sent and the tab stays open', async ({ page, review }) => {
    await page.locator('#finish').click();
    await page.getByRole('button', { name: 'Submit review' }).click();
    await expect(page.getByRole('heading', { name: 'Review sent' })).toBeVisible();
    await expect(page.getByText('You can close this tab.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Close tab' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Send now and close tab' })).toBeHidden();
    expect((await review.done).stdout).toContain('# Code review');
  });
});

test('send now delivers the review, then closes the tab', async ({ page, review }) => {
  // Browsers only let a page close a tab that was opened with it, as a link in a terminal does.
  const opened = page.context().waitForEvent('page');
  await page.evaluate(() => void window.open('/', '_blank', 'noopener'));
  const tab = await opened;
  await tab.locator('#finish').click();
  await tab.getByRole('button', { name: 'Submit review' }).click();
  const closed = tab.waitForEvent('close');
  await tab.getByRole('button', { name: 'Send now and close tab' }).click();
  await closed;
  const { code, stdout } = await review.done;
  expect(code).toBe(0);
  expect(stdout).toContain('# Code review');
});

test('a tab the browser keeps open says that the review was sent', async ({ page, review }) => {
  await page.locator('#finish').click();
  await page.getByRole('button', { name: 'Submit review' }).click();
  await page.getByRole('button', { name: 'Send now and close tab' }).click();
  await expect(page.getByText('Your browser kept this tab open')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Review sent' })).toBeVisible();
  expect((await review.done).stdout).toContain('# Code review');
});

test('keyboard shortcuts work, and deleting takes a second click', async ({ page, review }) => {
  await page.keyboard.press('v');
  await expect(page.locator('#progress-text')).toHaveText('1 of 2 viewed');
  await page.keyboard.press('v');
  await page.keyboard.press('c');
  await page.keyboard.type('Whole file note');
  await page.keyboard.press('ControlOrMeta+Enter');

  const comment = page.locator('.comment', { hasText: 'Whole file note' });
  await comment.hover();
  await comment.getByRole('button', { name: 'Delete' }).click();
  await expect(comment.getByRole('button', { name: 'Delete for good?' })).toBeVisible();
  await page.locator('#filter').click();
  await comment.hover();
  await expect(comment.getByRole('button', { name: 'Delete', exact: true })).toBeVisible();

  // Moving on with the keyboard disarms it as well.
  await comment.getByRole('button', { name: 'Delete', exact: true }).click();
  await comment.locator('xpath=ancestor::article').locator('.reply').focus();
  await comment.hover();
  await comment.getByRole('button', { name: 'Delete', exact: true }).click();
  await comment.getByRole('button', { name: 'Delete for good?' }).click();
  await expect(comment).toHaveCount(0);
});

test('a comment box opened near the bottom of the window is fully visible', async ({ page, review }) => {
  const button = newLine(page, 31);
  const box = await button.boundingBox();
  await page.setViewportSize({ width: 1280, height: Math.ceil(box.y + box.height + 10) });
  await button.click();
  await expect(page.locator('.composer')).toBeInViewport({ ratio: 1 });
  await page.keyboard.type('Visible.');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect(page.locator('.composer')).toHaveCount(0);
});

test('the viewed checkbox works from the label and the keyboard, and keeps still when asked', async ({ page, review }) => {
  void review;
  const box = file(page, 'new.js').getByRole('checkbox', { name: 'Viewed' });
  const tick = () => box.evaluate((el) => getComputedStyle(el, '::before').clipPath);
  const moves = () => box.evaluate((el) => [getComputedStyle(el), getComputedStyle(el, '::before')].some((s) => parseFloat(s.transitionDuration) > 0));
  const hidden = await tick();

  await file(page, 'new.js').getByText('Viewed', { exact: true }).click();
  await expect(box).toBeChecked();
  await expect.poll(tick, 'the tick is drawn').not.toBe(hidden);
  await box.press('Space');
  await expect(box).not.toBeChecked();
  await expect.poll(tick, 'and taken away').toBe(hidden);

  expect(await moves()).toBe(true);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  expect(await moves()).toBe(false);
});

test('the top bar names the branch and what is compared, also when names are long', async ({ page, review }) => {
  void review;
  const where = page.locator('#where');
  await expect(where).toHaveText(/ on main, HEAD to working tree$/);
  await expect(where).toHaveAttribute('title', / on main, HEAD → working tree$/);
  await where.evaluate((el) => (el.querySelector('.branch span').textContent = 'feature/'.repeat(30)));
  const [line, actions] = await Promise.all([where.locator('.compare').boundingBox(), page.locator('.top-actions').boundingBox()]);
  expect(line.x + line.width).toBeLessThanOrEqual(actions.x);
  expect(line.width, 'the comparison is not squeezed away').toBeGreaterThan(100);
});

test('the line with the file name opens and closes the file, and counts its threads', async ({ page, review }) => {
  void review;
  const added = file(page, 'new.js'); // app.js already has a note of the agent
  const head = added.locator('.file-head');
  const count = head.locator('.bubble');
  await expect(count).toBeHidden();

  await added.getByRole('button', { name: 'Comment on line 1', exact: true }).click();
  await page.locator('.composer textarea').fill('Why?');
  // A closed file keeps the text that is being written.
  await head.click();
  await head.click();
  await expect(page.locator('.composer textarea')).toHaveValue('Why?');
  await page.getByRole('button', { name: 'Add comment' }).click();
  await expect(count).toHaveText('1 thread');

  await head.getByRole('heading').click();
  await expect(added).toHaveClass(/collapsed/);
  await expect(count).toBeVisible();
  await head.click(); // the middle of the line, past a name as short as this one
  await expect(added).not.toHaveClass(/collapsed/);

  // Its controls do their own work only.
  await head.getByLabel('Viewed').check();
  await expect(added).toHaveClass(/collapsed/);
  await head.getByText('Viewed', { exact: true }).click();
  await expect(added).not.toHaveClass(/collapsed/);
  await head.getByRole('button', { name: 'Comment on the whole file new.js' }).click();
  await expect(added).not.toHaveClass(/collapsed/);

  // Selecting the name, to copy it, leaves the file as it is.
  const name = await head.locator('.base').boundingBox();
  await page.mouse.move(name.x, name.y + name.height / 2);
  await page.mouse.down();
  await page.mouse.move(name.x + name.width, name.y + name.height / 2, { steps: 4 });
  await page.mouse.up();
  expect(await page.evaluate(() => getSelection().toString())).toContain('new');
  await expect(added).not.toHaveClass(/collapsed/);

  // A count that was saved is there for a file that starts closed, and goes with its last comment.
  await head.getByLabel('Viewed').check();
  await page.waitForResponse((res) => res.url().endsWith('/api/draft') && res.ok());
  await page.reload();
  await expect(added).toHaveClass(/collapsed/);
  await expect(count).toHaveText('1 thread');
  await head.getByRole('heading').click();
  await added.getByRole('button', { name: 'Delete', exact: true }).click();
  await added.getByRole('button', { name: 'Delete for good?' }).click();
  await expect(count).toBeHidden();
});
