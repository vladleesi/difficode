// The page without a mouse, in a narrow window, in high contrast, and with an input method.
import { expect, test } from './fixture.mjs';

const file = (page, name) => page.locator(`.file[data-path="${name}"]`);
const leaf = (page, name) => page.locator('.leaf', { hasText: name });

test('the keyboard stays where it was when something opens or closes', async ({ page, review }) => {
  void review;
  const line = file(page, 'app.js').getByRole('button', { name: 'Comment on line 32' });

  await line.press('Enter');
  await page.keyboard.type('Not needed');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect(line, 'after a comment is cancelled').toBeFocused();

  await line.press('Enter');
  await page.keyboard.type('Round it.');
  await page.keyboard.press('ControlOrMeta+Enter');
  const thread = page.locator('.thread', { hasText: 'Round it.' });
  await expect(thread.locator('.reply')).toBeFocused();
  await thread.getByRole('button', { name: 'Edit' }).press('Enter');
  await page.keyboard.press('Escape');
  await expect(thread.getByRole('button', { name: 'Edit' }), 'after an edit is cancelled').toBeFocused();
  await thread.getByRole('button', { name: 'Edit' }).press('Enter');
  await page.keyboard.press('End');
  await page.keyboard.type(' Twice.');
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect(thread.getByText('Round it. Twice.')).toBeVisible();
  await expect(thread.getByRole('button', { name: 'Edit' }), 'after an edit is saved').toBeFocused();

  await thread.getByRole('button', { name: 'Resolve' }).press('Enter');
  await expect(thread.getByRole('button', { name: 'Reopen' })).toBeFocused();
  await thread.getByRole('button', { name: 'Show' }).press('Enter');
  await expect(thread.getByRole('button', { name: 'Hide' })).toBeFocused();
  await thread.getByRole('button', { name: 'Reopen' }).press('Enter');

  await thread.getByRole('button', { name: 'Delete' }).press('Enter');
  await page.keyboard.press('Enter');
  await expect(thread).toHaveCount(0);
  await expect(line, 'after a comment is deleted').toBeFocused();

  await file(page, 'app.js').getByRole('button', { name: 'Show 26 unchanged lines' }).press('Enter');
  await expect(file(page, 'app.js').getByRole('button', { name: 'Comment on line 1', exact: true })).toBeFocused();
});

test('the two lists are tabs: arrows, Home and End change them', async ({ page, review }) => {
  void review;
  const files = page.getByRole('tab', { name: /Files/ });
  const comments = page.getByRole('tab', { name: /Comments/ });
  const left = (await comments.boundingBox()).x;
  await files.focus();
  await page.keyboard.press('ArrowRight');
  await expect(comments).toBeFocused();
  await expect(comments).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('tabpanel', { name: /Comments/ }).getByRole('button')).toHaveText(/app\.js, line 31.*Agent: Is 20% right\?/);
  await expect(files, 'only the open tab is a stop for Tab').toHaveAttribute('tabindex', '-1');
  expect((await comments.boundingBox()).x, 'the tabs do not move').toBeCloseTo(left, 1);
  await page.keyboard.press('Home');
  await expect(files).toBeFocused();
  await page.keyboard.press('End');
  await expect(comments).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(files).toHaveAttribute('aria-selected', 'true');
});

test('Escape that ends a word in an input method keeps the comment', async ({ page, review }) => {
  void review;
  await page.keyboard.press('c');
  await page.keyboard.type('half a word');
  const box = page.locator('.composer textarea');
  await box.evaluate((el) => el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true, cancelable: true })));
  await expect(box).toHaveValue('half a word');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect(box).toHaveCount(0);
});

