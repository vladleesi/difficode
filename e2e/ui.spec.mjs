// Checks every screen of the review page for accessibility and for content that does not fit.
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from './fixture.mjs';

/** Breaks of WCAG 2.2 A and AA on the page as it is now, one readable line each. */
async function problems(page) {
  // Short transitions blend colours, so they finish first.
  await page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.effect.getTiming().duration < 1000).map((a) => a.finished.catch(() => {}))));
  const { violations } = await new AxeBuilder({ page }).setLegacyMode().withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  return violations.flatMap((v) => v.nodes.map((n) => `${v.id}: ${n.target.join(' ')} ${n.failureSummary.split('\n')[1]?.trim() ?? ''}`));
}

for (const colorScheme of ['light', 'dark']) {
  test.describe(colorScheme, () => {
    test.use({ colorScheme });
    test('the diff and its comments pass the accessibility rules', async ({ page, review }) => {
      void review;
      expect(await problems(page), 'the diff').toEqual([]);
      await page.keyboard.press('c');
      await page.keyboard.type('Rename this.');
      expect(await problems(page), 'a comment being written').toEqual([]);
    });

    test('the split layout with a comment passes the accessibility rules', async ({ page, review }) => {
      void review;
      await page.keyboard.press('c');
      await page.keyboard.type('Rename this.');
      await page.keyboard.press('ControlOrMeta+Enter');
      await page.getByRole('button', { name: 'Split' }).click();
      expect(await problems(page), 'the split layout with a comment').toEqual([]);
    });

    test('the screens that end a review pass the accessibility rules', async ({ page, review }) => {
      void review;
      await page.keyboard.press('c');
      await page.keyboard.type('Rename this.');
      await page.keyboard.press('ControlOrMeta+Enter');
      await page.locator('#finish').click();
      expect(await problems(page), 'the finish dialog').toEqual([]);
      await page.getByRole('button', { name: 'Submit review' }).click();
      await expect(page.getByRole('heading', { name: 'Review submitted' })).toBeVisible();
      expect(await problems(page), 'the submitted review').toEqual([]);
    });

    test('the sent review passes the accessibility rules', async ({ page, review }) => {
      await page.keyboard.press('c');
      await page.keyboard.type('Rename this.');
      await page.keyboard.press('ControlOrMeta+Enter');
      await page.locator('#finish').click();
      await page.getByRole('button', { name: 'Submit review' }).click();
      await page.getByRole('button', { name: 'Send now and close tab' }).click();
      await expect(page.getByRole('heading', { name: 'Review sent' })).toBeVisible();
      expect(await problems(page), 'the sent review').toEqual([]);
      await review.done;
    });
  });
}

test.describe('with a finger', () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });
  test('line numbers are large enough to tap', async ({ page, review, browserName }) => {
    const coarse = await page.evaluate(() => matchMedia('(pointer: coarse)').matches);
    test.skip(!coarse, `${browserName} does not report a finger here`);
    expect(await problems(page)).toEqual([]);
  });
});

for (const [width, height] of [[320, 640], [375, 667], [768, 1024], [1440, 900]]) {
  test(`nothing is cut off at ${width} by ${height}`, async ({ page, review }) => {
    await page.setViewportSize({ width, height });
    const fits = async (what) => {
      const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(wide, `${what} scrolls sideways`).toBeLessThanOrEqual(0);
    };
    await page.keyboard.press('c');
    await page.keyboard.type('The button counts this.');
    await page.keyboard.press('ControlOrMeta+Enter');
    await expect(page.locator('#finish-count')).toHaveText('1');
    await fits('the diff');
    await page.getByRole('button', { name: 'Search the diff' }).click();
    await page.keyboard.type('const');
    await expect(page.locator('#find-count')).toContainText(' of ');
    await fits('the search');
    for (const id of ['find-input', 'find-count', 'find-close', 'find-open']) await expect(page.locator(`#${id}`)).toBeInViewport({ ratio: 1 });
    await page.keyboard.press('Escape');
    await expect(page.locator('#finish')).toBeInViewport({ ratio: 1 });
    await page.locator('#finish').click();
    await fits('the finish dialog');
    await expect(page.getByRole('button', { name: 'Submit review' })).toBeInViewport({ ratio: 1 });
    await page.getByRole('button', { name: 'Submit review' }).click();
    await fits('the undo screen');
    for (const name of ['Undo', 'Send now and close tab', 'Copy Markdown']) {
      await expect(page.getByRole('button', { name, exact: true })).toBeInViewport({ ratio: 1 });
    }
    await page.getByRole('button', { name: 'Send now and close tab' }).click();
    await review.done;
  });
}