test('every shortcut in the help does what it says', async ({ page, review }) => {
  void review;
  const current = page.locator('.file.current');
  await expect(current).toHaveAttribute('data-path', 'app.js');
  await page.keyboard.press('x');
  await expect(file(page, 'app.js')).toHaveClass(/collapsed/);
  await page.keyboard.press('x');
  await expect(file(page, 'app.js')).not.toHaveClass(/collapsed/);
  await page.keyboard.press('s');
  await expect(page.locator('#view-split')).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('s');
  const theme = () => page.locator('html').getAttribute('data-theme');
  const before = await theme();
  await page.keyboard.press('t');
  expect(await theme()).not.toBe(before);
  await page.keyboard.press('n');
  await expect(page.locator('.thread', { hasText: 'Is 20% right?' })).toBeFocused();
  await page.keyboard.press('j');
  await page.waitForTimeout(150); // a scroll event follows, and it must not change the file back
  await expect(current).toHaveAttribute('data-path', 'new.js');
  await page.keyboard.press('v');
  await expect(file(page, 'new.js').getByRole('checkbox')).toBeChecked();
  await page.keyboard.press('v');
  await page.keyboard.press('k');
  await expect(current).toHaveAttribute('data-path', 'app.js');
  await page.keyboard.press('/');
  await expect(page.locator('#filter')).toBeFocused();
  await page.keyboard.type('NEW');
  await expect(page.locator('.leaf')).toHaveCount(1);
  await page.keyboard.type('x');
  await expect(page.locator('#panel')).toHaveText('No changed file matches "NEWx".');

  await page.locator('main').focus();
  const help = page.getByRole('dialog', { name: 'Keyboard shortcuts' });
  await page.keyboard.press('?');
  await expect(help).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(help).toBeHidden();
  await page.locator('#help-open').click();
  await help.locator('dl').click();
  await expect(help, 'a click inside keeps it').toBeVisible();
  await page.mouse.click(10, 790);
  await expect(help, 'a click outside closes it').toBeHidden();
  await page.locator('main').focus();
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect(page.getByRole('dialog', { name: 'Finish review' })).toBeVisible();
});

test.describe('from a file to its row in the list', () => {
  test.use({ everyKind: true });
  const row = (page) => page.locator('#panel').getByTitle('src/lib/long.js', { exact: true });
  const show = (page) => file(page, 'src/lib/long.js').getByRole('button', { name: 'Locate src/lib/long.js in the file list' });

  test('the button opens the folders, empties the filter and leaves the file open', async ({ page, review }) => {
    void review;
    // It stands by the name it acts on, before the counts.
    const [name, button, stat] = await Promise.all(
      [file(page, 'src/lib/long.js').locator('.path'), show(page), file(page, 'src/lib/long.js').locator('.stat')].map((el) => el.boundingBox()),
    );
    expect(button.x).toBeGreaterThanOrEqual(name.x + name.width);
    expect(stat.x).toBeGreaterThanOrEqual(button.x + button.width);
    await page.getByRole('button', { name: 'src/lib', exact: true }).click();
    await page.getByRole('tab', { name: /Comments/ }).click();
    await show(page).click();
    await expect(page.getByRole('tab', { name: /Files/ })).toHaveAttribute('aria-selected', 'true');
    await expect(row(page)).toBeFocused();
    await expect(row(page)).toBeInViewport();
    await expect(row(page)).toHaveAttribute('aria-current', 'true');
    await expect(file(page, 'src/lib/long.js')).not.toHaveClass(/collapsed/);

    await page.locator('#filter').fill('nothing like it');
    await show(page).click();
    await expect(page.locator('#filter')).toHaveValue('');
    await expect(row(page)).toBeFocused();
  });

  test('the f key does the same for the current file', async ({ page, review }) => {
    void review;
    await page.keyboard.press('j');
    const current = await page.locator('.file.current').getAttribute('data-path');
    await page.keyboard.press('f');
    await expect(page.locator('#panel').getByTitle(current, { exact: true })).toBeFocused();
  });

  test.describe('where the list lies over the diff', () => {
    test.use({ viewport: { width: 600, height: 800 } });
    test('the button opens the list', async ({ page, review }) => {
      void review;
      await show(page).click();
      await expect(page.locator('#side')).toBeVisible();
      await expect(row(page)).toBeFocused();
    });
  });
});

test.describe('in a narrow window', () => {
  test.use({ viewport: { width: 600, height: 800 } });
  test('the file list opens over the diff and always gets out of the way', async ({ page, review }) => {
    void review;
    const button = page.getByRole('button', { name: 'Show file list' });
    const list = page.locator('#side');
    const closed = async (how) => {
      await expect(list, how).toBeHidden();
      await expect(button, how).toHaveAttribute('aria-expanded', 'false');
    };
    await closed('at first');
    await button.click();
    await expect(button).toHaveAttribute('aria-expanded', 'true');
    await page.keyboard.press('Escape');
    await closed('Escape');
    await expect(button).toBeFocused();

    await button.click();
    await leaf(page, 'new.js').click();
    await closed('a file was chosen');
    await expect(page.locator('.file.current')).toHaveAttribute('data-path', 'new.js');

    await button.click();
    await page.getByRole('tab', { name: /Comments/ }).click();
    await list.getByRole('button', { name: /Is 20% right/ }).click();
    await closed('a comment was chosen');
    await expect(page.locator('.thread', { hasText: 'Is 20% right?' })).toBeFocused();

    await button.click();
    await page.mouse.click(590, 700);
    await closed('a click on the diff');

    await page.keyboard.press('/');
    await expect(page.locator('#filter')).toBeFocused();
    await page.keyboard.type('new');
    await page.locator('#filter').fill('');
    await page.keyboard.press('Escape');
    await closed('Escape in the empty filter');
  });
});

test('high contrast mode still shows what is chosen', async ({ page, review, browserName }) => {
  void review;
  test.skip(browserName === 'webkit', 'Safari has no such mode');
  await page.emulateMedia({ forcedColors: 'active' });
  const fill = (selector) => page.locator(selector).first().evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(await fill('#view-unified')).not.toBe(await fill('#view-split'));
  expect(await fill('.leaf[aria-current]')).not.toBe(await fill('.leaf:not([aria-current])'));
  for (const selector of ['#finish', '.seg', '#filter']) {
    expect(await page.locator(selector).evaluate((el) => getComputedStyle(el).borderTopStyle), selector).toBe('solid');
  }
  // The code under a selection: the system's own pair of colors, on added lines too.
  const code = file(page, 'app.js').locator('td.code.add').first();
  const plain = await fill('.leaf[aria-current]');
  await page.mouse.move(0, 0);
  await file(page, 'app.js').locator('td.num.add .ln').first().hover();
  await page.mouse.down();
  await expect(code).toHaveClass(/\bsel\b/);
  expect(await code.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(plain);
  await page.mouse.up();
});

test('a screen reader gets headings, names, and the countdown only once', async ({ page, review }) => {
  void review;
  await expect(page.getByRole('heading', { level: 1, name: 'Changes in shop' })).toHaveCount(1);
  await expect(page.locator('main').getByRole('heading', { level: 2 })).toHaveText(['From the agent', 'app.js', 'new.js']);
  await expect(page.getByRole('checkbox', { name: 'Viewed new.js' })).toBeVisible();
  await page.getByRole('checkbox', { name: 'Viewed new.js' }).check();
  await expect(page.getByRole('button', { name: /^new\.js\s*, added\s*, viewed$/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /^app\.js\s*, modified,\s*1\s*thread$/ })).toBeVisible();
  await expect(page.getByRole('article', { name: 'Thread on app.js, line 31' })).toBeVisible();

  await page.locator('#finish').click();
  await page.getByRole('button', { name: 'Submit review' }).click();
  await expect(page).toHaveTitle('Review submitted · shop · difficode');
  await expect(page.getByRole('button', { name: 'Undo' })).toHaveAccessibleDescription(/Sending to the agent in \d+ s/);
  await expect(page.locator('#outbox-lead')).toHaveAttribute('aria-live', 'off');
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page).toHaveTitle('shop · difficode');
});
